import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { logger } from '../logger.mjs';
import { openMissionsSql } from '../stats/modules/missions.mjs';
import { findManagedArgument, hasTestArgument, quotePosixArgument, splitCommand, windowCommandLine } from './command-line.mjs';
import { listMonitorProcesses, stopProcessTree } from './process-list.mjs';

/**
 * Starting ED AFK Monitor (github.com/PsiPab/ED-AFK-Monitor) for a commander's current journal,
 * from the live combat panel, and knowing whether one is already watching it.
 *
 * - The command and the folder it runs in come from Settings (SettingsStore.getAfkMonitor). EDJT
 *   adds the journal: -j for its folder and -s for the file, as AFK Monitor otherwise watches the
 *   newest journal, which with two game clients may be the other commander's.
 * - In Window Mode (setting showWindow), it opens in a console window of its own (cmd's `start`, which Windows
 *   Terminal takes when it's the default terminal), as if started by hand; it keeps running if EDJT
 *   stops. Otherwise EDJT runs it hidden, in a console of its own that isn't shown (Windows'
 *   conhost --headless; `script` elsewhere), passing its screen on to the dashboard. AFK Monitor
 *   needs a real console: with plain pipes it stops at once, as it clears lines through the console.
 *   A hidden one is stopped with EDJT, as nothing else would show it.
 * - Whether one is running is read from the running processes' command lines (process-list.mjs),
 *   so monitors started by hand with -s count too. One that was started without -s can't be matched
 *   to a journal and isn't counted.
 * - Under --mock-reporting (the development server) -t is added: AFK Monitor then writes its
 *   Discord messages to its console instead of sending them.
 * - Monitors are stopped by themselves once their journal's combat panel is gone (afk-monitor-auto-stop.mjs).
 *   The hidden ones running are kept in settings.json, as if EDJT is killed (or crashes) their
 *   console host ends but AFK Monitor carries on, with no console or window to stop it from; the
 *   next start stops them (stopOrphans).
 */
/** settings.json's internal value listing the hidden monitors running: [{ pid, journalFile }]. */
const HIDDEN_MONITORS_KEY = 'afkMonitorsRunningHidden';

/** The hidden console's size; AFK Monitor's lines fit in 110 columns. */
export const CONSOLE_COLUMNS = 110;
export const CONSOLE_ROWS = 32;
/** The most of a hidden monitor's console output kept for the dashboard (the oldest goes first). */
const CONSOLE_OUTPUT_LIMIT = 512 * 1024;
/** Running processes are looked up again at most this often (it takes PowerShell a moment). */
const PROCESS_LIST_MAX_AGE_MS = 3000;
/**
 * A monitor started in a window counts as running for this long, until it shows up in the process
 * list, so a second click can't start another.
 */
const WINDOW_START_GRACE_MS = 15 * 1000;
const WINDOWS_PATH = process.env.SystemRoot ?? 'C:\\Windows';
const CONHOST_PATH = path.join(WINDOWS_PATH, 'System32', 'conhost.exe');
const CMD_PATH = path.join(WINDOWS_PATH, 'System32', 'cmd.exe');

const DEFAULT_SETTINGS = { runIn: '', command: '', showWindow: false };

