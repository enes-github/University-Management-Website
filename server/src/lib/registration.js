// Course registration rules and per-student academic data, shared by the student and advisor routes.
import { query, withTransaction } from '../db.js';
import {
  CATEGORY_SQL,
  LOAD_RULES,
  PASSING_GRADES,
  PASSING_GRADES_SQL,
  attachMeetings,
  computeGpa,
  getCurrentTerm,
  latestAttempts,
  programJoin,
  studentSemester,
  summarize,
} from './academics.js';
import { HttpError } from './http.js';

/** The current term; with `studentId`, registration open/closed is that student's faculty's status. */
export async function requireCurrentTerm(executor, studentId = null) {
  const term = await getCurrentTerm(executor, studentId);
  if (!term) throw new HttpError(404, 'No active term has been set up yet');
  return term;
}

/**
 * How many courses the student may register for this term under the regulation (see LOAD_RULES):
 * { semester, normalLoad, extra, maxCourses, probation, maxNewCourses, cgpa, lastGpa, takenCourseIds }.
 */
export async function courseLoadFor(studentId, executor) {
  const term = await requireCurrentTerm(executor);
  const [student] = await query(
    `SELECT st.EnrollmentYear AS enrollmentYear, u.DepartmentId AS programId, f.Code AS faculty
     FROM dbo.Students st
     JOIN dbo.Users u ON u.UserId = st.UserId
     LEFT JOIN dbo.Departments d ON d.DepartmentId = u.DepartmentId
     LEFT JOIN dbo.Faculties f ON f.FacultyId = d.FacultyId
     WHERE st.UserId = @studentId`,
    { studentId },
    executor,
  );
  const semester = studentSemester(student?.enrollmentYear, term) ?? 1;

  // Credit courses plus elective slots in each semester of the curriculum.
  const perSemester = await query(
    `SELECT Semester AS semester, SUM(n) AS courses FROM (
       SELECT pc.Semester, COUNT(*) AS n FROM dbo.ProgramCourses pc
       JOIN dbo.Courses c ON c.CourseId = pc.CourseId
       WHERE pc.DepartmentId = @programId AND pc.Semester IS NOT NULL AND c.Credits > 0
       GROUP BY pc.Semester
       UNION ALL
       SELECT Semester, SUM(Slots) FROM dbo.ProgramElectiveSlots WHERE DepartmentId = @programId GROUP BY Semester
     ) x GROUP BY Semester`,
    { programId: student?.programId ?? 0 },
    executor,
  );
  // Past the end of the curriculum (e.g. a ninth semester) the largest semester load applies.
  const normalLoad =
    perSemester.find((r) => r.semester === semester)?.courses ??
    (perSemester.length ? Math.max(...perSemester.map((r) => r.courses)) : LOAD_RULES.defaultNormalLoad);

  const graded = await query(
    `SELECT s.TermId AS termId, c.CourseId AS courseId, c.Credits AS credits, e.LetterGrade AS grade
     FROM dbo.Enrollments e
     JOIN dbo.Sections s ON s.SectionId = e.SectionId
     JOIN dbo.Terms t ON t.TermId = s.TermId
     JOIN dbo.Courses c ON c.CourseId = s.CourseId
     WHERE e.StudentId = @studentId AND e.Status = 'approved' AND e.LetterGrade IS NOT NULL AND s.TermId <> @termId
     ORDER BY t.StartDate`,
    { studentId, termId: term.id },
    executor,
  );
  const termIds = [...new Set(graded.map((g) => g.termId))];
  const cgpa = computeGpa(latestAttempts(graded));
  const lastGpa = termIds.length ? computeGpa(graded.filter((g) => g.termId === termIds.at(-1))) : null;

  let extra = 0;
  if (termIds.length >= LOAD_RULES.extraAfterSemesters) {
    const best = Math.max(cgpa ?? 0, lastGpa ?? 0);
    extra = LOAD_RULES.extraCourses.find(([gpa]) => best >= gpa)?.[1] ?? 0;
  }
  const probation = termIds.length >= 1 && cgpa != null && cgpa < LOAD_RULES.probationCgpa;
  return {
    semester,
    normalLoad,
    extra: probation ? 0 : extra,
    maxCourses: normalLoad + (probation ? 0 : extra),
    probation,
    maxNewCourses: probation ? (LOAD_RULES.probationNewCoursesByFaculty[student?.faculty] ?? LOAD_RULES.probationNewCourses) : null,
    cgpa,
    lastGpa,
    takenCourseIds: new Set(graded.map((g) => g.courseId)),
  };
}

