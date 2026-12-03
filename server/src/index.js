import express from 'express';
import { getPool } from './db.js';
import { auditTrail } from './lib/audit.js';
import { HttpError, authenticate } from './lib/http.js';
import { recordServerError, trackRequests, trackUser } from './lib/monitor.js';
import authRoutes from './routes/auth.js';
import commonRoutes from './routes/common.js';
import studentRoutes from './routes/student.js';
import facultyRoutes from './routes/faculty.js';
import advisorRoutes from './routes/advisor.js';
import adminRoutes from './routes/admin.js';
import deanRoutes from './routes/dean.js';
import coordinatorRoutes from './routes/coordinator.js';
import termRoutes from './routes/terms.js';
import advisingRoutes from './routes/advising.js';

if (!process.env.JWT_SECRET) {
  console.error('JWT_SECRET is missing. Copy server/.env.example to server/.env and fill it in.');
  process.exit(1);
}

const app = express();
app.use('/api', trackRequests); // traffic and response times for the admin's System Health panel
app.use(express.json());
app.use('/api', auditTrail); // permanent record of changes, sign-ins and refused requests (Audit Log page)

app.get('/api/health', async (req, res) => {
  await getPool();
  res.json({ ok: true });
});

app.use('/api/auth', authRoutes);
app.use('/api', authenticate, trackUser);
app.use('/api', commonRoutes);
app.use('/api/student', studentRoutes);
app.use('/api/faculty', facultyRoutes);
app.use('/api/advisor', advisorRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/dean', deanRoutes);
app.use('/api/coordinator', coordinatorRoutes);
app.use('/api/advising', advisingRoutes);
app.use('/api/terms', termRoutes); // after commonRoutes, which serves /api/terms/current

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// SQL Server error numbers we can explain to the user.
const SQL_ERRORS = {
  2627: [409, 'A record with the same unique value already exists'],
  2601: [409, 'A record with the same unique value already exists'],
  547: [400, 'This change refers to a record that does not exist or is still in use'],
};

app.use((err, req, res, next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Request body is not valid JSON' });
  const known = SQL_ERRORS[err.number];
  if (known) return res.status(known[0]).json({ error: known[1] });
  console.error(err);
  recordServerError(req, err);
  res.status(500).json({ error: 'Something went wrong on the server' });
});

const port = Number(process.env.PORT ?? 4000);
app.listen(port, () => console.log(`API listening on http://localhost:${port}`));
