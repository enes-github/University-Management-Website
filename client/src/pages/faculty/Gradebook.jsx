import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api.js';
import { useConfirm } from '../../components/feedback.jsx';
import { useAction, useUnsavedWarning } from '../../hooks.js';
import { EmptyState, SaveBar, SearchBar } from '../../components/ui.jsx';
import {
  LETTER_SCALE,
  SPECIAL_GRADES,
  currentAverage,
  formatScore,
  isFailing,
  letterFor,
  weightedTotal,
} from '../../grading.js';

const PRESETS = [
  ['Quiz', 5],
  ['Homework', 10],
  ['Project', 15],
  ['Midterm', 30],
  ['Final', 40],
];

const key = (studentId, assessmentId) => `${studentId}:${assessmentId}`;
const isValidScore = (value) => value === '' || (Number(value) >= 0 && Number(value) <= 100);

/**
 * Faculty gradebook: graded parts with weights, a 0-100 score grid, live totals and letters,
 * and publishing of final letter grades.
 */
export default function Gradebook({ sectionId, assessments, roster, onChanged }) {
  const confirm = useConfirm();
  const { busy, run } = useAction();
  const [scores, setScores] = useState({});
  const [overrides, setOverrides] = useState({});
  const [search, setSearch] = useState('');
  const [showScale, setShowScale] = useState(false);

  const original = useMemo(() => {
    const map = {};
    for (const r of roster) for (const a of assessments) map[key(r.studentId, a.id)] = r.scores[a.id] ?? '';
    return map;
  }, [roster, assessments]);

  // Reset the grid only when the saved scores really changed, so reloading the page data
  // (e.g. after saving attendance) does not wipe unsaved score edits.
  const originalKey = JSON.stringify(original);
  useEffect(() => setScores(original), [originalKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const publishedKey = roster.map((r) => `${r.enrollmentId}:${r.grade}`).join();
  useEffect(() => {
    // Keep hand-picked special grades (I, W, …) selected after a reload.
    const special = SPECIAL_GRADES.map(([g]) => g);
    setOverrides(Object.fromEntries(roster.filter((r) => special.includes(r.grade)).map((r) => [r.enrollmentId, r.grade])));
  }, [publishedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const changedKeys = Object.keys(original).filter((k) => String(scores[k] ?? '') !== String(original[k]));
  const invalid = Object.values(scores).some((v) => !isValidScore(v));
  useUnsavedWarning(changedKeys.length > 0);

  const weightTotal = assessments.reduce((sum, a) => sum + a.weight, 0);
  const weightsComplete = Math.abs(weightTotal - 100) < 0.001;

  // Live results per student from the scores currently on screen.
  const rows = roster.map((r) => {
    const own = Object.fromEntries(assessments.map((a) => [a.id, scores[key(r.studentId, a.id)] ?? '']));
    const missing = assessments.filter((a) => own[a.id] === '').length;
    const total = weightedTotal(assessments, own);
    const override = overrides[r.enrollmentId] ?? '';
    return {
      ...r,
      own,
      missing,
      total,
      average: currentAverage(assessments, own),
      letter: override || (weightsComplete ? letterFor(total) : null),
      override,
    };
  });
  const totalMissing = rows.reduce((sum, r) => sum + (r.override ? 0 : r.missing), 0);
  const classAverage = rows.length && weightsComplete ? rows.reduce((s, r) => s + r.total, 0) / rows.length : null;
  const distribution = LETTER_SCALE.map(([l]) => [l, rows.filter((r) => r.letter === l).length]).filter(([, n]) => n);

  const q = search.trim().toLowerCase();
  const visible = rows.filter((r) => !q || r.name.toLowerCase().includes(q) || r.studentNumber.includes(q));

  const saveScores = () =>
    run(async () => {
      const body = {
        scores: changedKeys.map((k) => {
          const [studentId, assessmentId] = k.split(':').map(Number);
          return { studentId, assessmentId, score: scores[k] === '' ? null : Number(scores[k]) };
        }),
      };
      await api(`/faculty/sections/${sectionId}/scores`, { method: 'PUT', body });
      onChanged();
    }, 'Scores saved');

  async function publish() {
    const ok = await confirm({
      title: 'Publish letter grades?',
      message:
        `Final letter grades will be calculated for ${rows.length} student${rows.length === 1 ? '' : 's'} and shown on their transcripts.` +
        (totalMissing ? ` ${totalMissing} missing score${totalMissing === 1 ? '' : 's'} will count as 0.` : '') +
        ' You can publish again later if scores change.',
      confirmLabel: 'Publish grades',
    });
    if (!ok) return;
    const body = {
      overrides: Object.entries(overrides)
        .filter(([, grade]) => grade)
        .map(([enrollmentId, grade]) => ({ enrollmentId: Number(enrollmentId), grade })),
    };
    await run(() => api(`/faculty/sections/${sectionId}/publish`, { method: 'POST', body }).then(onChanged), 'Letter grades published');
  }

  // Enter moves to the same column in the next row, like a spreadsheet.
  function onScoreKey(event, rowIndex, assessmentId) {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const next = visible[rowIndex + (event.shiftKey ? -1 : 1)];
    if (next) document.getElementById(`score-${next.studentId}-${assessmentId}`)?.focus();
  }

  return (
    <>
      <AssessmentEditor
        sectionId={sectionId}
        assessments={assessments}
        weightTotal={weightTotal}
        locked={changedKeys.length > 0}
        onChanged={onChanged}
      />

      <section className="card">
        <div className="card-title-row">
          <h2>Scores</h2>
          <button className="text-button" onClick={() => setShowScale((v) => !v)}>
            {showScale ? 'Hide grading scale' : 'Show grading scale'}
          </button>
        </div>
        {showScale && <GradingScale />}

        {roster.length === 0 ? (
          <EmptyState icon="👥" title="No approved students yet" />
        ) : assessments.length === 0 ? (
          <EmptyState icon="📝" title="Add graded parts first">
            Create parts such as Quiz 1, Midterm and Final above, then enter scores here.
          </EmptyState>
        ) : (
          <>
            <div className="toolbar">
              <SearchBar placeholder="Search students…" value={search} onChange={setSearch} />
              <span className="muted small">
                Class average: <strong>{classAverage == null ? '—' : classAverage.toFixed(1)}</strong>
              </span>
              <div className="chips">
                {distribution.map(([g, n]) => (
                  <span key={g} className="chip static">
                    {g} × {n}
                  </span>
                ))}
              </div>
            </div>

            <div className="table-scroll">
              <table className="gradebook">
                <thead>
                  <tr>
                    <th className="sticky-col">Student</th>
                    {assessments.map((a) => (
                      <th key={a.id} className="score-col">
                        {a.name}
                        <span className="weight-tag">{formatScore(a.weight)}%</span>
                      </th>
                    ))}
                    <th title="Weighted total; missing scores count as 0">Total</th>
                    <th title="Average of the parts graded so far">So far</th>
                    <th>Letter</th>
                    <th>Final grade</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((r, rowIndex) => (
                    <tr key={r.enrollmentId}>
                      <td className="sticky-col">
                        <strong>{r.name}</strong>
                        <div className="muted small">{r.studentNumber}</div>
                      </td>
                      {assessments.map((a) => {
                        const k = key(r.studentId, a.id);
                        const value = scores[k] ?? '';
                        const dirty = String(value) !== String(original[k]);
                        return (
                          <td key={a.id} className="score-col">
                            <input
                              id={`score-${r.studentId}-${a.id}`}
                              className={`score-input ${dirty ? 'dirty' : ''} ${isValidScore(value) ? '' : 'invalid'}`}
                              type="number"
                              min={0}
                              max={100}
                              step="0.5"
                              inputMode="decimal"
                              value={value}
                              placeholder="–"
                              onChange={(e) => setScores({ ...scores, [k]: e.target.value })}
                              onKeyDown={(e) => onScoreKey(e, rowIndex, a.id)}
                              aria-label={`${a.name} score for ${r.name}`}
                            />
                          </td>
                        );
                      })}
                      <td>
                        <strong>{formatScore(r.total)}</strong>
                        {r.missing > 0 && <div className="muted small">{r.missing} missing</div>}
                      </td>
                      <td className="muted">{r.average == null ? '—' : formatScore(r.average)}</td>
                      <td>
                        {r.letter ? (
                          <span className={`grade-chip ${isFailing(r.letter) ? 'fail' : 'pass'}`}>{r.letter}</span>
                        ) : (
                          <span className="muted small">Weights ≠ 100%</span>
                        )}
                      </td>
                      <td>
                        <select
                          className="override-select"
                          value={r.override}
                          onChange={(e) => setOverrides({ ...overrides, [r.enrollmentId]: e.target.value })}
                          title="Use a special grade instead of the calculated one"
                        >
                          <option value="">Calculated</option>
                          {SPECIAL_GRADES.map(([g, label]) => (
                            <option key={g} value={g}>
                              {g} — {label}
                            </option>
                          ))}
                        </select>
                        {r.grade && (
                          <div className="small muted">
                            Published: <strong>{r.grade}</strong>
                            {r.finalScore != null && ` (${formatScore(r.finalScore)})`}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted small">Tip: press Enter to move down a column. Totals are rounded to whole numbers before the letter is chosen (84.5 → 85 → A-).</p>

            <SaveBar
              changed={changedKeys.length}
              busy={busy}
              onSave={saveScores}
              onDiscard={() => setScores(original)}
              noun="score"
            />
            {invalid && <p className="text-danger small">Scores must be between 0 and 100.</p>}

            <div className="publish-row">
              <div>
                <strong>Publish letter grades</strong>
                <p className="muted small">
                  {!weightsComplete
                    ? `Weights total ${formatScore(weightTotal)}%. They must add up to exactly 100% before grades can be calculated.`
                    : changedKeys.length
                      ? 'Save your scores before publishing.'
                      : totalMissing
                        ? `${totalMissing} score${totalMissing === 1 ? ' is' : 's are'} still missing and would count as 0.`
                        : 'All scores are in. Students will see their letter grade and GPA update.'}
                </p>
              </div>
              <button
                className="button primary"
                disabled={busy || changedKeys.length > 0 || invalid || (!weightsComplete && rows.some((r) => !r.override))}
                onClick={publish}
              >
                Publish grades
              </button>
            </div>
          </>
        )}
      </section>
    </>
  );
}

function AssessmentEditor({ sectionId, assessments, weightTotal, locked, onChanged }) {
  const confirm = useConfirm();
  const { busy, run } = useAction();
  const [name, setName] = useState('');
  const [weight, setWeight] = useState('');
  const [editing, setEditing] = useState(null); // { id, name, weight }
  const remaining = Math.round((100 - weightTotal) * 100) / 100;

  // "Quiz" → "Quiz 1", "Quiz 2", … depending on what already exists.
  function applyPreset(base, presetWeight) {
    const taken = assessments.filter((a) => a.name.startsWith(base)).length;
    const unique = ['Midterm', 'Final'].includes(base) && !taken ? base : `${base} ${taken + 1}`;
    setName(unique);
    setWeight(String(Math.min(presetWeight, remaining)));
  }

  async function add(event) {
    event.preventDefault();
    const ok = await run(
      () => api(`/faculty/sections/${sectionId}/assessments`, { method: 'POST', body: { name, weight: Number(weight) } }),
      `${name} added`,
    );
    if (ok) {
      setName('');
      setWeight('');
      onChanged();
    }
  }

  async function saveEdit(event) {
    event.preventDefault();
    const ok = await run(
      () =>
        api(`/faculty/sections/${sectionId}/assessments/${editing.id}`, {
          method: 'PUT',
          body: { name: editing.name, weight: Number(editing.weight) },
        }),
      'Graded part updated',
    );
    if (ok) {
      setEditing(null);
      onChanged();
    }
  }

  async function remove(a) {
    const ok = await confirm({
      title: `Delete ${a.name}?`,
      message: `All scores entered for ${a.name} will be deleted too.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (ok) await run(() => api(`/faculty/sections/${sectionId}/assessments/${a.id}`, { method: 'DELETE' }).then(onChanged), `${a.name} deleted`);
  }

  const tone = weightTotal > 100 ? 'danger' : Math.abs(weightTotal - 100) < 0.001 ? '' : 'warning';

  return (
    <section className="card">
      <div className="card-title-row">
        <h2>Graded parts</h2>
        <span className={`small ${tone ? `tone-${tone}` : 'text-success'}`}>
          {formatScore(weightTotal)}% of 100% assigned{tone === '' && ' ✓'}
        </span>
      </div>
      <div className="weight-bar">
        {assessments.map((a, i) => (
          <div
            key={a.id}
            className={`weight-segment seg-colour-${i % 6}`}
            style={{ width: `${Math.min(a.weight, 100)}%` }}
            title={`${a.name}: ${formatScore(a.weight)}%`}
          >
            {a.weight >= 8 && a.name}
          </div>
        ))}
      </div>

      {locked && <p className="muted small">Save or discard your score changes before editing graded parts.</p>}

      {assessments.length > 0 && (
        <ul className="assessment-list">
          {assessments.map((a) =>
            editing?.id === a.id ? (
              <li key={a.id}>
                <form className="inline-form" onSubmit={saveEdit}>
                  <input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} maxLength={50} required autoFocus />
                  <div className="percent-input">
                    <input
                      type="number"
                      min={0.5}
                      max={100}
                      step="0.5"
                      value={editing.weight}
                      onChange={(e) => setEditing({ ...editing, weight: e.target.value })}
                      required
                    />
                    <span>%</span>
                  </div>
                  <button className="button small primary" disabled={busy}>
                    Save
                  </button>
                  <button type="button" className="button small" onClick={() => setEditing(null)}>
                    Cancel
                  </button>
                </form>
              </li>
            ) : (
              <li key={a.id}>
                <span className="assessment-name">{a.name}</span>
                <span className="weight-tag">{formatScore(a.weight)}%</span>
                <span className="item-actions">
                  <button className="text-button" disabled={locked} onClick={() => setEditing({ id: a.id, name: a.name, weight: a.weight })}>
                    Edit
                  </button>
                  <button className="text-button danger" disabled={locked || busy} onClick={() => remove(a)}>
                    Delete
                  </button>
                </span>
              </li>
            ),
          )}
        </ul>
      )}

      {remaining > 0 && (
        <form className="inline-form add-assessment" onSubmit={add}>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name, e.g. Quiz 1"
            maxLength={50}
            required
            disabled={locked}
          />
          <div className="percent-input">
            <input
              type="number"
              min={0.5}
              max={remaining}
              step="0.5"
              value={weight}
              onChange={(e) => setWeight(e.target.value)}
              placeholder={`≤ ${remaining}`}
              required
              disabled={locked}
            />
            <span>%</span>
          </div>
          <button className="button primary small" disabled={busy || locked}>
            + Add part
          </button>
          <div className="chips">
            {PRESETS.map(([base, w]) => (
              <button type="button" key={base} className="chip" disabled={locked} onClick={() => applyPreset(base, w)}>
                {base} {w}%
              </button>
            ))}
          </div>
        </form>
      )}
    </section>
  );
}

function GradingScale() {
  return (
    <div className="scale-grid">
      {LETTER_SCALE.map(([letter, min, max, points]) => (
        <div key={letter} className={`scale-item ${isFailing(letter) ? 'fail' : ''}`}>
          <strong>{letter}</strong>
          <span>
            {min}–{max}
          </span>
          <small>{points.toFixed(2)}</small>
        </div>
      ))}
    </div>
  );
}
