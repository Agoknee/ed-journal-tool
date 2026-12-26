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
 * What a dictionary is built from matters: the game's lines change over the years, and one built
 * from an event's oldest entries can store today's at several times the size (ShipLocker: 7 times,
 * on a user's journals). So a first read builds them from lines sampled across all the journal
 * files before storing any (buildDictionariesFromSamples), and an event that has grown a lot since
 * its dictionary was checked gets a new one, built from its entries across its history, when that
 * stores its entries much smaller (replaceOutgrownDictionaries); compaction then rewrites them.
 * Ids are one byte, so replacements are made where they save the most, and stop short of the ids
 * kept for new event types.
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
/**
 * An event's dictionary is checked again (would a new one store it much smaller?) once the event
 * has this many times the entries it had when last checked.
 */
const RECHECK_GROWTH_FACTOR = 4;
/** A new dictionary replaces an event's only if it stores a spread of that event's entries at least this much smaller. */
const MIN_REPLACEMENT_SAVING = 0.2;
/**
 * ...and only if that's at least this much in all (estimated from the spread): ids are scarce, and
 * an event of tiny entries can be 20% smaller by a few bytes each (Music's are about 15).
 */
const MIN_REPLACEMENT_SAVED_BYTES = 1024 * 1024;
/**
 * Entries of an event compressed with both dictionaries to compare them. Fewer gave estimates too
 * far out: 100 (65 picked, an event's ids having gaps; 37 left in neither dictionary) put chat's
 * gain at 18% when it was 27%; 1000 put it at 23%.
 */
const REPLACEMENT_TEST_COUNT = 400;
/** Ids replacements leave for new event types' first dictionaries. */
const IDS_KEPT_FOR_NEW_EVENTS = 20;
/** { event: entry count } when each event's dictionary was built or last checked. */
const CHECKED_COUNTS_KEY = 'dictionary_checked_counts';
/** A first read builds an event's dictionary from the samples only with at least this many of its lines. */
const MIN_SAMPLED_LINES = 10;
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
    /** A stored dictionary's bytes, by id. */
    getDictionary(dictionaryId) {
      forgetIfStale();
      return getDictionary(dictionaryId);
    },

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
 * limit), then new ones for events that have outgrown theirs (replaceOutgrownDictionaries).
 * Entries already stored keep the dictionary they have until compactJournalEntries.
 * @param {import('node:sqlite').DatabaseSync} database
 * @param {{ minTrainingEntryCount?: number, minEventEntryCount?: number, maxEventDictionaries?: number, minReplacementSavedBytes?: number }} [options]
 * @returns {number} how many were built
 */
export function buildDueDictionaries(database, { minTrainingEntryCount = MIN_TRAINING_ENTRY_COUNT, minEventEntryCount = MIN_EVENT_ENTRY_COUNT, maxEventDictionaries = MAX_EVENT_DICTIONARIES, minReplacementSavedBytes = MIN_REPLACEMENT_SAVED_BYTES } = {}) {
  const codec = getEntryCodec(database);
  let builtCount = 0;
  if (!codec.dictionaryId) {
    const { entryCount } = database.prepare('SELECT COUNT(*) AS entryCount FROM journal_entries').get();
    if (entryCount < minTrainingEntryCount || !buildSharedDictionary(database, codec)) return 0;
    builtCount += 1;
  }

  const eventCounts = new Map(database.prepare(`
    SELECT event, SUM(entry_count) AS entryCount FROM journal_file_events GROUP BY event HAVING SUM(entry_count) >= ? ORDER BY SUM(entry_count) DESC, event
  `).all(minEventEntryCount).map((row) => [row.event, row.entryCount]));
  const checkedCounts = readCheckedCounts(database);
  const eventsWithDictionaries = new Set(codec.eventDictionaries().map(([event]) => event));
  for (const event of [...eventCounts.keys()].filter((event) => !eventsWithDictionaries.has(event))) {
    if (codec.eventDictionaries().length >= maxEventDictionaries || codec.newestDictionaryId >= MAX_DICTIONARY_ID) break;
    if (buildEventDictionary(database, codec, event)) {
      builtCount += 1;
      checkedCounts[event] = eventCounts.get(event);
    }
  }
  builtCount += replaceOutgrownDictionaries(database, codec, eventCounts, checkedCounts, minReplacementSavedBytes);
  writeStorageState(database, CHECKED_COUNTS_KEY, JSON.stringify(checkedCounts));
  return builtCount;
}

