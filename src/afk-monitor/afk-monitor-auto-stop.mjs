import { logger } from '../logger.mjs';

/** How long after a journal or stats update to look, so a burst of them is looked at once. */
const CHECK_DELAY_MS = 1000;
/** Looked at this often too: a stack's missions expire with time, with nothing in the journal. */
const CHECK_INTERVAL_MS = 30 * 1000;

/**
 * Stops AFK Monitor once a journal's combat panel is gone (AfkMonitorLauncher.findPanelJournals),
 * on the server, as the dashboard may not be open. When a journal loses its panel (the game closed,
 * the commander logged in again, which starts a new journal, or left the stack's system), the
 * monitors watching it are stopped: the hidden one EDJT started and any found running (in a window,
 * or started by hand), as the panel's button counted them all. A monitor is only started for a
 * journal with a panel, so every one EDJT starts is stopped this way.
 *
 * Nothing is looked at while the journals are being scanned or the stats built (or the database
 * reset): the tables are being filled then, and a panel seeming to go would stop a monitor in use.
 */
export class AfkMonitorAutoStop {
  /**
   * @param {object} options
   * @param {import('./afk-monitor-launcher.mjs').AfkMonitorLauncher} options.launcher
   * @param {import('../events/event-hub.mjs').EventHub} options.eventHub
   * @param {() => boolean} [options.isBusy]  whether the journals or stats are being read or rebuilt
   */
  constructor({ launcher, eventHub, isBusy = () => false }) {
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

  /** Stops the monitors of journals whose panel has gone since the last look. */
  async check() {
    if (this.isChecking) {
      this.isCheckPending = true;
      return;
    }
    if (this.isBusy()) return;
    this.isChecking = true;
    try {
      const shown = this.launcher.findPanelJournals();
      if (this.shownJournals === null) await this.launcher.stopOrphans(new Set(shown.keys()));
      for (const [key, journalFile] of this.shownJournals ?? []) {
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
