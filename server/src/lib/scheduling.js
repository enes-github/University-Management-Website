// Recommended scheduling: recommends a time, room and instructor for sections, and checks that a
// timetable holds together. A recommendation is only a proposal; nothing changes until it is applied.
//
// Never allowed: an instructor teaching twice at once or during their office hours, a room used twice at
// once, too few seats, a lab outside a lab room, a clash inside one semester of a program (those students
// take the courses together) or with the other courses of a section's registered students.
// Preferred: a lecturer of the course's branch with the lightest load, daytime hours, even use of the week.
import { query } from '../db.js';
import { HttpError } from './http.js';
import { loadOfficeHours } from './officeHours.js';

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAYS = [1, 2, 3, 4, 5];
// What a faculty can change under Recommended → Settings. The day is cut into class periods: by default
// 08:30–09:15, 09:20–10:05 and so on until 17:35. A two-hour block is two periods with the break between them.
export const DEFAULT_SETTINGS = { maxHours: 16, assistantMaxHours: 8, deanMaxHours: 6, dayStart: '08:30', dayEnd: '17:35', classMinutes: 45, breakMinutes: 5, eveningFrom: '16:50' };
const BUSY_SHARE = 0.75; // a lecturer at this share of their limit can hand a section over
const NEARLY_FULL = 0.9;
const SECOND_SECTION_COHORTS = 3; // courses shared by this many programs can open a second section
const SOURCE_SCORE = { listed: 40, coordinator: 40, guess: 25 };
export const SOURCE_LABEL = { listed: 'on FIU staff list', coordinator: 'set by coordinator', guess: 'unconfirmed' };

