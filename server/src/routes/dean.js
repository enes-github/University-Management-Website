import { Router } from 'express';
import { query } from '../db.js';
import { getCurrentTerm } from '../lib/academics.js';
import { HttpError, parseId, requireRole } from '../lib/http.js';
import { facultyScope } from '../lib/scope.js';

const router = Router();
router.use(requireRole('dean', 'admin'));

// Deans see their own faculty's departments; admins every department.
router.get('/overview', async (req, res) => {
  const term = await getCurrentTerm();
  const facultyId = await facultyScope(req);
  const departments = await query(
    `SELECT d.DepartmentId AS id, d.Code AS code, d.Name AS name,
            (SELECT f.Name FROM dbo.Faculties f WHERE f.FacultyId = d.FacultyId) AS faculty,
            (SELECT COUNT(*) FROM dbo.Users u WHERE u.DepartmentId = d.DepartmentId
               AND u.Role = 'student' AND u.IsActive = 1) AS students,
            (SELECT COUNT(*) FROM dbo.Users u WHERE u.DepartmentId = d.DepartmentId
               AND u.Role = 'faculty' AND u.IsActive = 1) AS staff,
            (SELECT COUNT(*) FROM dbo.Courses c WHERE c.DepartmentId = d.DepartmentId) AS courses,
            (SELECT COUNT(*) FROM dbo.Sections s JOIN dbo.Courses c ON c.CourseId = s.CourseId
             WHERE c.DepartmentId = d.DepartmentId AND s.TermId = @termId) AS sections,
            (SELECT COUNT(*) FROM dbo.Enrollments e JOIN dbo.Sections s ON s.SectionId = e.SectionId
               JOIN dbo.Courses c ON c.CourseId = s.CourseId
             WHERE c.DepartmentId = d.DepartmentId AND s.TermId = @termId AND e.Status = 'approved') AS registrations,
            (SELECT COUNT(*) FROM dbo.Enrollments e JOIN dbo.Sections s ON s.SectionId = e.SectionId
               JOIN dbo.Courses c ON c.CourseId = s.CourseId
             WHERE c.DepartmentId = d.DepartmentId AND s.TermId = @termId AND e.Status = 'pending') AS pendingRegistrations
     FROM dbo.Departments d
     WHERE @facultyId IS NULL OR d.FacultyId = @facultyId
     ORDER BY faculty, d.Code`,
    { termId: term?.id ?? 0, facultyId },
  );
  // Most staff outside Engineering belong to their faculty rather than to one department.
  const [{ facultyStaff }] = await query(
    `SELECT COUNT(*) AS facultyStaff FROM dbo.Users u
     WHERE u.DepartmentId IS NULL AND u.FacultyId IS NOT NULL AND u.Role = 'faculty' AND u.IsActive = 1
       AND (@facultyId IS NULL OR u.FacultyId = @facultyId)`,
    { facultyId },
  );
  const [faculty] = facultyId ? await query('SELECT Name AS name FROM dbo.Faculties WHERE FacultyId = @facultyId', { facultyId }) : [];
  res.json({ term, faculty: faculty?.name ?? null, departments, facultyStaff });
});

// ---- Registration period, per faculty ----
// Deans open and close course registration for their own faculty in the current term; admins for any.

router.get('/registration', async (req, res) => {
  const term = await getCurrentTerm();
  if (!term) throw new HttpError(404, 'No active term has been set up yet');
  const facultyId = await facultyScope(req);
  const faculties = await query(
    `SELECT f.FacultyId AS id, f.Code AS code, f.Name AS name,
            ISNULL(fr.IsOpen, t.RegistrationOpen) AS isOpen, fr.ChangedAt AS changedAt,
            u.FirstName + ' ' + u.LastName AS changedBy
     FROM dbo.Faculties f
     CROSS JOIN dbo.Terms t
     LEFT JOIN dbo.FacultyRegistration fr ON fr.TermId = t.TermId AND fr.FacultyId = f.FacultyId
     LEFT JOIN dbo.Users u ON u.UserId = fr.ChangedBy
     WHERE t.TermId = @termId AND (@facultyId IS NULL OR f.FacultyId = @facultyId)
     ORDER BY f.Name`,
    { termId: term.id, facultyId },
  );
  res.json({ term: { id: term.id, name: term.name }, faculties: faculties.map(({ isOpen, ...f }) => ({ ...f, open: isOpen })) });
});

// Body: { open: boolean, facultyId?: number }. Deans always change their own faculty; admins may name
// a faculty or leave it out to change every faculty at once.
router.put('/registration', async (req, res) => {
  const open = req.body?.open;
  if (typeof open !== 'boolean') throw new HttpError(400, 'open must be true or false');
  const term = await getCurrentTerm();
  if (!term) throw new HttpError(404, 'No active term has been set up yet');
  const own = await facultyScope(req);
  if (req.user.role !== 'admin' && own == null) throw new HttpError(403, 'Your account is not linked to a faculty');
  const facultyIds =
    own != null
      ? [own]
      : req.body?.facultyId
        ? [parseId(req.body.facultyId)]
        : (await query('SELECT FacultyId AS id FROM dbo.Faculties')).map((f) => f.id);
  for (const facultyId of facultyIds) {
    await query(
      `MERGE dbo.FacultyRegistration AS target
       USING (SELECT @termId AS TermId, @facultyId AS FacultyId) AS src
         ON target.TermId = src.TermId AND target.FacultyId = src.FacultyId
       WHEN MATCHED THEN UPDATE SET IsOpen = @open, ChangedBy = @userId, ChangedAt = SYSUTCDATETIME()
       WHEN NOT MATCHED THEN INSERT (TermId, FacultyId, IsOpen, ChangedBy) VALUES (@termId, @facultyId, @open, @userId);`,
      { termId: term.id, facultyId, open, userId: req.user.id },
    );
  }
  res.json({ ok: true, faculties: facultyIds.length });
});

export default router;
