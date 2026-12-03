import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { query } from '../db.js';
import { HttpError, authenticate } from '../lib/http.js';
import { DUTIES_SQL, primaryRole, rolesOf } from '../lib/roles.js';

const router = Router();

const USER_COLUMNS = `u.UserId AS id, u.Email AS email, u.Title AS title, u.FirstName AS firstName, u.LastName AS lastName,
  u.Role AS role, ${DUTIES_SQL('u')} AS duties, d.Code AS department, f.Code AS faculty, f.Name AS facultyName, s.StudentNumber AS studentNumber`;
const USER_JOINS = `LEFT JOIN dbo.Departments d ON d.DepartmentId = u.DepartmentId
  LEFT JOIN dbo.Faculties f ON f.FacultyId = ISNULL(u.FacultyId, d.FacultyId)
  LEFT JOIN dbo.Students s ON s.UserId = u.UserId`;

/** A user row with `roles` (base role and duties) and `role`, the one they are shown as. */
function withRoles({ duties, ...user }) {
  const roles = rolesOf(user.role, duties);
  return { ...user, roles, role: primaryRole(roles) };
}

// Demo accounts for the login page. Never exposed in production.
router.get('/demo-accounts', async (req, res) => {
  if (process.env.NODE_ENV === 'production') return res.json([]);
  const accounts = await query(
    `SELECT u.Email AS email, u.FirstName + ' ' + u.LastName AS name, u.Role AS role, ${DUTIES_SQL('u')} AS duties,
            f.Code AS faculty, f.Name AS facultyName
     FROM dbo.Users u
     LEFT JOIN dbo.Departments d ON d.DepartmentId = u.DepartmentId
     LEFT JOIN dbo.Faculties f ON f.FacultyId = ISNULL(u.FacultyId, d.FacultyId)
     WHERE u.IsDemo = 1 AND u.IsActive = 1
     ORDER BY f.Name, u.LastName`,
  );
  res.json(accounts.map(withRoles));
});

router.post('/login', async (req, res) => {
  const { email, password } = req.body ?? {};
  if (typeof email !== 'string' || typeof password !== 'string') {
    throw new HttpError(400, 'Email and password are required');
  }

  const [row] = await query(
    `SELECT ${USER_COLUMNS}, u.PasswordHash AS passwordHash, u.IsActive AS isActive
     FROM dbo.Users u ${USER_JOINS} WHERE u.Email = @email`,
    { email: email.trim().toLowerCase() },
  );
  if (!row || !(await bcrypt.compare(password, row.passwordHash))) {
    throw new HttpError(401, 'Incorrect email or password');
  }
  if (!row.isActive) throw new HttpError(403, 'This account has been deactivated. Please contact IT support.');

  const { passwordHash, isActive, ...user } = row;
  const token = jwt.sign({ id: user.id }, process.env.JWT_SECRET, { expiresIn: '8h' });
  res.json({ token, user: withRoles(user) });
});

// Nothing to undo on the server (tokens expire by themselves); recorded in the audit log.
router.post('/logout', authenticate, (req, res) => res.json({ ok: true }));

router.get('/me', authenticate, async (req, res) => {
  const [user] = await query(
    `SELECT ${USER_COLUMNS} FROM dbo.Users u ${USER_JOINS} WHERE u.UserId = @id AND u.IsActive = 1`,
    { id: req.user.id },
  );
  if (!user) throw new HttpError(401, 'Please sign in');
  res.json(withRoles(user));
});

export default router;
