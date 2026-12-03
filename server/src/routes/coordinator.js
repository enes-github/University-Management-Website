// Course coordinator tools: sections and weekly meeting times (terms are in terms.js), and moving students
// between sections of a course. Coordinators and deans work on their own faculty's sections.
import { Router } from 'express';
import { query, withTransaction } from '../db.js';
import { MEETING_TYPES, attachMeetings, meetingTypeProblem, studentSemester, summarize } from '../lib/academics.js';
import { HttpError, parseId, requireRole } from '../lib/http.js';
import { facultyScope } from '../lib/scope.js';
import { loadOfficeHours } from '../lib/officeHours.js';
import { DEFAULT_SETTINGS, SOURCE_LABEL, applyPlanItem, assertNoClashes, buildPlan, loadSettings, normalizeRooms, overlaps, recommendSection, saveMeetings, squeezeRoom } from '../lib/scheduling.js';

const router = Router();
router.use(requireRole('coordinator', 'dean', 'admin'));

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

// ---- Sections ----
// A section belongs to the faculty it is held for (Sections.FacultyId), which is not always the course's
// faculty: Architecture holds its own MATH125 sections although Engineering owns the course. Coordinators
// and deans manage their own faculty's sections only; admins, and staff with no faculty, see everything.

// SQL condition on a section (aliased `s`) for the scope above.
// University courses (a department without a faculty, e.g. TARH) are left to the administrators.
const SECTION_SCOPE_SQL = '(@facultyId IS NULL OR (s.FacultyId = @facultyId AND (d.FacultyId IS NOT NULL OR @withUniversity = 1)))';

// SQL condition on a course (aliased `c`, department `d`): the faculty can open sections of it. That is
// its own courses and other faculties' courses in one of its programs' curricula, but not university courses.
const OFFERABLE_SQL = `(@facultyId IS NULL OR (d.FacultyId IS NOT NULL AND (d.FacultyId = @facultyId
  OR EXISTS (SELECT 1 FROM dbo.ProgramCourses pc JOIN dbo.Departments p ON p.DepartmentId = pc.DepartmentId
             WHERE pc.CourseId = c.CourseId AND p.FacultyId = @facultyId))))`;

/** Loads a course a new section is opened for, refusing courses the faculty doesn't teach. */
async function assertCourseOfferable(courseId, facultyId, tx) {
  const [course] = await query(
    `SELECT c.Code AS code, c.Kind AS kind, d.FacultyId AS facultyId, CASE WHEN ${OFFERABLE_SQL} THEN 1 ELSE 0 END AS offerable
     FROM dbo.Courses c JOIN dbo.Departments d ON d.DepartmentId = c.DepartmentId WHERE c.CourseId = @courseId`,
    { courseId, facultyId },
    tx,
  );
  if (!course) throw new HttpError(404, 'Course not found');
  if (!course.offerable) throw new HttpError(403, `${course.code} is not taught in your faculty's programs`);
  return course;
}

/** Refuses a section another faculty manages. */
async function assertSectionInScope(section, facultyId, tx) {
  if (facultyId == null) return;
  const [course] = await query('SELECT d.FacultyId AS facultyId FROM dbo.Courses c JOIN dbo.Departments d ON d.DepartmentId = c.DepartmentId WHERE c.CourseId = @id', { id: section.courseId }, tx);
  if (course && course.facultyId == null) throw new HttpError(403, `${section.code} is a university course, managed by the administrators`);
  if (section.facultyId === facultyId) return;
  const [owner] = await query('SELECT Name AS name FROM dbo.Faculties WHERE FacultyId = @id', { id: section.facultyId ?? 0 }, tx);
  throw new HttpError(403, `${section.code} section ${section.sectionNumber} is managed by ${owner?.name ?? 'the administrators'}`);
}

const kindOf = async (courseId, tx) =>
  (await query('SELECT Code AS code, Kind AS kind FROM dbo.Courses WHERE CourseId = @courseId', { courseId }, tx))[0];

// Courses the faculty can open sections of (see OFFERABLE_SQL).
router.get('/courses', async (req, res) => {
  const facultyId = await facultyScope(req);
  res.json(
    await query(
      `SELECT c.CourseId AS id, c.Code AS code, c.Title AS title, c.Kind AS kind, d.Code AS department, f.Code AS faculty
       FROM dbo.Courses c JOIN dbo.Departments d ON d.DepartmentId = c.DepartmentId
       LEFT JOIN dbo.Faculties f ON f.FacultyId = d.FacultyId
       WHERE ${OFFERABLE_SQL}
       ORDER BY c.Code`,
      { facultyId },
    ),
  );
});

/** Refuses meetings that don't fit the course kind, e.g. a lab on a lecture-only course. */
function assertMeetingTypes(course, meetings) {
  const problem = meetingTypeProblem(course.kind, course.code, meetings);
  if (problem) throw new HttpError(400, problem);
}

