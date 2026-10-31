import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CATEGORIES, COURSE_KINDS, SESSION_LABELS, attendanceStatus } from '../grading.js';

/** Shows how a course counts in the student's program, e.g. "Area Elective". */
export function CategoryBadge({ category, short = false }) {
  const info = CATEGORIES[category];
  if (!info) return null;
  return (
    <span className={`badge cat-${info.kind}`} title={info.label}>
      {short ? info.short : info.label}
    </span>
  );
}

/** Marks courses with lab hours: "Lab" or "Lecture + Lab"; nothing for lecture-only courses. */
export function KindBadge({ kind, withAttendance = false }) {
  const info = COURSE_KINDS[kind];
  if (!info?.badge) return null;
  return (
    <span className="badge badge-lab" title={`${info.label} · attendance required: ${info.attendance}`}>
      {info.badge}
      {withAttendance && ` · ${info.attendance}`}
    </span>
  );
}

export const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const FULL_DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export const formatMeetings = (meetings = []) =>
  meetings.length
    ? meetings.map((m) => `${DAY_NAMES[m.day - 1]} ${m.startTime}–${m.endTime}${m.type === 'lab' ? ' (lab)' : ''}`).join(', ')
    : 'TBA';

/** The room a meeting is held in: its own (e.g. a lab), else the section's. */
export const roomOf = (meeting, section) => meeting.room ?? section.room ?? null;

/** A section's rooms in one line: "A102", or "A102 · Lab LAB-A102" when labs are held elsewhere. */
export function formatRooms(section, empty = 'TBA') {
  const parts = [];
  for (const type of ['lecture', 'lab']) {
    const rooms = [...new Set(section.meetings?.filter((m) => m.type === type).map((m) => roomOf(m, section)).filter(Boolean))];
    for (const room of rooms) if (!parts.some((p) => p.room === room)) parts.push({ type, room });
  }
  if (!parts.length) return section.room ?? empty;
  if (parts.length === 1) return parts[0].room;
  return parts.map((p) => (p.type === 'lab' ? `Lab ${p.room}` : p.room)).join(' · ');
}

export const formatGpa = (gpa) => (gpa == null ? '—' : gpa.toFixed(2));

export const formatDate = (value) =>
  new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/** "3 hours ago", "2 days ago", or a date for anything older than a week. */
export function timeAgo(value) {
  const seconds = (Date.now() - new Date(value).getTime()) / 1000;
  if (seconds < 60) return 'just now';
  const units = [
    [3600, 60, 'minute'],
    [86400, 3600, 'hour'],
    [604800, 86400, 'day'],
  ];
  for (const [limit, size, name] of units) {
    if (seconds < limit) {
      const n = Math.floor(seconds / size);
      return `${n} ${name}${n === 1 ? '' : 's'} ago`;
    }
  }
  return formatDate(value);
}

/** Monday = 1 … Sunday = 7, matching SectionMeetings.DayOfWeek. */
export const todayNumber = () => ((new Date().getDay() + 6) % 7) + 1;

/** Meetings of the given sections on `day`, sorted by start time. */
export const meetingsOn = (sections, day) =>
  sections
    .flatMap((s) => s.meetings.filter((m) => m.day === day).map((m) => ({ ...m, section: s })))
    .sort((a, b) => a.startTime.localeCompare(b.startTime));

export function PageHeader({ title, subtitle, children, back }) {
  return (
    <header className="page-header">
      <div>
        {back && (
          <Link className="back-link" to={back.to}>
            ← {back.label}
          </Link>
        )}
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
      </div>
      {children && <div className="page-actions">{children}</div>}
    </header>
  );
}

/** Shows a skeleton while loading and the error if there is one, otherwise renders children. */
export function Loader({ state, children, rows = 4 }) {
  if (state.error) return <div className="alert alert-error">{state.error}</div>;
  if (!state.data) {
    return (
      <div className="skeleton-group" aria-label="Loading">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="skeleton" style={{ width: `${90 - (i % 3) * 15}%` }} />
        ))}
      </div>
    );
  }
  return children;
}

export function EmptyState({ icon = '○', title, children }) {
  return (
    <div className="empty">
      <span className="empty-icon">{icon}</span>
      <strong>{title}</strong>
      {children && <p className="muted">{children}</p>}
    </div>
  );
}

const STATUS_LABELS = {
  draft: 'Not sent yet',
  pending: 'Awaiting approval',
  approved: 'Registered',
  rejected: 'Rejected',
  dropped: 'Dropped',
};

export function StatusBadge({ status }) {
  return <span className={`badge badge-${status}`}>{STATUS_LABELS[status] ?? status}</span>;
}

