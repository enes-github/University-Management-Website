import { query } from '../db.js';

/** The faculty a staff member works in, or null for admins (who see every faculty). */
export async function facultyScope(req) {
  if (req.user.role === 'admin') return null;
  const [me] = await query(
    `SELECT ISNULL(u.FacultyId, d.FacultyId) AS facultyId
     FROM dbo.Users u LEFT JOIN dbo.Departments d ON d.DepartmentId = u.DepartmentId WHERE u.UserId = @id`,
    { id: req.user.id },
  );
  return me?.facultyId ?? null;
}
