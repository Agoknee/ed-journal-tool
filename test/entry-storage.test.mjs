import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { openDatabase } from '../src/database/database.mjs';
import { getDatabaseStats } from '../src/database/database-maintenance.mjs';
import { compactJournalEntries, getEntryCodec, isStartupVacuumDue, vacuumIfDue } from '../src/database/entry-compression.mjs';
import { coreSchemaSql } from '../src/database/schema.mjs';
import { createJournalRoutes } from '../src/server/routes/journal-routes.mjs';
import { createSqlRoutes } from '../src/server/routes/sql-routes.mjs';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

// The SQL tool's query process runs the app's entry script.
const APP_ENTRY_SCRIPT = fileURLToPath(new URL('../src/index.mjs', import.meta.url));

/** A varied play session, including text that only round-trips if stored byte for byte. */
function playSession(at, count) {
  const events = [...sessionStart({ credits: 50_000, at })];
  for (let index = 0; index < count; index += 1) {
    events.push(event('Bounty', { Target: 'pirate', TotalReward: 1000 + index, VictimFaction: 'Ünïcødé Brothers 🚀' }, at));
    events.push(event('ReceiveText', { From: 'CMDR Zoë', Message: `o7 «${index}» 日本語`, Channel: 'local' }, at));
    events.push(event('MarketSell', { MarketID: 1, Type: 'gold', Count: 2, SellPrice: 500, TotalSale: 1000, AvgPricePaid: 400 }, at));
  }
  events.push(event('Shutdown', {}, at));
  return events;
}