// Lecturers who can be given a section: the faculty's own staff, plus (with ?courseId=) the staff of the
// course's faculty, who often teach service courses such as Engineering's MATH125 for Architecture.
router.get('/instructors', async (req, res) => {
  const facultyId = await facultyScope(req);
  const courseId = req.query.courseId ? parseId(req.query.courseId) : null;
  const instructors = await query(
    `SELECT u.UserId AS id, ISNULL(u.Title + ' ', '') + u.FirstName + ' ' + u.LastName AS name,
            ISNULL(d.Code, f.Code) AS department, f.Name AS facultyName
     FROM dbo.Users u
     LEFT JOIN dbo.Departments d ON d.DepartmentId = u.DepartmentId
     LEFT JOIN dbo.Faculties f ON f.FacultyId = ISNULL(u.FacultyId, d.FacultyId)
     WHERE u.Role = 'faculty' AND u.IsActive = 1
       AND (@facultyId IS NULL OR f.FacultyId = @facultyId
            OR f.FacultyId = (SELECT cd.FacultyId FROM dbo.Courses c JOIN dbo.Departments cd ON cd.DepartmentId = c.DepartmentId
                              WHERE c.CourseId = @courseId))
     ORDER BY u.LastName, u.FirstName`,
    { facultyId, courseId },
  );
  // With their office hours, so the section form can warn about clashes before saving.
  const hours = await loadOfficeHours(instructors.map((i) => i.id));
  res.json(instructors.map((i) => ({ ...i, officeHours: hours.get(i.id) })));
});

router.get('/sections', async (req, res) => {
  const termId = parseId(req.query.termId);
  const facultyId = await facultyScope(req);
  // ?rooms=true is for a room's week: university courses are included there, without saying which, so a
  // room they use doesn't look free.
  const roomView = req.query.rooms === 'true';
  const sections = await query(
    `SELECT s.SectionId AS id, s.CourseId AS courseId, IIF(d.FacultyId IS NULL, 1, 0) AS university, c.Code AS code, c.Title AS title, c.Credits AS credits, c.Ects AS ects, c.Kind AS kind,
            d.Code AS department, s.SectionNumber AS sectionNumber, s.Capacity AS capacity, s.Room AS room,
            s.FacultyId AS facultyId, (SELECT sf.Code FROM dbo.Faculties sf WHERE sf.FacultyId = s.FacultyId) AS faculty,
            s.InstructorId AS instructorId, i.FirstName + ' ' + i.LastName AS instructor,
            (SELECT COUNT(*) FROM dbo.Enrollments e
             WHERE e.SectionId = s.SectionId AND e.Status IN ('pending', 'approved')) AS enrolled,
            (SELECT COUNT(*) FROM dbo.Enrollments e WHERE e.SectionId = s.SectionId) AS everEnrolled
     FROM dbo.Sections s
     JOIN dbo.Courses c ON c.CourseId = s.CourseId
     JOIN dbo.Departments d ON d.DepartmentId = c.DepartmentId
     LEFT JOIN dbo.Users i ON i.UserId = s.InstructorId
     WHERE s.TermId = @termId AND ${SECTION_SCOPE_SQL}
     ORDER BY c.Code, s.SectionNumber`,
    { termId, facultyId, withUniversity: roomView ? 1 : 0 },
  );
  const shown = facultyId != null && roomView ? sections.map((s) => (s.university ? { ...s, code: 'University course', title: '' } : s)) : sections;
  res.json(await attachMeetings(shown));
});

function parseMeetings(raw) {
  if (!Array.isArray(raw) || raw.length === 0) throw new HttpError(400, 'Add at least one weekly meeting time');
  if (raw.length > 10) throw new HttpError(400, 'A section can have at most 10 weekly meetings');
  const meetings = raw.map((m) => {
    const day = Number(m.day);
    if (!Number.isInteger(day) || day < 1 || day > 7) throw new HttpError(400, 'Each meeting needs a valid day');
    if (!TIME.test(m.startTime) || !TIME.test(m.endTime)) throw new HttpError(400, 'Times must look like 09:00');
    if (m.endTime <= m.startTime) throw new HttpError(400, `${DAY_NAMES[day - 1]} ${m.startTime}: end time must be after start time`);
    const type = m.type ?? 'lecture';
    if (!MEETING_TYPES.includes(type)) throw new HttpError(400, 'Each meeting must be a lecture or a lab');
    // A meeting may have its own room, e.g. a lab; empty means the section's room.
    const room = typeof m.room === 'string' && m.room.trim() ? m.room.trim().toUpperCase().slice(0, 20) : null;
    return { day, startTime: m.startTime, endTime: m.endTime, type, room };
  });
  for (const [i, a] of meetings.entries()) {
    for (const b of meetings.slice(i + 1)) {
      if (overlaps(a, b)) throw new HttpError(400, `Two meetings of this section overlap on ${DAY_NAMES[a.day - 1]}`);
    }
  }
  return meetings;
}

function parseSection(body) {
  const capacity = Number(body.capacity);
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 500) {
    throw new HttpError(400, 'Capacity must be a whole number between 1 and 500');
  }
  const room = typeof body.room === 'string' && body.room.trim() ? body.room.trim().toUpperCase().slice(0, 20) : null;
  return {
    instructorId: body.instructorId ? parseId(body.instructorId) : null,
    capacity,
    room,
    meetings: parseMeetings(body.meetings),
  };
}

