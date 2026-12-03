import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api.js';
import { useAction, useApi, useUnsavedWarning } from '../../hooks.js';
import { DAY_NAMES, FULL_DAY_NAMES, Loader, SaveBar } from '../../components/ui.jsx';

const MAX_SLOTS = 10;
const overlaps = (a, b) => a.day === b.day && a.startTime < b.endTime && b.startTime < a.endTime;
const NEW_SLOT = { day: 2, startTime: '14:00', endTime: '15:00', location: '' };

/**
 * The signed-in staff member's office hours as a draft: what is saved, what is being edited, and what is
 * wrong with it. Office hours can't overlap the person's own classes this term (`classes`); the server
 * checks this too. The draft is shared so the timetable can show it while it is edited.
 */
export function useOfficeHours(classes) {
  const saved = useApi('/office-hours');
  const { busy, run } = useAction();
  const [slots, setSlots] = useState([]);
  const original = useMemo(() => (saved.data ?? []).map((s) => ({ ...s, location: s.location ?? '' })), [saved.data]);
  useEffect(() => setSlots(original), [original]);
  const changed = JSON.stringify(slots) !== JSON.stringify(original);
  useUnsavedWarning(changed);

  // Problems per slot, mirroring the server: valid times, no overlaps, no clash with the person's classes.
  const problems = slots.map((slot, i) => {
    const label = `${DAY_NAMES[slot.day - 1]} ${slot.startTime}–${slot.endTime}`;
    if (slot.endTime <= slot.startTime) return `${label}: the end time must be after the start time`;
    if (slots.some((other, j) => j !== i && overlaps(slot, other))) return `${label} overlaps another office-hour slot`;
    for (const c of classes) {
      const meeting = c.meetings.find((m) => overlaps(m, slot));
      if (meeting) return `${label} clashes with your ${c.code}-${c.sectionNumber} class (${meeting.startTime}–${meeting.endTime})`;
    }
    return null;
  });

  const save = () =>
    run(async () => {
      await api('/office-hours', { method: 'PUT', body: { slots } });
      await saved.reload();
    }, 'Office hours saved');

  return { saved, slots, setSlots, original, changed, problems, save, busy };
}

/** Office hours as timetable blocks, marked when they clash. */
export const officeHourBlocks = ({ slots, problems }) =>
  slots.map((s, i) => ({
    id: `office-${i}`,
    code: 'Office hours',
    room: s.location || null,
    status: 'office',
    clash: Boolean(problems[i]),
    meetings: [s],
  }));

/** The office-hours form: weekday, time and place of each slot, with live clash checks. */
export default function OfficeHoursEditor({ hours }) {
  const { saved, slots, setSlots, original, changed, problems, save, busy } = hours;
  const issues = problems.filter(Boolean);
  const rows = useRef(null);
  const added = useRef(false);
  // Bring a newly added slot into view and put the cursor on its day.
  useEffect(() => {
    if (!added.current) return;
    added.current = false;
    const select = rows.current?.querySelector('.meeting-row:last-child select');
    select?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    select?.focus({ preventScroll: true });
  }, [slots.length]);
  const addSlot = () => {
    added.current = true;
    setSlots((list) => [...list, { ...NEW_SLOT, day: Math.min((list.at(-1)?.day ?? 0) + 1, 5) }]);
  };
  const set = (index, field, value) =>
    setSlots((list) => list.map((s, i) => (i === index ? { ...s, [field]: field === 'day' ? Number(value) : value } : s)));

  return (
    <section className="card office-hours-card">
      <div className="card-title-row">
        <h2>Office hours</h2>
        <span className="muted small">Shown on your timetable above, to your advisees and on your course pages</span>
      </div>
      <Loader state={saved} rows={2}>
        {slots.length === 0 && <p className="muted">You have no office hours yet. Add one to choose its day, time and place.</p>}
        <div className="office-hour-rows" ref={rows}>
          {slots.map((s, i) => (
            <div className={`meeting-row ${problems[i] ? 'has-problem' : ''}`} key={i}>
              <select value={s.day} onChange={(e) => set(i, 'day', e.target.value)} aria-label="Day">
                {FULL_DAY_NAMES.slice(0, 5).map((d, index) => (
                  <option key={d} value={index + 1}>
                    {d}
                  </option>
                ))}
              </select>
              <input type="time" step={60} value={s.startTime} onChange={(e) => set(i, 'startTime', e.target.value)} aria-label="Start" />
              <span className="muted">to</span>
              <input type="time" step={60} value={s.endTime} onChange={(e) => set(i, 'endTime', e.target.value)} aria-label="End" />
              <input
                className="grow"
                value={s.location}
                onChange={(e) => set(i, 'location', e.target.value)}
                placeholder="Where, e.g. office A-214 or Online (Teams)"
                maxLength={60}
                aria-label="Location"
              />
              <button type="button" className="icon-button" onClick={() => setSlots((list) => list.filter((_, j) => j !== i))} aria-label="Remove slot">
                ×
              </button>
            </div>
          ))}
        </div>
        <button type="button" className={`button small office-hour-add ${slots.length === 0 ? 'primary' : ''}`} disabled={slots.length >= MAX_SLOTS} onClick={addSlot}>
          {slots.length === 0 ? '+ Add office hours' : '+ Add another slot'}
        </button>
        {issues.length > 0 ? (
          <div className="alert alert-error">
            <strong>Fix these before saving:</strong>
            <ul>
              {issues.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        ) : (
          slots.length > 0 && <div className="alert alert-success">Your office hours don&apos;t clash with any of your classes this term.</div>
        )}
      </Loader>
      <SaveBar
        changed={changed ? 1 : 0}
        busy={busy}
        saveDisabled={issues.length > 0}
        onSave={save}
        onDiscard={() => setSlots(original)}
        saveLabel="Save office hours"
        summary={changed ? 'Unsaved office hours' : undefined}
      />
    </section>
  );
}
