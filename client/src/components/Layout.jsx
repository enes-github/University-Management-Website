import { useCallback, useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { api } from '../api.js';
import { hasRole, useAuth } from '../auth.jsx';
import { pagesFor } from '../routes.jsx';
import { getSeen, onSeenChange } from '../seen.js';
import { onSidebarRefresh } from '../sidebar.js';
import ErrorBoundary from './ErrorBoundary.jsx';

const ROLE_NAMES = {
  student: 'Student',
  faculty: 'Lecturer',
  advisor: 'Academic Advisor',
  coordinator: 'Course Coordinator',
  dean: 'Dean',
  admin: 'IT Administrator',
};
// A lecturer's duties are shown together, highest first: "Dean · Course Coordinator · Lecturer".
const roleTitle = (user) =>
  ['dean', 'coordinator', 'advisor', 'faculty', 'admin', 'student']
    .filter((r) => (user.roles ?? [user.role]).includes(r))
    .map((r) => ROLE_NAMES[r])
    .join(' · ');

const REFRESH_MS = 60_000;

/** Live numbers for the sidebar: unread announcements and (for advisors) pending requests. */
function useSidebarCounts(user) {
  const [announcements, setAnnouncements] = useState([]);
  const [requests, setRequests] = useState(0);
  const isAdvisor = hasRole(user, 'advisor');
  const [, rerender] = useState(0);
  const location = useLocation();

  const refresh = useCallback(async () => {
    try {
      setAnnouncements(await api('/announcements'));
      if (isAdvisor) setRequests((await api('/advisor/requests')).length);
    } catch {
      // Counters are a convenience; ignore failures here.
    }
  }, [isAdvisor]);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    const unsubscribe = onSidebarRefresh(refresh);
    return () => {
      clearInterval(timer);
      unsubscribe();
    };
  }, [refresh, location.pathname]);

  useEffect(() => onSeenChange(() => rerender((n) => n + 1)), []);

  const seen = getSeen(user.id);
  return { announcements: announcements.filter((a) => !seen.has(a.id)).length, requests };
}

export default function Layout() {
  const { user, logout } = useAuth();
  const location = useLocation();
  const counts = useSidebarCounts(user);
  const [menuOpen, setMenuOpen] = useState(false);
  const links = pagesFor(user).filter((p) => p.label);
  const initials = `${user.firstName[0]}${user.lastName[0]}`;

  useEffect(() => setMenuOpen(false), [location.pathname]);

  return (
    <div className="shell">
      <aside className={`sidebar ${menuOpen ? 'open' : ''}`}>
        <div className="sidebar-top">
          <div className="brand">
            <span className="brand-mark">FIU</span>
            <span>Student &amp; Course Portal</span>
          </div>
          <button className="menu-toggle" onClick={() => setMenuOpen((v) => !v)} aria-label="Toggle menu">
            {menuOpen ? '×' : '☰'}
          </button>
        </div>
        <nav>
          {links.map((p) => (
            <NavLink key={p.path} to={p.path} end={p.path === '/'}>
              <span>{p.label}</span>
              {p.badge && counts[p.badge] > 0 && <span className="nav-badge">{counts[p.badge]}</span>}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-user">
          <span className="avatar">{initials}</span>
          <div>
            <strong>
              {user.firstName} {user.lastName}
            </strong>
            <span>{roleTitle(user)}</span>
            {user.studentNumber && <span>{user.studentNumber}</span>}
            <button className="link-button" onClick={logout}>
              Sign out
            </button>
          </div>
        </div>
      </aside>
      <main className="content">
        <div key={location.pathname} className="page">
          <ErrorBoundary>
            <Outlet />
          </ErrorBoundary>
        </div>
      </main>
    </div>
  );
}
