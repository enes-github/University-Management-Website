import { Fragment, useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useToast } from '../../components/feedback.jsx';
import SearchSelect from '../../components/SearchSelect.jsx';
import { useAction, useApi } from '../../hooks.js';
import { EmptyState, Loader, PageHeader, SearchBar, StatCard, timeAgo } from '../../components/ui.jsx';

const PAGE_SIZE = 50;
const EXPORT_LIMIT = 5000;
const ROLE_LABELS = { student: 'Student', faculty: 'Lecturer', advisor: 'Advisor', coordinator: 'Coordinator', dean: 'Dean', admin: 'IT Admin' };
const OUTCOMES = {
  success: ['OK', 'badge-approved'],
  failed: ['Failed', 'badge-pending'],
  denied: ['Refused', 'badge-rejected'],
  error: ['Server error', 'badge-rejected'],
};
// Quick time ranges: days back from today (null: everything).
const RANGES = [
  ['today', 'Today', 0],
  ['7d', '7 days', 6],
  ['30d', '30 days', 29],
  ['all', 'All time', null],
];
const EMPTY_FILTERS = { search: '', category: '', outcome: '', userId: '', role: '', from: '', to: '', entity: null };

const localDay = (date) => date.toLocaleDateString('en-CA'); // YYYY-MM-DD in local time
const dayStart = (day) => new Date(`${day}T00:00:00`);
const formatTime = (value) =>
  new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** The filters as a query string for /admin/audit. Dates are local days; `to` includes its whole day. */
function queryOf(filters, page, pageSize) {
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  for (const key of ['search', 'category', 'outcome', 'userId', 'role']) if (filters[key]) params.set(key, filters[key]);
  if (filters.from) params.set('from', dayStart(filters.from).toISOString());
  if (filters.to) {
    const end = dayStart(filters.to);
    end.setDate(end.getDate() + 1);
    params.set('to', end.toISOString());
  }
  if (filters.entity) {
    params.set('entityType', filters.entity.type);
    params.set('entityId', String(filters.entity.id));
  }
  return params.toString();
}

/**
 * Admins' view of the audit log: every change made in the portal, sign-ins and refused requests,
 * with search, filters, the full details of each entry and a CSV export.
 */
