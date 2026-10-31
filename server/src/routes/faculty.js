import { Router } from 'express';
import { query, withTransaction } from '../db.js';
import { ALL_GRADES, attachMeetings, attendanceParts, letterFor, summarizeAttendance, weightedTotal } from '../lib/academics.js';
import { HttpError, isIsoDate, parseId, requireRole, requireText } from '../lib/http.js';

const router = Router();
router.use(requireRole('faculty', 'admin'));

const ATTENDANCE_STATUSES = ['present', 'absent', 'excused'];

/** Loads a section and checks that the signed-in user teaches it (admins may open any section). */
async function loadOwnSection(req) {
  const sectionId = parseId(req.params.id);
  const [section] = await query(
    `SELECT s.SectionId AS id, c.Code AS code, c.Title AS title, c.Credits AS credits, c.Ects AS ects,
            c.Kind AS kind,
            s.SectionNumber AS sectionNumber, s.Capacity AS capacity, s.Room AS room,
            s.InstructorId AS instructorId, t.Name AS term, t.IsCurrent AS isCurrent,
            CONVERT(char(10), t.StartDate, 23) AS termStart, CONVERT(char(10), t.EndDate, 23) AS termEnd,
            (SELECT COUNT(*) FROM dbo.Enrollments e
             WHERE e.SectionId = s.SectionId AND e.Status IN ('pending', 'approved')) AS enrolled
     FROM dbo.Sections s
     JOIN dbo.Courses c ON c.CourseId = s.CourseId
     JOIN dbo.Terms t ON t.TermId = s.TermId
     WHERE s.SectionId = @sectionId`,
    { sectionId },
  );
  if (!section) throw new HttpError(404, 'Section not found');
  if (req.user.role !== 'admin' && section.instructorId !== req.user.id) {
    throw new HttpError(403, 'You do not teach this section');
  }
  return section;
}

router.get('/sections', async (req, res) => {
  const sections = await query(
    `SELECT s.SectionId AS id, c.Code AS code, c.Title AS title, c.Kind AS kind, s.SectionNumber AS sectionNumber,
            s.Capacity AS capacity, s.Room AS room, t.Name AS term, t.IsCurrent AS isCurrent,
            (SELECT COUNT(*) FROM dbo.Enrollments e WHERE e.SectionId = s.SectionId AND e.Status = 'approved') AS enrolled,
            (SELECT COUNT(*) FROM dbo.Enrollments e WHERE e.SectionId = s.SectionId AND e.Status = 'pending') AS pending
     FROM dbo.Sections s
     JOIN dbo.Courses c ON c.CourseId = s.CourseId
     JOIN dbo.Terms t ON t.TermId = s.TermId
     WHERE s.InstructorId = @userId
     ORDER BY t.StartDate DESC, c.Code, s.SectionNumber`,
    { userId: req.user.id },
  );
  res.json(await attachMeetings(sections));
});

router.get('/sections/:id', async (req, res) => {
  const section = await loadOwnSection(req);
  const roster = await query(
    `SELECT e.EnrollmentId AS enrollmentId, st.UserId AS studentId, st.StudentNumber AS studentNumber,
            u.FirstName + ' ' + u.LastName AS name, u.Email AS email, e.LetterGrade AS grade,
            e.FinalScore AS finalScore
     FROM dbo.Enrollments e
     JOIN dbo.Students st ON st.UserId = e.StudentId
     JOIN dbo.Users u ON u.UserId = st.UserId
     WHERE e.SectionId = @sectionId AND e.Status = 'approved'
     ORDER BY u.LastName, u.FirstName`,
    { sectionId: section.id },
  );

  const assessments = await loadAssessments(section.id);
  const scores = await query(
    `SELECT sc.AssessmentId AS assessmentId, sc.StudentId AS studentId, sc.Score AS score
     FROM dbo.AssessmentScores sc JOIN dbo.Assessments a ON a.AssessmentId = sc.AssessmentId
     WHERE a.SectionId = @sectionId`,
    { sectionId: section.id },
  );
  const attendance = await query(
    'SELECT StudentId AS studentId, Type AS type, Status AS status FROM dbo.Attendance WHERE SectionId = @sectionId',
    { sectionId: section.id },
  );
  for (const student of roster) {
    student.scores = Object.fromEntries(
      scores.filter((s) => s.studentId === student.studentId).map((s) => [s.assessmentId, s.score]),
    );
    student.attendance = summarizeAttendance(section.kind, attendance.filter((a) => a.studentId === student.studentId));
  }

  section.attendanceParts = attendanceParts(section.kind);
  // Sessions attendance has been taken for, with how many students were marked.
  section.sessionsTaken = await query(
    `SELECT CONVERT(char(10), SessionDate, 23) AS date, Type AS type, COUNT(*) AS marked
     FROM dbo.Attendance WHERE SectionId = @sectionId GROUP BY SessionDate, Type`,
    { sectionId: section.id },
  );
  const [withMeetings] = await attachMeetings([section]);
  res.json({ section: withMeetings, assessments, roster });
});

