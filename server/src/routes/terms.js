// Terms: everyone who plans sections sees them; deans (and admins) create terms and choose the current one.
// A term is university-wide, so making one current switches it for every faculty.
import { Router } from 'express';
import { query, withTransaction } from '../db.js';
import { REGISTRATION_OPEN_SQL } from '../lib/academics.js';
import { HttpError, isIsoDate, parseId, requireRole, requireText } from '../lib/http.js';

const router = Router();


router.get('/', requireRole('coordinator', 'dean', 'admin'), async (req, res) => {
  const terms = await query(
    `SELECT t.TermId AS id, t.Name AS name, CONVERT(char(10), t.StartDate, 23) AS startDate,
            CONVERT(char(10), t.EndDate, 23) AS endDate, t.IsCurrent AS isCurrent,
            ${REGISTRATION_OPEN_SQL} AS registrationOpen,
            (SELECT COUNT(*) FROM dbo.Sections s WHERE s.TermId = t.TermId) AS sections
     FROM dbo.Terms t ORDER BY t.StartDate DESC`,
    { userId: req.user.id },
  );
  res.json(terms);
});

function parseTerm(body) {
  const name = requireText(body?.name, 'Term name', 30);
  const { startDate, endDate } = body;
  if (!isIsoDate(startDate) || !isIsoDate(endDate)) throw new HttpError(400, 'Start and end dates are required');
  if (endDate <= startDate) throw new HttpError(400, 'The term must end after it starts');
  return { name, startDate, endDate };
}

router.post('/', requireRole('dean', 'admin'), async (req, res) => {
  const { name, startDate, endDate } = parseTerm(req.body);
  const [{ id }] = await query(
    `INSERT INTO dbo.Terms (Name, StartDate, EndDate) OUTPUT INSERTED.TermId AS id
     VALUES (@name, @startDate, @endDate)`,
    { name, startDate, endDate },
  );
  res.status(201).json({ id });
});

// Renames a term or moves its dates. Attendance already taken has to stay inside the term.
router.put('/:id', requireRole('dean', 'admin'), async (req, res) => {
  const id = parseId(req.params.id);
  const term = parseTerm(req.body);
  const [taken] = await query(
    `SELECT CONVERT(char(10), MIN(a.SessionDate), 23) AS first, CONVERT(char(10), MAX(a.SessionDate), 23) AS last
     FROM dbo.Attendance a JOIN dbo.Sections s ON s.SectionId = a.SectionId WHERE s.TermId = @id`,
    { id },
  );
  if (taken.first && (taken.first < term.startDate || taken.last > term.endDate)) {
    throw new HttpError(400, `Attendance has been taken from ${taken.first} to ${taken.last}; the term has to cover those dates`);
  }
  const [updated] = await query(
    `UPDATE dbo.Terms SET Name = @name, StartDate = @startDate, EndDate = @endDate
     OUTPUT INSERTED.TermId AS id WHERE TermId = @id`,
    { id, ...term },
  );
  if (!updated) throw new HttpError(404, 'Term not found');
  res.json({ ok: true });
});

// Body: { isCurrent: true }. Registration itself is opened and closed per faculty (see dean.js).
router.patch('/:id', requireRole('dean', 'admin'), async (req, res) => {
  const id = parseId(req.params.id);
  const { registrationOpen, isCurrent } = req.body ?? {};
  if (registrationOpen !== undefined) throw new HttpError(403, "Registration is opened and closed by each faculty's dean");

  await withTransaction(async (tx) => {
    const [term] = await query('SELECT TermId FROM dbo.Terms WHERE TermId = @id', { id }, tx);
    if (!term) throw new HttpError(404, 'Term not found');

    if (isCurrent === true) {
      // The filtered unique index allows one current term, so clear the old one first.
      await query('UPDATE dbo.Terms SET IsCurrent = 0, RegistrationOpen = 0 WHERE IsCurrent = 1 AND TermId <> @id', { id }, tx);
      await query('UPDATE dbo.Terms SET IsCurrent = 1 WHERE TermId = @id', { id }, tx);
    }
  });
  res.json({ ok: true });
});

export default router;