/** A problem to show the person, with the HTTP status for it. */
export class AfkMonitorError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export class AfkMonitorLauncher {
  /**
   * @param {object} options
   * @param {import('../settings/settings-store.mjs').SettingsStore} options.settings
   * @param {import('node:sqlite').DatabaseSync} options.database
   * @param {import('../events/event-hub.mjs').EventHub} options.eventHub
   * @param {boolean} [options.isTestMode]  add -t (--mock-reporting)
   * @param {NodeJS.Platform} [options.platform]  (for tests)
   * @param {() => Promise<import('./process-list.mjs').MonitorProcess[]>} [options.listProcesses]  (for tests)
   * @param {(pid: number) => Promise<void>} [options.stopProcess]  (for tests)
   * @param {typeof spawn} [options.spawnProcess]  (for tests)
   * @param {() => number} [options.now]  (for tests)
   */
  constructor({ settings, database, eventHub, isTestMode = false, platform = process.platform, listProcesses = listMonitorProcesses, stopProcess = stopProcessTree, spawnProcess = spawn, now = Date.now }) {
    this.settings = settings;
    this.eventHub = eventHub;
    this.isTestMode = isTestMode;
    this.platform = platform;
    this.listProcesses = listProcesses;
    this.stopProcess = stopProcess;
    this.spawnProcess = spawnProcess;
    this.now = now;
    /**
     * Monitors EDJT started hidden, by journal file name (lower case): { child, commanderId,
     * journalFile, startedAt, output: string[], outputLength, exitCode, error, isStopping,
     * listeners: Set }. A finished one stays, so its last output can still be read, until the next.
     */
    this.hiddenMonitors = new Map();
    /** Monitors started in a window, by journal file name (lower case), until they're seen running. */
    this.windowStarts = new Map();
    /**
     * Hidden monitors a previous run left running whose journal still had its combat panel when
     * this one started (stopOrphans): { pid, journalFile }, still noted in settings.json.
     */
    this.keptOrphans = [];
    this.processList = null;
    this.pendingProcessList = null;
    this.selectActiveJournals = database.prepare(`
      SELECT journal_files.commander_id, journal_files.directory, journal_files.file_name, commanders.name AS commander_name
      FROM journal_files JOIN commanders ON commanders.id = journal_files.commander_id
      WHERE journal_files.is_active = 1 AND journal_files.directory != ''
      ORDER BY journal_files.modified_ms DESC
    `);
    // For findPanelJournals.
    this.selectCombatJournals = database.prepare(`
      SELECT journal_files.commander_id, journal_files.file_name, combat_status.current_system, combat_status.session_system
      FROM journal_files JOIN combat_status ON combat_status.commander_id = journal_files.commander_id
      WHERE journal_files.is_active = 1 AND journal_files.directory != '' AND combat_status.session_started_at IS NOT NULL
      ORDER BY journal_files.modified_ms DESC
    `);
    this.selectStackSystems = database.prepare(`
      SELECT DISTINCT missions.commander_id, missions.target_system FROM missions
      WHERE missions.category = 'massacre' AND missions.target_system IS NOT NULL AND ${openMissionsSql}
    `);
  }

  /** Whether a monitor can be given a window of its own here (Windows only). */
  get canShowWindow() {
    return this.platform === 'win32';
  }

  /** { runIn, command, showWindow } */
  getSettings() {
    return { ...DEFAULT_SETTINGS, ...this.settings.getAfkMonitor() };
  }

  get isConfigured() {
    return this.getSettings().command.trim() !== '';
  }

  /**
   * Checks and saves the settings. The folder has to exist; the command's program too when it's a
   * path (a bare name like "py" is looked up on the PATH when it's started).
   * @param {{ runIn?: unknown, command?: unknown, showWindow?: unknown }} changes
   * @returns {{ settings?: object, errors?: Record<string, string> }}
   */
  saveSettings(changes) {
    const next = { ...this.getSettings(), ...changes };
    const errors = {};
    if (typeof next.runIn !== 'string') errors.runIn = 'Must be text.';
    if (typeof next.command !== 'string') errors.command = 'Must be text.';
    if (typeof next.showWindow !== 'boolean') errors.showWindow = 'Must be true or false.';
    if (Object.keys(errors).length > 0) return { errors };
    next.runIn = next.runIn.trim();
    next.command = next.command.trim();
    if (next.showWindow && !this.canShowWindow) errors.showWindow = 'A window of its own is only for Windows.';
    if (next.runIn && !isDirectory(next.runIn)) errors.runIn = 'There\'s no such folder.';
    if (next.runIn && !path.isAbsolute(next.runIn)) errors.runIn = 'Give the whole path, from the drive.';
    const words = splitCommand(next.command);
    if (next.command && words.length === 0) errors.command = 'Give the program to run.';
    const managed = findManagedArgument(words);
    if (managed) errors.command = `Leave out ${managed}: EDJT passes the journal itself.`;
    if (words.length > 0 && !errors.command) {
      const program = words[0];
      const hasFolder = path.isAbsolute(program) || /[\\/]/.test(program);
      if (!next.runIn && !path.isAbsolute(program)) errors.runIn = 'Choose the folder to run it in, or give the program\'s whole path.';
      else if (hasFolder && !existsSync(this.resolveProgram(program, next.runIn))) errors.command = `There's no ${program}${path.isAbsolute(program) ? '' : ' in that folder'}.`;
    }
    if (Object.keys(errors).length > 0) return { errors };
    this.settings.setAfkMonitor(next);
    this.eventHub.publish('afkMonitor', {});
    return { settings: next };
  }