async function serve(fixture) {
  const app = express();
  app.use(express.json());
  app.use('/api', createJournalRoutes(fixture.database));
  const sqlRoutes = createSqlRoutes({ databasePath: fixture.databasePath, database: fixture.database, entryScript: APP_ENTRY_SCRIPT });
  app.use('/api/sql', sqlRoutes);
  const server = await new Promise((resolve) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    get: async (apiPath) => (await fetch(base + apiPath)).json(),
    sql: async (query) => (await fetch(`${base}/api/sql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query }) })).json(),
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      await sqlRoutes.closeDatabase();
    },
  };
}

function withoutTiming({ elapsedMs: _elapsedMs, ...result }) {
  return result;
}

/** Everything a user can see that comes from stored entries. */
async function captureViews(fixture, api) {
  const commanderId = fixture.commanderId();
  const stats = {};
  for (const statPath of ['credits', 'commodities/trades', 'commodities/totals', 'combat/status', 'chat/messages', 'chat/totals', 'commanders']) {
    const { status, body } = await fixture.get(`/api/stats/${statPath}?commander=${commanderId}`);
    assert.equal(status, 200, statPath);
    stats[statPath] = body;
  }
  const fileIds = fixture.database.prepare('SELECT id FROM journal_files ORDER BY id').all().map((row) => row.id);
  const entries = [];
  for (const fileId of fileIds) entries.push(await api.get(`/api/journals/${fileId}/entries?limit=1000&order=asc`));
  return {
    stats,
    entries,
    summary: (await api.get(`/api/journals/summary?commander=${commanderId}`)).topEvents,
    allSummary: (await api.get('/api/journals/summary')).topEvents,
    sql: withoutTiming(await api.sql("SELECT COUNT(*) AS bounties, SUM(json_extract(data, '$.TotalReward')) AS reward, MAX(data) AS last FROM journal_entries WHERE event = 'Bounty'")),
  };
}

/** Each stored entry, decoded, next to the exact line in its journal file. */
function assertEntriesMatchFiles(fixture) {
  const codec = getEntryCodec(fixture.database);
  const files = fixture.database.prepare('SELECT id, file_name FROM journal_files').all();
  let checkedCount = 0;
  for (const file of files) {
    const lines = readFileSync(path.join(fixture.journalDirectory, file.file_name), 'utf8').split('\r\n');
    for (const entry of fixture.database.prepare('SELECT line_number, data FROM journal_entries WHERE journal_file_id = ?').all(file.id)) {
      assert.equal(codec.decode(entry.data), lines[entry.line_number - 1]);
      checkedCount += 1;
    }
  }
  return checkedCount;
}

test('entry codec: lossless with and without a dictionary, and never changes text it can’t store exactly', async () => {
  const fixture = await createFixture();
  try {
    const codec = getEntryCodec(fixture.database);
    const line = JSON.stringify(event('ReceiveText', { Message: 'Zoë 🚀 日本語' }));
    const plain = codec.encode(line);
    assert.equal(plain[0], 0);
    assert.equal(codec.decode(plain), line);
    assert.equal(codec.decode(line), line, 'old uncompressed entries read as they are');
    const broken = '{"Message":"\uD800"}';
    assert.equal(codec.encode(broken), broken);
  } finally {
    await fixture.close();
  }
});

test('compacting entries keeps every stored line, stat and query result exactly the same', async () => {
  const fixture = await createFixture();
  const api = await serve(fixture);
  try {
    fixture.writeJournal(playSession('2026-01-01T00:00:00Z', 150));
    fixture.writeJournal(playSession('2026-01-02T00:00:00Z', 150));
    await fixture.build();
    const before = await captureViews(fixture, api);
    assert.equal(before.sql.rows[0][0], 300);
    assert.equal(before.summary.find((row) => row.event === 'Bounty').entry_count, 300);

    // In chunks of 100, so progress is reported along the way.
    const progress = [];
    const result = await compactJournalEntries(fixture.database, { minTrainingEntryCount: 1, chunkSize: 100, onProgress: (update) => progress.push(update) });
    const entryCount = fixture.database.prepare('SELECT COUNT(*) AS entryCount FROM journal_entries').get().entryCount;
    assert.equal(result.compressedCount, entryCount);
    assert.ok(progress.length >= 3, `${progress.length} progress updates`);
    assert.ok(progress.every((update, index) => index === 0 || update.checkedCount > progress[index - 1].checkedCount), 'progress only goes up');
    assert.deepEqual(progress.at(-1), { checkedCount: progress.at(-1).totalCount, totalCount: progress.at(-1).totalCount, compressedCount: entryCount });
    assert.equal(result.keptCount, 0);
    const storedKinds = fixture.database.prepare('SELECT typeof(data) AS kind, unicode(data) AS dictionaryId, COUNT(*) AS entryCount FROM journal_entries GROUP BY 1, 2').all();
    assert.deepEqual(storedKinds.map((row) => ({ ...row })), [{ kind: 'blob', dictionaryId: 1, entryCount }]);
    assert.equal(assertEntriesMatchFiles(fixture), entryCount);

    // Rebuilding every stat from the compressed entries gives the same results.
    fixture.statsEngine.resetAllModules();
    await fixture.statsEngine.processNewEntries();
    assert.deepEqual(await captureViews(fixture, api), before);

    // Running again has nothing to do; new entries use the dictionary straight away.
    assert.deepEqual(await compactJournalEntries(fixture.database, { minTrainingEntryCount: 1 }), { compressedCount: 0, keptCount: 0 });
    fixture.writeJournal(playSession('2026-01-03T00:00:00Z', 5));
    await fixture.build();
    assert.equal(fixture.database.prepare('SELECT COUNT(*) AS n FROM journal_entries WHERE typeof(data) != \'blob\' OR unicode(data) != 1').get().n, 0);
    assertEntriesMatchFiles(fixture);
    assert.equal((await api.get('/api/journals/summary')).topEvents.find((row) => row.event === 'Bounty').entry_count, 305);

    // Reprocessing a file replaces its event counts rather than adding to them.
    fixture.ingester.resetFile(1);
    await fixture.build();
    assert.equal((await api.get('/api/journals/summary')).topEvents.find((row) => row.event === 'Bounty').entry_count, 305);
  } finally {
    await api.close();
    await fixture.close();
  }
});

/** Each stored entry's dictionary id next to the one its event should have, as rows of mismatches. */
function entriesNotOnTheirDictionary(fixture) {
  const codec = getEntryCodec(fixture.database);
  return fixture.database.prepare('SELECT id, event, data FROM journal_entries').all()
    .filter((entry) => typeof entry.data === 'string' || entry.data[0] !== codec.dictionaryIdFor(entry.event));
}

test('per-event dictionaries: each busy event gets its own, entries read back exactly and are smaller, and stats are unchanged', async () => {
  const fixture = await createFixture();
  const api = await serve(fixture);
  try {
    fixture.writeJournal(playSession('2026-01-01T00:00:00Z', 150));
    fixture.writeJournal(playSession('2026-01-02T00:00:00Z', 150));
    await fixture.build();
    const before = await captureViews(fixture, api);

    await compactJournalEntries(fixture.database, { minTrainingEntryCount: 1, minEventEntryCount: 100 });
    const dictionaries = fixture.database.prepare('SELECT id, event FROM entry_dictionaries ORDER BY id').all().map((row) => ({ ...row }));
    assert.deepEqual(dictionaries, [
      { id: 1, event: null },
      // 300 entries each (most first; level, so by name).
      { id: 2, event: 'Bounty' },
      { id: 3, event: 'MarketSell' },
      { id: 4, event: 'ReceiveText' },
    ]);
    assert.deepEqual(entriesNotOnTheirDictionary(fixture), []);
    const codec = getEntryCodec(fixture.database);
    assert.equal(codec.dictionaryIdFor('Fileheader'), 1, 'events with few entries use the shared one');
    assert.equal(assertEntriesMatchFiles(fixture), fixture.database.prepare('SELECT COUNT(*) AS n FROM journal_entries').get().n);

    // Smaller than with the shared dictionary alone.
    const bounties = fixture.database.prepare("SELECT data FROM journal_entries WHERE event = 'Bounty'").all();
    const storedBytes = bounties.reduce((total, row) => total + row.data.length, 0);
    const sharedBytes = bounties.reduce((total, row) => total + codec.encode(codec.decode(row.data)).length, 0);
    assert.ok(storedBytes < sharedBytes, `${storedBytes} bytes with Bounty's own dictionary, ${sharedBytes} with the shared one`);

    fixture.statsEngine.resetAllModules();
    await fixture.statsEngine.processNewEntries();
    assert.deepEqual(await captureViews(fixture, api), before);
  } finally {
    await api.close();
    await fixture.close();
  }
});

test('per-event dictionaries: a database compacted with the shared one only rewrites those events, carrying on where it stopped', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal(playSession('2026-01-01T00:00:00Z', 150));
    fixture.writeJournal(playSession('2026-01-02T00:00:00Z', 150));
    await fixture.build();
    await compactJournalEntries(fixture.database, { minTrainingEntryCount: 1 });
    assert.equal(fixture.database.prepare('SELECT COUNT(*) AS n FROM entry_dictionaries').get().n, 1, 'no event has 500 entries');
    // As left by an EDJT from before event dictionaries.
    fixture.database.prepare("DELETE FROM storage_state WHERE key = 'entries_compacted_with_dictionary'").run();
    const untouched = fixture.database.prepare("SELECT id, data FROM journal_entries WHERE event NOT IN ('Bounty', 'MarketSell', 'ReceiveText')").all();

    // Stopped after the first chunk (quitting, say).
    const options = { minTrainingEntryCount: 1, minEventEntryCount: 100, chunkSize: 50 };
    const progress = [];
    await assert.rejects(compactJournalEntries(fixture.database, {
      ...options,
      onProgress: (update) => {
        progress.push(update);
        throw new Error('stopped');
      },
    }), /stopped/);
    assert.deepEqual(progress, [{ checkedCount: 50, totalCount: 900, compressedCount: 50 }], 'only the three events are checked');

    const finished = await compactJournalEntries(fixture.database, options);
    assert.equal(finished.compressedCount, 850);
    assert.deepEqual(entriesNotOnTheirDictionary(fixture), []);
    assertEntriesMatchFiles(fixture);
    const after = new Map(fixture.database.prepare('SELECT id, data FROM journal_entries').all().map((row) => [row.id, row.data]));
    for (const entry of untouched) assert.deepEqual(after.get(entry.id), entry.data, 'other entries are left as they were');
    assert.deepEqual(await compactJournalEntries(fixture.database, options), { compressedCount: 0, keptCount: 0 });
  } finally {
    await fixture.close();
  }
});

