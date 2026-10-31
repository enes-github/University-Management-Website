// Assigning students to academic advisors. Coordinators and deans work within their own faculty (its
// advisors and the students of its programs); admins, and staff with no faculty, see everything.
import { Router } from 'express';
import { query, withTransaction } from '../db.js';
import { getCurrentTerm, studentSemester } from '../lib/academics.js';
import { HttpError, parseId, requireRole } from '../lib/http.js';
import { loadOfficeHours } from '../lib/officeHours.js';
import { HAS_ROLE_SQL } from '../lib/roles.js';
import { facultyScope } from '../lib/scope.js';

const router = Router();
router.use(requireRole('coordinator', 'dean', 'admin'));

const ADVISOR_SQL = `SELECT u.UserId AS id, u.Title AS title, u.FirstName + ' ' + u.LastName AS name, u.Email AS email,
         ISNULL(d.Code, f.Code) AS department, ISNULL(d.Name, f.Name) AS departmentName, f.Name AS facultyName,
         (SELECT COUNT(*) FROM dbo.Students st JOIN dbo.Users su ON su.UserId = st.UserId
          WHERE st.AdvisorId = u.UserId AND su.IsActive = 1) AS advisees
  FROM dbo.Users u
  LEFT JOIN dbo.Departments d ON d.DepartmentId = u.DepartmentId
  LEFT JOIN dbo.Faculties f ON f.FacultyId = ISNULL(u.FacultyId, d.FacultyId)
  WHERE u.IsActive = 1 AND ${HAS_ROLE_SQL('u', "'advisor'")}
    AND (@facultyId IS NULL OR f.FacultyId = @facultyId)`;

const STUDENT_SQL = `SELECT st.UserId AS id, st.StudentNumber AS studentNumber, u.FirstName + ' ' + u.LastName AS name,
         u.Email AS email, st.EnrollmentYear AS enrollmentYear, d.Code AS program, d.Name AS programName,
         f.Name AS facultyName, st.AdvisorId AS advisorId, a.FirstName + ' ' + a.LastName AS advisor
  FROM dbo.Students st
  JOIN dbo.Users u ON u.UserId = st.UserId
  LEFT JOIN dbo.Departments d ON d.DepartmentId = u.DepartmentId
  LEFT JOIN dbo.Faculties f ON f.FacultyId = d.FacultyId
  LEFT JOIN dbo.Users a ON a.UserId = st.AdvisorId
  WHERE u.IsActive = 1 AND (@facultyId IS NULL OR d.FacultyId = @facultyId)`;

async function withSemesters(students) {
  const term = await getCurrentTerm();
  return students.map((s) => ({ ...s, semester: studentSemester(s.enrollmentYear, term) }));
}

/** Loads an advisor the signed-in user may manage, or refuses. */
async function loadAdvisor(req, facultyId) {
  const [advisor] = await query(`${ADVISOR_SQL} AND u.UserId = @id`, { facultyId, id: parseId(req.params.id) });
  if (!advisor) throw new HttpError(404, 'Advisor not found in your faculty');
  return advisor;
}

router.get('/advisors', async (req, res) => {
  const facultyId = await facultyScope(req);
  res.json(await query(`${ADVISOR_SQL} ORDER BY u.LastName, u.FirstName`, { facultyId }));
});

// One advisor with their office hours and current advisees.
router.get('/advisors/:id', async (req, res) => {
  const facultyId = await facultyScope(req);
  const advisor = await loadAdvisor(req, facultyId);
  advisor.officeHours = (await loadOfficeHours([advisor.id])).get(advisor.id);
  // Everyone they advise, even students of another faculty, so nobody is hidden from the list.
  const students = await query(
    `${STUDENT_SQL.replace('AND (@facultyId IS NULL OR d.FacultyId = @facultyId)', '')} AND st.AdvisorId = @id
     ORDER BY u.LastName, u.FirstName`,
    { id: advisor.id },
  );
  res.json({ advisor, students: await withSemesters(students) });
});

// Students who can be given an advisor: those of the faculty's programs, with their current advisor.
router.get('/students', async (req, res) => {
  const facultyId = await facultyScope(req);
  const students = await query(`${STUDENT_SQL} ORDER BY d.Code, u.LastName, u.FirstName`, { facultyId });
  res.json(await withSemesters(students));
});

/** Refuses students outside the user's faculty. */
async function assertStudentsInScope(studentIds, facultyId, tx) {
  const found = await query(
    `${STUDENT_SQL} AND st.UserId IN (SELECT CAST(value AS INT) FROM STRING_SPLIT(@ids, ','))`,
    { facultyId, ids: studentIds.join(',') },
    tx,
  );
  if (found.length !== studentIds.length) throw new HttpError(403, 'Some of the chosen students are not in your faculty');
}

const parseStudentIds = (body) => {
  const ids = [...new Set((body?.studentIds ?? []).map(parseId))];
  if (!ids.length) throw new HttpError(400, 'Choose at least one student');
  return ids;
};

// Body: { studentIds: [...] }. Gives the students this advisor, replacing any advisor they had.
router.put('/advisors/:id/students', async (req, res) => {
  const facultyId = await facultyScope(req);
  const advisor = await loadAdvisor(req, facultyId);
  const studentIds = parseStudentIds(req.body);
  await withTransaction(async (tx) => {
    await assertStudentsInScope(studentIds, facultyId, tx);
    await query(
      `UPDATE dbo.Students SET AdvisorId = @advisorId
       WHERE UserId IN (SELECT CAST(value AS INT) FROM STRING_SPLIT(@ids, ','))`,
      { advisorId: advisor.id, ids: studentIds.join(',') },
      tx,
    );
  });
  res.json({ ok: true, assigned: studentIds.length });
});

// Body: { studentIds: [...] }. Takes the students away from this advisor, leaving them without one.
router.delete('/advisors/:id/students', async (req, res) => {
  const facultyId = await facultyScope(req);
  const advisor = await loadAdvisor(req, facultyId);
  const studentIds = parseStudentIds(req.body);
  await withTransaction(async (tx) => {
    await assertStudentsInScope(studentIds, facultyId, tx);
    await query(
      `UPDATE dbo.Students SET AdvisorId = NULL
       WHERE AdvisorId = @advisorId AND UserId IN (SELECT CAST(value AS INT) FROM STRING_SPLIT(@ids, ','))`,
      { advisorId: advisor.id, ids: studentIds.join(',') },
      tx,
    );
  });
  res.json({ ok: true });
});

export default router;