  /** The program's path: relative to the folder it runs in, unless it's a bare name for the PATH. */
  resolveProgram(program, runIn) {
    if (path.isAbsolute(program)) return program;
    const inFolder = runIn ? path.resolve(runIn, program) : null;
    if (inFolder && (/[\\/]/.test(program) || existsSync(inFolder))) return inFolder;
    return program;
  }

  /** The running monitor processes, looked up again when the last list is older than a moment. */
  async getProcesses({ isFresh = false } = {}) {
    const isRecent = this.processList && this.now() - this.processList.at <= PROCESS_LIST_MAX_AGE_MS;
    if (isRecent && !isFresh) return this.processList.processes;
    // Requests at the same time share one lookup.
    this.pendingProcessList ??= this.listProcesses()
      .catch((error) => {
        logger.warn(`Couldn't look for running AFK Monitors: ${error.message}`);
        return this.processList?.processes ?? [];
      })
      .then((processes) => {
        this.processList = { at: this.now(), processes };
        return processes;
      })
      .finally(() => {
        this.pendingProcessList = null;
      });
    return this.pendingProcessList;
  }

  /**
   * For each commander playing now (their journal is active): whether a monitor is watching that
   * journal, and whether EDJT has its console.
   */
  async getStatus() {
    const processes = await this.getProcesses();
    const seen = new Set();
    const monitors = [];
    for (const journal of this.selectActiveJournals.all()) {
      // A commander's newest active journal only (an older one may still be marked active briefly).
      if (seen.has(journal.commander_id)) continue;
      seen.add(journal.commander_id);
      monitors.push(this.describeMonitor(journal, processes));
    }
    return { isConfigured: this.isConfigured, canShowWindow: this.canShowWindow, monitors };
  }

  describeMonitor(journal, processes) {
    const key = journal.file_name.toLowerCase();
    const hidden = this.hiddenMonitors.get(key);
    const isHiddenRunning = Boolean(hidden && hidden.exitCode === undefined);
    const running = processes.filter((candidate) => candidate.journalFile.toLowerCase() === key);
    const windowStart = this.windowStarts.get(key);
    if (windowStart && (running.length > 0 || this.now() - windowStart > WINDOW_START_GRACE_MS)) this.windowStarts.delete(key);
    const isStarting = this.windowStarts.has(key) && running.length === 0;
    return {
      commanderId: journal.commander_id,
      journalFile: journal.file_name,
      isRunning: isHiddenRunning || running.length > 0 || isStarting,
      isStarting,
      // EDJT has its console to show (running, or the last one's output after it stopped).
      hasConsole: Boolean(hidden),
      isHidden: isHiddenRunning,
      startedAt: hidden?.startedAt ?? null,
      exitCode: hidden && !isHiddenRunning ? hidden.exitCode : null,
      // A hidden one that ended by itself (not stopped from the dashboard): it may say why.
      hasEnded: Boolean(hidden && !isHiddenRunning && !hidden.isStopping),
      error: hidden?.error ?? null,
    };
  }

  /**
   * The journals whose combat panel shows now: each commander's newest active journal, while they're
   * in the target system of an open massacre stack and their latest combat session was there (as
   * isCombatForStack in client/src/pages/missions/MassacreSection.jsx).
   * @returns {Map<string, string>}  file name (lower case) → file name
   */
  findPanelJournals() {
    const stackSystems = new Set(this.selectStackSystems.all().map((row) => `${row.commander_id}|${row.target_system.toLowerCase()}`));
    const shown = new Map();
    const seenCommanders = new Set();
    for (const journal of this.selectCombatJournals.all()) {
      // A commander's newest active journal only, as the panel's button watches that one.
      if (seenCommanders.has(journal.commander_id)) continue;
      seenCommanders.add(journal.commander_id);
      const currentSystem = journal.current_system?.toLowerCase();
      if (!currentSystem || journal.session_system?.toLowerCase() !== currentSystem) continue;
      if (stackSystems.has(`${journal.commander_id}|${currentSystem}`)) shown.set(journal.file_name.toLowerCase(), journal.file_name);
    }
    return shown;
  }

