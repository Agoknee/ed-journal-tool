// How long the sections above can still be loading, and so changing height, after the scroll starts.
const SETTLE_MS = 3000;
const USER_INPUT_EVENTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'];

let stopCurrentScroll = null;

/**
 * Scrolls to a section and keeps heading for it while the page's height changes: showing another
 * commander reloads the sections above it too, and a plain scroll goes to where the section was
 * when it started. Stops as soon as the user scrolls, clicks, or types.
 * @param {string} elementId
 */
export function scrollToSection(elementId) {
  stopCurrentScroll?.();
  const scroll = () => document.getElementById(elementId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const heightObserver = new ResizeObserver(scroll);
  const stop = () => {
    heightObserver.disconnect();
    clearTimeout(settleTimer);
    for (const eventName of USER_INPUT_EVENTS) window.removeEventListener(eventName, stop);
    if (stopCurrentScroll === stop) stopCurrentScroll = null;
  };
  const settleTimer = setTimeout(stop, SETTLE_MS);
  for (const eventName of USER_INPUT_EVENTS) window.addEventListener(eventName, stop, { passive: true });
  stopCurrentScroll = stop;
  // Observing also reports the current height once, which starts the first scroll.
  heightObserver.observe(document.body);
}
