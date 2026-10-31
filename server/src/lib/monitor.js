// In-memory monitoring for the admin's System Health panel: who is online, request traffic and response
// times per minute, process and database health, and a log of faults and warnings. Nothing is stored in
// the database, so the numbers start again when the API restarts.
import os from 'node:os';
import v8 from 'node:v8';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { getPool } from '../db.js';

const MINUTES = 30; // history kept for the charts
const ONLINE_MS = 5 * 60 * 1000; // a user counts as online for 5 minutes after their last request
const SLOW_REQUEST_MS = 2000;
const MAX_SAMPLES = 2000; // response times kept per minute for the p95
const MAX_EVENTS = 60;

// Limits that turn into warnings (and faults) on the panel.
export const THRESHOLDS = {
  errorRateWarning: 5, // % of requests answered with a server error, over the last 5 minutes
  errorRateFault: 20,
  p95Ms: 1000,
  dbLatencyMs: 250,
  eventLoopLagMs: 100,
  heapPercent: 85,
  systemFreeMemoryPercent: 10,
  cpuPercent: 85,
};

const startedAt = Date.now();
const minutes = new Map(); // minute timestamp -> bucket
const online = new Map(); // userId -> { role, lastSeen }
const routes = new Map(); // "GET /api/student/registration" -> { count, totalMs, maxMs, errors }
const events = []; // newest first
let db = { ok: null, latencyMs: null, checkedAt: null, error: null };

const LOOP_RESOLUTION_MS = 20;
const loopDelay = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
loopDelay.enable();
let loop = { meanMs: 0, maxMs: 0 };
let cpu = { percent: 0 };
let lastCpu = process.cpuUsage();
let lastCpuAt = process.hrtime.bigint();

/** Adds an entry to the event log. level: 'fault' | 'warning' | 'info'. */
export function logEvent(level, message, detail = null) {
  events.unshift({ at: new Date().toISOString(), level, message, detail });
  events.length = Math.min(events.length, MAX_EVENTS);
}

const minuteOf = (time) => Math.floor(time / 60000) * 60000;

function bucket(time) {
  const key = minuteOf(time);
  let b = minutes.get(key);
  if (!b) {
    b = { requests: 0, serverErrors: 0, clientErrors: 0, totalMs: 0, samples: [], bytesIn: 0, bytesOut: 0 };
    minutes.set(key, b);
    for (const old of minutes.keys()) if (old < key - MINUTES * 60000) minutes.delete(old);
  }
  return b;
}

/** Express middleware: times every API request and counts its traffic. */
export function trackRequests(req, res, next) {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    const b = bucket(Date.now());
    b.requests += 1;
    b.totalMs += ms;
    if (b.samples.length < MAX_SAMPLES) b.samples.push(ms);
    if (res.statusCode >= 500) b.serverErrors += 1;
    else if (res.statusCode >= 400) b.clientErrors += 1;
    b.bytesIn += Number(req.headers['content-length'] ?? 0);
    b.bytesOut += Number(res.getHeader('content-length') ?? 0);

    // Group by route pattern (/sections/:id) rather than the actual URL, so ids don't split the stats.
    const path = (req.route ? `${req.baseUrl}${req.route.path}` : req.baseUrl || req.path).replace(/(.)\/$/, '$1');
    const key = `${req.method} ${path}`;
    const r = routes.get(key) ?? { count: 0, totalMs: 0, maxMs: 0, errors: 0 };
    r.count += 1;
    r.totalMs += ms;
    r.maxMs = Math.max(r.maxMs, ms);
    if (res.statusCode >= 500) r.errors += 1;
    routes.set(key, r);
    if (ms > SLOW_REQUEST_MS) logEvent('warning', `Slow request: ${key}`, `took ${Math.round(ms)} ms`);
  });
  next();
}

/** Express middleware (after authenticate): remembers who made a request, for the online count. */
export function trackUser(req, res, next) {
  if (req.user) online.set(req.user.id, { role: req.user.role, lastSeen: Date.now() });
  next();
}

