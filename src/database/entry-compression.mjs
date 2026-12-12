import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { logger } from '../logger.mjs';
import { runInTransaction } from './database.mjs';

/**
 * Journal entries are stored compressed: each entry's raw journal line is deflated against a
 * dictionary of typical journal text (small JSON lines barely compress on their own). Stored values
 * are one of:
 * - a string: an entry stored before compression existed, kept as-is until it's compacted;
 * - bytes: [dictionary id, ...deflated line]. Dictionary id 0 means no dictionary (used until the
 *   database holds enough entries to build one); other ids are rows of entry_dictionaries.
 *
 * There's a shared dictionary, sampled from every kind of entry, and one for each event type with
 * enough entries (entry_dictionaries.event), built from that event's own entries: the same event's
 * lines share far more text, so they compress about twice as well again (on a user's 12.8M entries,
 * 6.3 times against 3.2). Reading is as fast with either. Dictionaries are built as entries are
 * stored (buildDueDictionaries, from the ingester and compaction), so a new database's entries are
 * mostly compressed with theirs as they're first stored; compaction rewrites the rest.
 *
 * A dictionary is never changed or deleted once stored, because entries depend on it. An older
 * EDJT reads every entry (it finds dictionaries by id) and compresses what it stores with the
 * newest dictionary, whichever event that's for: still exact, just smaller with the right one.
 */

const COMPRESSION_LEVEL = 6;
/**
 * Deflate can use up to 32 KB, but decompressing gets about twice as slow from 16 KB on (which
 * matters when stats are rebuilt from every entry); 12 KB keeps most of the size benefit.
 */
const DICTIONARY_BYTES = 12 * 1024;
const MAX_SAMPLE_BYTES = 2048;
const TRAINING_SAMPLE_COUNT = 8000;
/** Below this many entries there isn't enough variety to build a good shared dictionary yet. */
const MIN_TRAINING_ENTRY_COUNT = 20000;
/** An event type gets a dictionary of its own once this many of its entries are stored. */
const MIN_EVENT_ENTRY_COUNT = 500;
/** Entries of an event, spread over the time it's been stored, that its dictionary is made from. */
const EVENT_SAMPLE_COUNT = 200;
/** Entries keep their dictionary's id in one byte. */
const MAX_DICTIONARY_ID = 255;
/** Leaves ids to spare under MAX_DICTIONARY_ID (event types with enough entries are far fewer). */
const MAX_EVENT_DICTIONARIES = 200;
const COMPACTION_CHUNK_SIZE = 5000;
/** Every entry up to this id uses the dictionary it should, as of COMPACTED_WITH_KEY. */
const COMPACTED_THROUGH_KEY = 'entries_compacted_through';
/** The newest dictionary when entries were last compacted: events with newer ones are checked again. */
const COMPACTED_WITH_KEY = 'entries_compacted_with_dictionary';
const VACUUM_DUE_KEY = 'vacuum_due';
/**
 * Rewriting this many entries (and at least this share of them) leaves enough slack in the file to
 * be worth a VACUUM, which rewrites the whole file.
 */
const VACUUM_AFTER_COMPRESSED_COUNT = 10000;
const VACUUM_AFTER_COMPRESSED_SHARE = 0.1;

const codecs = new WeakMap();

/**
 * The entry codec for a database connection (one per connection, shared by everything using it so a
 * newly built dictionary is used everywhere at once).
 * @param {import('node:sqlite').DatabaseSync} database
 */
export function getEntryCodec(database) {
  let codec = codecs.get(database);
  if (!codec) {
    codec = createEntryCodec(database);
    codecs.set(database, codec);
  }
  return codec;
}

/**
 * Bumped when every dictionary is deleted (a database reset): each connection's codec then forgets
 * the dictionaries it has loaded, as new ones will reuse their ids.
 */
let dictionaryGeneration = 0;

/** After every stored dictionary is deleted: makes every connection's codec forget its own. */
export function forgetEntryDictionaries() {
  dictionaryGeneration += 1;
}

