// Audit log: a permanent record of every change made through the API (who did what, to which record,
// when, from where and whether it worked), every sign-in attempt and every refused request. Admins read
// it on the Audit Log page. Reading pages is not recorded, except when the request is refused.
//
// ROUTES below describes each kind of change in plain words. A change without an entry is still
// recorded, under 'other', with its method and path.
import { query } from '../db.js';
import { logEvent } from './monitor.js';
import { DUTIES, DUTIES_SQL, rolesOf } from './roles.js';

const MUTATIONS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const SECRET_KEY = /password|token|secret/i;
const MAX_DETAILS = 8000;
const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export const CATEGORIES = {
  auth: 'Sign-in',
  users: 'User accounts',
  sections: 'Sections & timetable',
  registration: 'Registration',
  grades: 'Grades',
  attendance: 'Attendance',
  advising: 'Advisors',
  announcements: 'Announcements',
  courses: 'Courses',
  terms: 'Terms',
  'office-hours': 'Office hours',
  security: 'Refused requests',
  system: 'System',
  other: 'Other',
};

// ---- Naming records: "CMPE215-1 (Fall 2026)", "Ayşe Yılmaz (20231234)" ----

const LABELS = {
  user: [
    `SELECT u.UserId AS id, u.FirstName + ' ' + u.LastName + ISNULL(' (' + st.StudentNumber + ')', '') AS label
     FROM dbo.Users u LEFT JOIN dbo.Students st ON st.UserId = u.UserId`,
    'u.UserId',
  ],
  section: [
    `SELECT s.SectionId AS id, c.Code + '-' + CAST(s.SectionNumber AS varchar(3)) + ' (' + t.Name + ')' AS label
     FROM dbo.Sections s JOIN dbo.Courses c ON c.CourseId = s.CourseId JOIN dbo.Terms t ON t.TermId = s.TermId`,
    's.SectionId',
  ],
  course: [`SELECT CourseId AS id, Code + ' ' + Title AS label FROM dbo.Courses`, 'CourseId'],
  term: [`SELECT TermId AS id, Name AS label FROM dbo.Terms`, 'TermId'],
  faculty: [`SELECT FacultyId AS id, Name AS label FROM dbo.Faculties`, 'FacultyId'],
  department: [`SELECT DepartmentId AS id, Code AS label FROM dbo.Departments`, 'DepartmentId'],
  announcement: [`SELECT AnnouncementId AS id, '"' + Title + '"' AS label FROM dbo.Announcements`, 'AnnouncementId'],
  assessment: [
    `SELECT AssessmentId AS id, '"' + Name + '" (' + CONVERT(varchar(10), CAST(Weight AS float)) + '%)' AS label
     FROM dbo.Assessments`,
    'AssessmentId',
  ],
  enrollment: [
    `SELECT e.EnrollmentId AS id,
            u.FirstName + ' ' + u.LastName + ' in ' + c.Code + '-' + CAST(s.SectionNumber AS varchar(3)) AS label
     FROM dbo.Enrollments e
     JOIN dbo.Users u ON u.UserId = e.StudentId
     JOIN dbo.Sections s ON s.SectionId = e.SectionId
     JOIN dbo.Courses c ON c.CourseId = s.CourseId`,
    'e.EnrollmentId',
  ],
};

const toId = (value) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