export const squeezeRoom = (code) => code.replace(/[\s-]/g, '').toUpperCase();
export const overlaps = (a, b) => a.day === b.day && a.startTime < b.endTime && b.startTime < a.endTime;
const pad = (n) => String(n).padStart(2, '0');
const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const clock = (total) => `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
// Teaching hours of a meeting: a class period counts as one, whether it runs 45 or 50 minutes.
const hoursOf = (m) => Math.max(1, Math.floor((minutes(m.endTime) - minutes(m.startTime) + 10) / 50));
/** The start of every class period of the day, in minutes. */
const periodStarts = ({ dayStart, dayEnd, classMinutes, breakMinutes }) => {
  const starts = [];
  for (let t = minutes(dayStart); t + classMinutes <= minutes(dayEnd); t += classMinutes + breakMinutes) starts.push(t);
  return starts;
};
const onPeriods = (m, settings) => {
  const step = settings.classMinutes + settings.breakMinutes;
  return (minutes(m.startTime) - minutes(settings.dayStart)) % step === 0 && minutes(m.startTime) >= minutes(settings.dayStart) && minutes(m.endTime) <= minutes(settings.dayEnd) && (minutes(m.endTime) - minutes(m.startTime) + settings.breakMinutes) % step === 0;
};
const when = (m) => `${DAY_NAMES[m.day - 1]} ${m.startTime}–${m.endTime}`;
const squeeze = (code) => code.replace(/[\s-]/g, '').toUpperCase();
const stripMeeting = ({ day, startTime, endTime, type, room }) => ({ day, startTime, endTime, type, room });

/** Splits weekly hours into blocks of two or three, e.g. 5 -> 3 + 2, 4 -> 2 + 2, 3 -> 2 + 1. */
function splitHours(total) {
  const blocks = [];
  let left = total;
  while (left > 0) {
    const size = left === 5 ? 3 : left >= 2 ? 2 : 1;
    blocks.push(size);
    left -= size;
  }
  return blocks;
}

/**
 * Weekly blocks of a course from its published hours, e.g. "3 lecture + 2 lab" -> 2h, 1h and a 2h lab.
 * Tutorials are held like lectures. With `strict`, a course without published hours has no blocks.
 */
export function weeklyBlocks(course, { strict = false } = {}) {
  const hours = (word) => Number(course.description?.match(new RegExp(`(\\d+) ${word}`))?.[1] ?? 0);
  let classHours = hours('lecture') + hours('tutorial');
  let labHours = hours('lab');
  if (!classHours && !labHours) {
    if (strict) return [];
    classHours = course.credits;
  }
  if (course.kind === 'lab') [classHours, labHours] = [0, classHours + labHours];
  if (course.kind === 'lecture') [classHours, labHours] = [classHours + labHours, 0];
  if (course.kind === 'hybrid') {
    labHours ||= 1;
    classHours ||= 1;
  }
  return [...splitHours(classHours).map((h) => ({ hours: h, type: 'lecture' })), ...(labHours ? [{ hours: labHours, type: 'lab' }] : [])];
}

const maxHoursOf = (person, settings) => (person.duties.includes('dean') ? settings.deanMaxHours : /research assistant/i.test(person.title ?? '') ? settings.assistantMaxHours : settings.maxHours);

export async function loadSettings(facultyId, tx) {
  const [row] = await query(
    `SELECT MaxHours AS maxHours, AssistantMaxHours AS assistantMaxHours, DeanMaxHours AS deanMaxHours,
            DayStart AS dayStart, DayEnd AS dayEnd, ClassMinutes AS classMinutes, BreakMinutes AS breakMinutes, EveningFrom AS eveningFrom
     FROM dbo.SchedulingSettings WHERE FacultyId = @facultyId`,
    { facultyId },
    tx,
  );
  return { ...DEFAULT_SETTINGS, ...row };
}

/** The term's timetable and the faculty's rooms, staff and curricula. */
export async function loadContext(termId, facultyId) {
  const [term] = await query('SELECT Name AS name FROM dbo.Terms WHERE TermId = @termId', { termId });
  if (!term) throw new HttpError(404, 'Term not found');
  const parity = /spring/i.test(term.name) ? 0 : 1; // fall holds odd semesters, spring even ones

  const rooms = await query(
    `SELECT RoomId AS id, Code AS code, Kind AS kind, Seats AS seats, IsActive AS isActive FROM dbo.Rooms
     WHERE FacultyId = @facultyId ORDER BY Kind, Code`,
    { facultyId },
  );
  const staffRows = await query(
    `SELECT u.UserId AS id, u.Title AS title, ISNULL(u.Title + ' ', '') + u.FirstName + ' ' + u.LastName AS name,
            d.Code AS department,
            (SELECT STRING_AGG(r.Role, ',') FROM dbo.UserRoles r WHERE r.UserId = u.UserId) AS duties
     FROM dbo.Users u LEFT JOIN dbo.Departments d ON d.DepartmentId = u.DepartmentId
     WHERE u.Role = 'faculty' AND u.IsActive = 1 AND ISNULL(u.FacultyId, d.FacultyId) = @facultyId
     ORDER BY u.LastName, u.FirstName`,
    { facultyId },
  );
  const branchRows = await query(
    `SELECT b.UserId AS userId, d.Code AS code, b.Source AS source FROM dbo.InstructorBranches b
     JOIN dbo.Departments d ON d.DepartmentId = b.DepartmentId`,
  );
  const hours = await loadOfficeHours(staffRows.map((s) => s.id));
  const staff = staffRows.map((s) => {
    const branches = new Map(s.department ? [[s.department, 'listed']] : []);
    for (const b of branchRows) if (b.userId === s.id && !branches.has(b.code)) branches.set(b.code, b.source);
    return { ...s, duties: s.duties?.split(',') ?? [], branches, officeHours: hours.get(s.id) ?? [] };
  });

  const courseRows = await query(
    `SELECT c.CourseId AS id, c.Code AS code, c.Title AS title, c.Credits AS credits, c.Kind AS kind, c.Description AS description,
            cd.Code AS department, cd.FacultyId AS courseFacultyId, p.Code AS program, pc.Semester AS semester
     FROM dbo.ProgramCourses pc
     JOIN dbo.Departments p ON p.DepartmentId = pc.DepartmentId
     JOIN dbo.Courses c ON c.CourseId = pc.CourseId
     JOIN dbo.Departments cd ON cd.DepartmentId = c.DepartmentId
     WHERE p.FacultyId = @facultyId AND c.Credits > 0
     ORDER BY c.Code`,
    { facultyId },
  );
  const courses = new Map();
  for (const r of courseRows) {
    const course = courses.get(r.id) ?? { id: r.id, code: r.code, title: r.title, credits: r.credits, kind: r.kind, description: r.description, department: r.department, university: r.courseFacultyId == null, cohorts: [], elective: false };
    if (r.semester == null) course.elective = true;
    else if (r.semester % 2 === parity) course.cohorts.push(`${r.program} semester ${r.semester}`);
    courses.set(r.id, course);
  }

  const sectionRows = await query(
    `SELECT s.SectionId AS id, s.CourseId AS courseId, c.Code AS code, c.Title AS title, c.Credits AS credits, c.Kind AS kind,
            c.Description AS description, cd.Code AS department, cd.FacultyId AS courseFacultyId, s.SectionNumber AS sectionNumber, s.Capacity AS capacity,
            s.Room AS room, s.FacultyId AS facultyId, s.InstructorId AS instructorId,
            ISNULL(i.Title + ' ', '') + i.FirstName + ' ' + i.LastName AS instructor,
            (SELECT COUNT(*) FROM dbo.Enrollments e WHERE e.SectionId = s.SectionId AND e.Status IN ('pending', 'approved')) AS enrolled
     FROM dbo.Sections s
     JOIN dbo.Courses c ON c.CourseId = s.CourseId
     JOIN dbo.Departments cd ON cd.DepartmentId = c.DepartmentId
     LEFT JOIN dbo.Users i ON i.UserId = s.InstructorId
     WHERE s.TermId = @termId ORDER BY c.Code, s.SectionNumber`,
    { termId },
  );
  const meetingRows = await query(
    `SELECT m.SectionId AS sectionId, m.DayOfWeek AS day, CONVERT(char(5), m.StartTime, 108) AS startTime,
            CONVERT(char(5), m.EndTime, 108) AS endTime, m.Type AS type, m.Room AS room
     FROM dbo.SectionMeetings m JOIN dbo.Sections s ON s.SectionId = m.SectionId
     WHERE s.TermId = @termId ORDER BY m.DayOfWeek, m.StartTime`,
    { termId },
  );
  const sections = sectionRows.map((s) => ({ ...s, university: s.courseFacultyId == null, meetings: meetingRows.filter((m) => m.sectionId === s.id) }));
  return { termId, facultyId, rooms, staff, courses, sections, settings: await loadSettings(facultyId) };
}

/** A working copy of who and what is busy, updated as sections are placed. */
class Timetable {
  constructor(context, skipSectionId = null) {
    this.context = context;
    this.byInstructor = new Map();
    this.byRoom = new Map();
    this.byCohort = new Map();
    this.load = new Map();
    this.dayLoad = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    this.roomLoad = new Map();
    for (const s of context.sections) {
      if (s.id === skipSectionId) continue;
      // Another faculty's section of a shared course (e.g. Architecture's MATH125) isn't for these programs.
      const own = s.facultyId === context.facultyId;
      const cohorts = own ? (context.courses.get(s.courseId)?.cohorts ?? []) : [];
      for (const m of s.meetings) this.book(s.instructorId, m.room ?? s.room, cohorts, m, own);
    }
  }

  book(instructorId, room, cohorts, meeting, own = true) {
    const add = (map, key) => map.set(key, [...(map.get(key) ?? []), meeting]);
    if (instructorId) {
      add(this.byInstructor, instructorId);
      this.load.set(instructorId, (this.load.get(instructorId) ?? 0) + hoursOf(meeting));
    }
    if (room) {
      add(this.byRoom, squeeze(room));
      this.roomLoad.set(squeeze(room), (this.roomLoad.get(squeeze(room)) ?? 0) + hoursOf(meeting));
    }
    for (const cohort of cohorts) add(this.byCohort, cohort);
    if (own && this.dayLoad[meeting.day] != null) this.dayLoad[meeting.day] += hoursOf(meeting);
  }

  /** Takes a section's meeting back off the timetable, while a new room or lecturer is found for it. */
  release(instructorId, room, meeting, cohorts = []) {
    const drop = (map, key) => map.set(key, (map.get(key) ?? []).filter((m) => m !== meeting));
    if (instructorId) {
      drop(this.byInstructor, instructorId);
      this.load.set(instructorId, this.load.get(instructorId) - hoursOf(meeting));
    }
    if (room) {
      drop(this.byRoom, squeeze(room));
      this.roomLoad.set(squeeze(room), this.roomLoad.get(squeeze(room)) - hoursOf(meeting));
    }
    for (const cohort of cohorts) drop(this.byCohort, cohort);
    this.dayLoad[meeting.day] -= hoursOf(meeting);
  }

  roomFree = (code, m) => !(this.byRoom.get(squeeze(code)) ?? []).some((o) => overlaps(o, m));
  cohortClash = (cohorts, m) => cohorts.some((c) => (this.byCohort.get(c) ?? []).some((o) => overlaps(o, m)));
  instructorFree = (id, m) => !(this.byInstructor.get(id) ?? []).some((o) => overlaps(o, m));
  personFree = (person, m) => this.instructorFree(person.id, m) && !person.officeHours.some((h) => overlaps(h, m));

  /** The room for a meeting: one already wanted if it works, the science lab for science, then the tightest and least used. */
  pickRoom(m, capacity, course, wanted = []) {
    const kind = m.type === 'lab' ? 'lab' : 'classroom';
    const science = /^(PHYS|CHEM)/.test(course.code);
    const rank = (r) => {
      const isScienceLab = squeeze(r.code) === 'PHYSICSLAB';
      return [wanted.includes(r.code) ? 0 : 1, isScienceLab === science ? 0 : 1, r.seats, this.roomLoad.get(squeeze(r.code)) ?? 0];
    };
    const open = this.context.rooms.filter((r) => r.isActive && r.kind === kind && r.seats >= capacity && this.roomFree(r.code, m));
    open.sort((a, b) => {
      const [x, y] = [rank(a), rank(b)];
      const i = x.findIndex((v, n) => v !== y[n]);
      return i < 0 ? a.code.localeCompare(b.code) : x[i] - y[i];
    });
    return open[0]?.code ?? null;
  }
}

function slotScore(state, m) {
  let score = -state.dayLoad[m.day] * 0.15;
  if (m.startTime >= state.context.settings.eveningFrom) score -= 8;
  if (m.startTime < '13:00' && m.endTime > '12:00') score -= 1; // keeps some lunch hours free
  return score;
}

/** Every time a block could be held, given the rooms, the program's cohorts and registered students. */
function slotsFor(state, block, course, capacity, studentBusy) {
  const slots = [];
  const { settings } = state.context;
  const length = block.hours * settings.classMinutes + (block.hours - 1) * settings.breakMinutes;
  for (const day of DAYS) {
    for (const start of periodStarts(settings)) {
      if (start + length > minutes(settings.dayEnd)) break;
      const m = { day, startTime: clock(start), endTime: clock(start + length), type: block.type };
      if (state.cohortClash(course.cohorts ?? [], m) || studentBusy.some((b) => overlaps(b, m))) continue;
      if (!state.pickRoom(m, capacity, course)) continue;
      slots.push({ ...m, score: slotScore(state, m) });
    }
  }
  return slots.sort((a, b) => b.score - a.score);
}

/** Ways to hold all of a course's blocks in a week, best first. Blocks of a kind go on different days. */
function layoutsFor(state, course, capacity, studentBusy, blocks = weeklyBlocks(course)) {
  const perBlock = blocks.map((b) => slotsFor(state, b, course, capacity, studentBusy));
  const layouts = [];
  const walk = (index, chosen, score) => {
    if (layouts.length >= 20000) return;
    if (index === blocks.length) {
      layouts.push({ meetings: chosen, score });
      return;
    }
    for (const slot of perBlock[index]) {
      if (chosen.some((c) => (c.day === slot.day && c.type === slot.type) || overlaps(c, slot))) continue;
      const spread = chosen.some((c) => Math.abs(c.day - slot.day) === 1) ? -1 : 0;
      walk(index + 1, [...chosen, slot], score + slot.score + spread);
    }
  };
  walk(0, [], 0);
  return layouts.sort((a, b) => b.score - a.score);
}

function personScore(state, person, course, addedHours) {
  const load = state.load.get(person.id) ?? 0;
  let score = SOURCE_SCORE[person.branches.get(course.department)] ?? 0;
  score += 20 * Math.max(0, 1 - (load + addedHours) / maxHoursOf(person, state.context.settings));
  if (!load) score += 15;
  return score;
}

/**
 * Ranked options for one section. request: { course, capacity, times (keep these meetings), instructorId
 * (keep this lecturer), instructorName, studentBusy (its students' other meetings), branchOnly, rooms (wanted) }.
 */
function optionsFor(state, request, limit = 5) {
  const { course, capacity, times, instructorId = null, studentBusy = [], branchOnly = false } = request;
  const { staff } = state.context;
  const cohorts = course.cohorts ?? [];
  const blocks = request.blocks ?? weeklyBlocks(course);
  const addedHours = times ? times.reduce((n, m) => n + hoursOf(m), 0) : blocks.reduce((n, b) => n + b.hours, 0);

  let candidates;
  if (instructorId) {
    // A lecturer from another faculty isn't in `staff`, but stays on their section.
    const person = staff.find((p) => p.id === instructorId);
    candidates = [person ?? { id: instructorId, name: request.instructorName ?? 'Current instructor', branches: new Map(), officeHours: [], duties: [], outside: true }];
  } else {
    candidates = staff
      .filter((p) => !branchOnly || p.branches.has(course.department))
      .filter((p) => !(state.load.get(p.id) ?? 0) || (state.load.get(p.id) ?? 0) + addedHours <= maxHoursOf(p, state.context.settings))
      .sort((a, b) => personScore(state, b, course, addedHours) - personScore(state, a, course, addedHours));
  }

  const layouts = times ? [{ meetings: times, score: 0 }] : layoutsFor(state, course, capacity, studentBusy, blocks);

  function consider(person, layout) {
    if (person && !layout.meetings.every((m) => state.personFree(person, m))) return null;
    let wanted = request.rooms ?? [];
    const placed = [];
    for (const m of layout.meetings) {
      const room = state.pickRoom(m, capacity, course, wanted);
      if (!room) return null;
      placed.push({ day: m.day, startTime: m.startTime, endTime: m.endTime, type: m.type ?? 'lecture', room });
      if (m.type !== 'lab') wanted = [room, ...wanted]; // lectures stay in one room when they can
    }
    const source = person?.branches.get(course.department) ?? null;
    const load = person ? (state.load.get(person.id) ?? 0) : 0;
    const reasons = [];
    const warnings = [];
    if (person && !person.outside) {
      if (source) reasons.push(`${course.department} lecturer (${SOURCE_LABEL[source]})`);
      else warnings.push(`Not listed as a ${course.department} lecturer`);
      if (source === 'guess') warnings.push(`${person.name}'s branch is a placeholder: please confirm it`);
      reasons.push(load ? `${Math.round(load)} teaching hours a week so far` : 'No classes yet this term');
    }
    if (!person) warnings.push(`No lecturer in this faculty is listed for ${course.department}`);
    reasons.push(`${[...new Set(placed.map((m) => m.room))].join(', ')} free at these times, with room for ${capacity}`);
    if (cohorts.length && !times) reasons.push(`No clash for ${cohorts.length === 1 ? cohorts[0] : `${cohorts.length} program semesters`}`);
    if (studentBusy.length && !times) reasons.push("Fits its registered students' other courses");
    return {
      score: Math.round((layout.score + (person && !person.outside ? personScore(state, person, course, addedHours) : 0)) * 10) / 10,
      instructorId: person?.id ?? null,
      instructor: person?.name ?? null,
      branchSource: source,
      capacity,
      room: placed.find((m) => m.type !== 'lab')?.room ?? placed[0].room,
      meetings: placed,
      reasons,
      warnings,
    };
  }

  const options = [];
  const seen = new Set(); // Mon + Wed and Wed + Mon are the same week
  for (const person of candidates) {
    let found = 0;
    for (const layout of layouts) {
      const option = consider(person, layout);
      const week = option && `${person.id}|${option.meetings.map((m) => `${m.day}${m.startTime}${m.type}`).sort().join()}`;
      if (option && !seen.has(week)) {
        seen.add(week);
        options.push(option);
        if (++found >= 2) break;
      }
    }
    if (options.length >= limit * 6) break;
  }
  // Nobody fits (e.g. no lecturer of the branch): still offer the time and room, without a lecturer.
  if (!options.length && !instructorId) {
    for (const layout of layouts) {
      const option = consider(null, layout);
      if (option) {
        options.push(option);
        break;
      }
    }
  }
  return options.sort((a, b) => b.score - a.score).slice(0, limit);
}

