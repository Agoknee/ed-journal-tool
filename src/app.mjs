import { existsSync, mkdirSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { AfkMonitorAutoStop } from './afk-monitor/afk-monitor-auto-stop.mjs';
import { AfkMonitorLauncher } from './afk-monitor/afk-monitor-launcher.mjs';
import { ensureInaraAssets } from './assets/inara-assets.mjs';
import { appVersion, parseCommandLineOptions, projectRootPath } from './cli.mjs';
import { TickMonitor } from './bgs-ticks.mjs';
import { ClockMonitor } from './clock-check.mjs';
import { openDatabase } from './database/database.mjs';
import { clearDatabase, keepResetCopy } from './database/database-maintenance.mjs';
import { compactJournalEntries, isStartupVacuumDue, shrinkDatabaseFile, vacuumIfDue } from './database/entry-compression.mjs';
import { IncompatibleDatabaseError } from './database/schema-version.mjs';
import { ensureDataDirectory, inaraAssetDirectory } from './data-paths.mjs';
import { EventHub } from './events/event-hub.mjs';
import { KillSwitchMonitor } from './github/kill-switches.mjs';
import { UpdateMonitor } from './github/update-check.mjs';
import { MOCK_REPORTING_PORT, reportingEndpoints } from './reporting/endpoints.mjs';
import { startMockReportingServers } from './reporting/mock-servers.mjs';
import { Reporter } from './reporting/reporter.mjs';
import { ReportingSettings } from './reporting/reporting-settings.mjs';
import { SecretStore } from './settings/secret-store.mjs';
import { FrontierCarrierPolling } from './frontier/carrier-polling.mjs';
import { FrontierApi } from './frontier/frontier-api.mjs';
import { frontierEndpoints } from './frontier/frontier-endpoints.mjs';
import { FrontierSettings } from './frontier/frontier-settings.mjs';
import { getChatRecording, reloadChatRecording, removeStoredChat, setChatRecording } from './journals/chat-recording.mjs';
import { JournalIngester } from './journals/journal-ingester.mjs';
import { SettingsStore } from './settings/settings-store.mjs';
import { defaultJournalDirectories, describeJournalSearch } from './journals/journal-locations.mjs';
import { JournalMonitor } from './journals/journal-monitor.mjs';
import { StatusMonitor } from './journals/status-monitor.mjs';
import { logger } from './logger.mjs';
import { describeOlderCopy, findRunningCopy, isOlderCopy } from './running-copy.mjs';
import { createServer, serveBuiltClient } from './server/server.mjs';
import { serveClientWithVite } from './server/vite-dev-client.mjs';
import { CarrierNoteKeeper } from './stats/carrier-notes.mjs';
import { CarrierSnapshotRetention } from './stats/carrier-snapshot-retention.mjs';
import { statModules } from './stats/index.mjs';
import { StatsEngine } from './stats/stats-engine.mjs';
import { isBackgroundChild, launchInBackground, backgroundLogPath, openInBrowser, reportBackgroundReady } from './windows/background.mjs';
import { startTrayIcon } from './windows/tray.mjs';

const APP_NAME = 'ED Journal Tool';
/** How often to look again for a journal folder while there's none. */
const JOURNAL_SEARCH_INTERVAL_MS = 60 * 1000;

/** Starts the journal monitor, stats engine and web server. */
export async function startApp() {
  // Parsed first so --help and --version print only their own output.
  const options = parseCommandLineOptions();
  logger.setDebug(options.debug);
  // On a new system the data folder isn't there yet; the log, tray program, images and (by default)
  // the database all go in it.
  ensureDataDirectory();
  const dashboardUrl = `http://${options.bind === '0.0.0.0' ? 'localhost' : options.bind}:${options.port}`;

  // On Windows there's a tray icon (--no-tray turns it off), and the executable runs in the
  // background (no console window) unless started with --console; see windows/background.mjs.
  // Run with node (from source) it stays in its console.
  const isPackaged = Boolean(process.pkg);
  const showsTray = process.platform === 'win32' && (options.tray ?? true);
  const isInBackground = isBackgroundChild();
  if (showsTray && isPackaged && !options.console && !isInBackground) {
    await launchInBackground({ port: options.port, bind: options.bind, dashboardUrl, appName: APP_NAME });
    return;
  }
  // In a terminal (Linux, --console, from source), a copy already on the port is said so here,
  // rather than as the web server failing to start. (The hidden copy's starter checked already.)
  if (!isInBackground) {
    const runningCopy = await findRunningCopy(options.port, options.bind);
    if (runningCopy) {
      const howToQuit = process.platform === 'win32'
        ? 'from its tray icon (or with CTRL+C in its window)'
        : `with CTRL+C in its terminal (installed as a service, run this version's installer, which restarts it)`;
      logger.error(isOlderCopy(runningCopy)
        ? describeOlderCopy({ runningCopy, appName: APP_NAME, howToQuit })
        : `${APP_NAME}${runningCopy.version ? ` ${runningCopy.version}` : ''} is already running on port ${options.port} (${dashboardUrl}).`);
      process.exit(1);
    }
  }
  logger.info(`Starting ${APP_NAME} v${appVersion} - ${isInBackground ? 'quit it from its tray icon' : 'CTRL+C to exit'}...`);

  // A journal folder that isn't there (a synced folder not available yet, say) is warned about and
  // its journals left as they were. With none there at all, the app starts anyway (the dashboard
  // says so, and shows the journals already read) and keeps looking; see watchForJournalFolders.
  const missingDirectories = options.journaldir.filter((directory) => !existsSync(directory));
  const journalSearch = { status: null };
  let initialDirectories = options.journaldir;
  if (missingDirectories.length === options.journaldir.length) {
    initialDirectories = [];
    journalSearch.status = options.isJournalDirAutomatic
      ? { isWaiting: true, isAutomatic: true, lookedIn: describeJournalSearch() }
      : { isWaiting: true, isAutomatic: false, lookedIn: options.journaldir.map((directory) => `"${directory}"`).join(', ') };
    logger.warn(options.isJournalDirAutomatic
      ? `No Elite Dangerous journal folder found (looked in ${journalSearch.status.lookedIn}). It's looked for again every minute; if the game keeps its journals somewhere else, start with --journaldir to set the folder.`
      : `Journal ${options.journaldir.length === 1 ? 'folder' : 'folders'} not found: ${journalSearch.status.lookedIn}. They'll be read once they're there.`);
  } else {
    for (const directory of missingDirectories) logger.warn(`Journal directory not found: "${directory}"; it will be read once it's there.`);
  }

  // The tray icon comes first: opening the database can take a while (the first start after an
  // update changes it, and nothing else runs meanwhile, the web server neither). It's a program of
  // its own, so it can say the app is starting, and have "Open Dashboard" wait for the web server.
  // Quit before everything's running just exits; once it is, shutDown stops it all.
  let database = null;
  let canShutDown = false;
  let markServerListening;
  const serverListening = new Promise((resolve) => { markServerListening = resolve; });
  const tray = !showsTray ? null : await startTrayIcon({
    title: APP_NAME,
    dashboardUrl,
    logPath: isInBackground ? backgroundLogPath : (options.logFile ? path.resolve(options.logFile) : null),
    iconPath: path.join(projectRootPath, 'packaging', 'edjt.ico'),
    notification: isInBackground ? `Running in the background. The dashboard is at ${dashboardUrl}.` : null,
    busyText: 'Starting',
    onQuit: () => (canShutDown ? shutDown() : quitWhileStarting()),
    // Without its icon, a background copy would be out of sight: show the dashboard instead (once
    // there's one to show).
    onFailure: () => {
      if (isInBackground) serverListening.then(() => { if (!isShuttingDown) openInBrowser(dashboardUrl); });
    },
  }).catch((error) => {
    logger.warn(`Couldn't show the tray icon: ${error.message}`);
    return null;
  });
  function quitWhileStarting() {
    logger.info('Quit while starting.');
    try {
      database?.close();
    } catch {
      // Still in use: exiting leaves it as it was (anything unfinished is rolled back next start).
    }
    process.exit(0);
  }

  const databasePath = path.resolve(options.database);
  logger.debug(`Opening database "${databasePath}"`);
  try {
    database = openDatabase(databasePath, { appVersion });
  } catch (error) {
    if (!(error instanceof IncompatibleDatabaseError)) throw error;
    // Started in the background, the starting window shows the end of the log, this included.
    logger.error(`Can't use the database "${databasePath}": ${error.message}`);
    process.exit(1);
  }
  const eventHub = new EventHub();
  const statsEngine = new StatsEngine({ database, statModules, eventHub });
  statsEngine.initialize();
  if (options.rebuildStats) {
    logger.info('Clearing all stats; they will be rebuilt from stored journal entries.');
    statsEngine.resetAllModules();
  }

  const ingester = new JournalIngester({ database, journalDirectories: initialDirectories });
  const journalMonitor = new JournalMonitor({ ingester, statsEngine, eventHub });
  const clockMonitor = new ClockMonitor({ eventHub });
  const tickMonitor = new TickMonitor({ database, eventHub });
  const statusMonitor = new StatusMonitor({ database, journalDirectories: ingester.journalDirectories, eventHub });

  const compression = createCompressionProgress(eventHub);
  const settings = new SettingsStore();
  // --no-chat (or --chat) is saved, so it holds on later starts without it.
  if (options.chat !== undefined && settings.getSettings().recordChat !== options.chat) settings.updateSettings({ recordChat: options.chat });
  const chatRecording = createChatRecording({ database, settings, statsEngine, eventHub });
  await chatRecording.applySetting();
  const updateMonitor = new UpdateMonitor({ eventHub, settings });
  // Reporting to EDDN, Inara and EDSM: off until turned on in Settings. --mock-reporting (the
  // development server, npm start) sends to local stand-ins instead (reporting/endpoints.mjs).
  const killSwitches = new KillSwitchMonitor();
  const secrets = new SecretStore();
  const reporter = new Reporter({
    database,
    eventHub,
    reportingSettings: new ReportingSettings({ settings, secrets }),
    killSwitches,
    endpoints: reportingEndpoints({ useMocks: options.mockReporting }),
  });
  const mockReportingServers = options.mockReporting ? await startMockReporting() : null;
  // Frontier's API: off until a commander logs in from Settings. The development server uses a
  // stand-in (on the reporting stand-ins' server), unless --real-frontier asks for the real Frontier
  // (frontier-endpoints.mjs).
  const useFrontierMocks = options.mockReporting && !options.realFrontier;
  if (options.realFrontier) {
    logger.warn('--real-frontier: logging in to the real Frontier, with reporting still on the stand-ins. A login here ends the same account\'s login in any other EDJT (Frontier keeps one per account).');
  }
  const frontierApi = new FrontierApi({
    database,
    frontierSettings: new FrontierSettings({ settings, secrets }),
    endpoints: frontierEndpoints({ useMocks: useFrontierMocks }),
    eventHub,
    killSwitches,
  });
  // Carrier orders and holds from Frontier's API, for commanders who have it on (frontier/carrier-polling.mjs).
  const carrierPolling = new FrontierCarrierPolling({ database, frontierApi, eventHub });
  // Thins Frontier's older carrier copies every hour (stats/carrier-snapshot-retention.mjs).
  const snapshotRetention = new CarrierSnapshotRetention({ database, statsEngine });
  // Left running through a database reset: it only moves notes once the stats are caught up.
  const carrierNoteKeeper = new CarrierNoteKeeper({ database, statsEngine, eventHub });
  // Starting ED AFK Monitor from the combat panel. The development server has it write its Discord
  // messages to its console (-t) rather than send them, as with reporting.
  const afkMonitorLauncher = new AfkMonitorLauncher({ settings, database, eventHub, isTestMode: options.mockReporting });
  // Stops a monitor once its journal's combat panel is gone (started after the startup scan).
  const afkMonitorAutoStop = new AfkMonitorAutoStop({
    launcher: afkMonitorLauncher,
    eventHub,
    isBusy: () => journalMonitor.isPaused || journalMonitor.scanProgress.isScanning || statsEngine.buildProgress.isBuilding,
  });
  const databaseReset = createDatabaseReset({ database, databasePath, statsEngine, journalMonitor, statusMonitor, eventHub, compression, reporter, chatRecording, carrierPolling, snapshotRetention });

  const app = createServer({
    database,
    databasePath,
    // As the background launch does: in the packaged executable, the entry script inside it.
    entryScript: process.argv[1],
    statsEngine,
    journalMonitor,
    clockMonitor,
    updateMonitor,
    reporter,
    statusMonitor,
    eventHub,
    journalDirectories: ingester.journalDirectories,
    journalSearch,
    compression,
    chatRecording,
    inaraAssetDirectory,
    settings,
    databaseReset,
    trustedProxies: options.trustProxy,
    afkMonitorLauncher,
    frontierApi,
    carrierPolling,
  });

  const httpServer = http.createServer(app);
  const clientRootPath = path.join(projectRootPath, 'client');
  let viteServer = null;
  if (options.devClient) {
    try {
      viteServer = await serveClientWithVite(app, { clientRootPath, httpServer });
    } catch (error) {
      logger.error(`Could not start the Vite dev client: ${error.message}`);
      process.exit(1);
    }
  } else {
    serveBuiltClient(app, path.join(clientRootPath, 'dist'));
  }

  let journalSearchTimer = null;
  let missingFolderTimer = null;
  let isShuttingDown = false;
  async function shutDown() {
    if (isShuttingDown) return;
    isShuttingDown = true;
    logger.info('Shutting down...');
    clearInterval(journalSearchTimer);
    clearInterval(missingFolderTimer);
    await journalMonitor.stop();
    await chatRecording.stop();
    await reporter.stop();
    await carrierPolling.stop();
    snapshotRetention.stop();
    carrierNoteKeeper.stop();
    afkMonitorAutoStop.stop();
    await afkMonitorLauncher.stopHidden();
    await mockReportingServers?.close();
    clockMonitor.stop();
    updateMonitor.stop();
    killSwitches.stop();
    tickMonitor.stop();
    statusMonitor.stop();
    await viteServer?.close();
    httpServer.closeAllConnections();
    httpServer.close();
    database.close();
    process.exit(0);
  }
  process.on('SIGINT', shutDown);
  process.on('SIGTERM', shutDown);
  canShutDown = true;

  httpServer.on('error', (error) => {
    logger.error(`Web server failed to start: ${error.message}`);
    process.exit(1);
  });
  httpServer.listen(options.port, options.bind, () => {
    logger.info(`Dashboard and API available at ${dashboardUrl} (bound to ${options.bind})`);
    if (options.bind !== '127.0.0.1' && options.bind !== 'localhost') {
      logger.info(settings.getInternal('passwordHash')
        ? 'Other devices log in with the password set in Settings.'
        : `Other devices can't use the dashboard until a password is set in Settings (at ${dashboardUrl}, on this computer).`);
    }
    reportBackgroundReady();
    markServerListening();
  });

  clockMonitor.start();
  updateMonitor.start();
  killSwitches.start();
  tickMonitor.start();
  // Checks the Frontier logins of commanders who have it on (in the background).
  frontierApi.start().catch((error) => logger.warn(`Frontier API: ${error.message}`));
  // The rank, Powerplay and engineer images: downloaded the first time (and whenever some are
  // missing), in the background so it doesn't hold up reading the journals.
  if (options.downloadImages) {
    ensureInaraAssets({ directory: inaraAssetDirectory, log: logger })
      .catch((error) => logger.warn(`Couldn't download the Inara images: ${error.message}`));
  }
  // Shrinking a large database holds everything up for a minute or two (nothing else runs during
  // a VACUUM, the web server neither: the dashboard doesn't load meanwhile). The tray icon, still
  // saying "Starting", says so first, as it can't once the shrink has started; its "Open Dashboard"
  // waits until it's done.
  await serverListening;
  if (isStartupVacuumDue(database)) {
    await tray?.setBusy('Shrinking the database file');
    await tray?.notify('Shrinking the database file, which can take a minute or two. The dashboard answers once that\'s done.');
    vacuumIfDue(database);
  }
  await tray?.setIdle();
  await journalMonitor.scanJournalDirectory();
  // Entries stored before the compression dictionaries they now have (a new database's first ones,
  // or all of them when a new kind of dictionary comes in an update) are compressed again, in the
  // background with the dashboard showing how far along it is. After the server is up: on a large
  // database it's minutes of work.
  try {
    await compactJournalEntries(database, { onProgress: compression.onProgress });
  } finally {
    compression.finish();
  }
  // Chat stored before chat recording was turned off (in the background; it carries on where it
  // stopped if EDJT was quit before it finished).
  chatRecording.startRemoval();
  journalMonitor.start();
  statusMonitor.start();
  // After the startup scan: entries read in it are from before EDJT started, so they're a catch-up.
  reporter.start();
  // After it as well: dockings read in the startup scan are from before EDJT started.
  carrierPolling.start();
  // After it too: the hauling projects it keeps snapshots for need the stats built.
  snapshotRetention.start();
  // After it too: who owns which carrier needs the stats built.
  carrierNoteKeeper.start();
  // After it too, so whether each journal's combat panel shows is up to date.
  afkMonitorAutoStop.start();
  databaseReset.markStarted();
  if (journalSearch.status) {
    journalSearchTimer = watchForJournalFolders({ options, journalSearch, journalMonitor, statusMonitor, eventHub });
  }
  missingFolderTimer = watchForReturningFolders(journalMonitor);
}

/**
 * --mock-reporting (the test copy, scripts/test-copy.mjs): runs the stand-ins for EDDN, Inara and
 * EDSM in this process, logging each request to %TEMP%\edjt-dev\mock-reporting.jsonl. If their
 * port is taken, `npm run mock-reporting` is assumed to be running them.
 */
async function startMockReporting() {
  logger.warn('Reporting goes to the local stand-ins (--mock-reporting), not to EDDN, Inara or EDSM.');
  const logDirectory = path.join(os.tmpdir(), 'edjt-dev');
  mkdirSync(logDirectory, { recursive: true });
  try {
    const servers = await startMockReportingServers({ port: MOCK_REPORTING_PORT, logFilePath: path.join(logDirectory, 'mock-reporting.jsonl') });
    logger.info(`Reporting stand-ins on http://127.0.0.1:${MOCK_REPORTING_PORT} (requests logged to ${path.join(logDirectory, 'mock-reporting.jsonl')})`);
    return servers;
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw error;
    logger.info(`Port ${MOCK_REPORTING_PORT} is in use: taking it that the reporting stand-ins are running there (npm run mock-reporting).`);
    return null;
  }
}

/**
 * Every minute, notices journal folders that are back (JournalMonitor.checkFolders): a -j folder
 * missing at startup (while another was there), a synced or network folder back after being
 * unavailable, or one deleted and created again since the last check. Cheap (it only looks at the
 * folders themselves), so it runs for as long as the app does.
 */
function watchForReturningFolders(journalMonitor) {
  let isChecking = false;
  return setInterval(async () => {
    if (isChecking) return;
    isChecking = true;
    try {
      await journalMonitor.checkFolders();
    } catch (error) {
      logger.error('Reading a journal folder that came back failed:', error);
    } finally {
      isChecking = false;
    }
  }, JOURNAL_SEARCH_INTERVAL_MS);
}

/**
 * Progress of compressing stored journal entries, for the dashboard: in `status` (for
 * /api/status), and sent as "compression" updates at most every second. Only once entries are
 * actually being compressed; checking entries that need nothing isn't shown.
 * @param {EventHub} eventHub
 */
function createCompressionProgress(eventHub) {
  const idle = { isCompressing: false, checkedCount: 0, totalCount: 0, percent: 100 };
  let lastPublishTime = 0;
  const progress = {
    status: idle,
    onProgress({ checkedCount, totalCount, compressedCount }) {
      if (compressedCount === 0) return;
      const isFirst = !progress.status.isCompressing;
      progress.status = { isCompressing: true, checkedCount, totalCount, percent: Math.min(99, Math.floor((100 * checkedCount) / totalCount)) };
      if (isFirst || Date.now() - lastPublishTime >= 1000) {
        lastPublishTime = Date.now();
        eventHub.publish('compression', progress.status);
      }
    },
    finish() {
      if (!progress.status.isCompressing) return;
      progress.status = idle;
      eventHub.publish('compression', idle);
    },
  };
  return progress;
}

/**
 * Chat recording (Settings → Database, or --no-chat): applies the recordChat setting to the database
 * on startup and whenever it changes, and removes the stored chat once it's off (see
 * journals/chat-recording.mjs). Its `status` is in /api/status, and changes are sent as "chat"
 * updates (removal progress at most every second).
 */
function createChatRecording({ database, settings, statsEngine, eventHub }) {
  const idleRemoval = { isRemoving: false, removedCount: 0, totalCount: 0, percent: 100 };
  let removalProgress = idleRemoval;
  let runningRemoval = null;
  let isStopping = false;
  let lastPublishTime = 0;

  const controller = {
    get status() {
      return { isRecorded: getChatRecording(database).isRecorded, removal: removalProgress };
    },

    /** Brings the database in line with the setting (after startup, a change, or a reset). */
    async applySetting() {
      const isRecorded = settings.getSettings().recordChat;
      if (!setChatRecording(database, isRecorded)) return;
      logger.info(isRecorded
        ? 'Chat recording is on; chat is recorded from now on.'
        : 'Chat recording is off; chat already stored will be removed.');
      if (!isRecorded) await statsEngine.emptyModuleTables('chat');
      eventHub.publish('chat', controller.status);
    },

    /** Removes the stored chat if that's still to be done, in the background. */
    startRemoval() {
      if (runningRemoval || isStopping || !getChatRecording(database).isRemovalPending) return runningRemoval;
      runningRemoval = (async () => {
        try {
          await removeStoredChat(database, {
            shouldStop: () => isStopping,
            onProgress({ removedCount, totalCount }) {
              removalProgress = { isRemoving: true, removedCount, totalCount, percent: Math.min(99, Math.floor((100 * removedCount) / Math.max(totalCount, 1))) };
              if (Date.now() - lastPublishTime >= 1000) {
                lastPublishTime = Date.now();
                eventHub.publish('chat', controller.status);
              }
            },
          });
        } catch (error) {
          logger.error('Removing the stored chat failed:', error);
        } finally {
          runningRemoval = null;
          removalProgress = idleRemoval;
          eventHub.publish('chat', controller.status);
          // The Journals page's entry counts changed.
          eventHub.publish('journals', { reason: 'chat-removed' });
        }
      })();
      return runningRemoval;
    },

    isRemoving: () => runningRemoval !== null,

    /** Stops a removal between chunks (shutting down); it carries on next start. */
    async stop() {
      isStopping = true;
      await runningRemoval;
    },
  };

  settings.onChange(async (changedKeys) => {
    if (!changedKeys.includes('recordChat')) return;
    try {
      await controller.applySetting();
      controller.startRemoval();
    } catch (error) {
      logger.error('Changing chat recording failed:', error);
    }
  });
  return controller;
}

/**
 * Resetting the database from the Settings page: everything in it is deleted, then the journals
 * still in the journal folders are read again from scratch, as on a new system.
 *
 * Done in place, with the app running: what reads or writes the database is paused first (the
 * journal watcher finishing any file it's reading, the stats engine any update), the tables are
 * emptied and the file shrunk (clearDatabase), what's remembered about the old data is forgotten
 * (the stat modules' processors, Status.json's commanders, the compression dictionaries), and the
 * journals are scanned again. Refused while the app is busy (starting, scanning, building stats,
 * compressing, or already resetting).
 */
export function createDatabaseReset({ database, databasePath, statsEngine, journalMonitor, statusMonitor, eventHub, compression, reporter, chatRecording, carrierPolling, snapshotRetention }) {
  let hasStarted = false;
  let isResetting = false;
  let isShrinking = false;

  /** Why a reset (or shrinking the file) can't be done now, or null. */
  function busyReason() {
    if (isResetting) return 'The database is being reset.';
    if (isShrinking) return 'The database file is being shrunk.';
    if (!hasStarted || journalMonitor.scanProgress.isScanning) return 'Journals are being scanned. Try again once that\'s finished.';
    if (statsEngine.buildProgress.isBuilding) return 'Stats are being built. Try again once that\'s finished.';
    if (compression.status.isCompressing) return 'Journal entries are being compressed. Try again once that\'s finished.';
    if (chatRecording.isRemoving()) return 'Stored chat is being removed. Try again once that\'s finished.';
    return null;
  }

  /**
   * Shrinks the database file to what it holds (Settings → Database). Everything waits meanwhile,
   * a minute or two for a database of several gigabytes.
   * @returns {Promise<{ beforeBytes: number, afterBytes: number }>}
   */
  async function shrink() {
    const reason = busyReason();
    if (reason) throw Object.assign(new Error(reason), { status: 409 });
    isShrinking = true;
    try {
      await statsEngine.runningUpdate;
      const { beforeBytes, afterBytes, error } = shrinkDatabaseFile(database);
      if (error) throw Object.assign(new Error(`Couldn't shrink the database file (${error}); it's unchanged.`), { status: 500 });
      return { beforeBytes, afterBytes };
    } finally {
      isShrinking = false;
    }
  }

  /**
   * Empties the database (after keeping a copy of it, if asked), then reads the journals again in
   * the background. Resolves once it's empty, with the copy kept. If the copy can't be made,
   * nothing is deleted.
   * @param {{ keepCopy?: boolean }} [options]
   * @returns {Promise<{ copy: { path: string, bytes: number } | null }>}
   */
  async function reset({ keepCopy = false } = {}) {
    const reason = busyReason();
    if (reason) throw Object.assign(new Error(reason), { status: 409 });
    isResetting = true;
    let copy = null;
    try {
      logger.warn('Resetting the database (from the Settings page)...');
      statusMonitor.stop();
      await journalMonitor.pauseForReset();
      await statsEngine.runningUpdate;
      // Reporting restarts once the journals have been read again: the reset empties its cursors,
      // so it starts from the newest entry and nothing read again is sent.
      await reporter?.stop();
      await carrierPolling?.stop();
      snapshotRetention?.stop();
      if (keepCopy) {
        try {
          copy = keepResetCopy(database, databasePath);
          logger.info(`Kept a copy of the database: "${copy.path}".`);
        } catch (error) {
          logger.warn(`Couldn't keep a copy of the database, so it wasn't reset: ${error.message}`);
          throw Object.assign(error, { isLogged: true });
        }
      }
      logger.warn('Deleting everything in the database...');
      clearDatabase(database);
      statsEngine.initialize();
      // Emptied with the rest: chat recording (off, say) is set again from the setting.
      reloadChatRecording(database);
      await chatRecording.applySetting();
      statusMonitor.forgetCommanders();
      logger.info('The database is empty; reading the journals again.');
      eventHub.publish('journals', { reason: 'database-reset' });
      eventHub.publish('stats', { modules: statsEngine.statModules.map((statModule) => statModule.name) });
    } catch (error) {
      if (!error.isLogged) logger.error('Resetting the database failed:', error);
      // Whatever it stopped at, carries on: if nothing was deleted (no copy could be kept, or it
      // failed before emptying the tables), this catches up on journal changes made while paused;
      // if the tables were emptied, it reads the journals into them again. Only ever once: the
      // reset isn't tried again, and everything is started even if reading the journals fails.
      readJournalsAgainThenStart({ failureMessage: 'Reading the journals after the failed reset failed:' });
      throw error;
    }

    // Reading everything again takes minutes; the dashboard shows the scan and the rest.
    readJournalsAgainThenStart({
      failureMessage: 'Reading the journals again after the reset failed:',
      afterScan: async () => {
        try {
          await compactJournalEntries(database, { onProgress: compression.onProgress });
        } finally {
          compression.finish();
        }
        chatRecording.startRemoval();
      },
    });
    return { copy };
  }

  /**
   * After a reset, done or failed: reads the journals (so a second reset is refused meanwhile, as
   * a scan is under way), then starts what the reset stopped. Each is started on its own, so one
   * that throws doesn't keep the rest stopped.
   * @returns {Promise<void>} Settles once everything's started (never rejects).
   */
  async function readJournalsAgainThenStart({ failureMessage, afterScan = async () => {} }) {
    try {
      journalMonitor.resumeAfterReset();
      await journalMonitor.scanJournalDirectory();
      await afterScan();
    } catch (error) {
      logger.error(failureMessage, error);
    } finally {
      const stopped = { 'journal watcher': journalMonitor, 'Status.json watcher': statusMonitor, reporter, 'carrier polling': carrierPolling, 'carrier snapshot thinning': snapshotRetention };
      for (const [name, service] of Object.entries(stopped)) {
        try {
          service?.start();
        } catch (error) {
          logger.error(`Starting the ${name} again after the reset failed:`, error);
        }
      }
      isResetting = false;
      eventHub.publish('journals', { reason: 'database-reset-done' });
    }
  }

  return { busyReason, reset, shrink, markStarted: () => { hasStarted = true; } };
}

/**
 * While there's no journal folder, looks again every minute: for the given folders to appear, or
 * (with no --journaldir) searches the usual places again, so installing or first running the game
 * after starting the app needs no restart. Once one is there it's read, and the search stops.
 */
function watchForJournalFolders({ options, journalSearch, journalMonitor, statusMonitor, eventHub }) {
  let isChecking = false;
  const timer = setInterval(async () => {
    if (isChecking) return;
    isChecking = true;
    try {
      const directories = options.isJournalDirAutomatic
        ? defaultJournalDirectories()
        : options.journaldir.filter((directory) => existsSync(directory));
      if (directories.length === 0) return;
      clearInterval(timer);
      // Every given folder is watched once one of them is there, as when they're there at startup.
      const toRead = options.isJournalDirAutomatic ? directories : options.journaldir;
      logger.info(`Found the journal ${directories.length === 1 ? 'folder' : 'folders'}: ${directories.map((directory) => `"${directory}"`).join(', ')}`);
      journalSearch.status = null;
      statusMonitor.addJournalDirectories(toRead);
      await journalMonitor.addDirectories(toRead);
      eventHub.publish('journals', { reason: 'folders-found' });
    } catch (error) {
      logger.error('Reading the journal folder found failed:', error);
    } finally {
      isChecking = false;
    }
  }, JOURNAL_SEARCH_INTERVAL_MS);
  return timer;
}