/**
 * Builds the dictionaries for a database that has none yet, before its first read, from lines
 * sampled across the journal files (oldest first): built as entries are stored, they'd come from
 * each event's oldest entries, which can be far from what the game writes now.
 * @param {import('node:sqlite').DatabaseSync} database
 * @param {Map<string, { texts: string[], lineCount: number, byteCount: number }>} samplesByEvent
 *   each event's sampled lines (texts, oldest first), and how many lines and bytes it had in the files read
 * @param {object} [options]
 * @param {number} [options.scale]  how many lines in all each line read stands for (files / files read)
 * @param {number} [options.minTrainingEntryCount]
 * @param {number} [options.minEventEntryCount]
 * @param {number} [options.maxEventDictionaries]
 * @returns {number} how many were built
 */
export function buildDictionariesFromSamples(database, samplesByEvent, { scale = 1, minTrainingEntryCount = MIN_TRAINING_ENTRY_COUNT, minEventEntryCount = MIN_EVENT_ENTRY_COUNT, maxEventDictionaries = MAX_EVENT_DICTIONARIES } = {}) {
  const codec = getEntryCodec(database);
  if (codec.newestDictionaryId !== 0) return 0;
  const estimatedCounts = new Map([...samplesByEvent].map(([event, samples]) => [event, Math.round(samples.lineCount * scale)]));
  const estimatedTotal = [...estimatedCounts.values()].reduce((total, count) => total + count, 0);
  if (estimatedTotal < minTrainingEntryCount || samplesByEvent.size === 0) return 0;

  storeDictionary(database, codec, sharedDictionaryFrom(samplesByEvent), null);
  let builtCount = 1;
  const checkedCounts = {};
  const dueEvents = [...estimatedCounts]
    .filter(([event, count]) => count >= minEventEntryCount && samplesByEvent.get(event).texts.length >= MIN_SAMPLED_LINES)
    .sort(([firstEvent, firstCount], [secondEvent, secondCount]) => secondCount - firstCount || (firstEvent < secondEvent ? -1 : 1));
  for (const [event, count] of dueEvents) {
    if (codec.eventDictionaries().length >= maxEventDictionaries || codec.newestDictionaryId >= MAX_DICTIONARY_ID) break;
    storeDictionary(database, codec, eventDictionaryFrom(samplesByEvent.get(event).texts.slice(-EVENT_SAMPLE_COUNT)), event);
    checkedCounts[event] = count;
    builtCount += 1;
  }
  writeStorageState(database, CHECKED_COUNTS_KEY, JSON.stringify(checkedCounts));
  return builtCount;
}

/**
 * For each event grown RECHECK_GROWTH_FACTOR times since its dictionary was last checked (or never
 * checked: databases from before this), builds a new one from its entries across its history and
 * compresses a spread of its entries with both. One storing them at least MIN_REPLACEMENT_SAVING
 * smaller, and saving at least minSavedBytes in all, replaces the old (which stays, for the entries
 * still using it, until compaction rewrites them), those saving the most bytes first, while ids
 * are left beyond the ones kept for new events.
 * @param {Map<string, number>} eventCounts  each event's entries (those with enough for a dictionary)
 * @param {Record<string, number>} checkedCounts  updated in place
 * @param {number} minSavedBytes
 * @returns {number} how many were replaced
 */
