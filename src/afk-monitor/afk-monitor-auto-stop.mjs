import { logger } from '../logger.mjs';
import { openMissionsSql } from '../stats/modules/missions.mjs';

/** How long after a journal or stats update to look, so a burst of them is looked at once. */
const CHECK_DELAY_MS = 1000;
/** Looked at this often too: a stack's missions expire with time, with nothing in the journal. */
const CHECK_INTERVAL_MS = 30 * 1000;

/**
 * Stops AFK Monitor once a journal's combat panel is gone, on the server, as the dashboard may not
 * be open. The panel shows (isCombatForStack in client/src/pages/missions/MassacreSection.jsx) while
 * the commander's journal is active, they're in the target system of an open massacre stack, and
 * their latest combat session was in that system. When that stops being so for a journal (the game
 * closed, the commander logged in again, which starts a new journal, or left the system), the
 * monitors watching it are stopped: the hidden one EDJT started and any found running (in a window,
 * or started by hand), as the panel's button counted them all. A hidden monitor EDJT started for a
 * journal without a panel is stopped too, as nothing would show it.
 *
 * Nothing is looked at while the journals are being scanned or the stats built (or the database
 * reset): the tables are being filled then, and a panel seeming to go would stop a monitor in use.
 */
export class AfkMonitorAutoStop {
  /**
   * @param {object} options
   * @param {import('./afk-monitor-launcher.mjs').AfkMonitorLauncher} options.launcher
   * @param {import('node:sqlite').DatabaseSync} options.database
   * @param {import('../events/event-hub.mjs').EventHub} options.eventHub
   * @param {() => boolean} [options.isBusy]  whether the journals or stats are being read or rebuilt
   */
  constructor({ launcher, database, eventHub, isBusy = () => false }) {
    this.launcher = launcher;
    this.eventHub = eventHub;
    this.isBusy = isBusy;
    /** Journals with a combat panel when last looked at: file name (lower case) → file name. null before the first look. */
    this.shownJournals = null;
    this.isChecking = false;
    this.isCheckPending = false;
    this.delayTimer = null;
    this.intervalTimer = null;
    this.onUpdate = ({ topic }) => {
      if (topic === 'journals' || topic === 'stats') this.scheduleCheck();
    };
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

  /** Looks now (stopping any monitors a previous run left), then after each update and every 30 s. */
  start() {
    this.eventHub.on('update', this.onUpdate);
    this.intervalTimer = setInterval(() => this.check(), CHECK_INTERVAL_MS);
    return this.check();
  }

  stop() {
    this.eventHub.off('update', this.onUpdate);
    clearInterval(this.intervalTimer);
    clearTimeout(this.delayTimer);
  }

  scheduleCheck() {
    clearTimeout(this.delayTimer);
    this.delayTimer = setTimeout(() => this.check(), CHECK_DELAY_MS);
  }

  /**
   * The journals whose combat panel shows now: each commander's newest active journal, when the
   * panel's conditions hold for it.
   * @returns {Map<string, string>}  file name (lower case) → file name
   */
  findShownJournals() {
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

  /** Stops the monitors of journals whose panel has gone since the last look. */
  async check() {
    if (this.isChecking) {
      this.isCheckPending = true;
      return;
    }
    if (this.isBusy()) return;
    this.isChecking = true;
    try {
      const shown = this.findShownJournals();
      if (this.shownJournals === null) await this.launcher.stopOrphans(new Set(shown.keys()));
      const toStop = new Map(this.shownJournals ?? []);
      for (const journalFile of this.launcher.getHiddenJournals()) toStop.set(journalFile.toLowerCase(), journalFile);
      for (const [key, journalFile] of toStop) {
        if (shown.has(key)) continue;
        if (await this.launcher.stopJournal(journalFile, { isAutomatic: true })) {
          logger.info(`Stopped AFK Monitor for ${journalFile}: its combat panel has gone (the game closed, or the commander left the stack's system).`);
        }
      }
      this.shownJournals = shown;
    } catch (error) {
      logger.error('Checking whether AFK Monitor should be stopped failed:', error);
    } finally {
      this.isChecking = false;
      if (this.isCheckPending) {
        this.isCheckPending = false;
        this.scheduleCheck();
      }
    }
  }
}