/** Sections offered this term, with the student's own registration status and how each course counts for them. */
export async function offeredSections(studentId) {
  const term = await requireCurrentTerm(undefined, studentId);
  const sections = await query(
    `SELECT s.SectionId AS id, c.CourseId AS courseId, c.Code AS code, c.Title AS title, c.Credits AS credits,
            c.Ects AS ects, c.Kind AS kind, c.Description AS description, d.Code AS department, d.Name AS departmentName,
            s.SectionNumber AS sectionNumber, s.Room AS room, s.Capacity AS capacity,
            ISNULL(i.FirstName + ' ' + i.LastName, 'TBA') AS instructor,
            (SELECT COUNT(*) FROM dbo.Enrollments e
             WHERE e.SectionId = s.SectionId AND e.Status IN ('pending', 'approved')) AS enrolled,
            (SELECT STRING_AGG(p.Code, ', ') FROM dbo.CoursePrerequisites cp
               JOIN dbo.Courses p ON p.CourseId = cp.PrerequisiteId
             WHERE cp.CourseId = c.CourseId) AS prerequisites,
            me.EnrollmentId AS enrollmentId, me.Status AS status, me.RequestedAt AS requestedAt,
            ${CATEGORY_SQL} AS category, pc.Semester AS semester
     FROM dbo.Sections s
     JOIN dbo.Courses c ON c.CourseId = s.CourseId
     JOIN dbo.Departments d ON d.DepartmentId = c.DepartmentId
     LEFT JOIN dbo.Users i ON i.UserId = s.InstructorId
     LEFT JOIN dbo.Enrollments me ON me.SectionId = s.SectionId AND me.StudentId = @studentId
     ${programJoin('@studentId')}
     WHERE s.TermId = @termId
     ORDER BY c.Code, s.SectionNumber`,
    { studentId, termId: term.id },
  );
  const { takenCourseIds, ...load } = await courseLoadFor(studentId);
  for (const section of sections) section.takenBefore = takenCourseIds.has(section.courseId);
  // Elective slots in the student's current semester, e.g. [{ category: 'UE', slots: 1 }], for recommendations.
  const electiveSlots = await query(
    `SELECT es.Category AS category, es.Slots AS slots FROM dbo.ProgramElectiveSlots es
     WHERE es.Semester = @semester AND es.DepartmentId = (SELECT DepartmentId FROM dbo.Users WHERE UserId = @studentId)`,
    { semester: load.semester, studentId },
  );
  return { term, load, electiveSlots, sections: await attachMeetings(sections) };
}

/**
 * Registers a student for a section after checking every rule.
 * - byAdvisor: the advisor adds the course directly (approved, allowed outside the registration window)
 * Messages are phrased for whoever is acting (`subject`: 'You' or the student's name).
 */
