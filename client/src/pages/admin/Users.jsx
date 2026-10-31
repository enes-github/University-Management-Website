import { useState } from 'react';
import { api } from '../../api.js';
import { useAuth } from '../../auth.jsx';
import { Modal, useConfirm } from '../../components/feedback.jsx';
import SearchSelect, { departmentOptions } from '../../components/SearchSelect.jsx';
import { useAction, useApi, useSort } from '../../hooks.js';
import { EmptyState, Loader, PageHeader, SortHeader, SearchBar } from '../../components/ui.jsx';

// Every account has one type; academic staff (who can all teach) may also hold any mix of duties.
const ACCOUNT_TYPES = [
  ['student', 'Student'],
  ['faculty', 'Academic staff'],
  ['admin', 'IT Admin'],
];
const DUTIES = [
  ['advisor', 'Advisor', 'advises students and approves their registration'],
  ['coordinator', 'Coordinator', "plans sections, lecturers and timetables for the faculty"],
  ['dean', 'Dean', 'runs the faculty: courses, terms, registration period'],
];
// Filter chips: a lecturer who is also an advisor shows under both Lecturer and Advisor.
const FILTERS = [
  ['student', 'Students'],
  ['faculty', 'Lecturers'],
  ['advisor', 'Advisors'],
  ['coordinator', 'Coordinators'],
  ['dean', 'Deans'],
  ['admin', 'IT Admins'],
];
const ROLE_LABELS = { student: 'Student', faculty: 'Lecturer', advisor: 'Advisor', coordinator: 'Coordinator', dean: 'Dean', admin: 'IT Admin' };

