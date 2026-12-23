import { pruneCarrierSnapshots } from '../journals/carrier-snapshots.mjs';
import { logger } from '../logger.mjs';
import { createHaulingProjectSource } from './modules/hauling.mjs';

const PRUNE_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Thins old carrier snapshots every hour (pruneCarrierSnapshots in carrier-snapshots.mjs), keeping
 * those the hauling projects show what was left on a carrier's orders from.
 *
 * Which those are is worked out from the projects as the stats have them, so nothing is pruned
 * while the stats aren't up to date with the journals: in a build or rebuild the hauling module's
 * moves are part-read, its projects missing or cut short, and the snapshots they use would look
 * unused. It waits for the next hour instead.
 */
export class CarrierSnapshotRetention {
  /**
   * @param {object} options
   * @param {import('node:sqlite').DatabaseSync} options.database
   * @param {import('./stats-engine.mjs').StatsEngine} options.statsEngine
   * @param {() => number} [options.now]  (for tests)
   */
  constructor({ database, statsEngine, now = Date.now }) {
    this.database = database;
    this.statsEngine = statsEngine;
    this.now = now;
    this.timer = null;
    this.readProjects = createHaulingProjectSource(database);
  }

  /** Prunes now, then every hour. Started after the startup scan (and again after a database reset). */
  start() {
    if (this.timer) return;
    this.prune();
    this.timer = setInterval(() => this.prune(), PRUNE_INTERVAL_MS);
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Prunes, unless the stats aren't up to date. Returns how many snapshots were removed, or null
   * when it waited.
   * @returns {number | null}
   */
  prune() {
    try {
      if (!this.statsEngine.isUpToDate()) return null;
      const keepIds = this.readProjects().map((project) => project.ordersLeft?.snapshotId).filter((id) => id !== undefined);
      const removedCount = pruneCarrierSnapshots(this.database, { now: this.now(), keepIds });
      if (removedCount > 0) logger.info(`Removed ${removedCount.toLocaleString()} older carrier snapshots from Frontier's API (one a day is kept).`);
      return removedCount;
    } catch (error) {
      logger.error('Pruning old carrier snapshots failed:', error);
      return null;
    }
  }
}