test('per-event dictionaries: built while the journals are first read, so later entries are stored with them', async () => {
  const fixture = await createFixture();
  try {
    const thresholds = { minTrainingEntryCount: 100, minEventEntryCount: 100 };
    fixture.ingester.dictionarySettings = { ...thresholds, checkEveryEntries: 100 };
    fixture.writeJournal(playSession('2026-01-01T00:00:00Z', 60));
    fixture.writeJournal(playSession('2026-01-02T00:00:00Z', 60));
    fixture.writeJournal(playSession('2026-01-03T00:00:00Z', 60));
    await fixture.build();

    // After the first file: the shared one. After the second: 120 of each busy event, so their own.
    assert.deepEqual(fixture.database.prepare('SELECT event FROM entry_dictionaries ORDER BY id').all().map((row) => row.event), [null, 'Bounty', 'MarketSell', 'ReceiveText']);
    const lastFileId = fixture.database.prepare('SELECT MAX(id) AS id FROM journal_files').get().id;
    const lastFileMismatches = entriesNotOnTheirDictionary(fixture).filter((entry) => fixture.database.prepare('SELECT journal_file_id AS fileId FROM journal_entries WHERE id = ?').get(entry.id).fileId === lastFileId);
    assert.deepEqual(lastFileMismatches, [], 'the third file was stored with them straight away');

    const entryCount = fixture.database.prepare('SELECT COUNT(*) AS n FROM journal_entries').get().n;
    const result = await compactJournalEntries(fixture.database, thresholds);
    assert.ok(result.compressedCount > 0 && result.compressedCount < entryCount * 0.7, `${result.compressedCount} of ${entryCount} rewritten`);
    assert.deepEqual(entriesNotOnTheirDictionary(fixture), []);
    assertEntriesMatchFiles(fixture);
  } finally {
    await fixture.close();
  }
});