router.post('/sections', async (req, res) => {
  const body = req.body ?? {};
  const courseId = parseId(body.courseId);
  const termId = parseId(body.termId);
  const section = parseSection(body);
  const facultyId = await facultyScope(req);

  const id = await withTransaction(async (tx) => {
    const course = await assertCourseOfferable(courseId, facultyId, tx);
    assertMeetingTypes(course, section.meetings);
    // Held for the creator's faculty; an admin may name one, else it goes to the course's faculty.
    const sectionFacultyId = facultyId ?? (body.facultyId ? parseId(body.facultyId) : course.facultyId);
    await normalizeRooms(section, tx);
    await assertNoClashes({ termId, ...section }, tx);
    let sectionNumber = body.sectionNumber ? Number(body.sectionNumber) : null;
    if (sectionNumber === null) {
      [{ sectionNumber }] = await query(
        `SELECT ISNULL(MAX(SectionNumber), 0) + 1 AS sectionNumber FROM dbo.Sections
         WHERE CourseId = @courseId AND TermId = @termId`,
        { courseId, termId },
        tx,
      );
    } else if (!Number.isInteger(sectionNumber) || sectionNumber < 1 || sectionNumber > 99) {
      throw new HttpError(400, 'Section number must be between 1 and 99');
    }

    const [{ id }] = await query(
      `INSERT INTO dbo.Sections (CourseId, TermId, SectionNumber, InstructorId, Capacity, Room, FacultyId)
       OUTPUT INSERTED.SectionId AS id
       VALUES (@courseId, @termId, @sectionNumber, @instructorId, @capacity, @room, @sectionFacultyId)`,
      { courseId, termId, sectionNumber, instructorId: section.instructorId, capacity: section.capacity, room: section.room, sectionFacultyId },
      tx,
    );
    await saveMeetings(id, section.meetings, tx);
    return id;
  });
  res.status(201).json({ id });
});

router.put('/sections/:id', async (req, res) => {
  const sectionId = parseId(req.params.id);
  const section = parseSection(req.body ?? {});
  const facultyId = await facultyScope(req);

  await withTransaction(async (tx) => {
    const [existing] = await query(
      `SELECT s.TermId AS termId, s.CourseId AS courseId, s.FacultyId AS facultyId, s.SectionNumber AS sectionNumber,
              (SELECT COUNT(*) FROM dbo.Enrollments e
               WHERE e.SectionId = s.SectionId AND e.Status IN ('pending', 'approved')) AS enrolled
       FROM dbo.Sections s WITH (UPDLOCK) WHERE s.SectionId = @sectionId`,
      { sectionId },
      tx,
    );
    if (!existing) throw new HttpError(404, 'Section not found');
    const course = await kindOf(existing.courseId, tx);
    await assertSectionInScope({ ...existing, code: course.code }, facultyId, tx);
    assertMeetingTypes(course, section.meetings);
    if (section.capacity < existing.enrolled) {
      throw new HttpError(400, `Capacity cannot be lower than the ${existing.enrolled} students already registered`);
    }
    await normalizeRooms(section, tx);
    await assertNoClashes({ termId: existing.termId, sectionId, ...section }, tx);
    await query(
      `UPDATE dbo.Sections SET InstructorId = @instructorId, Capacity = @capacity, Room = @room
       WHERE SectionId = @sectionId`,
      { sectionId, instructorId: section.instructorId, capacity: section.capacity, room: section.room },
      tx,
    );
    await saveMeetings(sectionId, section.meetings, tx);
  });
  res.json({ ok: true });
});

router.delete('/sections/:id', async (req, res) => {
  const sectionId = parseId(req.params.id);
  const facultyId = await facultyScope(req);
  await withTransaction(async (tx) => {
    const [target] = await query(
      `SELECT s.FacultyId AS facultyId, s.CourseId AS courseId, s.SectionNumber AS sectionNumber, c.Code AS code
       FROM dbo.Sections s JOIN dbo.Courses c ON c.CourseId = s.CourseId WHERE s.SectionId = @sectionId`,
      { sectionId },
      tx,
    );
    if (!target) throw new HttpError(404, 'Section not found');
    await assertSectionInScope(target, facultyId, tx);
    const [{ registrations }] = await query(
      'SELECT COUNT(*) AS registrations FROM dbo.Enrollments WHERE SectionId = @sectionId',
      { sectionId },
      tx,
    );
    if (registrations > 0) {
      throw new HttpError(409, 'This section has registration records, so it cannot be deleted. You can still edit it.');
    }
    await query('DELETE FROM dbo.Announcements WHERE SectionId = @sectionId', { sectionId }, tx);
    const [deleted] = await query(
      'DELETE FROM dbo.Sections OUTPUT DELETED.SectionId AS id WHERE SectionId = @sectionId',
      { sectionId },
      tx,
    );
    if (!deleted) throw new HttpError(404, 'Section not found');
  });
  res.json({ ok: true });
});

// ---- Recommended scheduling: settings, rooms, lecturers' branches and recommendations (see lib/scheduling.js) ----