  findActiveJournal(commanderId) {
    return this.selectActiveJournals.all().find((journal) => journal.commander_id === commanderId) ?? null;
  }

  /**
   * Starts a monitor for the commander's current journal, unless one is watching it already.
   * @param {number} commanderId
   */
  async launch(commanderId) {
    const settings = this.getSettings();
    if (!settings.command) throw new AfkMonitorError('Set up AFK Monitor in Settings first: the command that starts it.', 409);
    const journal = this.findActiveJournal(commanderId);
    if (!journal) throw new AfkMonitorError('That commander isn\'t playing right now, so there\'s no journal to watch.', 409);
    const key = journal.file_name.toLowerCase();
    // Only from the combat panel: one started without it would have nothing to stop it from.
    if (!this.findPanelJournals().has(key)) throw new AfkMonitorError('AFK Monitor starts from the combat panel, which shows while the commander is fighting in a massacre stack\'s system.', 409);
    const processes = await this.getProcesses({ isFresh: true });
    if (this.describeMonitor(journal, processes).isRunning) throw new AfkMonitorError('AFK Monitor is already watching this journal.', 409);

    const [program, ...extraArguments] = splitCommand(settings.command);
    const managed = findManagedArgument(extraArguments);
    if (managed) throw new AfkMonitorError(`Leave ${managed} out of the AFK Monitor command in Settings: EDJT passes the journal itself.`);
    const programPath = this.resolveProgram(program, settings.runIn);
    const runIn = settings.runIn || path.dirname(programPath);
    if (!isDirectory(runIn)) throw new AfkMonitorError(`The folder to run AFK Monitor in isn't there any more: ${runIn}. Check Settings.`, 409);
    if (path.isAbsolute(programPath) && !existsSync(programPath)) throw new AfkMonitorError(`AFK Monitor isn't there any more: ${programPath}. Check Settings.`, 409);
    const words = [programPath, ...extraArguments, '-j', journal.directory, '-s', journal.file_name, ...(this.isTestMode ? ['-t'] : [])];

    if (settings.showWindow && this.canShowWindow) {
      const title = `AFK Monitor: CMDR ${journal.commander_name}`;
      let commandLine;
      try {
        commandLine = windowCommandLine(title, words);
      } catch (error) {
        throw new AfkMonitorError(error.message);
      }
      await new Promise((resolve, reject) => {
        const starter = this.spawnProcess(CMD_PATH, [commandLine], { cwd: runIn, windowsVerbatimArguments: true, windowsHide: true, stdio: 'ignore' });
        starter.on('error', (error) => reject(new AfkMonitorError(`Couldn't start AFK Monitor: ${error.message}`, 500)));
        starter.on('exit', resolve);
      });
      this.windowStarts.set(key, this.now());
      logger.info(`Started AFK Monitor in a window for CMDR ${journal.commander_name} (${journal.file_name}).`);
    } else {
      this.startHidden({ journal, words, runIn });
    }
    this.processList = null;
    this.eventHub.publish('afkMonitor', { commanderId });
  }

