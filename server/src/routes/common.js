// Routes available to every signed-in user.
import { Router } from 'express';
import { query, withTransaction } from '../db.js';
import { COURSE_KINDS, getCurrentTerm } from '../lib/academics.js';
import { HttpError, hasRole, parseId, requireRole, requireText } from '../lib/http.js';
import { assertNoTeachingClash, loadOfficeHours, parseOfficeHours, saveOfficeHours } from '../lib/officeHours.js';
import { facultyScope } from '../lib/scope.js';

const router = Router();

// With registration open/closed as it stands for the signed-in user's faculty.
router.get('/terms/current', async (req, res) => {
  res.json(await getCurrentTerm(undefined, req.user.id));
});

router.get('/departments', async (req, res) => {
  res.json(
    await query(
      `SELECT d.DepartmentId AS id, d.Code AS code, d.Name AS name, f.FacultyId AS facultyId, f.Code AS faculty, f.Name AS facultyName
       FROM dbo.Departments d LEFT JOIN dbo.Faculties f ON f.FacultyId = d.FacultyId
       ORDER BY f.Name, d.Name`,
    ),
  );
});

// Programs that have a curriculum, with their elective requirements.
router.get('/programs', async (req, res) => {
  const programs = await query(
    `SELECT d.Code AS code, d.Name AS name, f.Name AS faculty,
            (SELECT COUNT(*) FROM dbo.ProgramCourses pc WHERE pc.DepartmentId = d.DepartmentId) AS courses
     FROM dbo.Departments d LEFT JOIN dbo.Faculties f ON f.FacultyId = d.FacultyId
     WHERE EXISTS (SELECT 1 FROM dbo.ProgramCourses pc WHERE pc.DepartmentId = d.DepartmentId)
     ORDER BY d.Name`,
  );
  const requirements = await query(
    `SELECT d.Code AS program, r.Category AS category, r.Required AS required
     FROM dbo.ProgramRequirements r JOIN dbo.Departments d ON d.DepartmentId = r.DepartmentId`,
  );
  for (const p of programs) {
    p.requirements = Object.fromEntries(requirements.filter((r) => r.program === p.code).map((r) => [r.category, r.required]));
  }
  res.json(programs);
});

// ---- Office hours: every academic staff member sets their own ----

router.get('/office-hours', requireRole('faculty'), async (req, res) => {
  res.json((await loadOfficeHours([req.user.id])).get(req.user.id));
});

// Body: { slots: [{ day, startTime, endTime, location }] } replaces all of the user's office hours.
router.put('/office-hours', requireRole('faculty'), async (req, res) => {
  const slots = parseOfficeHours(req.body?.slots);
  await withTransaction(async (tx) => {
    await assertNoTeachingClash(req.user.id, slots, tx);
    await saveOfficeHours(req.user.id, slots, tx);
  });
  res.json({ ok: true });
});

// ---- Courses ----

// ?program=CMPE adds each course's semester and category in that program's curriculum;
// ?pool=UE lists only the university electives.
router.get('/courses', async (req, res) => {
  const program = typeof req.query.program === 'string' ? req.query.program.toUpperCase() : null;
  const onlyUniversityElectives = req.query.pool === 'UE';
  const courses = await query(
    `SELECT c.CourseId AS id, c.Code AS code, c.Title AS title, c.Credits AS credits, c.Ects AS ects,
            c.Kind AS kind,
            c.Description AS description, d.Code AS department, d.Name AS departmentName, f.Code AS faculty,
            f.Name AS facultyName,
            pc.Semester AS semester, pc.Category AS category,
            CAST(CASE WHEN ue.CourseId IS NULL THEN 0 ELSE 1 END AS BIT) AS universityElective,
            (SELECT STRING_AGG(p.Code, ', ') FROM dbo.CoursePrerequisites cp
               JOIN dbo.Courses p ON p.CourseId = cp.PrerequisiteId
             WHERE cp.CourseId = c.CourseId) AS prerequisites
     FROM dbo.Courses c
     JOIN dbo.Departments d ON d.DepartmentId = c.DepartmentId
     LEFT JOIN dbo.Faculties f ON f.FacultyId = d.FacultyId
     LEFT JOIN dbo.ProgramCourses pc ON pc.CourseId = c.CourseId
       AND pc.DepartmentId = (SELECT DepartmentId FROM dbo.Departments WHERE Code = @program)
     LEFT JOIN dbo.UniversityElectives ue ON ue.CourseId = c.CourseId
     WHERE @onlyUe = 0 OR ue.CourseId IS NOT NULL
     ORDER BY c.Code`,
    { program, onlyUe: onlyUniversityElectives ? 1 : 0 },
  );
  res.json(courses);
});