async function studentsOtherMeetings(sectionId, termId) {
  return query(
    `SELECT DISTINCT m.DayOfWeek AS day, CONVERT(char(5), m.StartTime, 108) AS startTime, CONVERT(char(5), m.EndTime, 108) AS endTime
     FROM dbo.Enrollments me
     JOIN dbo.Enrollments oe ON oe.StudentId = me.StudentId AND oe.SectionId <> me.SectionId AND oe.Status IN ('pending', 'approved')
     JOIN dbo.Sections s ON s.SectionId = oe.SectionId AND s.TermId = @termId
     JOIN dbo.SectionMeetings m ON m.SectionId = s.SectionId
     WHERE me.SectionId = @sectionId AND me.Status IN ('pending', 'approved')`,
    { sectionId, termId },
  );
}

/** Options for a single section: a new one, or an existing one (optionally keeping its times or lecturer). */
export async function recommendSection({ termId, facultyId, courseId, sectionId, capacity, instructorId, keepTimes, limit = 5 }) {
  const context = await loadContext(termId, facultyId);
  const section = sectionId ? context.sections.find((s) => s.id === sectionId) : null;
  if (sectionId && !section) throw new HttpError(404, 'Section not found');
  let course = context.courses.get(section?.courseId ?? courseId);
  if (!course) {
    const [row] = await query(
      `SELECT c.CourseId AS id, c.Code AS code, c.Title AS title, c.Credits AS credits, c.Kind AS kind, c.Description AS description, d.Code AS department
       FROM dbo.Courses c JOIN dbo.Departments d ON d.DepartmentId = c.DepartmentId WHERE c.CourseId = @id`,
      { id: section?.courseId ?? courseId },
    );
    if (!row) throw new HttpError(404, 'Course not found');
    course = { ...row, cohorts: [] };
  }
  const active = context.rooms.filter((r) => r.isActive);
  if (!active.length) throw new HttpError(400, "Add your faculty's rooms first (Recommended → Rooms)");
  const state = new Timetable(context, section?.id ?? null);
  const studentBusy = section ? await studentsOtherMeetings(section.id, termId) : [];
  const wanted = Math.max(capacity || section?.capacity || 0, section?.enrolled ?? 0, 1);
  const options = optionsFor(
    state,
    {
      course,
      capacity: wanted,
      instructorId: instructorId ?? null,
      instructorName: section?.instructor,
      times: keepTimes && section?.meetings.length ? section.meetings.map(stripMeeting) : null,
      studentBusy,
      rooms: section?.room ? [section.room] : [],
      // A section being moved keeps the blocks it already has; a new one follows the published hours.
      blocks: section?.meetings.length ? section.meetings.map((m) => ({ hours: Math.round(hoursOf(m)), type: m.type })) : null,
    },
    limit,
  );
  const biggest = Math.max(...active.map((r) => r.seats));
  const note = options.length
    ? null
    : wanted > biggest
      ? `No room has ${wanted} seats; the largest has ${biggest}. Lower the capacity or open a second section.`
      : 'No time works with these rooms, the instructor and the students. Try another instructor or free up a room.';
  return { course: { id: course.id, code: course.code, title: course.title, blocks: section?.meetings.length ? section.meetings.map((m) => ({ hours: Math.round(hoursOf(m)), type: m.type })) : weeklyBlocks(course) }, options, note };
}

