import { Link } from 'react-router-dom';
import { hasRole, useAuth } from '../auth.jsx';
import { useApi } from '../hooks.js';
import AnnouncementFeed from '../components/AnnouncementFeed.jsx';
import SystemHealth from './admin/SystemHealth.jsx';
import { ContactCard } from '../components/OfficeHours.jsx';
import { EmptyState, FULL_DAY_NAMES, PageHeader, StatCard, formatDate, meetingsOn, todayNumber } from '../components/ui.jsx';

function greeting() {
  const hour = new Date().getHours();
  return hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
}

export default function Dashboard() {
  const { user } = useAuth();
  const term = useApi('/terms/current');
  const canPostGlobal = hasRole(user, 'dean', 'admin');
  // One summary per role, so a lecturer who also advises sees their classes and their advisees.
  const summaries = SUMMARIES.filter(([role]) => hasRole(user, role));

  return (
    <>
      <PageHeader
        title={`${greeting()}, ${user.firstName}`}
        subtitle={
          term.data && (
            <>
              {term.data.name} · {formatDate(term.data.startDate)} – {formatDate(term.data.endDate)}
              <span className={`pill ${term.data.registrationOpen ? 'pill-open' : 'pill-closed'}`}>
                Registration {term.data.registrationOpen ? 'open' : 'closed'}
              </span>
            </>
          )
        }
      />

      {summaries.map(([role, title, Summary]) => (
        <div key={role}>
          {summaries.length > 1 && <h2 className="group-title">{title}</h2>}
          <Summary />
        </div>
      ))}

      <section className="card">
        <h2>Announcements</h2>
        <AnnouncementFeed filterable canPost={canPostGlobal} />
      </section>
    </>
  );
}

