import { Router } from 'express';
import { query, withTransaction } from '../db.js';
import { CATEGORY_SQL, attachMeetings, programJoin, summarizeAttendance } from '../lib/academics.js';
import { loadOfficeHours } from '../lib/officeHours.js';
import { HttpError, parseId, requireRole } from '../lib/http.js';
import {
  addEnrollment,
  dropEnrollment,
  loadProgress,
  loadComparison,
  loadTranscript,
  offeredSections,
  requireCurrentTerm,
  submitPlan,
} from '../lib/registration.js';

const router = Router();
router.use(requireRole('student'));

// Sections offered this term, with the student's own registration status.
router.get('/sections', async (req, res) => {
  res.json(await offeredSections(req.user.id));
});

// The student's whole plan for the term at once: { sectionIds: [...] }. New courses wait for the advisor.
router.put('/registration', async (req, res) => {
  const ids = req.body?.sectionIds;
  if (!Array.isArray(ids)) throw new HttpError(400, 'sectionIds must be a list');
  if (ids.length > 20) throw new HttpError(400, 'Too many courses');
  res.json(await submitPlan({ studentId: req.user.id, sectionIds: [...new Set(ids.map(parseId))] }));
});

router.post('/enrollments', async (req, res) => {
  const sectionId = parseId(req.body?.sectionId);
  await withTransaction((tx) => addEnrollment(tx, { studentId: req.user.id, sectionId }));
  res.status(201).json({ ok: true });
});

router.delete('/enrollments/:id', async (req, res) => {
  await dropEnrollment({ studentId: req.user.id, enrollmentId: parseId(req.params.id) });
  res.json({ ok: true });
});

// The student's academic advisor with contact details and office hours (null if none is assigned).
router.get('/advisor', async (req, res) => {
  const [advisor] = await query(
    `SELECT a.UserId AS id, a.Title AS title, a.FirstName + ' ' + a.LastName AS name, a.Email AS email,
            ISNULL(d.Name, f.Name) AS department
     FROM dbo.Students st
     JOIN dbo.Users a ON a.UserId = st.AdvisorId
     LEFT JOIN dbo.Departments d ON d.DepartmentId = a.DepartmentId
     LEFT JOIN dbo.Faculties f ON f.FacultyId = ISNULL(a.FacultyId, d.FacultyId)
     WHERE st.UserId = @studentId`,
    { studentId: req.user.id },
  );
  if (!advisor) return res.json(null);
  advisor.officeHours = (await loadOfficeHours([advisor.id])).get(advisor.id);
  res.json(advisor);
});

router.get('/transcript', async (req, res) => {
  res.json(await loadTranscript(req.user.id));
});

// Averages to compare the student's grades with (program, faculty, university, terms, class sections).
router.get('/comparison', async (req, res) => {
  res.json(await loadComparison(req.user.id));
});

// Degree progress: the student's curriculum with the status of every course, plus elective counts.
router.get('/progress', async (req, res) => {
  res.json(await loadProgress(req.user.id));
});

router.get('/schedule', async (req, res) => {
  const term = await requireCurrentTerm();
  const sections = await query(
    `SELECT s.SectionId AS id, e.Status AS status, c.Code AS code, c.Title AS title, c.Credits AS credits,
            c.Ects AS ects, c.Kind AS kind, s.SectionNumber AS sectionNumber, s.Room AS room,
            ISNULL(i.FirstName + ' ' + i.LastName, 'TBA') AS instructor, ${CATEGORY_SQL} AS category
     FROM dbo.Enrollments e
     JOIN dbo.Sections s ON s.SectionId = e.SectionId
     JOIN dbo.Courses c ON c.CourseId = s.CourseId
     LEFT JOIN dbo.Users i ON i.UserId = s.InstructorId
     ${programJoin('@studentId')}
     WHERE e.StudentId = @studentId AND s.TermId = @termId AND e.Status IN ('pending', 'approved')
     ORDER BY c.Code`,
    { studentId: req.user.id, termId: term.id },
  );
  res.json({ term, sections: await attachMeetings(sections) });
});

