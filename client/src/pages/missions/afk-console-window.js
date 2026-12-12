/**
 * A detached AFK Monitor console: a window of its own showing only one commander's console
 * (AfkConsoleWindow.jsx), opened from the console dialog on the combat panel.
 */

/** "#/afk-console/2": main.jsx shows only this console, for commander 2, in place of the dashboard. */
const CONSOLE_WINDOW_HASH = /^#\/afk-console\/(\d+)$/;

/** The commander whose console this window shows, or null when it's the dashboard. */
export function consoleWindowCommanderId() {
  const match = CONSOLE_WINDOW_HASH.exec(window.location.hash);
  return match ? Number(match[1]) : null;
}

/**
 * Opens a commander's console in a window of its own (a tab, where the browser has no pop-ups,
 * as on phones), sized for the console at full size. The name brings an open one to the front
 * instead of opening another.
 */
export function openConsoleWindow(commanderId) {
  window.open(`${window.location.pathname}#/afk-console/${commanderId}`, `edjt-afk-console-${commanderId}`, 'popup,width=980,height=640');
}