export default function Users() {
  const { user: me } = useAuth();
  const users = useApi('/admin/users');
  const confirm = useConfirm();
  const { busy, run } = useAction();
  const [role, setRole] = useState('all');
  const [search, setSearch] = useState('');
  // null: closed, {}: a new user, a user: editing that account.
  const [editing, setEditing] = useState(null);

  const all = users.data ?? [];
  const q = search.trim().toLowerCase();
  const filtered = all
    .filter(
      (u) =>
        (role === 'all' || u.roles.includes(role)) &&
        (!q || `${u.firstName} ${u.lastName} ${u.email} ${u.studentNumber ?? ''}`.toLowerCase().includes(q)),
    )
    .map((u) => ({ ...u, name: `${u.firstName} ${u.lastName}` }));
  const { sorted, sort, toggle } = useSort(filtered, 'name');

  async function toggleActive(u) {
    const name = `${u.firstName} ${u.lastName}`;
    if (u.isActive) {
      const ok = await confirm({
        title: `Deactivate ${name}?`,
        message: 'They will not be able to sign in until the account is activated again. Their records are kept.',
        confirmLabel: 'Deactivate',
        danger: true,
      });
      if (!ok) return;
    }
    await run(async () => {
      await api(`/admin/users/${u.id}`, { method: 'PATCH', body: { isActive: !u.isActive } });
      await users.reload();
    }, `${name} ${u.isActive ? 'deactivated' : 'activated'}`);
  }

  return (
    <>
      <PageHeader title="User Accounts" subtitle={`${all.length} accounts · ${all.filter((u) => !u.isActive).length} deactivated`}>
        <button className="button primary" onClick={() => setEditing({})}>
          + New user
        </button>
      </PageHeader>

      <section className="card">
        <div className="filters">
          <SearchBar placeholder="Search name, email or number…" value={search} onChange={setSearch} />
          <div className="chips">
            {[['all', 'All'], ...FILTERS].map(([value, label]) => {
              const count = value === 'all' ? all.length : all.filter((u) => u.roles.includes(value)).length;
              return (
                <button key={value} className={role === value ? 'chip active' : 'chip'} onClick={() => setRole(value)}>
                  {label} <span className="chip-count">{count}</span>
                </button>
              );
            })}
          </div>
        </div>
        <Loader state={users} rows={6}>
          {sorted.length === 0 ? (
            <EmptyState icon="👤" title="No users match your filters" />
          ) : (
            <table className="interactive-table">
              <thead>
                <tr>
                  <SortHeader label="Name" field="name" sort={sort} onSort={toggle} />
                  <SortHeader label="Email" field="email" sort={sort} onSort={toggle} />
                  <SortHeader label="Role" field="role" sort={sort} onSort={toggle} />
                  <SortHeader label="Dept." field="department" sort={sort} onSort={toggle} />
                  <th>Student no. / Advisor</th>
                  <th>Can sign in</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {sorted.map((u) => (
                  <tr key={u.id} className={u.isActive ? undefined : 'row-muted'}>
                    <td>
                      <span className="avatar small">{u.firstName[0]}{u.lastName[0]}</span> {u.name}
                      {u.title && <div className="muted small">{u.title}</div>}
                    </td>
                    <td className="small">{u.email}</td>
                    <td>
                      <span className="role-list">
                        {(u.baseRole === 'faculty' ? [...u.duties, 'faculty'] : [u.baseRole]).map((r) => (
                          <span key={r} className={`role role-${r}`}>
                            {ROLE_LABELS[r]}
                          </span>
                        ))}
                      </span>
                    </td>
                    <td title={u.facultyName ?? undefined}>
                      {u.department ?? '—'}
                      {u.faculty && <div className="muted small">{u.faculty}</div>}
                    </td>
                    <td className="small">{u.studentNumber ? `${u.studentNumber} · ${u.advisor ?? 'No advisor'}` : '—'}</td>
                    <td>
                      {u.id === me.id ? (
                        <span className="muted small">You</span>
                      ) : (
                        <label className="switch" title={u.isActive ? 'Deactivate account' : 'Activate account'}>
                          <input type="checkbox" checked={u.isActive} disabled={busy} onChange={() => toggleActive(u)} />
                          <span className="switch-track" />
                        </label>
                      )}
                    </td>
                    <td>
                      <button className="text-button" onClick={() => setEditing(u)}>
                        Edit
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Loader>
      </section>

      {editing && (
        <UserModal
          user={editing.id ? editing : null}
          isMe={editing.id === me.id}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            users.reload();
          }}
        />
      )}
    </>
  );
}

const EMPTY_FORM = {
  title: '',
  firstName: '',
  lastName: '',
  email: '',
  password: '',
  role: 'student',
  duties: [],
  departmentId: '',
  studentNumber: '',
  advisorId: '',
  enrollmentYear: new Date().getFullYear(),
};

function generatePassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return [...bytes].map((b) => chars[b % chars.length]).join('');
}

/** The form an account is edited in, as it starts out for `user` (or a new account). */
const formFor = (user) =>
  user
    ? {
        ...EMPTY_FORM,
        ...Object.fromEntries(
          ['title', 'firstName', 'lastName', 'email', 'role', 'departmentId', 'studentNumber', 'advisorId', 'enrollmentYear'].map((k) => [
            k,
            user[k] ?? EMPTY_FORM[k],
          ]),
        ),
        role: user.baseRole,
        duties: user.duties,
      }
    : EMPTY_FORM;

/** Creates an account, or edits `user`'s. Students stay students; staff can have any mix of duties. */
function UserModal({ user, isMe, onClose, onSaved }) {
  const departments = useApi('/departments');
  const advisors = useApi('/admin/users?role=advisor');
  const { busy, run } = useAction();
  const [form, setForm] = useState(() => formFor(user));
  const update = (field) => (e) => setForm({ ...form, [field]: e.target.value });
  const isStudent = form.role === 'student';
  const name = `${form.firstName} ${form.lastName}`;
  // Which account types it can take: any for a new one; an existing account keeps its side (student or staff).
  const types = ACCOUNT_TYPES.filter(([value]) => !user || (value === 'student') === (user.baseRole === 'student'));
  const toggleDuty = (duty) =>
    setForm({ ...form, duties: form.duties.includes(duty) ? form.duties.filter((d) => d !== duty) : [...form.duties, duty] });

  async function submit(event) {
    event.preventDefault();
    const body = {
      ...form,
      departmentId: form.departmentId ? Number(form.departmentId) : null,
      advisorId: form.advisorId ? Number(form.advisorId) : null,
      enrollmentYear: Number(form.enrollmentYear),
      duties: form.role === 'faculty' ? form.duties : [],
    };
    const ok = await run(
      () => (user ? api(`/admin/users/${user.id}`, { method: 'PUT', body }) : api('/admin/users', { method: 'POST', body })),
      user ? `${name} updated` : `Account created for ${name}`,
    );
    if (ok) onSaved();
  }

  return (
    <Modal title={user ? `Edit ${user.firstName} ${user.lastName}` : 'New user'} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        {types.length > 1 && (
          <div className="role-picker" role="group" aria-label="Account type">
            {types.map(([value, label]) => (
              <button
                type="button"
                key={value}
                className={form.role === value ? 'chip active' : 'chip'}
                onClick={() => setForm({ ...form, role: value })}
                disabled={isMe && value !== user.baseRole}
                title={isMe && value !== user.baseRole ? 'You cannot change your own account type' : undefined}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {form.role === 'faculty' && (
          <fieldset className="duty-picker">
            <legend>Duties on top of teaching (choose any)</legend>
            {DUTIES.map(([value, label, hint]) => (
              <label key={value} className="duty-option">
                <input type="checkbox" checked={form.duties.includes(value)} onChange={() => toggleDuty(value)} />
                <span>
                  <strong>{label}</strong>
                  <small className="muted">{hint}</small>
                </span>
              </label>
            ))}
            <span className="field-hint">Every academic staff member can teach sections; leave all unticked for a lecturer only.</span>
          </fieldset>
        )}
        <div className="form-row">
          {!isStudent && (
            <label>
              Title
              <input value={form.title} onChange={update('title')} placeholder="e.g. Asst. Prof. Dr." maxLength={40} />
            </label>
          )}
          <label className="grow">
            First name
            <input value={form.firstName} onChange={update('firstName')} required autoFocus />
          </label>
          <label className="grow">
            Last name
            <input value={form.lastName} onChange={update('lastName')} required />
          </label>
        </div>
        <div className="form-row">
          <label className="grow">
            Email
            <input type="email" value={form.email} onChange={update('email')} placeholder="name@final.edu.tr" required />
          </label>
          <label className="grow">
            {isStudent ? 'Program' : 'Department'}
            <SearchSelect
              value={form.departmentId}
              onChange={(departmentId) => setForm({ ...form, departmentId })}
              emptyLabel={isStudent ? undefined : user?.facultyName && !user.departmentId ? `None (${user.facultyName})` : 'None'}
              placeholder="Search departments…"
              required={isStudent || (!user && form.role !== 'admin')}
              options={departmentOptions(departments.data)}
            />
          </label>
        </div>
        <label>
          {user ? 'New password' : 'Initial password'}
          <div className="input-with-button">
            <input
              type="text"
              value={form.password}
              onChange={update('password')}
              minLength={8}
              required={!user}
              placeholder={user ? 'Leave empty to keep the current password' : undefined}
            />
            <button type="button" className="text-button" onClick={() => setForm({ ...form, password: generatePassword() })}>
              Generate
            </button>
          </div>
        </label>
        {isStudent && (
          <div className="form-row">
            <label>
              Student number
              <input value={form.studentNumber} onChange={update('studentNumber')} required />
            </label>
            <label>
              Entry year
              <input type="number" value={form.enrollmentYear} onChange={update('enrollmentYear')} required />
            </label>
            <label className="grow">
              Academic advisor
              <SearchSelect
                value={form.advisorId}
                onChange={(advisorId) => setForm({ ...form, advisorId })}
                emptyLabel="Not assigned"
                placeholder="Search advisors…"
                options={(advisors.data ?? []).map((a) => ({
                  value: a.id,
                  label: `${a.title ? `${a.title} ` : ''}${a.firstName} ${a.lastName}`,
                  hint: a.department ?? a.faculty,
                  group: a.facultyName ?? 'Other',
                })).sort((a, b) => a.group.localeCompare(b.group))}
              />
            </label>
          </div>
        )}
        <div className="form-actions">
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" disabled={busy}>
            {user ? 'Save changes' : 'Create account'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
