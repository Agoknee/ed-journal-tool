import { existsSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import { appVersion } from '../cli.mjs';
import { logger } from '../logger.mjs';
import { createAuth, isLocalRequest } from './auth.mjs';
import { createAfkMonitorRoutes } from './routes/afk-monitor-routes.mjs';
import { createBgsAdjustmentRoutes } from './routes/bgs-adjustment-routes.mjs';
import { createDatabaseRoutes } from './routes/database-routes.mjs';
import { createEventRoutes } from './routes/event-routes.mjs';
import { createFrontierCallback, createFrontierRoutes } from './routes/frontier-routes.mjs';
import { createHaulingProjectRoutes } from './routes/hauling-project-routes.mjs';
import { createJournalRoutes } from './routes/journal-routes.mjs';
import { createNoteRoutes } from './routes/note-routes.mjs';
import { createReportingRoutes } from './routes/reporting-routes.mjs';
import { createSqlRoutes } from './routes/sql-routes.mjs';

/**
 * Creates the Express app serving the API at /api. The dashboard is added afterwards with
 * serveBuiltClient, or serveClientWithVite (vite-dev-client.mjs) for development.
 * @param {object} options
 * @param {import('node:sqlite').DatabaseSync} options.database
 * @param {string} options.databasePath
 * @param {string} options.entryScript  the app's entry script, which the SQL tool's query process runs (sql-query.mjs)
 * @param {import('../stats/stats-engine.mjs').StatsEngine} options.statsEngine
 * @param {import('../journals/journal-monitor.mjs').JournalMonitor} options.journalMonitor
 * @param {import('../github/update-check.mjs').UpdateMonitor} [options.updateMonitor]  the check for a newer release
 * @param {import('../reporting/reporter.mjs').Reporter} [options.reporter]  reporting to EDDN, Inara and EDSM
 * @param {import('../journals/status-monitor.mjs').StatusMonitor} options.statusMonitor
 * @param {import('../events/event-hub.mjs').EventHub} options.eventHub
 * @param {string[]} options.journalDirectories  (folders found later are added to it)
 * @param {{ status: object }} [options.journalSearch]  whether it's still looking for a journal folder
 * @param {{ status: object }} [options.compression]  progress compressing stored journal entries
 * @param {{ status: { isRecorded: boolean, removal: object } }} [options.chatRecording]  whether chat is recorded (see app.mjs)
 * @param {string} [options.inaraAssetDirectory]  where the downloaded Inara artwork is, served at /inara
 * @param {import('../settings/settings-store.mjs').SettingsStore} options.settings  (with the password; see auth.mjs)
 * @param {{ busyReason: () => string | null, reset: (options: { keepCopy?: boolean }) => Promise<{ copy: object | null }>, shrink: () => Promise<{ beforeBytes: number, afterBytes: number }> }} options.databaseReset  (see app.mjs)
 * @param {string[]} [options.trustedProxies]  reverse proxies whose X-Forwarded-* headers are believed (--trust-proxy)
 * @param {import('../afk-monitor/afk-monitor-launcher.mjs').AfkMonitorLauncher} [options.afkMonitorLauncher]  starting ED AFK Monitor
 * @param {import('../frontier/frontier-api.mjs').FrontierApi} [options.frontierApi]  Frontier's API
 * @param {import('../frontier/carrier-polling.mjs').FrontierCarrierPolling} [options.carrierPolling]  carrier copies from it (Refresh)
 */
export function createServer({ database, databasePath, entryScript, statsEngine, journalMonitor, clockMonitor, updateMonitor, reporter, statusMonitor, eventHub, journalDirectories, journalSearch, compression, chatRecording, inaraAssetDirectory, settings, databaseReset, trustedProxies, afkMonitorLauncher, frontierApi, carrierPolling }) {
  const app = express();
  app.disable('x-powered-by');
  // Only from these does request.secure follow X-Forwarded-Proto (HTTPS at the proxy), and
  // request.ip X-Forwarded-For; from anyone else the headers are ignored (see auth.mjs).
  if (trustedProxies?.length) app.set('trust proxy', trustedProxies);
  app.use(express.json({ limit: '1mb' }));

  // Other devices need the password for the API (see auth.mjs).
  const auth = createAuth({ settings });
  app.use('/api', auth.refuseOtherSites, auth.protectApi);

  if (logger.isDebugEnabled) {
    app.use('/api', (request, response, next) => {
      const startTime = Date.now();
      response.on('finish', () => logger.debug(`${request.method} ${request.originalUrl} ${response.statusCode} ${Date.now() - startTime}ms`));
      next();
    });
  }

  const apiRouter = express.Router();
  apiRouter.use('/auth', auth.authRouter);
  apiRouter.use('/settings', auth.settingsRouter);
  apiRouter.use('/database', createDatabaseRoutes({ database, databasePath, databaseReset, checkCurrentPassword: auth.checkCurrentPassword }));

  apiRouter.get('/status', (request, response) => {
    response.json({
      version: appVersion,
      journalDirectories,
      journalSearch: journalSearch?.status ?? null,
      databasePath,
      startedAt: serverStartedAt,
      scan: journalMonitor.scanProgress,
      statsBuild: statsEngine.buildProgress,
      compression: compression?.status ?? null,
      // Whether chat is recorded (the Chat page is hidden when it isn't), and removing stored chat.
      chat: chatRecording?.status ?? { isRecorded: true, removal: null },
      clock: clockMonitor.status,
      // The last check for a newer release (null when turned off or not checked yet).
      update: updateMonitor?.status ?? null,
      // Whether this is the computer running EDJT (the clock warning says "this computer" there), and
      // whether its link to Windows' Date & Time settings works (only on that computer).
      isLocal: isLocalRequest(request),
      canOpenTimeSettings: process.platform === 'win32' && isLocalRequest(request),
      statModules: statsEngine.getModuleSummaries(),
    });
  });

  // POST /api/update/check -> { update } or 502 { error }: checks GitHub for a newer release now
  // (Settings → Updates → Check Now), rather than waiting for the hourly check. Asked for, so it
  // checks even with the automatic checks turned off.
  apiRouter.post('/update/check', async (request, response) => {
    if (!updateMonitor) {
      response.status(404).json({ error: 'Update checks aren\'t available here.' });
      return;
    }
    const failure = await updateMonitor.check({ isManual: true });
    if (failure) {
      response.status(502).json({ error: `Couldn't reach GitHub: ${failure}` });
      return;
    }
    response.json({ update: updateMonitor.status });
  });

  // GET /api/ship-status -> { commanders: [...] }: the live ship state from the game's Status.json,
  // for each playing commander its writes have been matched to
  apiRouter.get('/ship-status', (request, response) => {
    response.json(statusMonitor.getStatus());
  });

  apiRouter.use('/', createJournalRoutes(database, { journalDirectories }));
  apiRouter.use('/sql', createSqlRoutes({ databasePath, database, entryScript }));
  apiRouter.use('/events', createEventRoutes(eventHub));
  apiRouter.use('/', createNoteRoutes(database, eventHub));
  apiRouter.use('/bgs-adjustments', createBgsAdjustmentRoutes(database, eventHub));
  apiRouter.use('/', createHaulingProjectRoutes(database, eventHub));
  if (reporter) apiRouter.use('/reporting', createReportingRoutes({ reporter }));
  if (frontierApi) apiRouter.use('/frontier', createFrontierRoutes({ frontierApi, carrierPolling }));
  if (afkMonitorLauncher) apiRouter.use('/afk-monitor', createAfkMonitorRoutes({ launcher: afkMonitorLauncher, checkCurrentPassword: auth.checkCurrentPassword }));

  // GET /api/stats -> registered stat modules
  apiRouter.get('/stats', (request, response) => {
    response.json({ modules: statsEngine.getModuleSummaries() });
  });

  // POST /api/stats/rebuild { module?: "travel" } -> clear and rebuild stats from stored entries
  apiRouter.post('/stats/rebuild', async (request, response) => {
    const moduleName = request.body?.module || undefined;
    if (moduleName !== undefined && !statsEngine.statModules.some((statModule) => statModule.name === moduleName)) {
      return response.status(404).json({ error: `Unknown stat module "${moduleName}".` });
    }
    logger.info(`Rebuilding ${moduleName ? `"${moduleName}"` : 'all'} stats (requested via API)...`);
    await statsEngine.rebuild(moduleName);
    response.json({ rebuilt: moduleName ?? 'all', modules: statsEngine.getModuleSummaries() });
  });

  for (const statModule of statsEngine.statModules) {
    apiRouter.use(`/stats/${statModule.name}`, statModule.createRouter(database));
  }

  apiRouter.use((request, response) => {
    response.status(404).json({ error: `Unknown API route: ${request.method} ${request.originalUrl}` });
  });

  // Express 5 forwards rejected promises here.
  apiRouter.use((error, request, response, _next) => {
    const status = error.status ?? error.statusCode ?? 500;
    // A request that was refused (a bad ?commander=, say) isn't an error in EDJT.
    if (status >= 500) logger.error(`API error on ${request.method} ${request.originalUrl}:`, error);
    response.status(status).json({ error: error.message });
  });

  app.use('/api', apiRouter);

  // Where Frontier sends the browser back after logging in (frontier-routes.mjs): outside /api, as
  // it's a page the browser opens, not an API call; it only works from this computer.
  if (frontierApi) app.get('/frontier/callback', createFrontierCallback({ frontierApi }));

  // The Inara artwork, downloaded into the data folder on first run (assets/inara-assets.mjs). A
  // file that isn't there (yet) is a plain 404, so the dashboard hides that picture; it never falls
  // through to the dashboard's own pages.
  if (inaraAssetDirectory) {
    app.use('/inara', express.static(inaraAssetDirectory, { maxAge: '1d', index: false }), (request, response) => response.status(404).end());
  }
  return app;
}

const serverStartedAt = new Date().toISOString();

/** Serves the built dashboard (client/dist), falling back to index.html for client-side routes. */
export function serveBuiltClient(app, clientDistPath) {
  const indexHtmlPath = path.join(clientDistPath, 'index.html');
  if (!existsSync(indexHtmlPath)) {
    logger.warn(`Dashboard client not built (missing ${indexHtmlPath}). Run "npm run build" to build it.`);
    app.get('/{*path}', (request, response) => {
      response.type('text').send('Dashboard client has not been built. Run "npm run build" in the project directory, then restart.');
    });
    return;
  }

  app.use(express.static(clientDistPath, { index: false }));
  app.get('/{*path}', (request, response) => response.sendFile(indexHtmlPath));
}
