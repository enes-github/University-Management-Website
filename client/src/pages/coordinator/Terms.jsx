import { useState } from 'react';
import { api } from '../../api.js';
import { hasRole, useAuth } from '../../auth.jsx';
import { Modal, useConfirm } from '../../components/feedback.jsx';
import { useAction, useApi } from '../../hooks.js';
import { Loader, PageHeader, formatDate } from '../../components/ui.jsx';

// Deans (and admins) create terms, choose the current one and open or close registration for their
// faculty (admins: any faculty). Coordinators see the terms and the registration status read-only.
export default function Terms() {
  const { user } = useAuth();
  const manages = hasRole(user, 'dean', 'admin');
  const terms = useApi('/terms');
  const confirm = useConfirm();
  const { busy, run } = useAction();
  // null: closed, {}: a new term, a term: editing it.
  const [editing, setEditing] = useState(null);

  const patch = (term, body, message) =>
    run(() => api(`/terms/${term.id}`, { method: 'PATCH', body }).then(terms.reload), message);

  async function makeCurrent(term) {
    const ok = await confirm({
      title: `Make ${term.name} the current term?`,
      message:
        'Terms are university-wide: every faculty will see this term on their dashboard, schedule and registration pages. ' +
        'Registration starts closed until each dean opens it.',
      confirmLabel: 'Make current',
    });
    if (ok) patch(term, { isCurrent: true }, `${term.name} is now the current term`);
  }

  return (
    <>
      <PageHeader
        title="Terms & Registration"
        subtitle={manages ? 'Create terms, choose the current one and control registration' : 'Terms and registration are managed by the deans'}
      >
        {manages && (
          <button className="button primary" onClick={() => setEditing({})}>
            + New term
          </button>
        )}
      </PageHeader>

      <Loader state={terms}>
        <div className="term-list">
          {terms.data?.map((t) => (
            <section key={t.id} className={`card term-card ${t.isCurrent ? 'is-current' : ''}`}>
              <div>
                <div className="term-title">
                  <h2>{t.name}</h2>
                  {t.isCurrent && <span className="badge badge-approved">Current term</span>}
                </div>
                <p className="muted small">
                  {formatDate(t.startDate)} – {formatDate(t.endDate)} · {t.sections} sections
                </p>
              </div>
              <div className="term-actions">
                {manages && (
                  <button className="button" onClick={() => setEditing(t)}>
                    Edit
                  </button>
                )}
                {t.isCurrent ? (
                  !manages && (
                    <span className={`pill ${t.registrationOpen ? 'pill-open' : 'pill-closed'}`} title="Set by your faculty's dean">
                      Registration {t.registrationOpen ? 'open' : 'closed'} · set by the dean
                    </span>
                  )
                ) : (
                  manages && (
                    <button className="button" disabled={busy} onClick={() => makeCurrent(t)}>
                      Make current
                    </button>
                  )
                )}
              </div>
            </section>
          ))}
        </div>
      </Loader>

      {manages && <RegistrationPeriod />}
      <LoadRules />

      {editing && (
        <TermModal
          term={editing.id ? editing : null}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            terms.reload();
          }}
        />
      )}
    </>
  );
}

