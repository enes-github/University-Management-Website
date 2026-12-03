// Recreates all tables (except the audit log), imports the university data in server/db/import/ and adds demo
// accounts, terms, sections and grades on top of the real courses.
//   npm run db:reset
import { readFile } from 'node:fs/promises';
import bcrypt from 'bcryptjs';
import { query, closePool } from '../src/db.js';
import { letterFor, meetingTypeProblem, weightedTotal } from '../src/lib/academics.js';
import { splitRoles } from '../src/lib/roles.js';
import { seedBotStudents } from './bots.js';
import { seedProgramSections } from './programs.js';
import { importCsvData } from './import.js';
import { fillEngineering } from './schedule.js';

const DEMO_PASSWORD = 'Password123!';

async function applySchema() {
  const script = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  const batches = script.split(/^\s*GO\s*$/im).filter((b) => b.trim());
  for (const batch of batches) await query(batch);
}

async function insert(table, row, idColumn) {
  const columns = Object.keys(row);
  const output = idColumn ? `OUTPUT INSERTED.${idColumn} AS id` : '';
  const [result] = await query(
    `INSERT INTO dbo.${table} (${columns.join(', ')}) ${output}
     VALUES (${columns.map((c) => '@' + c).join(', ')})`,
    row,
  );
  return result?.id;
}

async function idByCode(table, idColumn, code) {
  const [row] = await query(`SELECT ${idColumn} AS id FROM dbo.${table} WHERE Code = @code`, { code });
  if (!row) throw new Error(`${table} "${code}" is missing. The demo data needs the files in server/db/import/.`);
  return row.id;
}

/** Five standard scores (Quiz 1, Quiz 2, Homework, Midterm, Final) whose weighted total is close to `target`. */
const scoresAround = (target) => [4, -3, 6, -2, 0].map((d) => Math.max(0, Math.min(100, target + d)));

