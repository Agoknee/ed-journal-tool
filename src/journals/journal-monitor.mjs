import { statSync } from 'node:fs';
import path from 'node:path';
import chokidar from 'chokidar';
import { logger } from '../logger.mjs';
import { fileKey } from './journal-ingester.mjs';
import { compareJournalFileNames, isJournalFileName } from './journal-files.mjs';

const FILE_CHANGE_DEBOUNCE_MS = 250;
const UNPARSEABLE_LINE_RETRY_MS = 1000;
const MAX_UNPARSEABLE_LINE_RETRIES = 5;
/** Windows may delay change notifications for files held open by the game, so active files are also polled. */
const ACTIVE_FILE_POLL_MS = 2000;
const ACTIVE_STATUS_REFRESH_MS = 30 * 1000;
const PROGRESS_LOG_INTERVAL_MS = 5000;

/**
 * Coordinates scanning and watching the journal folders, feeding changes to the ingester
 * and triggering stats updates. Files are tracked by folder and name.
 */
export class JournalMonitor {
  /**
   * @param {object} options
   * @param {import('./journal-ingester.mjs').JournalIngester} options.ingester
   * @param {import('../stats/stats-engine.mjs').StatsEngine} options.statsEngine
   * @param {import('../events/event-hub.mjs').EventHub} options.eventHub
   */
  constructor({ ingester, statsEngine, eventHub }) {
    this.ingester = ingester;
    this.statsEngine = statsEngine;
    this.eventHub = eventHub;

    /** Files waiting to be read, by fileKey(). */
    this.queuedFiles = new Map();
    this.debounceTimers = new Map();
    this.retryCounts = new Map();
    this.isProcessingQueue = false;
    this.needsStatsRebuild = false;
    this.activeFileIdsSignature = '';
    this.timers = [];
    this.watcher = null;

    this.scanProgress = { isScanning: false, totalFiles: 0, processedFiles: 0, newEntries: 0 };
    /** While a database reset is under way: nothing is read (see pauseForReset). */
    this.isPaused = false;
    /** From stop() until start(): nothing new is started, so the database can be closed after it. */
    this.isStopping = false;
    /** Folders being pointed at again after the watcher saw them come back (handleFolderBack). */
    this.pendingRewatches = new Set();
    /** Each journal folder as it was last watched (folderIdentity), to notice one back or made again. */
    this.watchedFolderIdentities = new Map();
  }

  /**
   * What tells a folder apart from one made again in its place (null while it isn't there): a
   * folder deleted and created again is a new one to the file watcher, which may stop watching it.
   */
  static folderIdentity(directory) {
    try {
      const folderStats = statSync(directory, { bigint: true });
      return `${folderStats.dev}:${folderStats.ino}:${folderStats.birthtimeNs}`;
    } catch {
      return null;
    }
  }

  rememberWatchedFolders(directories) {
    for (const directory of directories) this.watchedFolderIdentities.set(directory, JournalMonitor.folderIdentity(directory));
  }

  /**
   * Run every minute (app.mjs): journal folders back since they were last watched, whether they
   * were missing (a -j folder created after starting, a synced or network folder available again)
   * or deleted and created again since. The file watcher doesn't reliably notice either (chokidar 5
   * on Linux and 6 everywhere stop watching a folder made again), so they're pointed at again and
   * read. Skipped while scanning (tried again next time) or paused for a database reset.
   */
  async checkFolders() {
    if (this.isPaused || this.isStopping || this.scanProgress.isScanning) return;
    const back = this.ingester.journalDirectories.filter((directory) => {
      const identity = JournalMonitor.folderIdentity(directory);
      if (identity === null) return false;
      return identity !== this.watchedFolderIdentities.get(directory);
    });
    await this.rewatchDirectories(back);
  }

  /** The journal folders, for log messages. */
  describeDirectories() {
    const directories = this.ingester.journalDirectories;
    if (directories.length === 0) return 'no folders';
    return directories.length === 1 ? `"${directories[0]}"` : `${directories.length} folders (${directories.map((directory) => `"${directory}"`).join(', ')})`;
  }