/** Counts up to `value` when it first appears. */
function AnimatedNumber({ value, decimals = 0 }) {
  const [shown, setShown] = useState(typeof value === 'number' ? 0 : value);
  useEffect(() => {
    if (typeof value !== 'number') return setShown(value);
    const start = performance.now();
    let frame;
    const step = (now) => {
      const progress = Math.min((now - start) / 600, 1);
      const eased = 1 - (1 - progress) ** 3;
      setShown((value * eased).toFixed(decimals));
      if (progress < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [value, decimals]);
  return shown;
}

/** `value` may be a number (animated) or text. `to` makes the card a link. */
export function StatCard({ label, value, decimals, hint, to, tone }) {
  const body = (
    <>
      <span className="stat-label">{label}</span>
      <span className={`stat-value ${tone ? `tone-${tone}` : ''}`}>
        <AnimatedNumber value={value} decimals={decimals} />
      </span>
      {hint && <span className="stat-hint">{hint}</span>}
    </>
  );
  return to ? (
    <Link className="stat stat-link" to={to}>
      {body}
    </Link>
  ) : (
    <div className="stat">{body}</div>
  );
}

/** Clickable table header for useSort(). */
export function SortHeader({ label, field, sort, onSort, className }) {
  const active = sort.key === field;
  return (
    <th className={className}>
      <button className={`sort-button ${active ? 'active' : ''}`} onClick={() => onSort(field)}>
        {label}
        <span className="sort-arrow">{active ? (sort.direction === 'asc' ? '▲' : '▼') : '↕'}</span>
      </button>
    </th>
  );
}

export function SeatMeter({ taken, capacity }) {
  const ratio = Math.min(taken / capacity, 1);
  const tone = ratio >= 1 ? 'danger' : ratio >= 0.8 ? 'warning' : '';
  return (
    <div className="seat-meter" title={`${capacity - taken} seats left`}>
      <div className="meter">
        <div className={`meter-fill ${tone}`} style={{ width: `${ratio * 100}%` }} />
      </div>
      <span className="small">
        {taken}/{capacity}
      </span>
    </div>
  );
}

/** Sticky bar that turns dark while there are unsaved edits. */
export function SaveBar({ changed, busy, onSave, onDiscard, noun, children, saveLabel = 'Save', summary, saveDisabled = false }) {
  return (
    <div className={`save-bar ${changed ? 'visible' : ''}`}>
      <span>{summary ?? (changed ? `${changed} unsaved ${noun}${changed === 1 ? '' : 's'}` : 'All changes saved')}</span>
      <div className="form-actions">
        {children}
        <button className="button" disabled={!changed || busy} onClick={onDiscard}>
          Discard
        </button>
        <button className="button primary" disabled={!changed || busy || saveDisabled} onClick={onSave}>
          {busy ? 'Saving…' : saveLabel}
        </button>
      </div>
    </div>
  );
}

export function Tabs({ tabs, active, onChange }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map(({ key, label, count }) => (
        <button
          key={key}
          role="tab"
          aria-selected={active === key}
          className={active === key ? 'tab active' : 'tab'}
          onClick={() => onChange(key)}
        >
          {label}
          {count > 0 && <span className="tab-count">{count}</span>}
        </button>
      ))}
    </div>
  );
}

/** Text search with an icon and a clear button. */
export function SearchBar({ value, onChange, placeholder = 'Search…', autoFocus = false }) {
  return (
    <div className="search-bar">
      <span className="search-icon" aria-hidden>
        ⌕
      </span>
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder} autoFocus={autoFocus} />
      {value && (
        <button type="button" className="search-clear" onClick={() => onChange('')} aria-label="Clear search">
          ×
        </button>
      )}
    </div>
  );
}

/**
 * Dropdown of the departments that appear in `rows` (each with `department` code and optional
 * `departmentName` / `facultyName`), grouped by faculty when known. '' means all departments.
 */
export function DepartmentFilter({ rows, value, onChange }) {
  const departments = [...new Map(rows.map((r) => [r.department, r])).values()].sort((a, b) => a.department.localeCompare(b.department));
  const faculties = [...new Set(departments.map((d) => d.facultyName ?? ''))].sort();
  const option = (d) => (
    <option key={d.department} value={d.department}>
      {d.department}
      {d.departmentName ? ` — ${d.departmentName}` : ''}
    </option>
  );
  return (
    <select className="department-filter" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Department">
      <option value="">All departments</option>
      {faculties.length > 1
        ? faculties.map((f) => (
            <optgroup key={f} label={f || 'University-wide'}>
              {departments.filter((d) => (d.facultyName ?? '') === f).map(option)}
            </optgroup>
          ))
        : departments.map(option)}
    </select>
  );
}

/** Attendance at a glance: green "Fine", orange with the at-risk percentage, or red "Fail". */
export function AttendanceChip({ parts }) {
  const status = attendanceStatus(parts);
  const detail = parts
    .filter((p) => p.rate != null)
    .map((p) => `${SESSION_LABELS[p.type]}: ${p.rate}% (minimum ${p.min}%)`)
    .join(' · ');
  if (status.level === 'none') return <span className="att-chip att-chip-none">No sessions yet</span>;
  return (
    <span className={`att-chip att-chip-${status.level}`} title={detail}>
      {status.level === 'fine' ? 'Fine' : status.level === 'fail' ? 'Fail' : `${status.rate}%`}
    </span>
  );
}
