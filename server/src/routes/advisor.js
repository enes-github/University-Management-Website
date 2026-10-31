import { Router } from 'express';
import { query, withTransaction } from '../db.js';
import { getCurrentTerm, studentSemester, summarize } from '../lib/academics.js';
import { HttpError, parseId, requireRole } from '../lib/http.js';
import { addEnrollment, dropEnrollment, loadComparison, loadProgress, loadTranscript, offeredSections } from '../lib/registration.js';

const router = Router();
router.use(requireRole('advisor'));

router.get('/students', async (req, res) => {
  const term = await getCurrentTerm();
  const students = await query(
    `SELECT st.UserId AS id, st.StudentNumber AS studentNumber, u.FirstName + ' ' + u.LastName AS name,
            u.FirstName AS firstName, u.LastName AS lastName,
            u.Email AS email, st.EnrollmentYear AS enrollmentYear, d.Code AS program, d.Name AS programName,
            f.Name AS facultyName,
            (SELECT ISNULL(SUM(c.Credits), 0) FROM dbo.Enrollments e
               JOIN dbo.Sections s ON s.SectionId = e.SectionId JOIN dbo.Courses c ON c.CourseId = s.CourseId
             WHERE e.StudentId = st.UserId AND s.TermId = @termId AND e.Status = 'approved') AS currentCredits,
            (SELECT COUNT(*) FROM dbo.Enrollments e JOIN dbo.Sections s ON s.SectionId = e.SectionId
             WHERE e.StudentId = st.UserId AND s.TermId = @termId AND e.Status = 'pending') AS pendingRequests
     FROM dbo.Students st
     JOIN dbo.Users u ON u.UserId = st.UserId
     LEFT JOIN dbo.Departments d ON d.DepartmentId = u.DepartmentId
     LEFT JOIN dbo.Faculties f ON f.FacultyId = d.FacultyId
     WHERE st.AdvisorId = @advisorId AND u.IsActive = 1
     ORDER BY u.LastName, u.FirstName`,
    { advisorId: req.user.id, termId: term?.id ?? 0 },
  );

  const grades = await query(
    `SELECT e.StudentId AS studentId, c.CourseId AS courseId, c.Credits AS credits, c.Ects AS ects, e.LetterGrade AS grade
     FROM dbo.Enrollments e
     JOIN dbo.Students st ON st.UserId = e.StudentId
     JOIN dbo.Sections s ON s.SectionId = e.SectionId
     JOIN dbo.Courses c ON c.CourseId = s.CourseId
     JOIN dbo.Terms t ON t.TermId = s.TermId
     WHERE st.AdvisorId = @advisorId AND e.Status = 'approved' AND e.LetterGrade IS NOT NULL
     ORDER BY t.StartDate`,
    { advisorId: req.user.id },
  );
  for (const student of students) {
    Object.assign(student, summarize(grades.filter((g) => g.studentId === student.id)));
    student.semester = studentSemester(student.enrollmentYear, term);
  }
  res.json(students);
});

// Pending registrations of all advisees in the current term, oldest first.
router.get('/requests', async (req, res) => {
  const requests = await query(
    `SELECT e.EnrollmentId AS id, e.RequestedAt AS requestedAt, st.UserId AS studentId,
            st.StudentNumber AS studentNumber, u.FirstName + ' ' + u.LastName AS studentName,
            c.Code AS code, c.Title AS title, c.Credits AS credits, c.Ects AS ects,
            s.SectionNumber AS sectionNumber, t.Name AS term
     FROM dbo.Enrollments e
     JOIN dbo.Students st ON st.UserId = e.StudentId
     JOIN dbo.Users u ON u.UserId = st.UserId
     JOIN dbo.Sections s ON s.SectionId = e.SectionId
     JOIN dbo.Courses c ON c.CourseId = s.CourseId
     JOIN dbo.Terms t ON t.TermId = s.TermId
     WHERE st.AdvisorId = @advisorId AND e.Status = 'pending' AND t.IsCurrent = 1
     ORDER BY u.LastName, u.FirstName, c.Code`,
    { advisorId: req.user.id },
  );
  res.json(requests);
});