function createEntryCodec(database) {
  const selectDictionary = database.prepare('SELECT dictionary FROM entry_dictionaries WHERE id = ?');
  const selectDictionaries = database.prepare('SELECT id, event, dictionary FROM entry_dictionaries ORDER BY id');
  const dictionaries = new Map();
  const eventDictionaryIds = new Map();
  let sharedDictionaryId = 0;
  let newestDictionaryId = 0;
  let loadedGeneration = dictionaryGeneration;

  function loadDictionaries() {
    loadedGeneration = dictionaryGeneration;
    dictionaries.clear();
    eventDictionaryIds.clear();
    sharedDictionaryId = 0;
    newestDictionaryId = 0;
    for (const row of selectDictionaries.all()) {
      dictionaries.set(row.id, Buffer.from(row.dictionary));
      if (row.event == null) sharedDictionaryId = row.id;
      else eventDictionaryIds.set(row.event, row.id);
      newestDictionaryId = row.id;
    }
  }

  function forgetIfStale() {
    if (loadedGeneration !== dictionaryGeneration) loadDictionaries();
  }

  function getDictionary(dictionaryId) {
    let dictionary = dictionaries.get(dictionaryId);
    if (!dictionary) {
      // Built by another connection since this one loaded them (the SQL tool's, say).
      const row = selectDictionary.get(dictionaryId);
      if (!row) throw new Error(`Journal entry dictionary ${dictionaryId} is missing from the database`);
      dictionary = Buffer.from(row.dictionary);
      dictionaries.set(dictionaryId, dictionary);
    }
    return dictionary;
  }

  /** The dictionary an event's entries are compressed with: its own, else the shared one (0: none yet). */
  function dictionaryIdFor(event) {
    forgetIfStale();
    return (event !== undefined && eventDictionaryIds.get(event)) || sharedDictionaryId;
  }

  loadDictionaries();

  return {
    /** The shared dictionary (0: none yet). */
    get dictionaryId() {
      forgetIfStale();
      return sharedDictionaryId;
    },
    get newestDictionaryId() {
      forgetIfStale();
      return newestDictionaryId;
    },
    /** [event, dictionary id] for each event type with a dictionary of its own. */
    eventDictionaries() {
      forgetIfStale();
      return [...eventDictionaryIds];
    },
    dictionaryIdFor,
    loadDictionaries,

    /**
     * Compresses a raw journal line for storage, with its event's dictionary. A line that UTF-8
     * can't represent exactly (a broken surrogate pair) is stored as the original string, so
     * nothing is ever changed.
     * @param {string} text
     * @param {string} [event]  the line's event (without one, the shared dictionary is used)
     * @returns {Uint8Array | string}
     */
    encode(text, event) {
      const bytes = Buffer.from(text, 'utf8');
      if (bytes.toString('utf8') !== text) return text;
      const dictionaryId = dictionaryIdFor(event);
      const options = { level: COMPRESSION_LEVEL };
      if (dictionaryId) options.dictionary = getDictionary(dictionaryId);
      const compressed = deflateRawSync(bytes, options);
      const stored = new Uint8Array(compressed.length + 1);
      stored[0] = dictionaryId;
      stored.set(compressed, 1);
      return stored;
    },

    /**
     * The raw journal line for a stored value.
     * @param {Uint8Array | string} stored
     * @returns {string}
     */
    decode(stored) {
      if (typeof stored === 'string') return stored;
      forgetIfStale();
      const dictionaryId = stored[0];
      const compressed = stored.subarray(1);
      const text = dictionaryId === 0
        ? inflateRawSync(compressed)
        : inflateRawSync(compressed, { dictionary: getDictionary(dictionaryId) });
      return text.toString('utf8');
    },
  };
}

