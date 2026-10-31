import { Fragment, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import { hasRole, useAuth } from '../auth.jsx';
import { Modal } from '../components/feedback.jsx';
import SearchSelect, { departmentOptions } from '../components/SearchSelect.jsx';
import { useAction, useApi, useSort } from '../hooks.js';
import { CategoryBadge, DepartmentFilter, EmptyState, KindBadge, Loader, PageHeader, SearchBar, SortHeader } from '../components/ui.jsx';
import { CATEGORIES, COURSE_KINDS } from '../grading.js';

// Deans add courses to their own faculty; admins to any department.

export default function Courses() {
  const { user } = useAuth();
  const programs = useApi('/programs');
  const [params, setParams] = useSearchParams();
  // Students start on their own program's curriculum; everyone else on the full catalog.
  const program = params.get('program') ?? (user.role === 'student' ? (user.department ?? '') : '');
  const category = params.get('category') ?? 'all';
  // 'UE' is the university elective list rather than a program.
  const courses = useApi(`/courses${program === 'UE' ? '?pool=UE' : program ? `?program=${program}` : ''}`);
  const { run } = useAction();
  const canManageUe = (c) => user.role === 'admin' || (hasRole(user, 'dean') && c.faculty === user.faculty);
  const toggleUe = (c) =>
    run(async () => {
      await api(`/courses/${c.id}/university-elective`, { method: 'PUT', body: { value: !c.universityElective } });
      await courses.reload();
    }, `${c.code} ${c.universityElective ? 'removed from' : 'added to'} the university electives`);
  const [search, setSearch] = useState('');
  const [department, setDepartment] = useState('');
  const [kind, setKind] = useState('all');
  const [creating, setCreating] = useState(false);

  const setParam = (key, value) => {
    const next = new URLSearchParams(params);
    next.set(key, value);
    if (key === 'program') {
      next.delete('category');
      setDepartment('');
    }
    setParams(next, { replace: true });
  };

  const all = courses.data ?? [];
  const q = search.trim().toLowerCase();
  const matches = (c) =>
    (!q || c.code.toLowerCase().includes(q) || c.title.toLowerCase().includes(q) || (c.description ?? '').toLowerCase().includes(q)) &&
    (!department || c.department === department) &&
    (kind === 'all' || c.kind === kind);
  const selected = programs.data?.find((p) => p.code === program);

  return (
    <>
      <PageHeader
        title="Course Catalog"
        subtitle={
          selected
            ? `${selected.name} curriculum · ${selected.faculty}`
            : program === 'UE'
              ? `${all.length} courses any student may take as a university elective`
              : `${all.length} courses offered by the university`
        }
      >
        <select value={program} onChange={(e) => setParam('program', e.target.value)} aria-label="Program">
          <option value="">All courses</option>
          <option value="UE">University electives</option>
          {programs.data?.map((p) => (
            <option key={p.code} value={p.code}>
              {p.name} curriculum
            </option>
          ))}
        </select>
        {hasRole(user, 'dean', 'admin') && (
          <button className="button primary" onClick={() => setCreating(true)}>
            + New course
          </button>
        )}
      </PageHeader>

      <section className="card">
        <div className="filters">
          <div className="filter-row">
            <SearchBar placeholder="Search by code, title or keyword…" value={search} onChange={setSearch} />
            <DepartmentFilter rows={selected ? all.filter((c) => c.category) : all} value={department} onChange={setDepartment} />
            <div className="segmented">
              {[
                ['all', 'All'],
                ['lecture', 'Lecture only'],
                ['hybrid', 'Lecture + lab'],
                ['lab', 'Lab only'],
              ].map(([value, label]) => (
                <button key={value} className={`seg seg-view ${kind === value ? 'active' : ''}`} onClick={() => setKind(value)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          {selected && (
            <div className="chips">
              {[
                ['all', 'Whole curriculum'],
                ['core', 'Core courses'],
                ['AE', 'Area electives'],
                ['FE', 'Faculty electives'],
              ].map(([value, label]) => (
                <button key={value} className={category === value ? 'chip active' : 'chip'} onClick={() => setParam('category', value)}>
                  {label}
                </button>
              ))}
            </div>
          )}
          {selected && (
            <span className="muted small">
              To graduate: {selected.requirements.AE ?? 0} area, {selected.requirements.FE ?? 0} faculty and{' '}
              {selected.requirements.UE ?? 0} university electives
            </span>
          )}
        </div>

        <Loader state={courses} rows={6}>
          {selected ? (
            <CurriculumView courses={all.filter((c) => c.category && matches(c))} category={category} onSearch={setSearch} />
          ) : (
            <CourseTable
              courses={all.filter(matches)}
              onSearch={setSearch}
              showDepartment
              canManageUe={canManageUe}
              onToggleUe={toggleUe}
            />
          )}
        </Loader>
        {selected && (
          <p className="muted small">
            University electives come from the{' '}
            <button className="text-button" onClick={() => setParam('program', 'UE')}>
              university elective list
            </button>
            ; other faculties&apos; courses can&apos;t be taken.
          </p>
        )}
      </section>

      {creating && (
        <NewCourseModal
          courses={all}
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            courses.reload();
          }}
        />
      )}
    </>
  );
}

/** One program's curriculum: core courses by semester, then the elective pools. */
function CurriculumView({ courses, category, onSearch }) {
  const core = courses.filter((c) => CATEGORIES[c.category].kind === 'core');
  const semesters = [...new Set(core.map((c) => c.semester))].sort((a, b) => a - b);
  const groups = [
    ...(category === 'all' || category === 'core'
      ? semesters.map((s) => ({ key: `s${s}`, title: `Semester ${s}`, rows: core.filter((c) => c.semester === s) }))
      : []),
    ...['AE', 'FE']
      .filter((cat) => category === 'all' || category === cat)
      .map((cat) => ({ key: cat, title: `${CATEGORIES[cat].label}s`, rows: courses.filter((c) => c.category === cat) })),
  ].filter((g) => g.rows.length);

  if (!groups.length) return <EmptyState icon="🔍" title="No courses match your search" />;
  return groups.map((g) => (
    <div key={g.key} className="curriculum-group">
      <div className="card-title-row">
        <h3>{g.title}</h3>
        <span className="muted small">
          {g.rows.length} courses · {g.rows.reduce((s, c) => s + c.ects, 0)} ECTS
        </span>
      </div>
      <CourseTable courses={g.rows} onSearch={onSearch} showCategory={g.key.startsWith('s')} />
    </div>
  ));
}

function CourseTable({ courses, onSearch, showDepartment = false, showCategory = false, canManageUe = () => false, onToggleUe }) {
  const [expanded, setExpanded] = useState(null);
  const { sorted, sort, toggle } = useSort(courses, 'code');
  const columns = 5 + (showDepartment ? 1 : 0) + (showCategory ? 1 : 0);

  if (!courses.length) return <EmptyState icon="🔍" title="No courses match your search" />;
  return (
    <table className="interactive-table">
      <thead>
        <tr>
          <SortHeader label="Code" field="code" sort={sort} onSort={toggle} />
          <SortHeader label="Title" field="title" sort={sort} onSort={toggle} />
          {showCategory && <th>Type</th>}
          {showDepartment && <SortHeader label="Dept." field="department" sort={sort} onSort={toggle} />}
          <SortHeader label="Credits" field="credits" sort={sort} onSort={toggle} />
          <SortHeader label="ECTS" field="ects" sort={sort} onSort={toggle} />
          <th>Prerequisites</th>
        </tr>
      </thead>
      <tbody>
        {sorted.map((c) => (
          <Fragment key={c.id}>
            <tr className={`row-clickable ${expanded === c.id ? 'row-open' : ''}`} onClick={() => setExpanded(expanded === c.id ? null : c.id)}>
              <td className="nowrap">
                <strong>{c.code}</strong>
              </td>
              <td>
                {c.title} <KindBadge kind={c.kind} withAttendance />
                {c.universityElective && !showCategory && <CategoryBadge category="UE" />}
              </td>
              {showCategory && (
                <td>
                  <CategoryBadge category={c.category} />
                </td>
              )}
              {showDepartment && <td>{c.department}</td>}
              <td>{c.credits}</td>
              <td>{c.ects}</td>
              <td>
                {c.prerequisites
                  ? c.prerequisites.split(', ').map((p) => (
                      <button
                        key={p}
                        className="prereq link"
                        title={`Search for ${p}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSearch(p);
                        }}
                      >
                        {p}
                      </button>
                    ))
                  : '—'}
              </td>
            </tr>
            {expanded === c.id && (
              <tr className="row-details">
                <td colSpan={columns}>
                  <div className="details">
                    <span>{c.description ?? 'No description available.'}</span>
                    {onToggleUe && canManageUe(c) && (
                      <button className="button small" onClick={() => onToggleUe(c)}>
                        {c.universityElective ? 'Remove from university electives' : '+ Add to university electives'}
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            )}
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}

function NewCourseModal({ courses, onClose, onCreated }) {
  const { user } = useAuth();
  const departments = useApi('/departments');
  // Deans only see their own faculty's departments.
  const ownDepartments = (departments.data ?? []).filter((d) => user.role === 'admin' || d.faculty === user.faculty);
  const { busy, run } = useAction();
  const [form, setForm] = useState({ code: '', title: '', credits: 3, ects: 5, kind: 'lecture', departmentId: '', description: '' });
  const [prerequisiteIds, setPrerequisiteIds] = useState([]);
  const [prerequisiteSearch, setPrerequisiteSearch] = useState('');
  const pq = prerequisiteSearch.trim().toLowerCase();
  // Chosen prerequisites stay visible; the rest only show up when they match the search.
  const prerequisiteChoices = courses.filter(
    (c) => prerequisiteIds.includes(c.id) || (pq && `${c.code} ${c.title}`.toLowerCase().includes(pq)),
  );
  const update = (field) => (e) => setForm({ ...form, [field]: e.target.value });
  const codeTaken = courses.some((c) => c.code === form.code.trim().toUpperCase().replace(/\s+/g, ''));

  const togglePrerequisite = (id) =>
    setPrerequisiteIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));

  async function submit(event) {
    event.preventDefault();
    const ok = await run(
      () =>
        api('/courses', {
          method: 'POST',
          body: {
            ...form,
            credits: Number(form.credits),
            ects: Number(form.ects),
            departmentId: Number(form.departmentId),
            prerequisiteIds,
          },
        }),
      `${form.code.toUpperCase()} added to the catalog`,
    );
    if (ok) onCreated();
  }

  return (
    <Modal title="New course" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <div className="form-row">
          <label>
            Code
            <input value={form.code} onChange={update('code')} placeholder="CMPE301" maxLength={10} required autoFocus />
            {codeTaken && <span className="field-hint text-danger">This code already exists</span>}
          </label>
          <label className="grow">
            Title
            <input value={form.title} onChange={update('title')} maxLength={150} required />
          </label>
        </div>
        <fieldset>
          <legend>Type</legend>
          <div className="chips">
            {Object.entries(COURSE_KINDS).map(([value, info]) => (
              <button
                type="button"
                key={value}
                className={form.kind === value ? 'chip active' : 'chip'}
                onClick={() => setForm({ ...form, kind: value })}
              >
                {info.label} · {info.attendance}
              </button>
            ))}
          </div>
          <span className="field-hint">
            Coordinators schedule the weekly lecture and lab hours of each section; the portal checks they match this type.
          </span>
        </fieldset>
        <div className="form-row">
          <label>
            Credits
            <input type="number" min={1} max={30} value={form.credits} onChange={update('credits')} required />
            <span className="field-hint">Local credits, used for GPA</span>
          </label>
          <label>
            ECTS
            <input type="number" min={1} max={30} value={form.ects} onChange={update('ects')} required />
            <span className="field-hint">1 ECTS ≈ 25–30 hours of work</span>
          </label>
          <label className="grow">
            Department
            <SearchSelect
              value={form.departmentId}
              onChange={(departmentId) => setForm({ ...form, departmentId })}
              placeholder="Search departments…"
              required
              options={departmentOptions(ownDepartments)}
            />
          </label>
        </div>
        <label>
          Description
          <textarea value={form.description} onChange={update('description')} rows={2} maxLength={1000} />
        </label>
        <fieldset>
          <legend>Prerequisites {prerequisiteIds.length > 0 && `(${prerequisiteIds.length})`}</legend>
          <div className="chip-search">
            <SearchBar placeholder="Search courses to add…" value={prerequisiteSearch} onChange={setPrerequisiteSearch} />
          </div>
          {!pq && prerequisiteIds.length === 0 && <span className="field-hint">Type a course code or title to find prerequisites.</span>}
          <div className="chips">
            {prerequisiteChoices.map((c) => (
              <button
                type="button"
                key={c.id}
                className={prerequisiteIds.includes(c.id) ? 'chip active' : 'chip'}
                onClick={() => togglePrerequisite(c.id)}
                title={c.title}
              >
                {c.code}
              </button>
            ))}
          </div>
        </fieldset>
        <div className="form-actions">
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          <button className="button primary" disabled={busy || codeTaken}>
            Create course
          </button>
        </div>
      </form>
    </Modal>
  );
}
