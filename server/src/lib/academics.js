import { query } from '../db.js';

// University grading scale: [letter, lowest whole-number score, grade points].
// Keep in sync with client/src/grading.js.
export const LETTER_SCALE = [
  ['A', 90, 4.0],
  ['A-', 85, 3.7],
  ['B+', 80, 3.3],
  ['B', 75, 3.0],
  ['B-', 70, 2.7],
  ['C+', 65, 2.3],
  ['C', 60, 2.0],
  ['C-', 57, 1.7],
  ['D+', 54, 1.3],
  ['D', 50, 1.0],
  ['D-', 45, 0.7],
  ['F', 0, 0.0],
];
// Grades given by hand: NG (no grade) counts as 0; S, U, I and W do not affect GPA.
export const SPECIAL_GRADES = ['NG', 'S', 'U', 'I', 'W'];
export const ALL_GRADES = [...LETTER_SCALE.map(([letter]) => letter), ...SPECIAL_GRADES];

/** Grade points of grades that count toward GPA. */
export const GRADE_POINTS = { ...Object.fromEntries(LETTER_SCALE.map(([l, , p]) => [l, p])), NG: 0 };

// D- and F are failing grades.
export const PASSING_GRADES = ['A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D+', 'D', 'S'];
// Safe to inline in SQL: built only from the constant above.
export const PASSING_GRADES_SQL = PASSING_GRADES.map((g) => `'${g}'`).join(', ');

/** Letter for a 0-100 score. Scores are rounded to the nearest whole number first (84.5 → 85 → A-). */
export function letterFor(score) {
  const rounded = Math.round(score);
  return LETTER_SCALE.find(([, min]) => rounded >= min)[0];
}

/** Weighted 0-100 total. Missing scores count as 0. `scores` maps assessmentId → score. */
export function weightedTotal(assessments, scores) {
  const total = assessments.reduce((sum, a) => sum + ((scores[a.id] ?? 0) * a.weight) / 100, 0);
  return Math.round(total * 100) / 100;
}

/** Weighted GPA of graded rows ({ credits, grade }). Returns null when nothing counts. */
export function computeGpa(rows) {
  let points = 0;
  let credits = 0;
  for (const { grade, credits: cr } of rows) {
    if (!(grade in GRADE_POINTS)) continue;
    points += GRADE_POINTS[grade] * cr;
    credits += cr;
  }
  return credits ? Math.round((points / credits) * 100) / 100 : null;
}

/** For repeated courses only the latest GPA-counting attempt counts. Rows must be in chronological order. */
export function latestAttempts(rows) {
  const byCourse = new Map();
  for (const row of rows) if (row.grade in GRADE_POINTS) byCourse.set(row.courseId, row);
  return [...byCourse.values()];
}

/** Cumulative GPA plus earned credits and ECTS from chronologically ordered rows ({ courseId, credits, ects, grade }). */
export function summarize(rows) {
  const passed = new Map();
  for (const row of rows) if (PASSING_GRADES.includes(row.grade)) passed.set(row.courseId, row);
  const earned = [...passed.values()];
  return {
    gpa: computeGpa(latestAttempts(rows)),
    earnedCredits: earned.reduce((sum, r) => sum + r.credits, 0),
    earnedEcts: earned.reduce((sum, r) => sum + (r.ects ?? 0), 0),
  };
}

/**
 * SQL that joins a course (aliased `c`) to the curriculum of the student given by `studentParam`
 * (e.g. '@userId'). Select `${CATEGORY_SQL} AS category, pc.Semester AS semester` afterwards.
 */
export const programJoin = (studentParam) =>
  `LEFT JOIN dbo.ProgramCourses pc ON pc.CourseId = c.CourseId
     AND pc.DepartmentId = (SELECT DepartmentId FROM dbo.Users WHERE UserId = ${studentParam})
   OUTER APPLY (SELECT CASE WHEN EXISTS (SELECT 1 FROM dbo.ProgramCourses x
                  WHERE x.DepartmentId = (SELECT DepartmentId FROM dbo.Users WHERE UserId = ${studentParam}))
                THEN 1 ELSE 0 END AS hasCurriculum) prog`;
/**
 * How a course counts for the student (with programJoin): its category in their curriculum, else
 * 'UE' if it is on the university elective list, else NULL: not part of their studies, so it can't
 * be registered for. Programs without a curriculum in the portal may take anything as 'UE'.
 */
export const CATEGORY_SQL = `CASE WHEN pc.Category IS NOT NULL THEN pc.Category
  WHEN prog.hasCurriculum = 0 OR EXISTS (SELECT 1 FROM dbo.UniversityElectives ue WHERE ue.CourseId = c.CourseId) THEN 'UE'
  END`;

// Course load, from FIU's Öğretim, Sınav ve Başarı Yönetmeliği (article 10):
// - the normal load is the number of credit courses (electives included) in the student's semester
//   of their curriculum, and students may not take more than that;
// - after two completed semesters a GPA (cumulative or last semester) of 2.50-2.99 allows one extra
//   course and 3.00 or more allows two;
// - students on academic warning/probation (CGPA below 2.00) may take at most two new courses (three in
//   the Faculty of Law) within the normal load, retaking failed courses first.
export const LOAD_RULES = {
  defaultNormalLoad: 6, // programs without a curriculum in the portal
  extraAfterSemesters: 2,
  extraCourses: [
    [3.0, 2],
    [2.5, 1],
  ],
  probationCgpa: 2.0,
  probationNewCourses: 2,
  probationNewCoursesByFaculty: { LAWF: 3 },
};