/** Labels for the records of `type` with these ids, in the same order (missing ones left out). */
async function labelsOf(type, ids) {
  const wanted = [...new Set(ids.map(toId).filter(Boolean))];
  if (!wanted.length) return [];
  const [sql, key] = LABELS[type];
  const rows = await query(`${sql} WHERE ${key} IN (SELECT CAST(value AS INT) FROM STRING_SPLIT(@ids, ','))`, {
    ids: wanted.join(','),
  });
  const byId = new Map(rows.map((r) => [r.id, r.label]));
  return wanted.map((id) => byId.get(id)).filter(Boolean);
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** "A, B, C and 4 more" */
function listOf(labels, max = 6) {
  if (!labels.length) return '';
  if (labels.length <= max) return labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`;
  return `${labels.slice(0, max).join(', ')} and ${labels.length - max} more`;
}

const arrow = (field, from, to) => `${field} ${from ?? '—'} → ${to ?? '—'}`;
const meetingText = (m, sectionRoom) =>
  `${DAY_NAMES[m.day - 1]} ${m.startTime}–${m.endTime}${m.type === 'lab' ? ' lab' : ''}${(m.room ?? sectionRoom) ? ` ${m.room ?? sectionRoom}` : ''}`;
const meetingsText = (meetings, sectionRoom) =>
  [...meetings]
    .sort((a, b) => a.day - b.day || a.startTime.localeCompare(b.startTime))
    .map((m) => meetingText({ ...m, room: m.room ? String(m.room).trim().toUpperCase() || null : null }, sectionRoom))
    .join(', ') || 'none';

// ---- What each change means ----
//
// refs:     records to name before the change runs (so deleted ones can still be named):
//           { key: [type, id or ids] }; the labels arrive in describe() as names.key (a list).
// before:   loads the record's state before the change, for "what changed" summaries.
// entity:   the record the entry is about: [type, id]. The id may come from the response (a new record).
// describe: the summary sentence.

const ROUTES = [
  // Sign-in
  {
    method: 'POST', path: '/auth/login', category: 'auth', action: 'Signed in',
    before: async ({ body }) => {
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const [account] = email ? await query('SELECT UserId AS id FROM dbo.Users WHERE Email = @email', { email }) : [];
      return { email, accountId: account?.id ?? null };
    },
    entity: ({ before, response }) => ['user', response?.user?.id ?? before.accountId],
    describe: ({ before, ok, error }) =>
      ok ? `Signed in as ${before.email}` : `Sign-in failed for ${before.email || '(no email)'}${before.accountId ? '' : ' (no such account)'}: ${error}`,
  },
  { method: 'POST', path: '/auth/logout', category: 'auth', action: 'Signed out', describe: () => 'Signed out' },

  // User accounts (admin)
  {
    method: 'POST', path: '/admin/users', category: 'users', action: 'Created user',
    refs: ({ body }) => ({ department: ['department', body.departmentId], advisor: ['user', body.advisorId] }),
    entity: ({ response }) => ['user', response?.id],
    describe: ({ body, names }) => {
      const duties = (body.duties ?? []).filter((d) => DUTIES.includes(d));
      return (
        `Created ${body.role ?? ''} account for ${body.firstName} ${body.lastName} (${body.email})` +
        (duties.length ? `, duties: ${duties.join(', ')}` : '') +
        (names.department[0] ? `, program ${names.department[0] ?? '(unknown)'}` : '') +
        (body.studentNumber ? `, student no. ${body.studentNumber}` : '') +
        (names.advisor[0] ? `, advisor ${names.advisor[0] ?? '(unknown)'}` : '')
      );
    },
  },
  {
    method: 'PUT', path: '/admin/users/:id', category: 'users', action: 'Edited user',
    before: async ({ p }) => {
      const [u] = await query(
        `SELECT u.Email AS email, u.Title AS title, u.FirstName AS firstName, u.LastName AS lastName, u.Role AS role,
                ${DUTIES_SQL('u')} AS duties, u.DepartmentId AS departmentId, st.StudentNumber AS studentNumber,
                st.AdvisorId AS advisorId, st.EnrollmentYear AS enrollmentYear
         FROM dbo.Users u LEFT JOIN dbo.Students st ON st.UserId = u.UserId WHERE u.UserId = @id`,
        { id: toId(p.id) ?? 0 },
      );
      return u ?? null;
    },
    refs: ({ body }) => ({ department: ['department', body.departmentId], advisor: ['user', body.advisorId] }),
    entity: ({ p }) => ['user', p.id],
    describe: async ({ p, body, before: u }) => {
      if (!u) return `Edited user #${p.id}`;
      const changes = [];
      const name = `${u.firstName} ${u.lastName}`;
      const newName = `${body.firstName ?? ''} ${body.lastName ?? ''}`.trim();
      if (newName && newName !== name) changes.push(arrow('name', name, newName));
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : u.email;
      if (email !== u.email) changes.push(arrow('email', u.email, email));
      if ((body.title || null) !== (u.title || null)) changes.push(arrow('title', u.title, body.title || null));
      const role = DUTIES.includes(body.role) ? 'faculty' : body.role;
      const duties = role === 'faculty' ? DUTIES.filter((d) => (body.duties ?? []).includes(d) || body.role === d) : [];
      const was = rolesOf(u.role, u.duties).join(', ');
      const now = [role, ...duties].join(', ');
      if (role && was !== now) changes.push(arrow('roles', was, now));
      if ((toId(body.departmentId) ?? null) !== (u.departmentId ?? null)) {
        const [from, to] = await Promise.all([labelsOf('department', [u.departmentId]), labelsOf('department', [body.departmentId])]);
        changes.push(arrow('program/department', from[0], to[0]));
      }
      if (u.role === 'student') {
        if (body.studentNumber && body.studentNumber.trim() !== u.studentNumber) changes.push(arrow('student no.', u.studentNumber, body.studentNumber.trim()));
        if (Number(body.enrollmentYear) !== u.enrollmentYear) changes.push(arrow('entry year', u.enrollmentYear, body.enrollmentYear));
        if ((toId(body.advisorId) ?? null) !== (u.advisorId ?? null)) {
          const [from, to] = await Promise.all([labelsOf('user', [u.advisorId]), labelsOf('user', [body.advisorId])]);
          changes.push(arrow('advisor', from[0], to[0]));
        }
      }
      if (body.password) changes.push('password reset');
      return `Edited ${name}: ${changes.join('; ') || 'no changes'}`;
    },
  },
  {
    method: 'PATCH', path: '/admin/users/:id', category: 'users',
    action: ({ body }) => (body.isActive ? 'Activated user' : 'Deactivated user'),
    refs: ({ p }) => ({ user: ['user', p.id] }),
    entity: ({ p }) => ['user', p.id],
    describe: ({ p, body, names }) => `${body.isActive ? 'Activated' : 'Deactivated'} the account of ${names.user[0] ?? `user #${p.id}`}`,
  },

  // Advisors
  {
    method: 'PUT', path: '/advising/advisors/:id/students', category: 'advising', action: 'Assigned students to advisor',
    refs: ({ p, body }) => ({ advisor: ['user', p.id], students: ['user', body.studentIds ?? []] }),
    entity: ({ p }) => ['user', p.id],
    describe: ({ names }) => `Assigned ${plural(names.students.length, 'student')} to advisor ${names.advisor[0] ?? '(unknown)'}: ${listOf(names.students)}`,
  },
  {
    method: 'DELETE', path: '/advising/advisors/:id/students', category: 'advising', action: 'Removed students from advisor',
    refs: ({ p, body }) => ({ advisor: ['user', p.id], students: ['user', body.studentIds ?? []] }),
    entity: ({ p }) => ['user', p.id],
    describe: ({ names }) => `Removed ${plural(names.students.length, 'student')} from advisor ${names.advisor[0] ?? '(unknown)'}: ${listOf(names.students)}`,
  },

  // Registration
  {
    method: 'POST', path: '/advisor/requests/decision', category: 'registration',
    action: ({ body }) => (body.decision === 'approved' ? 'Approved registrations' : 'Rejected registrations'),
    refs: ({ body }) => ({ enrollments: ['enrollment', Array.isArray(body.enrollmentIds) ? body.enrollmentIds : []] }),
    describe: ({ body, names }) =>
      `${body.decision === 'approved' ? 'Approved' : 'Rejected'} ${plural(names.enrollments.length, 'registration request')}: ${listOf(names.enrollments, 10)}`,
  },
  {
    method: 'POST', path: '/advisor/students/:id/enrollments', category: 'registration', action: 'Registered a student (advisor)',
    refs: ({ p, body }) => ({ student: ['user', p.id], section: ['section', body.sectionId] }),
    entity: ({ p }) => ['user', p.id],
    describe: ({ names }) => `Registered ${names.student[0] ?? '(unknown)'} for ${names.section[0] ?? '(unknown)'} as their advisor (approved at once)`,
  },
  {
    method: 'DELETE', path: '/advisor/students/:id/enrollments/:enrollmentId', category: 'registration', action: 'Dropped a course (advisor)',
    refs: ({ p }) => ({ enrollment: ['enrollment', p.enrollmentId] }),
    entity: ({ p }) => ['user', p.id],
    describe: ({ names }) => `Dropped ${names.enrollment[0] ?? 'a registration'} as the student's advisor`,
  },
  {
    method: 'PUT', path: '/student/registration', category: 'registration', action: 'Submitted registration',
    refs: ({ body }) => ({ sections: ['section', Array.isArray(body.sectionIds) ? body.sectionIds : []] }),
    entity: ({ user }) => ['user', user?.id],
    describe: ({ names }) =>
      names.sections.length ? `Submitted a registration plan of ${plural(names.sections.length, 'course')}: ${listOf(names.sections, 12)}` : 'Submitted an empty registration plan',
  },
  {
    method: 'POST', path: '/student/enrollments', category: 'registration', action: 'Requested a course',
    refs: ({ body }) => ({ section: ['section', body.sectionId] }),
    entity: ({ user }) => ['user', user?.id],
    describe: ({ names }) => `Requested ${names.section[0] ?? 'a section'}`,
  },
  {
    method: 'DELETE', path: '/student/enrollments/:id', category: 'registration', action: 'Dropped a course',
    refs: ({ p }) => ({ enrollment: ['enrollment', p.id] }),
    entity: ({ user }) => ['user', user?.id],
    describe: ({ names }) => `Dropped ${names.enrollment[0] ?? 'a registration'}`,
  },
  {
    method: 'PUT', path: '/dean/registration', category: 'registration',
    action: ({ body }) => (body.open ? 'Opened registration' : 'Closed registration'),
    refs: ({ body }) => ({ faculty: ['faculty', body.facultyId] }),
    describe: ({ body, names, user }) =>
      `${body.open ? 'Opened' : 'Closed'} course registration for ${names.faculty[0] ?? (user?.role === 'admin' ? 'every faculty' : 'their faculty')}`,
  },

  // Terms
  {
    method: 'POST', path: '/terms', category: 'terms', action: 'Created term',
    entity: ({ response }) => ['term', response?.id],
    describe: ({ body }) => `Created term ${body.name} (${body.startDate} to ${body.endDate})`,
  },
  {
    method: 'PUT', path: '/terms/:id', category: 'terms', action: 'Edited term',
    before: async ({ p }) =>
      (await query(
        `SELECT Name AS name, CONVERT(char(10), StartDate, 23) AS startDate, CONVERT(char(10), EndDate, 23) AS endDate
         FROM dbo.Terms WHERE TermId = @id`,
        { id: toId(p.id) ?? 0 },
      ))[0] ?? null,
    entity: ({ p }) => ['term', p.id],
    describe: ({ body, before: t }) => {
      if (!t) return `Edited term ${body.name}`;
      const changes = [];
      if (body.name !== t.name) changes.push(arrow('name', t.name, body.name));
      if (body.startDate !== t.startDate) changes.push(arrow('start', t.startDate, body.startDate));
      if (body.endDate !== t.endDate) changes.push(arrow('end', t.endDate, body.endDate));
      return `Edited term ${t.name}: ${changes.join('; ') || 'no changes'}`;
    },
  },
  {
    method: 'PATCH', path: '/terms/:id', category: 'terms', action: 'Changed the current term',
    refs: ({ p }) => ({ term: ['term', p.id] }),
    entity: ({ p }) => ['term', p.id],
    describe: ({ names, body }) => (body.isCurrent ? `Made ${names.term[0] ?? '(unknown)'} the current term` : `Changed term ${names.term[0] ?? '(unknown)'}`),
  },

  // Courses
  {
    method: 'POST', path: '/courses', category: 'courses', action: 'Added course',
    refs: ({ body }) => ({ department: ['department', body.departmentId], prerequisites: ['course', body.prerequisiteIds ?? []] }),
    entity: ({ response }) => ['course', response?.id],
    describe: ({ body, names }) =>
      `Added course ${String(body.code ?? '').toUpperCase()} ${body.title} (${body.credits ?? '?'} cr, ${body.ects ?? '?'} ECTS) to ${names.department[0] ?? 'a department'}` +
      (names.prerequisites.length ? `, prerequisites: ${listOf(names.prerequisites)}` : ''),
  },
  {
    method: 'PUT', path: '/courses/:id/university-elective', category: 'courses',
    action: ({ body }) => (body.value ? 'Made a university elective' : 'Removed a university elective'),
    refs: ({ p }) => ({ course: ['course', p.id] }),
    entity: ({ p }) => ['course', p.id],
    describe: ({ body, names }) => `${body.value ? 'Added' : 'Removed'} ${names.course[0] ?? '(unknown)'} ${body.value ? 'to' : 'from'} the university electives`,
  },

  // Announcements
  {
    method: 'POST', path: '/announcements', category: 'announcements', action: 'Posted announcement',
    refs: ({ body }) => ({ section: ['section', body.sectionId] }),
    entity: ({ response }) => ['announcement', response?.id],
    describe: ({ body, names }) => `Posted "${body.title}" to ${names.section[0] ?? 'everyone'}`,
  },
  {
    method: 'PUT', path: '/announcements/:id', category: 'announcements', action: 'Edited announcement',
    refs: ({ p }) => ({ announcement: ['announcement', p.id] }),
    entity: ({ p }) => ['announcement', p.id],
    describe: ({ p, body, names }) =>
      `Edited announcement ${names.announcement[0] ?? `#${p.id}`}${names.announcement[0] !== `"${body.title}"` ? ` (now "${body.title}")` : ''}`,
  },
  {
    method: 'DELETE', path: '/announcements/:id', category: 'announcements', action: 'Deleted announcement',
    refs: ({ p }) => ({ announcement: ['announcement', p.id] }),
    entity: ({ p }) => ['announcement', p.id],
    describe: ({ names }) => `Deleted announcement ${names.announcement[0] ?? ''}`,
  },

  // Office hours
  {
    method: 'PUT', path: '/office-hours', category: 'office-hours', action: 'Set office hours',
    entity: ({ user }) => ['user', user?.id],
    describe: ({ body }) => {
      const slots = Array.isArray(body.slots) ? body.slots : [];
      if (!slots.length) return 'Removed all their office hours';
      return `Set office hours: ${slots.map((s) => `${DAY_NAMES[s.day - 1] ?? '?'} ${s.startTime}–${s.endTime}${s.location ? ` (${s.location})` : ''}`).join(', ')}`;
    },
  },

  // Sections & timetable
  {
    method: 'POST', path: '/coordinator/sections', category: 'sections', action: 'Created section',
    refs: ({ body }) => ({ course: ['course', body.courseId], term: ['term', body.termId], instructor: ['user', body.instructorId] }),
    entity: ({ response }) => ['section', response?.id],
    describe: ({ body, names, entityLabel }) =>
      `Created section ${entityLabel ?? `of ${names.course[0] ?? '(unknown)'} (${names.term[0] ?? '(unknown)'})`}: instructor ${names.instructor[0] ?? 'none'}, ` +
      `capacity ${body.capacity}, room ${body.room || 'TBA'}, ${meetingsText(body.meetings ?? [], body.room)}`,
  },
  {
    method: 'PUT', path: '/coordinator/sections/:id', category: 'sections', action: 'Edited section',
    before: async ({ p }) => {
      const id = toId(p.id) ?? 0;
      const [s] = await query('SELECT InstructorId AS instructorId, Capacity AS capacity, Room AS room FROM dbo.Sections WHERE SectionId = @id', { id });
      if (!s) return null;
      s.meetings = await query(
        `SELECT DayOfWeek AS day, CONVERT(char(5), StartTime, 108) AS startTime, CONVERT(char(5), EndTime, 108) AS endTime,
                Type AS type, Room AS room
         FROM dbo.SectionMeetings WHERE SectionId = @id`,
        { id },
      );
      return s;
    },
    refs: ({ p }) => ({ section: ['section', p.id] }),
    entity: ({ p }) => ['section', p.id],
    describe: async ({ p, body, before: s, names }) => {
      const label = names.section[0] ?? `section #${p.id}`;
      if (!s) return `Edited ${label}`;
      const changes = [];
      const instructorId = toId(body.instructorId);
      if ((instructorId ?? null) !== (s.instructorId ?? null)) {
        const [from, to] = await Promise.all([labelsOf('user', [s.instructorId]), labelsOf('user', [instructorId])]);
        changes.push(arrow('instructor', from[0], to[0]));
      }
      if (Number(body.capacity) !== s.capacity) changes.push(arrow('capacity', s.capacity, body.capacity));
      const room = typeof body.room === 'string' && body.room.trim() ? body.room.trim().toUpperCase() : null;
      if (room !== (s.room ?? null)) changes.push(arrow('room', s.room, room));
      const was = meetingsText(s.meetings, s.room);
      const now = meetingsText(body.meetings ?? [], room);
      if (was !== now) changes.push(`timetable ${was} → ${now}`);
      return `Edited ${label}: ${changes.join('; ') || 'no changes'}`;
    },
  },
  {
    method: 'DELETE', path: '/coordinator/sections/:id', category: 'sections', action: 'Deleted section',
    refs: ({ p }) => ({ section: ['section', p.id] }),
    entity: ({ p }) => ['section', p.id],
    describe: ({ names }) => `Deleted section ${names.section[0] ?? ''}`,
  },
  {
    method: 'POST', path: '/coordinator/schedule/apply', category: 'sections', action: 'Applied schedule recommendations',
    describe: ({ body, response }) =>
      `Applied ${plural(body.items?.length ?? 0, 'schedule recommendation')}: ${response?.created ?? 0} new sections, ${response?.updated ?? 0} updated (${(body.items ?? []).slice(0, 12).map((i) => `${i.code}-${i.sectionNumber}`).join(', ')}${(body.items?.length ?? 0) > 12 ? ', …' : ''})`,
  },
  {
    method: 'PUT', path: '/coordinator/schedule/settings', category: 'sections', action: 'Changed scheduling rules',
    describe: ({ body }) => `Set scheduling rules: ${body.maxHours} h a week (${body.assistantMaxHours} for research assistants, ${body.deanMaxHours} for deans), classes ${body.dayStart} to ${body.dayEnd}, ${body.classMinutes} minutes with ${body.breakMinutes}-minute breaks, late hours from ${body.eveningFrom}`,
  },
  {
    method: 'POST', path: '/coordinator/schedule/rooms', category: 'sections', action: 'Added room',
    describe: ({ body }) => `Added ${body.kind} ${body.code} with ${body.seats} seats`,
  },
  {
    method: 'PUT', path: '/coordinator/schedule/rooms/:id', category: 'sections', action: 'Edited room',
    describe: ({ body }) => `Saved room ${body.code}: ${body.kind}, ${body.seats} seats, ${body.isActive === false ? 'not in use' : 'in use'}`,
  },
  {
    method: 'PUT', path: '/coordinator/schedule/instructors/:id/branches', category: 'users', action: "Set lecturer's branches",
    refs: ({ p }) => ({ person: ['user', p.id] }),
    entity: ({ p }) => ['user', p.id],
    describe: ({ body, names }) => `Set ${names.person[0] ?? '(unknown)'}'s branches: ${(body.branches ?? []).join(', ') || 'none'}`,
  },
  {
    method: 'POST', path: '/coordinator/sections/:id/move', category: 'sections', action: 'Moved students',
    refs: ({ p, body }) => ({ from: ['section', p.id], to: ['section', body.targetSectionId], students: ['user', body.studentIds ?? []] }),
    entity: ({ p }) => ['section', p.id],
    describe: ({ names }) =>
      `Moved ${plural(names.students.length, 'student')} from ${names.from[0] ?? '(unknown)'} to ${names.to[0] ?? '(unknown)'}: ${listOf(names.students, 10)}`,
  },
  {
    method: 'PATCH', path: '/faculty/sections/:id', category: 'sections', action: 'Changed capacity',
    before: async ({ p }) => (await query('SELECT Capacity AS capacity FROM dbo.Sections WHERE SectionId = @id', { id: toId(p.id) ?? 0 }))[0] ?? null,
    refs: ({ p }) => ({ section: ['section', p.id] }),
    entity: ({ p }) => ['section', p.id],
    describe: ({ body, before, names }) => `Changed the capacity of ${names.section[0] ?? '(unknown)'}: ${before?.capacity ?? '?'} → ${body.capacity}`,
  },

  // Grades
  {
    method: 'POST', path: '/faculty/sections/:id/assessments', category: 'grades', action: 'Added graded part',
    refs: ({ p }) => ({ section: ['section', p.id] }),
    entity: ({ p }) => ['section', p.id],
    describe: ({ body, names }) => `Added graded part "${body.name}" (${body.weight}%) to ${names.section[0] ?? '(unknown)'}`,
  },
  {
    method: 'PUT', path: '/faculty/sections/:id/assessments/:assessmentId', category: 'grades', action: 'Edited graded part',
    refs: ({ p }) => ({ section: ['section', p.id], assessment: ['assessment', p.assessmentId] }),
    entity: ({ p }) => ['section', p.id],
    describe: ({ body, names }) => `Changed graded part ${names.assessment[0] ?? '(unknown)'} to "${body.name}" (${body.weight}%) in ${names.section[0] ?? '(unknown)'}`,
  },
  {
    method: 'DELETE', path: '/faculty/sections/:id/assessments/:assessmentId', category: 'grades', action: 'Deleted graded part',
    refs: ({ p }) => ({ section: ['section', p.id], assessment: ['assessment', p.assessmentId] }),
    entity: ({ p }) => ['section', p.id],
    describe: ({ names }) => `Deleted graded part ${names.assessment[0] ?? ''} and its scores from ${names.section[0] ?? '(unknown)'}`,
  },
  {
    method: 'PUT', path: '/faculty/sections/:id/scores', category: 'grades', action: 'Saved scores',
    refs: ({ p, body }) => ({
      section: ['section', p.id],
      students: ['user', Array.isArray(body.scores) ? body.scores.map((s) => s.studentId) : []],
      parts: ['assessment', Array.isArray(body.scores) ? body.scores.map((s) => s.assessmentId) : []],
    }),
    entity: ({ p }) => ['section', p.id],
    describe: ({ body, names }) => {
      const scores = Array.isArray(body.scores) ? body.scores : [];
      const removed = scores.filter((s) => s.score === null || s.score === '').length;
      return (
        `Saved ${plural(scores.length - removed, 'score')}${removed ? ` and removed ${removed}` : ''} in ${names.section[0] ?? '(unknown)'} ` +
        `(${listOf(names.parts, 4)}) for ${listOf(names.students, 8)}`
      );
    },
  },
  {
    method: 'POST', path: '/faculty/sections/:id/publish', category: 'grades', action: 'Published final grades',
    refs: ({ p, body }) => ({
      section: ['section', p.id],
      overridden: ['enrollment', Array.isArray(body.overrides) ? body.overrides.map((o) => o.enrollmentId) : []],
    }),
    entity: ({ p }) => ['section', p.id],
    describe: ({ body, names, response }) => {
      const overrides = Array.isArray(body.overrides) ? body.overrides : [];
      return (
        `Published final grades in ${names.section[0] ?? '(unknown)'}${response?.published != null ? ` for ${plural(response.published, 'student')}` : ''}` +
        (overrides.length ? `; set by hand: ${overrides.map((o, i) => `${names.overridden[i] ?? 'a student'} ${o.grade}`).join(', ')}` : '')
      );
    },
  },

  // Attendance
  {
    method: 'PUT', path: '/faculty/sections/:id/attendance', category: 'attendance', action: 'Took attendance',
    refs: ({ p }) => ({ section: ['section', p.id] }),
    entity: ({ p }) => ['section', p.id],
    describe: ({ body, names }) => {
      const tally = {};
      for (const r of Array.isArray(body.records) ? body.records : []) tally[r.status] = (tally[r.status] ?? 0) + 1;
      const counts = Object.entries(tally).map(([status, count]) => `${count} ${status}`).join(', ');
      return `Took ${body.type ?? 'lecture'} attendance in ${names.section[0] ?? '(unknown)'} for ${body.date}: ${counts || 'no students'}`;
    },
  },
];