export async function addEnrollment(tx, { studentId, sectionId, advisorId = null, subject = 'You' }) {
  const term = await requireCurrentTerm(tx, studentId);
  if (!term.registrationOpen && !advisorId) throw new HttpError(400, 'Course registration is closed for your faculty');
  const possessive = subject === 'You' ? 'your' : `${subject}'s`;

  // UPDLOCK makes concurrent registrations for the same section wait, so capacity can't be exceeded.
  const [section] = await query(
    `SELECT s.SectionId AS id, s.CourseId AS courseId, s.TermId AS termId, s.Capacity AS capacity, c.Code AS code
     FROM dbo.Sections s WITH (UPDLOCK, ROWLOCK)
     JOIN dbo.Courses c ON c.CourseId = s.CourseId
     WHERE s.SectionId = @sectionId`,
    { sectionId },
    tx,
  );
  if (!section || section.termId !== term.id) throw new HttpError(404, 'This section is not offered this term');

  const [{ category }] = await query(
    `SELECT ${CATEGORY_SQL} AS category FROM dbo.Courses c ${programJoin('@studentId')} WHERE c.CourseId = @courseId`,
    { studentId, courseId: section.courseId },
    tx,
  );
  if (!category) {
    throw new HttpError(400, `${section.code} isn't part of ${possessive} program or the university elective list`);
  }

  const [sameCourse] = await query(
    `SELECT 1 AS found FROM dbo.Enrollments e JOIN dbo.Sections s ON s.SectionId = e.SectionId
     WHERE e.StudentId = @studentId AND s.CourseId = @courseId AND s.TermId = @termId
       AND e.Status IN ('pending', 'approved')`,
    { studentId, courseId: section.courseId, termId: term.id },
    tx,
  );
  if (sameCourse) throw new HttpError(409, `${subject} ${subject === 'You' ? 'are' : 'is'} already registered for ${section.code} this term`);

  const missing = await query(
    `SELECT p.Code AS code FROM dbo.CoursePrerequisites cp
     JOIN dbo.Courses p ON p.CourseId = cp.PrerequisiteId
     WHERE cp.CourseId = @courseId AND NOT EXISTS (
       SELECT 1 FROM dbo.Enrollments e JOIN dbo.Sections ps ON ps.SectionId = e.SectionId
       WHERE e.StudentId = @studentId AND ps.CourseId = cp.PrerequisiteId
         AND e.Status = 'approved' AND e.LetterGrade IN (${PASSING_GRADES_SQL}))`,
    { courseId: section.courseId, studentId },
    tx,
  );
  if (missing.length) {
    throw new HttpError(400, `${subject} must pass ${missing.map((m) => m.code).join(', ')} before taking ${section.code}`);
  }

  const [{ taken }] = await query(
    `SELECT COUNT(*) AS taken FROM dbo.Enrollments
     WHERE SectionId = @sectionId AND Status IN ('pending', 'approved')`,
    { sectionId },
    tx,
  );
  if (taken >= section.capacity) throw new HttpError(409, `${section.code} section is full`);

  const [conflict] = await query(
    `SELECT TOP 1 c.Code AS code
     FROM dbo.SectionMeetings m
     JOIN dbo.SectionMeetings om
       ON om.DayOfWeek = m.DayOfWeek AND om.StartTime < m.EndTime AND om.EndTime > m.StartTime
     JOIN dbo.Sections os ON os.SectionId = om.SectionId AND os.TermId = @termId
     JOIN dbo.Enrollments e ON e.SectionId = os.SectionId AND e.StudentId = @studentId
       AND e.Status IN ('pending', 'approved')
     JOIN dbo.Courses c ON c.CourseId = os.CourseId
     WHERE m.SectionId = @sectionId`,
    { sectionId, studentId, termId: term.id },
    tx,
  );
  if (conflict) throw new HttpError(409, `${section.code} clashes with ${conflict.code} in ${possessive} schedule`);

  // Course load (regulation article 10): registered or waiting for approval this term, plus this course.
  const current = await query(
    `SELECT s.CourseId AS courseId FROM dbo.Enrollments e
     JOIN dbo.Sections s ON s.SectionId = e.SectionId AND s.TermId = @termId
     WHERE e.StudentId = @studentId AND e.Status IN ('pending', 'approved')`,
    { studentId, termId: term.id },
    tx,
  );
  const load = await courseLoadFor(studentId, tx);
  if (current.length + 1 > load.maxCourses) {
    const why = load.extra
      ? `a normal load of ${load.normalLoad} plus ${load.extra} extra for a GPA of ${Math.max(load.cgpa ?? 0, load.lastGpa ?? 0).toFixed(2)}`
      : `the normal load for semester ${load.semester}`;
    throw new HttpError(400, `${subject} can take at most ${load.maxCourses} courses this semester (${why}).`);
  }
  if (load.probation && !load.takenCourseIds.has(section.courseId)) {
    const newCourses = current.filter((c) => !load.takenCourseIds.has(c.courseId)).length;
    if (newCourses + 1 > load.maxNewCourses) {
      throw new HttpError(
        400,
        `${section.code} would be a new course. On academic probation (CGPA below 2.00) ${subject === 'You' ? 'you' : subject} may take ` +
          `at most ${load.maxNewCourses} new courses and must retake failed courses first.`,
      );
    }
  }

  // Advisors register courses as already approved. Re-registering after a drop or rejection reuses the old row.
  const status = advisorId ? 'approved' : 'pending';
  await query(
    `UPDATE dbo.Enrollments
     SET Status = @status, LetterGrade = NULL, FinalScore = NULL, RequestedAt = SYSUTCDATETIME(),
         DecidedAt = CASE WHEN @advisorId IS NULL THEN NULL ELSE SYSUTCDATETIME() END, DecidedBy = @advisorId
     WHERE StudentId = @studentId AND SectionId = @sectionId;
     IF @@ROWCOUNT = 0
       INSERT INTO dbo.Enrollments (StudentId, SectionId, Status, DecidedAt, DecidedBy)
       VALUES (@studentId, @sectionId, @status,
               CASE WHEN @advisorId IS NULL THEN NULL ELSE SYSUTCDATETIME() END, @advisorId);`,
    { studentId, sectionId, status, advisorId },
    tx,
  );
  return section;
}