  /** Reads every journal file that changed since the last run. */
  async scanJournalDirectory() {
    // With no folder yet, nothing is read, and the journals already stored aren't marked missing.
    if (this.ingester.journalDirectories.length === 0) return;
    const listing = await this.ingester.listJournalFiles();
    const journalFiles = listing.files;
    this.ingester.markMissingFiles(listing);
    await this.ingester.buildDictionariesBeforeFirstRead(journalFiles);
    this.scanProgress = { isScanning: true, totalFiles: journalFiles.length, processedFiles: 0, newEntries: 0 };
    logger.info(`Scanning ${journalFiles.length} journal files in ${this.describeDirectories()}...`);
    this.eventHub.publish('scan', this.scanProgress);

    let lastProgressLogTime = Date.now();
    let changedFileCount = 0;
    for (const file of journalFiles) {
      // Shutting down: the rest are read next time, rather than holding up the shutdown.
      if (this.isStopping) break;
      const processResult = await this.processFileSafely(file, { skipUnparseable: false });
      if (processResult?.hasChanged) changedFileCount += 1;
      if (processResult?.needsRetry) this.scheduleRetry(file);
      this.scanProgress.processedFiles += 1;
      this.scanProgress.newEntries += processResult?.newEntryCount ?? 0;

      if (Date.now() - lastProgressLogTime > PROGRESS_LOG_INTERVAL_MS) {
        lastProgressLogTime = Date.now();
        logger.info(`  ...scanned ${this.scanProgress.processedFiles}/${journalFiles.length} files (${this.scanProgress.newEntries.toLocaleString()} new entries)`);
        this.eventHub.publish('scan', this.scanProgress);
      }
    }

    this.scanProgress.isScanning = false;
    if (this.isStopping) return;
    logger.info(`Scan complete: ${changedFileCount} changed files, ${this.scanProgress.newEntries.toLocaleString()} new entries.`);
    this.eventHub.publish('scan', this.scanProgress);

    this.refreshActiveFiles();
    await this.updateStats();

    // Process anything (such as retries) that queued up during the scan.
    this.processQueue();
  }

  /** Starts watching the journal folders for new and changed journal files. */
  start() {
    const journalDirectories = this.ingester.journalDirectories;
    this.isStopping = false;
    this.rememberWatchedFolders(journalDirectories);

    this.watcher = chokidar.watch(journalDirectories, {
      depth: 0,
      ignoreInitial: true,
      ignored: (watchedPath, pathStats) => pathStats?.isFile() === true && !isJournalFileName(path.basename(watchedPath)),
    });
    this.watcher
      .on('add', (filePath) => this.handleFileEvent('added', filePath))
      .on('change', (filePath) => this.handleFileEvent('changed', filePath))
      .on('unlink', (filePath) => this.handleFileRemoved(filePath))
      .on('addDir', (directoryPath) => this.handleFolderBack(directoryPath))
      .on('error', (error) => logger.error('Journal watcher error:', error));

    this.timers.push(setInterval(() => this.pollActiveFiles(), ACTIVE_FILE_POLL_MS));
    this.timers.push(setInterval(() => this.refreshActiveFiles(), ACTIVE_STATUS_REFRESH_MS));
    if (journalDirectories.length > 0) logger.info(`Watching for journal changes in ${this.describeDirectories()}`);
  }

  /** Starts reading journal folders found after starting (the game installed since, say). */
  async addDirectories(directories) {
    const added = this.ingester.addJournalDirectories(directories);
    if (added.length === 0) return added;
    this.watcher?.add(added);
    this.rememberWatchedFolders(added);
    await this.scanJournalDirectory();
    logger.info(`Watching for journal changes in ${this.describeDirectories()}`);
    return added;
  }

  /**
   * For journal folders that weren't there and now are, or were made again (checkFolders,
   * handleFolderBack): the file watcher doesn't reliably notice either, so it's pointed at them
   * again, and they're read.
   */
  async rewatchDirectories(directories) {
    if (directories.length === 0) return;
    if (this.watcher) {
      this.watcher.unwatch(directories);
      this.watcher.add(directories);
    }
    this.rememberWatchedFolders(directories);
    logger.info(`Journal ${directories.length === 1 ? 'folder' : 'folders'} now there: ${directories.map((directory) => `"${directory}"`).join(', ')}; reading ${directories.length === 1 ? 'it' : 'them'}.`);
    // A scan under way may have listed the folder while it was gone, so this one waits for it.
    while (this.scanProgress.isScanning) await new Promise((resolve) => setTimeout(resolve, 100));
    if (this.isPaused || this.isStopping) return;
    await this.scanJournalDirectory();
    this.eventHub.publish('journals', { reason: 'folders-back' });
  }

