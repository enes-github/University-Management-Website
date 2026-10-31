import { useApi } from '../../hooks.js';
import { Loader, PageHeader, StatCard } from '../../components/ui.jsx';

export default function Overview() {
  const overview = useApi('/dean/overview');
  const departments = overview.data?.departments ?? [];
  const total = (field) => departments.reduce((sum, d) => sum + d[field], 0) + (field === 'staff' ? (overview.data?.facultyStaff ?? 0) : 0);

  return (
    <>
      <PageHeader
        title="Department Overview"
        subtitle={overview.data?.term && `${overview.data.faculty ?? 'All faculties'} · figures for ${overview.data.term.name}`}
      />
      <Loader state={overview}>
        <div className="stats">
          <StatCard label="Active students" value={total('students')} />
          <StatCard label="Academic staff" value={total('staff')} />
          <StatCard label="Sections this term" value={total('sections')} />
          <StatCard label="Pending registrations" value={total('pendingRegistrations')} />
        </div>
        <section className="card">
          <table>
            <thead>
              <tr>
                <th>Department</th>
                <th>Students</th>
                <th>Academic staff</th>
                <th>Courses</th>
                <th>Sections</th>
                <th>Registrations</th>
                <th>Pending</th>
              </tr>
            </thead>
            <tbody>
              {departments.map((d) => (
                <tr key={d.id}>
                  <td>
                    <strong>{d.code}</strong> {d.name}
                    {d.faculty && <div className="muted small">{d.faculty}</div>}
                  </td>
                  <td>{d.students}</td>
                  <td>{d.staff}</td>
                  <td>{d.courses}</td>
                  <td>{d.sections}</td>
                  <td>{d.registrations}</td>
                  <td>{d.pendingRegistrations}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {overview.data?.facultyStaff > 0 && (
            <p className="muted small">
              Another {overview.data.facultyStaff} academic staff belong to the faculty as a whole rather than to one department.
            </p>
          )}
        </section>
      </Loader>
    </>
  );
}
