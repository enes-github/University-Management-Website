import { FULL_DAY_NAMES } from './ui.jsx';

/** "Tuesday 14:00–15:00 · CMPE office 214" */
export const formatOfficeHour = (slot) =>
  `${FULL_DAY_NAMES[slot.day - 1]} ${slot.startTime}–${slot.endTime}${slot.location ? ` · ${slot.location}` : ''}`;

export function OfficeHoursList({ hours, empty = 'No office hours set yet.' }) {
  if (!hours?.length) return <p className="muted small">{empty}</p>;
  return (
    <ul className="plain-list office-hours">
      {hours.map((h) => (
        <li key={`${h.day}-${h.startTime}`}>
          <strong>{FULL_DAY_NAMES[h.day - 1]}</strong> {h.startTime}–{h.endTime}
          {h.location && <span className="muted"> · {h.location}</span>}
        </li>
      ))}
    </ul>
  );
}

/** A staff member's contact card: name, email, department and office hours. */
export function ContactCard({ heading, person, compact = false, children }) {
  if (!person) return null;
  const initials = person.name
    .split(' ')
    .filter(Boolean)
    .map((part) => part[0])
    .slice(0, 2)
    .join('');
  return (
    <section className={`card contact-card ${compact ? 'compact' : ''}`}>
      <span className="avatar">{initials}</span>
      <div className="contact-main">
        <span className="muted small">{heading}</span>
        <strong>
          {person.title ? `${person.title} ` : ''}
          {person.name}
        </strong>
        <a href={`mailto:${person.email}`}>{person.email}</a>
        {person.department && <span className="muted small">{person.department}</span>}
        {children}
      </div>
      <div className="contact-hours">
        <span className="muted small">Office hours</span>
        <OfficeHoursList hours={person.officeHours} empty="Not set yet; email to arrange a meeting." />
      </div>
    </section>
  );
}