/** The faculty being scheduled: the user's own, or the one an admin chose. */
async function scheduleFaculty(req) {
  const own = await facultyScope(req);
  if (own != null) return own;
  const chosen = req.query.facultyId ?? req.body?.facultyId;
  if (!chosen) throw new HttpError(400, 'Choose a faculty');
  return parseId(chosen);
}

function parseRoom(body) {
  const code = typeof body.code === 'string' ? body.code.trim().toUpperCase().slice(0, 20) : '';
  const seats = Number(body.seats);
  if (!code) throw new HttpError(400, 'Room code is required');
  if (!Number.isInteger(seats) || seats < 1 || seats > 1000) throw new HttpError(400, 'Seats must be a whole number between 1 and 1000');
  if (!['classroom', 'lab'].includes(body.kind)) throw new HttpError(400, 'A room is a classroom or a lab');
  return { code, seats, kind: body.kind, isActive: body.isActive !== false };
}

router.get('/schedule/rooms', async (req, res) => {
  const facultyId = await scheduleFaculty(req);
  res.json(await query('SELECT RoomId AS id, Code AS code, Kind AS kind, Seats AS seats, IsActive AS isActive FROM dbo.Rooms WHERE FacultyId = @facultyId ORDER BY Kind, Code', { facultyId }));
});

router.post('/schedule/rooms', async (req, res) => {
  const facultyId = await scheduleFaculty(req);
  const room = parseRoom(req.body ?? {});
  const [{ id }] = await query(
    'INSERT INTO dbo.Rooms (Code, FacultyId, Kind, Seats, IsActive) OUTPUT INSERTED.RoomId AS id VALUES (@code, @facultyId, @kind, @seats, @isActive)',
    { ...room, facultyId },
  );
  res.status(201).json({ id });
});

router.put('/schedule/rooms/:id', async (req, res) => {
  const facultyId = await scheduleFaculty(req);
  const id = parseId(req.params.id);
  const room = parseRoom(req.body ?? {});
  await withTransaction(async (tx) => {
    const [current] = await query('SELECT Code AS code FROM dbo.Rooms WITH (UPDLOCK) WHERE RoomId = @id AND FacultyId = @facultyId', { id, facultyId }, tx);
    if (!current) throw new HttpError(404, 'Room not found');
    if (squeezeRoom(current.code) !== squeezeRoom(room.code)) {
      const all = await query('SELECT Code AS code FROM dbo.Rooms WHERE RoomId <> @id', { id }, tx);
      if (all.some((r) => squeezeRoom(r.code) === squeezeRoom(room.code))) throw new HttpError(409, `There is already a room ${room.code}`);
    }
    await query('UPDATE dbo.Rooms SET Code = @code, Kind = @kind, Seats = @seats, IsActive = @isActive WHERE RoomId = @id', { ...room, id }, tx);
    // Sections keep the room's code as text, so a new name has to follow to them.
    if (current.code !== room.code) {
      const same = (column) => `REPLACE(REPLACE(UPPER(${column}), ' ', ''), '-', '') = @old`;
      const names = { old: squeezeRoom(current.code), code: room.code };
      await query(`UPDATE dbo.Sections SET Room = @code WHERE ${same('Room')}`, names, tx);
      await query(`UPDATE dbo.SectionMeetings SET Room = @code WHERE ${same('Room')}`, names, tx);
    }
  });
  res.json({ ok: true });
});

// The faculty's lecturers with their branches and this term's teaching hours.
router.get('/schedule/instructors', async (req, res) => {
  const facultyId = await scheduleFaculty(req);
  const termId = parseId(req.query.termId);
  const people = await query(
    `SELECT u.UserId AS id, ISNULL(u.Title + ' ', '') + u.FirstName + ' ' + u.LastName AS name, u.LastName AS lastName, d.Code AS department,
            (SELECT COUNT(*) FROM dbo.Sections s WHERE s.InstructorId = u.UserId AND s.TermId = @termId) AS sections,
            (SELECT ISNULL(SUM(CASE WHEN DATEDIFF(MINUTE, m.StartTime, m.EndTime) < 40 THEN 1 ELSE (DATEDIFF(MINUTE, m.StartTime, m.EndTime) + 10) / 50 END), 0) FROM dbo.Sections s
             JOIN dbo.SectionMeetings m ON m.SectionId = s.SectionId WHERE s.InstructorId = u.UserId AND s.TermId = @termId) AS hours
     FROM dbo.Users u LEFT JOIN dbo.Departments d ON d.DepartmentId = u.DepartmentId
     WHERE u.Role = 'faculty' AND u.IsActive = 1 AND ISNULL(u.FacultyId, d.FacultyId) = @facultyId
     ORDER BY u.LastName, u.FirstName`,
    { facultyId, termId },
  );
  const branches = await query(
    'SELECT b.UserId AS userId, d.Code AS code, b.Source AS source FROM dbo.InstructorBranches b JOIN dbo.Departments d ON d.DepartmentId = b.DepartmentId WHERE d.FacultyId IS NOT NULL',
  );
  res.json(
    people.map((p) => {
      const list = branches.filter((b) => b.userId === p.id && b.code !== p.department).map((b) => ({ code: b.code, source: b.source, label: SOURCE_LABEL[b.source] }));
      if (p.department) list.unshift({ code: p.department, source: 'listed', label: 'their department', own: true });
      return { ...p, hours: Math.round(Number(p.hours)), branches: list };
    }),
  );
});