/**
 * A session whose ShipLocker lines are written the way the game did in an early or a later era:
 * the later ones share little text with the early ones, as the game's lines change over the years.
 */
function lockerSession(at, count, era) {
  const events = [...sessionStart({ credits: 50_000, at })];
  for (let index = 0; index < count; index += 1) {
    const locker = era === 'early'
      ? { Items: [{ Name: 'healthpack', Name_Localised: 'Medkit', Count: index % 7 }], Components: [], Data: [] }
      : {
        Items: [], Components: [{ Name: 'graphene', Name_Localised: 'Graphene', OwnerID: 0, Count: index % 11 }],
        Consumables: [{ Name: 'energycell', Name_Localised: 'Energy Cell', OwnerID: 0, Count: 3 }, { Name: 'amm_grenade_frag', Name_Localised: 'Frag Grenade', OwnerID: 0, Count: index % 5 }],
        Data: [{ Name: 'topographicalsurveys', Name_Localised: 'Topographical Surveys', OwnerID: 0, MissionID: 900_000 + index, Count: 1 }],
      };
    events.push(event('ShipLocker', locker, at));
    events.push(event('Bounty', { Target: 'pirate', TotalReward: 1000 + index, VictimFaction: 'Brothers' }, at));
  }
  events.push(event('Shutdown', {}, at));
  return events;
}

function dictionaryEvents(fixture) {
  return fixture.database.prepare('SELECT event FROM entry_dictionaries ORDER BY id').all().map((row) => row.event);
}

function storedBytes(fixture, eventName) {
  return fixture.database.prepare('SELECT SUM(length(data)) AS bytes FROM journal_entries WHERE event = ?').get(eventName).bytes;
}

test('dictionaries: a first read builds them from lines across all the journal files, before storing any', async () => {
  const fixture = await createFixture();
  try {
    fixture.ingester.dictionarySettings = { minTrainingEntryCount: 100, minEventEntryCount: 100, checkEveryEntries: 100, sampleFileCount: 6 };
    fixture.writeJournal(lockerSession('2026-01-01T00:00:00Z', 60, 'early'));
    for (let day = 2; day <= 12; day += 1) fixture.writeJournal(lockerSession(`2026-01-${String(day).padStart(2, '0')}T00:00:00Z`, 60, 'later'));
    await fixture.build();

    assert.deepEqual(dictionaryEvents(fixture), [null, 'Bounty', 'ShipLocker']);
    // Built before anything was stored: every entry already has its event's dictionary.
    assert.deepEqual(entriesNotOnTheirDictionary(fixture), []);
    assert.deepEqual(await compactJournalEntries(fixture.database, { minTrainingEntryCount: 100, minEventEntryCount: 100 }), { compressedCount: 0, keptCount: 0 });
    assertEntriesMatchFiles(fixture);
    // Counted from the 6 files read, for 12: 360 of each, so 720 (later checks start from there).
    const checkedCounts = JSON.parse(fixture.database.prepare("SELECT value FROM storage_state WHERE key = 'dictionary_checked_counts'").get().value);
    assert.deepEqual(checkedCounts, { Bounty: 720, ShipLocker: 720 });

    // A database that has dictionaries already doesn't get them again.
    fixture.writeJournal(lockerSession('2026-01-13T00:00:00Z', 60, 'later'));
    await fixture.build();
    assert.deepEqual(dictionaryEvents(fixture), [null, 'Bounty', 'ShipLocker']);
  } finally {
    await fixture.close();
  }
});

