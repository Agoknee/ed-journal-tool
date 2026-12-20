/**
 * Running the Windows executable in the background, with the tray icon instead of a console window.
 *
 * Started normally (double-clicked, say), the executable starts a hidden copy of itself, logging to
 * a file, waits for its web server to be up and exits, which closes the console window. If the copy
 * fails to start, the window stays open with the error. Started while one is already running, it
 * opens the dashboard instead, unless the running one is an older version: then the window stays
 * open saying to quit that one first (see running-copy.mjs).
 */
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { dataDirectoryPath } from '../data-paths.mjs';
import { describeOlderCopy, findRunningCopy, isOlderCopy } from '../running-copy.mjs';

/** Set in the hidden copy's environment. */
export const BACKGROUND_CHILD_ENV = 'EDJT_BACKGROUND_CHILD';
export const backgroundLogPath = path.join(dataDirectoryPath, 'edjt.log');

export const isBackgroundChild = () => process.env[BACKGROUND_CHILD_ENV] === '1';

/**
 * Opens the log for appending (its folder created first, as on a new system), after moving the
 * last run's log to "<name>.previous.log". Returns the file descriptor.
 * @param {string} [logPath]
 * @returns {number}
 */
export function openBackgroundLog(logPath = backgroundLogPath) {
  mkdirSync(path.dirname(logPath), { recursive: true });
  if (existsSync(logPath)) {
    const previousLogPath = logPath.replace(/(\.log)?$/, '.previous.log');
    try {
      rmSync(previousLogPath, { force: true });
      renameSync(logPath, previousLogPath);
    } catch {
      // Still open (another copy writing to it, say): this run's log is added to the end instead.
    }
  }
  return openSync(logPath, 'a');
}

/** Tells the starting copy (if any) that the web server is up, so it can exit. */
export function reportBackgroundReady() {
  if (!isBackgroundChild() || !process.send) return;
  try {
    process.send({ type: 'ready' }, () => process.disconnect?.());
  } catch {
    // The starting copy is already gone (its window was closed).
  }
}

/** Opens a URL in the default browser. */
export function openInBrowser(url) {
  spawn('explorer.exe', [url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

/**
 * Starts the hidden copy and waits for it; never returns (exits this process).
 * @param {{ port: number, bind: string, dashboardUrl: string, appName: string }} options
 */
export async function launchInBackground({ port, bind, dashboardUrl, appName }) {
  const runningCopy = await findRunningCopy(port, bind);
  if (runningCopy && isOlderCopy(runningCopy)) {
    // Its dashboard isn't opened: it would be the old version's, which looks like the update worked.
    console.log(describeOlderCopy({ runningCopy, appName, howToQuit: 'from its tray icon' }));
    waitForEnterThenExit(1);
    return;
  }
  if (runningCopy) {
    console.log(`${appName}${runningCopy.version ? ` ${runningCopy.version}` : ''} is already running; opening the dashboard (${dashboardUrl}).`);
    openInBrowser(dashboardUrl);
    process.exit(0);
  }

  const logFile = openBackgroundLog();

  console.log(`Starting ${appName} in the background (look for its icon in the system tray)...`);
  // A packaged executable started from itself runs as plain node, so it's given the app's entry
  // script (argv[1], inside the executable) first, as node would be.
  const child = spawn(process.execPath, process.argv.slice(1), {
    detached: true,
    windowsHide: true,
    stdio: ['ignore', logFile, logFile, 'ipc'],
    env: { ...process.env, [BACKGROUND_CHILD_ENV]: '1' },
  });
  closeSync(logFile);

  const outcome = await new Promise((resolve) => {
    child.once('message', (message) => { if (message?.type === 'ready') resolve({ isReady: true }); });
    child.once('exit', (code) => resolve({ isReady: false, code }));
    child.once('error', (error) => resolve({ isReady: false, error }));
  });

  if (outcome.isReady) {
    child.unref();
    child.disconnect?.();
    console.log(`${appName} is running. The dashboard is at ${dashboardUrl}; quit it from its tray icon.`);
    process.exit(0);
  }

  console.error(`\n${appName} couldn't start${outcome.error ? `: ${outcome.error.message}` : ` (exit code ${outcome.code})`}. Its log:\n`);
  try {
    console.error(readFileSync(backgroundLogPath, 'utf8').split('\n').slice(-25).join('\n'));
  } catch {
    // no log
  }
  waitForEnterThenExit(1);
}

/** Keeps the console window open (started by a double-click, it closes on exit) until Enter. */
function waitForEnterThenExit(code) {
  console.error('Press Enter to close this window.');
  process.stdin.resume();
  process.stdin.once('data', () => process.exit(code));
}
