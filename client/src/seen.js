// Remembers which announcements the user has already seen (per user, in this browser),
// so new ones can be highlighted and counted in the sidebar.
const EVENT = 'announcements-seen';
const key = (userId) => `seen_announcements_${userId}`;

export function getSeen(userId) {
  try {
    return new Set(JSON.parse(localStorage.getItem(key(userId)) ?? '[]'));
  } catch {
    return new Set();
  }
}

export function markSeen(userId, ids) {
  const seen = getSeen(userId);
  const before = seen.size;
  ids.forEach((id) => seen.add(id));
  if (seen.size === before) return;
  localStorage.setItem(key(userId), JSON.stringify([...seen].slice(-500)));
  window.dispatchEvent(new Event(EVENT));
}

export function onSeenChange(callback) {
  window.addEventListener(EVENT, callback);
  return () => window.removeEventListener(EVENT, callback);
}