// One course page: section details, the student's scores, grade and full attendance history.
router.get('/courses/:sectionId', async (req, res) => {
  const sectionId = parseId(req.params.sectionId);
  const [course] = await query(
    `SELECT s.SectionId AS id, c.Code AS code, c.Title AS title, c.Credits AS credits, c.Ects AS ects,
            c.Description AS description, c.Kind AS kind,
            s.SectionNumber AS sectionNumber, s.Room AS room, t.Name AS term, t.IsCurrent AS isCurrent,
            ISNULL(i.FirstName + ' ' + i.LastName, 'TBA') AS instructor, i.Email AS instructorEmail, i.UserId AS instructorId,
            e.Status AS status, e.LetterGrade AS grade, e.FinalScore AS finalScore
     FROM dbo.Enrollments e
     JOIN dbo.Sections s ON s.SectionId = e.SectionId
     JOIN dbo.Courses c ON c.CourseId = s.CourseId
     JOIN dbo.Terms t ON t.TermId = s.TermId
     LEFT JOIN dbo.Users i ON i.UserId = s.InstructorId
     WHERE e.SectionId = @sectionId AND e.StudentId = @studentId AND e.Status IN ('pending', 'approved')`,
    { sectionId, studentId: req.user.id },
  );
  if (!course) throw new HttpError(404, 'You are not registered for this course');

  const attendance = await query(
    `SELECT CONVERT(char(10), SessionDate, 23) AS date, Type AS type, Status AS status
     FROM dbo.Attendance WHERE SectionId = @sectionId AND StudentId = @studentId
     ORDER BY SessionDate DESC, Type`,
    { sectionId, studentId: req.user.id },
  );
  const assessments = await query(
    `SELECT a.AssessmentId AS id, a.Name AS name, a.Weight AS weight, sc.Score AS score
     FROM dbo.Assessments a
     LEFT JOIN dbo.AssessmentScores sc ON sc.AssessmentId = a.AssessmentId AND sc.StudentId = @studentId
     WHERE a.SectionId = @sectionId
     ORDER BY a.SortOrder, a.AssessmentId`,
    { sectionId, studentId: req.user.id },
  );
  const [withMeetings] = await attachMeetings([course]);
  withMeetings.attendance = summarizeAttendance(course.kind, attendance);
  withMeetings.instructorOfficeHours = course.instructorId ? (await loadOfficeHours([course.instructorId])).get(course.instructorId) : [];
  res.json({ course: withMeetings, attendance, assessments });
});

// This term's attendance per course, with lecture and lab sessions counted separately.
router.get('/attendance', async (req, res) => {
  const term = await requireCurrentTerm();
  const courses = await query(
    `SELECT s.SectionId AS sectionId, c.Code AS code, c.Title AS title, c.Kind AS kind
     FROM dbo.Enrollments e
     JOIN dbo.Sections s ON s.SectionId = e.SectionId AND s.TermId = @termId
     JOIN dbo.Courses c ON c.CourseId = s.CourseId
     WHERE e.StudentId = @studentId AND e.Status = 'approved'
     ORDER BY c.Code`,
    { studentId: req.user.id, termId: term.id },
  );
  const rows = await query(
    `SELECT a.SectionId AS sectionId, a.Type AS type, a.Status AS status
     FROM dbo.Attendance a JOIN dbo.Sections s ON s.SectionId = a.SectionId AND s.TermId = @termId
     WHERE a.StudentId = @studentId`,
    { studentId: req.user.id, termId: term.id },
  );
  for (const course of courses) {
    course.parts = summarizeAttendance(course.kind, rows.filter((r) => r.sectionId === course.sectionId));
  }
  res.json({ term, courses });
});

export default router;