  /**
   * Stops watching, and waits for what's under way (a file being read and the stats update after
   * it, a scan, a folder being read again) so the database can be closed straight after.
   */
  async stop() {
    this.isStopping = true;
    for (const timer of this.timers) clearInterval(timer);
    for (const timer of this.debounceTimers.values()) clearTimeout(timer);
    this.timers = [];
    this.debounceTimers.clear();
    await this.watcher?.close();
    this.watcher = null;
    await Promise.allSettled(this.pendingRewatches);
    while (this.isProcessingQueue || this.scanProgress.isScanning) await new Promise((resolve) => setTimeout(resolve, 50));
    // A scan's stats update runs after the scan is marked done.
    await this.statsEngine.runningUpdate?.catch(() => {});
  }

  /**
   * Stops watching and reading, for a database reset: queued files are dropped, and a file being
   * read is finished first. Its memory of the stored journals is forgotten too. It stays paused
   * until resumeAfterReset(), then scanJournalDirectory() and start() carry on.
   */
  async pauseForReset() {
    this.isPaused = true;
    await this.stop();
    this.queuedFiles.clear();
    while (this.isProcessingQueue) await new Promise((resolve) => setTimeout(resolve, 50));
    this.retryCounts.clear();
    this.needsStatsRebuild = false;
    this.activeFileIdsSignature = '';
    this.scanProgress = { isScanning: false, totalFiles: 0, processedFiles: 0, newEntries: 0 };
  }

  resumeAfterReset() {
    this.isPaused = false;
    // The journals are scanned again before watching starts again.
    this.isStopping = false;
  }

  /** The journal folder a path is, or undefined. */
  findJournalDirectory(folderPath) {
    const resolved = path.resolve(folderPath);
    const isSameFolder = (directory) => (process.platform === 'win32' ? directory.toLowerCase() === resolved.toLowerCase() : directory === resolved);
    return this.ingester.journalDirectories.find(isSameFolder);
  }

  /** The journal folder and file name a watched path belongs to, or null if it's not a journal in one of them. */
  toJournalFile(filePath) {
    const fileName = path.basename(filePath);
    if (!isJournalFileName(fileName)) return null;
    const directory = this.findJournalDirectory(path.dirname(filePath));
    return directory ? { directory, fileName } : null;
  }

  /**
   * A journal folder deleted and created again (by a sync tool, say), as reported by chokidar 6,
   * which stops watching it: pointed at again now rather than at the next checkFolders. chokidar
   * 5 doesn't report it (on Windows it carried on watching; on Linux checkFolders catches it).
   */
  handleFolderBack(directoryPath) {
    const directory = this.findJournalDirectory(directoryPath);
    if (!directory || this.isPaused || this.isStopping) return;
    const rewatch = this.rewatchDirectories([directory])
      .catch((error) => logger.error(`Reading journal folder "${directory}" again failed:`, error))
      .finally(() => this.pendingRewatches.delete(rewatch));
    this.pendingRewatches.add(rewatch);
  }

  handleFileEvent(changeType, filePath) {
    const file = this.toJournalFile(filePath);
    if (!file) return;
    logger.debug(`Journal file ${changeType}: ${this.ingester.describeFile(file.directory, file.fileName)}`);
    this.queueFile(file);
  }

  handleFileRemoved(filePath) {
    const file = this.toJournalFile(filePath);
    if (!file || !this.ingester.markFileMissing(file.directory, file.fileName)) return;
    logger.info(`Journal file "${this.ingester.describeFile(file.directory, file.fileName)}" was removed from its journal folder; its entries are kept.`);
    this.refreshActiveFiles();
    this.eventHub.publish('journals', { reason: 'files-updated' });
  }

  pollActiveFiles() {
    for (const file of this.ingester.getActiveFiles()) this.queueFile(file);
  }

