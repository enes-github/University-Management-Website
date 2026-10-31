import { useMemo, useState } from 'react';
import { CategoryBadge, KindBadge, StatusBadge, formatMeetings } from './ui.jsx';
import { CATEGORIES } from '../grading.js';
import { ACTIVE, blockerFor, failedCourses, passedCodes } from '../registrationRules.js';

const CORE = ['UC', 'FC', 'AC'];
const ELECTIVE_OPTIONS_SHOWN = 6;

/**
 * The "Recommended for you" segment of the course list: failed courses to retake first, then the
 * current semester's courses, anything missed from earlier semesters and the semester's elective slots.
 * Each course comes with the section that fits the plan best.
 *
 * - sections, transcript, load, electiveSlots: as on the registration board
 * - matches(section): the board's search and filters; a course shows if any of its sections matches
 * - onAdd(sectionId), onRemove(sectionId), onSetPlan(sectionIds): change the plan
 */
export default function RecommendedCourses({ sections, transcript, load, electiveSlots = [], matches, canEdit, onAdd, onRemove, onSetPlan }) {
  const passed = useMemo(() => passedCodes(transcript), [transcript]);
  const failed = useMemo(() => failedCourses(transcript), [transcript]);
  const mine = sections.filter((s) => ACTIVE.includes(s.status));
  const rules = { mine, passed, load, transcriptLoaded: Boolean(transcript) };

  // One entry per offered course, with all its sections.
  const courses = useMemo(() => {
    const byCourse = new Map();
    for (const s of sections) {
      if (!byCourse.has(s.courseId)) byCourse.set(s.courseId, { ...s, sections: [] });
      byCourse.get(s.courseId).sections.push(s);
    }
    return [...byCourse.values()];
  }, [sections]);

  if (!load) return null;
  const open = (c) => !passed.has(c.code);
  const retake = courses.filter((c) => failed.has(c.code) && c.category);
  const current = courses.filter((c) => CORE.includes(c.category) && c.semester === load.semester && open(c) && !failed.has(c.code));
  const earlier = courses.filter((c) => CORE.includes(c.category) && c.semester < load.semester && open(c) && !failed.has(c.code));
  const electives = electiveSlots.map((slot) => ({
    ...slot,
    options: courses.filter((c) => c.category === slot.category && c.semester == null && open(c)),
  }));
  if (!retake.length && !current.length && !earlier.length && !electives.some((e) => e.options.length)) return null;

  // Adds every recommended course that still fits, in priority order, as one change to the plan.
  function addAll() {
    const planned = [...mine];
    for (const course of [...retake, ...current, ...earlier]) {
      if (course.sections.some((s) => ACTIVE.includes(s.status))) continue;
      const fit = course.sections.find((s) => !blockerFor(s, { ...rules, mine: planned }));
      if (fit) planned.push({ ...fit, status: 'draft' });
    }
    onSetPlan(planned.map((s) => s.id));
  }

  const shown = (list) => list.filter((c) => c.sections.some(matches));
  const row = (course, note) => (
    <CourseRow key={course.courseId} course={course} note={note} rules={rules} canEdit={canEdit} onAdd={onAdd} onRemove={onRemove} />
  );
  const groups = [
    ['Retake first', shown(retake), (c) => `Failed with ${failed.get(c.code).grade} in ${failed.get(c.code).term}`, 'danger'],
    [`Semester ${load.semester} courses`, shown(current)],
    ['Not taken yet', shown(earlier), (c) => `Semester ${c.semester}`],
    ...electives.map((slot) => [
      `${slot.slots} ${CATEGORIES[slot.category].label.toLowerCase()}${slot.slots === 1 ? '' : 's'} · pick from`,
      shown(slot.options).slice(0, ELECTIVE_OPTIONS_SHOWN),
    ]),
  ].filter(([, list]) => list.length);

  return (
    <div className="rec-segment">
      <div className="rec-segment-head">
        <h3>★ Recommended for you</h3>
        <span className="muted small">
          {load.probation
            ? `On probation: retake failed courses first, at most ${load.maxNewCourses} new courses`
            : `Semester ${load.semester} of your curriculum`}
        </span>
        {canEdit && (
          <button className="button small primary" onClick={addAll}>
            Add all recommended
          </button>
        )}
      </div>
      {groups.length === 0 ? (
        <p className="muted small">No recommended course matches your search or filters.</p>
      ) : (
        groups.map(([title, list, note, tone]) => (
          <div key={title} className={`rec-group ${tone ? `rec-${tone}` : ''}`}>
            <h4>{title}</h4>
            <ul className="rec-list">{list.map((c) => row(c, note?.(c)))}</ul>
          </div>
        ))
      )}
    </div>
  );
}

/** A recommended course: the section that fits the plan best, with Add/Remove. */
function CourseRow({ course, note, rules, canEdit, onAdd, onRemove }) {
  const planned = course.sections.find((s) => ACTIVE.includes(s.status));
  const fitting = course.sections.filter((s) => !blockerFor(s, rules));
  const [choice, setChoice] = useState(null);
  const section = planned ?? fitting.find((s) => s.id === choice) ?? fitting[0] ?? course.sections[0];
  const reason = !planned && !fitting.length ? blockerFor(course.sections[0], rules) : null;

  return (
    <li className={planned ? 'in-plan' : reason ? 'blocked' : undefined}>
      <div className="rec-course">
        <strong>{course.code}</strong> {course.title} <KindBadge kind={course.kind} /> <CategoryBadge category={course.category} />
        <small>
          {course.credits} cr · {course.ects} ECTS{note && ` · ${note}`}
        </small>
      </div>
      <div className="rec-section small">
        {fitting.length > 1 && !planned ? (
          <select value={section.id} onChange={(e) => setChoice(Number(e.target.value))} aria-label={`${course.code} section`}>
            {fitting.map((s) => (
              <option key={s.id} value={s.id}>
                Sec. {s.sectionNumber} · {formatMeetings(s.meetings)}
              </option>
            ))}
          </select>
        ) : (
          <span>
            Sec. {section.sectionNumber} · {formatMeetings(section.meetings)}
          </span>
        )}
        <span className="muted">{section.instructor}</span>
      </div>
      <div className="rec-action">
        {planned ? (
          <>
            <StatusBadge status={planned.status} />
            {canEdit && (
              <button className="text-button danger" onClick={() => onRemove(planned.id)}>
                Remove
              </button>
            )}
          </>
        ) : reason ? (
          <span className="muted small">{reason}</span>
        ) : (
          <button className="button small primary" disabled={!canEdit} onClick={() => onAdd(section.id)}>
            + Add
          </button>
        )}
      </div>
    </li>
  );
}
