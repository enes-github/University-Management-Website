import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { useAuth } from '../../auth.jsx';
import { useConfirm } from '../../components/feedback.jsx';
import { ContactCard } from '../../components/OfficeHours.jsx';
import SearchSelect from '../../components/SearchSelect.jsx';
import { useAction, useApi } from '../../hooks.js';
import { EmptyState, Loader, PageHeader, SearchBar } from '../../components/ui.jsx';

/**
 * Coordinators, deans and admins see their faculty's advisors (admins every advisor), open one to see
 * their students, and assign students to them or take students away.
 */
export default function Advisors() {
  const { user } = useAuth();
  const advisors = useApi('/advising/advisors');
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const selectedId = Number(params.get('advisor')) || null;
  const list = advisors.data ?? [];
  const q = search.trim().toLowerCase();
  const shown = list.filter((a) => !q || `${a.name} ${a.email} ${a.department ?? ''}`.toLowerCase().includes(q));
  const unassigned = useApi('/advising/students');
  const withoutAdvisor = (unassigned.data ?? []).filter((s) => !s.advisorId).length;

  const refresh = () => {
    advisors.reload();
    unassigned.reload();
  };

  return (
    <>
      <PageHeader
        title="Advisors"
        subtitle={
          user.role !== 'admin' && user.facultyName
            ? `${user.facultyName} · open an advisor to see and assign their students`
            : 'Open an advisor to see and assign their students'
        }
      />
      {withoutAdvisor > 0 && (
        <div className="alert alert-warning">
          ⚠ {withoutAdvisor} student{withoutAdvisor === 1 ? ' has' : 's have'} no advisor, so nobody can approve their registration.
          Open an advisor and assign them.
        </div>
      )}
      <div className="advisor-layout">
        <nav className="card advisor-list" aria-label="Advisors">
          <div className="advisor-list-head">
            <h2>Advisors</h2>
            {advisors.data && <span className="muted small">{list.length}</span>}
          </div>
          <SearchBar placeholder="Search advisors…" value={search} onChange={setSearch} />
          <Loader state={advisors} rows={5}>
            {shown.length === 0 ? (
              <p className="muted small">{list.length ? 'No advisors match.' : 'There are no advisors in your faculty yet. The admin gives lecturers the Advisor duty on the Users page.'}</p>
            ) : (
              shown.map((a) => (
                <button
                  key={a.id}
                  className={`advisor-item ${a.id === selectedId ? 'active' : ''}`}
                  onClick={() => setParams({ advisor: a.id }, { replace: true })}
                >
                  <strong>
                    {a.title ? `${a.title} ` : ''}
                    {a.name}
                  </strong>
                  <small className="muted">
                    {a.department ?? '—'} · {a.advisees} student{a.advisees === 1 ? '' : 's'}
                  </small>
                </button>
              ))
            )}
          </Loader>
        </nav>
        {selectedId ? (
          <AdvisorDetail key={selectedId} advisorId={selectedId} candidates={unassigned} onChanged={refresh} />
        ) : (
          <div className="card">
            <EmptyState icon="🧑‍🏫" title="Choose an advisor">
              Their students and the students you can assign to them appear here.
            </EmptyState>
          </div>
        )}
      </div>
    </>
  );
}

