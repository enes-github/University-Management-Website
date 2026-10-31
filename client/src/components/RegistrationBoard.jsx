import { Fragment, useMemo, useState } from 'react';
import { useSort } from '../hooks.js';
import RecommendedCourses from './RecommendedCourses.jsx';
import WeeklySchedule from './WeeklySchedule.jsx';
import { CategoryBadge, DepartmentFilter, EmptyState, KindBadge, SearchBar, SeatMeter, SortHeader, StatusBadge, formatMeetings, formatRooms } from './ui.jsx';
import { CATEGORIES } from '../grading.js';
import { ACTIVE, blockerFor, clashBetween, passedCodes } from '../registrationRules.js';

/**
 * Weekly timetable plus the list of offered sections, with every registration rule checked as you browse.
 * Used by students for their own registration and by advisors for an advisee.
 *
 * - sections / transcript: from the API (offered sections with the student's status; their transcript)
 * - canEdit: whether add/drop buttons are enabled
 * - onAdd(section), onDrop(section): called by the buttons
 * - onDecide(section, decision): advisors only — approve/reject a pending registration
 * - addLabel / addHint: text for the add button and its tooltip
 * - who: 'your' or e.g. "Ali's", used in labels
 * - load: the student's course load from the server ({ normalLoad, extra, maxCourses, probation, maxNewCourses, semester, ... })
 * - layout: 'stacked' shows the timetable above the course list (hovering a course previews it);
 *   'tabs' puts both in one box with a Courses / Schedule switch
 * - title: heading of the box in the 'tabs' layout
 * - recommended: { electiveSlots, onSetPlan(sectionIds) } shows the "Recommended for you" segment above all courses
 */
