// Loads real university data from the CSV files in server/db/import/ into the database.
// Rows are matched by code (faculties, departments, courses) or email (staff), so running it
// again updates existing records instead of duplicating them.
//   npm run db:import          (also runs automatically at the end of npm run db:reset)
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import bcrypt from 'bcryptjs';
import { closePool, query, withTransaction } from '../src/db.js';
import { COURSE_KINDS } from '../src/lib/academics.js';
import { saveDuties, splitRoles } from '../src/lib/roles.js';

const IMPORT_DIR = new URL('./import/', import.meta.url);
const CURRICULUM_CATEGORIES = ['UC', 'FC', 'AC', 'AE', 'FE'];
// New staff accounts get this password until they change it (see README).
const DEFAULT_PASSWORD = process.env.IMPORT_DEFAULT_PASSWORD || 'Password123!';

/** Minimal CSV parser: comma separated, double quotes for values containing commas, quotes or newlines. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let value = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        value += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else value += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(value);
      value = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(value);
      rows.push(row);
      row = [];
      value = '';
    } else value += ch;
  }
  if (value || row.length) rows.push([...row, value]);

  const [header, ...data] = rows.filter((r) => r.some((cell) => cell.trim()));
  if (!header) return [];
  const keys = header.map((h) => h.trim().replace(/^﻿/, '').toLowerCase());
  return data.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? '').trim()])));
}

async function readCsv(name) {
  try {
    return parseCsv(await readFile(new URL(name, IMPORT_DIR), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

/** Throws a readable error pointing at the CSV file and line. */
function fail(file, index, message) {
  throw new Error(`${file}, line ${index + 2}: ${message}`);
}

async function lookup(table, idColumn, codeColumn, code, tx) {
  const [row] = await query(`SELECT ${idColumn} AS id FROM dbo.${table} WHERE ${codeColumn} = @code`, { code }, tx);
  return row?.id ?? null;
}

