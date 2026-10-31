import jwt from 'jsonwebtoken';
import { query } from '../db.js';
import { DUTIES_SQL, primaryRole, rolesOf } from './roles.js';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Roles are read on every request rather than kept in the token, so a change to someone's duties (or a
// deactivated account) takes effect straight away.
export async function authenticate(req, res, next) {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return next(new HttpError(401, 'Please sign in'));
  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    return next(new HttpError(401, 'Your session has expired, please sign in again'));
  }
  const [row] = await query(
    `SELECT u.Role AS role, ${DUTIES_SQL('u')} AS duties FROM dbo.Users u WHERE u.UserId = @id AND u.IsActive = 1`,
    { id: payload.id },
  );
  if (!row) return next(new HttpError(401, 'Please sign in'));
  const roles = rolesOf(row.role, row.duties);
  req.user = { id: payload.id, roles, role: primaryRole(roles) };
  next();
}

/** Whether `user` has any of `roles`, as a base role or a duty. */
export const hasRole = (user, ...roles) => user.roles.some((r) => roles.includes(r));

export const requireRole = (...roles) => (req, res, next) =>
  hasRole(req.user, ...roles) ? next() : next(new HttpError(403, 'You do not have permission to do this'));

export function parseId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Invalid id');
  return id;
}

export function requireText(value, field, maxLength) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new HttpError(400, `${field} is required`);
  if (maxLength && text.length > maxLength) throw new HttpError(400, `${field} must be at most ${maxLength} characters`);
  return text;
}

export function isIsoDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));
}
