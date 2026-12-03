import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { query, withTransaction } from '../db.js';
import { HttpError, parseId, requireRole, requireText } from '../lib/http.js';
import { CATEGORIES } from '../lib/audit.js';
import { systemSnapshot } from '../lib/monitor.js';
import { BASE_ROLES, DUTIES, DUTIES_SQL, HAS_ROLE_SQL, primaryRole, rolesOf, saveDuties } from '../lib/roles.js';

const router = Router();
router.use(requireRole('admin'));

const ROLES = [...BASE_ROLES, ...DUTIES];

router.get('/users', async (req, res) => {
  const role = ROLES.includes(req.query.role) ? req.query.role : null;
  const users = await query(
    `SELECT u.UserId AS id, u.Email AS email, u.Title AS title, u.FirstName AS firstName, u.LastName AS lastName,
            u.Role AS baseRole, ${DUTIES_SQL('u')} AS duties,
            u.IsActive AS isActive, u.DepartmentId AS departmentId, d.Code AS department, st.StudentNumber AS studentNumber,
            st.AdvisorId AS advisorId, st.EnrollmentYear AS enrollmentYear,
            adv.FirstName + ' ' + adv.LastName AS advisor, f.Code AS faculty, f.Name AS facultyName
     FROM dbo.Users u
     LEFT JOIN dbo.Departments d ON d.DepartmentId = u.DepartmentId
     LEFT JOIN dbo.Faculties f ON f.FacultyId = ISNULL(u.FacultyId, d.FacultyId)
     LEFT JOIN dbo.Students st ON st.UserId = u.UserId
     LEFT JOIN dbo.Users adv ON adv.UserId = st.AdvisorId
     WHERE @role IS NULL OR ${HAS_ROLE_SQL('u', '@role')}
     ORDER BY u.Role, u.LastName, u.FirstName`,
    { role },
  );
  // roles: base role and duties; role: the one they are shown as; duties: just the extra academic duties.
  res.json(
    users.map(({ baseRole, duties, ...u }) => {
      const roles = rolesOf(baseRole, duties);
      return { ...u, baseRole, roles, role: primaryRole(roles), duties: roles.slice(1) };
    }),
  );
});

/** The account fields shared by creating and editing a user. */
async function parseUser(body) {
  const email = requireText(body.email, 'Email', 255).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Email address is not valid');
  const firstName = requireText(body.firstName, 'First name', 50);
  const lastName = requireText(body.lastName, 'Last name', 50);
  const title = typeof body.title === 'string' && body.title.trim() ? requireText(body.title, 'Title', 40) : null;
  // A base role (student, faculty or admin) plus, for academic staff, any mix of duties.
  // An older client may send a duty as the role, e.g. 'advisor': that is academic staff with that duty.
  const role = DUTIES.includes(body.role) ? 'faculty' : body.role;
  if (!BASE_ROLES.includes(role)) throw new HttpError(400, 'Choose a valid account type');
  const requested = [...(Array.isArray(body.duties) ? body.duties : []), ...(DUTIES.includes(body.role) ? [body.role] : [])];
  if (requested.some((d) => !DUTIES.includes(d))) throw new HttpError(400, 'Duties must be advisor, coordinator or dean');
  const duties = role === 'faculty' ? DUTIES.filter((d) => requested.includes(d)) : [];
  const departmentId = body.departmentId ? parseId(body.departmentId) : null;
  if (role === 'student' && !departmentId) throw new HttpError(400, "Choose the student's program");

  let student = null;
  if (role === 'student') {
    const enrollmentYear = Number(body.enrollmentYear);
    if (!Number.isInteger(enrollmentYear) || enrollmentYear < 1990 || enrollmentYear > 2100) {
      throw new HttpError(400, 'Enrollment year is not valid');
    }
    const advisorId = body.advisorId ? parseId(body.advisorId) : null;
    if (advisorId) {
      const [advisor] = await query(`SELECT 1 AS ok FROM dbo.Users u WHERE u.UserId = @advisorId AND ${HAS_ROLE_SQL('u', "'advisor'")}`, { advisorId });
      if (!advisor) throw new HttpError(400, 'The chosen advisor is not an advisor account');
    }
    student = { studentNumber: requireText(body.studentNumber, 'Student number', 20), advisorId, enrollmentYear };
  }
  return { email, firstName, lastName, title, role, duties, departmentId, student };
}