test('dictionaries: one built from an event’s oldest entries is replaced once it has grown and a new one stores it much smaller', async () => {
  const fixture = await createFixture();
  try {
    // Without sampling the files first, as before this: ShipLocker's dictionary comes from its early
    // lines. Test-sized entries save far less than the minimum, so that's off.
    const thresholds = { minTrainingEntryCount: 100, minEventEntryCount: 100, minReplacementSavedBytes: 0 };
    fixture.ingester.dictionarySettings = { ...thresholds, checkEveryEntries: 100 };
    fixture.writeJournal(lockerSession('2026-01-01T00:00:00Z', 120, 'early'));
    await fixture.build();
    assert.deepEqual(dictionaryEvents(fixture), [null, 'Bounty', 'ShipLocker']);

    // Ten times as many, in the later form.
    fixture.ingester.dictionarySettings = { ...thresholds, checkEveryEntries: Infinity };
    for (let day = 2; day <= 9; day += 1) fixture.writeJournal(lockerSession(`2026-01-0${day}T00:00:00Z`, 150, 'later'));
    await fixture.build();
    const bytesBefore = storedBytes(fixture, 'ShipLocker');

    const result = await compactJournalEntries(fixture.database, thresholds);
    const dictionaries = fixture.database.prepare("SELECT id FROM entry_dictionaries WHERE event = 'ShipLocker' ORDER BY id").all().map((row) => row.id);
    assert.equal(dictionaries.length, 2, 'ShipLocker has a new one');
    assert.equal(getEntryCodec(fixture.database).dictionaryIdFor('ShipLocker'), dictionaries[1], 'and uses it');
    assert.ok(result.compressedCount >= 1320, `${result.compressedCount} rewritten`);
    assert.deepEqual(entriesNotOnTheirDictionary(fixture), []);
    assertEntriesMatchFiles(fixture);
    const bytesAfter = storedBytes(fixture, 'ShipLocker');
    assert.ok(bytesAfter < bytesBefore * 0.8, `ShipLocker ${bytesBefore} -> ${bytesAfter} bytes`);

    // Checked again only after growing that much again.
    const dictionaryCount = dictionaryEvents(fixture).length;
    assert.deepEqual(await compactJournalEntries(fixture.database, thresholds), { compressedCount: 0, keptCount: 0 });
    assert.equal(dictionaryEvents(fixture).length, dictionaryCount);
  } finally {
    await fixture.close();
  }
});

test('dictionaries: replacements leave the last ids for new event types', async () => {
  const fixture = await createFixture();
  try {
    const thresholds = { minTrainingEntryCount: 100, minEventEntryCount: 100, minReplacementSavedBytes: 0 };
    fixture.ingester.dictionarySettings = { ...thresholds, checkEveryEntries: 100 };
    fixture.writeJournal(lockerSession('2026-01-01T00:00:00Z', 120, 'early'));
    await fixture.build();
    fixture.ingester.dictionarySettings = { ...thresholds, checkEveryEntries: Infinity };
    for (let day = 2; day <= 9; day += 1) fixture.writeJournal(lockerSession(`2026-01-0${day}T00:00:00Z`, 150, 'later'));
    await fixture.build();
    // Ids used up to 235, by events with no entries (255 is the last; 20 are kept).
    const insertDictionary = fixture.database.prepare("INSERT INTO entry_dictionaries (dictionary, event, created_at) VALUES (x'00', ?, '2026-01-01T00:00:00Z')");
    while (fixture.database.prepare('SELECT MAX(id) AS id FROM entry_dictionaries').get().id < 235) insertDictionary.run(`Unseen${fixture.database.prepare('SELECT MAX(id) AS id FROM entry_dictionaries').get().id}`);
    getEntryCodec(fixture.database).loadDictionaries();

    await compactJournalEntries(fixture.database, thresholds);
    assert.equal(fixture.database.prepare("SELECT COUNT(*) AS n FROM entry_dictionaries WHERE event = 'ShipLocker'").get().n, 1, 'not replaced');
    assert.equal(fixture.database.prepare('SELECT MAX(id) AS id FROM entry_dictionaries').get().id, 235);
    assertEntriesMatchFiles(fixture);
  } finally {
    await fixture.close();
  }
});