  /** Runs the monitor in a console that isn't shown, keeping what it writes for the dashboard. */
  startHidden({ journal, words, runIn }) {
    const key = journal.file_name.toLowerCase();
    const [command, args, options] = this.platform === 'win32'
      ? [CONHOST_PATH, ['--headless', '--width', String(CONSOLE_COLUMNS), '--height', String(CONSOLE_ROWS), '--', ...words], {}]
      // script gives it a terminal; it's sized first, as there's none to take the size from.
      : ['script', ['-qfec', `stty cols ${CONSOLE_COLUMNS} rows ${CONSOLE_ROWS} 2>/dev/null; exec ${words.map(quotePosixArgument).join(' ')}`, '/dev/null'], { detached: true, env: { ...process.env, TERM: 'xterm-256color' } }];
    const child = this.spawnProcess(command, args, { cwd: runIn, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], ...options });
    const monitor = {
      child,
      commanderId: journal.commander_id,
      journalFile: journal.file_name,
      startedAt: new Date(this.now()).toISOString(),
      output: [],
      outputLength: 0,
      exitCode: undefined,
      error: null,
      isStopping: false,
      listeners: new Set(),
    };
    this.hiddenMonitors.set(key, monitor);
    this.recordHiddenMonitors();
    const decoder = new StringDecoder('utf8');
    const addOutput = (chunk) => {
      const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
      if (!text) return;
      monitor.output.push(text);
      monitor.outputLength += text.length;
      while (monitor.outputLength > CONSOLE_OUTPUT_LIMIT && monitor.output.length > 1) monitor.outputLength -= monitor.output.shift().length;
      for (const listener of monitor.listeners) listener.onOutput(text);
    };
    child.stdout?.on('data', addOutput);
    child.stderr?.on('data', addOutput);
    // Its console's input stays open (closing it can end the console); nothing is typed into it.
    child.stdin?.on('error', () => {});
    const finish = (exitCode, error = null) => {
      if (monitor.exitCode !== undefined) return;
      monitor.exitCode = exitCode;
      monitor.error = error;
      const ending = error ? `\r\n\r\n[Couldn't start it: ${error}]\r\n` : `\r\n\r\n[${monitor.isStopping ? 'Stopped' : `Ended${exitCode === null ? '' : ` (exit code ${exitCode})`}`}]\r\n`;
      addOutput(ending);
      for (const listener of monitor.listeners) listener.onExit();
      logger.info(`AFK Monitor for ${monitor.journalFile} ${monitor.isStopping ? 'was stopped' : error ? `couldn't start: ${error}` : `ended (exit code ${exitCode})`}.`);
      this.recordHiddenMonitors();
      this.processList = null;
      this.eventHub.publish('afkMonitor', { commanderId: monitor.commanderId });
    };
    child.on('error', (error) => finish(null, error.message));
    child.on('exit', (code) => finish(code));
    logger.info(`Started AFK Monitor (hidden) for CMDR ${journal.commander_name} (${journal.file_name}).`);
  }

  /**
   * Stops the monitor watching the commander's current journal: one EDJT started, or one found
   * running (with a window, or started by hand).
   * @param {number} commanderId
   */
  async stop(commanderId) {
    const journal = this.findActiveJournal(commanderId);
    if (!journal) throw new AfkMonitorError('That commander isn\'t playing right now.', 409);
    if (!(await this.stopJournal(journal.file_name))) throw new AfkMonitorError('No AFK Monitor is watching this journal.', 409);
    logger.info(`Stopped AFK Monitor for ${journal.file_name}.`);
  }

  /**
   * Stops every monitor watching a journal: the hidden one EDJT started, and any found running.
   * Automatically (the journal's combat panel has gone), only monitors of this copy's kind are
   * stopped from the process list: the development server's are given -t, so it doesn't stop the
   * monitor of the copy playing for real, nor that copy the development server's.
   * @param {string} journalFile
   * @param {{ isAutomatic?: boolean }} [options]
   * @returns {Promise<boolean>}  whether there was any to stop
   */
  async stopJournal(journalFile, { isAutomatic = false } = {}) {
    const key = journalFile.toLowerCase();
    const hidden = this.hiddenMonitors.get(key);
    const processes = (await this.getProcesses({ isFresh: true })).filter((candidate) => candidate.journalFile.toLowerCase() === key
      && (!isAutomatic || hasTestArgument(candidate.commandLine) === this.isTestMode));
    const isHiddenRunning = Boolean(hidden && hidden.exitCode === undefined);
    this.windowStarts.delete(key);
    if (!isHiddenRunning && processes.length === 0) return false;
    if (isHiddenRunning) {
      hidden.isStopping = true;
      await this.stopProcess(hidden.child.pid);
    }
    // The hidden one's console host is among these too; stopping it again does no harm.
    for (const candidate of processes) await this.stopProcess(candidate.pid);
    if (this.keptOrphans.some((orphan) => orphan.journalFile.toLowerCase() === key)) {
      this.keptOrphans = this.keptOrphans.filter((orphan) => orphan.journalFile.toLowerCase() !== key);
      this.recordHiddenMonitors();
    }
    this.processList = null;
    this.eventHub.publish('afkMonitor', { commanderId: hidden?.commanderId ?? null });
    return true;
  }