/**
 * Makes the stored entries readable as text in SQL on this connection (for the raw SQL tool): adds
 * an entry_text(data) function and a temporary journal_entries view, which hides the stored table
 * for unqualified names, with data as the raw journal line. Queries like
 * json_extract(data, '$.TotalReward') work as they always did.
 * @param {import('node:sqlite').DatabaseSync} database
 */
export function exposeEntryTextInSql(database) {
  const codec = getEntryCodec(database);
  database.function('entry_text', { deterministic: true }, (stored) => (stored == null ? null : codec.decode(stored)));
  database.exec(`
    CREATE TEMP VIEW IF NOT EXISTS journal_entries AS
      SELECT id, journal_file_id, commander_id, line_number, timestamp, event, entry_text(data) AS data
      FROM main.journal_entries;
  `);
}

/**
 * Builds the dictionaries the stored entries are ready for: the shared one once there are enough
 * entries, then one for each event type with enough entries of its own (most first, up to the
 * limit). Entries already stored keep the dictionary they have until compactJournalEntries.
 * @param {import('node:sqlite').DatabaseSync} database
 * @param {{ minTrainingEntryCount?: number, minEventEntryCount?: number, maxEventDictionaries?: number }} [options]
 * @returns {number} how many were built
 */
export function buildDueDictionaries(database, { minTrainingEntryCount = MIN_TRAINING_ENTRY_COUNT, minEventEntryCount = MIN_EVENT_ENTRY_COUNT, maxEventDictionaries = MAX_EVENT_DICTIONARIES } = {}) {
  const codec = getEntryCodec(database);
  let builtCount = 0;
  if (!codec.dictionaryId) {
    const { entryCount } = database.prepare('SELECT COUNT(*) AS entryCount FROM journal_entries').get();
    if (entryCount < minTrainingEntryCount || !buildSharedDictionary(database, codec)) return 0;
    builtCount += 1;
  }

  const eventsWithDictionaries = new Set(codec.eventDictionaries().map(([event]) => event));
  const dueEvents = database.prepare(`
    SELECT event FROM journal_file_events GROUP BY event HAVING SUM(entry_count) >= ? ORDER BY SUM(entry_count) DESC, event
  `).all(minEventEntryCount).map((row) => row.event).filter((event) => !eventsWithDictionaries.has(event));
  for (const event of dueEvents) {
    if (codec.eventDictionaries().length >= maxEventDictionaries || codec.newestDictionaryId >= MAX_DICTIONARY_ID) break;
    if (buildEventDictionary(database, codec, event)) builtCount += 1;
  }
  return builtCount;
}

/**
 * Compresses entries stored before compression existed, or with another dictionary than their
 * event's now has (stored before it was built), building the dictionaries that are due first.
 * Every rewritten entry is decompressed and compared with the original before it's saved; an entry
 * that doesn't match exactly is left as it was. Progress is saved per chunk, so an interrupted run
 * carries on where it stopped. Yields between chunks so the server stays responsive.
 *
 * Two parts: entries of events whose dictionary is newer than the last run, up to where that run
 * got (found through the (event, id) index, so only those events are read), then every entry
 * stored since. A new shared dictionary means every entry is checked again.
 * @param {import('node:sqlite').DatabaseSync} database
 * @param {object} [options]
 * @param {number} [options.minTrainingEntryCount]
 * @param {number} [options.minEventEntryCount]
 * @param {number} [options.maxEventDictionaries]
 * @param {number} [options.chunkSize]
 * @param {(progress: { checkedCount: number, totalCount: number, compressedCount: number }) => void} [options.onProgress]
 *   called after each chunk
 * @returns {Promise<{ compressedCount: number, keptCount: number }>}
 */