/** Creates a term, or renames `term` and changes its dates. */
function TermModal({ term, onClose, onSaved }) {
  const { busy, run } = useAction();
  const [form, setForm] = useState(() =>
    term ? { name: term.name, startDate: term.startDate, endDate: term.endDate } : { name: '', startDate: '', endDate: '' },
  );
  const update = (field) => (e) => setForm({ ...form, [field]: e.target.value });
  const badDates = form.startDate && form.endDate && form.endDate <= form.startDate;

  async function submit(event) {
    event.preventDefault();
    const ok = await run(
      () => (term ? api(`/terms/${term.id}`, { method: 'PUT', body: form }) : api('/terms', { method: 'POST', body: form })),
      term ? `${form.name} updated` : `${form.name} created`,
    );
    if (ok) onSaved();
  }

  return (
    <Modal title={term ? `Edit ${term.name}` : 'New term'} onClose={onClose} size="small">
      <form className="form" onSubmit={submit}>
        <label>
          Name
          <input value={form.name} onChange={update('name')} placeholder="Spring 2027" maxLength={30} required autoFocus />
        </label>
        <div className="form-row">
          <label className="grow">
            Starts
            <input type="date" value={form.startDate} onChange={update('startDate')} required />
          </label>
          <label className="grow">
            Ends
            <input type="date" value={form.endDate} onChange={update('endDate')} required />
          </label>
        </div>
        {badDates && <p className="text-danger small">The term must end after it starts.</p>}
        <p className="muted small">
          {term
            ? 'The dates must still cover any attendance already taken in this term.'
            : 'New terms start closed. Add sections, then make the term current and open registration.'}
        </p>
        <div className="form-actions">
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" disabled={busy || badDates}>
            {term ? 'Save changes' : 'Create term'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** The course-load rules registration enforces (Öğretim, Sınav ve Başarı Yönetmeliği, article 10). */
function LoadRules() {
  return (
    <section className="card">
      <h2>Course load rules</h2>
      <ul className="plain-list">
        <li>
          <strong>Normal load:</strong> the number of credit courses (electives included) in the student&apos;s semester of
          their curriculum. Students can&apos;t take more than that.
        </li>
        <li>
          <strong>Extra courses:</strong> after two completed semesters, a GPA (cumulative or last semester) of 2.50–2.99
          allows one extra course and 3.00 or more allows two, with advisor approval.
        </li>
        <li>
          <strong>Academic probation</strong> (CGPA below 2.00): at most two new courses (three in the Faculty of Law), and
          failed courses come first.
        </li>
      </ul>
      <p className="muted small">From FIU&apos;s Öğretim, Sınav ve Başarı Yönetmeliği, article 10. Checked for students and advisors alike.</p>
    </section>
  );
}

/** Registration open/closed per faculty for the current term: a dean's own faculty, or every faculty for admins. */
function RegistrationPeriod() {
  const registration = useApi('/dean/registration');
  const confirm = useConfirm();
  const { busy, run } = useAction();
  const faculties = registration.data?.faculties ?? [];
  const term = registration.data?.term;
  const single = faculties.length === 1;

  async function set(open, faculty) {
    const who = faculty ? faculty.name : 'every faculty';
    const ok = await confirm({
      title: open ? `Open registration for ${who}?` : `Close registration for ${who}?`,
      message: open
        ? `Students will be able to plan, send and drop ${term.name} courses.`
        : `Students will no longer be able to change their ${term.name} courses. Advisors can still make changes.`,
      confirmLabel: open ? 'Open registration' : 'Close registration',
      danger: !open,
    });
    if (!ok) return;
    await run(
      () => api('/dean/registration', { method: 'PUT', body: { open, ...(faculty && !single ? { facultyId: faculty.id } : {}) } }),
      `Registration ${open ? 'opened' : 'closed'} for ${who}`,
    );
    await registration.reload();
  }

  const status = (f) => (
    <label className="switch">
      <input type="checkbox" checked={f.open} disabled={busy} onChange={() => set(!f.open, f)} />
      <span className="switch-track" />
      {f.open ? 'Open' : 'Closed'}
    </label>
  );
  const changed = (f) =>
    f.changedAt ? `Changed by ${f.changedBy ?? 'an administrator'} on ${formatDate(f.changedAt)}` : 'Not changed this term';

  return (
    <section className="card">
      <div className="card-title-row">
        <h2>Registration period{term && ` · ${term.name}`}</h2>
        {!single && faculties.length > 0 && (
          <div className="form-actions">
            <button className="button small" disabled={busy} onClick={() => set(false)}>
              Close all
            </button>
            <button className="button small primary" disabled={busy} onClick={() => set(true)}>
              Open all
            </button>
          </div>
        )}
      </div>
      <Loader state={registration} rows={2}>
        {single ? (
          <div className="term-card registration-single">
            <div>
              <h3>{faculties[0].name}</h3>
              <p className="muted small">{changed(faculties[0])}</p>
            </div>
            {status(faculties[0])}
          </div>
        ) : (
          <table className="limits-table">
            <tbody>
              {faculties.map((f) => (
                <tr key={f.id}>
                  <td>
                    {f.name}
                    <div className="muted small">{changed(f)}</div>
                  </td>
                  <td className="nowrap">{status(f)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Loader>
      <p className="muted small">
        While registration is closed, students can&apos;t send or drop courses; their advisors still can.
      </p>
    </section>
  );
}

