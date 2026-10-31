import { useState } from 'react';
import { OfficeHoursList } from '../../components/OfficeHours.jsx';
import { useParams } from 'react-router-dom';
import { useApi } from '../../hooks.js';
import AnnouncementFeed from '../../components/AnnouncementFeed.jsx';
import { EmptyState, KindBadge, FULL_DAY_NAMES, Loader, PageHeader, StatCard, StatusBadge, Tabs, formatDate, formatRooms, roomOf } from '../../components/ui.jsx';
import { nextMeeting } from './MyCourses.jsx';
import { GRADE_POINTS, attendanceStatus, currentAverage, formatScore, isFailing, letterFor } from '../../grading.js';

const ATTENDANCE_LABELS = { present: 'Present', absent: 'Absent', excused: 'Excused' };

export default function CoursePage() {
  const { id } = useParams();
  const page = useApi(`/student/courses/${id}`);
  const [tab, setTab] = useState('announcements');
  const course = page.data?.course;
  const attendance = page.data?.attendance ?? [];
  const parts = course?.attendance ?? [];
  const below = parts.filter((p) => p.below);
  const status = attendanceStatus(parts);
  const assessments = page.data?.assessments ?? [];
  const scoreMap = Object.fromEntries(assessments.map((a) => [a.id, a.score]));
  const soFar = currentAverage(assessments, scoreMap);

  return (
    <>
      <PageHeader
        back={{ to: '/my-courses', label: 'My Courses' }}
        title={course ? `${course.code} · ${course.title}` : 'Course'}
        subtitle={course && `Section ${course.sectionNumber} · ${course.term} · ${course.credits} credits · ${course.ects} ECTS`}
      >
        {course && <KindBadge kind={course.kind} />}
        {course && <StatusBadge status={course.status} />}
      </PageHeader>

      <Loader state={page}>
        {course && (
          <>
            <div className="stats">
              <StatCard label="Next class" value={nextMeeting(course.meetings) ?? 'TBA'} hint={formatRooms(course, 'Room TBA')} />
              <StatCard
                label="Attendance"
                value={{ none: '—', fine: 'Fine', fail: 'Fail', close: `${status.rate}%` }[status.level]}
                hint={
                  status.level === 'close'
                    ? `close to the ${parts.find((p) => p.type === status.type).min}% minimum`
                    : status.level === 'fail'
                      ? 'below the minimum'
                      : status.level === 'fine'
                        ? 'above the minimum'
                        : 'no sessions yet'
                }
                tone={status.level === 'fail' ? 'danger' : status.level === 'close' ? 'warning' : undefined}
              />
              {course.grade ? (
                <StatCard
                  label="Final grade"
                  value={course.grade}
                  hint={course.finalScore != null ? `score ${formatScore(course.finalScore)} / 100` : 'final letter grade'}
                  tone={isFailing(course.grade) ? 'danger' : undefined}
                />
              ) : (
                <StatCard
                  label="Average so far"
                  value={soFar == null ? '—' : formatScore(soFar)}
                  hint={soFar == null ? 'nothing graded yet' : `currently ${letterFor(soFar)} · not final`}
                />
              )}
              <StatCard label="Instructor" value={course.instructor} hint={course.instructorEmail} />
            </div>

            <Tabs
              active={tab}
              onChange={setTab}
              tabs={[
                { key: 'announcements', label: 'Announcements' },
                { key: 'grades', label: 'My Grades' },
                { key: 'attendance', label: 'My Attendance', count: attendance.filter((a) => a.status === 'absent').length },
                { key: 'about', label: 'About this course' },
              ]}
            />

            {tab === 'announcements' && (
              <section className="card">
                {course.status === 'pending' ? (
                  <EmptyState icon="⏳" title="Waiting for advisor approval">
                    Course announcements will appear here once your registration is approved.
                  </EmptyState>
                ) : (
                  <AnnouncementFeed sectionId={course.id} emptyText="Your instructor has not posted anything yet." />
                )}
              </section>
            )}

            {tab === 'grades' && (
              <section className="card">
                {assessments.length === 0 ? (
                  <EmptyState icon="📝" title="No graded parts yet">
                    Your instructor has not set up quizzes or exams for this course.
                  </EmptyState>
                ) : (
                  <>
                    <table>
                      <thead>
                        <tr>
                          <th>Part</th>
                          <th>Weight</th>
                          <th>Score</th>
                          <th>Contribution</th>
                        </tr>
                      </thead>
                      <tbody>
                        {assessments.map((a) => (
                          <tr key={a.id}>
                            <td>
                              <strong>{a.name}</strong>
                            </td>
                            <td>{formatScore(a.weight)}%</td>
                            <td>
                              {a.score == null ? (
                                <span className="muted">Not graded yet</span>
                              ) : (
                                <div className="meter-cell">
                                  <div className="meter">
                                    <div className={`meter-fill ${a.score < 45 ? 'danger' : ''}`} style={{ width: `${a.score}%` }} />
                                  </div>
                                  <span>{formatScore(a.score)}</span>
                                </div>
                              )}
                            </td>
                            <td className="muted">{a.score == null ? '—' : `${formatScore((a.score * a.weight) / 100)} pts`}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <p className="muted small">
                      {course.grade
                        ? `Final grade ${course.grade}${course.grade in GRADE_POINTS ? ` (${GRADE_POINTS[course.grade].toFixed(2)} grade points)` : ''}.`
                        : soFar == null
                          ? 'Your average will appear once the first part is graded.'
                          : `Based on the ${assessments.filter((a) => a.score != null).length} graded parts, your average is ${formatScore(soFar)} (${letterFor(soFar)}). The final letter grade is set by your instructor at the end of term.`}
                    </p>
                  </>
                )}
              </section>
            )}

            {tab === 'attendance' && (
              <section className="card">
                {attendance.length === 0 ? (
                  <EmptyState icon="✓" title="No attendance taken yet" />
                ) : (
                  <>
                  {below.length > 0 && (
                    <div className="alert alert-error">
                      {below
                        .map((p) => `Your ${p.type} attendance is ${p.rate}%, below the ${p.min}% required`)
                        .join('. ')}
                      . Please talk to your instructor.
                    </div>
                  )}
                  <ul className="attendance-list">
                    {attendance.map((a) => (
                      <li key={`${a.date}-${a.type}`}>
                        <span>
                          {formatDate(a.date)}
                          {parts.length > 1 && <span className={`session-tag session-${a.type}`}>{a.type === 'lab' ? 'Lab' : 'Lecture'}</span>}
                        </span>
                        <span className={`att att-${a.status}`}>{ATTENDANCE_LABELS[a.status]}</span>
                      </li>
                    ))}
                  </ul>
                  </>
                )}
              </section>
            )}

            {tab === 'about' && (
              <section className="card">
                <p>{course.description ?? 'No description available.'}</p>
                <h3 className="section-subtitle">Weekly schedule</h3>
                <ul className="plain-list">
                  {course.meetings.map((m) => (
                    <li key={`${m.day}-${m.startTime}`}>
                      {FULL_DAY_NAMES[m.day - 1]} {m.startTime}–{m.endTime}
                      {m.type === 'lab' ? ' (lab)' : ''} · {roomOf(m, course) ?? 'Room TBA'}
                    </li>
                  ))}
                </ul>
                {course.instructorEmail && (
                  <p>
                    Contact your instructor: <a href={`mailto:${course.instructorEmail}`}>{course.instructorEmail}</a>
                  </p>
                )}
                {course.instructorId && (
                  <>
                    <h3 className="section-subtitle">{course.instructor}&apos;s office hours</h3>
                    <OfficeHoursList hours={course.instructorOfficeHours} empty="Not set yet; email your instructor to arrange a meeting." />
                  </>
                )}
              </section>
            )}
          </>
        )}
      </Loader>
    </>
  );
}
