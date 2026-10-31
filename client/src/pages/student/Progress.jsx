import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../../hooks.js';
import { CategoryBadge, EmptyState, Loader, PageHeader, StatCard } from '../../components/ui.jsx';
import { CATEGORIES, isFailing } from '../../grading.js';

const STATUS = {
  passed: { label: 'Passed', icon: '✓' },
  'in-progress': { label: 'In progress', icon: '◐' },
  pending: { label: 'Awaiting approval', icon: '⏳' },
  failed: { label: 'Failed — retake needed', icon: '✗' },
  'not-taken': { label: 'Not taken yet', icon: '○' },
};

export default function Progress() {
  const progress = useApi('/student/progress');
  const data = progress.data;
  const [openSemester, setOpenSemester] = useState(null);

  const required = data?.semesters?.flatMap((s) => s.courses) ?? [];
  const done = required.filter((c) => c.status === 'passed').length;
  const electivesDone = (data?.electives ?? []).reduce((sum, e) => sum + Math.min(e.courses.filter((c) => c.status === 'passed').length, e.required), 0);
  const electivesNeeded = (data?.electives ?? []).reduce((sum, e) => sum + e.required, 0);
  const total = required.length + electivesNeeded;
  const percent = total ? Math.round(((done + electivesDone) / total) * 100) : 0;
  // The first semester that still has unfinished courses is opened by default.
  const current = data?.semesters?.find((s) => s.courses.some((c) => c.status !== 'passed'))?.semester;

  return (
    <>
      <PageHeader title="Degree Progress" subtitle={data?.program && `${data.program.name} (${data.program.code})`} />
      <Loader state={progress}>
        {data && !data.program ? (
          <div className="card">
            <EmptyState icon="🎓" title="No program assigned">
              Ask the student affairs office to set your program.
            </EmptyState>
          </div>
        ) : (
          data && (
            <>
              <div className="stats">
                <StatCard label="Degree completed" value={`${percent}%`} hint={`${done + electivesDone} of ${total} courses`} />
                <StatCard label="Core courses" value={`${done}/${required.length}`} hint="university, faculty and area core" />
                {data.electives.map((e) => (
                  <StatCard
                    key={e.category}
                    label={CATEGORIES[e.category].label + 's'}
                    value={`${e.courses.filter((c) => c.status === 'passed').length}/${e.required}`}
                    hint={e.courses.length ? `${e.courses.length} taken or in progress` : 'none taken yet'}
                  />
                ))}
              </div>

              <h2 className="group-title">Core courses by semester</h2>
              <div className="semester-grid">
                {data.semesters.map((s) => {
                  const passed = s.courses.filter((c) => c.status === 'passed').length;
                  const open = (openSemester ?? current) === s.semester;
                  return (
                    <section key={s.semester} className={`card semester-card ${open ? 'open' : ''}`}>
                      <button className="collapse-header" onClick={() => setOpenSemester(open ? -1 : s.semester)} aria-expanded={open}>
                        <span className={`chevron ${open ? 'open' : ''}`}>›</span>
                        <h2>Semester {s.semester}</h2>
                        <span className={passed === s.courses.length ? 'text-success small' : 'muted small'}>
                          {passed}/{s.courses.length} passed
                        </span>
                      </button>
                      <div className="mini-progress">
                        {s.courses.map((c) => (
                          <span key={c.code} className={`dot dot-${c.status}`} title={`${c.code} · ${STATUS[c.status].label}`} />
                        ))}
                      </div>
                      {open && (
                        <ul className="checklist">
                          {s.courses.map((c) => (
                            <li key={c.code} className={`check-${c.status}`}>
                              <span className="check-icon">{STATUS[c.status].icon}</span>
                              <span className="check-course">
                                <strong>{c.code}</strong> {c.title}
                                <small>
                                  <CategoryBadge category={c.category} /> {c.credits} cr · {c.ects} ECTS
                                </small>
                              </span>
                              <span className="check-status">
                                {c.grade && <span className={`grade-chip ${isFailing(c.grade) ? 'fail' : 'pass'}`}>{c.grade}</span>}
                                <small>{STATUS[c.status].label}</small>
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </section>
                  );
                })}
              </div>

              <h2 className="group-title">Electives</h2>
              <div className="elective-grid">
                {data.electives.map((e) => {
                  const passed = e.courses.filter((c) => c.status === 'passed').length;
                  return (
                    <section key={e.category} className="card">
                      <div className="card-title-row">
                        <h2>{CATEGORIES[e.category].label}s</h2>
                        <span className={passed >= e.required ? 'text-success small' : 'muted small'}>
                          {passed}/{e.required} required
                        </span>
                      </div>
                      <div className="slots">
                        {Array.from({ length: Math.max(e.required, e.courses.length) }, (_, i) => {
                          const c = e.courses[i];
                          return (
                            <div key={i} className={`slot ${c ? `slot-${c.status}` : 'slot-empty'}`}>
                              {c ? (
                                <>
                                  <strong>{c.code}</strong>
                                  <small>{c.grade ?? STATUS[c.status].label}</small>
                                </>
                              ) : (
                                <small>Open slot</small>
                              )}
                            </div>
                          );
                        })}
                      </div>
                      <p className="muted small">
                        {e.category === 'UE'
                          ? 'Any course outside your curriculum counts as a university elective.'
                          : `Choose from ${e.options} ${CATEGORIES[e.category].label.toLowerCase()}s in your program.`}{' '}
                        <Link to={e.category === 'UE' ? '/registration' : `/courses?program=${data.program.code}&category=${e.category}`}>
                          {e.category === 'UE' ? 'Browse offered courses' : 'See the list'}
                        </Link>
                      </p>
                    </section>
                  );
                })}
              </div>
            </>
          )
        )}
      </Loader>
    </>
  );
}
