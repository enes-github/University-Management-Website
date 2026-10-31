// University grading scale. Keep in sync with server/src/lib/academics.js.
// [letter, lowest whole-number score, highest score, grade points]
export const LETTER_SCALE = [
  ['A', 90, 100, 4.0],
  ['A-', 85, 89, 3.7],
  ['B+', 80, 84, 3.3],
  ['B', 75, 79, 3.0],
  ['B-', 70, 74, 2.7],
  ['C+', 65, 69, 2.3],
  ['C', 60, 64, 2.0],
  ['C-', 57, 59, 1.7],
  ['D+', 54, 56, 1.3],
  ['D', 50, 53, 1.0],
  ['D-', 45, 49, 0.7],
  ['F', 0, 44, 0.0],
];

export const SPECIAL_GRADES = [
  ['NG', 'No grade (counts as 0)'],
  ['S', 'Satisfactory'],
  ['U', 'Unsatisfactory'],
  ['I', 'Incomplete'],
  ['W', 'Withdrawn'],
];

export const GRADE_POINTS = { ...Object.fromEntries(LETTER_SCALE.map(([l, , , p]) => [l, p])), NG: 0 };
export const PASSING_GRADES = ['A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D+', 'D', 'S'];
export const isFailing = (grade) => ['D-', 'F', 'NG', 'U'].includes(grade);

/** Letter for a 0-100 score; rounded to a whole number first (84.5 → 85 → A-). */
export function letterFor(score) {
  const rounded = Math.round(score);
  return LETTER_SCALE.find(([, min]) => rounded >= min)[0];
}

/** Weighted total where missing scores count as 0. scores: { assessmentId: score }. */
export const weightedTotal = (assessments, scores) =>
  assessments.reduce((sum, a) => sum + ((Number(scores[a.id]) || 0) * a.weight) / 100, 0);

/** Average of the parts graded so far, scaled to 100 — "how am I doing right now". */
export function currentAverage(assessments, scores) {
  const graded = assessments.filter((a) => scores[a.id] != null && scores[a.id] !== '');
  const weight = graded.reduce((sum, a) => sum + a.weight, 0);
  if (!weight) return null;
  return graded.reduce((sum, a) => sum + Number(scores[a.id]) * a.weight, 0) / weight;
}

// How a course counts in a student's program. Courses outside the curriculum are University Electives.
export const CATEGORIES = {
  UC: { label: 'University Core', short: 'Core', kind: 'core' },
  FC: { label: 'Faculty Core', short: 'Core', kind: 'core' },
  AC: { label: 'Area Core', short: 'Core', kind: 'core' },
  AE: { label: 'Area Elective', short: 'Area elective', kind: 'ae' },
  FE: { label: 'Faculty Elective', short: 'Faculty elective', kind: 'fe' },
  UE: { label: 'University Elective', short: 'University elective', kind: 'ue' },
};

export const formatScore =(value) => (value == null ? '—' : Number(value).toFixed(Number.isInteger(Number(value)) ? 0 : 1));

// Minimum attendance (%), counted separately for lecture and lab sessions; kept in step with
// server/src/lib/academics.js. The server sends attendance as one summary per part of the course.
export const MIN_ATTENDANCE = { lecture: 70, lab: 80 };
export const SESSION_LABELS = { lecture: 'Lectures', lab: 'Labs' };

// What a course is made of (decided by the dean).
export const COURSE_KINDS = {
  lecture: { label: 'Lecture only', badge: null, attendance: '70% of lectures' },
  hybrid: { label: 'Lecture + lab', badge: 'Lecture + Lab', attendance: '70% of lectures and 80% of labs' },
  lab: { label: 'Lab only', badge: 'Lab', attendance: '80% of labs' },
};

/** "Lectures 83% · Labs 67%" style text for attendance parts ({ type, rate }). */
export const formatAttendanceParts = (parts) =>
  parts.map((p) => `${parts.length > 1 ? `${SESSION_LABELS[p.type]} ` : ''}${p.rate == null ? '—' : `${p.rate}%`}`).join(' · ');

/**
 * Why a section's weekly meetings don't fit its course kind, or null if they do: lecture-only courses
 * can't have labs, lab-only courses can't have lectures, hybrid courses need at least one of each.
 */
export function meetingTypeProblem(kind, code, meetings) {
  const has = (type) => meetings.some((m) => (m.type ?? 'lecture') === type);
  if (kind === 'lecture' && has('lab')) return `${code} is a lecture-only course, so it can't have lab hours. Change the lab meetings to lectures.`;
  if (kind === 'lab' && has('lecture')) return `${code} is a lab-only course, so all of its meetings must be labs.`;
  if (kind === 'hybrid' && !has('lab')) return `${code} has lecture and lab hours: add at least one lab meeting.`;
  if (kind === 'hybrid' && !has('lecture')) return `${code} has lecture and lab hours: add at least one lecture meeting.`;
  return null;
}

// Students are warned once a part of a course gets within this many points of its minimum.
export const ATTENDANCE_WARNING_MARGIN = 10;

/**
 * One verdict for a course's attendance parts: 'none' before any session, 'fail' if a part is below
 * its minimum, 'close' if one is within the warning margin (with that part's rate), else 'fine'.
 */
export function attendanceStatus(parts) {
  const taken = parts.filter((p) => p.rate != null);
  if (!taken.length) return { level: 'none' };
  if (taken.some((p) => p.rate < p.min)) return { level: 'fail' };
  // The part closest to failing decides the warning.
  const closest = [...taken].sort((a, b) => a.rate - a.min - (b.rate - b.min))[0];
  if (closest.rate - closest.min < ATTENDANCE_WARNING_MARGIN) return { level: 'close', rate: closest.rate, type: closest.type };
  return { level: 'fine' };
}