  /** Keeps the hidden monitors running in settings.json, for stopOrphans after a crash. */
  recordHiddenMonitors() {
    const running = [...this.hiddenMonitors.values()]
      .filter((monitor) => monitor.exitCode === undefined && monitor.child.pid)
      .map((monitor) => ({ pid: monitor.child.pid, journalFile: monitor.journalFile }))
      .concat(this.keptOrphans);
    try {
      this.settings.setInternal({ [HIDDEN_MONITORS_KEY]: running.length > 0 ? running : undefined });
    } catch (error) {
      logger.warn(`Couldn't note the hidden AFK Monitors running: ${error.message}`);
    }
  }

  /**
   * On starting: stops the hidden monitors a previous run of EDJT left running (it was killed, or
   * crashed), which nothing else could stop, as their console went with EDJT. A process counts when
   * it's watching the noted journal and is the noted process, its child (its parent ID stays that of
   * the ended console host on Windows), or in its process group (elsewhere). Ones whose journal
   * still has its combat panel are left, as the panel's button stops them; the panel going stops
   * them then.
   * @param {Set<string>} shownJournalKeys  journal file names (lower case) with a combat panel now
   * @returns {Promise<number>}  how many were stopped
   */
  async stopOrphans(shownJournalKeys) {
    const noted = this.settings.getInternal(HIDDEN_MONITORS_KEY);
    if (!Array.isArray(noted) || noted.length === 0) return 0;
    const processes = await this.getProcesses({ isFresh: true });
    let stoppedCount = 0;
    this.keptOrphans = [];
    for (const { pid, journalFile } of noted) {
      const key = String(journalFile ?? '').toLowerCase();
      if (!Number.isInteger(pid)) continue;
      const orphans = processes.filter((candidate) => candidate.journalFile.toLowerCase() === key
        && [candidate.pid, candidate.parentPid, candidate.groupId].includes(pid));
      if (orphans.length === 0) continue;
      // Still noted, in case EDJT closes again before they're stopped.
      if (shownJournalKeys.has(key)) {
        this.keptOrphans.push({ pid, journalFile });
        continue;
      }
      for (const orphan of orphans) await this.stopProcess(orphan.pid);
      stoppedCount += 1;
      logger.info(`Stopped the hidden AFK Monitor for ${journalFile} that was left running when EDJT last closed.`);
    }
    this.recordHiddenMonitors();
    if (stoppedCount > 0) {
      this.processList = null;
      this.eventHub.publish('afkMonitor', {});
    }
    return stoppedCount;
  }

  /**
   * Follows the console of the hidden monitor EDJT started for the commander's current journal:
   * what it has written so far, then each new piece, then its end. Returns null when there's none,
   * or a function that stops following.
   * @param {number} commanderId
   * @param {{ onOutput: (text: string) => void, onExit: () => void }} listener
   */
  followConsole(commanderId, listener) {
    const journal = this.findActiveJournal(commanderId);
    const monitor = journal && this.hiddenMonitors.get(journal.file_name.toLowerCase());
    if (!monitor) return null;
    listener.onOutput(monitor.output.join(''));
    if (monitor.exitCode !== undefined) {
      listener.onExit();
      return () => {};
    }
    monitor.listeners.add(listener);
    return () => monitor.listeners.delete(listener);
  }

  /** Stops the hidden monitors (EDJT is closing, and nothing else would show them). */
  async stopHidden() {
    for (const monitor of this.hiddenMonitors.values()) {
      if (monitor.exitCode !== undefined) continue;
      monitor.isStopping = true;
      await this.stopProcess(monitor.child.pid);
    }
    // A previous run's, still going (stopOrphans left them for their panel).
    for (const orphan of this.keptOrphans) await this.stopJournal(orphan.journalFile, { isAutomatic: true });
  }
}

function isDirectory(directoryPath) {
  try {
    return statSync(directoryPath).isDirectory();
  } catch {
    return false;
  }
}
