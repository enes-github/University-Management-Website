import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api.js';
import { useAuth } from '../../auth.jsx';
import { Modal, useConfirm } from '../../components/feedback.jsx';
import { useAction, useApi, useSort } from '../../hooks.js';
import SearchSelect from '../../components/SearchSelect.jsx';
import WeeklySchedule from '../../components/WeeklySchedule.jsx';
import SectionStudents from './SectionStudents.jsx';
import SchedulingOverlay, { RecommendPanel } from './Scheduling.jsx';
import { COURSE_KINDS, meetingTypeProblem } from '../../grading.js';
import {
  DAY_NAMES,
  EmptyState,
  FULL_DAY_NAMES,
  KindBadge,
  Loader,
  PageHeader,
  SeatMeter,
  SortHeader,
  formatMeetings,
  SearchBar,
} from '../../components/ui.jsx';

const overlaps = (a, b) => a.day === b.day && a.startTime < b.endTime && b.startTime < a.endTime;
// "cr 120", "CR-120" and "CR120" are one room.
const squeeze = (room) => (room ?? '').replace(/[\s-]/g, '').toUpperCase();

export default function ManageSections() {
  const terms = useApi('/terms');
  const [termId, setTermId] = useState(null);
  const activeTermId = termId ?? terms.data?.find((t) => t.isCurrent)?.id ?? terms.data?.[0]?.id;
  const sections = useApi(activeTermId ? `/coordinator/sections?termId=${activeTermId}` : null);
  const instructors = useApi('/coordinator/instructors');
  // Courses the faculty can open sections of: its own, university-wide ones and those in its programs.
  const courses = useApi('/coordinator/courses');
  const { user } = useAuth();
  const confirm = useConfirm();
  const { busy, run } = useAction();

  const [view, setView] = useState('list');
  const [search, setSearch] = useState('');
  const [instructorFilter, setInstructorFilter] = useState('all');
  const [attentionOnly, setAttentionOnly] = useState(false);
  const [editing, setEditing] = useState(null); // null | 'new' | section
  const [studentsOf, setStudentsOf] = useState(null); // section whose students are open
  const [recommending, setRecommending] = useState(false);

  const list = sections.data ?? [];
  const q = search.trim().toLowerCase();
  const filtered = list.filter(
    (s) =>
      (!q || s.code.toLowerCase().includes(q) || s.title.toLowerCase().includes(q) || (s.room ?? '').toLowerCase().includes(q)) &&
      (instructorFilter === 'all' ||
        (instructorFilter === 'none' ? !s.instructorId : s.instructorId === Number(instructorFilter))) &&
      (!attentionOnly ||
        !s.instructorId ||
        s.enrolled >= s.capacity ||
        s.meetings.length === 0 ||
        Boolean(meetingTypeProblem(s.kind, s.code, s.meetings))),
  );
  const { sorted, sort, toggle } = useSort(
    filtered.map((s) => ({ ...s, instructorName: s.instructor ?? '', fill: s.enrolled / s.capacity })),
    'code',
  );

  async function remove(s) {
    const ok = await confirm({
      title: `Delete ${s.code} section ${s.sectionNumber}?`,
      message: 'The section and its weekly meeting times will be removed. This cannot be undone.',
      confirmLabel: 'Delete section',
      danger: true,
    });
    if (ok) await run(() => api(`/coordinator/sections/${s.id}`, { method: 'DELETE' }).then(sections.reload), 'Section deleted');
  }

  return (
    <>
      <PageHeader
        title="Sections & Timetable"
        subtitle={
          user.role !== 'admin' && user.facultyName
            ? `${user.facultyName} · sections held for its students`
            : 'Create sections, assign instructors and rooms, and set weekly class times'
        }
      >
        <select value={activeTermId ?? ''} onChange={(e) => setTermId(Number(e.target.value))} aria-label="Term">
          {terms.data?.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
              {t.isCurrent ? ' (current)' : ''}
            </option>
          ))}
        </select>
        <button className="button" onClick={() => setRecommending(true)} disabled={!activeTermId}>
          ✨ Recommended
        </button>
        <button className="button primary" onClick={() => setEditing('new')} disabled={!activeTermId}>
          + New section
        </button>
      </PageHeader>

      <section className="card">
        <div className="filters">
          <SearchBar placeholder="Search course or room…" value={search} onChange={setSearch} />
          <SearchSelect
            ariaLabel="Instructor"
            value={instructorFilter === 'all' ? '' : instructorFilter}
            onChange={(v) => setInstructorFilter(v || 'all')}
            emptyLabel="All instructors"
            placeholder="Filter by instructor…"
            options={[{ value: 'none', label: 'No instructor assigned' }, ...instructorOptions(withSectionInstructors(instructors.data ?? [], list))]}
          />
          <label className="switch">
            <input type="checkbox" checked={attentionOnly} onChange={(e) => setAttentionOnly(e.target.checked)} />
            <span className="switch-track" />
            Needs attention
          </label>
          <div className="segmented view-toggle">
            {[
              ['list', 'List'],
              ['timetable', 'Timetable'],
            ].map(([value, label]) => (
              <button key={value} className={view === value ? 'seg active seg-view' : 'seg'} onClick={() => setView(value)}>
                {label}
              </button>
            ))}
          </div>
        </div>

        <Loader state={sections} rows={6}>
          {filtered.length === 0 ? (
            <EmptyState icon="🗓" title={list.length ? 'No sections match your filters' : 'No sections in this term yet'}>
              {!list.length && 'Use “New section” to add the first one.'}
            </EmptyState>
          ) : view === 'timetable' ? (
            <>
              <WeeklySchedule sections={filtered} />
              <p className="muted small">Tip: filter by instructor or search a room to check one person's or one room's week.</p>
            </>
          ) : (
            <table className="interactive-table">
              <thead>
                <tr>
                  <SortHeader label="Course" field="code" sort={sort} onSort={toggle} />
                  <th>Sec.</th>
                  <SortHeader label="Instructor" field="instructorName" sort={sort} onSort={toggle} />
                  <th>Schedule</th>
                  <SortHeader label="Room" field="room" sort={sort} onSort={toggle} />
                  <SortHeader label="Seats" field="fill" sort={sort} onSort={toggle} />
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((s) => (
                  <tr key={s.id} className="row-clickable" onClick={() => setEditing(s)}>
                    <td>
                      <strong>{s.code}</strong> <KindBadge kind={s.kind} />
                      <div className="small">{s.title}</div>
                    </td>
                    <td>
                      {s.sectionNumber}
                      {user.role === 'admin' && <div className="muted small" title="Faculty the section is held for">{s.faculty ?? 'University'}</div>}
                    </td>
                    <td>{s.instructor ?? <span className="badge badge-pending">Unassigned</span>}</td>
                    <td className="small">
                      {formatMeetings(s.meetings)}
                      {meetingTypeProblem(s.kind, s.code, s.meetings) && (
                        <div className="text-danger">⚠ {meetingTypeProblem(s.kind, s.code, s.meetings)}</div>
                      )}
                    </td>
                    <td>{s.room ?? '—'}</td>
                    <td>
                      <SeatMeter taken={s.enrolled} capacity={s.capacity} />
                    </td>
                    <td className="nowrap" onClick={(e) => e.stopPropagation()}>
                      <button className="button small" onClick={() => setStudentsOf(s)} disabled={!s.enrolled} title="See and move this section's students">
                        Students
                      </button>{' '}
                      <button className="button small" onClick={() => setEditing(s)}>
                        Edit
                      </button>{' '}
                      <button
                        className="button small danger"
                        disabled={busy || s.everEnrolled > 0}
                        title={s.everEnrolled > 0 ? 'Sections with registrations cannot be deleted' : 'Delete section'}
                        onClick={() => remove(s)}
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Loader>
      </section>

      {recommending && (
        <SchedulingOverlay
          termId={activeTermId}
          termName={terms.data?.find((t) => t.id === activeTermId)?.name}
          onClose={() => setRecommending(false)}
          onChanged={sections.reload}
        />
      )}

      {studentsOf && <SectionStudents sectionId={studentsOf.id} onClose={() => setStudentsOf(null)} onMoved={sections.reload} />}

      {editing && (
        <SectionForm
          section={editing === 'new' ? null : editing}
          termId={activeTermId}
          courses={courses.data ?? []}
          isAdmin={user.role === 'admin'}
          termSections={list}
          onClose={() => setEditing(null)}
          onStudents={() => {
            setStudentsOf(editing);
            setEditing(null);
          }}
          onSaved={() => {
            setEditing(null);
            sections.reload();
          }}
        />
      )}
    </>
  );
}

const EMPTY_MEETING = { day: 1, startTime: '08:30', endTime: '10:05', type: 'lecture', room: '' };

/** Adds lecturers already teaching one of `sections` who aren't in `instructors` (e.g. from another faculty). */
function withSectionInstructors(instructors, sections) {
  const known = new Set(instructors.map((i) => i.id));
  const extra = new Map();
  for (const s of sections) {
    if (s.instructorId && !known.has(s.instructorId)) extra.set(s.instructorId, { id: s.instructorId, name: s.instructor, department: '', facultyName: 'Other faculties' });
  }
  return [...instructors, ...extra.values()];
}

/** Lecturers as SearchSelect options, grouped by faculty when there is more than one. */
function instructorOptions(instructors) {
  const grouped = new Set(instructors.map((i) => i.facultyName)).size > 1;
  return [...instructors]
    .sort((a, b) => (grouped ? (a.facultyName ?? '').localeCompare(b.facultyName ?? '') : 0))
    .map((i) => ({ value: i.id, label: i.name, hint: i.department, group: grouped ? (i.facultyName ?? 'Other') : undefined }));
}

function SectionForm({ section, termId, courses, isAdmin, termSections, onClose, onStudents, onSaved }) {
  const { busy, run } = useAction();
  const isNew = !section;
  const departments = useApi(isAdmin && isNew ? '/departments' : null);
  const [form, setForm] = useState({
    facultyId: '',
    courseId: section?.courseId ?? '',
    sectionNumber: '',
    instructorId: section?.instructorId ?? '',
    capacity: section?.capacity ?? 30,
    room: section?.room ?? '',
  });
  const [meetings, setMeetings] = useState(
    section?.meetings.length
      ? section.meetings.map(({ day, startTime, endTime, type, room }) => ({ day, startTime, endTime, type: type ?? 'lecture', room: room ?? '' }))
      : [{ ...EMPTY_MEETING }],
  );
  const update = (field) => (e) => setForm({ ...form, [field]: e.target.value });
  // The faculty whose rooms and lecturers are used: an admin's choice, else the signed-in person's own.
  const scheduleFaculty = isAdmin ? (form.facultyId || section?.facultyId || null) : null;
  const facultyParam = scheduleFaculty ? `&facultyId=${scheduleFaculty}` : '';
  const listedRooms = useApi(!isAdmin || scheduleFaculty ? `/coordinator/schedule/rooms?x=1${facultyParam}` : null);
  const [advice, setAdvice] = useState({ data: null, error: null, loading: false });
  const [keepTimes, setKeepTimes] = useState(Boolean(section?.enrolled));

  async function recommend() {
    setAdvice({ data: null, error: null, loading: true });
    try {
      const target = section ? `sectionId=${section.id}` : `courseId=${form.courseId}`;
      const lecturer = form.instructorId && keepTimes ? `&instructorId=${form.instructorId}` : '';
      const data = await api(`/coordinator/schedule/recommend?termId=${termId}&${target}&capacity=${form.capacity}&keepTimes=${keepTimes}${lecturer}${facultyParam}`);
      setAdvice({ data, error: null, loading: false });
    } catch (err) {
      setAdvice({ data: null, error: err.message, loading: false });
    }
  }

  function useOption(option) {
    setForm((f) => ({ ...f, instructorId: option.instructorId ?? '', room: option.room, capacity: option.capacity }));
    setMeetings(option.meetings.map((m) => ({ ...m })));
    setAdvice({ data: null, error: null, loading: false });
  }

  // Suggest the next free section number for the chosen course.
  const nextNumber = useMemo(() => {
    const used = termSections.filter((s) => s.courseId === Number(form.courseId)).map((s) => s.sectionNumber);
    return used.length ? Math.max(...used) + 1 : 1;
  }, [termSections, form.courseId]);

  const setMeeting = (index, field, value) =>
    setMeetings((list) => list.map((m, i) => (i === index ? { ...m, [field]: field === 'day' ? Number(value) : value } : m)));

  const course = courses.find((c) => c.id === Number(form.courseId));
  // The faculty's own lecturers plus the course's faculty's (who often teach service courses), and the
  // section's current lecturer, so a change can always be undone.
  const courseId = form.courseId || section?.courseId;
  const lecturers = useApi(courseId ? `/coordinator/instructors?courseId=${courseId}` : '/coordinator/instructors');
  const instructors = withSectionInstructors(lecturers.data ?? [], section ? [section] : []);
  const faculties = [...new Map((departments.data ?? []).filter((d) => d.facultyId).map((d) => [d.facultyId, d.facultyName])).entries()];
  const kind = course?.kind ?? section?.kind ?? 'lecture';
  const code = course?.code ?? section?.code ?? 'This course';

  // Live checks against the course type and the rest of the term, mirroring the server's rules.
  const instructorId = Number(form.instructorId) || null;
  const room = form.room.trim().toUpperCase() || null;
  const others = termSections.filter((s) => s.id !== section?.id);
  const problems = [];
  const typeProblem = meetingTypeProblem(kind, code, meetings);
  if (typeProblem) problems.push(typeProblem);
  const officeHours = instructors.find((i) => i.id === instructorId)?.officeHours ?? [];
  meetings.forEach((m, i) => {
    const office = officeHours.find((h) => overlaps(h, m));
    if (office) problems.push(`The instructor holds office hours on ${DAY_NAMES[m.day - 1]} ${office.startTime}–${office.endTime}`);
    if (m.endTime <= m.startTime) problems.push(`${DAY_NAMES[m.day - 1]} ${m.startTime}: end time must be after start time`);
    meetings.slice(i + 1).forEach((n) => overlaps(m, n) && problems.push(`Two meetings overlap on ${FULL_DAY_NAMES[m.day - 1]}`));
    for (const o of others) {
      const clash = o.meetings.find((om) => overlaps(om, m));
      if (!clash) continue;
      if (instructorId && o.instructorId === instructorId) {
        problems.push(`Instructor is teaching ${o.code}-${o.sectionNumber} on ${DAY_NAMES[m.day - 1]} ${clash.startTime}–${clash.endTime}`);
      }
      const where = m.room.trim().toUpperCase() || room; // the meeting's own room, else the section's
      if (where && squeeze(clash.room ?? o.room) === squeeze(where)) {
        problems.push(`Room ${where} is used by ${o.code}-${o.sectionNumber} on ${DAY_NAMES[m.day - 1]} ${clash.startTime}–${clash.endTime}`);
      }
    }
  });

  // Seats: a listed room can't hold more than it has.
  for (const where of new Set([room, ...meetings.map((m) => m.room.trim().toUpperCase() || room)])) {
    const listed = listedRooms.data?.find((r) => squeeze(r.code) === squeeze(where));
    if (where && listed && listed.seats < Number(form.capacity)) problems.push(`Room ${listed.code} has ${listed.seats} seats, but the capacity is ${form.capacity}`);
  }

  // Timetable preview: the instructor's other sections plus this one.
  const preview = [
    ...others.filter((o) => instructorId && o.instructorId === instructorId),
    { id: 'preview', code: course?.code ?? section?.code ?? 'New', room, status: 'preview', clash: problems.length > 0, meetings },
  ];

  useEffect(() => {
    if (isNew && !form.courseId && courses[0]) setForm((f) => ({ ...f, courseId: courses[0].id }));
  }, [isNew, courses, form.courseId]);

  async function submit(event) {
    event.preventDefault();
    const body = {
      instructorId,
      capacity: Number(form.capacity),
      room,
      meetings,
      ...(isNew && {
        courseId: Number(form.courseId),
        termId,
        sectionNumber: form.sectionNumber ? Number(form.sectionNumber) : null,
        ...(isAdmin && form.facultyId && { facultyId: Number(form.facultyId) }),
      }),
    };
    const ok = await run(
      () =>
        isNew
          ? api('/coordinator/sections', { method: 'POST', body })
          : api(`/coordinator/sections/${section.id}`, { method: 'PUT', body }),
      isNew ? 'Section created' : 'Section updated',
    );
    if (ok) onSaved();
  }

  return (
    <Modal title={isNew ? 'New section' : `Edit ${section.code} · Section ${section.sectionNumber}`} onClose={onClose} size="large">
      <form className="form" onSubmit={submit}>
        <div className="form-row">
          {isNew ? (
            <>
              <label className="grow">
                Course
                <SearchSelect
                  value={form.courseId}
                  onChange={(courseId) => {
                    setForm({ ...form, courseId });
                    // Start single-type courses with matching meetings; hybrids keep what's there.
                    const picked = courses.find((c) => c.id === Number(courseId))?.kind;
                    if (picked !== 'hybrid') setMeetings((list) => list.map((m) => ({ ...m, type: picked === 'lab' ? 'lab' : 'lecture' })));
                  }}
                  placeholder="Search code or title…"
                  required
                  options={courses.map((c) => ({ value: c.id, label: `${c.code} — ${c.title}`, hint: c.department }))}
                />
              </label>
              {isAdmin && (
                <label>
                  Held for
                  <SearchSelect
                    value={form.facultyId}
                    onChange={(facultyId) => setForm({ ...form, facultyId })}
                    emptyLabel="The course's faculty"
                    placeholder="Search faculties…"
                    options={faculties.map(([value, label]) => ({ value, label }))}
                  />
                </label>
              )}
              <label>
                Section no.
                <input type="number" min={1} max={99} value={form.sectionNumber} onChange={update('sectionNumber')} placeholder={`${nextNumber} (auto)`} />
              </label>
            </>
          ) : (
            <p className="muted grow">
              {section.title} · {section.enrolled} students registered
              {section.enrolled > 0 && (
                <>
                  {' · '}
                  <button type="button" className="text-button" onClick={onStudents}>
                    See and move students →
                  </button>
                </>
              )}
            </p>
          )}
        </div>
        <div className="form-row">
          <label className="grow">
            Instructor
            <SearchSelect
              value={form.instructorId}
              onChange={(instructorId) => setForm({ ...form, instructorId })}
              emptyLabel="Not assigned yet"
              placeholder="Search lecturers…"
              options={instructorOptions(instructors)}
            />
          </label>
          <label>
            Room
            <input value={form.room} onChange={update('room')} list="listed-rooms" placeholder={listedRooms.data?.[0]?.code ?? 'A101'} maxLength={20} />
            <datalist id="listed-rooms">
              {listedRooms.data?.filter((r) => r.isActive).map((r) => (
                <option key={r.id} value={r.code}>
                  {r.kind === 'lab' ? 'Lab' : 'Classroom'}, {r.seats} seats
                </option>
              ))}
            </datalist>
          </label>
          <label>
            Capacity
            <input type="number" min={Math.max(1, section?.enrolled ?? 1)} max={500} value={form.capacity} onChange={update('capacity')} required />
          </label>
        </div>

        <div className="recommend-box">
          <div className="recommend-actions">
            <button type="button" className="button" disabled={advice.loading || !courseId} onClick={recommend}>
              ✨ Recommend time, room and instructor
            </button>
            {section?.meetings.length > 0 && (
              <label className="switch">
                <input type="checkbox" checked={keepTimes} onChange={(e) => setKeepTimes(e.target.checked)} />
                <span className="switch-track" />
                Keep its current times and instructor
              </label>
            )}
          </div>
          <RecommendPanel state={advice} onUse={useOption} kind={kind} />
        </div>

        <fieldset>
          <legend>Weekly meetings</legend>
          <span className="field-hint">
            {code} is <strong>{COURSE_KINDS[kind].label.toLowerCase()}</strong>
            {kind === 'lecture' && ': every meeting must be a lecture.'}
            {kind === 'lab' && ': every meeting must be a lab.'}
            {kind === 'hybrid' && ': it needs at least one lecture and one lab meeting.'}
          </span>
          {meetings.map((m, i) => (
            <div className="meeting-row" key={i}>
              <select value={m.day} onChange={(e) => setMeeting(i, 'day', e.target.value)} aria-label="Day">
                {FULL_DAY_NAMES.slice(0, 6).map((d, index) => (
                  <option key={d} value={index + 1}>
                    {d}
                  </option>
                ))}
              </select>
              <input type="time" step={60} value={m.startTime} onChange={(e) => setMeeting(i, 'startTime', e.target.value)} aria-label="Start" />
              <span className="muted">to</span>
              <input type="time" step={60} value={m.endTime} onChange={(e) => setMeeting(i, 'endTime', e.target.value)} aria-label="End" />
              <input
                className="meeting-room"
                value={m.room}
                onChange={(e) => setMeeting(i, 'room', e.target.value)}
                list="listed-rooms"
                placeholder={m.type === 'lab' ? 'Lab room' : room ? `${room} (section)` : 'Room'}
                maxLength={20}
                aria-label="Room for this meeting"
                title="Leave empty to use the section's room"
              />
              <select className="meeting-type" value={m.type} onChange={(e) => setMeeting(i, 'type', e.target.value)} aria-label="Meeting type">
                <option value="lecture">Lecture</option>
                <option value="lab">Lab</option>
              </select>
              <button
                type="button"
                className="icon-button"
                onClick={() => setMeetings((list) => list.filter((_, j) => j !== i))}
                disabled={meetings.length === 1}
                aria-label="Remove meeting"
              >
                ×
              </button>
            </div>
          ))}
          <button type="button" className="text-button" onClick={() =>
              setMeetings((list) => [
                ...list,
                {
                  ...EMPTY_MEETING,
                  day: Math.min((list.at(-1)?.day ?? 0) + 2, 5),
                  // Suggest what the course still needs: a lab for lab courses or hybrids without one yet.
                  type: kind === 'lab' || (kind === 'hybrid' && !list.some((m) => m.type === 'lab')) ? 'lab' : 'lecture',
                },
              ])
            }>
            + Add meeting
          </button>
        </fieldset>

        {problems.length > 0 ? (
          <div className="alert alert-error">
            <strong>Fix these before saving:</strong>
            <ul>
              {[...new Set(problems)].map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="alert alert-success">Meetings fit the course type, and nothing clashes with the instructor's classes and office hours or the room's other classes.</div>
        )}

        <details className="preview-details" open={Boolean(instructorId)}>
          <summary>Preview {instructorId ? "on the instructor's week" : 'timetable'}</summary>
          <WeeklySchedule sections={preview} />
        </details>

        <div className="form-actions">
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" disabled={busy || problems.length > 0}>
            {busy ? 'Saving…' : isNew ? 'Create section' : 'Save changes'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