/**
 * Replaces the student's registrations for the current term with `sectionIds` in one transaction:
 * registrations that are no longer in the plan are dropped first, then new ones are added (waiting for
 * the advisor) with every rule checked against the final plan. Nothing changes if any course is refused.
 */
export async function submitPlan({ studentId, sectionIds }) {
  return withTransaction(async (tx) => {
    const term = await requireCurrentTerm(tx, studentId);
    if (!term.registrationOpen) throw new HttpError(400, 'Course registration is closed for your faculty');
    const current = await query(
      `SELECT e.EnrollmentId AS id, e.SectionId AS sectionId FROM dbo.Enrollments e
       JOIN dbo.Sections s ON s.SectionId = e.SectionId AND s.TermId = @termId
       WHERE e.StudentId = @studentId AND e.Status IN ('pending', 'approved')`,
      { studentId, termId: term.id },
      tx,
    );
    const wanted = new Set(sectionIds);
    const dropped = current.filter((e) => !wanted.has(e.sectionId));
    for (const e of dropped) {
      await query("UPDATE dbo.Enrollments SET Status = 'dropped' WHERE EnrollmentId = @id", { id: e.id }, tx);
    }
    const added = sectionIds.filter((id) => !current.some((e) => e.sectionId === id));
    for (const sectionId of added) await addEnrollment(tx, { studentId, sectionId });
    return { added: added.length, dropped: dropped.length };
  });
}

/** Drops a current-term registration. Students can only do this while registration is open. */
export async function dropEnrollment({ studentId, enrollmentId, byAdvisor = false }) {
  const term = await requireCurrentTerm(undefined, studentId);
  if (!term.registrationOpen && !byAdvisor) throw new HttpError(400, 'The add/drop period is closed');

  const [updated] = await query(
    `UPDATE e SET Status = 'dropped'
     OUTPUT INSERTED.EnrollmentId AS id
     FROM dbo.Enrollments e JOIN dbo.Sections s ON s.SectionId = e.SectionId
     WHERE e.EnrollmentId = @enrollmentId AND e.StudentId = @studentId AND s.TermId = @termId
       AND e.Status IN ('pending', 'approved')`,
    { enrollmentId, studentId, termId: term.id },
  );
  if (!updated) throw new HttpError(404, 'Registration not found');
}

/** Terms with their courses, term GPA and cumulative GPA. */
export async function loadTranscript(studentId) {
  const rows = await query(
    `SELECT t.TermId AS termId, t.Name AS term, s.SectionId AS sectionId, c.CourseId AS courseId, c.Code AS code,
            c.Title AS title, c.Credits AS credits, c.Ects AS ects, e.LetterGrade AS grade, e.FinalScore AS finalScore,
            ${CATEGORY_SQL} AS category
     FROM dbo.Enrollments e
     JOIN dbo.Sections s ON s.SectionId = e.SectionId
     JOIN dbo.Courses c ON c.CourseId = s.CourseId
     JOIN dbo.Terms t ON t.TermId = s.TermId
     ${programJoin('@studentId')}
     WHERE e.StudentId = @studentId AND e.Status = 'approved'
     ORDER BY t.StartDate, c.Code`,
    { studentId },
  );

  const terms = [];
  for (const row of rows) {
    let term = terms.at(-1);
    if (term?.id !== row.termId) terms.push((term = { id: row.termId, name: row.term, courses: [] }));
    term.courses.push(row);
  }
  for (const [index, term] of terms.entries()) {
    const soFar = terms.slice(0, index + 1).flatMap((t) => t.courses);
    term.gpa = computeGpa(term.courses);
    term.cumulativeGpa = computeGpa(latestAttempts(soFar));
  }

  const { gpa, earnedCredits, earnedEcts } = summarize(rows);
  return { terms, cumulativeGpa: gpa, earnedCredits, earnedEcts };
}