/** What is unfinished in the faculty's term, and a proposal to finish it. Changes nothing. */
export async function buildPlan(termId, facultyId) {
  const context = await loadContext(termId, facultyId);
  const { rooms, staff, courses, settings } = context;
  // University courses (TARH, TUOG...) are the administrators' to run. They still take up rooms and
  // students' time, so they stay on the working timetable, but they aren't proposed or reported here.
  const own = context.sections.filter((s) => s.facultyId === facultyId && !s.university);
  const state = new Timetable(context);
  const active = rooms.filter((r) => r.isActive);
  const known = new Map(active.map((r) => [squeeze(r.code), r]));
  const biggest = (kind) => Math.max(0, ...active.filter((r) => r.kind === kind).map((r) => r.seats));
  const items = [];
  const unplaced = [];
  const take = (item) => {
    items.push(item);
    for (const m of item.meetings) state.book(item.instructorId, m.room, item.cohorts, m);
    return item;
  };

  const roomProblem = (s) =>
    s.meetings.some((m) => {
      const room = known.get(squeeze(m.room ?? s.room ?? ''));
      return !room || room.kind !== (m.type === 'lab' ? 'lab' : 'classroom') || room.seats < s.capacity;
    });
  const before = {
    sections: own.length,
    missingRoom: own.filter(roomProblem).length,
    missingInstructor: own.filter((s) => !s.instructorId).length,
    idleInstructors: staff.filter((p) => !state.load.get(p.id)).length,
    instructors: staff.length,
  };

  if (active.length) {
    // 1. Existing sections keep their days and times, since students have planned around them. They get
    //    a listed room, and a lecturer if they have none.
    const needing = own
      .filter((s) => s.meetings.length && (roomProblem(s) || !s.instructorId))
      .sort((a, b) => b.capacity - a.capacity || a.code.localeCompare(b.code));
    for (const s of needing) for (const m of s.meetings) state.release(s.instructorId, m.room ?? s.room, m);
    for (const s of needing) {
      const course = courses.get(s.courseId) ?? s;
      const seats = biggest(s.meetings.some((m) => m.type !== 'lab') ? 'classroom' : 'lab');
      const capacity = Math.max(s.enrolled, Math.min(s.capacity, seats));
      const [best] = optionsFor(
        state,
        {
          course: { ...course, cohorts: [] },
          capacity,
          times: s.meetings.map(stripMeeting),
          instructorId: s.instructorId,
          instructorName: s.instructor,
          rooms: known.has(squeeze(s.room ?? '')) ? [s.room] : [],
          branchOnly: !s.instructorId,
        },
        1,
      );
      if (!best) {
        unplaced.push({ what: `${s.code}-${s.sectionNumber}`, why: `No free room with ${capacity} seats at its current times (${s.meetings.map(when).join(', ')}). Move the section to another time.` });
        continue;
      }
      const changes = [];
      const oldRooms = [...new Set(s.meetings.map((m) => m.room ?? s.room ?? '—'))].join(', ');
      const newRooms = [...new Set(best.meetings.map((m) => m.room))].join(', ');
      if (oldRooms !== newRooms) changes.push(`Room ${oldRooms} → ${newRooms}`);
      if (!s.instructorId) changes.push(best.instructor ? `Instructor → ${best.instructor}` : 'Still no instructor');
      if (capacity !== s.capacity) changes.push(`Capacity ${s.capacity} → ${capacity}`);
      // Nothing to change (e.g. no lecturer of the branch): it keeps what it has, and is reported.
      if (!best.instructorId) unplaced.push({ what: `${s.code}-${s.sectionNumber}`, why: `No lecturer in this faculty is listed for ${s.department}. Assign someone from outside it, or add the branch to a lecturer.` });
      if (!changes.some((c) => c !== 'Still no instructor')) {
        for (const m of best.meetings) state.book(best.instructorId, m.room, [], m);
        continue;
      }
      take({ ...best, key: `s${s.id}`, action: 'update', sectionId: s.id, courseId: s.courseId, code: s.code, title: s.title, sectionNumber: s.sectionNumber, reason: 'Existing section: keeps its days and times', changes, cohorts: [], enrolled: s.enrolled });
    }

    const lastNumber = new Map();
    const numberFor = (course) => {
      const used = context.sections.filter((s) => s.courseId === course.id).map((s) => s.sectionNumber);
      const n = (lastNumber.get(course.id) ?? Math.max(0, ...used)) + 1;
      lastNumber.set(course.id, n);
      return n;
    };
    const create = (course, reason, person = null) => {
      const capacity = biggest('classroom') || biggest('lab');
      const [best] = optionsFor(state, { course, capacity, instructorId: person?.id ?? null, branchOnly: true }, 1);
      if (!best) return null;
      const number = numberFor(course);
      return take({ ...best, key: `c${course.id}-${number}`, action: 'create', sectionId: null, courseId: course.id, code: course.code, title: course.title, sectionNumber: number, reason, changes: ['New section'], cohorts: course.cohorts, enrolled: 0 });
    };

    // 2. Courses this term's program semesters need that have no section yet, widest audience first.
    const offered = new Set(own.map((s) => s.courseId));
    const missing = [...courses.values()]
      .filter((c) => c.cohorts.length && !offered.has(c.id) && !c.university)
      .sort((a, b) => b.cohorts.length - a.cohorts.length || weeklyBlocks(b).length - weeklyBlocks(a).length || a.code.localeCompare(b.code));
    for (const course of missing) {
      const audience = course.cohorts.length === 1 ? course.cohorts[0] : `${course.cohorts.length} program semesters`;
      if (!create(course, `Needed by ${audience}`)) unplaced.push({ what: course.code, why: `No time and room left that suits ${course.cohorts.join(', ')}` });
    }

    // 3. Lecturers still without classes: a second section of a widely shared course, else an unoffered elective of their branch.
    const sectionCount = (c) => context.sections.filter((s) => s.courseId === c.id).length + items.filter((i) => i.action === 'create' && i.courseId === c.id).length;
    for (const person of staff.filter((p) => !state.load.get(p.id))) {
      const inBranch = [...courses.values()].filter((c) => person.branches.has(c.department));
      const seconds = inBranch.filter((c) => c.cohorts.length >= SECOND_SECTION_COHORTS && sectionCount(c) < 2);
      const electives = inBranch.filter((c) => c.elective && !c.cohorts.length && sectionCount(c) === 0 && weeklyBlocks(c, { strict: true }).length);
      let placed = null;
      for (const course of [...seconds, ...electives]) {
        placed = create(course, `${seconds.includes(course) ? 'Second section' : 'Elective of their branch'}, so ${person.name} has classes`, person);
        if (placed) break;
      }
      if (!placed) unplaced.push({ what: person.name, why: person.branches.size ? 'No course of their branch is left to give them, or no room time' : 'No branch is set, so no course can be matched' });
    }

    // 4. A complete timetable can still be better. These are optional, so they start unticked: a lecturer
    //    of the course's branch, an even load, one room for a section's lectures, the school's class periods
    //    for sections nobody has registered in yet, and a second section where one is nearly full.
    const touched = new Set(items.map((i) => i.sectionId));
    const staffById = new Map(staff.map((p) => [p.id, p]));
    const loadOf = (p) => state.load.get(p.id) ?? 0;
    const hoursIn = (s) => s.meetings.reduce((n, m) => n + hoursOf(m), 0);
    const roomOf = (s, m) => m.room ?? s.room;
    const improvable = own.filter((s) => s.meetings.length && !touched.has(s.id) && !roomProblem(s));
    const improve = (s, option, reason, changes, action = 'update') => {
      touched.add(s.id);
      return take({
        room: s.room,
        capacity: s.capacity,
        reasons: [],
        warnings: [],
        ...option,
        key: `i${s.id}`,
        action,
        optional: true,
        sectionId: s.id,
        courseId: s.courseId,
        previousInstructorId: s.instructorId,
        code: s.code,
        title: s.title,
        sectionNumber: s.sectionNumber,
        reason,
        changes,
        cohorts: action === 'move' ? (courses.get(s.courseId)?.cohorts ?? []) : [],
        enrolled: s.enrolled,
      });
    };
    /** Lecturers of the course's branch who are free at the section's times, best first. */
    const takers = (s) => {
      const course = courses.get(s.courseId) ?? s;
      const hours = hoursIn(s);
      return staff
        .filter((p) => p.id !== s.instructorId && p.branches.has(course.department) && loadOf(p) + hours <= maxHoursOf(p, settings) && s.meetings.every((m) => state.personFree(p, m)))
        .sort((a, b) => personScore(state, b, course, hours) - personScore(state, a, course, hours));
    };
    const handOver = (s, to, reason) => {
      const course = courses.get(s.courseId) ?? s;
      const from = s.instructor;
      for (const m of s.meetings) state.release(s.instructorId, roomOf(s, m), m);
      const source = to.branches.get(course.department);
      improve(
        s,
        {
          instructorId: to.id,
          instructor: to.name,
          branchSource: source,
          meetings: s.meetings.map((m) => ({ ...stripMeeting(m), room: roomOf(s, m) })),
          warnings: [...(source === 'guess' ? [`${to.name}'s branch is a placeholder: please confirm it`] : []), ...(s.enrolled ? [`${s.enrolled} registered students would change lecturer`] : [])],
        },
        reason,
        [`Instructor ${from} → ${to.name}`],
      );
    };

    // A lecturer teaching outside their branches, as long as they keep some classes.
    for (const s of improvable) {
      const person = staffById.get(s.instructorId);
      const department = (courses.get(s.courseId) ?? s).department;
      if (touched.has(s.id) || !person || person.branches.has(department) || loadOf(person) - hoursIn(s) <= 0) continue;
      const [to] = takers(s);
      if (to) handOver(s, to, `${person.name} isn't listed for ${department}; ${to.name} is`);
    }

    // Busy lecturers hand one section to a much lighter colleague of the same branch.
    const received = new Set();
    const busiest = staff.filter((p) => loadOf(p) >= maxHoursOf(p, settings) * BUSY_SHARE).sort((a, b) => loadOf(b) / maxHoursOf(b, settings) - loadOf(a) / maxHoursOf(a, settings));
    for (const person of busiest) {
      const theirs = improvable.filter((s) => s.instructorId === person.id && !touched.has(s.id)).sort((a, b) => a.enrolled - b.enrolled);
      for (const s of theirs) {
        const hours = hoursIn(s);
        const to = takers(s).find((p) => !received.has(p.id) && loadOf(person) - loadOf(p) >= hours + 2);
        if (!to) continue;
        received.add(to.id);
        const [a, b] = [Math.round(loadOf(person)), Math.round(loadOf(to))];
        handOver(s, to, `Evens the load: ${person.name} ${a} → ${a - Math.round(hours)} h, ${to.name} ${b} → ${b + Math.round(hours)} h a week`);
        break;
      }
    }

    // A section's lectures in one room, when one is free for all of them.
    for (const s of improvable) {
      if (touched.has(s.id)) continue;
      const lectures = s.meetings.filter((m) => m.type !== 'lab');
      const used = [...new Set(lectures.map((m) => roomOf(s, m)))];
      if (used.length < 2) continue;
      const fits = (code) => {
        const room = known.get(squeeze(code));
        return room && room.kind === 'classroom' && room.seats >= s.capacity && lectures.every((m) => squeeze(roomOf(s, m)) === squeeze(code) || state.roomFree(code, m));
      };
      const target = used.find(fits) ?? active.find((r) => fits(r.code))?.code;
      if (!target) continue;
      for (const m of s.meetings) state.release(s.instructorId, roomOf(s, m), m);
      const meetings = s.meetings.map((m) => ({ ...stripMeeting(m), room: m.type === 'lab' ? roomOf(s, m) : target }));
      const person = staffById.get(s.instructorId);
      improve(
        s,
        { instructorId: s.instructorId, instructor: s.instructor, branchSource: person?.branches.get((courses.get(s.courseId) ?? s).department) ?? null, room: target, meetings },
        `Its lectures are in ${used.join(' and ')}; all can be in ${target}`,
        [`Lectures → ${target}`],
      );
    }

    // Sections nobody has registered in yet can still move, to the class periods and out of late hours.
    // Others keep their times.
    const evening = settings.eveningFrom;
    for (const s of improvable) {
      const offPeriods = s.meetings.some((m) => !onPeriods(m, settings));
      if (touched.has(s.id) || s.enrolled > 0 || !s.instructorId || !(offPeriods || s.meetings.some((m) => m.startTime >= evening))) continue;
      const course = courses.get(s.courseId) ?? s;
      const cohorts = course.cohorts ?? [];
      for (const m of s.meetings) state.release(s.instructorId, roomOf(s, m), m, cohorts);
      const [best] = optionsFor(
        state,
        {
          course: { ...course, cohorts },
          capacity: s.capacity,
          instructorId: s.instructorId,
          instructorName: s.instructor,
          rooms: s.room ? [s.room] : [],
          blocks: s.meetings.map((m) => ({ hours: Math.round(hoursOf(m)), type: m.type })),
        },
        1,
      );
      if (!best || best.meetings.some((m) => m.startTime >= evening)) {
        for (const m of s.meetings) state.book(s.instructorId, roomOf(s, m), cohorts, m);
        continue;
      }
      improve(s, best, offPeriods ? "No students yet, so it can move onto the school's class periods" : 'No students yet, so it can leave the late hours', [`${s.meetings.map(when).join(', ')} → ${best.meetings.map(when).join(', ')}`], 'move');
    }

    // A nearly full section: a second one for the students still to come.
    const opened = new Set();
    for (const s of own) {
      const course = courses.get(s.courseId);
      if (!course || opened.has(course.id) || s.enrolled < s.capacity * NEARLY_FULL || own.some((o) => o.courseId === s.courseId && o.id !== s.id && o.enrolled < o.capacity * NEARLY_FULL)) continue;
      opened.add(course.id);
      const item = create(course, `${s.code}-${s.sectionNumber} is nearly full (${s.enrolled} of ${s.capacity} seats)`);
      if (item) item.optional = true;
    }
  }

  const available = active.length * DAYS.length * periodStarts(settings).length;
  const used = active.reduce((n, r) => n + (state.roomLoad.get(squeeze(r.code)) ?? 0), 0);
  return {
    before,
    after: {
      sections: own.length + items.filter((i) => i.action === 'create').length,
      idleInstructors: staff.filter((p) => !state.load.get(p.id)).length,
      withoutInstructor:
        own.filter((s) => !s.instructorId && !items.some((i) => i.sectionId === s.id && i.instructorId)).length +
        items.filter((i) => i.action === 'create' && !i.instructorId).length,
    },
    roomHours: { used: Math.round(used), available },
    noRooms: !active.length,
    items: items.map(({ cohorts, ...item }) => item),
    unplaced,
  };
}

