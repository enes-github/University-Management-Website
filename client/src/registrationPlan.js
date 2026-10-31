import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from './api.js';
import { useAuth } from './auth.jsx';
import { useAction, useApi, useUnsavedWarning } from './hooks.js';
import { ACTIVE } from './registrationRules.js';

/**
 * A student's registration plan for the current term, edited locally and sent to the advisor in one go.
 * The draft lives in sessionStorage, so the Course Registration and Recommended Courses pages share it.
 *
 * Returns { offered, transcript, term, load, sections, added, removed, changed, add, remove, setPlan, discard, submit, busy }
 * where `sections` carry the planned status: 'draft' for new picks; sections taken out of the plan lose theirs.
 */
export function useRegistrationPlan() {
  const { user } = useAuth();
  const offered = useApi('/student/sections');
  const transcript = useApi('/student/transcript');
  const { busy, run } = useAction();
  const term = offered.data?.term;
  const key = term ? `portal_plan:${user.id}:${term.id}` : null;

  const all = offered.data?.sections;
  const original = useMemo(() => new Set((all ?? []).filter((s) => ACTIVE.includes(s.status)).map((s) => s.id)), [all]);
  const [draft, setDraft] = useState(null);

  // Pick up a draft saved by the other page (ignoring sections that are no longer offered).
  useEffect(() => {
    if (!key || !all) return;
    const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    setDraft(saved ? new Set(saved.filter((id) => all.some((s) => s.id === id))) : null);
  }, [key, all]);

  const plan = draft ?? original;
  const save = useCallback(
    (next) => {
      setDraft(next);
      if (key) sessionStorage.setItem(key, JSON.stringify([...next]));
    },
    [key],
  );

  const sections = useMemo(
    () =>
      (all ?? []).map((s) => {
        const was = original.has(s.id);
        const now = plan.has(s.id);
        if (was === now) return s;
        if (now) return { ...s, status: 'draft' };
        // Taken out of the plan: the seat it held is free again.
        return { ...s, status: null, enrollmentId: undefined, enrolled: s.enrolled - 1, removed: true };
      }),
    [all, original, plan],
  );
  const added = sections.filter((s) => s.status === 'draft');
  const removed = sections.filter((s) => s.removed);
  const changed = added.length + removed.length;
  useUnsavedWarning(changed > 0);

  const discard = () => {
    setDraft(null);
    if (key) sessionStorage.removeItem(key);
  };

  const submit = () =>
    run(async () => {
      const result = await api('/student/registration', { method: 'PUT', body: { sectionIds: [...plan] } });
      discard();
      await offered.reload();
      return result;
    }, 'Your plan was sent to your advisor');

  return {
    offered,
    transcript,
    term,
    load: offered.data?.load,
    electiveSlots: offered.data?.electiveSlots ?? [],
    sections,
    added,
    removed,
    changed,
    add: (id) => save(new Set([...plan, id])),
    remove: (id) => save(new Set([...plan].filter((x) => x !== id))),
    setPlan: (ids) => save(new Set(ids)),
    discard,
    submit,
    busy,
  };
}
