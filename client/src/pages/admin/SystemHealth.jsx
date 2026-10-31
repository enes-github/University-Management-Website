import { useEffect, useState } from 'react';
import { useApi } from '../../hooks.js';
import { Loader, StatCard, timeAgo } from '../../components/ui.jsx';

const REFRESH_SECONDS = 10;
const ROLE_NAMES = { student: 'students', faculty: 'lecturers', advisor: 'advisors', coordinator: 'coordinators', dean: 'deans', admin: 'admins' };
const LEVELS = {
  fault: { icon: '⛔', label: 'Fault', className: 'alert-error' },
  warning: { icon: '⚠', label: 'Warning', className: 'alert-warning' },
  info: { icon: 'ℹ', label: 'Info', className: 'alert-info' },
};

function formatBytes(bytes) {
  if (bytes == null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function formatUptime(seconds) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m ${seconds % 60}s`;
}

const clock = (iso) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const ms = (value) => (value == null ? '—' : `${value} ms`);

/**
 * The admin's System Health panel: who is online, API traffic and response times, process, server and
 * database health, and the warnings and faults the API has noticed. Refreshes every 10 seconds.
 */
export default function SystemHealth() {
  const health = useApi('/admin/system');
  const data = health.data;

  useEffect(() => {
    const timer = setInterval(() => !document.hidden && health.reload(), REFRESH_SECONDS * 1000);
    return () => clearInterval(timer);
  }, [health.reload]);

  return (
    <section className="card system-health">
      <div className="card-title-row">
        <h2>System health</h2>
        <span className="muted small">
          {data && `Updated ${new Date(data.generatedAt).toLocaleTimeString('en-GB')} · refreshes every ${REFRESH_SECONDS} s `}
          <button className="button small" onClick={health.reload} disabled={health.loading}>
            Refresh
          </button>
        </span>
      </div>
      <Loader state={health} rows={5}>
        {data && <HealthBody data={data} />}
      </Loader>
    </section>
  );
}

function HealthBody({ data }) {
  const { online, traffic, process: proc, system, db, thresholds: t } = data;
  const freePercent = Math.round((system.freeMemory / system.totalMemory) * 100);
  const roles = Object.entries(online.byRole)
    .map(([role, n]) => `${n} ${n === 1 ? ROLE_NAMES[role].replace(/s$/, '') : ROLE_NAMES[role]}`)
    .join(', ');

  return (
    <>
      {data.alerts.length === 0 ? (
        <div className="alert alert-success">✓ All systems normal: no warnings or faults right now.</div>
      ) : (
        data.alerts.map((a) => (
          <div key={a.title} className={`alert ${LEVELS[a.level].className}`} role="alert">
            <strong>
              {LEVELS[a.level].icon} {LEVELS[a.level].label}: {a.title}
            </strong>
            {a.detail && <div className="small">{a.detail}</div>}
          </div>
        ))
      )}

      <div className="stats">
        <StatCard label="Online now" value={String(online.total)} hint={roles || `no one in the last ${online.windowMinutes} min`} />
        <StatCard label="Requests / min" value={String(traffic.requestsPerMinute)} hint={`${traffic.requests} in the last 5 min`} />
        <StatCard
          label="Response time"
          value={ms(traffic.avgMs)}
          hint={`average · 95% within ${ms(traffic.p95Ms)}`}
          tone={traffic.p95Ms > t.p95Ms ? 'warning' : undefined}
        />
        <StatCard
          label="Server errors"
          value={`${traffic.errorRate}%`}
          hint={`${traffic.serverErrors} server · ${traffic.clientErrors} refused (4xx)`}
          tone={traffic.errorRate >= t.errorRateFault ? 'danger' : traffic.errorRate >= t.errorRateWarning ? 'warning' : undefined}
        />
        <StatCard
          label="Database"
          value={db.ok ? ms(db.latencyMs) : db.ok === false ? 'Down' : '—'}
          hint={db.ok ? `connected · ${db.pool?.borrowed ?? 0} of ${db.pool?.size ?? 0} connections busy` : (db.error ?? 'not checked yet')}
          tone={db.ok === false ? 'danger' : db.latencyMs > t.dbLatencyMs ? 'warning' : undefined}
        />
        <StatCard
          label="Network"
          value={`${formatBytes(traffic.bytesOutPerMinute)}/min`}
          hint={`sent · ${formatBytes(traffic.bytesInPerMinute)}/min received`}
        />
        <StatCard
          label="API memory"
          value={formatBytes(proc.rss)}
          hint={`heap ${formatBytes(proc.heapUsed)} (${proc.heapPercent}% of limit)`}
          tone={proc.heapPercent > t.heapPercent ? 'warning' : undefined}
        />
        <StatCard
          label="Server memory free"
          value={`${freePercent}%`}
          hint={`${formatBytes(system.freeMemory)} of ${formatBytes(system.totalMemory)}`}
          tone={freePercent < t.systemFreeMemoryPercent ? 'warning' : undefined}
        />
        <StatCard
          label="CPU (API)"
          value={`${proc.cpuPercent}%`}
          hint={`${system.cpus} cores · event loop delay ${ms(proc.eventLoop.meanMs)}`}
          tone={proc.cpuPercent > t.cpuPercent || proc.eventLoop.meanMs > t.eventLoopLagMs ? 'warning' : undefined}
        />
        <StatCard label="Uptime" value={formatUptime(proc.uptimeSeconds)} hint={`Node ${system.node} · ${system.platform}`} />
      </div>

      <div className="health-charts">
        <MiniBars
          title="Requests per minute"
          series={data.series}
          value={(m) => m.requests}
          describe={(m) => `${m.requests} requests${m.serverErrors ? ` · ${m.serverErrors} server errors` : ''}`}
        />
        <MiniBars
          title="Slowest 5% of responses per minute (ms)"
          series={data.series}
          value={(m) => m.p95Ms}
          describe={(m) => (m.p95Ms == null ? 'no requests' : `95% within ${m.p95Ms} ms · average ${m.avgMs} ms`)}
          limit={t.p95Ms}
        />
      </div>

      <div className="health-tables">
        <div>
          <h3>Online users</h3>
          {online.users.length === 0 ? (
            <p className="muted small">No one has used the portal in the last {online.windowMinutes} minutes.</p>
          ) : (
            <table className="compact-table">
              <tbody>
                {online.users.map((u) => (
                  <tr key={u.id}>
                    <td>{u.name}</td>
                    <td>
                      <span className={`role role-${u.role}`}>{u.role}</span>
                    </td>
                    <td className="muted small nowrap">{timeAgo(u.lastSeen)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {online.total > online.users.length && <p className="muted small">and {online.total - online.users.length} more</p>}
        </div>
        <div>
          <h3>Slowest endpoints</h3>
          {data.slowest.length === 0 ? (
            <p className="muted small">No requests yet.</p>
          ) : (
            <table className="compact-table">
              <thead>
                <tr>
                  <th>Endpoint</th>
                  <th>Calls</th>
                  <th>Avg</th>
                  <th>Max</th>
                </tr>
              </thead>
              <tbody>
                {data.slowest.map((r) => (
                  <tr key={r.route}>
                    <td className="small mono">
                      {r.route}
                      {r.errors > 0 && <span className="text-danger"> · {r.errors} errors</span>}
                    </td>
                    <td>{r.count}</td>
                    <td className={r.avgMs > t.p95Ms ? 'text-warning' : undefined}>{r.avgMs} ms</td>
                    <td>{r.maxMs} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      <h3>Fault and warning log</h3>
      {data.events.length === 0 ? (
        <p className="muted small">Nothing has gone wrong since the API started {formatUptime(proc.uptimeSeconds)} ago.</p>
      ) : (
        <table className="compact-table">
          <tbody>
            {data.events.map((e, i) => (
              <tr key={`${e.at}-${i}`}>
                <td className="muted small nowrap">{new Date(e.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' })}</td>
                <td className="nowrap">
                  <span className={`level level-${e.level}`}>
                    {LEVELS[e.level].icon} {LEVELS[e.level].label}
                  </span>
                </td>
                <td>
                  {e.message}
                  {e.detail && <div className="muted small">{e.detail}</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="muted small">Counted in the API&apos;s memory since it last started; a restart starts the numbers again.</p>
    </>
  );
}

/** A small column chart of one value per minute over the last 30 minutes, with a hover readout. */
function MiniBars({ title, series, value, describe, limit }) {
  const [hover, setHover] = useState(null);
  const values = series.map(value);
  const max = Math.max(...values.map((v) => v ?? 0), 1);
  const shown = hover ?? series.length - 1;
  const overLimit = limit && max > limit;

  return (
    <figure className="mini-bars">
      <figcaption>
        <strong>{title}</strong>
        <span className="muted small">
          {clock(series[shown].minute)} · {describe(series[shown])}
        </span>
      </figcaption>
      <div className="mini-bars-plot" onMouseLeave={() => setHover(null)}>
        <span className="mini-bars-max muted">{max}</span>
        {overLimit && <span className="mini-bars-limit" style={{ bottom: `${(limit / max) * 100}%` }} title={`Limit ${limit}`} />}
        {series.map((m, i) => (
          <div
            key={m.minute}
            className={`mini-bar-slot ${i === hover ? 'active' : ''}`}
            onMouseEnter={() => setHover(i)}
            title={`${clock(m.minute)} · ${describe(m)}`}
          >
            {values[i] > 0 && <span className="mini-bar" style={{ height: `${(values[i] / max) * 100}%` }} />}
          </div>
        ))}
      </div>
      <div className="mini-bars-axis muted">
        <span>{clock(series[0].minute)}</span>
        <span>now</span>
      </div>
    </figure>
  );
}