export async function compactJournalEntries(database, { minTrainingEntryCount, minEventEntryCount, maxEventDictionaries, chunkSize = COMPACTION_CHUNK_SIZE, onProgress } = {}) {
  const codec = getEntryCodec(database);
  const result = { compressedCount: 0, keptCount: 0 };
  buildDueDictionaries(database, { minTrainingEntryCount, minEventEntryCount, maxEventDictionaries });
  if (!codec.dictionaryId) return result;

  const maxEntryId = database.prepare('SELECT COALESCE(MAX(id), 0) AS maxEntryId FROM journal_entries').get().maxEntryId;
  let compactedThroughId = Number(readStorageState(database, COMPACTED_THROUGH_KEY) ?? 0);
  // Compacted before there were event dictionaries: with the shared one.
  const compactedWithId = Number(readStorageState(database, COMPACTED_WITH_KEY) ?? (compactedThroughId > 0 ? codec.dictionaryId : 0));
  if (compactedWithId < codec.dictionaryId) {
    compactedThroughId = 0;
    writeStorageState(database, COMPACTED_THROUGH_KEY, 0);
  }
  const eventsToRecheck = compactedThroughId > 0
    ? codec.eventDictionaries().filter(([, dictionaryId]) => dictionaryId > compactedWithId).map(([event]) => event)
    : [];
  const recheckCount = eventsToRecheck.length === 0 ? 0 : database.prepare(`
    SELECT COUNT(*) AS entryCount FROM journal_entries WHERE event IN (${eventsToRecheck.map(() => '?').join(', ')}) AND id <= ?
  `).get(...eventsToRecheck, compactedThroughId).entryCount;
  const totalCount = recheckCount + Math.max(0, maxEntryId - compactedThroughId);

  const updateEntry = database.prepare('UPDATE journal_entries SET data = ? WHERE id = ?');
  const compactEntries = (entries) => runInTransaction(database, () => {
    for (const entry of entries) {
      if (typeof entry.data !== 'string' && entry.data[0] === codec.dictionaryIdFor(entry.event)) continue;
      const text = codec.decode(entry.data);
      const encoded = codec.encode(text, entry.event);
      if (typeof encoded === 'string' || codec.decode(encoded) !== text) {
        result.keptCount += 1;
        continue;
      }
      updateEntry.run(encoded, entry.id);
      result.compressedCount += 1;
    }
  });

  let checkedCount = 0;
  let hasLoggedStart = false;
  let nextReportAt = Date.now() + 10_000;
  const afterChunk = async () => {
    if (!hasLoggedStart && result.compressedCount > 0) {
      logger.info(`Compressing stored journal entries (one-time; up to ${totalCount.toLocaleString()} entries)...`);
      hasLoggedStart = true;
    }
    onProgress?.({ checkedCount, totalCount, compressedCount: result.compressedCount });
    if (Date.now() >= nextReportAt) {
      logger.info(`  ...checked ${checkedCount.toLocaleString()}/${totalCount.toLocaleString()} entries`);
      nextReportAt = Date.now() + 10_000;
    }
    await new Promise((resolve) => setImmediate(resolve));
  };

  const selectEventChunk = database.prepare('SELECT id, event, data FROM journal_entries WHERE event = ? AND id > ? AND id <= ? ORDER BY id LIMIT ?');
  for (const event of eventsToRecheck) {
    let lastEntryId = 0;
    for (;;) {
      const entries = selectEventChunk.all(event, lastEntryId, compactedThroughId, chunkSize);
      if (entries.length === 0) break;
      lastEntryId = entries[entries.length - 1].id;
      compactEntries(entries);
      checkedCount += entries.length;
      await afterChunk();
    }
  }
  if (codec.newestDictionaryId !== compactedWithId) writeStorageState(database, COMPACTED_WITH_KEY, codec.newestDictionaryId);

  const selectChunk = database.prepare('SELECT id, event, data FROM journal_entries WHERE id > ? AND id <= ? ORDER BY id');
  for (let chunkStartId = compactedThroughId; chunkStartId < maxEntryId; chunkStartId += chunkSize) {
    const chunkEndId = Math.min(chunkStartId + chunkSize, maxEntryId);
    compactEntries(selectChunk.all(chunkStartId, chunkEndId));
    writeStorageState(database, COMPACTED_THROUGH_KEY, chunkEndId);
    checkedCount += chunkEndId - chunkStartId;
    await afterChunk();
  }

  if (result.compressedCount >= Math.max(VACUUM_AFTER_COMPRESSED_COUNT, maxEntryId * VACUUM_AFTER_COMPRESSED_SHARE)) markVacuumDue(database);
  if (result.compressedCount > 0) {
    logger.info(`Compressed ${result.compressedCount.toLocaleString()} journal entries.`);
  }
  if (result.keptCount > 0) {
    logger.warn(`${result.keptCount.toLocaleString()} journal entries couldn't be compressed exactly and were left as they were.`);
  }
  return result;
}

