import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import { runInTransaction } from '../database/database.mjs';
import { logger } from '../logger.mjs';

/** setTimeout's longest wait (about 24.8 days); a later decommission is waited for in steps. */
const LONGEST_TIMER_MS = 2 ** 31 - 1;

/**
 * Keeps notes on the rows the Carriers overview shows: a commander's note moves to their (oldest)
 * carrier once they own one, and a decommissioned carrier's note moves back to its owner. A note
 * moved onto one that already exists is appended to it. Returns true if anything moved.
 *
 * A commander's note can only be written on a row without a carrier, so notes only need moving
 * when ownership changes (the carriers module) or a carrier's decommission time passes
 * (CarrierNoteKeeper), never on reading the overview.
 * @param {import('node:sqlite').DatabaseSync} database
 * @param {number} nowMs
 */
export function moveCarrierNotes(database, nowMs) {
  const isDecommissioned = (carrier) => Boolean(carrier.pending_decommission && carrier.decommission_time && Date.parse(carrier.decommission_time) < nowMs);
  return runInTransaction(database, () => {
    const ownedRows = database.prepare(`
      SELECT links.commander_id, carriers.carrier_id, carriers.pending_decommission, carriers.decommission_time,
        COALESCE(carriers.bought_at, carriers.first_seen_at) AS acquired_at, carrier_notes.note
      FROM carrier_commanders AS links
      JOIN carriers ON carriers.carrier_id = links.carrier_id
      LEFT JOIN carrier_notes ON carrier_notes.carrier_id = carriers.carrier_id
      WHERE links.relationship = 'owner'
    `).all();
    const commanderIds = database.prepare('SELECT id FROM commanders').all().map((row) => row.id);
    const selectCarrierNote = database.prepare('SELECT note FROM carrier_notes WHERE carrier_id = ?');
    const selectCommanderNote = database.prepare('SELECT note FROM commander_notes WHERE commander_id = ?');
    const upsertCarrierNote = database.prepare(`
      INSERT INTO carrier_notes (carrier_id, note, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (carrier_id) DO UPDATE SET note = excluded.note, updated_at = excluded.updated_at
    `);
    const upsertCommanderNote = database.prepare(`
      INSERT INTO commander_notes (commander_id, note, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (commander_id) DO UPDATE SET note = excluded.note, updated_at = excluded.updated_at
    `);
    const deleteCarrierNote = database.prepare('DELETE FROM carrier_notes WHERE carrier_id = ?');
    const deleteCommanderNote = database.prepare('DELETE FROM commander_notes WHERE commander_id = ?');
    const now = new Date(nowMs).toISOString();
    let hasMovedNotes = false;

    for (const commanderId of commanderIds) {
      const owned = ownedRows.filter((row) => row.commander_id === commanderId);
      const ownedCarriers = owned.filter((row) => !isDecommissioned(row))
        .sort((first, second) => (first.acquired_at ?? '\uffff').localeCompare(second.acquired_at ?? '\uffff'));
      const lostCarriers = owned.filter((row) => isDecommissioned(row) && row.note);

      let commanderNote = selectCommanderNote.get(commanderId)?.note ?? null;
      for (const lostCarrier of lostCarriers) {
        commanderNote = joinNotes(commanderNote, lostCarrier.note);
        deleteCarrierNote.run(lostCarrier.carrier_id);
        hasMovedNotes = true;
      }

      if (commanderNote && ownedCarriers.length > 0) {
        const targetCarrierId = ownedCarriers[0].carrier_id;
        upsertCarrierNote.run(targetCarrierId, joinNotes(selectCarrierNote.get(targetCarrierId)?.note, commanderNote), now);
        deleteCommanderNote.run(commanderId);
        hasMovedNotes = true;
      } else if (lostCarriers.length > 0) {
        upsertCommanderNote.run(commanderId, commanderNote, now);
      }
    }
    return hasMovedNotes;
  });
}

function joinNotes(existingNote, addedNote) {
  if (!existingNote || existingNote === addedNote) return addedNote;
  return `${existingNote} · ${addedNote}`;
}

/**
 * Moves carrier notes (moveCarrierNotes) when they may need it: after the startup scan, after each
 * stats update that changed the carriers module, and when the next decommission time passes.
 *
 * Only once the stats are up to date with the journals: part-way through a build, a commander can
 * look as if they still own a carrier that's later decommissioned, and a note moved onto it would
 * have to come back. A stats update announces its changes before it's finished, so this waits for
 * it to end first.
 */
export class CarrierNoteKeeper {
  /**
   * @param {object} options
   * @param {import('node:sqlite').DatabaseSync} options.database
   * @param {import('./stats-engine.mjs').StatsEngine} options.statsEngine
   * @param {import('../events/event-hub.mjs').EventHub} options.eventHub
   * @param {() => number} [options.now]  (for tests)
   */
  constructor({ database, statsEngine, eventHub, now = Date.now }) {
    this.database = database;
    this.statsEngine = statsEngine;
    this.eventHub = eventHub;
    this.now = now;
    this.timer = null;
    this.isStarted = false;
    this.pendingMove = null;
    this.onUpdate = ({ topic, payload }) => {
      if (topic === 'stats' && payload.modules?.includes('carriers')) this.moveWhenUpToDate();
    };
  }

  /** After the startup scan. */
  start() {
    if (this.isStarted) return;
    this.isStarted = true;
    this.eventHub.on('update', this.onUpdate);
    this.moveWhenUpToDate();
  }

  stop() {
    this.isStarted = false;
    this.eventHub.off('update', this.onUpdate);
    clearTimeout(this.timer);
    this.timer = null;
  }

  /**
   * Waits for the stats update under way (if any), then moves notes if the stats are up to date.
   * Calls while one is waiting share it. Resolves to whether any note moved.
   * @returns {Promise<boolean>}
   */
  moveWhenUpToDate() {
    // Cleared in a .finally, which always runs later: never before it's been set.
    this.pendingMove ??= this.waitThenMove().finally(() => { this.pendingMove = null; });
    return this.pendingMove;
  }

  async waitThenMove() {
    try {
      while (this.statsEngine.runningUpdate) {
        await this.statsEngine.runningUpdate.catch(() => {});
        // The update's own clean-up (clearing runningUpdate) runs after it settles.
        await yieldToEventLoop();
      }
      if (!this.isStarted || !this.statsEngine.isUpToDate()) return false;
      const hasMoved = moveCarrierNotes(this.database, this.now());
      if (hasMoved) this.eventHub.publish('notes', { reason: 'carrier-ownership' });
      this.waitForNextDecommission();
      return hasMoved;
    } catch (error) {
      logger.error('Moving carrier notes failed:', error);
      return false;
    }
  }

  /** Runs again once the next carrier waiting to be decommissioned is gone. */
  waitForNextDecommission() {
    clearTimeout(this.timer);
    this.timer = null;
    const next = this.database.prepare(`
      SELECT MIN(decommission_time) AS at FROM carriers WHERE pending_decommission = 1 AND decommission_time > ?
    `).get(new Date(this.now()).toISOString())?.at;
    if (!next) return;
    // A moment after, so it reads as decommissioned (its time is then in the past).
    const waitMs = Math.min(Date.parse(next) - this.now() + 1000, LONGEST_TIMER_MS);
    this.timer = setTimeout(() => this.moveWhenUpToDate(), waitMs);
    this.timer.unref?.();
  }
}