test('dictionaries: a thinly spread event isn’t replaced for compressing lines its new dictionary holds', async () => {
  const fixture = await createFixture();
  try {
    const thresholds = { minTrainingEntryCount: 100, minEventEntryCount: 100, minReplacementSavedBytes: 0 };
    // Short Music lines, the same few tracks throughout, one among every ten entries: the check's
    // test picks used to land on the entries the new dictionary was built from, so it looked far
    // better than the old one, built from the first file's.
    const tracks = ['NoTrack', 'Supercruise', 'Starport', 'GalaxyMap', 'SystemMap', 'Exploration'];
    const musicSession = (hour) => {
      const at = `2026-01-01T${String(hour).padStart(2, '0')}:00:00Z`;
      const events = [...sessionStart({ credits: 50_000, at })];
      for (let index = 0; index < 1500; index += 1) {
        if (index % 10 === 0) events.push(event('Music', { MusicTrack: tracks[(index / 10) % tracks.length] }, at));
        else events.push(event('Bounty', { Target: 'pirate', TotalReward: 1000, VictimFaction: 'Brothers' }, at));
      }
      return events;
    };
    fixture.ingester.dictionarySettings = { ...thresholds, checkEveryEntries: 100, sampleFileCount: 0 };
    fixture.writeJournal(musicSession(1));
    await fixture.build();
    assert.ok(dictionaryEvents(fixture).includes('Music'));
    fixture.ingester.dictionarySettings = { ...thresholds, checkEveryEntries: Infinity, sampleFileCount: 0 };
    for (let hour = 2; hour <= 6; hour += 1) fixture.writeJournal(musicSession(hour));
    await fixture.build();
    const dictionaryCount = dictionaryEvents(fixture).length;

    await compactJournalEntries(fixture.database, thresholds);
    assert.equal(dictionaryEvents(fixture).length, dictionaryCount, 'nothing replaced');
  } finally {
    await fixture.close();
  }
});

test('dictionaries: a database from before the checks has each checked once, and a good dictionary is kept', async () => {
  const fixture = await createFixture();
  try {
    const thresholds = { minTrainingEntryCount: 100, minEventEntryCount: 100, minReplacementSavedBytes: 0 };
    fixture.ingester.dictionarySettings = { ...thresholds, checkEveryEntries: Infinity, sampleFileCount: 0 };
    for (let day = 1; day <= 4; day += 1) fixture.writeJournal(lockerSession(`2026-01-0${day}T00:00:00Z`, 100, 'later'));
    await fixture.build();
    await compactJournalEntries(fixture.database, thresholds);
    assert.deepEqual(dictionaryEvents(fixture), [null, 'Bounty', 'ShipLocker']);

    // As left by an EDJT from before the checks: none recorded, so each is checked; the same lines
    // throughout, so neither is replaced.
    fixture.database.prepare("DELETE FROM storage_state WHERE key = 'dictionary_checked_counts'").run();
    assert.deepEqual(await compactJournalEntries(fixture.database, thresholds), { compressedCount: 0, keptCount: 0 });
    assert.deepEqual(dictionaryEvents(fixture), [null, 'Bounty', 'ShipLocker']);
    const checkedCounts = JSON.parse(fixture.database.prepare("SELECT value FROM storage_state WHERE key = 'dictionary_checked_counts'").get().value);
    assert.deepEqual(checkedCounts, { Bounty: 400, ShipLocker: 400 });
  } finally {
    await fixture.close();
  }
});