// Sets a lecturer's extra branches. Ones already there keep their source unless named in `confirm`, which
// makes them the coordinator's decision, like any newly added one. University courses aren't branches here.
router.put('/schedule/instructors/:id/branches', async (req, res) => {
  const facultyId = await scheduleFaculty(req);
  const userId = parseId(req.params.id);
  const codes = [...new Set((req.body?.branches ?? []).map((c) => String(c).toUpperCase()))];
  const confirmed = new Set((req.body?.confirm ?? []).map((c) => String(c).toUpperCase()));
  const [person] = await query(
    `SELECT d.Code AS department FROM dbo.Users u LEFT JOIN dbo.Departments d ON d.DepartmentId = u.DepartmentId
     WHERE u.UserId = @userId AND u.Role = 'faculty' AND ISNULL(u.FacultyId, d.FacultyId) = @facultyId`,
    { userId, facultyId },
  );
  if (!person) throw new HttpError(404, 'Lecturer not found in this faculty');
  await withTransaction(async (tx) => {
    const before = await query('SELECT d.Code AS code, b.Source AS source FROM dbo.InstructorBranches b JOIN dbo.Departments d ON d.DepartmentId = b.DepartmentId WHERE b.UserId = @userId', { userId }, tx);
    await query(
      `DELETE b FROM dbo.InstructorBranches b JOIN dbo.Departments d ON d.DepartmentId = b.DepartmentId
       WHERE b.UserId = @userId AND d.FacultyId IS NOT NULL`,
      { userId },
      tx,
    );
    for (const code of codes.filter((c) => c !== person.department)) {
      const [department] = await query('SELECT DepartmentId AS id, FacultyId AS facultyId FROM dbo.Departments WHERE Code = @code', { code }, tx);
      if (!department) throw new HttpError(400, `Unknown department ${code}`);
      if (department.facultyId == null) throw new HttpError(403, `${code} is run by the administrators, so it can't be a branch here`);
      const kept = before.find((b) => b.code === code)?.source;
      const source = !kept || confirmed.has(code) ? 'coordinator' : kept;
      await query('INSERT INTO dbo.InstructorBranches (UserId, DepartmentId, Source) VALUES (@userId, @id, @source)', { userId, id: department.id, source }, tx);
    }
  });
  res.json({ ok: true });
});

// The rules a faculty's recommendations follow.
router.get('/schedule/settings', async (req, res) => {
  res.json({ ...(await loadSettings(await scheduleFaculty(req))), defaults: DEFAULT_SETTINGS });
});

router.put('/schedule/settings', async (req, res) => {
  const facultyId = await scheduleFaculty(req);
  const body = req.body ?? {};
  const whole = (field, label, min, max) => {
    const value = Number(body[field]);
    if (!Number.isInteger(value) || value < min || value > max) throw new HttpError(400, `${label} must be a whole number between ${min} and ${max}`);
    return value;
  };
  const time = (field, label) => {
    if (!TIME.test(body[field] ?? '')) throw new HttpError(400, `${label} must look like 08:30`);
    return body[field];
  };
  const settings = {
    maxHours: whole('maxHours', 'The weekly limit', 1, 40),
    assistantMaxHours: whole('assistantMaxHours', "A research assistant's limit", 1, 40),
    deanMaxHours: whole('deanMaxHours', "A dean's limit", 1, 40),
    dayStart: time('dayStart', 'The first class'),
    dayEnd: time('dayEnd', 'The last class'),
    classMinutes: whole('classMinutes', 'A class', 20, 240),
    breakMinutes: whole('breakMinutes', 'A break', 0, 60),
    eveningFrom: time('eveningFrom', 'The start of late hours'),
  };
  if (settings.dayEnd <= settings.dayStart) throw new HttpError(400, 'The last class has to finish after the first one starts');
  if (settings.eveningFrom < settings.dayStart || settings.eveningFrom > settings.dayEnd) throw new HttpError(400, 'Late hours have to start within the teaching day');
  await query(
    `MERGE dbo.SchedulingSettings AS t USING (SELECT @facultyId AS FacultyId) AS s ON t.FacultyId = s.FacultyId
     WHEN MATCHED THEN UPDATE SET MaxHours = @maxHours, AssistantMaxHours = @assistantMaxHours, DeanMaxHours = @deanMaxHours,
       DayStart = @dayStart, DayEnd = @dayEnd, ClassMinutes = @classMinutes, BreakMinutes = @breakMinutes, EveningFrom = @eveningFrom
     WHEN NOT MATCHED THEN INSERT (FacultyId, MaxHours, AssistantMaxHours, DeanMaxHours, DayStart, DayEnd, ClassMinutes, BreakMinutes, EveningFrom)
       VALUES (@facultyId, @maxHours, @assistantMaxHours, @deanMaxHours, @dayStart, @dayEnd, @classMinutes, @breakMinutes, @eveningFrom);`,
    { facultyId, ...settings },
  );
  res.json(settings);
});