/**
 * Which semester of their studies a student is in during `term` (1 = first fall after entering).
 * Academic years start in the fall: a term starting before September belongs to the previous year's spring.
 */
export function studentSemester(enrollmentYear, term) {
  if (!term || !enrollmentYear) return null;
  const start = new Date(term.startDate);
  const semester = (start.getFullYear() - enrollmentYear) * 2 + (start.getMonth() >= 8 ? 1 : 0);
  return Math.max(semester, 1);
}

// What a course is made of, decided when the course is created. Coordinators then mark each weekly
// meeting of a section as 'lecture' or 'lab', and the meetings have to match (see meetingTypeProblem).
export const COURSE_KINDS = ['lecture', 'lab', 'hybrid'];
export const MEETING_TYPES = ['lecture', 'lab'];

// Minimum attendance (%) needed to sit the final exam. Lecture and lab sessions are counted
// separately: a hybrid course needs 70% of its lectures and 80% of its labs.
export const MIN_ATTENDANCE = { lecture: 70, lab: 80 };

/** The kinds of session a course has, and so the attendance parts it is judged on. */
export const attendanceParts = (kind) => (kind === 'hybrid' ? ['lecture', 'lab'] : kind === 'lab' ? ['lab'] : ['lecture']);

/**
 * Attendance per part of a course from rows of { type, status }; excused counts as attended.
 * Returns [{ type, min, sessions, present, absent, excused, rate, below }], rate being null before any session.
 */
export function summarizeAttendance(kind, rows) {
  return attendanceParts(kind).map((type) => {
    const own = rows.filter((r) => r.type === type);
    const count = (status) => own.filter((r) => r.status === status).length;
    const [present, absent, excused] = [count('present'), count('absent'), count('excused')];
    const rate = own.length ? Math.round(((present + excused) / own.length) * 100) : null;
    return { type, min: MIN_ATTENDANCE[type], sessions: own.length, present, absent, excused, rate, below: rate != null && rate < MIN_ATTENDANCE[type] };
  });
}

/**
 * Why a section's weekly meetings don't fit its course kind, or null if they do.
 * Lecture-only courses can't have lab meetings, lab-only courses can't have lectures, and hybrid
 * courses need at least one of each. Kept in step with client/src/grading.js.
 */
export function meetingTypeProblem(kind, code, meetings) {
  const has = (type) => meetings.some((m) => (m.type ?? 'lecture') === type);
  if (kind === 'lecture' && has('lab')) return `${code} is a lecture-only course, so it can't have lab hours. Change the lab meetings to lectures.`;
  if (kind === 'lab' && has('lecture')) return `${code} is a lab-only course, so all of its meetings must be labs.`;
  if (kind === 'hybrid' && !has('lab')) return `${code} has lecture and lab hours: add at least one lab meeting.`;
  if (kind === 'hybrid' && !has('lecture')) return `${code} has lecture and lab hours: add at least one lecture meeting.`;
  return null;
}

/**
 * The current term. With `userId`, `registrationOpen` is the status for that user's faculty (each dean
 * opens and closes registration for their own faculty); otherwise it is the term's default.
 */
export async function getCurrentTerm(executor, userId = null) {
  const [term] = await query(
    `SELECT t.TermId AS id, t.Name AS name,
            CONVERT(char(10), t.StartDate, 23) AS startDate, CONVERT(char(10), t.EndDate, 23) AS endDate,
            ${REGISTRATION_OPEN_SQL} AS registrationOpen
     FROM dbo.Terms t WHERE t.IsCurrent = 1`,
    { userId: userId ?? 0 },
    executor,
  );
  return term ?? null;
}

/** Whether registration is open in term `t` for the faculty of the user @userId (falls back to the term). */
export const REGISTRATION_OPEN_SQL = `ISNULL((SELECT fr.IsOpen FROM dbo.FacultyRegistration fr
     WHERE fr.TermId = t.TermId AND fr.FacultyId = (SELECT ISNULL(u.FacultyId, d.FacultyId) FROM dbo.Users u
       LEFT JOIN dbo.Departments d ON d.DepartmentId = u.DepartmentId WHERE u.UserId = @userId)), t.RegistrationOpen)`;

/** Adds a `meetings` array ({ day, startTime, endTime }) to each section object (matched on `id`). */
export async function attachMeetings(sections, idKey = 'id') {
  const ids = sections.map((s) => s[idKey]);
  if (!ids.length) return sections;
  const rows = await query(
    `SELECT SectionId AS sectionId, DayOfWeek AS day,
            CONVERT(char(5), StartTime, 108) AS startTime, CONVERT(char(5), EndTime, 108) AS endTime, Type AS type,
            Room AS room
     FROM dbo.SectionMeetings
     WHERE SectionId IN (SELECT CAST(value AS INT) FROM STRING_SPLIT(@ids, ','))
     ORDER BY DayOfWeek, StartTime`,
    { ids: ids.join(',') },
  );
  for (const s of sections) s.meetings = rows.filter((m) => m.sectionId === s[idKey]);
  return sections;
}
