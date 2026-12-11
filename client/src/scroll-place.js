/**
 * Puts the viewer back where they were on the page after a reload, above all the one iOS Safari does
 * by itself: it throws away a tab in the background to save memory and reloads it when its app is
 * switched back to. Safari's own scroll restore can't help, because the page draws almost empty and
 * only grows as its data arrives, too late for it. So the place is noted in this tab's
 * sessionStorage (kept through reloads, not shared with other tabs) whenever the tab is hidden or
 * left, and scrolled back to once the page has grown tall enough.
 */
const STORAGE_KEY = 'scroll.place';
// A place this old is from another visit, not a reload.
const MAXIMUM_AGE_MS = 12 * 60 * 60 * 1000;
// How long the page gets to grow tall enough; slow data shouldn't move the page much later.
const RESTORE_TIMEOUT_MS = 15_000;
// Sections above the place can still be filling in once it's reached, pushing it down; it's kept
// until the page has stopped changing size for this long.
const SETTLE_MS = 1000;
// Once the viewer scrolls or taps themselves, the page is theirs: it isn't moved under them.
const VIEWER_EVENTS = ['wheel', 'touchstart', 'keydown', 'mousedown'];

/**
 * Called once as the page loads, before the dashboard waits on the server (signing in, first data),
 * so a viewer who scrolls during that wait isn't scrolled back afterwards.
 */
export function keepScrollPlace() {
  // EDJT scrolls back itself; the browser's attempt would land too early, at the top.
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

  const savePlace = () => {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ hash: location.hash, scrollY: window.scrollY, savedAt: Date.now() }));
    } catch {
      // Storage unavailable (private window, blocked site data): the place just isn't kept.
    }
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') savePlace();
  });
  window.addEventListener('pagehide', savePlace);

  restorePlace(readPlace());
}

function readPlace() {
  try {
    const place = JSON.parse(sessionStorage.getItem(STORAGE_KEY));
    if (!place || place.hash !== location.hash || !(place.scrollY > 0)) return null;
    return Date.now() - place.savedAt < MAXIMUM_AGE_MS ? place : null;
  } catch {
    return null;
  }
}

/** Scrolls to the place as soon as the page is tall enough, and again whenever it changes size until it settles. */
function restorePlace(place) {
  if (!place) return;
  let isDone = false;
  let settleTimer = null;
  const observer = new ResizeObserver(() => tryScroll());
  const timer = setTimeout(stop, RESTORE_TIMEOUT_MS);
  function stop() {
    if (isDone) return;
    isDone = true;
    observer.disconnect();
    clearTimeout(timer);
    clearTimeout(settleTimer);
    for (const eventName of VIEWER_EVENTS) window.removeEventListener(eventName, stop, true);
  }
  function tryScroll() {
    if (isDone) return;
    if (document.documentElement.scrollHeight - window.innerHeight < place.scrollY) return;
    window.scrollTo(0, place.scrollY);
    clearTimeout(settleTimer);
    settleTimer = setTimeout(stop, SETTLE_MS);
  }
  for (const eventName of VIEWER_EVENTS) window.addEventListener(eventName, stop, { capture: true, passive: true });
  // A hash change is the viewer going to another page, which opens at the top.
  window.addEventListener('hashchange', stop, { once: true });
  observer.observe(document.body);
  tryScroll();
}