/** Puts listed rooms in their official spelling, so "cr 120" and "CR120" are one room. */
export async function normalizeRooms(section, tx) {
  const rows = await query('SELECT Code AS code FROM dbo.Rooms', {}, tx);
  const official = new Map(rows.map((r) => [squeeze(r.code), r.code]));
  const fix = (room) => (room ? (official.get(squeeze(room)) ?? room) : room);
  section.room = fix(section.room);
  for (const m of section.meetings) m.room = fix(m.room);
  return section;
}

/**
 * Refuses the change if the instructor, or the room a meeting is held in (its own room, else the
 * section's), is already busy at one of the meeting times, or a listed room has too few seats.
 */
export async function assertNoClashes({ termId, sectionId, instructorId, room, meetings, capacity }, tx) {
  const roomOf = (m) => m.room ?? room;
  const rooms = [...new Set(meetings.map(roomOf).filter(Boolean))];
  if (!instructorId && !rooms.length) return;
  if (capacity && rooms.length) {
    const listed = await query(`SELECT Code AS code, Seats AS seats FROM dbo.Rooms WHERE Code IN (SELECT value FROM STRING_SPLIT(@rooms, '|'))`, { rooms: rooms.join('|') }, tx);
    const small = listed.find((r) => r.seats < capacity);
    if (small) throw new HttpError(409, `Room ${small.code} has ${small.seats} seats, but the section's capacity is ${capacity}`);
  }
  const others = await query(
    `SELECT c.Code AS code, s.SectionNumber AS sectionNumber, s.InstructorId AS instructorId, ISNULL(m.Room, s.Room) AS room,
            m.DayOfWeek AS day, CONVERT(char(5), m.StartTime, 108) AS startTime, CONVERT(char(5), m.EndTime, 108) AS endTime
     FROM dbo.Sections s
     JOIN dbo.Courses c ON c.CourseId = s.CourseId
     JOIN dbo.SectionMeetings m ON m.SectionId = s.SectionId
     WHERE s.TermId = @termId AND s.SectionId <> @sectionId
       AND (s.InstructorId = @instructorId OR ISNULL(m.Room, s.Room) IN (SELECT value FROM STRING_SPLIT(@rooms, '|')))`,
    { termId, sectionId: sectionId ?? 0, instructorId, rooms: rooms.join('|') },
    tx,
  );
  if (instructorId) {
    const hours = (await loadOfficeHours([instructorId], tx)).get(instructorId);
    for (const meeting of meetings) {
      const busy = hours.find((h) => overlaps(h, meeting));
      if (busy) {
        throw new HttpError(
          409,
          `The instructor holds office hours on ${DAY_NAMES[meeting.day - 1]} ${busy.startTime}–${busy.endTime}; choose another time or ask them to move their office hours`,
        );
      }
    }
  }
  for (const meeting of meetings) {
    const where = roomOf(meeting);
    const clash = others.find(
      (o) => overlaps(o, meeting) && ((instructorId && o.instructorId === instructorId) || (where && o.room?.toUpperCase() === where.toUpperCase())),
    );
    if (!clash) continue;
    const what = instructorId && clash.instructorId === instructorId ? 'The instructor' : `Room ${where}`;
    throw new HttpError(409, `${what} is already busy on ${DAY_NAMES[meeting.day - 1]} ${clash.startTime}–${clash.endTime} (${clash.code} section ${clash.sectionNumber})`);
  }
}

