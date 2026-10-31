// Sections for every program outside Engineering (whose demo timetable is written by hand in reset.js),
// generated from the real curricula: semester-1 courses in Fall 2025, semester-2 courses in Spring 2026,
// and semester-1 and semester-3 courses plus some elective-pool courses in the current term.
// Each program's term timetable is laid out on a weekly grid, so its own sections never clash; lecturers
// come from the course's (or the program's) department and are never double-booked. University electives
// get one current-term section each, in afternoon slots that fit around most programs' timetables.
import { query } from '../src/db.js';

const HAND_WRITTEN = ['CMPE', 'ELEE', 'CVLE', 'SFWE', 'AINE'];
const STARTS = ['09:00', '11:00', '13:00', '15:00', '17:00'];
const DAYS = [1, 2, 3, 4, 5]; // the timetable shows Monday-Friday
const end = (start) => `${String(Number(start.slice(0, 2)) + 1).padStart(2, '0')}:50`; // two-hour blocks
const ELECTIVES_PER_CATEGORY = 2;
// Pool electives that are always offered in the current term (the demo data relies on them).
const ALWAYS_OFFERED = ['EDUC383'];
// University electives with fixed weekly hours, so the ELT demo student's elective fits her week:
// German-I this term, Psychology in her first year.
const FIXED_HOURS = { GERM101: [[1, '15:00'], [2, '15:00']], PSYC231: [[3, '15:00']] };

/** Weekly two-hour blocks for a course: lectures, plus one lab block for courses with lab hours. */
function blocksFor(course) {
  if (course.kind === 'lab') return ['lab'];
  const lectures = course.credits >= 3 ? ['lecture', 'lecture'] : ['lecture'];
  return course.kind === 'hybrid' ? [lectures[0], 'lab'] : lectures;
}

/**
 * ctx: { section(code, termId, instructorId, capacity, room, meetings, sectionNumber, facultyId), terms: { fall25, spring26, fall26 } }
 * Returns { programs: [code], past: { program: { 1: { code: sectionId }, 2: {...} } }, current: { program: [sectionId] },
 *           universityElectives: [sectionId] (current term), pastUniversityElectives: { code: sectionId } (Spring 2026) }
 */