// ---- Gradebook: assessments, scores and final letter grades ----

const loadAssessments = (sectionId, executor) =>
  query(
    `SELECT AssessmentId AS id, Name AS name, Weight AS weight, SortOrder AS sortOrder
     FROM dbo.Assessments WHERE SectionId = @sectionId ORDER BY SortOrder, AssessmentId`,
    { sectionId },
    executor,
  );

function parseAssessment(body) {
  const name = requireText(body?.name, 'Name', 50);
  const weight = Math.round(Number(body?.weight) * 100) / 100;
  if (!(weight > 0 && weight <= 100)) throw new HttpError(400, 'Weight must be between 0 and 100 percent');
  return { name, weight };
}

/** Refuses a change that would push the section's weights above 100%. */
async function assertWeightFits(sectionId, weight, excludeId, tx) {
  const [{ used }] = await query(
    `SELECT ISNULL(SUM(Weight), 0) AS used FROM dbo.Assessments
     WHERE SectionId = @sectionId AND AssessmentId <> @excludeId`,
    { sectionId, excludeId: excludeId ?? 0 },
    tx,
  );
  if (used + weight > 100.001) {
    throw new HttpError(400, `Weights would total ${used + weight}%. Only ${100 - used}% is left.`);
  }
}

router.post('/sections/:id/assessments', async (req, res) => {
  const section = await loadOwnSection(req);
  const { name, weight } = parseAssessment(req.body);
  const id = await withTransaction(async (tx) => {
    await assertWeightFits(section.id, weight, null, tx);
    const [{ id }] = await query(
      `INSERT INTO dbo.Assessments (SectionId, Name, Weight, SortOrder)
       OUTPUT INSERTED.AssessmentId AS id
       SELECT @sectionId, @name, @weight, ISNULL(MAX(SortOrder), 0) + 1 FROM dbo.Assessments WHERE SectionId = @sectionId`,
      { sectionId: section.id, name, weight },
      tx,
    );
    return id;
  });
  res.status(201).json({ id });
});

router.put('/sections/:id/assessments/:assessmentId', async (req, res) => {
  const section = await loadOwnSection(req);
  const assessmentId = parseId(req.params.assessmentId);
  const { name, weight } = parseAssessment(req.body);
  await withTransaction(async (tx) => {
    await assertWeightFits(section.id, weight, assessmentId, tx);
    const [updated] = await query(
      `UPDATE dbo.Assessments SET Name = @name, Weight = @weight
       OUTPUT INSERTED.AssessmentId AS id
       WHERE AssessmentId = @assessmentId AND SectionId = @sectionId`,
      { name, weight, assessmentId, sectionId: section.id },
      tx,
    );
    if (!updated) throw new HttpError(404, 'Assessment not found');
  });
  res.json({ ok: true });
});

router.delete('/sections/:id/assessments/:assessmentId', async (req, res) => {
  const section = await loadOwnSection(req);
  const [deleted] = await query(
    `DELETE FROM dbo.Assessments OUTPUT DELETED.AssessmentId AS id
     WHERE AssessmentId = @assessmentId AND SectionId = @sectionId`,
    { assessmentId: parseId(req.params.assessmentId), sectionId: section.id },
  );
  if (!deleted) throw new HttpError(404, 'Assessment not found');
  res.json({ ok: true });
});