function replaceOutgrownDictionaries(database, codec, eventCounts, checkedCounts, minSavedBytes) {
  const replacements = [];
  for (const [event, dictionaryId] of codec.eventDictionaries()) {
    const entryCount = eventCounts.get(event) ?? 0;
    const checkedCount = checkedCounts[event];
    if (checkedCount !== undefined && entryCount < checkedCount * RECHECK_GROWTH_FACTOR) continue;
    checkedCounts[event] = entryCount;
    const dictionary = eventDictionaryFrom(sampleEventTexts(database, codec, event, EVENT_SAMPLE_COUNT));
    const currentDictionary = codec.getDictionary(dictionaryId);
    // Tested only on lines in neither dictionary: a line a dictionary holds compresses to almost
    // nothing with it, and the picks can land on the same entries (an event spread thinly over
    // the ids is picked where it next appears), which made a new dictionary look 46% better than
    // the old for Music when it was 0.6%.
    const testTexts = sampleEventTexts(database, codec, event, REPLACEMENT_TEST_COUNT, 0.5)
      .filter((text) => !dictionary.includes(text) && !currentDictionary.includes(text));
    if (testTexts.length === 0) continue;
    const currentBytes = compressedSize(testTexts, currentDictionary);
    const newBytes = compressedSize(testTexts, dictionary);
    const savedBytes = ((currentBytes - newBytes) / testTexts.length) * entryCount;
    if (newBytes > currentBytes * (1 - MIN_REPLACEMENT_SAVING) || savedBytes < minSavedBytes) continue;
    replacements.push({ event, dictionary, currentBytes, newBytes, savedBytes });
  }

  let replacedCount = 0;
  for (const replacement of replacements.sort((first, second) => second.savedBytes - first.savedBytes)) {
    if (codec.newestDictionaryId >= MAX_DICTIONARY_ID - IDS_KEPT_FOR_NEW_EVENTS) {
      logger.debug(`No dictionary ids left for replacements; ${replacements.length - replacedCount} events keep theirs.`);
      break;
    }
    storeDictionary(database, codec, replacement.dictionary, replacement.event);
    replacedCount += 1;
    logger.debug(`New journal entry dictionary for ${replacement.event}: ${Math.round(100 * (1 - replacement.newBytes / replacement.currentBytes))}% smaller (about ${Math.round(replacement.savedBytes / 1024)} KB)`);
  }
  return replacedCount;
}

function readCheckedCounts(database) {
  try {
    const counts = JSON.parse(readStorageState(database, CHECKED_COUNTS_KEY) ?? '{}');
    return counts && typeof counts === 'object' ? counts : {};
  } catch {
    return {};
  }
}