// Express-style patterns ('/sections/:id') as regular expressions.
for (const r of ROUTES) {
  const keys = [];
  const source = r.path.replace(/:(\w+)/g, (_, key) => {
    keys.push(key);
    return '([^/]+)';
  });
  r.regex = new RegExp(`^${source}/?$`);
  r.keys = keys;
}

function match(method, path) {
  for (const r of ROUTES) {
    if (r.method !== method) continue;
    const m = r.regex.exec(path);
    if (m) return { route: r, p: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])) };
  }
  return null;
}

/** A copy of the request body with passwords and tokens removed. */
function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) ? (v ? '[removed]' : v) : redact(v)]));
  }
  return value;
}

const outcomeOf = (status) => (status < 400 ? 'success' : status === 401 || status === 403 ? 'denied' : status >= 500 ? 'error' : 'failed');
const clip = (text, max) => (text == null ? null : String(text).slice(0, max));

/**
 * Express middleware, mounted on /api before the routes: records changes, sign-ins and refused requests.
 * It names the records involved before the change runs and writes the entry once the response is sent,
 * so it never slows down or breaks the request itself.
 */
export async function auditTrail(req, res, next) {
  const isChange = MUTATIONS.has(req.method);
  const found = isChange ? match(req.method, req.path) : null;
  const started = process.hrtime.bigint();
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const ctx = { p: found?.p ?? {}, body, names: {}, before: null };

  // Capture what the route answered: the new record's id, or the error message the user saw.
  const json = res.json.bind(res);
  res.json = (payload) => {
    ctx.response = payload;
    return json(payload);
  };

  if (found) {
    try {
      const refs = Object.entries(found.route.refs?.(ctx) ?? {});
      const [before, ...labels] = await Promise.all([
        found.route.before?.(ctx) ?? null,
        ...refs.map(([, [type, ids]]) => labelsOf(type, Array.isArray(ids) ? ids : [ids])),
      ]);
      ctx.before = before;
      refs.forEach(([key], i) => (ctx.names[key] = labels[i]));
    } catch (err) {
      logEvent('warning', 'Audit log could not name the records of a change', err.message);
    }
  }

  res.on('finish', () => {
    const status = res.statusCode;
    if (!isChange && status !== 403) return; // reads aren't recorded, unless they were refused
    record(req, ctx, found, status, Number(process.hrtime.bigint() - started) / 1e6).catch((err) =>
      logEvent('fault', 'Could not write to the audit log', err.message),
    );
  });
  next();
}

