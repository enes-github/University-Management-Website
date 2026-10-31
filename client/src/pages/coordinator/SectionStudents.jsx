import { Fragment, useState } from 'react';
import { api } from '../../api.js';
import { Modal, useConfirm } from '../../components/feedback.jsx';
import { useAction, useApi } from '../../hooks.js';
import { DAY_NAMES, EmptyState, Loader, SearchBar, SeatMeter, StatusBadge, formatGpa, formatMeetings, formatRooms } from '../../components/ui.jsx';

const overlaps = (a, b) => a.day === b.day && a.startTime < b.endTime && b.startTime < a.endTime;

/** The first of the student's other courses that clashes with `target`'s meetings, as text. */
function clashWith(student, sectionId, target) {
  for (const course of student.courses.filter((c) => c.id !== sectionId)) {
    for (const m of target.meetings) {
      const hit = course.meetings.find((om) => overlaps(om, m));
      if (hit) return `${course.code} on ${DAY_NAMES[m.day - 1]} ${hit.startTime}`;
    }
  }
  return null;
}

/**
 * A section's students with their details. Staff pick students by hand and move them to another
 * section of the same course, e.g. to balance a full section with an emptier one.
 */
export default function SectionStudents({ sectionId, onClose, onMoved }) {
  const data = useApi(`/coordinator/sections/${sectionId}/students`);
  const confirm = useConfirm();
  const { busy, run } = useAction();
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState(new Set());
  const [targetId, setTargetId] = useState(null);
  const [open, setOpen] = useState(null);

  const section = data.data?.section;
  const students = data.data?.students ?? [];
  const alternatives = data.data?.alternatives ?? [];
  const target = alternatives.find((a) => a.id === targetId);
  const q = search.trim().toLowerCase();
  const visible = students.filter((s) =>
    !q || `${s.name} ${s.studentNumber} ${s.program ?? ''} ${s.email}`.toLowerCase().includes(q),
  );
  const chosen = students.filter((s) => selected.has(s.id));
  const free = target ? target.capacity - target.enrolled : 0;
  // Why a student can't go to the target section, if they can't.
  const blocker = (s) => {
    if (s.grade) return `has a final grade (${s.grade})`;
    const clash = target && clashWith(s, sectionId, target);
    return clash ? `clashes with ${clash}` : null;
  };
  const blocked = chosen.filter(blocker);
  const problem = !chosen.length
    ? 'Select the students to move'
    : !target
      ? 'Choose the section to move them to'
      : chosen.length > free
        ? `Section ${target.sectionNumber} has only ${free} free seat${free === 1 ? '' : 's'}`
        : blocked.length
          ? `${blocked.length} selected student${blocked.length === 1 ? " can't" : "s can't"} move: ${blocked.map((s) => `${s.name} ${blocker(s)}`).join('; ')}`
          : null;

  const toggle = (id) =>
    setSelected((set) => {
      const next = new Set(set);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  const allVisible = visible.length > 0 && visible.every((s) => selected.has(s.id));
  const toggleVisible = () =>
    setSelected((set) => {
      const next = new Set(set);
      visible.forEach((s) => (allVisible ? next.delete(s.id) : next.add(s.id)));
      return next;
    });

  async function move() {
    const ok = await confirm({
      title: `Move ${chosen.length} student${chosen.length === 1 ? '' : 's'} to section ${target.sectionNumber}?`,
      message:
        `${chosen.map((s) => s.name).join(', ')} will move from section ${section.sectionNumber} to section ${target.sectionNumber}` +
        `${target.instructor ? ` (${target.instructor})` : ''}. Their attendance moves with them; scores move to graded parts with the same name in the new section.`,
      confirmLabel: 'Move students',
    });
    if (!ok) return;
    const result = await run(
      () => api(`/coordinator/sections/${sectionId}/move`, { method: 'POST', body: { studentIds: chosen.map((s) => s.id), targetSectionId: target.id } }),
      `${chosen.length} student${chosen.length === 1 ? '' : 's'} moved to section ${target.sectionNumber}`,
    );
    if (!result) return;
    setSelected(new Set());
    await data.reload();
    onMoved();
  }

  return (
    <Modal title={section ? `${section.code} · Section ${section.sectionNumber} students` : 'Students'} onClose={onClose} size="large">
      <Loader state={data} rows={6}>
        {section && (
          <>
            <p className="muted small">
              {section.title} · {section.term} · {section.instructor ?? 'No instructor'} · {formatMeetings(section.meetings)} ·{' '}
              {section.enrolled}/{section.capacity} seats
            </p>

            <h3 className="group-title">Move selected students to</h3>
            {alternatives.length === 0 ? (
              <p className="muted small">{section.code} has no other section this term. Add one first to move students into it.</p>
            ) : (
              <div className="week-classes" role="group" aria-label="Target section">
                {alternatives.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    className={`week-class ${a.id === targetId ? 'active' : ''}`}
                    onClick={() => setTargetId(a.id === targetId ? null : a.id)}
                    aria-pressed={a.id === targetId}
                  >
                    <strong>Section {a.sectionNumber}</strong>
                    <small>{a.instructor ?? 'No instructor'}</small>
                    <small>
                      {formatMeetings(a.meetings)} · {formatRooms(a, 'Room TBA')}
                    </small>
                    <SeatMeter taken={a.enrolled} capacity={a.capacity} />
                  </button>
                ))}
              </div>
            )}

            <div className={`bulk-bar ${chosen.length ? 'visible' : ''}`}>
              <span>
                <strong>{chosen.length}</strong> selected
                {target && ` · section ${target.sectionNumber} has ${free} free seat${free === 1 ? '' : 's'}`}
              </span>
              <button className="button small" onClick={() => setSelected(new Set())}>
                Clear
              </button>
              <button className="button small primary" disabled={busy || Boolean(problem)} onClick={move} title={problem ?? undefined}>
                {target ? `Move to section ${target.sectionNumber}` : 'Move'}
              </button>
            </div>
            {chosen.length > 0 && problem && <p className="text-danger small">{problem}</p>}

            <div className="filters">
              <SearchBar placeholder="Search name, number or program…" value={search} onChange={setSearch} />
              <span className="muted small">
                {students.length} students · {students.filter((s) => s.status === 'pending').length} awaiting advisor approval
              </span>
            </div>

            {visible.length === 0 ? (
              <EmptyState icon="👥" title={students.length ? 'No students match your search' : 'No students in this section'} />
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>
                      <input type="checkbox" checked={allVisible} onChange={toggleVisible} aria-label="Select all shown students" />
                    </th>
                    <th>Student no.</th>
                    <th>Name</th>
                    <th>Program</th>
                    <th>Sem.</th>
                    <th>CGPA</th>
                    <th>Status</th>
                    {target && <th>Section {target.sectionNumber}</th>}
                  </tr>
                </thead>
                <tbody>
                  {visible.map((s) => {
                    const why = blocker(s);
                    const expanded = open === s.id;
                    return (
                      <Fragment key={s.id}>
                        <tr className={selected.has(s.id) ? 'row-dirty' : undefined}>
                          <td>
                            <input type="checkbox" checked={selected.has(s.id)} onChange={() => toggle(s.id)} aria-label={`Select ${s.name}`} />
                          </td>
                          <td>{s.studentNumber}</td>
                          <td>
                            <button className="text-button" onClick={() => setOpen(expanded ? null : s.id)} aria-expanded={expanded}>
                              <span className={`chevron small ${expanded ? 'open' : ''}`}>›</span> {s.name}
                            </button>
                          </td>
                          <td title={s.programName ?? undefined}>{s.program ?? '—'}</td>
                          <td>{s.semester ?? '—'}</td>
                          <td className={s.gpa != null && s.gpa < 2 ? 'text-danger' : undefined}>{formatGpa(s.gpa)}</td>
                          <td>
                            <StatusBadge status={s.status} />
                          </td>
                          {target && <td className={why ? 'text-danger small' : 'text-success small'}>{why ? `⚠ ${why}` : '✓ Fits'}</td>}
                        </tr>
                        {expanded && (
                          <tr className="detail-row">
                            <td colSpan={target ? 8 : 7}>
                              <StudentDetails student={s} sectionId={sectionId} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            )}
          </>
        )}
      </Loader>
    </Modal>
  );
}

function StudentDetails({ student: s, sectionId }) {
  return (
    <div className="student-details">
      <dl className="profile-grid">
        <div>
          <dt>Email</dt>
          <dd>{s.email}</dd>
        </div>
        <div>
          <dt>Program</dt>
          <dd>{s.programName ?? '—'}</dd>
        </div>
        <div>
          <dt>Faculty</dt>
          <dd>{s.facultyName ?? '—'}</dd>
        </div>
        <div>
          <dt>Entry year · semester</dt>
          <dd>
            {s.enrollmentYear} · {s.semester ?? '—'}
          </dd>
        </div>
        <div>
          <dt>Advisor</dt>
          <dd>{s.advisor ?? 'Not assigned'}</dd>
        </div>
        <div>
          <dt>CGPA · standing</dt>
          <dd className={s.gpa != null && s.gpa < 2 ? 'text-danger' : undefined}>
            {formatGpa(s.gpa)} · {s.gpa == null ? 'No grades yet' : s.gpa < 2 ? 'Academic probation' : 'Good standing'}
          </dd>
        </div>
        <div>
          <dt>Earned</dt>
          <dd>
            {s.earnedCredits} cr · {s.earnedEcts} ECTS
          </dd>
        </div>
        <div>
          <dt>In this section</dt>
          <dd>
            {s.attendanceRecords} attendance records · {s.scores} scores
          </dd>
        </div>
      </dl>
      <h4>This term&apos;s courses</h4>
      <ul className="plain-list small">
        {s.courses.map((c) => (
          <li key={c.id} className={c.id === sectionId ? 'muted' : undefined}>
            <strong>
              {c.code}-{c.sectionNumber}
            </strong>{' '}
            {c.title} · {formatMeetings(c.meetings)} · {c.instructor ?? 'No instructor'}
            {c.status === 'pending' && ' · awaiting approval'}
            {c.id === sectionId && ' (this section)'}
          </li>
        ))}
      </ul>
    </div>
  );
}