test('per-event dictionaries: no more are built than the limit', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal(playSession('2026-01-01T00:00:00Z', 150));
    await fixture.build();
    await compactJournalEntries(fixture.database, { minTrainingEntryCount: 1, minEventEntryCount: 100, maxEventDictionaries: 2 });
    assert.deepEqual(fixture.database.prepare('SELECT event FROM entry_dictionaries ORDER BY id').all().map((row) => row.event), [null, 'Bounty', 'MarketSell']);
    assert.deepEqual(entriesNotOnTheirDictionary(fixture), []);
    assertEntriesMatchFiles(fixture);
  } finally {
    await fixture.close();
  }
});

test('an older database is migrated: event counts replace the index, entries are compressed and the file shrinks', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'edjt-compress-'));
  const databasePath = path.join(directory, 'old.db');
  let database = null;
  try {
    const old = new DatabaseSync(databasePath);
    old.exec(coreSchemaSql
      .replace('data             BLOB NOT NULL', 'data             TEXT NOT NULL')
      .replace(/CREATE TABLE IF NOT EXISTS (entry_dictionaries|journal_file_events|storage_state) \([\s\S]*?\)( WITHOUT ROWID)?;/g, ''));
    old.exec('CREATE INDEX idx_journal_entries_commander_time ON journal_entries(commander_id, timestamp);');
    old.exec("INSERT INTO commanders (id, commander_key, name) VALUES (1, 'F1', 'TESTER'); INSERT INTO journal_files (id, file_name, sort_key, commander_id) VALUES (1, 'a', 'a', 1), (2, 'b', 'b', 1);");
    const insert = old.prepare('INSERT INTO journal_entries (journal_file_id, commander_id, line_number, timestamp, event, data) VALUES (?, 1, ?, ?, ?, ?)');
    const originals = new Map();
    old.exec('BEGIN');
    for (let index = 1; index <= 30_000; index += 1) {
      const entry = event(index % 3 ? 'Music' : 'Bounty', { MusicTrack: `Track ${index % 7}`, TotalReward: index, Text: 'Zoë 🚀' });
      const text = JSON.stringify(entry);
      insert.run(index % 2 ? 1 : 2, index, entry.timestamp, entry.event, text);
      originals.set(index, text);
    }
    old.exec('COMMIT');
    old.close();

    database = openDatabase(databasePath);
    assert.equal(database.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name = 'idx_journal_entries_commander_time'").get().n, 0);
    const counts = database.prepare('SELECT journal_file_id, event, entry_count FROM journal_file_events ORDER BY 1, 2').all().map((row) => ({ ...row }));
    assert.deepEqual(counts, [
      { journal_file_id: 1, event: 'Bounty', entry_count: 5000 },
      { journal_file_id: 1, event: 'Music', entry_count: 10000 },
      { journal_file_id: 2, event: 'Bounty', entry_count: 5000 },
      { journal_file_id: 2, event: 'Music', entry_count: 10000 },
    ]);

    const result = await compactJournalEntries(database);
    assert.equal(result.compressedCount, 30_000);
    const codec = getEntryCodec(database);
    for (const row of database.prepare('SELECT id, data FROM journal_entries').all()) {
      assert.equal(typeof row.data, 'object');
      assert.equal(codec.decode(row.data), originals.get(row.id));
    }
    const sizeBefore = database.prepare('PRAGMA page_count').get().page_count;
    // Shown on the Settings page, which offers shrinking it now: compressing leaves half-empty pages, not free ones.
    assert.equal(getDatabaseStats(database, databasePath).isShrinkDue, true);
    // Asked first at startup, so the tray icon can say so before it starts.
    assert.equal(isStartupVacuumDue(database), true);
    assert.equal(vacuumIfDue(database), true);
    assert.equal(getDatabaseStats(database, databasePath).isShrinkDue, false);
    assert.equal(isStartupVacuumDue(database), false);
    assert.equal(vacuumIfDue(database), false);
    assert.ok(database.prepare('PRAGMA page_count').get().page_count < sizeBefore / 2);
    for (const row of database.prepare('SELECT id, data FROM journal_entries').all()) assert.equal(codec.decode(row.data), originals.get(row.id));
  } finally {
    database?.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