/** Called by the error handler for errors that became a 500 response. */
export function recordServerError(req, err) {
  logEvent('fault', `Server error on ${req.method} ${req.originalUrl.split('?')[0]}`, err?.message ?? String(err));
}

export async function checkDatabase() {
  const start = process.hrtime.bigint();
  try {
    const pool = await getPool();
    await pool.request().query('SELECT 1 AS ok');
    const latencyMs = Math.round((Number(process.hrtime.bigint() - start) / 1e6) * 10) / 10;
    if (db.ok === false) logEvent('info', 'Database connection restored', `after: ${db.error}`);
    db = { ok: true, latencyMs, checkedAt: new Date().toISOString(), error: null, pool: { size: pool.size, available: pool.available, borrowed: pool.borrowed, pending: pool.pending } };
  } catch (err) {
    if (db.ok !== false) logEvent('fault', 'Database is unreachable', err.message);
    db = { ok: false, latencyMs: null, checkedAt: new Date().toISOString(), error: err.message };
  }
  return db;
}

// Background sampling: CPU and event-loop lag every 5 seconds, the database every 30 seconds, so a fault
// is logged even when no one has the panel open.
setInterval(() => {
  const now = process.hrtime.bigint();
  const used = process.cpuUsage(lastCpu);
  const elapsedUs = Number(now - lastCpuAt) / 1000;
  cpu = { percent: Math.round(((used.user + used.system) / elapsedUs / os.cpus().length) * 1000) / 10 };
  lastCpu = process.cpuUsage();
  lastCpuAt = now;
  // The histogram measures whole timer intervals; the lag is what goes beyond the sampling interval.
  const lag = (ns) => Math.max(0, Math.round((ns / 1e6 - LOOP_RESOLUTION_MS) * 10) / 10);
  loop = { meanMs: lag(loopDelay.mean), maxMs: lag(loopDelay.max) };
  loopDelay.reset();
}, 5000).unref();
setInterval(checkDatabase, 30000).unref();
checkDatabase();

const p95 = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]);
};

/** Totals over the minutes from `since` on. */
function totals(since) {
  const list = [...minutes.entries()].filter(([t]) => t >= since).map(([, b]) => b);
  const sum = (field) => list.reduce((n, b) => n + b[field], 0);
  const requests = sum('requests');
  return {
    requests,
    serverErrors: sum('serverErrors'),
    clientErrors: sum('clientErrors'),
    avgMs: requests ? Math.round(sum('totalMs') / requests) : null,
    p95Ms: p95(list.flatMap((b) => b.samples)),
    bytesIn: sum('bytesIn'),
    bytesOut: sum('bytesOut'),
    errorRate: requests ? Math.round((sum('serverErrors') / requests) * 1000) / 10 : 0,
  };
}