// Body: { scores: [{ assessmentId, studentId, score }] } — score null removes it.
router.put('/sections/:id/scores', async (req, res) => {
  const section = await loadOwnSection(req);
  const scores = req.body?.scores;
  if (!Array.isArray(scores)) throw new HttpError(400, 'scores must be a list');

  const assessmentIds = new Set((await loadAssessments(section.id)).map((a) => a.id));
  const studentIds = new Set(
    (
      await query("SELECT StudentId AS id FROM dbo.Enrollments WHERE SectionId = @sectionId AND Status = 'approved'", {
        sectionId: section.id,
      })
    ).map((r) => r.id),
  );

  await withTransaction(async (tx) => {
    for (const entry of scores) {
      const assessmentId = parseId(entry.assessmentId);
      const studentId = parseId(entry.studentId);
      if (!assessmentIds.has(assessmentId) || !studentIds.has(studentId)) {
        throw new HttpError(400, 'A score refers to an assessment or student outside this section');
      }
      if (entry.score === null || entry.score === '') {
        await query(
          'DELETE FROM dbo.AssessmentScores WHERE AssessmentId = @assessmentId AND StudentId = @studentId',
          { assessmentId, studentId },
          tx,
        );
        continue;
      }
      const score = Number(entry.score);
      if (!(score >= 0 && score <= 100)) throw new HttpError(400, 'Scores must be between 0 and 100');
      await query(
        `MERGE dbo.AssessmentScores AS target
         USING (SELECT @assessmentId AS AssessmentId, @studentId AS StudentId) AS src
           ON target.AssessmentId = src.AssessmentId AND target.StudentId = src.StudentId
         WHEN MATCHED THEN UPDATE SET Score = @score
         WHEN NOT MATCHED THEN INSERT (AssessmentId, StudentId, Score) VALUES (@assessmentId, @studentId, @score);`,
        { assessmentId, studentId, score: Math.round(score * 100) / 100 },
        tx,
      );
    }
  });
  res.json({ ok: true });
});

// Calculates every student's weighted total and stores the matching letter grade.
// Body: { overrides: [{ enrollmentId, grade }] } — a hand-picked grade (e.g. I or W) instead of the calculated one.
router.post('/sections/:id/publish', async (req, res) => {
  const section = await loadOwnSection(req);
  const overrides = new Map();
  for (const o of req.body?.overrides ?? []) {
    if (!ALL_GRADES.includes(o.grade)) throw new HttpError(400, `Invalid grade: ${o.grade}`);
    overrides.set(parseId(o.enrollmentId), o.grade);
  }

  const published = await withTransaction(async (tx) => {
    const assessments = await loadAssessments(section.id, tx);
    const weightSum = assessments.reduce((sum, a) => sum + a.weight, 0);
    const complete = Math.abs(weightSum - 100) < 0.001;

    const students = await query(
      "SELECT EnrollmentId AS enrollmentId, StudentId AS studentId FROM dbo.Enrollments WHERE SectionId = @sectionId AND Status = 'approved'",
      { sectionId: section.id },
      tx,
    );
    const scores = await query(
      `SELECT sc.AssessmentId AS assessmentId, sc.StudentId AS studentId, sc.Score AS score
       FROM dbo.AssessmentScores sc JOIN dbo.Assessments a ON a.AssessmentId = sc.AssessmentId
       WHERE a.SectionId = @sectionId`,
      { sectionId: section.id },
      tx,
    );

    for (const { enrollmentId, studentId } of students) {
      const own = Object.fromEntries(scores.filter((s) => s.studentId === studentId).map((s) => [s.assessmentId, s.score]));
      const total = complete ? weightedTotal(assessments, own) : null;
      const grade = overrides.get(enrollmentId) ?? (complete ? letterFor(total) : null);
      if (!grade) {
        throw new HttpError(400, `Assessment weights add up to ${weightSum}%. They must total 100% before grades can be calculated.`);
      }
      await query(
        'UPDATE dbo.Enrollments SET LetterGrade = @grade, FinalScore = @total WHERE EnrollmentId = @enrollmentId',
        { grade, total, enrollmentId },
        tx,
      );
    }
    return students.length;
  });
  res.json({ published });
});

