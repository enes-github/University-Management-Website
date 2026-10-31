import { Link } from 'react-router-dom';
import { useApi } from '../../hooks.js';
import { AttendanceChip, EmptyState, KindBadge, Loader, PageHeader } from '../../components/ui.jsx';
import { ATTENDANCE_WARNING_MARGIN, MIN_ATTENDANCE, SESSION_LABELS } from '../../grading.js';

export default function Attendance() {
  const attendance = useApi('/student/attendance');

  return (
    <>
      <PageHeader title="Attendance" subtitle={attendance.data?.term?.name} />
      <section className="card">
        <Loader state={attendance}>
          {attendance.data?.courses.length === 0 ? (
            <EmptyState icon="✓" title="No approved courses this term" />
          ) : (
            <table className="interactive-table">
              <thead>
                <tr>
                  <th>Course</th>
                  <th>Attended</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {attendance.data?.courses.map((c) => (
                  <tr key={c.sectionId}>
                    <td>
                      <Link className="row-link" to={`/my-courses/${c.sectionId}`}>
                        <strong>{c.code}</strong> {c.title}
                      </Link>{' '}
                      <KindBadge kind={c.kind} />
                    </td>
                    <td className="muted small nowrap">
                      {c.parts
                        .map((p) => `${c.parts.length > 1 ? `${SESSION_LABELS[p.type]} ` : ''}${p.present + p.excused}/${p.sessions}`)
                        .join(' · ')}
                    </td>
                    <td>
                      <AttendanceChip parts={c.parts} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="muted small">
            You need {MIN_ATTENDANCE.lecture}% of lectures and {MIN_ATTENDANCE.lab}% of labs; excused sessions count as
            attended. Orange means you are within {ATTENDANCE_WARNING_MARGIN} points of the minimum, and Fail means you are
            below it and may not be allowed to take the final exam. Open a course to see each session.
          </p>
        </Loader>
      </section>
    </>
  );
}