// Averages are only shown for groups of at least this many students, so no one's grades can be worked out.
const MIN_GROUP = 3;
const average = (values) =>
  values.length >= MIN_GROUP ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 100) / 100 : null;

/**
 * How the student compares with others: cumulative GPA against their program, faculty and the whole
 * university (with their rank in the program), each term's GPA against the program's average that term,
 * and every graded course's score against its section's average. Groups under MIN_GROUP students give null.
 */
export async function loadComparison(studentId) {
  const rows = await query(
    `SELECT e.StudentId AS studentId, s.SectionId AS sectionId, s.TermId AS termId, c.CourseId AS courseId,
            c.Credits AS credits, e.LetterGrade AS grade, e.FinalScore AS finalScore,
            u.DepartmentId AS programId, d.FacultyId AS facultyId
     FROM dbo.Enrollments e
     JOIN dbo.Sections s ON s.SectionId = e.SectionId
     JOIN dbo.Terms t ON t.TermId = s.TermId
     JOIN dbo.Courses c ON c.CourseId = s.CourseId
     JOIN dbo.Users u ON u.UserId = e.StudentId
     LEFT JOIN dbo.Departments d ON d.DepartmentId = u.DepartmentId
     WHERE e.Status = 'approved' AND e.LetterGrade IS NOT NULL
     ORDER BY t.StartDate`,
  );
  const [me] = await query(
    `SELECT u.DepartmentId AS programId, d.Name AS program, d.FacultyId AS facultyId, f.Name AS faculty
     FROM dbo.Users u LEFT JOIN dbo.Departments d ON d.DepartmentId = u.DepartmentId
     LEFT JOIN dbo.Faculties f ON f.FacultyId = d.FacultyId WHERE u.UserId = @studentId`,
    { studentId },
  );

  // Every student's cumulative GPA (latest attempt of each course), computed as on the transcript.
  const byStudent = new Map();
  for (const r of rows) {
    if (!byStudent.has(r.studentId)) byStudent.set(r.studentId, { programId: r.programId, facultyId: r.facultyId, rows: [] });
    byStudent.get(r.studentId).rows.push(r);
  }
  const students = [...byStudent.entries()]
    .map(([id, s]) => ({ id, ...s, gpa: computeGpa(latestAttempts(s.rows)) }))
    .filter((s) => s.gpa != null);
  const program = students.filter((s) => s.programId === me?.programId);
  const you = students.find((s) => s.id === studentId)?.gpa ?? null;
  const rank = you != null && program.length >= MIN_GROUP ? program.filter((s) => s.gpa > you).length + 1 : null;

  // Term GPAs of the program's students, per term.
  const termAverages = {};
  for (const termId of new Set(rows.filter((r) => r.studentId === studentId).map((r) => r.termId))) {
    const gpas = program
      .map((s) => computeGpa(s.rows.filter((r) => r.termId === termId)))
      .filter((g) => g != null);
    termAverages[termId] = { average: average(gpas), students: gpas.length };
  }

  // Section averages for the student's graded courses.
  const sections = {};
  for (const sectionId of new Set(rows.filter((r) => r.studentId === studentId).map((r) => r.sectionId))) {
    const scores = rows.filter((r) => r.sectionId === sectionId && r.finalScore != null).map((r) => r.finalScore);
    sections[sectionId] = { averageScore: average(scores), students: scores.length };
  }

  return {
    minGroup: MIN_GROUP,
    gpa: {
      you,
      program: { name: me?.program ?? null, average: average(program.map((s) => s.gpa)), students: program.length, rank },
      faculty: { name: me?.faculty ?? null, average: average(students.filter((s) => s.facultyId === me?.facultyId).map((s) => s.gpa)), students: students.filter((s) => s.facultyId === me?.facultyId).length },
      university: { average: average(students.map((s) => s.gpa)), students: students.length },
    },
    terms: termAverages,
    sections,
  };
}

