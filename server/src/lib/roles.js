// Roles are additive on the academic side. Every account has one base role: a student, academic staff
// ('faculty', who can all teach) or an IT admin. Academic staff can also hold any mix of the duties below
// on top of teaching, e.g. a lecturer who is an advisor and a coordinator. Duties live in dbo.UserRoles.
import { query } from '../db.js';

export const BASE_ROLES = ['student', 'faculty', 'admin'];
export const DUTIES = ['advisor', 'coordinator', 'dean'];

// The role an account is shown and sorted by: its highest duty, else its base role.
const RANK = ['admin', 'dean', 'coordinator', 'advisor', 'faculty', 'student'];
export const primaryRole = (roles) => RANK.find((r) => roles.includes(r)) ?? roles[0];

/** SQL condition: the user aliased `alias` has the role in `param` (base role or duty). */
export const HAS_ROLE_SQL = (alias, param) =>
  `(${alias}.Role = ${param} OR EXISTS (SELECT 1 FROM dbo.UserRoles ur WHERE ur.UserId = ${alias}.UserId AND ur.Role = ${param}))`;

/** SQL expression with the user's duties as a comma-separated list (or NULL). */
export const DUTIES_SQL = (alias) =>
  `(SELECT STRING_AGG(ur.Role, ',') FROM dbo.UserRoles ur WHERE ur.UserId = ${alias}.UserId)`;

/** Base role plus duties, e.g. ['faculty', 'advisor', 'coordinator']. */
export const rolesOf = (baseRole, duties) => [baseRole, ...(duties ? duties.split(',') : [])];

/** Replaces a user's duties. */
export async function saveDuties(userId, duties, executor) {
  await query('DELETE FROM dbo.UserRoles WHERE UserId = @userId', { userId }, executor);
  for (const role of duties) {
    await query('INSERT INTO dbo.UserRoles (UserId, Role) VALUES (@userId, @role)', { userId, role }, executor);
  }
}

/**
 * Splits a role list such as 'faculty', 'advisor;coordinator' or 'dean' (as in staff.csv) into a base role
 * and duties. Any duty makes the account academic staff. Returns null when a name isn't a role.
 */
export function splitRoles(names) {
  const list = [...new Set(names.map((n) => n.trim().toLowerCase()).filter(Boolean))];
  if (list.some((r) => !BASE_ROLES.includes(r) && !DUTIES.includes(r))) return null;
  const duties = DUTIES.filter((d) => list.includes(d));
  const bases = list.filter((r) => BASE_ROLES.includes(r));
  if (bases.length > 1 || (duties.length && bases.some((b) => b !== 'faculty'))) return null;
  return { role: bases[0] ?? 'faculty', duties };
}