// Adds a course to, or removes it from, the university elective list. Body: { value: true | false }.
// Deans manage their own faculty's courses; admins any course.
router.put('/courses/:id/university-elective', requireRole('dean', 'admin'), async (req, res) => {
  const courseId = parseId(req.params.id);
  const [course] = await query(
    `SELECT c.Code AS code, d.FacultyId AS facultyId FROM dbo.Courses c
     JOIN dbo.Departments d ON d.DepartmentId = c.DepartmentId WHERE c.CourseId = @courseId`,
    { courseId },
  );
  if (!course) throw new HttpError(404, 'Course not found');
  const facultyId = await facultyScope(req);
  if (facultyId != null && course.facultyId !== facultyId) {
    throw new HttpError(403, `${course.code} belongs to another faculty`);
  }
  if (req.body?.value) {
    await query(
      `IF NOT EXISTS (SELECT 1 FROM dbo.UniversityElectives WHERE CourseId = @courseId)
         INSERT INTO dbo.UniversityElectives (CourseId) VALUES (@courseId)`,
      { courseId },
    );
  } else {
    await query('DELETE FROM dbo.UniversityElectives WHERE CourseId = @courseId', { courseId });
  }
  res.json({ ok: true });
});

// Deans add courses to their own faculty's departments; admins to any department.
router.post('/courses', requireRole('dean', 'admin'), async (req, res) => {
  const body = req.body ?? {};
  const code = requireText(body.code, 'Course code', 10).toUpperCase().replace(/\s+/g, '');
  const title = requireText(body.title, 'Title', 150);
  const credits = Number(body.credits);
  if (!Number.isInteger(credits) || credits < 1 || credits > 30) throw new HttpError(400, 'Credits must be between 1 and 30');
  const ects = Number(body.ects);
  if (!Number.isInteger(ects) || ects < 1 || ects > 30) throw new HttpError(400, 'ECTS must be between 1 and 30');
  const kind = body.kind ?? 'lecture';
  if (!COURSE_KINDS.includes(kind)) throw new HttpError(400, 'Course type must be lecture, lab or hybrid');
  const departmentId = parseId(body.departmentId);
  const description = typeof body.description === 'string' ? body.description.trim().slice(0, 1000) || null : null;
  const prerequisiteIds = [...new Set((body.prerequisiteIds ?? []).map(parseId))];

  const facultyId = await facultyScope(req);
  if (facultyId != null) {
    const [department] = await query('SELECT FacultyId AS facultyId FROM dbo.Departments WHERE DepartmentId = @departmentId', { departmentId });
    if (!department) throw new HttpError(404, 'Department not found');
    if (department.facultyId !== facultyId) throw new HttpError(403, "You can only add courses to your own faculty's departments");
  }

  const id = await withTransaction(async (tx) => {
    const [{ id }] = await query(
      `INSERT INTO dbo.Courses (DepartmentId, Code, Title, Credits, Ects, Kind, Description)
       OUTPUT INSERTED.CourseId AS id
       VALUES (@departmentId, @code, @title, @credits, @ects, @kind, @description)`,
      { departmentId, code, title, credits, ects, kind, description },
      tx,
    );
    for (const prerequisiteId of prerequisiteIds) {
      await query(
        'INSERT INTO dbo.CoursePrerequisites (CourseId, PrerequisiteId) VALUES (@id, @prerequisiteId)',
        { id, prerequisiteId },
        tx,
      );
    }
    return id;
  });
  res.status(201).json({ id });
});

