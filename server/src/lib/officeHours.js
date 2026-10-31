// Office hours: weekly slots each academic staff member sets for themselves, shown to their students
// (an advisor's on the student's dashboard and registration page, a lecturer's on the course page).
import { query } from '../db.js';
import { HttpError } from './http.js';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const MAX_OFFICE_HOURS = 10;

/** Office hours of several users: Map userId -> [{ day, startTime, endTime, location }], in weekly order. */
export async function loadOfficeHours(userIds, executor) {
  const ids = [...new Set(userIds.filter(Boolean))];
  const byUser = new Map(ids.map((id) => [id, []]));
  if (!ids.length) return byUser;
  const rows = await query(
    `SELECT UserId AS userId, DayOfWeek AS day, CONVERT(char(5), StartTime, 108) AS startTime,
            CONVERT(char(5), EndTime, 108) AS endTime, Location AS location
     FROM dbo.OfficeHours WHERE UserId IN (SELECT CAST(value AS INT) FROM STRING_SPLIT(@ids, ','))
     ORDER BY DayOfWeek, StartTime`,
    { ids: ids.join(',') },
    executor,
  );
  for (const { userId, ...slot } of rows) byUser.get(userId).push(slot);
  return byUser;
}

const overlaps = (a, b) => a.day === b.day && a.startTime < b.endTime && b.startTime < a.endTime;

/** Validates a list of office-hour slots: Monday-Friday, sensible times, no overlaps. */
export function parseOfficeHours(raw) {
  if (!Array.isArray(raw)) throw new HttpError(400, 'Office hours must be a list');
  if (raw.length > MAX_OFFICE_HOURS) throw new HttpError(400, `You can set at most ${MAX_OFFICE_HOURS} office-hour slots`);
  const slots = raw.map((s) => {
    const day = Number(s.day);
    // Monday-Friday, the days the timetables show.
    if (!Number.isInteger(day) || day < 1 || day > 5) throw new HttpError(400, 'Each slot needs a day from Monday to Friday');
    if (!TIME.test(s.startTime) || !TIME.test(s.endTime)) throw new HttpError(400, 'Times must look like 09:00');
    if (s.endTime <= s.startTime) throw new HttpError(400, `${DAY_NAMES[day - 1]} ${s.startTime}: the end time must be after the start time`);
    const location = typeof s.location === 'string' && s.location.trim() ? s.location.trim().slice(0, 60) : null;
    return { day, startTime: s.startTime, endTime: s.endTime, location };
  });
  for (const [i, a] of slots.entries()) {
    for (const b of slots.slice(i + 1)) {
      if (overlaps(a, b)) throw new HttpError(400, `Two office-hour slots overlap on ${DAY_NAMES[a.day - 1]}`);
    }
  }
  return slots;
}

/** Refuses office hours that clash with the user's own classes in the current term. */
export async function assertNoTeachingClash(userId, slots, executor) {
  const classes = await query(
    `SELECT c.Code AS code, s.SectionNumber AS sectionNumber, m.DayOfWeek AS day,
            CONVERT(char(5), m.StartTime, 108) AS startTime, CONVERT(char(5), m.EndTime, 108) AS endTime
     FROM dbo.Sections s
     JOIN dbo.Terms t ON t.TermId = s.TermId AND t.IsCurrent = 1
     JOIN dbo.Courses c ON c.CourseId = s.CourseId
     JOIN dbo.SectionMeetings m ON m.SectionId = s.SectionId
     WHERE s.InstructorId = @userId`,
    { userId },
    executor,
  );
  for (const slot of slots) {
    const clash = classes.find((c) => overlaps(c, slot));
    if (clash) {
      throw new HttpError(
        409,
        `${DAY_NAMES[slot.day - 1]} ${slot.startTime}–${slot.endTime} clashes with your ${clash.code}-${clash.sectionNumber} class (${clash.startTime}–${clash.endTime})`,
      );
    }
  }
}

export async function saveOfficeHours(userId, slots, tx) {
  await query('DELETE FROM dbo.OfficeHours WHERE UserId = @userId', { userId }, tx);
  for (const s of slots) {
    await query(
      `INSERT INTO dbo.OfficeHours (UserId, DayOfWeek, StartTime, EndTime, Location)
       VALUES (@userId, @day, @startTime, @endTime, @location)`,
      { userId, ...s },
      tx,
    );
  }
}
