// Fictional "bot" students that fill the portal with realistic data: they follow their program's
// curriculum, have graded past terms (including some failed courses), register for the current term
// within the normal rules (prerequisites, clashes, seat limits, course load) and some wait for advisor
// approval. Each faculty also gets one named demo student, shown on the login page.
// They are not demo accounts, so they don't appear on the login page; find them through the
// admin's Users page or an advisor's My Students. Same password as the demo accounts.
import { query } from '../src/db.js';
import { courseLoadFor } from '../src/lib/registration.js';

const FIRST_NAMES = [
  'Ahmet', 'Ayşe', 'Mehmet', 'Fatma', 'Mustafa', 'Emine', 'Yusuf', 'Zehra', 'Hüseyin', 'Merve', 'İbrahim', 'Büşra',
  'Ömer', 'Esra', 'Hasan', 'Gizem', 'Barış', 'İrem', 'Cem', 'Damla', 'Efe', 'Nisa', 'Kaan', 'Ceren', 'Arda',
  'Melis', 'Mert', 'Sude', 'Oğuz', 'Tuğçe', 'Chinedu', 'Amara', 'Tunde', 'Ngozi', 'Kwame', 'Fatima', 'Reza',
  'Shirin', 'Omar', 'Layla', 'Bilal', 'Ayesha', 'Tariq', 'Nour', 'Daniyar', 'Aigerim', 'Ivan', 'Olena', 'Samuel', 'Grace',
];
const LAST_NAMES = [
  'Yılmaz', 'Kaya', 'Demir', 'Şahin', 'Çelik', 'Yıldız', 'Öztürk', 'Aydın', 'Özdemir', 'Arslan', 'Doğan', 'Kılıç',
  'Aslan', 'Çetin', 'Kara', 'Koç', 'Kurt', 'Özkan', 'Şimşek', 'Polat', 'Erdoğan', 'Güneş', 'Aktaş', 'Uçar', 'Okafor',
  'Adeyemi', 'Mensah', 'Hosseini', 'Rahimi', 'Khan', 'Malik', 'Haddad', 'Nurlanov', 'Kovalenko', 'Mwangi', 'Banda',
];
const ASCII = { ç: 'c', ğ: 'g', ı: 'i', İ: 'i', ö: 'o', ş: 's', ü: 'u', Ç: 'c', Ğ: 'g', Ö: 'o', Ş: 's', Ü: 'u' };
const emailPart = (name) => [...name].map((ch) => ASCII[ch] ?? ch).join('').toLowerCase().replace(/[^a-z]/g, '');

/** Small seeded random generator, so every reset creates the same bots. */
function randomFrom(seed) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    pick: (list) => list[Math.floor(next() * list.length)],
    chance: (p) => next() < p,
  };
}


const overlaps = (a, b) => a[0] === b[0] && a[1] < b[2] && b[1] < a[2];
const clamp = (n) => Math.max(0, Math.min(100, Math.round(n)));
const PASS_SCORE = 50; // D or better; D- and F must be retaken (regulation, article 10)

// Engineering bots per program (hand-written timetable); every other program with a curriculum gets
// BOTS_PER_PROGRAM. Half enter in 2025 (third semester now, with two graded terms), half in 2026.
const ENGINEERING = { CMPE: 10, SFWE: 6, ELEE: 6, CVLE: 5, AINE: 5 };
const BOTS_PER_PROGRAM = 4;
const PER_FACULTY_WITHOUT_CURRICULUM = 2;
// Current sections that are left alone so they keep showing their special case (a nearly full section).
const SKIP_SECTIONS = ['CMPE216b'];
// Demo students described in detail, by faculty code; other faculties' demo students are generated.
const DEMO_STUDENTS = {
  EDU: {
    name: ['Nazlı', 'Çiftçigil'],
    program: 'ELT',
    // Every first-year course passed, for a cumulative GPA of 3.58 (A 93, A- 87, B+ 82, B 77).
    scores: {
      ELTE101: 93, ELTE103: 87, ELTE105: 82, ELTE107: 77, EDUC151: 87, TUOG101: 87, TARH101: 93,
      ELTE102: 87, ELTE104: 82, ELTE106: 87, TUOG102: 93, TARH102: 77, ITEC100: 82, PSYC231: 87,
    },
    pastUniversityElectives: ['PSYC231'], // Spring 2026
    // Second year, first semester: the four required courses, German-I (university elective) and
    // Cooperative Education (faculty elective), all approved.
    current: ['ELTE201', 'ELTE203', 'ELTE205', 'EDUC251', 'GERM101', 'EDUC383'],
  },
};
const DEMO_NAMES = [
  ['Elif', 'Aydın'], ['Burak', 'Şen'], ['Deniz', 'Kaplan'], ['Selin', 'Uysal'], ['Emre', 'Güler'], ['Aylin', 'Tekin'],
  ['Mert', 'Bozkurt'], ['Ece', 'Korkmaz'], ['Kerem', 'Eren'], ['Defne', 'Yavuz'], ['Onur', 'Zengin'], ['İpek', 'Doğan'],
  ['Arda', 'Çetin'], ['Lara', 'Aksoy'],
];