// ---- Announcements ----

// Everything the user may read: university-wide posts plus posts in sections they attend or teach.
// ?sectionId=… narrows the list to one section.
router.get('/announcements', async (req, res) => {
  const sectionId = req.query.sectionId ? parseId(req.query.sectionId) : null;
  const announcements = await query(
    `SELECT TOP 100 a.AnnouncementId AS id, a.Title AS title, a.Body AS body, a.CreatedAt AS createdAt,
            a.EditedAt AS editedAt, a.AuthorId AS authorId, a.SectionId AS sectionId,
            u.FirstName + ' ' + u.LastName AS author, c.Code AS courseCode
     FROM dbo.Announcements a
     JOIN dbo.Users u ON u.UserId = a.AuthorId
     LEFT JOIN dbo.Sections s ON s.SectionId = a.SectionId
     LEFT JOIN dbo.Courses c ON c.CourseId = s.CourseId
     WHERE (a.SectionId IS NULL
            OR a.SectionId IN (SELECT SectionId FROM dbo.Enrollments WHERE StudentId = @userId AND Status = 'approved')
            OR s.InstructorId = @userId)
       AND (@sectionId IS NULL OR a.SectionId = @sectionId)
     ORDER BY a.CreatedAt DESC`,
    { userId: req.user.id, sectionId },
  );
  res.json(announcements);
});

async function loadOwnAnnouncement(req) {
  const id = parseId(req.params.id);
  const [announcement] = await query('SELECT AuthorId AS authorId FROM dbo.Announcements WHERE AnnouncementId = @id', {
    id,
  });
  if (!announcement) throw new HttpError(404, 'Announcement not found');
  if (announcement.authorId !== req.user.id && req.user.role !== 'admin') {
    throw new HttpError(403, 'You can only change your own announcements');
  }
  return id;
}

router.put('/announcements/:id', async (req, res) => {
  const id = await loadOwnAnnouncement(req);
  const title = requireText(req.body?.title, 'Title', 150);
  const text = requireText(req.body?.body, 'Message');
  await query(
    'UPDATE dbo.Announcements SET Title = @title, Body = @text, EditedAt = SYSUTCDATETIME() WHERE AnnouncementId = @id',
    { id, title, text },
  );
  res.json({ ok: true });
});

router.delete('/announcements/:id', async (req, res) => {
  const id = await loadOwnAnnouncement(req);
  await query('DELETE FROM dbo.Announcements WHERE AnnouncementId = @id', { id });
  res.json({ ok: true });
});

router.post('/announcements', requireRole('faculty', 'dean', 'admin'), async (req, res) => {
  const body = req.body ?? {};
  const title = requireText(body.title, 'Title', 150);
  const text = requireText(body.body, 'Message');
  const sectionId = body.sectionId == null ? null : parseId(body.sectionId);

  if (sectionId === null) {
    if (!hasRole(req.user, 'dean', 'admin')) throw new HttpError(403, 'Lecturers can only post announcements to their own sections');
  } else {
    const [section] = await query('SELECT InstructorId AS instructorId FROM dbo.Sections WHERE SectionId = @sectionId', {
      sectionId,
    });
    if (!section) throw new HttpError(404, 'Section not found');
    if (req.user.role !== 'admin' && section.instructorId !== req.user.id) {
      throw new HttpError(403, 'You can only post to sections you teach');
    }
  }

  const [{ id }] = await query(
    `INSERT INTO dbo.Announcements (SectionId, AuthorId, Title, Body)
     OUTPUT INSERTED.AnnouncementId AS id VALUES (@sectionId, @authorId, @title, @text)`,
    { sectionId, authorId: req.user.id, title, text },
  );
  res.status(201).json({ id });
});

export default router;