async function record(req, ctx, found, status, ms) {
  const route = found?.route;
  const isLogin = route?.path === '/auth/login';
  // A wrong password is a failed sign-in, not a refused request.
  const outcome = isLogin && status === 401 ? 'failed' : outcomeOf(status);
  const ok = outcome === 'success';
  const error = ok ? null : (ctx.response?.error ?? `HTTP ${status}`);
  // The signed-in user (authenticate ran during the request), or the account that just signed in.
  const user = req.user ?? (isLogin && ok ? { id: ctx.response?.user?.id, roles: ctx.response?.user?.roles } : null);
  Object.assign(ctx, { ok, error, user });
  // Every names.key exists, even if naming failed, so describe() can read names.key[0].
  for (const [key] of Object.entries(route?.refs?.(ctx) ?? {})) ctx.names[key] ??= [];

  let category = route?.category ?? (outcome === 'denied' ? 'security' : 'other');
  let action = typeof route?.action === 'function' ? route.action(ctx) : route?.action;
  let summary;
  let entity = [null, null];
  try {
    const [type, id] = route?.entity?.(ctx) ?? [];
    entity = [type && toId(id) ? type : null, toId(id)];
    // A record created by this request: name it now that it exists.
    if (entity[0] && ok && req.method === 'POST') {
      ctx.entityLabel = (await labelsOf(entity[0], [entity[1]]))[0];
    }
    if (route?.describe) summary = await route.describe(ctx);
  } catch (err) {
    summary = null;
    logEvent('warning', 'Audit log could not describe a change', err.message);
  }
  if (isLogin && !ok) action = 'Sign-in failed';
  if (!route) {
    action = outcome === 'denied' ? 'Refused request' : `${req.method} request`;
    summary = `${req.method} ${req.originalUrl.split('?')[0]}`;
  }
  summary ??= action;
  if (!ok && !isLogin) summary = `${outcome === 'denied' ? 'Refused' : 'Failed'}: ${summary}`;

  const details = JSON.stringify({
    params: Object.keys(ctx.p).length ? ctx.p : undefined,
    query: Object.keys(req.query ?? {}).length ? req.query : undefined,
    request: Object.keys(ctx.body).length ? redact(ctx.body) : undefined,
    response: ok && ctx.response && typeof ctx.response === 'object' && !Array.isArray(ctx.response) ? redact(ctx.response) : undefined,
  });

  await query(
    `INSERT INTO dbo.AuditLog (UserId, UserName, UserRoles, Category, Action, Summary, Outcome, Error, EntityType, EntityId,
                               Method, Path, Status, DurationMs, Ip, UserAgent, Details)
     VALUES (@userId, (SELECT FirstName + ' ' + LastName FROM dbo.Users WHERE UserId = @userId), @roles, @category, @action,
             @summary, @outcome, @error, @entityType, @entityId, @method, @path, @status, @ms, @ip, @userAgent, @details)`,
    {
      userId: user?.id ?? null,
      roles: user?.roles?.join(',') ?? null,
      category,
      action: clip(action, 60),
      summary: clip(summary, 1000),
      outcome,
      error: clip(error, 500),
      entityType: entity[0],
      entityId: entity[0] ? entity[1] : null,
      method: req.method,
      path: clip(req.originalUrl.split('?')[0], 300),
      status,
      ms: Math.round(ms),
      ip: clip((req.headers['x-forwarded-for']?.split(',')[0] ?? req.socket.remoteAddress ?? '').trim() || null, 64),
      userAgent: clip(req.headers['user-agent'] ?? null, 300),
      details: details.length > MAX_DETAILS ? JSON.stringify({ truncated: true, text: details.slice(0, MAX_DETAILS) }) : details,
    },
  );
}