  /** Queues a file for processing, debouncing rapid successive changes. */
  queueFile(file, delayMs = FILE_CHANGE_DEBOUNCE_MS) {
    const key = fileKey(file.directory, file.fileName);
    clearTimeout(this.debounceTimers.get(key));
    this.debounceTimers.set(key, setTimeout(() => {
      this.debounceTimers.delete(key);
      this.queuedFiles.set(key, file);
      this.processQueue();
    }, delayMs));
  }

  scheduleRetry(file) {
    const key = fileKey(file.directory, file.fileName);
    const retryCount = (this.retryCounts.get(key) ?? 0) + 1;
    this.retryCounts.set(key, retryCount);
    logger.debug(`Unparseable line in "${this.ingester.describeFile(file.directory, file.fileName)}", retry ${retryCount}/${MAX_UNPARSEABLE_LINE_RETRIES}`);
    this.queueFile(file, UNPARSEABLE_LINE_RETRY_MS);
  }

  async processQueue() {
    if (this.isProcessingQueue || this.scanProgress.isScanning || this.isPaused || this.isStopping) return;
    this.isProcessingQueue = true;

    try {
      let hasAnyChanges = false;
      while (this.queuedFiles.size > 0 && !this.isPaused && !this.isStopping) {
        const nextFiles = [...this.queuedFiles.values()].sort((first, second) => compareJournalFileNames(first.fileName, second.fileName));
        this.queuedFiles.clear();

        for (const file of nextFiles) {
          if (this.isPaused || this.isStopping) break;
          const key = fileKey(file.directory, file.fileName);
          const label = this.ingester.describeFile(file.directory, file.fileName);
          const retryCount = this.retryCounts.get(key) ?? 0;
          const skipUnparseable = retryCount >= MAX_UNPARSEABLE_LINE_RETRIES;
          const processResult = await this.processFileSafely(file, { skipUnparseable });
          if (!processResult) continue;

          if (processResult.needsRetry && !skipUnparseable) {
            this.scheduleRetry(file);
          } else {
            if (skipUnparseable) logger.warn(`Skipped an unparseable line in "${label}" after ${retryCount} retries.`);
            this.retryCounts.delete(key);
          }

          if (processResult.hasChanged) {
            hasAnyChanges = true;
            if (processResult.newEntryCount > 0) logger.debug(`Read ${processResult.newEntryCount} new entries from ${label}`);
          }
        }
      }

      // Stopping, the stats catch up with what was read on the next start.
      if (hasAnyChanges && !this.isPaused && !this.isStopping) {
        this.refreshActiveFiles();
        await this.updateStats();
        this.eventHub.publish('journals', { reason: 'files-updated' });
      }
    } finally {
      this.isProcessingQueue = false;
    }

    // Changes may have queued while stats were updating.
    if (this.queuedFiles.size > 0 && !this.isPaused && !this.isStopping) this.processQueue();
  }

  async processFileSafely(file, options) {
    try {
      const processResult = await this.ingester.processFile(file.directory, file.fileName, options);
      if (processResult.requiresStatsRebuild) this.needsStatsRebuild = true;
      return processResult;
    } catch (error) {
      logger.error(`Failed to process journal file "${this.ingester.describeFile(file.directory, file.fileName)}":`, error);
      return null;
    }
  }

  async updateStats() {
    if (this.ingester.restoreEntryOrderIfNeeded()) this.needsStatsRebuild = true;
    if (this.needsStatsRebuild) {
      this.needsStatsRebuild = false;
      logger.info('Stored journal entries were replaced or reordered; rebuilding all stats.');
      this.statsEngine.resetAllModules();
    }
    await this.statsEngine.processNewEntries();
  }

  refreshActiveFiles() {
    const { activeFileIds, staleFiles } = this.ingester.refreshActiveFiles();
    for (const file of staleFiles) this.queueFile(file);

    const activeFileIdsSignature = activeFileIds.join(',');
    if (activeFileIdsSignature !== this.activeFileIdsSignature) {
      this.activeFileIdsSignature = activeFileIdsSignature;
      const activeLabels = this.ingester.getActiveFiles().map((file) => this.ingester.describeFile(file.directory, file.fileName));
      logger.debug(`Active journal files: ${activeLabels.join(', ') || 'none'}`);
      this.eventHub.publish('journals', { reason: 'active-files-changed' });
    }
  }
}
