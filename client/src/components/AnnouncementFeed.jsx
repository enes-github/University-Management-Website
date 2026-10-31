import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { useAction, useApi } from '../hooks.js';
import { getSeen, markSeen } from '../seen.js';
import { useConfirm } from './feedback.jsx';
import { EmptyState, Loader, formatDate, timeAgo } from './ui.jsx';

const LONG_BODY = 280;

/**
 * Announcement list with optional posting, editing and course filter chips.
 * - sectionId: show only this section's posts, and post into it
 * - canPost: show the "write an announcement" form
 * - filterable: show course filter chips (for mixed feeds such as the dashboard)
 * - audience: names of the students who will see a post in this section (shown in the composer)
 */
export default function AnnouncementFeed({ sectionId = null, canPost = false, filterable = false, emptyText, audience }) {
  const { user } = useAuth();
  const feed = useApi(`/announcements${sectionId ? `?sectionId=${sectionId}` : ''}`);
  const [filter, setFilter] = useState('all');
  const [newIds, setNewIds] = useState(new Set());

  // Remember which posts were new when the feed loaded, then mark them as read.
  useEffect(() => {
    if (!feed.data) return;
    const seen = getSeen(user.id);
    setNewIds((prev) => new Set([...prev, ...feed.data.filter((a) => !seen.has(a.id)).map((a) => a.id)]));
    const timer = setTimeout(() => markSeen(user.id, feed.data.map((a) => a.id)), 1500);
    return () => clearTimeout(timer);
  }, [feed.data, user.id]);

  const courses = useMemo(
    () => [...new Set((feed.data ?? []).map((a) => a.courseCode).filter(Boolean))].sort(),
    [feed.data],
  );
  const visible = (feed.data ?? []).filter(
    (a) => filter === 'all' || (filter === 'university' ? !a.courseCode : a.courseCode === filter),
  );

  return (
    <div className="feed">
      {canPost && <Composer sectionId={sectionId} audience={audience} onPosted={feed.reload} />}

      {filterable && courses.length > 0 && (
        <div className="chips">
          {[['all', 'All'], ['university', 'University'], ...courses.map((c) => [c, c])].map(([value, label]) => (
            <button key={value} className={filter === value ? 'chip active' : 'chip'} onClick={() => setFilter(value)}>
              {label}
            </button>
          ))}
        </div>
      )}

      <Loader state={feed} rows={3}>
        {visible.length === 0 ? (
          <EmptyState icon="✉" title="No announcements">
            {emptyText ?? 'New posts will show up here.'}
          </EmptyState>
        ) : (
          <ul className="announcements">
            {visible.map((a) => (
              <AnnouncementItem
                key={a.id}
                announcement={a}
                isNew={newIds.has(a.id)}
                canManage={a.authorId === user.id || user.role === 'admin'}
                showCourse={!sectionId}
                onChanged={feed.reload}
              />
            ))}
          </ul>
        )}
      </Loader>
    </div>
  );
}

function AnnouncementItem({ announcement: a, isNew, canManage, showCourse, onChanged }) {
  const confirm = useConfirm();
  const { busy, run } = useAction();
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const long = a.body.length > LONG_BODY;

  async function remove() {
    const ok = await confirm({
      title: 'Delete announcement?',
      message: `"${a.title}" will be removed for everyone.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (ok) await run(() => api(`/announcements/${a.id}`, { method: 'DELETE' }).then(onChanged), 'Announcement deleted');
  }

  if (editing) {
    return (
      <li>
        <AnnouncementForm
          initial={a}
          submitLabel="Save changes"
          onCancel={() => setEditing(false)}
          onSubmit={async (values) => {
            const ok = await run(() => api(`/announcements/${a.id}`, { method: 'PUT', body: values }), 'Announcement updated');
            if (ok) {
              setEditing(false);
              onChanged();
            }
          }}
        />
      </li>
    );
  }

  return (
    <li className={isNew ? 'is-new' : undefined}>
      <div className="announcement-meta">
        {showCourse && <span className="badge">{a.courseCode ?? 'University'}</span>}
        {isNew && <span className="badge badge-new">New</span>}
        <span className="muted" title={formatDate(a.createdAt)}>
          {a.author} · {timeAgo(a.createdAt)}
          {a.editedAt && ' · edited'}
        </span>
        {canManage && (
          <span className="item-actions">
            <button className="text-button" onClick={() => setEditing(true)} disabled={busy}>
              Edit
            </button>
            <button className="text-button danger" onClick={remove} disabled={busy}>
              Delete
            </button>
          </span>
        )}
      </div>
      <h3>{a.title}</h3>
      <p className={long && !expanded ? 'clamped' : undefined}>{a.body}</p>
      {long && (
        <button className="text-button" onClick={() => setExpanded((v) => !v)}>
          {expanded ? 'Show less' : 'Read more'}
        </button>
      )}
    </li>
  );
}

function Composer({ sectionId, audience, onPosted }) {
  const { run } = useAction();
  const [open, setOpen] = useState(false);
  const [formKey, setFormKey] = useState(0);

  const audienceNote = audience && (
    <p className={audience.length ? 'muted small' : 'text-danger small'}>
      {audience.length
        ? `Visible to ${audience.length} approved student${audience.length === 1 ? '' : 's'}: ${audience.join(', ')}`
        : 'No students are approved in this section yet, so nobody will see this post for now.'}
    </p>
  );

  if (!open) {
    return (
      <button className="composer-toggle" onClick={() => setOpen(true)}>
        <span className="composer-plus">+</span>
        {sectionId ? 'Write an announcement for this course…' : 'Write a university-wide announcement…'}
      </button>
    );
  }

  return (
    <div className="composer">
      {audienceNote}
      <AnnouncementForm
        key={formKey}
        submitLabel={sectionId ? 'Post to course' : 'Post to everyone'}
        onCancel={() => setOpen(false)}
        onSubmit={async (values) => {
          const ok = await run(
            () => api('/announcements', { method: 'POST', body: { ...values, sectionId } }),
            sectionId ? 'Posted to all students in this course' : 'Posted to everyone',
          );
          if (ok) {
            setFormKey((k) => k + 1);
            setOpen(false);
            onPosted();
          }
        }}
      />
    </div>
  );
}

function AnnouncementForm({ initial, submitLabel, onSubmit, onCancel }) {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [body, setBody] = useState(initial?.body ?? '');
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    await onSubmit({ title, body });
    setBusy(false);
  }

  return (
    <form className="form" onSubmit={submit}>
      <label>
        Title
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={150} required autoFocus />
      </label>
      <label>
        Message
        <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={4} required />
        <span className="field-hint">{body.length} characters</span>
      </label>
      <div className="form-actions">
        <button type="button" className="button" onClick={onCancel}>
          Cancel
        </button>
        <button className="button primary" disabled={busy || !title.trim() || !body.trim()}>
          {busy ? 'Saving…' : submitLabel}
        </button>
      </div>
    </form>
  );
}
