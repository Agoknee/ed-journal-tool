import { Router } from 'express';
import { AfkMonitorError, CONSOLE_COLUMNS, CONSOLE_ROWS } from '../../afk-monitor/afk-monitor-launcher.mjs';
import { listFolder } from '../../afk-monitor/folder-listing.mjs';
import { isLocalRequest, isSecureRequest } from '../auth.mjs';

const KEEP_ALIVE_INTERVAL_MS = 25 * 1000;
const INSECURE_ERROR = { error: 'AFK Monitor can only be set up on the computer running EDJT, or over HTTPS.', code: 'insecure' };

/**
 * Starting ED AFK Monitor from the dashboard (afk-monitor/afk-monitor-launcher.mjs).
 *
 * Setting it up names a program for EDJT to run, so it's only seen and changed over a secure
 * connection, and changing it from another device takes the password, as resetting the database
 * does. Browsing this computer's folders for it is secure connections only too. Starting and
 * stopping it, and watching its console, are open to any device that's logged in: they only run
 * what was set up, for a journal the server picks.
 *
 * GET  /api/afk-monitor                       -> { isConfigured, canShowWindow, monitors, isSecure, isLocal, settings? (secure only), console }
 * PUT  /api/afk-monitor/settings              { runIn, command, showWindow, currentPassword? } -> { settings } (secure only)
 * GET  /api/afk-monitor/browse?path=&files=1  -> a folder's contents (secure only)
 * POST /api/afk-monitor/launch                { commanderId }
 * POST /api/afk-monitor/stop                  { commanderId }
 * GET  /api/afk-monitor/console?commander=    (text/event-stream) "output" events (JSON strings), then "exit"
 * @param {object} options
 * @param {import('../../afk-monitor/afk-monitor-launcher.mjs').AfkMonitorLauncher} options.launcher
 * @param {(request, response) => Promise<boolean>} options.checkCurrentPassword  sends the refusal itself
 * @param {(request) => boolean} [options.isLocal]  (for tests)
 * @param {(request) => boolean} [options.isSecure]  (for tests)
 */
export function createAfkMonitorRoutes({ launcher, checkCurrentPassword, isLocal = isLocalRequest, isSecure = (request) => isSecureRequest(request, isLocal) }) {
  const router = Router();

  const handle = (run) => async (request, response) => {
    try {
      await run(request, response);
    } catch (error) {
      if (!(error instanceof AfkMonitorError)) throw error;
      response.status(error.status).json({ error: error.message });
    }
  };

  const readCommanderId = (value) => {
    const commanderId = Number(value);
    if (!Number.isInteger(commanderId) || commanderId <= 0) throw new AfkMonitorError('Say which commander.');
    return commanderId;
  };

  router.get('/', handle(async (request, response) => {
    const secure = isSecure(request);
    response.json({
      ...(await launcher.getStatus()),
      isSecure: secure,
      isLocal: isLocal(request),
      ...(secure ? { settings: launcher.getSettings() } : {}),
      console: { columns: CONSOLE_COLUMNS, rows: CONSOLE_ROWS },
    });
  }));

  router.put('/settings', handle(async (request, response) => {
    if (!(await checkCurrentPassword(request, response))) return;
    const { runIn, command, showWindow } = request.body ?? {};
    const result = launcher.saveSettings({ runIn, command, showWindow });
    if (result.errors) {
      response.status(400).json({ error: Object.values(result.errors).join(' '), errors: result.errors });
      return;
    }
    response.json({ settings: result.settings });
  }));

  router.get('/browse', handle(async (request, response) => {
    if (!isSecure(request)) {
      response.status(403).json(INSECURE_ERROR);
      return;
    }
    try {
      response.json(await listFolder(String(request.query.path ?? ''), { includeFiles: request.query.files === '1' }));
    } catch (error) {
      response.status(404).json({ error: error.code === 'ENOENT' ? 'There\'s no such folder.' : `Couldn't open that folder: ${error.message}` });
    }
  }));

  router.post('/launch', handle(async (request, response) => {
    await launcher.launch(readCommanderId(request.body?.commanderId));
    response.json(await launcher.getStatus());
  }));

  router.post('/stop', handle(async (request, response) => {
    await launcher.stop(readCommanderId(request.body?.commanderId));
    response.json(await launcher.getStatus());
  }));

  router.get('/console', handle(async (request, response) => {
    const commanderId = readCommanderId(request.query.commander);
    let stopFollowing = null;
    let keepAliveTimer = null;
    const send = (event, data) => response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const listener = {
      onOutput: (text) => {
        if (!response.headersSent) startStream();
        if (text) send('output', text);
      },
      onExit: () => {
        if (!response.headersSent) startStream();
        send('exit', {});
      },
    };
    function startStream() {
      response.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      response.flushHeaders();
      // No reconnecting by itself: the dashboard opens it again when it's wanted.
      response.write('retry: 600000\n\n');
      keepAliveTimer = setInterval(() => response.write(': keep-alive\n\n'), KEEP_ALIVE_INTERVAL_MS);
    }
    stopFollowing = launcher.followConsole(commanderId, listener);
    if (!stopFollowing) {
      response.status(404).json({ error: 'EDJT didn\'t start an AFK Monitor for this journal, so it has no console to show.' });
      return;
    }
    request.on('close', () => {
      clearInterval(keepAliveTimer);
      stopFollowing();
    });
  }));

  return router;
}
