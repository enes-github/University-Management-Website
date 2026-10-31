import { useState } from 'react';
import { useApi } from '../../hooks.js';
import { CategoryBadge, Loader, PageHeader, StatCard, formatGpa } from '../../components/ui.jsx';
import { GRADE_POINTS, LETTER_SCALE, formatScore, isFailing } from '../../grading.js';

export default function Grades() {
  const transcript = useApi('/student/transcript');
  const comparison = useApi('/student/comparison');
  const data = transcript.data;
  const cmp = comparison.data;
  const [collapsed, setCollapsed] = useState(new Set());
  const [showScale, setShowScale] = useState(false);

  const toggle = (id) =>
    setCollapsed((set) => {
      const next = new Set(set);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });

  return (
    <>
      <PageHeader title="Grades & GPA" subtitle="Repeated courses count only with their latest grade">
        <button className="button" onClick={() => setShowScale((v) => !v)}>
          {showScale ? 'Hide grading scale' : 'Grading scale'}
        </button>
      </PageHeader>

      {showScale && (
        <section className="card">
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
          <p className="muted small">NG counts as 0.00. S, U, I and W do not affect your GPA. D- and F are failing grades.</p>
        </section>
      )}

      <Loader state={transcript}>
        {data && (
          <>
            <div className="stats">
              <StatCard
                label="Cumulative GPA"
                value={data.cumulativeGpa ?? '—'}
                decimals={2}
                hint="out of 4.00"
                tone={data.cumulativeGpa != null && data.cumulativeGpa < 2 ? 'danger' : undefined}
              />
              <StatCard label="Credits earned" value={data.earnedCredits} />
              <StatCard label="ECTS earned" value={data.earnedEcts} />
              <StatCard label="Terms" value={data.terms.length} />
            </div>

            {[...data.terms].reverse().map((term) => {
              const open = !collapsed.has(term.id);
              const credits = term.courses.reduce((s, c) => s + c.credits, 0);
              const ects = term.courses.reduce((s, c) => s + c.ects, 0);
              return (
                <section className="card" key={term.id}>
                  <button className="collapse-header" onClick={() => toggle(term.id)} aria-expanded={open}>
                    <span className={`chevron ${open ? 'open' : ''}`}>›</span>
                    <h2>{term.name}</h2>
                    <span className="muted">
                      {credits} cr · {ects} ECTS · Term GPA <strong>{formatGpa(term.gpa)}</strong>
                      {cmp?.terms[term.id]?.average != null && (
                        <span title={`Average term GPA of ${cmp.terms[term.id].students} students in your program`}>
                          {' '}
                          (program average {formatGpa(cmp.terms[term.id].average)})
                        </span>
                      )}{' '}
                      · Cumulative <strong>{formatGpa(term.cumulativeGpa)}</strong>
                    </span>
                  </button>
                  {open && (
                    <table>
                      <thead>
                        <tr>
                          <th>Code</th>
                          <th>Course</th>
                          <th>Credits</th>
                          <th>ECTS</th>
                          <th>Score</th>
                          <th title="Average final score of everyone graded in your section">Class average</th>
                          <th>Grade</th>
                          <th>Points</th>
                        </tr>
                      </thead>
                      <tbody>
                        {term.courses.map((c) => (
                          <tr key={c.courseId}>
                            <td>
                              <strong>{c.code}</strong>
                            </td>
                            <td>
                              {c.title} <CategoryBadge category={c.category} short />
                            </td>
                            <td>{c.credits}</td>
                            <td>{c.ects}</td>
                            <td className="muted">{formatScore(c.finalScore)}</td>
                            <td>
                              <ClassAverage score={c.finalScore} section={cmp?.sections[c.sectionId]} />
                            </td>
                            <td>
                              {c.grade ? (
                                <span className={`grade-chip ${isFailing(c.grade) ? 'fail' : 'pass'}`}>{c.grade}</span>
                              ) : (
                                <span className="muted">In progress</span>
                              )}
                            </td>
                            <td className="muted">
                              {c.grade in GRADE_POINTS ? `${GRADE_POINTS[c.grade].toFixed(2)} × ${c.credits} = ${(GRADE_POINTS[c.grade] * c.credits).toFixed(1)}` : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </section>
              );
            })}
          </>
        )}
      </Loader>
    </>
  );
}

/** A section's average final score, and how far the student's own score is above or below it. */
function ClassAverage({ score, section }) {
  if (!section || section.averageScore == null) return <span className="muted">—</span>;
  const diff = score != null ? Math.round((score - section.averageScore) * 10) / 10 : null;
  return (
    <span title={`Average of ${section.students} students in your section`}>
      {formatScore(section.averageScore)}
      {diff != null && diff !== 0 && (
        <small className="compare-diff">
          {diff > 0 ? `▲ ${diff} above` : `▼ ${Math.abs(diff)} below`}
        </small>
      )}
    </span>
  );
}
