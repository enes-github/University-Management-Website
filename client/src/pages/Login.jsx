import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';

// Demo accounts come from the server (created by npm run db:reset; hidden in production).
const DEMO_PASSWORD = 'Password123!';
const ROLE_LABELS = { faculty: 'Lecturer', advisor: 'Advisor', coordinator: 'Coordinator', dean: 'Dean', admin: 'Admin', student: 'Student' };
const ROLE_ORDER = ['student', 'faculty', 'advisor', 'coordinator', 'dean'];

function useDemoAccounts() {
  const [accounts, setAccounts] = useState([]);
  useEffect(() => {
    api('/auth/demo-accounts').then(setAccounts).catch(() => setAccounts([]));
  }, []);
  return accounts;
}

export default function Login() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0); // re-triggers the shake animation
  const demo = useDemoAccounts();
  const [faculty, setFaculty] = useState('ENGR');
  const faculties = [...new Map(demo.filter((a) => a.faculty && a.role !== 'student').map((a) => [a.faculty, a.facultyName])).entries()];
  const students = demo.filter((a) => a.email === 'student@final.edu.tr');
  const admins = demo.filter((a) => a.role === 'admin');
  const staff = demo
    .filter((a) => a.faculty === faculty && ROLE_ORDER.includes(a.role))
    .sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role));

  const demoButton = (account, label) => (
    <button
      type="button"
      key={account.email}
      className="chip"
      disabled={busy}
      title={account.email}
      onClick={() => {
        setEmail(account.email);
        setPassword(DEMO_PASSWORD);
        signIn(account.email, DEMO_PASSWORD);
      }}
    >
      {label}
    </button>
  );

  async function signIn(emailValue, passwordValue) {
    setBusy(true);
    setError(null);
    try {
      await login(emailValue, passwordValue);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err.message);
      setAttempt((n) => n + 1);
      setBusy(false);
    }
  }

  return (
    <div className="login-page">
      <form
        key={attempt}
        className={`card login-card ${error ? 'shake' : ''}`}
        onSubmit={(e) => {
          e.preventDefault();
          signIn(email, password);
        }}
      >
        <div className="brand brand-dark">
          <span className="brand-mark">FIU</span>
          <span>Student &amp; Course Portal</span>
        </div>
        <div>
          <h1>Welcome back</h1>
          <p className="muted">Sign in with your university account</p>
        </div>
        {error && <div className="alert alert-error">{error}</div>}
        <label>
          University email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        </label>
        <label>
          Password
          <div className="input-with-button">
            <input
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
            <button type="button" className="text-button" onClick={() => setShowPassword((v) => !v)}>
              {showPassword ? 'Hide' : 'Show'}
            </button>
          </div>
        </label>
        <button className="button primary large" disabled={busy}>
          {busy ? <span className="spinner" /> : 'Sign in'}
        </button>

        {demo.length > 0 && (
          <div className="demo-accounts">
            <span className="muted">Demo accounts · click to sign in instantly</span>
            <div>
              {students.map((a) => demoButton(a, `Student · ${a.name.split(' ')[0]}`))}
              {admins.map((a) => demoButton(a, 'Admin'))}
            </div>
            <label className="demo-faculty">
              Staff of
              <select value={faculty} onChange={(e) => setFaculty(e.target.value)}>
                {faculties.map(([code, name]) => (
                  <option key={code} value={code}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <div>{staff.map((a) => demoButton(a, `${ROLE_LABELS[a.role]} · ${a.role === 'student' ? a.name.split(' ')[0] : a.name}`))}</div>
          </div>
        )}
      </form>
    </div>
  );
}
