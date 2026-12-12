import { runInTransaction } from '../database/database.mjs';
import { getEntryCodec, markVacuumDue } from '../database/entry-compression.mjs';
import { logger } from '../logger.mjs';

/**
 * Recording chat (the recordChat setting, Settings → Database, or --no-chat).
 *
 * Chat can be most of a database: an AFK combat session logs NPC chatter by the thousand. With
 * chat off, ReceiveText and SendText lines aren't stored, the chat module records nothing, and the
 * chat already stored is removed (in the background, resumably). Turned back on, chat is recorded
 * from then on; what was removed only comes back with a database reset (if the journals are still
 * there).
 *
 * Pirate cargo scans come as NPC chat, and the combat module counts them, so they're always kept.
 *
 * The state is kept in the database (storage_state), so it goes with the data it describes; the
 * setting in settings.json is applied to it on startup and whenever it changes (app.mjs):
 * - chat_recording_off: '1' while chat is off;
 * - chat_removal_pending: '1' while stored chat still has to be removed;
 * - chat_recorded_from_entry_id: chat turned back on after this entry, so the chat module ignores
 *   chat entries up to it (pirate scans kept while it was off, and any not removed yet), through
 *   rebuilds too.
 */

export const CHAT_EVENTS = ['ReceiveText', 'SendText'];
/** In the Message of an NPC's ReceiveText when a pirate starts scanning the commander's cargo. */
export const PIRATE_SCAN_MESSAGE = '$Pirate_OnStartScanCargo';

const OFF_KEY = 'chat_recording_off';
const REMOVAL_PENDING_KEY = 'chat_removal_pending';
const RECORDED_FROM_KEY = 'chat_recorded_from_entry_id';
const REMOVAL_CHUNK_SIZE = 5000;
/** Removing this many entries leaves enough room in the file to be worth shrinking it. */
const VACUUM_AFTER_REMOVED_COUNT = 10000;

/** Whether a journal entry is a pirate starting a cargo scan (NPC chat the combat module counts). */
export function isPirateScan(journalEntry) {
  return journalEntry.event === 'ReceiveText' && journalEntry.Channel === 'npc'
    && String(journalEntry.Message ?? '').includes(PIRATE_SCAN_MESSAGE);
}

/** Whether a journal entry is stored while chat is off: everything but chat, and pirate scans. */
export function isStoredWithoutChat(journalEntry) {
  return !CHAT_EVENTS.includes(journalEntry.event) || isPirateScan(journalEntry);
}

/**
 * Read for every stored entry and every chat message processed, so kept per connection and
 * updated by setChatRecording (and reloadChatRecording, after the database is emptied).
 * @type {WeakMap<import('node:sqlite').DatabaseSync, { isRecorded: boolean, isRemovalPending: boolean, recordedFromEntryId: number }>}
 */
const states = new WeakMap();

/**
 * Whether chat is recorded in this database, whether stored chat is still to be removed, and the
 * entry chat was turned back on after (0: never turned off).
 * @param {import('node:sqlite').DatabaseSync} database
 */
export function getChatRecording(database) {
  return states.get(database) ?? reloadChatRecording(database);
}

/** Reads the state from the database again (after it's emptied by a reset, say). */
export function reloadChatRecording(database) {
  const read = (key) => database.prepare('SELECT value FROM storage_state WHERE key = ?').get(key)?.value ?? null;
  const state = {
    isRecorded: read(OFF_KEY) !== '1',
    isRemovalPending: read(REMOVAL_PENDING_KEY) === '1',
    recordedFromEntryId: Number(read(RECORDED_FROM_KEY) ?? 0),
  };
  states.set(database, state);
  return state;
}

/**
 * Turns chat recording on or off in this database. Turning it off marks the stored chat for
 * removal (removeStoredChat); turning it on stops that and records chat from the next entry on.
 * @param {import('node:sqlite').DatabaseSync} database
 * @param {boolean} isRecorded
 * @returns {boolean} whether it changed
 */
export function setChatRecording(database, isRecorded) {
  const current = reloadChatRecording(database);
  if (current.isRecorded === isRecorded) return false;
  const write = database.prepare('INSERT INTO storage_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');
  const remove = database.prepare('DELETE FROM storage_state WHERE key = ?');
  runInTransaction(database, () => {
    if (isRecorded) {
      const { maxEntryId } = database.prepare('SELECT COALESCE(MAX(id), 0) AS maxEntryId FROM journal_entries').get();
      remove.run(OFF_KEY);
      remove.run(REMOVAL_PENDING_KEY);
      write.run(RECORDED_FROM_KEY, String(maxEntryId));
    } else {
      write.run(OFF_KEY, '1');
      write.run(REMOVAL_PENDING_KEY, '1');
    }
  });
  reloadChatRecording(database);
  return true;
}

