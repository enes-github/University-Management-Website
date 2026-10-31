import { useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { useAction, useApi, useUnsavedWarning } from '../../hooks.js';
import AnnouncementFeed from '../../components/AnnouncementFeed.jsx';
import {
  DAY_NAMES,
  EmptyState,
  KindBadge,
  Loader,
  PageHeader,
  SaveBar,
  SeatMeter,
  StatCard,
  Tabs,
  formatMeetings,
} from '../../components/ui.jsx';
import Gradebook from './Gradebook.jsx';
import { COURSE_KINDS, SESSION_LABELS } from '../../grading.js';

const ATTENDANCE = [
  ['present', 'Present'],
  ['absent', 'Absent'],
  ['excused', 'Excused'],
];

const isoDate = (date) => date.toLocaleDateString('en-CA'); // YYYY-MM-DD in local time
const weekdayOf = (value) => ((new Date(`${value}T12:00:00`).getDay() + 6) % 7) + 1; // 1 = Monday
const shiftDate = (value, days) => {
  const date = new Date(`${value}T12:00:00`);
  date.setDate(date.getDate() + days);
  return isoDate(date);
};
const mondayOf = (value) => shiftDate(value, 1 - weekdayOf(value));
const shortDate = (value) => new Date(`${value}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const longDate = (value) =>
  new Date(`${value}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });

export default function SectionDetail() {
  const { id } = useParams();
  const detail = useApi(`/faculty/sections/${id}`);
  const [params] = useSearchParams();
  const [tab, setTab] = useState(() => params.get('tab') ?? 'grades');
  const section = detail.data?.section;
  const roster = detail.data?.roster ?? [];
  const assessments = detail.data?.assessments ?? [];
  const graded = roster.filter((r) => r.grade).length;
  const weightTotal = assessments.reduce((sum, a) => sum + a.weight, 0);
  // Students under the minimum in at least one part (lectures or labs, counted separately).
  const belowMinimum = roster.filter((r) => r.attendance.some((p) => p.below));

  return (
    <>
      <PageHeader
        back={{ to: '/sections', label: 'My Sections' }}
        title={section ? `${section.code} · Section ${section.sectionNumber}` : 'Section'}
        subtitle={section && `${section.title} · ${section.term} · ${formatMeetings(section.meetings)} · ${section.room ?? 'Room TBA'}`}
      >
        {section && <KindBadge kind={section.kind} withAttendance />}
      </PageHeader>

      <Loader state={detail}>
        {section && (
          <>
            <div className="stats">
              <StatCard label="Students" value={roster.length} hint={`capacity ${section.capacity}`} />
              <StatCard
                label="Graded parts"
                value={assessments.length}
                hint={`weights total ${weightTotal}%`}
                tone={assessments.length && weightTotal !== 100 ? 'warning' : undefined}
              />
              <StatCard label="Grades published" value={`${graded}/${roster.length}`} />
              <StatCard
                label="Below attendance minimum"
                value={belowMinimum.length}
                hint={belowMinimum.length ? belowMinimum.map((r) => r.name).join(', ') : `Required: ${COURSE_KINDS[section.kind].attendance}`}
                tone={belowMinimum.length ? 'danger' : undefined}
              />
            </div>

            <Tabs
              active={tab}
              onChange={setTab}
              tabs={[
                { key: 'grades', label: 'Gradebook' },
                { key: 'attendance', label: 'Attendance' },
                { key: 'announcements', label: 'Announcements' },
                { key: 'settings', label: 'Settings' },
              ]}
            />
            {/* Kept mounted while hidden so unsaved edits survive switching tabs. */}
            <div hidden={tab !== 'grades'}>
              <Gradebook sectionId={id} assessments={assessments} roster={roster} onChanged={detail.reload} />
            </div>
            <div hidden={tab !== 'attendance'}>
              <AttendanceTab section={section} roster={roster} onSaved={detail.reload} />
            </div>
            {tab === 'announcements' && (
              <section className="card">
                <div className="card-title-row">
                  <h2>Course announcements</h2>
                  <span className="muted small">
                    Visible to the {roster.length} approved students · {section.term}
                  </span>
                </div>
                <AnnouncementFeed
                  sectionId={Number(id)}
                  canPost
                  audience={roster.map((r) => r.name)}
                  emptyText="Nothing posted to this course yet."
                />
              </section>
            )}
            {tab === 'settings' && <SettingsTab section={section} onSaved={detail.reload} />}
          </>
        )}
      </Loader>
    </>
  );
}