router.patch('/sections/:id', async (req, res) => {
  const section = await loadOwnSection(req);
  const capacity = Number(req.body?.capacity);
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 500) {
    throw new HttpError(400, 'Capacity must be a whole number between 1 and 500');
  }
  if (capacity < section.enrolled) {
    throw new HttpError(400, `Capacity cannot be lower than the ${section.enrolled} students already registered`);
  }
  await query('UPDATE dbo.Sections SET Capacity = @capacity WHERE SectionId = @id', { capacity, id: section.id });
  res.json({ ok: true });
});

/** The session type an attendance request is about; it must be one the course has. */
function sessionType(section, value) {
  const type = value ?? 'lecture';
  if (!attendanceParts(section.kind).includes(type)) {
    throw new HttpError(400, `${section.code} has no ${type} sessions`);
  }
  return type;
}

/**
 * Attendance is taken for the section's own classes only: the date must be a weekday on which the
 * timetable has a meeting of that type, inside the term, and not in the future.
 */
async function assertClassDay(section, date, type) {
  if (date < section.termStart || date > section.termEnd) {
    throw new HttpError(400, `${date} is outside ${section.term} (${section.termStart} to ${section.termEnd})`);
  }
  if (date > new Date().toLocaleDateString('en-CA')) {
    throw new HttpError(400, 'Attendance can only be taken for classes that have already started');
  }
  const weekday = ((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7) + 1; // 1 = Monday
  const [{ meetings }] = await attachMeetings([{ id: section.id }]);
  if (!meetings.some((m) => m.day === weekday && m.type === type)) {
    throw new HttpError(400, `${section.code} has no ${type} on that day`);
  }
}

// One session's sheet: ?date=YYYY-MM-DD&type=lecture|lab (hybrid courses take both, separately).
router.get('/sections/:id/attendance', async (req, res) => {
  const section = await loadOwnSection(req);
  const date = req.query.date;
  if (!isIsoDate(date)) throw new HttpError(400, 'A valid date (YYYY-MM-DD) is required');
  const type = sessionType(section, req.query.type);

  const records = await query(
    `SELECT st.UserId AS studentId, st.StudentNumber AS studentNumber,
            u.FirstName + ' ' + u.LastName AS name, a.Status AS status
     FROM dbo.Enrollments e
     JOIN dbo.Students st ON st.UserId = e.StudentId
     JOIN dbo.Users u ON u.UserId = st.UserId
     LEFT JOIN dbo.Attendance a ON a.SectionId = e.SectionId AND a.StudentId = e.StudentId
       AND a.SessionDate = @date AND a.Type = @type
     WHERE e.SectionId = @sectionId AND e.Status = 'approved'
     ORDER BY u.LastName, u.FirstName`,
    { sectionId: section.id, date, type },
  );
  res.json(records);
});

router.put('/sections/:id/attendance', async (req, res) => {
  const section = await loadOwnSection(req);
  const { date, records } = req.body ?? {};
  if (!isIsoDate(date)) throw new HttpError(400, 'A valid date (YYYY-MM-DD) is required');
  const type = sessionType(section, req.body.type);
  if (!Array.isArray(records)) throw new HttpError(400, 'records must be a list');
  await assertClassDay(section, date, type);

  await withTransaction(async (tx) => {
    for (const { studentId, status } of records) {
      if (!ATTENDANCE_STATUSES.includes(status)) throw new HttpError(400, `Invalid attendance status: ${status}`);
      await query(
        `MERGE dbo.Attendance AS target
         USING (SELECT e.SectionId, e.StudentId FROM dbo.Enrollments e
                WHERE e.SectionId = @sectionId AND e.StudentId = @studentId AND e.Status = 'approved') AS src
           ON target.SectionId = src.SectionId AND target.StudentId = src.StudentId
              AND target.SessionDate = @date AND target.Type = @type
         WHEN MATCHED THEN UPDATE SET Status = @status
         WHEN NOT MATCHED THEN INSERT (SectionId, StudentId, SessionDate, Type, Status)
           VALUES (src.SectionId, src.StudentId, @date, @type, @status);`,
        { sectionId: section.id, studentId: parseId(studentId), date, type, status },
        tx,
      );
    }
  });
  res.json({ ok: true });
});

export default router;