/**
 * Builds the shared dictionary from a spread of stored entries: a mid-sized example of each event
 * type, with the event types taking the most space last (deflate finds the nearest matches cheapest).
 * @returns {boolean} whether it was built
 */
function buildSharedDictionary(database, codec) {
  if (codec.newestDictionaryId >= MAX_DICTIONARY_ID) return false;
  const maxEntryId = database.prepare('SELECT COALESCE(MAX(id), 0) AS maxEntryId FROM journal_entries').get().maxEntryId;
  const selectEntry = database.prepare('SELECT event, data FROM journal_entries WHERE id >= ? ORDER BY id LIMIT 1');
  const samplesByEvent = new Map();
  const step = Math.max(1, Math.floor(maxEntryId / TRAINING_SAMPLE_COUNT));
  for (let entryId = 1; entryId <= maxEntryId; entryId += step) {
    const entry = selectEntry.get(entryId);
    if (!entry) break;
    const text = codec.decode(entry.data);
    const samples = samplesByEvent.get(entry.event) ?? { texts: [], byteCount: 0 };
    samples.texts.push(text);
    samples.byteCount += text.length;
    samplesByEvent.set(entry.event, samples);
  }

  const dictionaryText = [...samplesByEvent.values()]
    .sort((first, second) => first.byteCount - second.byteCount)
    .map((samples) => samples.texts[samples.texts.length >> 1].slice(0, MAX_SAMPLE_BYTES))
    .join('');
  const dictionary = Buffer.from(dictionaryText, 'utf8').subarray(-DICTIONARY_BYTES);
  database.prepare('INSERT INTO entry_dictionaries (dictionary, event, created_at) VALUES (?, NULL, ?)').run(dictionary, new Date().toISOString());
  codec.loadDictionaries();
  logger.debug(`Built journal entry dictionary ${codec.dictionaryId} (${dictionary.length} bytes, ${samplesByEvent.size} event types)`);
  return true;
}

/**
 * Builds an event type's own dictionary from its entries, spread from its first to its last (the
 * game changes what it writes over the years), newest last.
 * @returns {boolean} whether it was built
 */
function buildEventDictionary(database, codec, event) {
  // Two queries, as SQLite only reads MIN or MAX straight off the index one at a time.
  const firstId = database.prepare('SELECT id FROM journal_entries WHERE event = ? ORDER BY id LIMIT 1').get(event)?.id;
  const lastId = database.prepare('SELECT id FROM journal_entries WHERE event = ? ORDER BY id DESC LIMIT 1').get(event)?.id;
  if (firstId === undefined) return false;
  const selectSample = database.prepare('SELECT id, data FROM journal_entries WHERE event = ? AND id >= ? ORDER BY id LIMIT 1');
  const step = Math.max(1, Math.floor((lastId - firstId) / EVENT_SAMPLE_COUNT));
  const texts = [];
  for (let nextId = firstId; nextId <= lastId && texts.length < EVENT_SAMPLE_COUNT;) {
    const sample = selectSample.get(event, nextId);
    if (!sample) break;
    texts.push(codec.decode(sample.data));
    nextId = Math.max(nextId + step, sample.id + 1);
  }
  const dictionary = Buffer.from(texts.join(''), 'utf8').subarray(-DICTIONARY_BYTES);
  database.prepare('INSERT INTO entry_dictionaries (dictionary, event, created_at) VALUES (?, ?, ?)').run(dictionary, event, new Date().toISOString());
  codec.loadDictionaries();
  logger.debug(`Built journal entry dictionary ${codec.dictionaryIdFor(event)} for ${event} (${dictionary.length} bytes, ${texts.length} entries)`);
  return true;
}