/** List of today's classes; `linkTo(section)` gives the page each class opens. */
function Today({ sections, linkTo }) {
  const day = todayNumber();
  const classes = meetingsOn(sections, day);
  const now = new Date().toTimeString().slice(0, 5);

  return (
    <section className="card">
      <h2>Today · {FULL_DAY_NAMES[day - 1]}</h2>
      {classes.length === 0 ? (
        <EmptyState icon="☀" title="No classes today" />
      ) : (
        <ul className="today">
          {classes.map((m) => {
            const state = now >= m.endTime ? 'done' : now >= m.startTime ? 'live' : 'upcoming';
            return (
              <li key={`${m.section.id}-${m.startTime}`} className={`today-${state}`}>
                <Link to={linkTo(m.section)}>
                  <span className="today-time">
                    {m.startTime}
                    <small>{m.endTime}</small>
                  </span>
                  <span className="today-course">
                    <strong>{m.section.code}</strong> {m.section.title}
                    <small>{m.room ?? m.section.room ?? 'Room TBA'}</small>
                  </span>
                  <span className="today-state">{state === 'live' ? 'In progress' : state === 'done' ? 'Done' : ''}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function StudentSummary() {
  const transcript = useApi('/student/transcript');
  const advisor = useApi('/student/advisor');
  const schedule = useApi('/student/schedule');
  const sections = schedule.data?.sections ?? [];
  const approved = sections.filter((s) => s.status === 'approved');
  const pending = sections.length - approved.length;

  return (
    <>
      <div className="stats">
        <StatCard label="Cumulative GPA" value={transcript.data?.cumulativeGpa ?? '—'} decimals={2} hint="out of 4.00" to="/grades" />
        <StatCard label="Courses this term" value={approved.length} hint={`${approved.reduce((s, c) => s + c.credits, 0)} credits · ${approved.reduce((s, c) => s + c.ects, 0)} ECTS`} to="/my-courses" />
        <StatCard
          label="Awaiting approval"
          value={pending}
          hint={pending ? 'registration requests' : 'nothing pending'}
          tone={pending ? 'warning' : undefined}
          to="/registration"
        />
        <StatCard
          label="ECTS earned"
          value={transcript.data?.earnedEcts ?? 0}
          hint={`of 240 · ${transcript.data?.earnedCredits ?? 0} credits · see degree progress`}
          to="/progress"
        />
      </div>
      {schedule.data && <Today sections={approved} linkTo={(s) => `/my-courses/${s.id}`} />}
      <ContactCard heading="Your academic advisor" person={advisor.data}>
        <span className="muted small">Approves your course registration. Book a meeting during office hours or by email.</span>
      </ContactCard>
    </>
  );
}

function FacultySummary() {
  const sections = useApi('/faculty/sections');
  const current = sections.data?.filter((s) => s.isCurrent) ?? [];
  const students = current.reduce((sum, s) => sum + s.enrolled, 0);
  const pending = current.reduce((sum, s) => sum + s.pending, 0);

  return (
    <>
      <div className="stats">
        <StatCard label="Sections this term" value={current.length} to="/sections" />
        <StatCard label="Students" value={students} hint="approved registrations" to="/sections" />
        <StatCard label="Awaiting advisor approval" value={pending} tone={pending ? 'warning' : undefined} />
        <StatCard label="Announcements" value="Post" hint="from a section's Announcements tab" to="/sections" />
      </div>
      {sections.data && <Today sections={current} linkTo={(s) => `/sections/${s.id}`} />}
    </>
  );
}

function AdvisorSummary() {
  const requests = useApi('/advisor/requests');
  const students = useApi('/advisor/students');
  const atRisk = students.data?.filter((s) => s.gpa != null && s.gpa < 2).length ?? 0;
  const count = requests.data?.length ?? 0;

  return (
    <div className="stats">
      <StatCard label="Pending requests" value={count} tone={count ? 'warning' : undefined} hint="click to review" to="/advisees" />
      <StatCard label="My students" value={students.data?.length ?? 0} to="/advisees" />
      <StatCard label="GPA below 2.00" value={atRisk} tone={atRisk ? 'danger' : undefined} to="/advisees" />
    </div>
  );
}

function CoordinatorSummary() {
  const term = useApi('/terms/current');
  const sections = useApi(term.data ? `/coordinator/sections?termId=${term.data.id}` : null);
  const list = sections.data ?? [];
  const unassigned = list.filter((s) => !s.instructorId).length;
  const full = list.filter((s) => s.enrolled >= s.capacity).length;

  return (
    <div className="stats">
      <StatCard label="Sections this term" value={list.length} to="/manage/sections" />
      <StatCard label="Without instructor" value={unassigned} tone={unassigned ? 'warning' : undefined} to="/manage/sections" />
      <StatCard label="Full sections" value={full} tone={full ? 'danger' : undefined} to="/manage/sections" />
      <StatCard label="Registration" value={term.data?.registrationOpen ? 'Open' : 'Closed'} to="/manage/terms" />
    </div>
  );
}

function DeanSummary() {
  const overview = useApi('/dean/overview');
  const term = useApi('/terms/current');
  const total = (field) =>
    (overview.data?.departments ?? []).reduce((sum, d) => sum + d[field], 0) + (field === 'staff' ? (overview.data?.facultyStaff ?? 0) : 0);
  return (
    <div className="stats">
      <StatCard label="Active students" value={total('students')} to="/overview" />
      <StatCard label="Academic staff" value={total('staff')} to="/overview" />
      <StatCard label="Sections this term" value={total('sections')} to="/overview" />
      <StatCard label="Pending registrations" value={total('pendingRegistrations')} to="/overview" />
      <StatCard label="Registration" value={term.data?.registrationOpen ? 'Open' : 'Closed'} hint="for your faculty" to="/manage/terms" />
    </div>
  );
}

/** The admin sees the university-wide figures and the System Health panel. */
function AdminSummary() {
  return (
    <>
      <DeanSummary />
      <SystemHealth />
    </>
  );
}

const SUMMARIES = [
  ['student', 'My studies', StudentSummary],
  ['dean', 'My faculty', DeanSummary],
  ['coordinator', 'Coordination', CoordinatorSummary],
  ['advisor', 'Advising', AdvisorSummary],
  ['faculty', 'Teaching', FacultySummary],
  ['admin', 'University', AdminSummary],
];