/** Hashes a new password; empty means "keep the current one" when `optional`. */
async function parsePassword(value, optional) {
  if (optional && (value == null || value === '')) return null;
  if (typeof value !== 'string' || value.length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
  return bcrypt.hash(value, 10);
}

router.post('/users', async (req, res) => {
  const { student, duties, ...user } = await parseUser(req.body ?? {});
  const passwordHash = await parsePassword(req.body.password, false);
  const id = await withTransaction(async (tx) => {
    const [{ id }] = await query(
      `INSERT INTO dbo.Users (Email, PasswordHash, Title, FirstName, LastName, Role, DepartmentId)
       OUTPUT INSERTED.UserId AS id
       VALUES (@email, @passwordHash, @title, @firstName, @lastName, @role, @departmentId)`,
      { ...user, passwordHash },
      tx,
    );
    await saveDuties(id, duties, tx);
    if (student) {
      await query(
        `INSERT INTO dbo.Students (UserId, StudentNumber, AdvisorId, EnrollmentYear)
         VALUES (@id, @studentNumber, @advisorId, @enrollmentYear)`,
        { id, ...student },
        tx,
      );
    }
    return id;
  });
  res.status(201).json({ id });
});

// Edits an account. Students stay students (their records hang off the student row), staff can switch
// between academic staff and IT admin and have any mix of duties, and an empty password keeps the current one.
router.put('/users/:id', async (req, res) => {
  const id = parseId(req.params.id);
  const [current] = await query(`SELECT u.Role AS role, ${DUTIES_SQL('u')} AS duties FROM dbo.Users u WHERE u.UserId = @id`, { id });
  if (!current) throw new HttpError(404, 'User not found');
  const { student, duties, ...user } = await parseUser(req.body ?? {});
  if ((user.role === 'student') !== (current.role === 'student')) {
    throw new HttpError(400, 'A student account cannot become a staff account or the other way round; create a new account instead');
  }
  if (id === req.user.id && user.role !== current.role) throw new HttpError(400, 'You cannot change your own role');
  if (student?.advisorId === id) throw new HttpError(400, 'A student cannot advise themselves');
  if (rolesOf(current.role, current.duties).includes('advisor') && !duties.includes('advisor')) {
    const [{ advisees }] = await query('SELECT COUNT(*) AS advisees FROM dbo.Students WHERE AdvisorId = @id', { id });
    if (advisees) throw new HttpError(400, `This advisor still has ${advisees} students; give them another advisor first`);
  }
  const passwordHash = await parsePassword(req.body.password, true);

  await withTransaction(async (tx) => {
    // Staff without a department keep their faculty; choosing a department takes the faculty from it.
    await query(
      `UPDATE dbo.Users
       SET Email = @email, Title = @title, FirstName = @firstName, LastName = @lastName, Role = @role,
           DepartmentId = @departmentId,
           FacultyId = CASE WHEN @departmentId IS NULL THEN FacultyId ELSE NULL END,
           PasswordHash = ISNULL(@passwordHash, PasswordHash)
       WHERE UserId = @id`,
      { id, ...user, passwordHash },
      tx,
    );
    await saveDuties(id, duties, tx);
    if (student) {
      await query(
        `UPDATE dbo.Students SET StudentNumber = @studentNumber, AdvisorId = @advisorId, EnrollmentYear = @enrollmentYear
         WHERE UserId = @id`,
        { id, ...student },
        tx,
      );
    }
  });
  res.json({ ok: true });
});

router.patch('/users/:id', async (req, res) => {
  const id = parseId(req.params.id);
  if (typeof req.body?.isActive !== 'boolean') throw new HttpError(400, 'isActive must be true or false');
  if (id === req.user.id) throw new HttpError(400, 'You cannot deactivate your own account');

  const [updated] = await query(
    'UPDATE dbo.Users SET IsActive = @isActive OUTPUT INSERTED.UserId AS id WHERE UserId = @id',
    { id, isActive: req.body.isActive },
  );
  if (!updated) throw new HttpError(404, 'User not found');
  res.json({ ok: true });
});

// System Health: online users, traffic, response times, process and database health, and alerts.
router.get('/system', async (req, res) => {
  res.json(
    await systemSnapshot(async (ids) => {
      if (!ids.length) return new Map();
      const rows = await query(
        `SELECT UserId AS id, FirstName + ' ' + LastName AS name FROM dbo.Users
         WHERE UserId IN (SELECT CAST(value AS INT) FROM STRING_SPLIT(@ids, ','))`,
        { ids: ids.join(',') },
      ).catch(() => []); // the panel still works while the database is down
      return new Map(rows.map((r) => [r.id, r.name]));
    }),
  );
});

// ---- Audit log ----

const OUTCOMES = ['success', 'failed', 'denied', 'error'];
const AUDIT_FILTER = `
  WHERE (@search IS NULL OR a.Summary LIKE @search OR a.Action LIKE @search OR a.UserName LIKE @search
         OR a.Path LIKE @search OR a.Error LIKE @search OR a.Ip LIKE @search OR a.Details LIKE @search)
    AND (@category IS NULL OR a.Category = @category)
    AND (@outcome IS NULL OR a.Outcome = @outcome)
    AND (@userId IS NULL OR a.UserId = @userId)
    AND (@role IS NULL OR ',' + a.UserRoles + ',' LIKE '%,' + @role + ',%')
    AND (@entityType IS NULL OR (a.EntityType = @entityType AND a.EntityId = @entityId))
    AND (@from IS NULL OR a.At >= @from)
    AND (@to IS NULL OR a.At < @to)`;

/** The audit filters in the query string. from/to are ISO times; to is exclusive. */
function auditFilters(q) {
  const time = (value) => (typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? new Date(value) : null);
  const search = typeof q.search === 'string' ? q.search.trim().slice(0, 100) : '';
  const entityType = typeof q.entityType === 'string' && /^[a-z-]{1,20}$/.test(q.entityType) && q.entityId ? q.entityType : null;
  return {
    search: search ? `%${search.replace(/[[%_]/g, '[$&]')}%` : null, // LIKE wildcards in the text are literal
    category: Object.hasOwn(CATEGORIES, q.category) ? q.category : null,
    outcome: OUTCOMES.includes(q.outcome) ? q.outcome : null,
    userId: q.userId ? parseId(q.userId) : null,
    role: ROLES.includes(q.role) ? q.role : null,
    entityType,
    entityId: entityType ? parseId(q.entityId) : null,
    from: time(q.from),
    to: time(q.to),
  };
}

// ?search=&category=&outcome=&userId=&role=&entityType=&entityId=&from=&to=&page=&pageSize= (up to 5000, for exports)
router.get('/audit', async (req, res) => {
  const filters = auditFilters(req.query);
  const pageSize = Math.min(Math.max(Number.parseInt(req.query.pageSize, 10) || 50, 1), 5000);
  const page = Math.max(Number.parseInt(req.query.page, 10) || 1, 1);
  const [[{ total }], rows] = await Promise.all([
    query(`SELECT COUNT(*) AS total FROM dbo.AuditLog a ${AUDIT_FILTER}`, filters),
    query(
      `SELECT a.AuditId AS id, a.At AS at, a.UserId AS userId, a.UserName AS userName, a.UserRoles AS roles,
              a.Category AS category, a.Action AS action, a.Summary AS summary, a.Outcome AS outcome, a.Error AS error,
              a.EntityType AS entityType, a.EntityId AS entityId, a.Method AS method, a.Path AS path, a.Status AS status,
              a.DurationMs AS durationMs, a.Ip AS ip, a.UserAgent AS userAgent, a.Details AS details
       FROM dbo.AuditLog a ${AUDIT_FILTER}
       ORDER BY a.At DESC, a.AuditId DESC
       OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY`,
      { ...filters, offset: (page - 1) * pageSize, pageSize },
    ),
  ]);
  res.json({
    total,
    page,
    pageSize,
    rows: rows.map((r) => ({ ...r, roles: r.roles ? r.roles.split(',') : [], details: r.details ? JSON.parse(r.details) : null })),
  });
});

// Totals for the cards above the log, the categories and the people who appear in it (for the filters).
router.get('/audit/summary', async (req, res) => {
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const [[last24h], categories, people, [range]] = await Promise.all([
    query(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN Category NOT IN ('auth', 'security') AND Outcome = 'success' THEN 1 ELSE 0 END) AS changes,
              SUM(CASE WHEN Category = 'auth' AND Action = 'Signed in' AND Outcome = 'success' THEN 1 ELSE 0 END) AS signIns,
              SUM(CASE WHEN Category = 'auth' AND Outcome <> 'success' THEN 1 ELSE 0 END) AS failedSignIns,
              SUM(CASE WHEN Outcome = 'denied' THEN 1 ELSE 0 END) AS denied,
              SUM(CASE WHEN Outcome = 'error' THEN 1 ELSE 0 END) AS errors,
              COUNT(DISTINCT UserId) AS people
       FROM dbo.AuditLog WHERE At >= @since`,
      { since },
    ),
    query('SELECT Category AS category, COUNT(*) AS count FROM dbo.AuditLog GROUP BY Category'),
    query(
      `SELECT TOP 500 UserId AS id, MAX(UserName) AS name, MAX(UserRoles) AS roles, COUNT(*) AS count, MAX(At) AS lastAt
       FROM dbo.AuditLog WHERE UserId IS NOT NULL GROUP BY UserId ORDER BY MAX(At) DESC`,
    ),
    query('SELECT COUNT(*) AS total, MIN(At) AS firstAt FROM dbo.AuditLog'),
  ]);
  // Failed sign-ins per email in the last 24 hours: several in a row may be someone guessing a password.
  const suspicious = await query(
    `SELECT TOP 5 JSON_VALUE(Details, '$.request.email') AS email, COUNT(*) AS attempts, MAX(At) AS lastAt
     FROM dbo.AuditLog
     WHERE Category = 'auth' AND Outcome <> 'success' AND At >= @since AND ISJSON(Details) = 1
     GROUP BY JSON_VALUE(Details, '$.request.email') HAVING COUNT(*) >= 3 ORDER BY COUNT(*) DESC`,
    { since },
  );
  res.json({
    last24h: Object.fromEntries(Object.entries(last24h).map(([k, v]) => [k, v ?? 0])),
    total: range.total,
    firstAt: range.firstAt,
    categories: Object.entries(CATEGORIES).map(([key, label]) => ({ key, label, count: categories.find((c) => c.category === key)?.count ?? 0 })),
    people: people.map((p) => ({ ...p, roles: p.roles ? p.roles.split(',') : [] })),
    suspicious,
  });
});

export default router;