export default function RegistrationBoard({
  sections,
  transcript,
  canEdit,
  busy,
  onAdd,
  onDrop,
  onDecide,
  addLabel = 'Register',
  addHint = 'Send a registration request to your advisor',
  who = 'your',
  layout = 'stacked',
  title,
  load,
  recommended,
}) {
  const [view, setView] = useState('courses');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [department, setDepartment] = useState('');
  const [onlyAvailable, setOnlyAvailable] = useState(false);
  const [expanded, setExpanded] = useState(null);
  const [preview, setPreview] = useState(null);

  const mine = sections.filter((s) => ACTIVE.includes(s.status));
  const passed = useMemo(() => passedCodes(transcript), [transcript]);

  // Work out, for every section, what would stop the student from registering.
  const rows = useMemo(
    () =>
      sections.map((s) => {
        const isMine = ACTIVE.includes(s.status);
        const prerequisites = s.prerequisites ? s.prerequisites.split(', ') : [];
        const clash = !isMine && mine.find((m) => m.courseId !== s.courseId && clashBetween(m, s));
        const full = s.enrolled >= s.capacity;
        const blocker = blockerFor(s, { mine, passed, load, transcriptLoaded: Boolean(transcript) });
        return { ...s, isMine, prerequisites, clash, full, blocker, seatsLeft: s.capacity - s.enrolled };
      }),
    [sections, mine, passed, transcript, load],
  );

  const query = search.trim().toLowerCase();
  // The search box, category chips and department filter; they apply to the recommended segment too.
  const matchesFilters = (s) =>
    (!query || s.code.toLowerCase().includes(query) || s.title.toLowerCase().includes(query) || s.instructor.toLowerCase().includes(query)) &&
    (category === 'all' || CATEGORIES[s.category]?.kind === category) &&
    (!department || s.department === department);
  // Only the student's own curriculum and the university electives can be taken (category is null otherwise).
  const filtered = rows.filter(
    (s) => (s.isMine || s.category != null) && matchesFilters(s) && (!onlyAvailable || s.isMine || !s.blocker),
  );
  const { sorted, sort, toggle } = useSort(filtered, 'code');

  const previewSection = preview && rows.find((s) => s.id === preview && !s.isMine);
  const timetable = [
    ...mine,
    ...(previewSection ? [{ ...previewSection, status: 'preview', clash: Boolean(previewSection.clash) }] : []),
  ];

  const actions = (s) =>
    s.isMine ? (
      <>
        {onDecide && s.status === 'pending' ? (
          <>
            <button className="button small primary" disabled={busy} onClick={() => onDecide(s, 'approved')}>
              ✓ Approve
            </button>{' '}
            <button className="button small danger" disabled={busy} onClick={() => onDecide(s, 'rejected')}>
              ✗ Reject
            </button>{' '}
          </>
        ) : (
          <>
            <StatusBadge status={s.status} />{' '}
          </>
        )}
        <button className="button small" disabled={busy || !canEdit} onClick={() => onDrop(s)}>
          {onDecide || s.status === 'draft' ? 'Remove' : 'Drop'}
        </button>
      </>
    ) : (
      <button
        className="button small primary"
        disabled={busy || !canEdit || Boolean(s.blocker)}
        title={s.blocker ?? addHint}
        onClick={() => onAdd(s)}
      >
        {s.full ? 'Full' : addLabel}
      </button>
    );

  const schedule = (
    <>
      <WeeklySchedule sections={timetable} />
      {previewSection && (
        <p className={`preview-note ${previewSection.blocker ? 'text-danger' : 'text-success'}`}>
          {previewSection.code} sec. {previewSection.sectionNumber}: {previewSection.blocker ?? `fits ${who} schedule`}
        </p>
      )}
      {mine.length === 0 ? (
        <p className="muted small">No courses selected yet.</p>
      ) : (
        <ul className="selected-courses">
          {mine.map((s) => (
            <li key={s.id}>
              <span className="grow">
                <strong>{s.code}</strong> {s.title}
                <div className="muted small">
                  sec. {s.sectionNumber} · {s.credits} cr · {s.ects} ECTS · {formatMeetings(s.meetings)}
                </div>
              </span>
              <span className="nowrap">{actions({ ...s, isMine: true })}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );

  const courseList = (
    <>
      <div className="filters">
        <div className="filter-row">
          <SearchBar placeholder="Search course, title or instructor…" value={search} onChange={setSearch} />
          <DepartmentFilter rows={sections} value={department} onChange={setDepartment} />
          <label className="switch">
            <input type="checkbox" checked={onlyAvailable} onChange={(e) => setOnlyAvailable(e.target.checked)} />
            <span className="switch-track" />
            Only sections {who === 'your' ? 'I' : 'they'} can take
          </label>
        </div>
        <div className="chips">
          {[
            ['all', 'All courses'],
            ['core', 'Core courses'],
            ['ae', 'Area electives'],
            ['fe', 'Faculty electives'],
            ['ue', 'University electives'],
          ].map(([value, label]) => (
            <button key={value} className={category === value ? 'chip active' : 'chip'} onClick={() => setCategory(value)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {recommended && (
        <>
          <RecommendedCourses
            sections={sections}
            transcript={transcript}
            load={load}
            electiveSlots={recommended.electiveSlots}
            matches={matchesFilters}
            canEdit={canEdit && !busy}
            onAdd={(id) => onAdd(sections.find((s) => s.id === id))}
            onRemove={(id) => onDrop(sections.find((s) => s.id === id))}
            onSetPlan={recommended.onSetPlan}
          />
          <h3 className="all-courses-title">All courses</h3>
        </>
      )}
      {sorted.length === 0 ? (
        <EmptyState icon="🔍" title="No sections match your filters" />
      ) : (
        <div className="table-scroll">
          <table className="interactive-table">
            <thead>
              <tr>
                <SortHeader label="Course" field="code" sort={sort} onSort={toggle} />
                <th>Sec.</th>
                <SortHeader label="Cr." field="credits" sort={sort} onSort={toggle} />
                <SortHeader label="ECTS" field="ects" sort={sort} onSort={toggle} />
                <SortHeader label="Instructor" field="instructor" sort={sort} onSort={toggle} />
                <th>Schedule</th>
                <SortHeader label="Seats" field="seatsLeft" sort={sort} onSort={toggle} />
                <th>Prerequisites</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((s) => (
                <Fragment key={s.id}>
                  <tr
                    className={[s.isMine && 'row-highlight', expanded === s.id && 'row-open', 'row-clickable'].filter(Boolean).join(' ')}
                    onMouseEnter={() => setPreview(s.id)}
                    onMouseLeave={() => setPreview(null)}
                    onClick={() => setExpanded(expanded === s.id ? null : s.id)}
                  >
                    <td>
                      <strong>{s.code}</strong> <KindBadge kind={s.kind} />
                      <div className="small">{s.title}</div>
                      <div className="row-badges">
                        <CategoryBadge category={s.category} />
                        {s.semester && <span className="muted small">Semester {s.semester}</span>}
                        {passed.has(s.code) && <span className="badge badge-approved">Already passed</span>}
                      </div>
                    </td>
                    <td>{s.sectionNumber}</td>
                    <td>{s.credits}</td>
                    <td>{s.ects}</td>
                    <td>{s.instructor}</td>
                    <td className="small">
                      {formatMeetings(s.meetings)}
                      {s.clash && <div className="text-danger">⚠ Clashes with {s.clash.code}</div>}
                    </td>
                    <td>
                      <SeatMeter taken={s.enrolled} capacity={s.capacity} />
                    </td>
                    <td>
                      {s.prerequisites.length === 0
                        ? '—'
                        : s.prerequisites.map((p) => (
                            <span key={p} className={`prereq ${passed.has(p) ? 'met' : 'missing'}`} title={passed.has(p) ? 'Passed' : 'Not passed yet'}>
                              {passed.has(p) ? '✓' : '✗'} {p}
                            </span>
                          ))}
                    </td>
                    <td className="nowrap" onClick={(e) => e.stopPropagation()}>
                      {actions(s)}
                    </td>
                  </tr>
                  {expanded === s.id && (
                    <tr className="row-details">
                      <td colSpan={9}>
                        <div className="details">
                          <div>
                            <strong>{s.title}</strong> · {s.department} · {s.credits} credits · {s.ects} ECTS
                            <p>{s.description ?? 'No description available.'}</p>
                          </div>
                          <div className="details-facts">
                            <span>Room: {formatRooms(s)}</span>
                            <span>{s.seatsLeft > 0 ? `${s.seatsLeft} seats left` : 'No seats left'}</span>
                            {s.blocker && !s.isMine && <span className="text-danger">{s.blocker}</span>}
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );

  if (layout === 'tabs') {
    return (
      <div className="plan-box">
        <div className="plan-box-head">
          <h3>{title}</h3>
          <span className="muted small">
            {mine.length} selected · {mine.reduce((sum, s) => sum + s.credits, 0)} credits
          </span>
          <LoadMeter count={mine.length} load={load} />
          <div className="segmented">
            {[
              ['courses', 'Courses'],
              ['schedule', 'Schedule'],
            ].map(([value, label]) => (
              <button key={value} className={`seg seg-view ${view === value ? 'active' : ''}`} onClick={() => setView(value)}>
                {label}
              </button>
            ))}
          </div>
        </div>
        {view === 'courses' ? courseList : schedule}
      </div>
    );
  }

  return (
    <>
      <section className="card">
        <div className="card-title-row">
          <h2>{who === 'your' ? 'Your week' : `${who} week`}</h2>
          <LoadMeter count={mine.length} load={load} />
        </div>
        <p className="muted small">Hover over a section below to preview it here.</p>
        {schedule}
      </section>
      <section className="card">{courseList}</section>
    </>
  );
}

/** "5 / 6 courses" with a bar, and the regulation behind the limit in the tooltip. */
function LoadMeter({ count, load }) {
  if (!load) return null;
  const share = Math.min(count / load.maxCourses, 1);
  const why = [
    `Normal load for semester ${load.semester}: ${load.normalLoad} courses`,
    load.extra > 0 && `+${load.extra} extra for a GPA of ${Math.max(load.cgpa ?? 0, load.lastGpa ?? 0).toFixed(2)} (needs advisor approval)`,
    load.probation && `On academic probation: at most ${load.maxNewCourses} new courses; retake failed courses first`,
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <span className="ects-meter" title={why}>
      {load.probation && <span className="badge badge-rejected">Probation</span>}
      <span className="meter">
        <span className={`meter-fill ${share >= 1 ? 'danger' : share >= 0.85 ? 'warning' : ''}`} style={{ width: `${share * 100}%` }} />
      </span>
      <strong>{count}</strong> / {load.maxCourses} courses
    </span>
  );
}