/**
 * Notes that much of the database was rewritten or removed, so the file is shrunk (vacuumIfDue)
 * on the next start even if the free space left is below its share.
 * @param {import('node:sqlite').DatabaseSync} database
 */
export function markVacuumDue(database) {
  writeStorageState(database, VACUUM_DUE_KEY, 1);
}

/** Whether the file is to be shrunk on the next start (markVacuumDue), for the Settings page. */
export function isVacuumDue(database) {
  return readStorageState(database, VACUUM_DUE_KEY) === '1';
}

/**
 * Rewrites the database file when compaction has rewritten many entries, or much of the file is
 * free pages. SQLite reuses the space freed by smaller entries but never shrinks the file on its own.
 * Needs free disk space about the size of the compacted database; if that fails the database is
 * left exactly as it was and it's tried again next start.
 *
 * Nothing else runs while it does (a minute or two for a database of several gigabytes), so it's
 * done once the web server and tray icon are up (app.mjs), not before.
 * @param {import('node:sqlite').DatabaseSync} database
 * @returns {boolean} whether the file was rewritten
 */
export function vacuumIfDue(database, { minFreeBytes = 50 * 1024 * 1024, minFreeShare = 0.25 } = {}) {
  const pageSize = database.prepare('PRAGMA page_size').get().page_size;
  const pageCount = database.prepare('PRAGMA page_count').get().page_count;
  const freePageCount = database.prepare('PRAGMA freelist_count').get().freelist_count;
  const hasMuchFreeSpace = freePageCount * pageSize >= minFreeBytes && freePageCount >= pageCount * minFreeShare;
  if (readStorageState(database, VACUUM_DUE_KEY) !== '1' && !hasMuchFreeSpace) return false;
  const { error } = shrinkDatabaseFile(database);
  if (error) logger.warn(`Couldn't shrink the database file (${error}); it's unchanged and will be tried again next start.`);
  return !error;
}

/**
 * Rewrites the database file without its free space (VACUUM), now: for vacuumIfDue, and the
 * Settings page's "Shrink Database File". Nothing else runs meanwhile. If it fails (not enough disk
 * space, say), the database is left exactly as it was.
 * @param {import('node:sqlite').DatabaseSync} database
 * @returns {{ beforeBytes: number, afterBytes: number, error: string | null }}
 */
export function shrinkDatabaseFile(database) {
  const pageSize = database.prepare('PRAGMA page_size').get().page_size;
  const beforeBytes = database.prepare('PRAGMA page_count').get().page_count * pageSize;
  const toMegabytes = (bytes) => `${Math.round(bytes / 1024 / 1024).toLocaleString()} MB`;
  logger.info(`Shrinking the database file (${toMegabytes(beforeBytes)}); this can take a minute...`);
  try {
    database.exec('VACUUM');
    database.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    database.prepare('DELETE FROM storage_state WHERE key = ?').run(VACUUM_DUE_KEY);
    const afterBytes = database.prepare('PRAGMA page_count').get().page_count * pageSize;
    logger.info(`Database file is now ${toMegabytes(afterBytes)}.`);
    return { beforeBytes, afterBytes, error: null };
  } catch (error) {
    return { beforeBytes, afterBytes: beforeBytes, error: error.message };
  }
}

function readStorageState(database, key) {
  return database.prepare('SELECT value FROM storage_state WHERE key = ?').get(key)?.value ?? null;
}

function writeStorageState(database, key, value) {
  database.prepare(`
    INSERT INTO storage_state (key, value) VALUES (?, ?)
    ON CONFLICT (key) DO UPDATE SET value = excluded.value
  `).run(key, String(value));
}