/**
 * Removes the stored chat entries (but not pirate scans), in chunks, yielding between them so the
 * server stays responsive. Each file's entry counts are kept right. Stops between chunks when
 * chat is turned back on or shouldStop says so; what's left is removed on the next run.
 * @param {import('node:sqlite').DatabaseSync} database
 * @param {object} [options]
 * @param {number} [options.chunkSize]
 * @param {() => boolean} [options.shouldStop]
 * @param {(progress: { removedCount: number, totalCount: number }) => void} [options.onProgress]  after each chunk
 * @returns {Promise<{ removedCount: number, isFinished: boolean }>}
 */
export async function removeStoredChat(database, { chunkSize = REMOVAL_CHUNK_SIZE, shouldStop = () => false, onProgress } = {}) {
  const result = { removedCount: 0, isFinished: false };
  if (!getChatRecording(database).isRemovalPending) {
    result.isFinished = true;
    return result;
  }
  const codec = getEntryCodec(database);
  const eventPlaceholders = CHAT_EVENTS.map(() => '?').join(', ');
  const { totalCount } = database.prepare(`SELECT COALESCE(SUM(entry_count), 0) AS totalCount FROM journal_file_events WHERE event IN (${eventPlaceholders})`).get(...CHAT_EVENTS);
  // One event at a time, so each chunk is read straight off the (event, id) index.
  const selectChunk = database.prepare('SELECT id, journal_file_id AS fileId, data FROM journal_entries WHERE event = ? AND id > ? ORDER BY id LIMIT ?');
  const deleteEntry = database.prepare('DELETE FROM journal_entries WHERE id = ?');
  const lowerEventCount = database.prepare('UPDATE journal_file_events SET entry_count = entry_count - ? WHERE journal_file_id = ? AND event = ?');
  const deleteEmptyEventCount = database.prepare('DELETE FROM journal_file_events WHERE journal_file_id = ? AND event = ? AND entry_count <= 0');
  const lowerFileCount = database.prepare('UPDATE journal_files SET entry_count = MAX(entry_count - ?, 0) WHERE id = ?');
  const isStopping = () => shouldStop() || getChatRecording(database).isRecorded;

  if (totalCount > 0) logger.info(`Removing stored chat (${totalCount.toLocaleString()} entries; chat recording is off)...`);
  let nextReportAt = Date.now() + 10_000;
  for (const event of CHAT_EVENTS) {
    let lastEntryId = 0;
    while (!isStopping()) {
      const entries = selectChunk.all(event, lastEntryId, chunkSize);
      if (entries.length === 0) break;
      lastEntryId = entries[entries.length - 1].id;
      const removedByFile = new Map();
      runInTransaction(database, () => {
        for (const entry of entries) {
          if (!isStoredWithoutChat(parseEntry(codec.decode(entry.data)))) {
            deleteEntry.run(entry.id);
            removedByFile.set(entry.fileId, (removedByFile.get(entry.fileId) ?? 0) + 1);
          }
        }
        for (const [fileId, removedCount] of removedByFile) {
          lowerEventCount.run(removedCount, fileId, event);
          deleteEmptyEventCount.run(fileId, event);
          lowerFileCount.run(removedCount, fileId);
          result.removedCount += removedCount;
        }
      });
      onProgress?.({ removedCount: result.removedCount, totalCount });
      if (Date.now() >= nextReportAt) {
        logger.info(`  ...removed ${result.removedCount.toLocaleString()}/${totalCount.toLocaleString()} chat entries`);
        nextReportAt = Date.now() + 10_000;
      }
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  if (result.removedCount >= VACUUM_AFTER_REMOVED_COUNT) markVacuumDue(database);
  if (isStopping()) return result;
  database.prepare('DELETE FROM storage_state WHERE key = ?').run(REMOVAL_PENDING_KEY);
  reloadChatRecording(database);
  result.isFinished = true;
  if (result.removedCount > 0) logger.info(`Removed ${result.removedCount.toLocaleString()} stored chat entries.`);
  return result;
}

/** A stored chat line's fields; one that can't be read counts as chat (it's removed). */
function parseEntry(text) {
  try {
    return JSON.parse(text);
  } catch {
    return { event: 'ReceiveText' };
  }
}
