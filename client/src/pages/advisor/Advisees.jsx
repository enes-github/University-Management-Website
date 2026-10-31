import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { useConfirm } from '../../components/feedback.jsx';
import RegistrationBoard from '../../components/RegistrationBoard.jsx';
import { useAction, useApi } from '../../hooks.js';
import { refreshSidebarCounts } from '../../sidebar.js';
import { EmptyState, Loader, PageHeader, SearchBar, formatGpa } from '../../components/ui.jsx';

// Students under this GPA are flagged for follow-up.
const PROBATION_GPA = 2.0;

const initials = (s) => `${s.firstName?.[0] ?? ''}${s.lastName?.[0] ?? ''}`;
const byName = (a, b) => a.name.localeCompare(b.name, 'tr');

/** One list of the advisor's students; clicking a student opens their profile and semester plan in place. */
export default function Advisees() {
  const students = useApi('/advisor/students');
  const requests = useApi('/advisor/requests');
  const confirm = useConfirm();
  const { busy, run } = useAction();
  const [params, setParams] = useSearchParams();
  const openId = Number(params.get('student')) || null;
  const [search, setSearch] = useState('');

  const q = search.trim().toLowerCase();
  const matches = (s) =>
    !q || s.name.toLowerCase().includes(q) || s.studentNumber.includes(q) || (s.program ?? '').toLowerCase().includes(q);
  const all = students.data ?? [];
  // Students waiting for a decision come first; both groups are alphabetical.
  const list = [...all.filter((s) => s.pendingRequests > 0).sort(byName), ...all.filter((s) => !s.pendingRequests).sort(byName)].filter(matches);
  const pending = requests.data ?? [];
  const waiting = all.filter((s) => s.pendingRequests > 0).length;

  const toggle = (id) => setParams(openId === id ? {} : { student: String(id) }, { replace: true });
  const reloadAll = async () => {
    await Promise.all([students.reload(), requests.reload()]);
    refreshSidebarCounts();
  };

  async function approveEverything() {
    const ok = await confirm({
      title: `Approve ${pending.length} registrations?`,
      message: `Every pending course of all ${waiting} students will be approved.`,
      confirmLabel: 'Approve all',
    });
    if (!ok) return;
    await run(
      () => api('/advisor/requests/decision', { method: 'POST', body: { decision: 'approved', enrollmentIds: pending.map((r) => r.id) } }),
      `${pending.length} registrations approved`,
    );
    await reloadAll();
  }

  return (
    <>
      <PageHeader title="My Students" subtitle="Open a student to see their profile, schedule and course choices, and approve their semester" />

      <section className="card">
        <div className="toolbar">
          <SearchBar placeholder="Search name, number or program…" value={search} onChange={setSearch} />
          <span className="muted small">
            {all.length} students
            {waiting > 0 && (
              <>
                {' · '}
                <span className="badge badge-pending">
                  {waiting} waiting for approval
                </span>
              </>
            )}
          </span>
          {pending.length > 0 && waiting > 1 && (
            <button className="button small primary view-toggle" disabled={busy} onClick={approveEverything}>
              ✓ Approve all pending ({pending.length})
            </button>
          )}
        </div>

        <Loader state={students}>
          {list.length === 0 ? (
            <EmptyState icon="👥" title={all.length ? 'No students match your search' : 'You have no advisees yet'} />
          ) : (
            <ul className="advisee-list">
              {list.map((s) => (
                <AdviseeRow key={s.id} student={s} open={openId === s.id} onToggle={() => toggle(s.id)} onChanged={reloadAll} />
              ))}
            </ul>
          )}
        </Loader>
      </section>
    </>
  );
}

function AdviseeRow({ student: s, open, onToggle, onChanged }) {
  const atRisk = s.gpa != null && s.gpa < PROBATION_GPA;
  return (
    <li className={['advisee', open && 'open', s.pendingRequests > 0 && 'has-pending'].filter(Boolean).join(' ')}>
      <button className="advisee-head" onClick={onToggle} aria-expanded={open}>
        <span className="avatar">{initials(s)}</span>
        <span className="advisee-name">
          <strong>{s.name}</strong>
          <small>
            {s.studentNumber} · {s.program ?? 'No program'} · semester {s.semester ?? '—'}
          </small>
        </span>
        <span className="advisee-gpa">
          GPA
          <strong className={atRisk ? 'text-danger' : undefined}>{formatGpa(s.gpa)}</strong>
        </span>
        <span>{s.pendingRequests > 0 ? <span className="badge badge-pending">{s.pendingRequests} pending</span> : <span className="muted small">{s.currentCredits} cr. approved</span>}</span>
        <span className={`chevron ${open ? 'open' : ''}`}>›</span>
      </button>
      {open && <AdviseePanel id={s.id} onChanged={onChanged} />}
    </li>
  );
}

