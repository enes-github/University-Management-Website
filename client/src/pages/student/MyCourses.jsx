import { Link } from 'react-router-dom';
import { useAuth } from '../../auth.jsx';
import { useApi } from '../../hooks.js';
import { getSeen } from '../../seen.js';
import { AttendanceChip, EmptyState, KindBadge, FULL_DAY_NAMES, Loader, PageHeader, StatusBadge, todayNumber, formatRooms } from '../../components/ui.jsx';

/** The next weekly meeting from now, e.g. "Today 13:00" or "Thursday 10:00". */
export function nextMeeting(meetings) {
  if (!meetings?.length) return null;
  const today = todayNumber();
  const now = new Date().toTimeString().slice(0, 5);
  const ranked = meetings
    .map((m) => {
      let daysAhead = (m.day - today + 7) % 7;
      if (daysAhead === 0 && m.startTime <= now) daysAhead = 7;
      return { ...m, daysAhead };
    })
    .sort((a, b) => a.daysAhead - b.daysAhead || a.startTime.localeCompare(b.startTime));
  const next = ranked[0];
  const when = next.daysAhead === 0 ? 'Today' : next.daysAhead === 1 ? 'Tomorrow' : FULL_DAY_NAMES[next.day - 1];
  return `${when} ${next.startTime}`;
}

export default function MyCourses() {
  const { user } = useAuth();
  const schedule = useApi('/student/schedule');
  const attendance = useApi('/student/attendance');
  const announcements = useApi('/announcements');

  const seen = getSeen(user.id);
  const unread = (sectionId) => (announcements.data ?? []).filter((a) => a.sectionId === sectionId && !seen.has(a.id)).length;
  // Attendance parts (lectures, labs) of a course, or null before any session was taken.
  const rate = (sectionId) => {
    const parts = attendance.data?.courses.find((c) => c.sectionId === sectionId)?.parts ?? [];
    return parts.some((p) => p.sessions) ? parts : null;
  };

  return (
    <>
      <PageHeader title="My Courses" subtitle={schedule.data?.term?.name} />
      <Loader state={schedule}>
        {schedule.data?.sections.length === 0 ? (
          <div className="card">
            <EmptyState icon="📚" title="No courses yet">
              Head to <Link to="/registration">Course Registration</Link> to sign up for this term.
            </EmptyState>
          </div>
        ) : (
          <div className="course-grid">
            {schedule.data?.sections.map((s) => {
              const newPosts = unread(s.id);
              const attended = rate(s.id);
              return (
                <Link key={s.id} to={`/my-courses/${s.id}`} className="course-card">
                  <div className="course-card-top">
                    <span className="course-code">
                      {s.code} <KindBadge kind={s.kind} />
                    </span>
                    {s.status === 'pending' ? <StatusBadge status="pending" /> : newPosts > 0 && <span className="badge badge-new">{newPosts} new</span>}
                  </div>
                  <h3>{s.title}</h3>
                  <p className="muted small">
                    {s.instructor} · {s.credits} credits · {s.ects} ECTS
                  </p>
                  <div className="course-card-facts">
                    <span>
                      <small>Next class</small>
                      {nextMeeting(s.meetings) ?? 'TBA'}
                    </span>
                    <span>
                      <small>Room</small>
                      {formatRooms(s)}
                    </span>
                    <span>
                      <small>Attendance</small>
                      {attended == null ? (
                        '—'
                      ) : (
                        <AttendanceChip parts={attended} />
                      )}
                    </span>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </Loader>
    </>
  );
}