/** Everything the System Health panel shows. `names` maps online user ids to display names. */
export async function systemSnapshot(loadNames) {
  const now = Date.now();
  await checkDatabase();
  for (const [id, u] of online) if (now - u.lastSeen > ONLINE_MS) online.delete(id);

  const thisMinute = minuteOf(now);
  const series = Array.from({ length: MINUTES }, (_, i) => {
    const minute = thisMinute - (MINUTES - 1 - i) * 60000;
    const b = minutes.get(minute);
    return {
      minute: new Date(minute).toISOString(),
      requests: b?.requests ?? 0,
      serverErrors: b?.serverErrors ?? 0,
      avgMs: b?.requests ? Math.round(b.totalMs / b.requests) : null,
      p95Ms: b ? p95(b.samples) : null,
      bytesIn: b?.bytesIn ?? 0,
      bytesOut: b?.bytesOut ?? 0,
    };
  });
  // The last five whole minutes plus the current one, so rates don't jump when a minute starts.
  const windowStart = thisMinute - 5 * 60000;
  const recent = totals(windowStart);
  const windowMinutes = Math.max((now - Math.max(windowStart, startedAt)) / 60000, 1);

  const memory = process.memoryUsage();
  const heapLimit = v8.getHeapStatistics().heap_size_limit;
  const system = {
    platform: `${os.type()} ${os.release()}`,
    node: process.version,
    cpus: os.cpus().length,
    totalMemory: os.totalmem(),
    freeMemory: os.freemem(),
  };
  const proc = {
    uptimeSeconds: Math.round((now - startedAt) / 1000),
    cpuPercent: cpu.percent,
    rss: memory.rss,
    heapUsed: memory.heapUsed,
    heapLimit,
    heapPercent: Math.round((memory.heapUsed / heapLimit) * 1000) / 10,
    eventLoop: loop,
  };

  const users = [...online.entries()].sort((a, b) => b[1].lastSeen - a[1].lastSeen);
  const names = await loadNames(users.map(([id]) => id));
  const byRole = {};
  for (const [, u] of users) byRole[u.role] = (byRole[u.role] ?? 0) + 1;

  const slowest = [...routes.entries()]
    .map(([route, r]) => ({ route, count: r.count, avgMs: Math.round(r.totalMs / r.count), maxMs: Math.round(r.maxMs), errors: r.errors }))
    .sort((a, b) => b.avgMs - a.avgMs)
    .slice(0, 6);

  return {
    generatedAt: new Date(now).toISOString(),
    thresholds: THRESHOLDS,
    online: {
      total: users.length,
      byRole,
      windowMinutes: ONLINE_MS / 60000,
      users: users.slice(0, 15).map(([id, u]) => ({ id, role: u.role, name: names.get(id) ?? `User ${id}`, lastSeen: new Date(u.lastSeen).toISOString() })),
    },
    traffic: {
      ...recent,
      requestsPerMinute: Math.round((recent.requests / windowMinutes) * 10) / 10,
      bytesInPerMinute: Math.round(recent.bytesIn / windowMinutes),
      bytesOutPerMinute: Math.round(recent.bytesOut / windowMinutes),
    },
    series,
    process: proc,
    system,
    db,
    slowest,
    alerts: alertsFor({ recent, proc, system }),
    events,
  };
}

/** The problems going on right now, worst first. */
function alertsFor({ recent, proc, system }) {
  const t = THRESHOLDS;
  const alerts = [];
  const add = (level, title, detail) => alerts.push({ level, title, detail });
  if (db.ok === false) add('fault', 'Database is unreachable', db.error);
  else if (db.latencyMs > t.dbLatencyMs) add('warning', 'Database is responding slowly', `${db.latencyMs} ms to answer a simple query (limit ${t.dbLatencyMs} ms)`);
  if (db.pool?.pending > 0) add('warning', 'Requests are waiting for a database connection', `${db.pool.pending} waiting, ${db.pool.borrowed} in use`);
  if (recent.requests >= 20 && recent.errorRate >= t.errorRateWarning) {
    add(recent.errorRate >= t.errorRateFault ? 'fault' : 'warning', 'High server error rate', `${recent.errorRate}% of the last ${recent.requests} requests failed with a server error`);
  }
  if (recent.p95Ms > t.p95Ms) add('warning', 'Slow responses', `95% of requests took up to ${recent.p95Ms} ms in the last 5 minutes (limit ${t.p95Ms} ms)`);
  if (proc.eventLoop.meanMs > t.eventLoopLagMs) add('warning', 'The API is overloaded', `event loop delay ${proc.eventLoop.meanMs} ms (limit ${t.eventLoopLagMs} ms)`);
  if (proc.heapPercent > t.heapPercent) add('warning', 'The API is running out of memory', `${proc.heapPercent}% of its memory limit in use`);
  const freePercent = Math.round((system.freeMemory / system.totalMemory) * 1000) / 10;
  if (freePercent < t.systemFreeMemoryPercent) add('warning', 'The server computer is low on memory', `${freePercent}% of its memory is free`);
  if (proc.cpuPercent > t.cpuPercent) add('warning', 'High CPU use', `the API is using ${proc.cpuPercent}% of the CPU`);
  return alerts.sort((a, b) => (a.level === b.level ? 0 : a.level === 'fault' ? -1 : 1));
}