// Ranked time, room and lecturer options for one section. Changes nothing.
router.get('/schedule/recommend', async (req, res) => {
  const facultyId = await scheduleFaculty(req);
  res.json(
    await recommendSection({
      termId: parseId(req.query.termId),
      facultyId,
      courseId: req.query.courseId ? parseId(req.query.courseId) : null,
      sectionId: req.query.sectionId ? parseId(req.query.sectionId) : null,
      capacity: Number(req.query.capacity) || null,
      instructorId: req.query.instructorId ? parseId(req.query.instructorId) : null,
      keepTimes: req.query.keepTimes === 'true',
    }),
  );
});

// What is unfinished in the term and a proposal to finish it. Changes nothing.
router.get('/schedule/plan', async (req, res) => {
  res.json(await buildPlan(parseId(req.query.termId), await scheduleFaculty(req)));
});

// Applies the chosen recommendations: all of them or, if anything has changed since, none.
router.post('/schedule/apply', async (req, res) => {
  const facultyId = await scheduleFaculty(req);
  const termId = parseId(req.body?.termId);
  const items = req.body?.items;
  if (!Array.isArray(items) || !items.length) throw new HttpError(400, 'Choose at least one recommendation');
  if (items.length > 300) throw new HttpError(400, 'Too many recommendations at once');
  const checked = items.map((raw) => {
    const capacity = Number(raw.capacity);
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 500) throw new HttpError(400, 'Capacity must be a whole number between 1 and 500');
    const meetings = parseMeetings(raw.meetings);
    if (meetings.some((m) => !m.room)) throw new HttpError(400, 'Every meeting needs a room');
    return {
      action: ['update', 'move'].includes(raw.action) ? raw.action : 'create',
      sectionId: ['update', 'move'].includes(raw.action) ? parseId(raw.sectionId) : null,
      previousInstructorId: raw.previousInstructorId ? parseId(raw.previousInstructorId) : null,
      courseId: parseId(raw.courseId),
      code: String(raw.code ?? ''),
      sectionNumber: Number(raw.sectionNumber) || null,
      instructorId: raw.instructorId ? parseId(raw.instructorId) : null,
      capacity,
      room: meetings.find((m) => m.type !== 'lab')?.room ?? meetings[0].room,
      meetings,
    };
  });
  const result = await withTransaction(async (tx) => {
    let created = 0;
    for (const item of checked) {
      if (item.action === 'create') {
        const course = await assertCourseOfferable(item.courseId, facultyId, tx);
        assertMeetingTypes(course, item.meetings);
        created++;
      }
      await applyPlanItem(item, { termId, facultyId }, tx);
    }
    return { created, updated: checked.length - created };
  });
  res.json(result);
});

// ---- Students of a section, and moving them to another section of the same course ----

/** Loads a section with its course and term, refusing sections another faculty manages. */
async function loadSectionInScope(sectionId, facultyId, tx) {
  const [section] = await query(
    `SELECT s.SectionId AS id, s.CourseId AS courseId, s.TermId AS termId, s.FacultyId AS facultyId, c.Code AS code, c.Title AS title,
            s.SectionNumber AS sectionNumber, s.Capacity AS capacity, s.Room AS room, t.Name AS term, t.StartDate AS startDate,
            ISNULL(i.Title + ' ', '') + i.FirstName + ' ' + i.LastName AS instructor,
            (SELECT COUNT(*) FROM dbo.Enrollments e
             WHERE e.SectionId = s.SectionId AND e.Status IN ('pending', 'approved')) AS enrolled
     FROM dbo.Sections s
     JOIN dbo.Courses c ON c.CourseId = s.CourseId
     JOIN dbo.Terms t ON t.TermId = s.TermId
     LEFT JOIN dbo.Users i ON i.UserId = s.InstructorId
     WHERE s.SectionId = @sectionId`,
    { sectionId },
    tx,
  );
  if (!section) throw new HttpError(404, 'Section not found');
  await assertSectionInScope(section, facultyId, tx);
  return section;
}

/** The term's other sections a student is registered in (pending or approved), with their meetings. */
async function otherSectionsOf(studentIds, termId, tx) {
  if (!studentIds.length) return [];
  const rows = await query(
    `SELECT e.StudentId AS studentId, s.SectionId AS id, c.Code AS code, c.Title AS title, s.SectionNumber AS sectionNumber,
            e.Status AS status, i.FirstName + ' ' + i.LastName AS instructor
     FROM dbo.Enrollments e
     JOIN dbo.Sections s ON s.SectionId = e.SectionId
     JOIN dbo.Courses c ON c.CourseId = s.CourseId
     LEFT JOIN dbo.Users i ON i.UserId = s.InstructorId
     WHERE s.TermId = @termId AND e.Status IN ('pending', 'approved')
       AND e.StudentId IN (SELECT CAST(value AS INT) FROM STRING_SPLIT(@ids, ','))
     ORDER BY c.Code`,
    { termId, ids: studentIds.join(',') },
    tx,
  );
  return attachMeetings(rows);
}