export async function importCsvData() {
  const faculties = await readCsv('faculties.csv');
  const departments = await readCsv('departments.csv');
  const staff = await readCsv('staff.csv');
  const courses = await readCsv('courses.csv');
  const curriculum = await readCsv('curriculum.csv');
  const requirements = await readCsv('requirements.csv');
  const electives = await readCsv('electives.csv');
  const universityElectives = await readCsv('university_electives.csv');
  const counts = { faculties: 0, departments: 0, staff: 0, courses: 0, curriculum: 0 };
  if (![faculties, departments, staff, courses, curriculum, requirements].some((rows) => rows.length)) return counts;

  const passwordHash = await bcrypt.hash(DEFAULT_PASSWORD, 10);

  await withTransaction(async (tx) => {
    for (const [i, f] of faculties.entries()) {
      if (!f.code || !f.name) fail('faculties.csv', i, 'code and name are required');
      await query(
        `MERGE dbo.Faculties AS t USING (SELECT @code AS Code) AS s ON t.Code = s.Code
         WHEN MATCHED THEN UPDATE SET Name = @name
         WHEN NOT MATCHED THEN INSERT (Code, Name) VALUES (@code, @name);`,
        { code: f.code.toUpperCase(), name: f.name },
        tx,
      );
      counts.faculties++;
    }

    for (const [i, d] of departments.entries()) {
      if (!d.code || !d.name) fail('departments.csv', i, 'code and name are required');
      const facultyId = d.faculty_code ? await lookup('Faculties', 'FacultyId', 'Code', d.faculty_code.toUpperCase(), tx) : null;
      if (d.faculty_code && !facultyId) fail('departments.csv', i, `unknown faculty_code "${d.faculty_code}"`);
      await query(
        `MERGE dbo.Departments AS t USING (SELECT @code AS Code) AS s ON t.Code = s.Code
         WHEN MATCHED THEN UPDATE SET Name = @name, FacultyId = @facultyId
         WHEN NOT MATCHED THEN INSERT (Code, Name, FacultyId) VALUES (@code, @name, @facultyId);`,
        { code: d.code.toUpperCase(), name: d.name, facultyId },
        tx,
      );
      counts.departments++;
    }

    for (const [i, p] of staff.entries()) {
      if (!p.first_name || !p.last_name || !p.email) fail('staff.csv', i, 'first_name, last_name and email are required');
      // Roles add up: 'faculty', 'admin', or any of advisor, coordinator and dean separated by ';'.
      const roles = splitRoles((p.role || 'faculty').split(';'));
      if (!roles || roles.role === 'student') {
        fail('staff.csv', i, 'role must be faculty, admin, or any of advisor;coordinator;dean');
      }
      const departmentId = p.department_code
        ? await lookup('Departments', 'DepartmentId', 'Code', p.department_code.toUpperCase(), tx)
        : null;
      if (p.department_code && !departmentId) fail('staff.csv', i, `unknown department_code "${p.department_code}"`);
      const facultyId = p.faculty_code ? await lookup('Faculties', 'FacultyId', 'Code', p.faculty_code.toUpperCase(), tx) : null;
      if (p.faculty_code && !facultyId) fail('staff.csv', i, `unknown faculty_code "${p.faculty_code}"`);
      await query(
        `MERGE dbo.Users AS t USING (SELECT @email AS Email) AS s ON t.Email = s.Email
         WHEN MATCHED THEN UPDATE SET Title = @title, FirstName = @firstName, LastName = @lastName,
           Role = @role, DepartmentId = @departmentId, FacultyId = @facultyId
         WHEN NOT MATCHED THEN INSERT (Email, PasswordHash, Title, FirstName, LastName, Role, DepartmentId, FacultyId)
           VALUES (@email, @passwordHash, @title, @firstName, @lastName, @role, @departmentId, @facultyId)
         OUTPUT INSERTED.UserId AS id;`,
        {
          facultyId,
          email: p.email.toLowerCase(),
          passwordHash,
          title: p.title || null,
          firstName: p.first_name,
          lastName: p.last_name,
          role: roles.role,
          departmentId,
        },
        tx,
      ).then(([row]) => saveDuties(row.id, roles.duties, tx));
      counts.staff++;
    }

    // Courses first, prerequisites second, so a course may require one listed further down.
    for (const [i, c] of courses.entries()) {
      const credits = Number(c.credits);
      const ects = Number(c.ects);
      const kind = (c.type || 'lecture').toLowerCase();
      if (!c.code || !c.title) fail('courses.csv', i, 'code and title are required');
      if (!Number.isInteger(credits) || credits < 1 || credits > 30) fail('courses.csv', i, 'credits must be a whole number 1-30');
      if (!Number.isInteger(ects) || ects < 1 || ects > 30) fail('courses.csv', i, 'ects must be a whole number 1-30');
      if (!COURSE_KINDS.includes(kind)) fail('courses.csv', i, 'type must be lecture, lab or hybrid');
      const departmentId = await lookup('Departments', 'DepartmentId', 'Code', (c.department_code ?? '').toUpperCase(), tx);
      if (!departmentId) fail('courses.csv', i, `unknown department_code "${c.department_code}"`);
      await query(
        `MERGE dbo.Courses AS t USING (SELECT @code AS Code) AS s ON t.Code = s.Code
         WHEN MATCHED THEN UPDATE SET Title = @title, Credits = @credits, Ects = @ects, Kind = @kind,
           DepartmentId = @departmentId, Description = @description
         WHEN NOT MATCHED THEN INSERT (Code, Title, Credits, Ects, Kind, DepartmentId, Description)
           VALUES (@code, @title, @credits, @ects, @kind, @departmentId, @description);`,
        {
          code: c.code.toUpperCase().replace(/\s+/g, ''),
          title: c.title,
          credits,
          ects,
          kind,
          departmentId,
          description: c.description || null,
        },
        tx,
      );
      counts.courses++;
    }
    for (const [i, c] of courses.entries()) {
      const code = c.code.toUpperCase().replace(/\s+/g, '');
      const courseId = await lookup('Courses', 'CourseId', 'Code', code, tx);
      await query('DELETE FROM dbo.CoursePrerequisites WHERE CourseId = @courseId', { courseId }, tx);
      for (const prereq of (c.prerequisites ?? '').split(/[;\s]+/).filter(Boolean)) {
        const prerequisiteId = await lookup('Courses', 'CourseId', 'Code', prereq.toUpperCase(), tx);
        if (!prerequisiteId) fail('courses.csv', i, `unknown prerequisite "${prereq}"`);
        await query(
          'INSERT INTO dbo.CoursePrerequisites (CourseId, PrerequisiteId) VALUES (@courseId, @prerequisiteId)',
          { courseId, prerequisiteId },
          tx,
        );
      }
    }

    // Curricula replace the existing curriculum of every program listed in the file.
    const programIds = new Map();
    const programId = async (code, file, i) => {
      const key = code.toUpperCase();
      if (!programIds.has(key)) {
        const id = await lookup('Departments', 'DepartmentId', 'Code', key, tx);
        if (!id) fail(file, i, `unknown program_code "${code}"`);
        programIds.set(key, id);
        if (file === 'curriculum.csv') await query('DELETE FROM dbo.ProgramCourses WHERE DepartmentId = @id', { id }, tx);
        if (file === 'requirements.csv') await query('DELETE FROM dbo.ProgramRequirements WHERE DepartmentId = @id', { id }, tx);
        if (file === 'electives.csv') await query('DELETE FROM dbo.ProgramElectiveSlots WHERE DepartmentId = @id', { id }, tx);
      }
      return programIds.get(key);
    };

    for (const [i, row] of curriculum.entries()) {
      const category = (row.category ?? '').toUpperCase();
      if (!CURRICULUM_CATEGORIES.includes(category)) {
        fail('curriculum.csv', i, `category must be one of ${CURRICULUM_CATEGORIES.join(', ')}`);
      }
      const semester = row.semester ? Number(row.semester) : null;
      if (semester !== null && !(Number.isInteger(semester) && semester >= 1 && semester <= 12)) {
        fail('curriculum.csv', i, 'semester must be a whole number 1-12 or empty');
      }
      const departmentId = await programId(row.program_code ?? '', 'curriculum.csv', i);
      const courseId = await lookup('Courses', 'CourseId', 'Code', (row.course_code ?? '').toUpperCase(), tx);
      if (!courseId) fail('curriculum.csv', i, `unknown course_code "${row.course_code}"`);
      await query(
        `INSERT INTO dbo.ProgramCourses (DepartmentId, CourseId, Semester, Category)
         VALUES (@departmentId, @courseId, @semester, @category)`,
        { departmentId, courseId, semester, category },
        tx,
      );
      counts.curriculum++;
    }
    programIds.clear();

    for (const [i, row] of requirements.entries()) {
      const category = (row.category ?? '').toUpperCase();
      const required = Number(row.required);
      if (!['AE', 'FE', 'UE'].includes(category)) fail('requirements.csv', i, 'category must be AE, FE or UE');
      if (!Number.isInteger(required) || required < 0 || required > 50) fail('requirements.csv', i, 'required must be 0-50');
      const departmentId = await programId(row.program_code ?? '', 'requirements.csv', i);
      await query(
        'INSERT INTO dbo.ProgramRequirements (DepartmentId, Category, Required) VALUES (@departmentId, @category, @required)',
        { departmentId, category, required },
        tx,
      );
    }
    programIds.clear();

    // The university elective list (course_code) replaces the current one when the file has rows.
    if (universityElectives.length) await query('DELETE FROM dbo.UniversityElectives', {}, tx);
    for (const [i, row] of universityElectives.entries()) {
      const courseId = await lookup('Courses', 'CourseId', 'Code', (row.course_code ?? '').toUpperCase(), tx);
      if (!courseId) fail('university_electives.csv', i, `unknown course_code "${row.course_code}"`);
      await query('INSERT INTO dbo.UniversityElectives (CourseId) VALUES (@courseId)', { courseId }, tx);
    }

    // Elective slots per semester: program_code,semester,category,slots
    for (const [i, row] of electives.entries()) {
      const category = (row.category ?? '').toUpperCase();
      const semester = Number(row.semester);
      const slots = Number(row.slots);
      if (!['AE', 'FE', 'UE'].includes(category)) fail('electives.csv', i, 'category must be AE, FE or UE');
      if (!Number.isInteger(semester) || semester < 1 || semester > 12) fail('electives.csv', i, 'semester must be 1-12');
      if (!Number.isInteger(slots) || slots < 1 || slots > 10) fail('electives.csv', i, 'slots must be 1-10');
      const departmentId = await programId(row.program_code ?? '', 'electives.csv', i);
      await query(
        'INSERT INTO dbo.ProgramElectiveSlots (DepartmentId, Semester, Category, Slots) VALUES (@departmentId, @semester, @category, @slots)',
        { departmentId, semester, category, slots },
        tx,
      );
    }
  });
  return counts;
}

// Run directly: npm run db:import
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const counts = await importCsvData();
    console.log(
      `Imported ${counts.faculties} faculties, ${counts.departments} departments, ${counts.staff} staff, ` +
        `${counts.courses} courses and ${counts.curriculum} curriculum entries.`,
    );
  } catch (err) {
    console.error('Import failed:', err.message);
    process.exitCode = 1;
  } finally {
    await closePool();
  }
}