/**
 * ctx: {
 *   insert, enroll(studentId, sectionId, status, { target, scores, decidedBy }), passwordHash,
 *   engineeringAdvisor, facultyAdvisors: { facultyId: userId }, facultySlugs: { facultyId: 'law' },
 *   past: { code: sectionId } and current: { key: sectionId } (Engineering), meta: { sectionId: { code, capacity, meetings } },
 *   programSections: { programs, past: { program: { semester: { code: sectionId } } }, current: { program: [sectionId] } },
 *   gradedParts: { code: n }, attendanceSessions: { code: [[weekday, type], ...] }, firstMeeting
 * }
 */
export async function seedBotStudents(ctx) {
  const rnd = randomFrom(20261030);
  const { insert, enroll, meta } = ctx;

  const departments = await query(
    `SELECT d.DepartmentId AS id, d.Code AS code, d.FacultyId AS facultyId, f.Code AS faculty
     FROM dbo.Departments d LEFT JOIN dbo.Faculties f ON f.FacultyId = d.FacultyId ORDER BY d.Code`,
  );
  const deptByCode = Object.fromEntries(departments.map((d) => [d.code, d]));
  const curriculum = await query(
    `SELECT d.Code AS program, c.Code AS code, pc.Semester AS semester
     FROM dbo.ProgramCourses pc JOIN dbo.Departments d ON d.DepartmentId = pc.DepartmentId
     JOIN dbo.Courses c ON c.CourseId = pc.CourseId`,
  );
  const prerequisites = await query(
    `SELECT c.Code AS code, p.Code AS prerequisite FROM dbo.CoursePrerequisites cp
     JOIN dbo.Courses c ON c.CourseId = cp.CourseId JOIN dbo.Courses p ON p.CourseId = cp.PrerequisiteId`,
  );
  const courseIds = Object.fromEntries((await query('SELECT Code AS code, CourseId AS id FROM dbo.Courses')).map((c) => [c.code, c.id]));
  const prereqsOf = (code) => prerequisites.filter((p) => p.code === code).map((p) => p.prerequisite);
  const usedEmails = new Set((await query('SELECT Email AS email FROM dbo.Users')).map((u) => u.email.toLowerCase()));
  const seats = Object.fromEntries(
    (await query("SELECT SectionId AS id, COUNT(*) AS taken FROM dbo.Enrollments WHERE Status IN ('pending', 'approved') GROUP BY SectionId")).map(
      (r) => [r.id, r.taken],
    ),
  );
  const generated = new Set([...Object.values(ctx.programSections.current).flat(), ...ctx.programSections.universityElectives]);
  const universityElectives = new Set(
    (await query('SELECT c.Code AS code FROM dbo.UniversityElectives ue JOIN dbo.Courses c ON c.CourseId = ue.CourseId')).map((r) => r.code),
  );

  let sequence = 100;
  const usedNames = new Set();
  async function createStudent(department, entryYear, advisorId, demo = null) {
    let [first, last] = demo?.name ?? [];
    while (!demo && (!first || usedNames.has(first + last))) {
      first = rnd.pick(FIRST_NAMES);
      last = rnd.pick(LAST_NAMES);
    }
    usedNames.add(first + last);

    let email = demo?.email ?? `${emailPart(first)}.${emailPart(last)}@final.edu.tr`;
    for (let n = 2; usedEmails.has(email); n++) email = `${emailPart(first)}.${emailPart(last)}${n}@final.edu.tr`;
    usedEmails.add(email);

    const id = await insert(
      'Users',
      { Email: email, PasswordHash: ctx.passwordHash, FirstName: first, LastName: last, Role: 'student', DepartmentId: department.id, FacultyId: department.facultyId, IsDemo: Boolean(demo) },
      'UserId',
    );
    const StudentNumber = `${String(entryYear).slice(2)}${String(department.facultyId).padStart(2, '0')}${String(department.id).padStart(2, '0')}${String(sequence++).padStart(4, '0')}`;
    await insert('Students', { UserId: id, StudentNumber, AdvisorId: advisorId, EnrollmentYear: entryYear });
    return id;
  }

  // Where a program's sections live: Engineering's hand-written timetable or the generated one.
  const engineering = (program) => program in ENGINEERING;
  const pastSection = (program, semester, code) =>
    engineering(program) ? ctx.past[code] : ctx.programSections.past[program]?.[semester]?.[code];
  const currentSections = (program) => [
    ...new Set([
      ...(engineering(program)
        ? Object.entries(ctx.current).filter(([key]) => !SKIP_SECTIONS.includes(key)).map(([, id]) => id)
        : (ctx.programSections.current[program] ?? [])),
      ...ctx.programSections.universityElectives,
    ]),
  ];

  /**
   * Picks this term's sections for a student, obeying the registration rules: prerequisites, clashes,
   * seats and the regulation's course load (`load` from courseLoadFor, the same check the server runs).
   */
  function chooseSections({ program, semester, passed, failed, count, load, candidates, extraCodes = [] }) {
    const semesterOf = (code) => curriculum.find((c) => c.program === program && c.code === code)?.semester;
    const inCurriculum = (code) => curriculum.some((c) => c.program === program && c.code === code);
    // Students may only take their own curriculum's courses and the university electives
    // (a program without a curriculum in the portal may take anything).
    const priority = (code) =>
      failed.has(code)
        ? 0
        : semesterOf(code) === semester
          ? 1
          : semesterOf(code) != null && semesterOf(code) < semester
            ? 2
            : inCurriculum(code) || extraCodes.includes(code)
              ? 3 // an elective from the program's pool
              : universityElectives.has(code)
                ? 4
                : program === null
                  ? 5
                  : 9;
    const options = candidates
      .map((id) => ({ id, ...meta[id], shuffle: rnd.next() }))
      .filter((s) => priority(s.code) < 9)
      .sort((a, b) => priority(a.code) - priority(b.code) || a.shuffle - b.shuffle);

    const chosen = [];
    const isNew = (s) => !load.takenCourseIds.has(courseIds[s.code]);
    for (const s of options) {
      if (chosen.length >= Math.min(count, load.maxCourses)) break;
      if (passed.has(s.code) || chosen.some((c) => c.code === s.code)) continue;
      if (prereqsOf(s.code).some((p) => !passed.has(p))) continue;
      if (chosen.some((c) => c.meetings.some((m) => s.meetings.some((n) => overlaps(m, n))))) continue;
      if ((seats[s.id] ?? 0) >= s.capacity) continue;
      if (load.probation && isNew(s) && chosen.filter(isNew).length >= load.maxNewCourses) continue;
      chosen.push(s);
      seats[s.id] = (seats[s.id] ?? 0) + 1;
    }
    return chosen;
  }

  // Sessions attendance was taken for: hand-picked for Engineering, the first lecture and lab of the week otherwise.
  const sessionsOf = (s) => {
    if (!generated.has(s.id)) return ctx.attendanceSessions[s.code] ?? [];
    return ['lecture', 'lab'].map((type) => s.meetings.find((m) => m[3] === type)).filter(Boolean).map((m) => [m[0], m[3]]);
  };
  const gradedPartsOf = (s) => (generated.has(s.id) ? s.id % 3 : (ctx.gradedParts[s.code] ?? 0));

  /** Registers the chosen sections; approved ones get this term's graded parts and attendance. */
  async function registerCurrent(studentId, sections, { pendingFrom, advisorId, ability, diligence }) {
    for (const [i, s] of sections.entries()) {
      const status = i >= pendingFrom ? 'pending' : 'approved';
      const graded = status === 'approved' ? gradedPartsOf(s) : 0;
      const scores = Array.from({ length: graded }, () => clamp(ability + rnd.int(-15, 12)));
      await enroll(studentId, s.id, status, { scores, decidedBy: advisorId });

      if (status !== 'approved') continue;
      for (const [day, Type] of sessionsOf(s)) {
        for (let week = 0; week < 6; week++) {
          const date = new Date(ctx.firstMeeting[day] + 'T00:00:00Z');
          date.setUTCDate(date.getUTCDate() + week * 7);
          const roll = rnd.next();
          const Status = roll < diligence ? 'present' : roll < diligence + (1 - diligence) / 3 ? 'excused' : 'absent';
          await insert('Attendance', { SectionId: s.id, StudentId: studentId, SessionDate: date.toISOString().slice(0, 10), Type, Status });
        }
      }
    }
  }

  // How a student's registrations stand: everything approved, the whole semester waiting, or the last few waiting.
  const pendingFrom = (count) => (rnd.chance(0.3) ? 0 : rnd.chance(0.25) ? Math.max(0, count - rnd.int(1, 2)) : count);

  /** One student of a program with a curriculum: graded past terms (2025 entrants) and this term's registrations. */
  async function programStudent(program, entryYear, advisorId, demo = null) {
    const id = await createStudent(deptByCode[program], entryYear, advisorId, demo);
    const ability = demo ? 78 : Math.max(40, Math.min(96, 72 + rnd.int(-22, 22)));
    const diligence = demo ? 0.9 : 0.65 + rnd.next() * 0.33;
    const passed = new Set();
    const failed = new Set();
    if (entryYear === 2025) {
      for (const semester of [1, 2]) {
        for (const { code } of curriculum.filter((c) => c.program === program && c.semester === semester)) {
          const sectionId = pastSection(program, semester, code);
          if (!sectionId || prereqsOf(code).some((p) => !passed.has(p))) continue; // e.g. failed Calculus-I, so no Calculus-II
          const target = demo?.scores?.[code] ?? clamp(ability + rnd.int(-18, 14));
          await enroll(id, sectionId, 'approved', { target, decidedBy: advisorId });
          if (target >= PASS_SCORE) {
            passed.add(code);
            failed.delete(code);
          } else failed.add(code);
        }
      }
      for (const code of demo?.pastUniversityElectives ?? []) {
        await enroll(id, ctx.programSections.pastUniversityElectives[code], 'approved', { target: demo.scores[code], decidedBy: advisorId });
        passed.add(code);
      }
    }
    const load = await courseLoadFor(id);
    if (demo?.current) {
      // A described demo student takes exactly these courses, all approved.
      const offered = currentSections(program).map((sectionId) => ({ id: sectionId, ...meta[sectionId] }));
      const sections = demo.current.map((code) => offered.find((s) => s.code === code)).filter(Boolean);
      sections.forEach((s) => (seats[s.id] = (seats[s.id] ?? 0) + 1));
      await registerCurrent(id, sections, { pendingFrom: sections.length, advisorId, ability, diligence });
      return;
    }
    const sections = chooseSections({
      program,
      semester: load.semester,
      passed,
      failed,
      count: demo ? load.normalLoad : rnd.int(4, 7),
      load,
      candidates: currentSections(program),
    });
    await registerCurrent(id, sections, {
      pendingFrom: demo ? sections.length - 2 : pendingFrom(sections.length),
      advisorId,
      ability,
      diligence,
    });
  }

  let created = 0;
  for (const [program, total] of Object.entries(ENGINEERING)) {
    for (let n = 0; n < total; n++) {
      await programStudent(program, n % 2 === 0 ? 2025 : 2026, ctx.engineeringAdvisor);
      created++;
    }
  }

  // Every other faculty: a named demo student (shown on the login page) and bots in each program with a curriculum.
  for (const [facultyId, advisorId] of Object.entries(ctx.facultyAdvisors)) {
    const own = departments.filter((d) => d.facultyId === Number(facultyId));
    if (!own.length) continue;
    const programs = own.map((d) => d.code).filter((code) => ctx.programSections.programs.includes(code));
    const slug = ctx.facultySlugs[facultyId];
    const described = DEMO_STUDENTS[own[0].faculty];
    const demo = { email: `student.${slug}@final.edu.tr`, name: DEMO_NAMES[created % DEMO_NAMES.length], ...described };
    if (programs.length) {
      await programStudent(described?.program ?? programs[0], 2025, advisorId, demo);
      created++;
      for (const program of programs) {
        for (let n = 0; n < BOTS_PER_PROGRAM; n++) {
          await programStudent(program, n % 2 === 0 ? 2025 : 2026, advisorId);
          created++;
        }
      }
      continue;
    }
    // No curriculum in the portal yet (e.g. Justice): first-years taking university-wide courses.
    for (let n = 0; n <= PER_FACULTY_WITHOUT_CURRICULUM; n++) {
      const id = await createStudent(own[n % own.length], 2026, advisorId, n === 0 ? demo : null);
      const load = await courseLoadFor(id);
      const sections = chooseSections({
        program: null,
        semester: 1,
        passed: new Set(),
        failed: new Set(),
        count: rnd.int(2, 3),
        load,
        candidates: currentSections('CMPE'),
        extraCodes: ['ENGL121', 'TUOG101', 'TARH102'],
      });
      await registerCurrent(id, sections, { pendingFrom: rnd.chance(0.6) ? 0 : sections.length, advisorId, ability: 70, diligence: 0.9 });
      created++;
    }
  }
  return created;
}