// The section's students with their profile, standing and this term's other courses, plus the other
// sections of the course they could be moved to.
router.get('/sections/:id/students', async (req, res) => {
  const section = await loadSectionInScope(parseId(req.params.id), await facultyScope(req));
  const students = await query(
    `SELECT e.EnrollmentId AS enrollmentId, st.UserId AS id, st.StudentNumber AS studentNumber,
            u.FirstName + ' ' + u.LastName AS name, u.Email AS email, st.EnrollmentYear AS enrollmentYear,
            d.Code AS program, d.Name AS programName, f.Name AS facultyName,
            adv.FirstName + ' ' + adv.LastName AS advisor, e.Status AS status, e.LetterGrade AS grade,
            e.RequestedAt AS requestedAt,
            (SELECT COUNT(*) FROM dbo.Attendance a WHERE a.SectionId = e.SectionId AND a.StudentId = e.StudentId) AS attendanceRecords,
            (SELECT COUNT(*) FROM dbo.AssessmentScores sc JOIN dbo.Assessments x ON x.AssessmentId = sc.AssessmentId
             WHERE x.SectionId = e.SectionId AND sc.StudentId = e.StudentId) AS scores
     FROM dbo.Enrollments e
     JOIN dbo.Students st ON st.UserId = e.StudentId
     JOIN dbo.Users u ON u.UserId = st.UserId
     LEFT JOIN dbo.Departments d ON d.DepartmentId = u.DepartmentId
     LEFT JOIN dbo.Faculties f ON f.FacultyId = d.FacultyId
     LEFT JOIN dbo.Users adv ON adv.UserId = st.AdvisorId
     WHERE e.SectionId = @sectionId AND e.Status IN ('pending', 'approved')
     ORDER BY u.LastName, u.FirstName`,
    { sectionId: section.id },
  );
  const ids = students.map((s) => s.id);
  const grades = ids.length
    ? await query(
        `SELECT e.StudentId AS studentId, c.CourseId AS courseId, c.Credits AS credits, c.Ects AS ects, e.LetterGrade AS grade
         FROM dbo.Enrollments e
         JOIN dbo.Sections s ON s.SectionId = e.SectionId
         JOIN dbo.Courses c ON c.CourseId = s.CourseId
         JOIN dbo.Terms t ON t.TermId = s.TermId
         WHERE e.Status = 'approved' AND e.LetterGrade IS NOT NULL
           AND e.StudentId IN (SELECT CAST(value AS INT) FROM STRING_SPLIT(@ids, ','))
         ORDER BY t.StartDate`,
        { ids: ids.join(',') },
      )
    : [];
  const courses = await otherSectionsOf(ids, section.termId);
  for (const student of students) {
    Object.assign(student, summarize(grades.filter((g) => g.studentId === student.id)));
    student.semester = studentSemester(student.enrollmentYear, section);
    student.courses = courses.filter((c) => c.studentId === student.id);
  }

  const alternatives = await query(
    `SELECT s.SectionId AS id, s.SectionNumber AS sectionNumber, s.Capacity AS capacity, s.Room AS room,
            ISNULL(i.Title + ' ', '') + i.FirstName + ' ' + i.LastName AS instructor,
            (SELECT COUNT(*) FROM dbo.Enrollments e
             WHERE e.SectionId = s.SectionId AND e.Status IN ('pending', 'approved')) AS enrolled
     FROM dbo.Sections s LEFT JOIN dbo.Users i ON i.UserId = s.InstructorId
     WHERE s.CourseId = @courseId AND s.TermId = @termId AND s.SectionId <> @sectionId
       AND (s.FacultyId = @facultyId OR (s.FacultyId IS NULL AND @facultyId IS NULL))
     ORDER BY s.SectionNumber`,
    { courseId: section.courseId, termId: section.termId, sectionId: section.id, facultyId: section.facultyId },
  );
  const [withMeetings] = await attachMeetings([section]);
  delete withMeetings.startDate;
  res.json({ section: withMeetings, students, alternatives: await attachMeetings(alternatives) });
});

const DAY = (m) => `${DAY_NAMES[m.day - 1]} ${m.startTime}`;