/** The section's classes in the week starting `monday` that fall inside the term: one per day and session type. */
function classesInWeek(section, monday) {
  const seen = new Set();
  return section.meetings
    .filter((m) => section.attendanceParts.includes(m.type))
    .map((m) => ({ date: shiftDate(monday, m.day - 1), type: m.type, startTime: m.startTime, endTime: m.endTime }))
    .filter((c) => c.date >= section.termStart && c.date <= section.termEnd)
    .filter((c) => !seen.has(`${c.date}|${c.type}`) && seen.add(`${c.date}|${c.type}`));
}

/** The most recent class of the week that has already started, if any. */
const latestHeld = (classes, today) => classes.filter((c) => c.date <= today).at(-1) ?? null;

function AttendanceTab({ section, roster, onSaved }) {
  const sectionId = section.id;
  const parts = section.attendanceParts;
  const termParts = (studentId) => roster.find((x) => x.studentId === studentId)?.attendance ?? [];
  const today = isoDate(new Date());
  const firstWeek = mondayOf(section.termStart);
  const lastWeek = mondayOf(section.termEnd);
  const thisWeek = mondayOf(today);
  // Attendance is taken week by week, only for the days the section actually meets.
  const [week, setWeek] = useState(() => (thisWeek < firstWeek ? firstWeek : thisWeek > lastWeek ? lastWeek : thisWeek));
  const classes = classesInWeek(section, week);
  const [selected, setSelected] = useState(() => latestHeld(classes, today));
  const sheet = useApi(selected && `/faculty/sections/${sectionId}/attendance?date=${selected.date}&type=${selected.type}`);
  const { busy, run } = useAction();
  const [statuses, setStatuses] = useState({});
  const original = useMemo(
    () => Object.fromEntries((sheet.data ?? []).map((r) => [r.studentId, r.status ?? ''])),
    [sheet.data],
  );

  useEffect(() => setStatuses(original), [original]);

  const changed = Object.keys(original).filter((id) => (statuses[id] ?? '') !== original[id]).length;
  useUnsavedWarning(changed > 0);

  const counts = ATTENDANCE.map(([value, label]) => [label, Object.values(statuses).filter((s) => s === value).length]);
  const unmarked = Object.values(statuses).filter((s) => !s).length;
  const weekNumber = Math.round((new Date(`${week}T12:00:00`) - new Date(`${firstWeek}T12:00:00`)) / (7 * 86400000)) + 1;
  const takenFor = (c) => section.sessionsTaken.find((t) => t.date === c.date && t.type === c.type)?.marked ?? 0;
  const sessionName = (type) => (type === 'lab' ? 'Lab' : 'Lecture');

  const markAll = (status) => setStatuses(Object.fromEntries(Object.keys(original).map((id) => [id, status])));

  const save = () => {
    const records = Object.entries(statuses)
      .filter(([, status]) => status)
      .map(([studentId, status]) => ({ studentId: Number(studentId), status }));
    run(async () => {
      await api(`/faculty/sections/${sectionId}/attendance`, {
        method: 'PUT',
        body: { date: selected.date, type: selected.type, records },
      });
      await sheet.reload();
      onSaved(); // refresh term attendance rates and taken classes
    }, `${sessionName(selected.type)} attendance saved for ${longDate(selected.date)}`);
  };

  const discardOk = () => !changed || window.confirm('You have unsaved attendance changes. Discard them?');

  function changeWeek(next) {
    if (next < firstWeek || next > lastWeek || next === week || !discardOk()) return;
    setWeek(next);
    setSelected(latestHeld(classesInWeek(section, next), today));
  }

  function choose(c) {
    if (selected?.date === c.date && selected?.type === c.type) return;
    if (discardOk()) setSelected(c);
  }

  return (
    <section className="card">
      <div className="toolbar">
        <div className="date-stepper">
          <button className="button small" onClick={() => changeWeek(shiftDate(week, -7))} disabled={week <= firstWeek} aria-label="Previous week">
            ‹
          </button>
          <strong className="week-label">
            Week {weekNumber} <span className="muted">· {shortDate(week)} – {shortDate(shiftDate(week, 4))}</span>
          </strong>
          <button className="button small" onClick={() => changeWeek(shiftDate(week, 7))} disabled={week >= lastWeek} aria-label="Next week">
            ›
          </button>
          {thisWeek >= firstWeek && thisWeek <= lastWeek && (
            <button className="button small" onClick={() => changeWeek(thisWeek)} disabled={week === thisWeek}>
              This week
            </button>
          )}
        </div>
      </div>

      {classes.length === 0 ? (
        <p className="muted small">No classes this week.</p>
      ) : (
        <div className="week-classes" role="group" aria-label="Classes this week">
          {classes.map((c) => {
            const upcoming = c.date > today;
            const marked = takenFor(c);
            const active = selected?.date === c.date && selected?.type === c.type;
            return (
              <button
                key={`${c.date}|${c.type}`}
                className={`week-class ${active ? 'active' : ''}`}
                disabled={upcoming}
                onClick={() => choose(c)}
                aria-pressed={active}
              >
                <strong>
                  {DAY_NAMES[weekdayOf(c.date) - 1]} {shortDate(c.date)}
                </strong>
                <small>
                  {c.startTime}–{c.endTime}
                  {parts.length > 1 && ` · ${sessionName(c.type)}`}
                </small>
                <small className={upcoming ? 'muted' : marked ? 'text-success' : 'text-warning'}>
                  {upcoming ? 'Upcoming' : marked ? `✓ Taken (${marked})` : 'Not taken yet'}
                </small>
              </button>
            );
          })}
        </div>
      )}

      {selected ? (
        <Loader state={sheet}>
          {sheet.data?.length === 0 ? (
            <EmptyState icon="👥" title="No approved students yet" />
          ) : (
            <>
              <div className="toolbar">
                <strong>
                  {longDate(selected.date)}
                  {parts.length > 1 && ` · ${sessionName(selected.type)}`}
                </strong>
                <button className="button small" onClick={() => markAll('present')}>
                  Mark everyone present
                </button>
                <span className="muted small">
                  {counts.map(([label, n]) => `${label} ${n}`).join(' · ')}
                  {unmarked > 0 && ` · Not marked ${unmarked}`}
                </span>
              </div>
              <table>
                <thead>
                  <tr>
                    <th>Student no.</th>
                    <th>Name</th>
                    <th title={`Required: ${COURSE_KINDS[section.kind].attendance}`}>Term attendance</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {sheet.data?.map((r) => (
                    <tr key={r.studentId} className={(statuses[r.studentId] ?? '') !== original[r.studentId] ? 'row-dirty' : undefined}>
                      <td>{r.studentNumber}</td>
                      <td>{r.name}</td>
                      <td>
                        <span className="term-parts">
                          {termParts(r.studentId).map((p) => (
                            <span
                              key={p.type}
                              className={p.below ? 'text-danger' : p.rate == null ? 'muted' : undefined}
                              title={`${SESSION_LABELS[p.type]}: ${p.present + p.excused} of ${p.sessions} attended, minimum ${p.min}%`}
                            >
                              {parts.length > 1 && <small>{p.type === 'lab' ? 'Lab' : 'Lec'} </small>}
                              {p.rate == null ? '—' : `${p.rate}%`}
                              {p.below && ' ⚠'}
                            </span>
                          ))}
                        </span>
                      </td>
                      <td>
                        <div className="segmented">
                          {ATTENDANCE.map(([value, label]) => (
                            <button
                              key={value}
                              type="button"
                              className={statuses[r.studentId] === value ? `seg active seg-${value}` : 'seg'}
                              onClick={() => setStatuses({ ...statuses, [r.studentId]: value })}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <SaveBar changed={changed} busy={busy} onSave={save} onDiscard={() => setStatuses(original)} noun="change" />
            </>
          )}
        </Loader>
      ) : (
        classes.some((c) => c.date <= today) && <p className="muted small">Choose a class above to take its attendance.</p>
      )}
    </section>
  );
}

function SettingsTab({ section, onSaved }) {
  const { busy, run } = useAction();
  const [capacity, setCapacity] = useState(section.capacity);
  const value = Number(capacity) || 0;
  const tooLow = value < section.enrolled;

  async function submit(event) {
    event.preventDefault();
    await run(async () => {
      await api(`/faculty/sections/${section.id}`, { method: 'PATCH', body: { capacity: value } });
      onSaved();
    }, 'Capacity updated');
  }

  return (
    <form className="card form" onSubmit={submit}>
      <h2>Enrollment capacity</h2>
      <div className="capacity-row">
        <button type="button" className="button" onClick={() => setCapacity(Math.max(1, value - 5))}>
          −5
        </button>
        <input
          className="capacity-input"
          type="number"
          min={1}
          max={500}
          value={capacity}
          onChange={(e) => setCapacity(e.target.value)}
          required
        />
        <button type="button" className="button" onClick={() => setCapacity(Math.min(500, value + 5))}>
          +5
        </button>
      </div>
      <SeatMeter taken={section.enrolled} capacity={Math.max(value, 1)} />
      <p className={tooLow ? 'text-danger small' : 'muted small'}>
        {section.enrolled} students are registered or awaiting approval
        {tooLow && ' — capacity cannot be lower than that'}.
      </p>
      <div>
        <button className="button primary" disabled={busy || tooLow || value === section.capacity}>
          Save capacity
        </button>
      </div>
    </form>
  );
}