export default function AuditLog() {
  const summary = useApi('/admin/audit/summary');
  const { busy, run } = useAction();
  const toast = useToast();
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [searchText, setSearchText] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(null);
  const log = useApi(`/admin/audit?${queryOf(filters, page, PAGE_SIZE)}`);

  // Search as you type, once typing pauses.
  useEffect(() => {
    const timer = setTimeout(() => setFilter('search', searchText.trim()), 300);
    return () => clearTimeout(timer);
  }, [searchText]);

  function setFilter(key, value) {
    setFilters((f) => (f[key] === value ? f : { ...f, [key]: value }));
    setPage(1);
    setOpen(null);
  }
  const setRange = (daysBack) => {
    setFilters((f) => ({ ...f, from: daysBack == null ? '' : localDay(new Date(Date.now() - daysBack * 86400000)), to: '' }));
    setPage(1);
  };
  const activeRange = RANGES.find(([, , back]) =>
    back == null ? !filters.from && !filters.to : !filters.to && filters.from === localDay(new Date(Date.now() - back * 86400000)),
  )?.[0];
  const clearAll = () => {
    setFilters(EMPTY_FILTERS);
    setSearchText('');
    setPage(1);
  };
  const filtered = Object.entries(filters).some(([k, v]) => v && v !== EMPTY_FILTERS[k]);

  const refresh = () => {
    log.reload();
    summary.reload();
  };

  async function exportCsv() {
    const message = await run(async () => {
      const { rows, total } = await api(`/admin/audit?${queryOf(filters, 1, EXPORT_LIMIT)}`);
      const cell = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`;
      const header = ['Time (UTC)', 'User', 'Roles', 'Category', 'Action', 'Summary', 'Outcome', 'Error', 'Record', 'Method', 'Path', 'Status', 'Duration ms', 'IP', 'Browser'];
      const lines = rows.map((r) =>
        [r.at, r.userName, r.roles.join(' '), r.category, r.action, r.summary, r.outcome, r.error, r.entityType ? `${r.entityType} ${r.entityId}` : '',
          r.method, r.path, r.status, r.durationMs, r.ip, r.userAgent].map(cell).join(','),
      );
      // The byte-order mark makes Excel read Turkish characters correctly.
      const blob = new Blob(['﻿' + [header.map(cell).join(','), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `audit-log-${localDay(new Date())}.csv`;
      link.click();
      URL.revokeObjectURL(link.href);
      return total > rows.length ? `Exported the newest ${rows.length} of ${total} entries` : `Exported ${rows.length} entries`;
    });
    if (message) toast.success(message);
  }

  const s = summary.data;
  const data = log.data;
  const categoryLabel = (key) => s?.categories.find((c) => c.key === key)?.label ?? key;
  const people = s?.people ?? [];
  const firstRow = data ? (data.page - 1) * data.pageSize + 1 : 0;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <>
      <PageHeader
        title="Audit Log"
        subtitle={s ? `${s.total.toLocaleString()} entries${s.firstAt ? ` since ${formatTime(s.firstAt)}` : ''} · every change, sign-in and refused request` : 'Every change, sign-in and refused request'}
      >
        <button className="button" onClick={refresh} disabled={log.loading}>
          ↻ Refresh
        </button>
        <button className="button" onClick={exportCsv} disabled={busy || !data?.total}>
          {busy ? 'Exporting…' : '⇩ Export CSV'}
        </button>
      </PageHeader>

      {s && (
        <>
          <div className="stats">
            <StatCard label="Events · last 24 h" value={s.last24h.total} hint={`${s.last24h.people} people`} />
            <StatCard label="Changes made" value={s.last24h.changes} hint="last 24 hours" />
            <StatCard label="Sign-ins" value={s.last24h.signIns} hint="last 24 hours" />
            <StatCard label="Failed sign-ins" value={s.last24h.failedSignIns} hint="last 24 hours" tone={s.last24h.failedSignIns ? 'warning' : undefined} />
            <StatCard label="Refused requests" value={s.last24h.denied} hint="no permission" tone={s.last24h.denied ? 'warning' : undefined} />
            <StatCard label="Server errors" value={s.last24h.errors} hint="last 24 hours" tone={s.last24h.errors ? 'danger' : undefined} />
          </div>
          {s.suspicious.length > 0 && (
            <div className="alert alert-warning">
              ⚠ Repeated failed sign-ins in the last 24 hours:{' '}
              {s.suspicious.map((x, i) => (
                <Fragment key={x.email ?? i}>
                  {i > 0 && ', '}
                  <button className="text-button" onClick={() => setSearchText(x.email ?? '')}>
                    {x.email ?? '(no email)'}
                  </button>{' '}
                  ({x.attempts} attempts, last {timeAgo(x.lastAt)})
                </Fragment>
              ))}
              . Someone may be guessing a password.
            </div>
          )}
        </>
      )}

      <section className="card">
        <div className="filters">
          <SearchBar placeholder="Search summaries, people, emails, IPs…" value={searchText} onChange={setSearchText} />
          <div className="chips">
            {RANGES.map(([key, label, back]) => (
              <button key={key} className={`chip ${activeRange === key ? 'active' : ''}`} onClick={() => setRange(back)}>
                {label}
              </button>
            ))}
          </div>
          <label className="inline-field small">
            From <input type="date" value={filters.from} max={filters.to || undefined} onChange={(e) => setFilter('from', e.target.value)} />
          </label>
          <label className="inline-field small">
            To <input type="date" value={filters.to} min={filters.from || undefined} onChange={(e) => setFilter('to', e.target.value)} />
          </label>
        </div>
        <div className="filters">
          <select value={filters.category} onChange={(e) => setFilter('category', e.target.value)} aria-label="Category">
            <option value="">All categories</option>
            {s?.categories.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label} ({c.count})
              </option>
            ))}
          </select>
          <select value={filters.outcome} onChange={(e) => setFilter('outcome', e.target.value)} aria-label="Outcome">
            <option value="">Any outcome</option>
            {Object.entries(OUTCOMES).map(([key, [label]]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
          <select value={filters.role} onChange={(e) => setFilter('role', e.target.value)} aria-label="Role">
            <option value="">Any role</option>
            {Object.entries(ROLE_LABELS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
          <SearchSelect
            ariaLabel="Person"
            value={filters.userId}
            onChange={(v) => setFilter('userId', v)}
            emptyLabel="Everyone"
            placeholder="Filter by person…"
            options={people.map((p) => ({ value: String(p.id), label: p.name ?? `User ${p.id}`, hint: `${p.roles.map((r) => ROLE_LABELS[r] ?? r).join(', ')} · ${p.count}` }))}
          />
          {filters.entity && (
            <span className="chip active static">
              {filters.entity.label}
              <button className="text-button chip-remove" onClick={() => setFilter('entity', null)} aria-label="Stop filtering by this record">
                ×
              </button>
            </span>
          )}
          {filtered && (
            <button className="button small" onClick={clearAll}>
              Clear filters
            </button>
          )}
        </div>

        <Loader state={log} rows={8}>
          {data && data.rows.length === 0 ? (
            <EmptyState icon="🗂" title={filtered ? 'Nothing matches these filters' : 'The audit log is empty'}>
              {filtered ? 'Try a wider time range or clear the filters.' : 'Changes, sign-ins and refused requests will appear here.'}
            </EmptyState>
          ) : (
            data && (
              <>
                <table className="audit-table">
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>Who</th>
                      <th>What</th>
                      <th>Details</th>
                      <th>Outcome</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.map((r) => {
                      const expanded = open === r.id;
                      const [outcomeLabel, outcomeClass] = OUTCOMES[r.outcome] ?? [r.outcome, ''];
                      return (
                        <Fragment key={r.id}>
                          <tr className={`audit-row ${expanded ? 'open' : ''} audit-${r.outcome}`} onClick={() => setOpen(expanded ? null : r.id)}>
                            <td className="nowrap" title={formatTime(r.at)}>
                              <span className={`chevron small ${expanded ? 'open' : ''}`}>›</span> {timeAgo(r.at)}
                              <div className="muted small">{new Date(r.at).toLocaleTimeString('en-GB')}</div>
                            </td>
                            <td>
                              {r.userName ?? <span className="muted">{r.category === 'system' ? 'System' : 'Not signed in'}</span>}
                              {r.roles.length > 0 && <div className="muted small">{r.roles.map((x) => ROLE_LABELS[x] ?? x).join(', ')}</div>}
                            </td>
                            <td>
                              <strong>{r.action}</strong>
                              <div className="muted small">{categoryLabel(r.category)}</div>
                            </td>
                            <td className="audit-summary">
                              {r.summary}
                              {r.error && <div className="text-danger small">{r.error}</div>}
                            </td>
                            <td>
                              <span className={`badge ${outcomeClass}`}>{outcomeLabel}</span>
                            </td>
                          </tr>
                          {expanded && (
                            <tr className="detail-row">
                              <td colSpan={5}>
                                <EntryDetails
                                  entry={r}
                                  onPerson={() => setFilter('userId', String(r.userId))}
                                  onRecord={() => setFilter('entity', { type: r.entityType, id: r.entityId, label: `${r.entityType} #${r.entityId}` })}
                                />
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
                <div className="pager">
                  <span className="muted small">
                    {firstRow.toLocaleString()}–{(firstRow + data.rows.length - 1).toLocaleString()} of {data.total.toLocaleString()}
                  </span>
                  <button className="button small" disabled={page <= 1} onClick={() => setPage(1)}>
                    « First
                  </button>
                  <button className="button small" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                    ‹ Newer
                  </button>
                  <span className="small">
                    Page {page} of {pages}
                  </span>
                  <button className="button small" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
                    Older ›
                  </button>
                </div>
              </>
            )
          )}
        </Loader>
      </section>
    </>
  );
}

function EntryDetails({ entry: r, onPerson, onRecord }) {
  const fields = [
    ['Time', formatTime(r.at)],
    ['Request', r.method ? `${r.method} ${r.path}` : '—'],
    ['Response', r.status ? `HTTP ${r.status}${r.durationMs != null ? ` in ${r.durationMs} ms` : ''}` : '—'],
    ['IP address', r.ip ?? '—'],
    ['Browser', r.userAgent ?? '—'],
    ['Record', r.entityType ? `${r.entityType} #${r.entityId}` : '—'],
  ];
  return (
    <div className="audit-details">
      <dl className="profile-grid">
        {fields.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd className={label === 'Browser' ? 'small' : undefined}>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="form-actions">
        {r.userId && (
          <button className="button small" onClick={onPerson}>
            All activity by {r.userName ?? 'this user'}
          </button>
        )}
        {r.entityType && (
          <button className="button small" onClick={onRecord}>
            History of this {r.entityType}
          </button>
        )}
      </div>
      {r.details && Object.values(r.details).some((v) => v !== undefined) && (
        <>
          <h4>Data sent and received</h4>
          <pre className="audit-json">{JSON.stringify(r.details, null, 2)}</pre>
        </>
      )}
    </div>
  );
}