export async function saveMeetings(sectionId, meetings, tx) {
  await query('DELETE FROM dbo.SectionMeetings WHERE SectionId = @sectionId', { sectionId }, tx);
  for (const m of meetings) {
    await query(
      `INSERT INTO dbo.SectionMeetings (SectionId, DayOfWeek, StartTime, EndTime, Type, Room)
       VALUES (@sectionId, @day, @startTime, @endTime, @type, @room)`,
      { sectionId, ...m },
      tx,
    );
  }
}

/**
 * Applies one recommendation. Run in a list, each is checked against the ones before it.
 * An existing section only takes a room, lecturer and capacity: its days and times stay as they are.
 * The exception is 'move', for a section nobody has registered in, which also takes new times.
 */
export async function applyPlanItem(item, { termId, facultyId }, tx) {
  if (item.action !== 'create') {
    const [existing] = await query(
      `SELECT s.FacultyId AS facultyId, s.TermId AS termId, s.InstructorId AS instructorId,
              (SELECT d.FacultyId FROM dbo.Courses c JOIN dbo.Departments d ON d.DepartmentId = c.DepartmentId WHERE c.CourseId = s.CourseId) AS courseFacultyId,
              (SELECT COUNT(*) FROM dbo.Enrollments e WHERE e.SectionId = s.SectionId AND e.Status IN ('pending', 'approved')) AS enrolled
       FROM dbo.Sections s WITH (UPDLOCK) WHERE s.SectionId = @id`,
      { id: item.sectionId },
      tx,
    );
    if (!existing || existing.termId !== termId || existing.facultyId !== facultyId || existing.courseFacultyId == null) throw new HttpError(403, `${item.code}-${item.sectionNumber} isn't one of your faculty's sections this term`);
    if (item.previousInstructorId && existing.instructorId !== item.previousInstructorId) throw new HttpError(409, `${item.code}-${item.sectionNumber}'s instructor has changed: generate the recommendations again`);
    if (item.action === 'move' && existing.enrolled > 0) throw new HttpError(409, `${item.code}-${item.sectionNumber} now has registered students, so it keeps its times`);
    if (item.capacity < existing.enrolled) throw new HttpError(409, `${item.code}-${item.sectionNumber} now has ${existing.enrolled} students: generate the recommendations again`);
    const times = await query(
      `SELECT m.DayOfWeek AS day, CONVERT(char(5), m.StartTime, 108) AS startTime, CONVERT(char(5), m.EndTime, 108) AS endTime, m.Type AS type
       FROM dbo.SectionMeetings m WHERE m.SectionId = @id`,
      { id: item.sectionId },
      tx,
    );
    const key = (m) => `${m.day}|${m.startTime}|${m.endTime}|${m.type}`;
    const same = times.length === item.meetings.length && times.every((t) => item.meetings.some((m) => key(m) === key(t)));
    if (!same && item.action !== 'move') throw new HttpError(409, `${item.code}-${item.sectionNumber}'s times have changed: generate the recommendations again`);
    const meetings = item.meetings.map(stripMeeting);
    await assertNoClashes({ termId, sectionId: item.sectionId, instructorId: item.instructorId, room: item.room, meetings, capacity: item.capacity }, tx);
    await query('UPDATE dbo.Sections SET InstructorId = @instructorId, Capacity = @capacity, Room = @room WHERE SectionId = @id', { id: item.sectionId, instructorId: item.instructorId, capacity: item.capacity, room: item.room }, tx);
    await saveMeetings(item.sectionId, meetings, tx);
    return item.sectionId;
  }
  const meetings = item.meetings.map(stripMeeting);
  await assertNoClashes({ termId, sectionId: null, instructorId: item.instructorId, room: item.room, meetings, capacity: item.capacity }, tx);
  const [{ sectionNumber }] = await query('SELECT ISNULL(MAX(SectionNumber), 0) + 1 AS sectionNumber FROM dbo.Sections WHERE CourseId = @courseId AND TermId = @termId', { courseId: item.courseId, termId }, tx);
  const [{ id }] = await query(
    `INSERT INTO dbo.Sections (CourseId, TermId, SectionNumber, InstructorId, Capacity, Room, FacultyId)
     OUTPUT INSERTED.SectionId AS id VALUES (@courseId, @termId, @sectionNumber, @instructorId, @capacity, @room, @facultyId)`,
    { courseId: item.courseId, termId, sectionNumber, instructorId: item.instructorId, capacity: item.capacity, room: item.room, facultyId },
    tx,
  );
  await saveMeetings(id, meetings, tx);
  return id;
}
