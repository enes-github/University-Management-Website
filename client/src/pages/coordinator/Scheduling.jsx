import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api.js';
import { useAuth } from '../../auth.jsx';
import { Modal, useConfirm } from '../../components/feedback.jsx';
import { useAction, useApi } from '../../hooks.js';
import SearchSelect from '../../components/SearchSelect.jsx';
import WeeklySchedule from '../../components/WeeklySchedule.jsx';
import { DAY_NAMES, EmptyState, KindBadge, Loader, SearchBar, StatCard, Tabs } from '../../components/ui.jsx';

/** One meeting as "Mon 09:00–10:50 · CR120", with a lab marked. */
export const meetingLine = (m) => `${DAY_NAMES[m.day - 1]} ${m.startTime}–${m.endTime} · ${m.room}${m.type === 'lab' ? ' (lab)' : ''}`;

/** A lecturer's name in a recommendation, marked when their branch is still a placeholder. */
export function InstructorCell({ option }) {
  if (!option.instructor) return <span className="badge badge-pending">No instructor</span>;
  return (
    <>
      {option.instructor}
      {option.branchSource === 'guess' && (
        <span className="badge badge-pending schedule-badge" title="This branch is a placeholder. Confirm it on the Instructors tab.">
          Branch unconfirmed
        </span>
      )}
    </>
  );
}