async function seed() {
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const engineering = await idByCode('Faculties', 'FacultyId', 'ENGR');
  const dept = {};
  for (const code of ['CMPE', 'SFWE', 'ENGB']) dept[code] = await idByCode('Departments', 'DepartmentId', code);
  const course = async (code) => idByCode('Courses', 'CourseId', code);

  // ---- Demo accounts (the real academic staff come from staff.csv). All are fictional. ----
  // `roles` is a base role or a list of academic duties, e.g. 'advisor' or ['advisor', 'coordinator'].
  const user = async (Email, FirstName, LastName, roles, DepartmentId = null, FacultyId = DepartmentId ? engineering : null) => {
    const { role: Role, duties } = splitRoles([roles].flat());
    const UserId = await insert(
      'Users',
      { Email, PasswordHash: passwordHash, FirstName, LastName, Role, DepartmentId, FacultyId, IsDemo: true },
      'UserId',
    );
    for (const Role of duties) await insert('UserRoles', { UserId, Role });
    return UserId;
  };

  await user('admin@final.edu.tr', 'System', 'Administrator', 'admin');
  const dean = await user('dean@final.edu.tr', 'Hakan', 'Aydin', 'dean', dept.CMPE);
  const coordinator = await user('mostafa.mobarhan@final.edu.tr', 'Mostafa', 'Ayoubi Mobarhan', 'coordinator', dept.SFWE);
  await query("UPDATE dbo.Users SET Title = 'Assist. Prof. Dr.' WHERE UserId = @id", { id: coordinator });
  const advisor = await user('advisor@final.edu.tr', 'Murat', 'Celik', 'advisor', dept.CMPE);
  const ayse = await user('ayse.yilmaz@final.edu.tr', 'Ayse', 'Yilmaz', 'faculty', dept.CMPE);
  const mehmet = await user('mehmet.demir@final.edu.tr', 'Mehmet', 'Demir', 'faculty', dept.ENGB);
  // Two real Computer Engineering lecturers for the sections that would clash with Ayse's own classes.
  const cmpeStaff = (
    await query("SELECT TOP 2 UserId AS id FROM dbo.Users WHERE DepartmentId = @dept AND Role = 'faculty' AND IsDemo = 0 ORDER BY LastName", { dept: dept.CMPE })
  ).map((r) => r.id);

  // One demo lecturer, advisor, coordinator and dean for every other faculty and school,
  // e.g. lecturer.law@final.edu.tr, advisor.law@, coordinator.law@, dean.law@
  const FIRST_NAMES = ['Deniz', 'Ece', 'Emre', 'Elif', 'Kerem', 'Leyla', 'Onur', 'Pelin', 'Selin', 'Tolga', 'Yasemin', 'Burak', 'Cansu', 'Derya', 'Gökhan'];
  const LAST_NAMES = ['Aksoy', 'Bozkurt', 'Çetin', 'Doğan', 'Eren', 'Güler', 'Kaplan', 'Korkmaz', 'Özkan', 'Şahin', 'Tekin', 'Uysal', 'Yavuz', 'Yıldırım', 'Zengin'];
  const otherFaculties = await query(
    "SELECT FacultyId AS id, Code AS code FROM dbo.Faculties WHERE Code <> 'ENGR' ORDER BY Name",
  );
  const facultyAdvisors = {};
  const facultySlugs = {};
  for (const [i, f] of otherFaculties.entries()) {
    const slug = f.code.toLowerCase().replace(/f$/, ''); // LAWF -> law, DENTF -> dent
    facultySlugs[f.id] = slug;
    const roles = [[0, 'faculty', 'lecturer'], [1, 'advisor', 'advisor'], [2, 'coordinator', 'coordinator'], [3, 'dean', 'dean']];
    for (const [j, role, prefix] of roles) {
      const n = i * roles.length + j;
      const id = await user(`${prefix}.${slug}@final.edu.tr`, FIRST_NAMES[n % 15], LAST_NAMES[(n * 7 + Math.floor(n / 15)) % 15], role, null, f.id);
      if (role === 'advisor') facultyAdvisors[f.id] = id;
    }
  }

  const student = async (email, first, last, program, StudentNumber, EnrollmentYear) => {
    const UserId = await user(email, first, last, 'student', dept[program]);
    await insert('Students', { UserId, StudentNumber, AdvisorId: advisor, EnrollmentYear });
    return UserId;
  };
  const ali = await student('student@final.edu.tr', 'Ali', 'Kaya', 'CMPE', '2503010001', 2025);
  const zeynep = await student('zeynep.arslan@final.edu.tr', 'Zeynep', 'Arslan', 'CMPE', '2503010002', 2025);
  const can = await student('can.ozturk@final.edu.tr', 'Can', 'Ozturk', 'SFWE', '2603010003', 2026);

  // ---- Terms ----
  const term = (Name, StartDate, EndDate, IsCurrent = false) =>
    insert('Terms', { Name, StartDate, EndDate, IsCurrent, RegistrationOpen: IsCurrent }, 'TermId');
  const fall25 = await term('Fall 2025', '2025-09-22', '2026-01-16');
  const spring26 = await term('Spring 2026', '2026-02-09', '2026-06-05');
  const fall26 = await term('Fall 2026', '2026-09-21', '2027-01-15', true);

  // ---- Sections. meetings: [day, start, end, type?], day 1 = Monday; type is 'lecture' (default) or 'lab' ----
  const STANDARD_PARTS = [['Quiz 1', 5], ['Quiz 2', 5], ['Homework', 10], ['Midterm', 30], ['Final', 50]];
  const parts = {};
  const meta = {}; // SectionId -> { code, capacity, meetings }, used by the bot students
  // FacultyId: the faculty the section is held for; Engineering's hand-written sections default to Engineering.
  const section = async (code, TermId, InstructorId, Capacity, Room, meetings, SectionNumber = 1, FacultyId = engineering) => {
    const [{ id: CourseId, kind }] = await query('SELECT CourseId AS id, Kind AS kind FROM dbo.Courses WHERE Code = @code', { code });
    const typed = meetings.map(([day, start, end, type]) => [day, start, end, type ?? (kind === 'lab' ? 'lab' : 'lecture')]);
    const problem = meetingTypeProblem(kind, code, typed.map(([, , , type]) => ({ type })));
    if (problem) throw new Error(`Demo section: ${problem}`);
    const SectionId = await insert('Sections', { CourseId, TermId, SectionNumber, InstructorId, Capacity, Room, FacultyId }, 'SectionId');
    // Lab sessions are held in a lab: the section's room if it is one, otherwise the lab next to it.
    const labRoom = Room && !/LAB/.test(Room) ? `LAB-${Room}`.slice(0, 20) : null;
    for (const [DayOfWeek, StartTime, EndTime, Type] of typed) {
      await insert('SectionMeetings', { SectionId, DayOfWeek, StartTime, EndTime, Type, Room: Type === 'lab' ? labRoom : null });
    }
    meta[SectionId] = { code, capacity: Capacity, meetings: typed };
    parts[SectionId] = [];
    for (const [index, [Name, Weight]] of STANDARD_PARTS.entries()) {
      const id = await insert('Assessments', { SectionId, Name, Weight, SortOrder: index + 1 }, 'AssessmentId');
      parts[SectionId].push({ id, weight: Weight });
    }
    return SectionId;
  };

  // Past terms: one section of every first- and second-semester course.
  const SEMESTER_1 = ['MATH121', 'MATH123', 'PHYS121', 'ENGR101', 'ENGR103', 'ENGL121', 'TUOG101'];
  const SEMESTER_2 = ['MATH122', 'MATH124', 'PHYS122', 'ENGR104', 'ENGL122', 'TARH101', 'TUOG102'];
  const HYBRID_PAST = ['PHYS121', 'ENGR101', 'ENGR103', 'PHYS122', 'ENGR104'];
  const instructorFor = (code) => (/^(MATH|PHYS|STAT)/.test(code) ? mehmet : /^(ENGR|CMPE|ELEE)/.test(code) ? ayse : null);
  const past = {};
  for (const [termId, codes] of [[fall25, SEMESTER_1], [spring26, SEMESTER_2]]) {
    for (const [i, code] of codes.entries()) {
      // Mornings Monday-Friday, then afternoons, so no two past courses overlap. Courses with lab
      // hours get a lab later the same day.
      const day = (i % 5) + 1;
      const meetings = [i < 5 ? [day, '09:00', '10:50'] : [day, '13:00', '14:50']];
      if (HYBRID_PAST.includes(code)) meetings.push(i < 5 ? [day, '15:00', '16:50', 'lab'] : [day, '17:00', '18:50', 'lab']);
      past[code] = await section(code, termId, instructorFor(code), 60, `A${101 + i}`, meetings);
    }
  }

  // Fall 2026 (current term)
  const fa = {
    MATH121: await section('MATH121', fall26, mehmet, 60, 'B204', [[1, '09:00', '10:50'], [3, '09:00', '10:50']]),
    MATH123: await section('MATH123', fall26, mehmet, 60, 'B205', [[2, '09:00', '10:50'], [4, '11:00', '11:50']]),
    PHYS121: await section('PHYS121', fall26, mehmet, 50, 'PHYSLAB', [[1, '13:00', '14:50'], [4, '13:00', '14:50', 'lab']]),
    ENGR101: await section('ENGR101', fall26, ayse, 40, 'LAB1', [[5, '09:00', '10:50'], [1, '15:00', '15:50', 'lab']]),
    ENGR103: await section('ENGR103', fall26, ayse, 40, 'LAB2', [[2, '13:00', '14:50'], [5, '13:00', '14:50', 'lab']]),
    ENGL121: await section('ENGL121', fall26, null, 30, 'C110', [[3, '13:00', '14:50'], [5, '11:00', '11:50']]),
    TUOG101: await section('TUOG101', fall26, null, 40, 'C112', [[4, '15:00', '16:50']]),
    ELEE211: await section('ELEE211', fall26, ayse, 40, 'LAB3', [[1, '11:00', '12:50'], [4, '11:00', '12:50', 'lab']]),
    ELEE231: await section('ELEE231', fall26, null, 40, 'A201', [[2, '11:00', '12:50'], [5, '11:00', '12:50', 'lab']]),
    CMPE215: await section('CMPE215', fall26, ayse, 35, 'A102', [[3, '11:00', '12:50'], [5, '15:00', '15:50', 'lab']]),
    MATH225: await section('MATH225', fall26, mehmet, 50, 'B204', [[2, '15:00', '16:50'], [4, '09:00', '10:50']]),
    TARH102: await section('TARH102', fall26, null, 60, 'C110', [[1, '15:00', '16:50']]),
    CMPE216: await section('CMPE216', fall26, ayse, 30, 'LAB2', [[1, '09:00', '10:50'], [3, '15:00', '16:50', 'lab']]),
    CMPE216b: await section('CMPE216', fall26, ayse, 2, 'LAB4', [[2, '09:00', '10:50'], [4, '15:00', '16:50', 'lab']], 2),
    CMPE434: await section('CMPE434', fall26, cmpeStaff[0], 30, 'A103', [[3, '11:00', '12:50']]), // clashes with CMPE215
    AINE201: await section('AINE201', fall26, null, 40, 'A104', [[5, '13:00', '14:50']]),
    SFWE316: await section('SFWE316', fall26, cmpeStaff[1], 30, 'LAB1', [[4, '15:00', '16:50']]), // needs CMPE216 first
  };

  // Every other program's sections, generated from its real curriculum (see programs.js).
  const programSections = await seedProgramSections({ section, terms: { fall25, spring26, fall26 } });
  console.log(`Generated sections for ${programSections.programs.length} more programs.`);

  // Office hours for the demo staff: two one-hour slots on different days, around their own classes.
  // (Real staff from staff.csv set their own.)
  const demoStaff = await query(
    `SELECT u.UserId AS id, ISNULL(d.Code, f.Code) AS unit FROM dbo.Users u
     LEFT JOIN dbo.Departments d ON d.DepartmentId = u.DepartmentId
     LEFT JOIN dbo.Faculties f ON f.FacultyId = ISNULL(u.FacultyId, d.FacultyId)
     WHERE u.IsDemo = 1 AND u.Role = 'faculty' ORDER BY u.UserId`,
  );
  const teaching = await query(
    `SELECT s.InstructorId AS id, m.DayOfWeek AS day, CONVERT(char(5), m.StartTime, 108) AS startTime,
            CONVERT(char(5), m.EndTime, 108) AS endTime
     FROM dbo.Sections s JOIN dbo.SectionMeetings m ON m.SectionId = s.SectionId WHERE s.TermId = @fall26`,
    { fall26 },
  );
  const OFFICE_STARTS = ['10:00', '12:00', '14:00', '16:00'];
  for (const [n, staff] of demoStaff.entries()) {
    const busy = teaching.filter((t) => t.id === staff.id);
    const slots = [];
    for (let k = 0; k < 20 && slots.length < 2; k++) {
      const day = ((n + k * 2) % 5) + 1;
      const startTime = OFFICE_STARTS[(n + k) % OFFICE_STARTS.length];
      const endTime = `${String(Number(startTime.slice(0, 2)) + 1).padStart(2, '0')}:00`;
      const free = !busy.some((b) => b.day === day && b.startTime < endTime && startTime < b.endTime);
      if (free && !slots.some((s) => s.day === day)) slots.push({ day, startTime, endTime });
    }
    for (const slot of slots) {
      await insert('OfficeHours', { UserId: staff.id, DayOfWeek: slot.day, StartTime: slot.startTime, EndTime: slot.endTime, Location: `${staff.unit} office ${201 + (n % 40)}` });
    }
  }

  /** Registers a student; past terms get published grades from scores near `target`. */
  const enroll = async (StudentId, SectionId, Status, { target, scores = [], decidedBy = advisor } = {}) => {
    const sectionParts = parts[SectionId];
    const values = target != null ? scoresAround(target) : scores;
    const byId = {};
    for (const [i, score] of values.entries()) {
      if (score == null) continue;
      await insert('AssessmentScores', { AssessmentId: sectionParts[i].id, StudentId, Score: score });
      byId[sectionParts[i].id] = score;
    }
    const FinalScore = target != null ? weightedTotal(sectionParts, byId) : null;
    await insert('Enrollments', {
      StudentId,
      SectionId,
      Status,
      FinalScore,
      LetterGrade: FinalScore != null ? letterFor(FinalScore) : null,
      DecidedBy: Status === 'pending' ? null : decidedBy,
    });
  };

  // Completed terms (target scores per course, in the order of SEMESTER_1 / SEMESTER_2)
  const history = [
    [ali, SEMESTER_1, [86, 79, 74, 92, 95, 83, 90]],
    [ali, SEMESTER_2, [81, 77, 72, 93, 85, 88, 91]],
    [zeynep, SEMESTER_1, [35, 71, 66, 84, 76, 80, 75]], // fails Calculus-I
    [zeynep, SEMESTER_2.filter((c) => c !== 'MATH122'), [69, 62, 73, 78, 82, 74]], // cannot take Calculus-II yet
  ];
  for (const [studentId, codes, targets] of history) {
    for (const [i, code] of codes.entries()) await enroll(studentId, past[code], 'approved', { target: targets[i] });
  }

  // Current term, with some parts already graded
  await enroll(ali, fa.ELEE211, 'approved', { scores: [90] });
  await enroll(ali, fa.ELEE231, 'approved');
  await enroll(ali, fa.CMPE215, 'approved', { scores: [88, 92, 85] });
  await enroll(ali, fa.MATH225, 'approved', { scores: [72, 65] });
  await enroll(ali, fa.TARH102, 'approved');
  await enroll(ali, fa.AINE201, 'pending'); // a university elective for a Computer Engineering student
  await enroll(zeynep, fa.MATH121, 'approved', { scores: [70, 64] }); // retake
  await enroll(zeynep, fa.ELEE211, 'approved', { scores: [68] });
  await enroll(zeynep, fa.ELEE231, 'approved');
  await enroll(zeynep, fa.CMPE215, 'approved', { scores: [75] });
  await enroll(zeynep, fa.TARH102, 'pending');
  await enroll(can, fa.MATH121, 'approved', { scores: [65, 70] });
  await enroll(can, fa.MATH123, 'approved');
  await enroll(can, fa.ENGR103, 'approved', { scores: [92] });
  await enroll(can, fa.ENGL121, 'approved');
  await enroll(can, fa.PHYS121, 'pending');

  // Six weeks of attendance (term starts Monday 21 September). These sections have taken attendance so
  // far, on one lecture day and, for courses with lab hours, one lab day; the two are counted separately.
  const P = 'present';
  const A = 'absent';
  const E = 'excused';
  const firstMeeting = { 1: '2026-09-21', 2: '2026-09-22', 3: '2026-09-23', 4: '2026-09-24', 5: '2026-09-25' };
  const attendanceSessions = {
    ELEE211: [[1, 'lecture'], [4, 'lab']],
    ELEE231: [[2, 'lecture'], [5, 'lab']],
    CMPE215: [[3, 'lecture'], [5, 'lab']],
    ENGR103: [[2, 'lecture'], [5, 'lab']],
    MATH225: [[2, 'lecture']],
    MATH121: [[1, 'lecture']],
  };
  const takeAttendance = async (StudentId, SectionId, day, Type, statuses) => {
    for (const [week, Status] of statuses.entries()) {
      const date = new Date(firstMeeting[day] + 'T00:00:00Z');
      date.setUTCDate(date.getUTCDate() + week * 7);
      await insert('Attendance', { SectionId, StudentId, SessionDate: date.toISOString().slice(0, 10), Type, Status });
    }
  };
  // [student, section code, lecture statuses, lab statuses]
  const attendance = [
    [ali, 'ELEE211', [P, P, A, P, P, P], [P, A, P, A, P, P]], // lectures 83% fine, labs 67%: below the 80% lab minimum
    [ali, 'ELEE231', [P, P, P, P, A, P], [P, P, P, P, P, P]],
    [ali, 'CMPE215', [P, P, P, E, P, P], [P, P, P, P, P, P]],
    [ali, 'MATH225', [P, A, P, A, P, A]], // 50%: below the 70% lecture minimum
    [zeynep, 'MATH121', [P, P, P, P, P, P]],
    [zeynep, 'ELEE211', [P, P, P, P, P, A], [P, P, P, P, P, P]],
    [zeynep, 'ELEE231', [P, A, P, P, P, P], [P, P, E, P, P, P]],
    [zeynep, 'CMPE215', [P, A, P, P, P, P], [P, P, P, P, P, P]],
    [can, 'MATH121', [P, P, P, A, P, P]],
    [can, 'ENGR103', [P, P, P, P, P, P], [P, P, P, A, P, P]],
  ];
  for (const [studentId, code, ...perType] of attendance) {
    for (const [i, [day, type]] of attendanceSessions[code].entries()) {
      await takeAttendance(studentId, fa[code], day, type, perType[i]);
    }
  }

  const bots = await seedBotStudents({
    insert,
    enroll,
    passwordHash,
    engineeringAdvisor: advisor,
    facultyAdvisors,
    facultySlugs,
    past,
    current: fa,
    meta,
    programSections,
    firstMeeting,
    // How many assessments are graded so far, and when attendance is taken, in this term's sections.
    gradedParts: { ELEE211: 1, CMPE215: 1, MATH225: 2, MATH121: 2, ENGR103: 1 },
    attendanceSessions,
  });
  console.log(`Added ${bots} bot students.`);

  await insert('Announcements', {
    SectionId: null,
    AuthorId: dean,
    Title: 'Welcome to the Fall 2026 semester',
    Body: 'Add/drop is open until the end of week six. Please make sure your advisor has approved all of your course registrations.',
  });
  await insert('Announcements', {
    SectionId: fa.CMPE215,
    AuthorId: ayse,
    Title: 'Midterm exam date',
    Body: 'The CMPE215 midterm will be held on 12 November during the Wednesday lecture. It covers sorting, stacks, queues and linked lists.',
  });
  await insert('Announcements', {
    SectionId: fa.MATH225,
    AuthorId: mehmet,
    Title: 'Quiz 2 next Tuesday',
    Body: 'Quiz 2 covers first-order linear equations and exact equations.',
  });
}

try {
  await applySchema();
  const imported = await importCsvData();
  console.log(
    `Imported from server/db/import: ${imported.faculties} faculties, ${imported.departments} departments, ` +
      `${imported.staff} staff, ${imported.courses} courses, ${imported.curriculum} curriculum entries.`,
  );
  await seed();
  // Engineering's rooms and lecturers' branches, and its full timetable (see schedule.js).
  const plan = await fillEngineering();
  console.log(`Scheduled Engineering: ${plan.after.sections} sections, ${plan.unplaced.length} could not be placed.`);
  // The audit log is kept across resets; note the reset in it.
  await query(
    `INSERT INTO dbo.AuditLog (Category, Action, Summary, Outcome)
     VALUES ('system', 'Database reset', 'The database was rebuilt with npm run db:reset: every record except this log was replaced by the demo data', 'success')`,
  );
  console.log(`Database reset complete. Every demo account uses the password: ${DEMO_PASSWORD}`);
} catch (err) {
  console.error('Database reset failed:', err.message);
  process.exitCode = 1;
} finally {
  await closePool();
}