export async function seedProgramSections(ctx) {
  const programs = (
    await query(
      `SELECT DISTINCT d.Code AS code, d.DepartmentId AS id, d.FacultyId AS facultyId FROM dbo.ProgramCourses pc
       JOIN dbo.Departments d ON d.DepartmentId = pc.DepartmentId ORDER BY d.Code`,
    )
  ).filter((p) => !HAND_WRITTEN.includes(p.code));
  const rows = await query(
    `SELECT d.Code AS program, c.Code AS code, c.Credits AS credits, c.Kind AS kind, pc.Semester AS semester,
            pc.Category AS category, cd.Code AS courseDept,
            (SELECT COUNT(*) FROM dbo.CoursePrerequisites cp WHERE cp.CourseId = c.CourseId) AS prerequisites
     FROM dbo.ProgramCourses pc
     JOIN dbo.Departments d ON d.DepartmentId = pc.DepartmentId
     JOIN dbo.Courses c ON c.CourseId = pc.CourseId
     JOIN dbo.Departments cd ON cd.DepartmentId = c.DepartmentId
     WHERE c.Credits > 0
     ORDER BY d.Code, pc.Semester, c.Code`,
  );
  const slots = await query(
    `SELECT d.Code AS program, s.Semester AS semester, s.Category AS category FROM dbo.ProgramElectiveSlots s
     JOIN dbo.Departments d ON d.DepartmentId = s.DepartmentId`,
  );
  const staff = await query(
    `SELECT u.UserId AS id, d.Code AS dept, ISNULL(u.FacultyId, d.FacultyId) AS facultyId
     FROM dbo.Users u LEFT JOIN dbo.Departments d ON d.DepartmentId = u.DepartmentId
     WHERE u.Role = 'faculty' AND u.IsActive = 1
     ORDER BY u.IsDemo DESC, u.LastName, u.FirstName`, // each faculty's demo lecturer first, so they have classes
  );
  const numbers = new Map(
    (await query('SELECT c.Code AS code, s.TermId AS termId, MAX(s.SectionNumber) AS n FROM dbo.Sections s JOIN dbo.Courses c ON c.CourseId = s.CourseId GROUP BY c.Code, s.TermId')).map(
      (r) => [`${r.code}|${r.termId}`, r.n],
    ),
  );
  // Each lecturer's teaching times per term and day, starting with the hand-written Engineering timetable.
  const busy = new Map(); // `${termId}|${instructorId}|${day}` -> [[start, end], ...]
  const book = (key, start, finish) => busy.set(key, [...(busy.get(key) ?? []), [start, finish]]);
  const free = (key, start, finish) => !(busy.get(key) ?? []).some(([s, e]) => s < finish && start < e);
  for (const r of await query(
    `SELECT s.TermId AS termId, s.InstructorId AS instructorId, m.DayOfWeek AS day,
            CONVERT(char(5), m.StartTime, 108) AS start, CONVERT(char(5), m.EndTime, 108) AS finish
     FROM dbo.Sections s JOIN dbo.SectionMeetings m ON m.SectionId = s.SectionId WHERE s.InstructorId IS NOT NULL`,
  )) {
    book(`${r.termId}|${r.instructorId}|${r.day}`, r.start, r.finish);
  }
  const turn = new Map(); // round-robin position per department

  // Most staff outside Engineering belong to a faculty rather than a department: try the course's
  // department, then the program's department, then anyone in the program's faculty.
  function instructorFor(course, program, termId, meetings) {
    const pools = [
      [course.courseDept, (s) => s.dept === course.courseDept],
      [program.code, (s) => s.dept === program.code],
      [`faculty ${program.facultyId}`, (s) => s.facultyId === program.facultyId],
    ];
    for (const [dept, member] of pools) {
      const pool = staff.filter(member);
      for (let i = 0; i < pool.length; i++) {
        const k = ((turn.get(dept) ?? 0) + i) % pool.length;
        const candidate = pool[k];
        if (meetings.every(([day, start, finish]) => free(`${termId}|${candidate.id}|${day}`, start, finish))) {
          turn.set(dept, k + 1);
          meetings.forEach(([day, start, finish]) => book(`${termId}|${candidate.id}|${day}`, start, finish));
          return candidate.id;
        }
      }
    }
    return null; // shown as TBA
  }

  const result = { programs: programs.map((p) => p.code), past: {}, current: {} };
  for (const program of programs) {
    const own = rows.filter((r) => r.program === program.code);
    const bySemester = (n) => own.filter((r) => r.semester === n);
    // Elective-pool courses without prerequisites, so third-semester students can fill their slots.
    const electiveSlots = slots.filter((s) => s.program === program.code && s.semester === 3).map((s) => s.category);
    const electives = [...new Set(electiveSlots)].flatMap((cat) => {
      const pool = own.filter((r) => r.semester == null && r.category === cat && !r.prerequisites);
      const always = pool.filter((r) => ALWAYS_OFFERED.includes(r.code));
      return [...always, ...pool.filter((r) => !ALWAYS_OFFERED.includes(r.code)).slice(0, ELECTIVES_PER_CATEGORY)];
    });
    const plan = [
      [ctx.terms.fall25, [[1, bySemester(1)]]],
      [ctx.terms.spring26, [[2, bySemester(2)]]],
      [ctx.terms.fall26, [[1, bySemester(1)], [3, bySemester(3)], [null, electives]]],
    ];
    result.past[program.code] = {};
    result.current[program.code] = [];
    for (const [termId, groups] of plan) {
      const grid = DAYS.flatMap((day) => STARTS.map((start) => [day, start]));
      let next = 0;
      for (const [semester, courses] of groups) {
        for (const course of courses) {
          const meetings = blocksFor(course).map((type) => {
            const [day, start] = grid[next++ % grid.length];
            return [day, start, end(start), type];
          });
          const key = `${course.code}|${termId}`;
          const number = (numbers.get(key) ?? 0) + 1;
          numbers.set(key, number);
          const id = await ctx.section(
            course.code,
            termId,
            instructorFor(course, program, termId, meetings),
            semester === 1 ? 40 : 35,
            `${program.code}-${100 + next}`,
            meetings,
            number,
            program.facultyId, // held for this program's students, so its faculty manages it
          );
          if (termId === ctx.terms.fall26) result.current[program.code].push(id);
          else (result.past[program.code][semester] ??= {})[course.code] = id;
        }
      }
    }
  }

  // University electives: one section each in Spring 2026 and this term, unless the course already has
  // one that term (e.g. AINE201), in afternoon slots.
  async function universityElectiveSections(termId) {
    const courses = await query(
      `SELECT c.Code AS code, c.Credits AS credits, c.Kind AS kind, cd.Code AS courseDept, cd.FacultyId AS facultyId,
              (SELECT TOP 1 s.SectionId FROM dbo.Sections s WHERE s.CourseId = c.CourseId AND s.TermId = @termId) AS existing
       FROM dbo.UniversityElectives ue
       JOIN dbo.Courses c ON c.CourseId = ue.CourseId
       JOIN dbo.Departments cd ON cd.DepartmentId = c.DepartmentId
       ORDER BY c.Code`,
      { termId },
    );
    const afternoons = DAYS.flatMap((day) => ['15:00', '17:00'].map((start) => [day, start]));
    let slot = 0;
    const sections = {};
    for (const course of courses) {
      if (course.existing) {
        sections[course.code] = course.existing;
        continue;
      }
      const meetings = FIXED_HOURS[course.code]
        ? FIXED_HOURS[course.code].map(([day, start]) => [day, start, end(start), 'lecture'])
        : blocksFor(course).map((type) => {
            const [day, start] = afternoons[slot++ % afternoons.length];
            return [day, start, end(start), type];
          });
      const owner = { code: course.courseDept, facultyId: course.facultyId };
      sections[course.code] = await ctx.section(
        course.code,
        termId,
        instructorFor(course, owner, termId, meetings),
        40,
        FIXED_HOURS[course.code] ? `UE-${course.code}` : `UE-${100 + slot}`, // fixed hours get a room of their own
        meetings,
        1,
        course.facultyId, // the course's own faculty offers its university-elective section
      );
    }
    return sections;
  }
  result.pastUniversityElectives = await universityElectiveSections(ctx.terms.spring26);
  result.universityElectives = Object.values(await universityElectiveSections(ctx.terms.fall26));
  return result;
}
