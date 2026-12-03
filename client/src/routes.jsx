import { hasRole } from './auth.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Courses from './pages/Courses.jsx';
import MyCourses from './pages/student/MyCourses.jsx';
import CoursePage from './pages/student/CoursePage.jsx';
import Registration from './pages/student/Registration.jsx';
import MySchedule from './pages/student/MySchedule.jsx';
import Grades from './pages/student/Grades.jsx';
import Progress from './pages/student/Progress.jsx';
import Attendance from './pages/student/Attendance.jsx';
import MySections from './pages/faculty/MySections.jsx';
import SectionDetail from './pages/faculty/SectionDetail.jsx';
import Advisees from './pages/advisor/Advisees.jsx';
import ManageSections from './pages/coordinator/ManageSections.jsx';
import Advisors from './pages/coordinator/Advisors.jsx';
import Terms from './pages/coordinator/Terms.jsx';
import Users from './pages/admin/Users.jsx';
import AuditLog from './pages/admin/AuditLog.jsx';
import Overview from './pages/dean/Overview.jsx';

// Which roles may open each page. Pages with a label also appear in the sidebar;
// `badge` names a live counter shown next to the link (see Layout).
export const PAGES = [
  { path: '/', label: 'Dashboard', element: <Dashboard />, roles: 'all', badge: 'announcements' },
  { path: '/my-courses', label: 'My Courses', element: <MyCourses />, roles: ['student'] },
  { path: '/my-courses/:id', element: <CoursePage />, roles: ['student'] },
  { path: '/registration', label: 'Course Registration', element: <Registration />, roles: ['student'] },
  { path: '/schedule', label: 'My Schedule', element: <MySchedule />, roles: ['student'] },
  { path: '/grades', label: 'Grades & GPA', element: <Grades />, roles: ['student'] },
  { path: '/progress', label: 'Degree Progress', element: <Progress />, roles: ['student'] },
  { path: '/attendance', label: 'Attendance', element: <Attendance />, roles: ['student'] },
  { path: '/sections', label: 'My Sections', element: <MySections />, roles: ['faculty'] },
  { path: '/sections/:id', element: <SectionDetail />, roles: ['faculty', 'admin'] },
  { path: '/advisees', label: 'My Students', element: <Advisees />, roles: ['advisor'], badge: 'requests' },
  { path: '/manage/sections', label: 'Sections & Timetable', element: <ManageSections />, roles: ['coordinator', 'dean', 'admin'] },
  { path: '/manage/advisors', label: 'Advisors', element: <Advisors />, roles: ['coordinator', 'dean', 'admin'] },
  { path: '/manage/terms', label: 'Terms & Registration', element: <Terms />, roles: ['coordinator', 'dean', 'admin'] },
  { path: '/overview', label: 'Department Overview', element: <Overview />, roles: ['dean', 'admin'] },
  { path: '/users', label: 'Users', element: <Users />, roles: ['admin'] },
  { path: '/audit', label: 'Audit Log', element: <AuditLog />, roles: ['admin'] },
  { path: '/courses', label: 'Course Catalog', element: <Courses />, roles: 'all' },
];

// Every page any of the user's roles may open (a lecturer who is also an advisor gets both sets).
export const pagesFor = (user) => PAGES.filter((p) => p.roles === 'all' || hasRole(user, ...p.roles));