// Approve or reject several pending registrations at once, e.g. a student's whole semester.
// Body: { decision: 'approved' | 'rejected', enrollmentIds: [...] }
router.post('/requests/decision', async (req, res) => {
  const decision = req.body?.decision;
  if (decision !== 'approved' && decision !== 'rejected') {
    throw new HttpError(400, 'Decision must be "approved" or "rejected"');
  }
  const ids = req.body?.enrollmentIds;
  if (!Array.isArray(ids) || ids.length === 0) throw new HttpError(400, 'Choose at least one registration');
  const enrollmentIds = [...new Set(ids.map(parseId))];

  const updated = await withTransaction(async (tx) => {
    let count = 0;
    for (const enrollmentId of enrollmentIds) {
      const rows = await query(
        `UPDATE e SET Status = @decision, DecidedAt = SYSUTCDATETIME(), DecidedBy = @advisorId
         OUTPUT INSERTED.EnrollmentId AS id
         FROM dbo.Enrollments e JOIN dbo.Students st ON st.UserId = e.StudentId
         WHERE e.EnrollmentId = @enrollmentId AND st.AdvisorId = @advisorId AND e.Status = 'pending'`,
        { decision, advisorId: req.user.id, enrollmentId },
        tx,
      );
      count += rows.length;
    }
    if (count !== enrollmentIds.length) {
      throw new HttpError(409, 'Some of these requests were already decided or are not your students. Refresh and try again.');
    }
    return count;
  });
  res.json({ updated });
});

/** Loads one of the signed-in advisor's students, or fails. */
async function loadAdvisee(req) {
  const studentId = parseId(req.params.id);
  const [student] = await query(
    `SELECT st.UserId AS id, st.StudentNumber AS studentNumber, u.FirstName AS firstName, u.LastName AS lastName,
            u.Email AS email, st.EnrollmentYear AS enrollmentYear, d.Code AS program, d.Name AS programName,
            f.Name AS facultyName
     FROM dbo.Students st
     JOIN dbo.Users u ON u.UserId = st.UserId
     LEFT JOIN dbo.Departments d ON d.DepartmentId = u.DepartmentId
     LEFT JOIN dbo.Faculties f ON f.FacultyId = d.FacultyId
     WHERE st.UserId = @studentId AND st.AdvisorId = @advisorId`,
    { studentId, advisorId: req.user.id },
  );
  if (!student) throw new HttpError(404, 'This student is not one of your advisees');
  return student;
}

// Everything the advisor needs to plan a student's semester.
router.get('/students/:id', async (req, res) => {
  const student = await loadAdvisee(req);
  const [offered, transcript, progress, comparison] = await Promise.all([
    offeredSections(student.id),
    loadTranscript(student.id),
    loadProgress(student.id),
    loadComparison(student.id),
  ]);
  student.semester = studentSemester(student.enrollmentYear, offered.term);
  res.json({ student, ...offered, transcript, progress, averages: comparison.gpa });
});

// The advisor adds a course for the student; it is approved straight away.
router.post('/students/:id/enrollments', async (req, res) => {
  const student = await loadAdvisee(req);
  const sectionId = parseId(req.body?.sectionId);
  const section = await withTransaction((tx) =>
    addEnrollment(tx, { studentId: student.id, sectionId, advisorId: req.user.id, subject: student.firstName }),
  );
  res.status(201).json({ ok: true, code: section.code });
});

router.delete('/students/:id/enrollments/:enrollmentId', async (req, res) => {
  const student = await loadAdvisee(req);
  await dropEnrollment({ studentId: student.id, enrollmentId: parseId(req.params.enrollmentId), byAdvisor: true });
  res.json({ ok: true });
});

export default router;
