// Lets pages ask the sidebar to update its counters right away (e.g. after approving registrations).
const REFRESH_EVENT = 'portal:refresh-counts';

export const refreshSidebarCounts = () => window.dispatchEvent(new Event(REFRESH_EVENT));

/** Calls `listener` whenever a refresh is requested; returns an unsubscribe function. */
export function onSidebarRefresh(listener) {
  window.addEventListener(REFRESH_EVENT, listener);
  return () => window.removeEventListener(REFRESH_EVENT, listener);
}
