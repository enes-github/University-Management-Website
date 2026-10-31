import { Link } from 'react-router-dom';
import { useApi } from '../../hooks.js';
import WeeklySchedule from '../../components/WeeklySchedule.jsx';
import OfficeHoursEditor, { officeHourBlocks, useOfficeHours } from './OfficeHoursEditor.jsx';
import { EmptyState, Loader, PageHeader, SeatMeter, formatMeetings, formatRooms } from '../../components/ui.jsx';

export default function MySections() {
  const sections = useApi('/faculty/sections');
  const current = sections.data?.filter((s) => s.isCurrent) ?? [];
  const past = sections.data?.filter((s) => !s.isCurrent) ?? [];
  // Office hours share the timetable with the classes, including unsaved edits.
  const hours = useOfficeHours(current);

  return (
    <>
      <PageHeader title="My Sections" subtitle="Open a section to enter grades, take attendance or post announcements, and set your office hours" />
      <Loader state={sections}>
        {(current.length > 0 || hours.slots.length > 0) && (
          <section className="card">
            <div className="card-title-row">
              <h2>My week</h2>
              <span className="muted small">
                <span className="legend-swatch legend-office" /> Office hours
              </span>
            </div>
            <WeeklySchedule sections={[...current, ...officeHourBlocks(hours)]} linkTo={(s) => (s.status === 'office' ? null : `/sections/${s.id}`)} />
          </section>
        )}
        <OfficeHoursEditor hours={hours} />
        <h2 className="group-title">This term</h2>
        {current.length === 0 ? (
          <div className="card">
            <EmptyState icon="🗓" title="No sections this term" />
          </div>
        ) : (
          <div className="course-grid">
            {current.map((s) => (
              <SectionCard key={s.id} section={s} />
            ))}
          </div>
        )}
        {past.length > 0 && (
          <>
            <h2 className="group-title">Previous terms</h2>
            <div className="course-grid">
              {past.map((s) => (
                <SectionCard key={s.id} section={s} />
              ))}
            </div>
          </>
        )}
      </Loader>
    </>
  );
}

function SectionCard({ section: s }) {
  return (
    <Link to={`/sections/${s.id}`} className="course-card">
      <div className="course-card-top">
        <span className="course-code">
          {s.code} · {s.sectionNumber}
        </span>
        {s.pending > 0 && <span className="badge badge-pending">+{s.pending} pending</span>}
      </div>
      <h3>{s.title}</h3>
      <p className="muted small">
        {s.term} · {formatRooms(s, 'Room TBA')}
      </p>
      <p className="small">{formatMeetings(s.meetings)}</p>
      <SeatMeter taken={s.enrolled} capacity={s.capacity} />
    </Link>
  );
}