/** The student's curriculum with the status of every course, plus elective counts. */
export async function loadProgress(studentId) {
  const [program] = await query(
    `SELECT d.DepartmentId AS id, d.Code AS code, d.Name AS name
     FROM dbo.Users u JOIN dbo.Departments d ON d.DepartmentId = u.DepartmentId WHERE u.UserId = @studentId`,
    { studentId },
  );
  if (!program) return { program: null };

  const curriculum = await query(
    `SELECT c.CourseId AS courseId, c.Code AS code, c.Title AS title, c.Credits AS credits, c.Ects AS ects,
            pc.Semester AS semester, pc.Category AS category
     FROM dbo.ProgramCourses pc JOIN dbo.Courses c ON c.CourseId = pc.CourseId
     WHERE pc.DepartmentId = @programId
     ORDER BY pc.Semester, c.Code`,
    { programId: program.id },
  );
  const requirements = await query(
    'SELECT Category AS category, Required AS required FROM dbo.ProgramRequirements WHERE DepartmentId = @programId',
    { programId: program.id },
  );

  // Every registration, oldest first, so later attempts override earlier ones.
  const attempts = await query(
    `SELECT c.CourseId AS courseId, c.Code AS code, c.Title AS title, c.Credits AS credits, c.Ects AS ects,
            e.Status AS status, e.LetterGrade AS grade, t.Name AS term, t.IsCurrent AS isCurrent
     FROM dbo.Enrollments e
     JOIN dbo.Sections s ON s.SectionId = e.SectionId
     JOIN dbo.Courses c ON c.CourseId = s.CourseId
     JOIN dbo.Terms t ON t.TermId = s.TermId
     WHERE e.StudentId = @studentId AND e.Status IN ('pending', 'approved')
     ORDER BY t.StartDate`,
    { studentId },
  );

  const statusOf = (courseId) => {
    const mine = attempts.filter((a) => a.courseId === courseId);
    const passed = mine.find((a) => PASSING_GRADES.includes(a.grade));
    if (passed) return { status: 'passed', grade: passed.grade, term: passed.term };
    const current = mine.find((a) => a.isCurrent && !a.grade);
    if (current) return { status: current.status === 'pending' ? 'pending' : 'in-progress', term: current.term };
    const last = mine.at(-1);
    if (last?.grade) return { status: 'failed', grade: last.grade, term: last.term };
    return { status: 'not-taken' };
  };

  const inCurriculum = new Map(curriculum.map((c) => [c.courseId, c]));
  const required = curriculum
    .filter((c) => ['UC', 'FC', 'AC'].includes(c.category))
    .map((c) => ({ ...c, ...statusOf(c.courseId) }));

  // Electives: AE/FE come from the curriculum, anything else the student took counts as UE.
  const electives = { AE: [], FE: [], UE: [] };
  for (const courseId of [...new Set(attempts.map((a) => a.courseId))]) {
    const listed = inCurriculum.get(courseId);
    const category = listed ? listed.category : 'UE';
    if (!(category in electives)) continue;
    const course = listed ?? attempts.find((a) => a.courseId === courseId);
    electives[category].push({
      courseId,
      code: course.code,
      title: course.title,
      credits: course.credits,
      ects: course.ects,
      ...statusOf(courseId),
    });
  }

  return {
    program,
    semesters: [...new Set(required.map((c) => c.semester))]
      .sort((a, b) => a - b)
      .map((semester) => ({ semester, courses: required.filter((c) => c.semester === semester) })),
    electives: ['AE', 'FE', 'UE'].map((category) => ({
      category,
      required: requirements.find((r) => r.category === category)?.required ?? 0,
      courses: electives[category],
      options: category === 'UE' ? null : curriculum.filter((c) => c.category === category).length,
    })),
  };
}
