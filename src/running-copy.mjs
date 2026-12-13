/**
 * Noticing an EDJT already running on this computer's port when another is started, and saying
 * what to do about it. A newer version doesn't take over from an older one by itself: asking the
 * running one to quit would need a way to stop it that a web page couldn't use, and waiting for it
 * to finish sending reports and close the database. Instead it says which version is running and
 * that it needs quitting first.
 */
import { appVersion } from './cli.mjs';
import { compareVersions } from './github/update-check.mjs';

/**
 * The EDJT answering on this port, if any.
 * @param {number} port
 * @param {string} bind
 * @returns {Promise<{ version: string | null } | null>}
 */
export async function findRunningCopy(port, bind) {
  const host = bind === '0.0.0.0' || bind === '::' ? '127.0.0.1' : bind;
  try {
    const response = await fetch(`http://${host}:${port}/api/status`, { signal: AbortSignal.timeout(1500) });
    const body = await response.json();
    // journalDirectories tells EDJT apart from anything else on the port.
    if (!Array.isArray(body?.journalDirectories)) return null;
    return { version: typeof body.version === 'string' ? body.version : null };
  } catch {
    return null;
  }
}

/**
 * Whether the running copy is an older version than this one. One that doesn't say its version
 * counts as older.
 * @param {{ version: string | null }} runningCopy
 * @param {string} [ownVersion]
 */
export function isOlderCopy(runningCopy, ownVersion = appVersion) {
  return compareVersions(runningCopy.version ?? '', ownVersion) < 0;
}

/**
 * What to tell someone who started this version while an older one runs.
 * @param {{ runningCopy: { version: string | null }, appName: string, howToQuit: string, ownVersion?: string }} options
 */
export function describeOlderCopy({ runningCopy, appName, howToQuit, ownVersion = appVersion }) {
  const running = runningCopy.version ? `${appName} ${runningCopy.version}` : `An older ${appName}`;
  return `${running} is already running. To use this version (${ownVersion}), quit it ${howToQuit}, then start this one again.`;
}