/** Profile, approval bar and the student's semester plan (Courses / Schedule) for one advisee. */
function AdviseePanel({ id, onChanged }) {
  const plan = useApi(`/advisor/students/${id}`);
  const confirm = useConfirm();
  const { busy, run } = useAction();

  const data = plan.data;
  const student = data?.student;
  const pending = (data?.sections ?? []).filter((s) => s.status === 'pending');

  const required = data?.progress?.semesters?.flatMap((s) => s.courses) ?? [];
  const electives = data?.progress?.electives ?? [];
  const done =
    required.filter((c) => c.status === 'passed').length +
    electives.reduce((sum, e) => sum + Math.min(e.courses.filter((c) => c.status === 'passed').length, e.required), 0);
  const total = required.length + electives.reduce((sum, e) => sum + e.required, 0);

  const refresh = () => Promise.all([plan.reload(), onChanged()]);

  async function decide(sections, decision) {
    if (sections.length > 1) {
      const ok = await confirm({
        title: `${decision === 'approved' ? 'Approve' : 'Reject'} ${student.firstName}'s semester?`,
        message: `${sections.map((s) => s.code).join(', ')} will be ${decision}.`,
        confirmLabel: decision === 'approved' ? 'Approve all' : 'Reject all',
        danger: decision === 'rejected',
      });
      if (!ok) return;
    }
    await run(
      () => api('/advisor/requests/decision', { method: 'POST', body: { decision, enrollmentIds: sections.map((s) => s.enrollmentId) } }),
      sections.length === 1 ? `${sections[0].code} ${decision}` : `${sections.length} courses ${decision}`,
    );
    await refresh();
  }

  const add = (s) =>
    run(async () => {
      await api(`/advisor/students/${id}/enrollments`, { method: 'POST', body: { sectionId: s.id } });
      await refresh();
    }, `${s.code} added to ${student.firstName}'s schedule`);

  async function remove(s) {
    const ok = await confirm({
      title: `Remove ${s.code}?`,
      message: `${s.code} section ${s.sectionNumber} will be removed from ${student.firstName}'s schedule.`,
      confirmLabel: 'Remove course',
      danger: true,
    });
    if (ok) {
      await run(async () => {
        await api(`/advisor/students/${id}/enrollments/${s.enrollmentId}`, { method: 'DELETE' });
        await refresh();
      }, `${s.code} removed`);
    }
  }

  return (
    <div className="advisee-body">
      <Loader state={plan} rows={4}>
        {data && (
          <>
            <dl className="profile-grid">
              <div>
                <dt>Name</dt>
                <dd>{student.firstName}</dd>
              </div>
              <div>
                <dt>Surname</dt>
                <dd>{student.lastName}</dd>
              </div>
              <div>
                <dt>Student number</dt>
                <dd>{student.studentNumber}</dd>
              </div>
              <div>
                <dt>Department</dt>
                <dd title={student.facultyName}>{student.programName ?? '—'}</dd>
              </div>
              <div>
                <dt>Semester</dt>
                <dd>
                  {student.semester ?? '—'} <span className="muted small">(entered {student.enrollmentYear})</span>
                </dd>
              </div>
              <div>
                <dt>GPA</dt>
                <dd className={data.transcript.cumulativeGpa != null && data.transcript.cumulativeGpa < PROBATION_GPA ? 'text-danger' : undefined}>
                  {formatGpa(data.transcript.cumulativeGpa)}
                </dd>
              </div>
              {data.averages?.you != null && (
                <div className="profile-wide" title="Averages only include groups of at least 3 students">
                  <dt>Compared with</dt>
                  <dd className="profile-averages">
                    {[
                      ['Program', data.averages.program],
                      ['Faculty', data.averages.faculty],
                      ['University', data.averages.university],
                    ]
                      .filter(([, group]) => group.average != null)
                      .map(([label, group]) => (
                        <span key={label} title={`${group.name ?? label}: ${group.students} students`}>
                          {label} <strong>{formatGpa(group.average)}</strong>
                        </span>
                      ))}
                    {data.averages.program.rank && (
                      <span>
                        #{data.averages.program.rank} of {data.averages.program.students} in program
                      </span>
                    )}
                  </dd>
                </div>
              )}
              <div>
                <dt>ECTS earned</dt>
                <dd>
                  {data.transcript.earnedEcts} <span className="muted small">/ 240</span>
                </dd>
              </div>
              <div>
                <dt>Degree completed</dt>
                <dd>{total ? `${Math.round((done / total) * 100)}%` : '—'}</dd>
              </div>
              <div>
                <dt>Email</dt>
                <dd>
                  <a href={`mailto:${student.email}`}>{student.email}</a>
                </dd>
              </div>
            </dl>

            {pending.length > 0 ? (
              <div className="decision-bar">
                <span>
                  <strong>
                    {pending.length} course{pending.length === 1 ? '' : 's'} waiting for approval:
                  </strong>{' '}
                  {pending.map((s) => s.code).join(', ')}
                </span>
                <div className="form-actions">
                  <button className="button small danger" disabled={busy} onClick={() => decide(pending, 'rejected')}>
                    Reject all
                  </button>
                  <button className="button small primary" disabled={busy} onClick={() => decide(pending, 'approved')}>
                    ✓ Approve semester
                  </button>
                </div>
              </div>
            ) : (
              <div className="decision-bar clear">Nothing waiting for approval. Courses you add here are approved straight away.</div>
            )}

            <RegistrationBoard
              layout="tabs"
              title={`${data.term.name} registration`}
              sections={data.sections}
              transcript={data.transcript}
              canEdit
              busy={busy}
              onAdd={add}
              onDrop={remove}
              onDecide={(s, decision) => decide([s], decision)}
              addLabel="Add"
              addHint={`Add to ${student.firstName}'s schedule (approved straight away)`}
              who={`${student.firstName}'s`}
              load={data.load}
            />
          </>
        )}
      </Loader>
    </div>
  );
}