/** The bytes a set of lines take deflated with a dictionary, as entries store them. */
function compressedSize(texts, dictionary) {
  return texts.reduce((total, text) => total + deflateRawSync(Buffer.from(text, 'utf8'), { level: COMPRESSION_LEVEL, dictionary }).length, 0);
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
 * @param {number} [options.minReplacementSavedBytes]
 * @param {number} [options.chunkSize]
 * @param {(progress: { checkedCount: number, totalCount: number, compressedCount: number }) => void} [options.onProgress]
 *   called after each chunk
 * @returns {Promise<{ compressedCount: number, keptCount: number }>}
 */
export async function compactJournalEntries(database, { minTrainingEntryCount, minEventEntryCount, maxEventDictionaries, minReplacementSavedBytes, chunkSize = COMPACTION_CHUNK_SIZE, onProgress } = {}) {
  const codec = getEntryCodec(database);
  const result = { compressedCount: 0, keptCount: 0 };
  buildDueDictionaries(database, { minTrainingEntryCount, minEventEntryCount, maxEventDictionaries, minReplacementSavedBytes });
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
 * Builds the shared dictionary from a spread of stored entries (sharedDictionaryFrom).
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
  storeDictionary(database, codec, sharedDictionaryFrom(samplesByEvent), null);
  return true;
}

/**
 * The shared dictionary from samples of each event type: a mid-sized example of each, with the
 * event types taking the most space last (deflate finds the nearest matches cheapest).
 * @param {Map<string, { texts: string[], byteCount: number }>} samplesByEvent
 */
function sharedDictionaryFrom(samplesByEvent) {
  const dictionaryText = [...samplesByEvent.values()]
    .filter((samples) => samples.texts.length > 0)
    .sort((first, second) => first.byteCount - second.byteCount)
    .map((samples) => samples.texts[samples.texts.length >> 1].slice(0, MAX_SAMPLE_BYTES))
    .join('');
  return Buffer.from(dictionaryText, 'utf8').subarray(-DICTIONARY_BYTES);
}

/** An event's dictionary from its sampled lines, oldest first (so the newest are nearest). */
function eventDictionaryFrom(texts) {
  return Buffer.from(texts.join(''), 'utf8').subarray(-DICTIONARY_BYTES);
}

/** Stores a dictionary (event null: the shared one) and has the codec use it. */
function storeDictionary(database, codec, dictionary, event) {
  database.prepare('INSERT INTO entry_dictionaries (dictionary, event, created_at) VALUES (?, ?, ?)').run(dictionary, event, new Date().toISOString());
  codec.loadDictionaries();
  logger.debug(`Built journal entry dictionary ${codec.newestDictionaryId}${event ? ` for ${event}` : ''} (${dictionary.length} bytes)`);
}

/**
 * Builds an event type's own dictionary from its entries, spread from its first to its last (the
 * game changes what it writes over the years), newest last.
 * @returns {boolean} whether it was built
 */
function buildEventDictionary(database, codec, event) {
  const texts = sampleEventTexts(database, codec, event, EVENT_SAMPLE_COUNT);
  if (texts.length === 0) return false;
  storeDictionary(database, codec, eventDictionaryFrom(texts), event);
  return true;
}

/**
 * Up to count of an event's stored lines, spread evenly from its first entry to its last, oldest
 * first. offsetFraction moves each pick part of the way to the next (0.5: halfway between the
 * picks made without it).
 */
function sampleEventTexts(database, codec, event, count, offsetFraction = 0) {
  // Two queries, as SQLite only reads MIN or MAX straight off the index one at a time.
  const firstId = database.prepare('SELECT id FROM journal_entries WHERE event = ? ORDER BY id LIMIT 1').get(event)?.id;
  const lastId = database.prepare('SELECT id FROM journal_entries WHERE event = ? ORDER BY id DESC LIMIT 1').get(event)?.id;
  if (firstId === undefined) return [];
  const selectSample = database.prepare('SELECT id, data FROM journal_entries WHERE event = ? AND id >= ? ORDER BY id LIMIT 1');
  const step = Math.max(1, Math.floor((lastId - firstId) / count));
  const texts = [];
  for (let nextId = firstId + Math.floor(step * offsetFraction); nextId <= lastId && texts.length < count;) {
    const sample = selectSample.get(event, nextId);
    if (!sample) break;
    texts.push(codec.decode(sample.data));
    nextId = Math.max(nextId + step, sample.id + 1);
  }
  return texts;
}

/**
 * Notes that much of the database was rewritten or removed, so the file is shrunk (vacuumIfDue)
 * on the next start even if the free space left is below its share.
 * @param {import('node:sqlite').DatabaseSync} database
 */
export function markVacuumDue(database) {
  writeStorageState(database, VACUUM_DUE_KEY, 1);
}

/** Dropping or deleting that frees this much makes the file worth shrinking on the next start. */
const VACUUM_AFTER_FREED_BYTES = 50 * 1024 * 1024;

/**
 * Runs something that drops or deletes data, and when it freed much of the file (a large module's
 * tables dropped, a first prune of old carrier snapshots), marks the file to be shrunk on the next
 * start (markVacuumDue): what's built or saved again is usually smaller or the same, and SQLite never
 * gives the space back by itself. Returns what the change returned.
 * @template T
 * @param {import('node:sqlite').DatabaseSync} database
 * @param {() => T} change
 * @returns {T}
 */
export function markVacuumDueIfFreed(database, change) {
  const freePageCount = () => database.prepare('PRAGMA freelist_count').get().freelist_count;
  const freePagesBefore = freePageCount();
  const result = change();
  const { page_size: pageSize } = database.prepare('PRAGMA page_size').get();
  if ((freePageCount() - freePagesBefore) * pageSize >= VACUUM_AFTER_FREED_BYTES) markVacuumDue(database);
  return result;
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
 * Nothing else runs while it does (a minute or two for a database of several gigabytes), not even
 * the web server: the tray icon (its own process) says so meanwhile (app.mjs).
 * @param {import('node:sqlite').DatabaseSync} database
 * @returns {boolean} whether the file was rewritten
 */
export function vacuumIfDue(database, { minFreeBytes = 50 * 1024 * 1024, minFreeShare = 0.25 } = {}) {
  if (!isStartupVacuumDue(database, { minFreeBytes, minFreeShare })) return false;
  const { error } = shrinkDatabaseFile(database);
  if (error) logger.warn(`Couldn't shrink the database file (${error}); it's unchanged and will be tried again next start.`);
  return !error;
}

/**
 * Whether vacuumIfDue would rewrite the file: so the tray icon can say so before it starts, as
 * nothing can be said while it runs.
 * @param {import('node:sqlite').DatabaseSync} database
 */
export function isStartupVacuumDue(database, { minFreeBytes = 50 * 1024 * 1024, minFreeShare = 0.25 } = {}) {
  const pageSize = database.prepare('PRAGMA page_size').get().page_size;
  const pageCount = database.prepare('PRAGMA page_count').get().page_count;
  const freePageCount = database.prepare('PRAGMA freelist_count').get().freelist_count;
  const hasMuchFreeSpace = freePageCount * pageSize >= minFreeBytes && freePageCount >= pageCount * minFreeShare;
  return readStorageState(database, VACUUM_DUE_KEY) === '1' || hasMuchFreeSpace;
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
