// Registration rules checked in the browser while a student plans their term; the server checks the
// same rules again when the plan is sent (server/src/lib/registration.js).
import { PASSING_GRADES } from './grading.js';

// Statuses that put a section in the student's plan. 'draft' = chosen but not sent to the advisor yet.
export const ACTIVE = ['pending', 'approved', 'draft'];
const FAILING = ['F', 'D-', 'NG', 'U'];

const overlaps = (a, b) => a.day === b.day && a.startTime < b.endTime && b.startTime < a.endTime;
export const clashBetween = (x, y) => x.meetings.some((a) => y.meetings.some((b) => overlaps(a, b)));

/** Codes of the courses the student has passed. */
export const passedCodes = (transcript) =>
  new Set((transcript?.terms ?? []).flatMap((t) => t.courses).filter((c) => PASSING_GRADES.includes(c.grade)).map((c) => c.code));

/** Courses whose latest attempt failed and that haven't been passed since: Map code -> { grade, term }. */
export function failedCourses(transcript) {
  const latest = new Map();
  for (const term of transcript?.terms ?? []) {
    for (const c of term.courses) if (c.grade) latest.set(c.code, { grade: c.grade, term: term.name });
  }
  return new Map([...latest].filter(([, attempt]) => FAILING.includes(attempt.grade)));
}

/**
 * What stops a section from joining the plan, or null. `mine` is the current plan, `load` the course
 * load from the server ({ maxCourses, probation, maxNewCourses }).
 */
export function blockerFor(s, { mine, passed, load, transcriptLoaded }) {
  if (ACTIVE.includes(s.status)) return null;
  if (s.category == null) return 'Not part of your program or the university elective list';
  const prerequisites = s.prerequisites ? s.prerequisites.split(', ') : [];
  const missing = transcriptLoaded ? prerequisites.filter((p) => !passed.has(p)) : [];
  const sameCourse = mine.find((m) => m.courseId === s.courseId);
  const clash = !sameCourse && mine.find((m) => clashBetween(m, s));
  const newCourses = mine.filter((m) => !m.takenBefore).length;
  if (sameCourse) return `Already in your plan (section ${sameCourse.sectionNumber})`;
  if (missing.length) return `Requires ${missing.join(', ')}`;
  if (clash) return `Clashes with ${clash.code}`;
  if (load && mine.length >= load.maxCourses) return `Course limit reached (${load.maxCourses} this semester)`;
  if (load?.probation && !s.takenBefore && newCourses >= load.maxNewCourses) return `On probation: at most ${load.maxNewCourses} new courses`;
  if (s.enrolled >= s.capacity) return 'Section is full';
  return null;
}