function AdvisorDetail({ advisorId, candidates, onChanged }) {
  const detail = useApi(`/advising/advisors/${advisorId}`);
  const confirm = useConfirm();
  const { busy, run } = useAction();
  const [removing, setRemoving] = useState(new Set());
  const advisor = detail.data?.advisor;
  const students = detail.data?.students ?? [];

  const reload = async () => {
    await detail.reload();
    onChanged();
  };

  async function remove(ids) {
    const names = students.filter((s) => ids.includes(s.id)).map((s) => s.name);
    const ok = await confirm({
      title: `Remove ${ids.length} student${ids.length === 1 ? '' : 's'} from ${advisor.name}?`,
      message: `${names.join(', ')} will have no advisor until you assign another one, and their registration requests can't be approved meanwhile.`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    const done = await run(
      () => api(`/advising/advisors/${advisorId}/students`, { method: 'DELETE', body: { studentIds: ids } }),
      `${ids.length} student${ids.length === 1 ? '' : 's'} removed from ${advisor.name}`,
    );
    if (done) {
      setRemoving(new Set());
      await reload();
    }
  }

  return (
    <div className="advisor-detail">
      <Loader state={detail} rows={4}>
        {advisor && (
          <>
            <ContactCard heading={`Advisor · ${advisor.facultyName ?? ''}`} person={{ ...advisor, department: advisor.departmentName }}>
              <span className="muted small">
                {students.length} student{students.length === 1 ? '' : 's'}
              </span>
            </ContactCard>

            <section className="card">
              <div className="card-title-row">
                <h2>Their students</h2>
                {removing.size > 0 && (
                  <button className="button small danger" disabled={busy} onClick={() => remove([...removing])}>
                    Remove {removing.size} selected
                  </button>
                )}
              </div>
              {students.length === 0 ? (
                <p className="muted">No students yet. Assign some below.</p>
              ) : (
                <StudentTable
                  students={students}
                  selected={removing}
                  onSelect={setRemoving}
                  showAdvisor={false}
                />
              )}
            </section>

            <AssignStudents advisor={advisor} candidates={candidates} onAssigned={reload} />
          </>
        )}
      </Loader>
    </div>
  );
}

function AssignStudents({ advisor, candidates, onAssigned }) {
  const confirm = useConfirm();
  const { busy, run } = useAction();
  const [search, setSearch] = useState('');
  const [program, setProgram] = useState('');
  const [onlyUnassigned, setOnlyUnassigned] = useState(true);
  const [selected, setSelected] = useState(new Set());

  const all = (candidates.data ?? []).filter((s) => s.advisorId !== advisor.id);
  const programs = [...new Map(all.filter((s) => s.program).map((s) => [s.program, s.programName])).entries()].sort();
  const q = search.trim().toLowerCase();
  const shown = all.filter(
    (s) =>
      (!onlyUnassigned || !s.advisorId) &&
      (!program || s.program === program) &&
      (!q || `${s.name} ${s.studentNumber} ${s.email}`.toLowerCase().includes(q)),
  );
  const chosen = all.filter((s) => selected.has(s.id));

  async function assign() {
    const switching = chosen.filter((s) => s.advisorId);
    if (switching.length) {
      const ok = await confirm({
        title: `Move ${switching.length} student${switching.length === 1 ? '' : 's'} from their current advisor?`,
        message: `${switching.map((s) => `${s.name} (now ${s.advisor})`).join(', ')} will be advised by ${advisor.name} instead.`,
        confirmLabel: 'Assign',
      });
      if (!ok) return;
    }
    const done = await run(
      () => api(`/advising/advisors/${advisor.id}/students`, { method: 'PUT', body: { studentIds: chosen.map((s) => s.id) } }),
      `${chosen.length} student${chosen.length === 1 ? '' : 's'} assigned to ${advisor.name}`,
    );
    if (done) {
      setSelected(new Set());
      await onAssigned();
    }
  }

  return (
    <section className="card">
      <div className="card-title-row">
        <h2>Assign students to {advisor.name}</h2>
        <button className="button small primary" disabled={busy || chosen.length === 0} onClick={assign}>
          Assign {chosen.length || ''} selected
        </button>
      </div>
      <div className="filters">
        <SearchBar placeholder="Search name or number…" value={search} onChange={setSearch} />
        <SearchSelect
          ariaLabel="Department"
          value={program}
          onChange={setProgram}
          emptyLabel="All departments"
          placeholder="Filter by department…"
          options={programs.map(([code, name]) => ({ value: code, label: name ?? code, hint: code }))}
        />
        <label className="switch">
          <input type="checkbox" checked={onlyUnassigned} onChange={(e) => setOnlyUnassigned(e.target.checked)} />
          <span className="switch-track" />
          Without an advisor only
        </label>
      </div>
      <Loader state={candidates} rows={4}>
        {shown.length === 0 ? (
          <p className="muted">{onlyUnassigned ? 'Every student here has an advisor. Turn off "Without an advisor only" to move students between advisors.' : 'No students match.'}</p>
        ) : (
          <StudentTable students={shown} selected={selected} onSelect={setSelected} showAdvisor />
        )}
      </Loader>
    </section>
  );
}

function StudentTable({ students, selected, onSelect, showAdvisor }) {
  const allSelected = students.every((s) => selected.has(s.id));
  const toggle = (id) =>
    onSelect((set) => {
      const next = new Set(set);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  const toggleAll = () =>
    onSelect((set) => {
      const next = new Set(set);
      students.forEach((s) => (allSelected ? next.delete(s.id) : next.add(s.id)));
      return next;
    });

  return (
    <table className="compact-table">
      <thead>
        <tr>
          <th>
            <input type="checkbox" checked={allSelected} onChange={toggleAll} aria-label="Select all shown" />
          </th>
          <th>Student no.</th>
          <th>Name</th>
          <th>Department</th>
          <th>Sem.</th>
          {showAdvisor && <th>Current advisor</th>}
        </tr>
      </thead>
      <tbody>
        {students.map((s) => (
          <tr key={s.id} className={selected.has(s.id) ? 'row-dirty' : undefined} onClick={() => toggle(s.id)}>
            <td onClick={(e) => e.stopPropagation()}>
              <input type="checkbox" checked={selected.has(s.id)} onChange={() => toggle(s.id)} aria-label={`Select ${s.name}`} />
            </td>
            <td>{s.studentNumber}</td>
            <td>
              {s.name}
              <div className="muted small">{s.email}</div>
            </td>
            <td title={s.programName ?? undefined}>{s.program ?? '—'}</td>
            <td>{s.semester ?? '—'}</td>
            {showAdvisor && <td className={s.advisor ? undefined : 'text-warning'}>{s.advisor ?? 'None'}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