// Moves the chosen students to another section of the same course in the same term. Nothing moves unless
// all of them fit: free seats in the target, no timetable clash, no published grade. Attendance moves with
// them, and scores move to the target's graded part of the same name (others stay with the old section).
// Body: { studentIds: [...], targetSectionId }
router.post('/sections/:id/move', async (req, res) => {
  const sectionId = parseId(req.params.id);
  const targetId = parseId(req.body?.targetSectionId);
  const studentIds = [...new Set((req.body?.studentIds ?? []).map(parseId))];
  if (!studentIds.length) throw new HttpError(400, 'Choose at least one student to move');
  if (targetId === sectionId) throw new HttpError(400, 'Choose a different section');
  const facultyId = await facultyScope(req);

  const result = await withTransaction(async (tx) => {
    const source = await loadSectionInScope(sectionId, facultyId, tx);
    const [target] = await query(
      `SELECT s.SectionId AS id, s.CourseId AS courseId, s.TermId AS termId, s.FacultyId AS facultyId,
              s.SectionNumber AS sectionNumber, s.Capacity AS capacity,
              (SELECT COUNT(*) FROM dbo.Enrollments e
               WHERE e.SectionId = s.SectionId AND e.Status IN ('pending', 'approved')) AS enrolled
       FROM dbo.Sections s WITH (UPDLOCK) WHERE s.SectionId = @targetId`,
      { targetId },
      tx,
    );
    if (!target || target.courseId !== source.courseId || target.termId !== source.termId || target.facultyId !== source.facultyId) {
      throw new HttpError(400, `Students can only move to another ${source.code} section of the same faculty in ${source.term}`);
    }
    const free = target.capacity - target.enrolled;
    if (studentIds.length > free) {
      throw new HttpError(409, `Section ${target.sectionNumber} has ${free} free seat${free === 1 ? '' : 's'}; you chose ${studentIds.length} students`);
    }
    const [{ meetings: targetMeetings }] = await attachMeetings([{ id: target.id }], 'id');

    const enrollments = await query(
      `SELECT e.EnrollmentId AS id, e.StudentId AS studentId, e.LetterGrade AS grade, u.FirstName + ' ' + u.LastName AS name
       FROM dbo.Enrollments e JOIN dbo.Users u ON u.UserId = e.StudentId
       WHERE e.SectionId = @sectionId AND e.Status IN ('pending', 'approved')
         AND e.StudentId IN (SELECT CAST(value AS INT) FROM STRING_SPLIT(@ids, ','))`,
      { sectionId, ids: studentIds.join(',') },
      tx,
    );
    if (enrollments.length !== studentIds.length) throw new HttpError(400, `Some of the chosen students are not registered in this section`);
    const others = await otherSectionsOf(studentIds, source.termId, tx);
    for (const e of enrollments) {
      if (e.grade) throw new HttpError(409, `${e.name} already has a final grade (${e.grade}) in section ${source.sectionNumber}`);
      for (const other of others.filter((o) => o.studentId === e.studentId && o.id !== sectionId)) {
        for (const m of targetMeetings) {
          const clash = other.meetings.find((om) => overlaps(om, m));
          if (clash) {
            throw new HttpError(409, `${e.name}: section ${target.sectionNumber} on ${DAY(m)} clashes with ${other.code} (${DAY(clash)}–${clash.endTime})`);
          }
        }
      }
    }

    let carried = 0;
    let kept = 0;
    for (const e of enrollments) {
      const params = { studentId: e.studentId, sectionId, targetId };
      // An old dropped or rejected registration in the target (and its records) would block the move.
      await query('DELETE FROM dbo.Attendance WHERE SectionId = @targetId AND StudentId = @studentId', params, tx);
      await query(
        `DELETE sc FROM dbo.AssessmentScores sc JOIN dbo.Assessments a ON a.AssessmentId = sc.AssessmentId
         WHERE a.SectionId = @targetId AND sc.StudentId = @studentId`,
        params,
        tx,
      );
      await query('DELETE FROM dbo.Enrollments WHERE SectionId = @targetId AND StudentId = @studentId', params, tx);
      await query('UPDATE dbo.Enrollments SET SectionId = @targetId WHERE EnrollmentId = @id', { id: e.id, targetId }, tx);
      await query('UPDATE dbo.Attendance SET SectionId = @targetId WHERE SectionId = @sectionId AND StudentId = @studentId', params, tx);
      const movedScores = await query(
        `INSERT INTO dbo.AssessmentScores (AssessmentId, StudentId, Score)
         OUTPUT INSERTED.AssessmentId
         SELECT ta.AssessmentId, sc.StudentId, sc.Score
         FROM dbo.AssessmentScores sc
         JOIN dbo.Assessments sa ON sa.AssessmentId = sc.AssessmentId AND sa.SectionId = @sectionId
         JOIN dbo.Assessments ta ON ta.SectionId = @targetId AND ta.Name = sa.Name
         WHERE sc.StudentId = @studentId`,
        params,
        tx,
      );
      carried += movedScores.length;
      await query(
        `DELETE sc FROM dbo.AssessmentScores sc
         JOIN dbo.Assessments sa ON sa.AssessmentId = sc.AssessmentId AND sa.SectionId = @sectionId
         WHERE sc.StudentId = @studentId
           AND EXISTS (SELECT 1 FROM dbo.Assessments ta WHERE ta.SectionId = @targetId AND ta.Name = sa.Name)`,
        params,
        tx,
      );
      const [{ n }] = await query(
        `SELECT COUNT(*) AS n FROM dbo.AssessmentScores sc JOIN dbo.Assessments sa ON sa.AssessmentId = sc.AssessmentId
         WHERE sa.SectionId = @sectionId AND sc.StudentId = @studentId`,
        params,
        tx,
      );
      kept += n;
    }
    return { moved: enrollments.length, target: target.sectionNumber, scoresCarried: carried, scoresKept: kept };
  });
  res.json(result);
});

export default router;
