import { Link } from 'react-router-dom';
import { useApi } from '../../hooks.js';
import WeeklySchedule from '../../components/WeeklySchedule.jsx';
import { CategoryBadge, EmptyState, Loader, PageHeader, StatusBadge, formatMeetings, formatRooms } from '../../components/ui.jsx';

export default function MySchedule() {
  const schedule = useApi('/student/schedule');
  const sections = schedule.data?.sections ?? [];
  const credits = sections.reduce((sum, s) => sum + s.credits, 0);
  const ects = sections.reduce((sum, s) => sum + s.ects, 0);

  return (
    <>
      <PageHeader title="My Schedule" subtitle={schedule.data && `${schedule.data.term.name} · ${credits} credits · ${ects} ECTS`} />
      <Loader state={schedule}>
        {sections.length === 0 ? (
          <div className="card">
            <EmptyState icon="🗓" title="Your timetable is empty">
              Register for courses on the <Link to="/registration">Course Registration</Link> page.
            </EmptyState>
          </div>
        ) : (
          <>
            <section className="card">
              <WeeklySchedule sections={sections} linkTo={(s) => `/my-courses/${s.id}`} />
              <p className="muted small">Click a class to open its course page. Striped blocks are still waiting for advisor approval.</p>
            </section>
            <section className="card">
              <table className="interactive-table">
                <thead>
                  <tr>
                    <th>Course</th>
                    <th>Sec.</th>
                    <th>Credits</th>
                    <th>ECTS</th>
                    <th>Instructor</th>
                    <th>Schedule</th>
                    <th>Room</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {sections.map((s) => (
                    <tr key={s.id} className="row-clickable">
                      <td>
                        <Link className="row-link" to={`/my-courses/${s.id}`}>
                          <strong>{s.code}</strong> {s.title}
                        </Link>
                        <div>
                          <CategoryBadge category={s.category} />
                        </div>
                      </td>
                      <td>{s.sectionNumber}</td>
                      <td>{s.credits}</td>
                      <td>{s.ects}</td>
                      <td>{s.instructor}</td>
                      <td className="small">{formatMeetings(s.meetings)}</td>
                      <td>{formatRooms(s, '—')}</td>
                      <td>
                        <StatusBadge status={s.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </>
        )}
      </Loader>
    </>
  );
}