/** The overlay behind the Recommended button: recommendations and everything they depend on. */
export default function SchedulingOverlay({ termId, termName, onClose, onChanged }) {
  const { user } = useAuth();
  const isAdmin = user.role === 'admin';
  const departments = useApi('/departments');
  const [chosenFaculty, setChosenFaculty] = useState(null);
  const [tab, setTab] = useState('plan');

  const faculties = useMemo(
    () => [...new Map((departments.data ?? []).filter((d) => d.facultyId).map((d) => [d.facultyId, { id: d.facultyId, code: d.faculty, name: d.facultyName }])).values()],
    [departments.data],
  );
  // Admins choose a faculty, starting with Engineering, the first with rooms; others work in their own.
  const facultyId = chosenFaculty ?? faculties.find((f) => f.code === 'ENGR')?.id ?? faculties[0]?.id;
  const ownFaculty = isAdmin ? faculties.find((f) => f.id === facultyId) : faculties.find((f) => f.name === user.facultyName);
  const facultyParam = isAdmin && facultyId ? `&facultyId=${facultyId}` : '';
  const ready = Boolean(termId) && (!isAdmin || Boolean(facultyId));
  const shared = { termId, facultyId, facultyParam, isAdmin };

  return (
    <Modal title="Recommended schedule" onClose={onClose} size="xlarge">
      <div className="schedule-overlay-head">
        <p className="muted grow">
          {ownFaculty?.name ?? 'Your faculty'}
          {termName ? `, ${termName}` : ''}. Nothing changes until you apply it.
        </p>
        {isAdmin && (
          <select value={facultyId ?? ''} onChange={(e) => setChosenFaculty(Number(e.target.value))} aria-label="Faculty">
            {faculties.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        )}
      </div>

      <Tabs
        active={tab}
        onChange={setTab}
        tabs={[
          { key: 'plan', label: 'Recommendations' },
          { key: 'week', label: 'Room & instructor weeks' },
          { key: 'rooms', label: 'Rooms' },
          { key: 'people', label: 'Instructors' },
          { key: 'rules', label: 'Settings' },
        ]}
      />
      {ready && tab === 'plan' && <PlanTab {...shared} onChanged={onChanged} />}
      {ready && tab === 'week' && <WeekTab {...shared} />}
      {ready && tab === 'rooms' && <RoomsTab {...shared} />}
      {ready && tab === 'people' && <PeopleTab {...shared} departments={(departments.data ?? []).filter((d) => d.facultyId === ownFaculty?.id)} />}
      {ready && tab === 'rules' && <SettingsTab {...shared} />}
    </Modal>
  );
}

const SETTING_FIELDS = [
  ['dayStart', 'First class starts at', 'The first class period of the day', 'time'],
  ['dayEnd', 'Last class ends at', 'Classes finish by this time', 'time'],
  ['classMinutes', 'Class length', 'Minutes in one class period', 'number', 20, 240],
  ['breakMinutes', 'Break between classes', 'Minutes', 'number', 0, 60],
  ['eveningFrom', 'Late hours start at', 'Avoided when possible', 'time'],
  ['maxHours', 'Lecturer limit', 'Teaching hours a week', 'number', 1, 40],
  ['assistantMaxHours', 'Research assistant limit', 'Teaching hours a week', 'number', 1, 40],
  ['deanMaxHours', 'Dean limit', 'Teaching hours a week', 'number', 1, 40],
];

/** The rules recommendations follow in this faculty. */
function SettingsTab({ facultyId, facultyParam, isAdmin }) {
  const settings = useApi(`/coordinator/schedule/settings?x=1${facultyParam}`);
  const { busy, run } = useAction();
  const [draft, setDraft] = useState(null);
  useEffect(() => {
    if (settings.data) setDraft(settings.data);
  }, [settings.data]);

  async function save(event) {
    event.preventDefault();
    const body = Object.fromEntries(SETTING_FIELDS.map(([field, , , type]) => [field, type === 'number' ? Number(draft[field]) : draft[field]]));
    await run(async () => {
      await api('/coordinator/schedule/settings', { method: 'PUT', body: { ...body, ...(isAdmin && { facultyId }) } });
      await settings.reload();
    }, 'Settings saved');
  }

  return (
    <section className="card">
      <p className="muted">New recommendations follow these rules. Classes already on the timetable aren&apos;t changed by saving them.</p>
      <Loader state={settings} rows={4}>
        {draft && (
          <form className="form" onSubmit={save}>
            <div className="schedule-settings">
              {SETTING_FIELDS.map(([field, label, hint, type, min, max]) => (
                <label key={field}>
                  {label}
                  <input type={type} step={type === 'time' ? 60 : 1} min={min} max={max} value={draft[field]} onChange={(e) => setDraft({ ...draft, [field]: e.target.value })} required />
                  <span className="field-hint">{hint}</span>
                </label>
              ))}
            </div>
            <div className="form-actions">
              <button type="button" className="button" disabled={busy} onClick={() => setDraft({ ...draft, ...settings.data.defaults })}>
                Use defaults
              </button>
              <button className="button primary" disabled={busy}>
                {busy ? 'Saving…' : 'Save settings'}
              </button>
            </div>
          </form>
        )}
      </Loader>
    </section>
  );
}

// Which recommendations each filter shows.
const PLAN_FILTERS = [
  ['all', 'All', () => true],
  ['create', 'New sections', (i) => i.action === 'create' && !i.optional],
  ['update', 'Existing sections', (i) => i.action === 'update' && !i.optional],
  ['improve', 'Improvements', (i) => i.optional],
  ['unconfirmed', 'Branch unconfirmed', (i) => i.branchSource === 'guess'],
];

function PlanTab({ termId, facultyId, facultyParam, isAdmin, onChanged }) {
  const plan = useApi(`/coordinator/schedule/plan?termId=${termId}${facultyParam}`);
  const { busy, run } = useAction();
  const confirm = useConfirm();
  // Required items start ticked and optional improvements unticked; this holds the ones changed from that.
  const [flipped, setFlipped] = useState(() => new Set());
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const data = plan.data;
  const items = data?.items ?? [];
  const q = search.trim().toLowerCase();
  const matches = PLAN_FILTERS.find(([value]) => value === filter)[2];
  const shown = items.filter(
    (i) =>
      matches(i) &&
      (!q || i.code.toLowerCase().includes(q) || i.title.toLowerCase().includes(q) || (i.instructor ?? '').toLowerCase().includes(q)),
  );
  const isOn = (i) => flipped.has(i.key) !== !i.optional;
  const chosen = items.filter(isOn);
  const allShownOn = shown.length > 0 && shown.every(isOn);
  const setOn = (list, on) =>
    setFlipped((set) => {
      const next = new Set(set);
      for (const i of list) {
        if (on === !i.optional) next.delete(i.key);
        else next.add(i.key);
      }
      return next;
    });

  async function apply() {
    const created = chosen.filter((i) => i.action === 'create').length;
    const ok = await confirm({
      title: `Apply ${chosen.length} recommendation${chosen.length === 1 ? '' : 's'}?`,
      message: `${created} new section${created === 1 ? '' : 's'} will open and ${chosen.length - created} existing section${chosen.length - created === 1 ? '' : 's'} will change. If anything has changed since these were generated, nothing is applied.`,
      confirmLabel: 'Apply',
    });
    if (!ok) return;
    const done = await run(() => api('/coordinator/schedule/apply', { method: 'POST', body: { termId, items: chosen, ...(isAdmin && { facultyId }) } }), 'Timetable updated');
    if (done) {
      setFlipped(new Set());
      plan.reload();
      onChanged?.();
    }
  }

  return (
    <Loader state={plan} rows={6}>
      {data && (
        <>
          <div className="stats">
            <StatCard label="Sections this term" value={data.before.sections} hint={data.after.sections !== data.before.sections ? `${data.after.sections} with these applied` : undefined} />
            <StatCard label="Need a listed room" value={data.before.missingRoom} tone={data.before.missingRoom ? 'warning' : undefined} />
            <StatCard label="Need an instructor" value={data.before.missingInstructor} hint={items.length ? `${data.after.withoutInstructor} left after this` : undefined} tone={data.before.missingInstructor ? 'warning' : undefined} />
            <StatCard label="Instructors with no classes" value={data.before.idleInstructors} hint={`of ${data.before.instructors}; ${data.after.idleInstructors} after this`} tone={data.before.idleInstructors ? 'warning' : undefined} />
            <StatCard label="Room hours used" value={data.roomHours.used} hint={`of ${data.roomHours.available} a week, with these applied`} />
          </div>

          {data.noRooms && <div className="alert alert-error">Your faculty has no rooms listed yet. Add them on the Rooms tab to get recommendations.</div>}

          {data.unplaced.length > 0 && (
            <div className="alert alert-error schedule-alert">
              <strong>Couldn&apos;t place these:</strong>
              <ul>
                {data.unplaced.map((u) => (
                  <li key={u.what}>
                    <strong>{u.what}</strong>: {u.why}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <section className="card">
            {items.length === 0 ? (
              !data.noRooms && (
                <EmptyState icon="✓" title="Nothing to recommend">
                  Every section has a listed room, every instructor who can be matched has classes, and no improvement fits the current rules.
                </EmptyState>
              )
            ) : (
              <>
                <div className="filters">
                  <SearchBar placeholder="Search course or instructor…" value={search} onChange={setSearch} />
                  <div className="chips">
                    {PLAN_FILTERS.filter(([value, , test]) => value === filter || items.some(test)).map(([value, label]) => (
                      <button key={value} className={filter === value ? 'chip active' : 'chip'} onClick={() => setFilter(value)}>
                        {label}
                      </button>
                    ))}
                  </div>
                  <span className="grow" />
                  <button className="button primary" disabled={busy || chosen.length === 0} onClick={apply}>
                    {busy ? 'Applying…' : `Apply ${chosen.length} selected`}
                  </button>
                </div>
                {items.some((i) => i.optional) && <p className="muted small">The timetable already works, so improvements are optional and start unticked. Tick the ones you want.</p>}
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>
                          <input type="checkbox" checked={allShownOn} onChange={(e) => setOn(shown, e.target.checked)} aria-label="Tick everything shown" />
                        </th>
                        <th>Course</th>
                        <th>Instructor</th>
                        <th>Week and rooms</th>
                        <th>Why</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shown.map((i) => (
                        <tr key={i.key} className={!i.optional && !isOn(i) ? 'schedule-rejected' : ''}>
                          <td>
                            <input type="checkbox" checked={isOn(i)} onChange={(e) => setOn([i], e.target.checked)} aria-label={`Apply ${i.code} section ${i.sectionNumber}`} />
                          </td>
                          <td>
                            <strong>
                              {i.code}-{i.sectionNumber}
                            </strong>
                            {i.action === 'create' && <span className="badge badge-new schedule-badge">New</span>}
                            {i.optional && <span className="badge schedule-badge">Optional</span>}
                            <div className="small">{i.title}</div>
                            <div className="muted small">{i.capacity} seats</div>
                          </td>
                          <td>
                            <InstructorCell option={i} />
                          </td>
                          <td className="small nowrap">
                            {i.meetings.map((m) => (
                              <div key={`${m.day}${m.startTime}`}>{meetingLine(m)}</div>
                            ))}
                          </td>
                          <td className="small">
                            <div>{i.reason}</div>
                            {i.action !== 'create' && i.changes.length > 0 && <div className="muted">{i.changes.join(' · ')}</div>}
                            {i.warnings.map((w) => (
                              <div className="text-danger" key={w}>
                                ⚠ {w}
                              </div>
                            ))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        </>
      )}
    </Loader>
  );
}

/** One room's or one instructor's week, to see what is free. */
function WeekTab({ termId, facultyId, facultyParam, isAdmin }) {
  const rooms = useApi(`/coordinator/schedule/rooms?x=1${facultyParam}`);
  const people = useApi(`/coordinator/schedule/instructors?termId=${termId}${facultyParam}`);
  const sections = useApi(`/coordinator/sections?termId=${termId}&rooms=true`);
  const [room, setRoom] = useState('');
  const [personId, setPersonId] = useState('');
  useEffect(() => {
    if (!room && !personId && rooms.data?.[0]) setRoom(rooms.data[0].code);
  }, [rooms.data, room, personId]);

  const list = (sections.data ?? []).filter((s) => !isAdmin || s.facultyId === facultyId);
  const blocks = personId
    ? list.filter((s) => s.instructorId === Number(personId))
    : list.map((s) => ({ ...s, meetings: s.meetings.filter((m) => (m.room ?? s.room) === room) })).filter((s) => s.meetings.length);
  const hours = blocks.flatMap((s) => s.meetings).length;

  return (
    <section className="card">
      <div className="filters">
        <label className="inline-field">
          Room
          <select
            value={room}
            onChange={(e) => {
              setRoom(e.target.value);
              setPersonId('');
            }}
          >
            <option value="">—</option>
            {rooms.data?.map((r) => (
              <option key={r.id} value={r.code}>
                {r.code} ({r.seats} seats)
              </option>
            ))}
          </select>
        </label>
        <label className="inline-field">
          Instructor
          <SearchSelect
            value={personId}
            onChange={(v) => {
              setPersonId(v);
              if (v) setRoom('');
            }}
            emptyLabel="Choose an instructor"
            placeholder="Search instructors…"
            options={(people.data ?? []).map((p) => ({ value: p.id, label: p.name, hint: `${p.hours} h` }))}
          />
        </label>
        <span className="muted small">{hours} meetings a week</span>
      </div>
      <Loader state={sections} rows={6}>
        <WeeklySchedule sections={blocks} />
      </Loader>
    </section>
  );
}

function RoomsTab({ facultyId, facultyParam, isAdmin }) {
  const rooms = useApi(`/coordinator/schedule/rooms?x=1${facultyParam}`);
  const { busy, run } = useAction();
  const [draft, setDraft] = useState({ code: '', seats: 40, kind: 'classroom' });
  const [editingId, setEditingId] = useState(null);
  const extra = isAdmin ? { facultyId } : {};

  const save = async (room, changes) => {
    const ok = await run(async () => {
      await api(`/coordinator/schedule/rooms/${room.id}`, { method: 'PUT', body: { ...changes, ...extra } });
      await rooms.reload();
    }, `Room ${changes.code} saved`);
    if (ok) setEditingId(null);
  };

  async function add(event) {
    event.preventDefault();
    const ok = await run(async () => {
      await api('/coordinator/schedule/rooms', { method: 'POST', body: { ...draft, seats: Number(draft.seats), ...extra } });
      await rooms.reload();
    }, 'Room added');
    if (ok) setDraft({ code: '', seats: 40, kind: 'classroom' });
  }

  return (
    <section className="card">
      <p className="muted">Recommendations only use rooms listed here that are in use. A section can&apos;t have more seats than its room.</p>
      <Loader state={rooms} rows={4}>
        <table>
          <thead>
            <tr>
              <th>Room</th>
              <th>Type</th>
              <th>Seats</th>
              <th>Status</th>
              <th aria-label="Actions"></th>
            </tr>
          </thead>
          <tbody>
            {rooms.data?.map((r) =>
              editingId === r.id ? (
                <RoomEditRow key={r.id} room={r} busy={busy} onSave={(changes) => save(r, changes)} onCancel={() => setEditingId(null)} />
              ) : (
                <tr key={r.id} className={r.isActive ? '' : 'schedule-rejected'}>
                  <td>
                    <strong>{r.code}</strong>
                  </td>
                  <td>{r.kind === 'lab' ? 'Lab' : 'Classroom'}</td>
                  <td>{r.seats}</td>
                  <td>{r.isActive ? <span className="badge badge-approved">In use</span> : <span className="badge badge-dropped">Not in use</span>}</td>
                  <td className="schedule-row-actions">
                    <button className="button small" disabled={busy} onClick={() => setEditingId(r.id)}>
                      Edit
                    </button>
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </Loader>
      <form className="schedule-add-room" onSubmit={add}>
        <input value={draft.code} onChange={(e) => setDraft({ ...draft, code: e.target.value })} placeholder="Room code, e.g. CR127" maxLength={20} required aria-label="Room code" />
        <select value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value })} aria-label="Room type">
          <option value="classroom">Classroom</option>
          <option value="lab">Lab</option>
        </select>
        <input type="number" min={1} max={1000} value={draft.seats} onChange={(e) => setDraft({ ...draft, seats: e.target.value })} required aria-label="Seats" />
        <button className="button" disabled={busy}>
          + Add room
        </button>
      </form>
    </section>
  );
}

/** A room's row while it is being edited. A new code also follows to the sections held there. */
function RoomEditRow({ room, busy, onSave, onCancel }) {
  const [draft, setDraft] = useState({ code: room.code, kind: room.kind, seats: room.seats, isActive: room.isActive });
  const valid = draft.code.trim() && Number(draft.seats) >= 1 && Number(draft.seats) <= 1000;
  return (
    <tr>
      <td>
        <input className="schedule-room-code" value={draft.code} maxLength={20} onChange={(e) => setDraft({ ...draft, code: e.target.value })} aria-label="Room code" autoFocus />
      </td>
      <td>
        <select value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value })} aria-label={`Type of ${room.code}`}>
          <option value="classroom">Classroom</option>
          <option value="lab">Lab</option>
        </select>
      </td>
      <td>
        <input type="number" className="schedule-seats" min={1} max={1000} value={draft.seats} onChange={(e) => setDraft({ ...draft, seats: e.target.value })} aria-label={`Seats in ${room.code}`} />
      </td>
      <td>
        <label className="switch">
          <input type="checkbox" checked={draft.isActive} onChange={(e) => setDraft({ ...draft, isActive: e.target.checked })} />
          <span className="switch-track" />
          In use
        </label>
      </td>
      <td className="schedule-row-actions">
        <button className="button small" disabled={busy} onClick={onCancel}>
          Cancel
        </button>{' '}
        <button className="button small primary" disabled={busy || !valid} onClick={() => onSave({ ...draft, code: draft.code.trim().toUpperCase(), seats: Number(draft.seats) })}>
          Save
        </button>
      </td>
    </tr>
  );
}

function PeopleTab({ termId, facultyId, facultyParam, isAdmin, departments }) {
  const people = useApi(`/coordinator/schedule/instructors?termId=${termId}${facultyParam}`);
  const { busy, run } = useAction();
  const [search, setSearch] = useState('');
  const [unconfirmedOnly, setUnconfirmedOnly] = useState(false);
  const q = search.trim().toLowerCase();
  const list = (people.data ?? []).filter(
    (p) => (!q || p.name.toLowerCase().includes(q) || p.branches.some((b) => b.code.toLowerCase().includes(q))) && (!unconfirmedOnly || p.branches.some((b) => b.source === 'guess') || !p.branches.length),
  );

  const setBranches = (person, codes, confirm = []) =>
    run(async () => {
      await api(`/coordinator/schedule/instructors/${person.id}/branches`, { method: 'PUT', body: { branches: codes, confirm, ...(isAdmin && { facultyId }) } });
      await people.reload();
    }, `${person.name}'s branches saved`);
  const extras = (person) => person.branches.filter((b) => !b.own).map((b) => b.code);

  return (
    <section className="card">
      <p className="muted">
        A lecturer is recommended for courses of their branches. <span className="badge badge-pending">Unconfirmed</span> marks a placeholder: confirm it or deny it.
      </p>
      <div className="filters">
        <SearchBar placeholder="Search name or branch…" value={search} onChange={setSearch} />
        <label className="switch">
          <input type="checkbox" checked={unconfirmedOnly} onChange={(e) => setUnconfirmedOnly(e.target.checked)} />
          <span className="switch-track" />
          Unconfirmed only
        </label>
      </div>
      <Loader state={people} rows={8}>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Instructor</th>
                <th>Branches</th>
                <th>Sections</th>
                <th>Hours a week</th>
              </tr>
            </thead>
            <tbody>
              {list.map((p) => {
                const open = departments.filter((d) => !p.branches.some((b) => b.code === d.code));
                return (
                  <tr key={p.id}>
                    <td>{p.name}</td>
                    <td>
                      <div className="chips">
                        {p.branches.map((b) => {
                          const remove = () => setBranches(p, extras(p).filter((c) => c !== b.code));
                          return b.source === 'guess' ? (
                            <span className="branch-chip is-unconfirmed" key={b.code} title="Placeholder: not confirmed yet">
                              <span className="branch-chip-code">{b.code}</span>
                              <button type="button" className="branch-chip-action" disabled={busy} onClick={() => setBranches(p, extras(p), [b.code])} aria-label={`Confirm ${b.code} for ${p.name}`}>
                                Confirm
                              </button>
                              <button type="button" className="branch-chip-action" disabled={busy} onClick={remove} aria-label={`Deny ${b.code} for ${p.name}`}>
                                Deny
                              </button>
                            </span>
                          ) : (
                            <span className="branch-chip" key={b.code} title={b.label}>
                              <span className="branch-chip-code">{b.code}</span>
                              {!b.own && (
                                <button type="button" className="branch-chip-action" disabled={busy} onClick={remove} aria-label={`Remove ${b.code} from ${p.name}`}>
                                  Remove
                                </button>
                              )}
                            </span>
                          );
                        })}
                        <select className="schedule-add-branch" value="" disabled={busy || open.length === 0} onChange={(e) => e.target.value && setBranches(p, [...extras(p), e.target.value])} aria-label={`Add a branch for ${p.name}`}>
                          <option value="">+ Branch</option>
                          {open.map((d) => (
                            <option key={d.id} value={d.code}>
                              {d.code} — {d.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </td>
                    <td>{p.sections}</td>
                    <td>{p.hours}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Loader>
    </section>
  );
}

/** Options to choose from in the section form: pick one to fill in its time, room and instructor. */
export function RecommendPanel({ state, onUse, kind }) {
  if (state.loading) return <p className="muted small">Finding free rooms and instructors…</p>;
  if (state.error) return <div className="alert alert-error">{state.error}</div>;
  const data = state.data;
  if (!data) return null;
  if (!data.options.length) return <div className="alert alert-error">{data.note}</div>;
  return (
    <div className="recommend-list">
      <p className="muted small">
        {data.course.code} <KindBadge kind={kind} />: {data.course.blocks.map((b) => `${b.hours}h ${b.type}`).join(' + ')} a week. Best first.
      </p>
      {data.options.map((o, index) => (
        <div className="recommend-option" key={`${o.instructorId}-${index}`}>
          <div className="grow">
            <strong>
              <InstructorCell option={o} />
            </strong>
            <div className="small">{o.meetings.map(meetingLine).join(' · ')}</div>
            <div className="muted small">{o.reasons.join(' · ')}</div>
            {o.warnings.map((w) => (
              <div className="text-danger small" key={w}>
                ⚠ {w}
              </div>
            ))}
          </div>
          <button type="button" className="button small" onClick={() => onUse(o)}>
            Use this
          </button>
        </div>
      ))}
    </div>
  );
}
