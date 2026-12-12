/**
 * The journal monitor watching real folders: the file watcher (chokidar) noticing journals added,
 * changed and removed, and the check on active journals. Nothing else starts the watcher, so these
 * are what a chokidar upgrade is tried against.
 */
import assert from 'node:assert/strict';
import { appendFileSync, closeSync, mkdirSync, openSync, rmSync, writeSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { JournalMonitor } from '../src/journals/journal-monitor.mjs';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

const WAIT_LIMIT_MS = 15_000;
const lines = (events) => events.map((entry) => JSON.stringify(entry)).join('\r\n') + '\r\n';
const jump = (system) => event('FSDJump', { StarSystem: system, SystemAddress: 1, StarPos: [0, 0, 0] });
let journalCounter = 0;
const newJournalName = () => `Journal.2026-02-01T${String(++journalCounter).padStart(6, '0')}.01.log`;

/**
 * A fixture with the monitor watching its folders, as the app starts it (scan, then watch).
 * withPolling: false switches off the check on active journals, so only the watcher can see a change.
 */
async function withMonitor({ folderCount = 1, withPolling = false } = {}, check) {
  const fixture = await createFixture({ folderCount });
  const monitor = new JournalMonitor({ ingester: fixture.ingester, statsEngine: fixture.statsEngine, eventHub: { publish() {} } });
  if (!withPolling) monitor.pollActiveFiles = () => {};
  try {
    await monitor.scanJournalDirectory();
    monitor.start();
    await waitForWatcher(monitor);
    await check({ fixture, monitor });
  } finally {
    await monitor.stop();
    await fixture.close();
  }
}

/** The watcher sets itself up after start() returns; changes before then could be missed. */
async function waitForWatcher(monitor) {
  await new Promise((resolve) => monitor.watcher.once('ready', resolve));
}

/**
 * A folder given to the watcher after it's ready is watched a moment later, and a file written
 * before then counts as one already there (not reported). So probe folders are made in it until
 * the watcher reports one.
 */
async function waitUntilWatching(monitor, folder) {
  const deadline = Date.now() + WAIT_LIMIT_MS;
  for (let probeNumber = 1; Date.now() < deadline; probeNumber += 1) {
    const probe = path.join(folder, `probe-${probeNumber}`);
    const isReported = new Promise((resolve) => {
      const onAddDir = (directoryPath) => {
        if (path.resolve(directoryPath) !== probe) return;
        monitor.watcher.off('addDir', onAddDir);
        resolve(true);
      };
      monitor.watcher.on('addDir', onAddDir);
      setTimeout(() => { monitor.watcher.off('addDir', onAddDir); resolve(false); }, 200);
    });
    mkdirSync(probe);
    if (await isReported) return;
  }
  assert.fail(`The watcher never started watching ${folder}`);
}

/** The journal file as stored, or undefined. */
function storedFile(fixture, fileName) {
  return fixture.database.prepare('SELECT entry_count, is_missing FROM journal_files WHERE file_name = ?').get(fileName);
}

/** Waits for a condition, failing with what's stored if it doesn't come about. */
async function waitUntil(fixture, description, condition) {
  const deadline = Date.now() + WAIT_LIMIT_MS;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const storedFiles = fixture.database.prepare('SELECT directory, file_name, status, status_reason, entry_count, is_missing FROM journal_files').all();
  assert.fail(`Timed out waiting until ${description}. Stored journals: ${JSON.stringify(storedFiles)}`);
}

test('journal watcher: a journal written after starting is read, and so are lines added to it', async () => {
  await withMonitor({}, async ({ fixture }) => {
    const fileName = newJournalName();
    const filePath = path.join(fixture.journalDirectory, fileName);
    writeFileSync(filePath, lines([...sessionStart(), jump('Sol')]));
    await waitUntil(fixture, 'the new journal is read', () => storedFile(fixture, fileName)?.entry_count === 4);

    appendFileSync(filePath, lines([jump('Achenar'), jump('Lave')]));
    await waitUntil(fixture, 'the added lines are read', () => storedFile(fixture, fileName)?.entry_count === 6);
  });
});

test('journal watcher: a journal removed from the folder is marked missing, its entries kept', async () => {
  await withMonitor({}, async ({ fixture }) => {
    const fileName = newJournalName();
    const filePath = path.join(fixture.journalDirectory, fileName);
    writeFileSync(filePath, lines(sessionStart()));
    await waitUntil(fixture, 'the journal is read', () => storedFile(fixture, fileName)?.entry_count === 3);

    rmSync(filePath);
    await waitUntil(fixture, 'it is marked missing', () => storedFile(fixture, fileName)?.is_missing === 1);
    assert.equal(storedFile(fixture, fileName).entry_count, 3);
  });
});

test('journal watcher: other files in the folder, and subfolders, are left alone', async () => {
  await withMonitor({}, async ({ fixture, monitor }) => {
    const seen = [];
    const handleFileEvent = monitor.handleFileEvent.bind(monitor);
    monitor.handleFileEvent = (changeType, filePath) => {
      seen.push(path.basename(filePath));
      handleFileEvent(changeType, filePath);
    };
    writeFileSync(path.join(fixture.journalDirectory, 'Status.json'), '{}');
    writeFileSync(path.join(fixture.journalDirectory, 'Market.json'), '{}');
    mkdirSync(path.join(fixture.journalDirectory, 'old'));
    writeFileSync(path.join(fixture.journalDirectory, 'old', newJournalName()), lines(sessionStart()));
    // A journal written last: once it's read, the watcher has had its chance to report the others.
    const fileName = newJournalName();
    writeFileSync(path.join(fixture.journalDirectory, fileName), lines(sessionStart()));
    await waitUntil(fixture, 'the journal is read', () => storedFile(fixture, fileName)?.entry_count === 3);

    assert.deepEqual([...new Set(seen)], [fileName]);
    assert.equal(fixture.database.prepare('SELECT COUNT(*) AS count FROM journal_files').get().count, 1);
  });
});

test('journal watcher: a journal the game keeps open is read by the check on active journals', async () => {
  // Writes through a handle held open may not be reported (Windows delays them until it's closed).
  await withMonitor({ withPolling: true }, async ({ fixture, monitor }) => {
    // Only the check can see the change, whatever the watcher would have reported.
    monitor.watcher.removeAllListeners('change');
    const fileName = newJournalName();
    const handle = openSync(path.join(fixture.journalDirectory, fileName), 'w');
    try {
      writeSync(handle, lines(sessionStart()));
      await waitUntil(fixture, 'the journal is read', () => storedFile(fixture, fileName)?.entry_count === 3);
      writeSync(handle, lines([jump('Sol')]));
      await waitUntil(fixture, 'the line written through the open handle is read', () => storedFile(fixture, fileName)?.entry_count === 4);
    } finally {
      closeSync(handle);
    }
  });
});

test('journal watcher: a folder added after starting is watched too', async () => {
  await withMonitor({ folderCount: 2 }, async ({ fixture, monitor }) => {
    // Start with only the first folder, as when the game is installed after EDJT started.
    const [firstFolder, laterFolder] = fixture.journalDirectories;
    await monitor.stop();
    fixture.ingester.journalDirectories.splice(1);
    monitor.start();
    await waitForWatcher(monitor);

    assert.deepEqual(await monitor.addDirectories([laterFolder]), [laterFolder]);
    await waitUntilWatching(monitor, laterFolder);
    const fileName = newJournalName();
    writeFileSync(path.join(laterFolder, fileName), lines(sessionStart()));
    await waitUntil(fixture, 'the journal in the added folder is read', () => storedFile(fixture, fileName)?.entry_count === 3);
    assert.ok(fixture.ingester.journalDirectories.includes(firstFolder));
  });
});

test('journal watcher: watching starts again after stopping, as after a database reset', async () => {
  await withMonitor({}, async ({ fixture, monitor }) => {
    await monitor.pauseForReset();
    monitor.resumeAfterReset();
    await monitor.scanJournalDirectory();
    monitor.start();
    await waitForWatcher(monitor);

    const fileName = newJournalName();
    writeFileSync(path.join(fixture.journalDirectory, fileName), lines(sessionStart()));
    await waitUntil(fixture, 'a journal written after restarting is read', () => storedFile(fixture, fileName)?.entry_count === 3);
  });
});

test('journal watcher: a folder that disappears and comes back is watched again once pointed at', async () => {
  // As app.mjs does for a folder found missing and then back (a synced or network folder).
  await withMonitor({}, async ({ fixture, monitor }) => {
    const folder = fixture.journalDirectory;
    rmSync(folder, { recursive: true });
    mkdirSync(folder);
    await monitor.rewatchDirectories([folder]);
    await waitUntilWatching(monitor, folder);

    const fileName = newJournalName();
    writeFileSync(path.join(folder, fileName), lines(sessionStart()));
    await waitUntil(fixture, 'a journal in the folder is read', () => storedFile(fixture, fileName)?.entry_count === 3);
  });
});

test('journal watcher: stopping waits for a journal being read, so the database can be closed after it', async () => {
  // The app closes the database straight after stopping the monitor (and so do these tests).
  await withMonitor({}, async ({ fixture, monitor }) => {
    const processFile = fixture.ingester.processFile.bind(fixture.ingester);
    fixture.ingester.processFile = async (...fileArguments) => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      return processFile(...fileArguments);
    };
    const fileName = newJournalName();
    writeFileSync(path.join(fixture.journalDirectory, fileName), lines(sessionStart()));
    await waitUntil(fixture, 'the journal is being read', () => monitor.isProcessingQueue);

    await monitor.stop();
    assert.equal(monitor.isProcessingQueue, false);
    assert.equal(storedFile(fixture, fileName)?.entry_count, 3, 'the read under way was finished');
  });
});

test('journal watcher: the check for folders notices one made again, and only then', async () => {
  await withMonitor({}, async ({ fixture, monitor }) => {
    // Only the check, not the watcher reporting the folder back (chokidar 6 does).
    monitor.watcher.removeAllListeners('addDir');
    const rewatched = [];
    monitor.rewatchDirectories = async (directories) => { rewatched.push(...directories); };
    await monitor.checkFolders();
    assert.deepEqual(rewatched, [], 'nothing changed');

    rmSync(fixture.journalDirectory, { recursive: true });
    await monitor.checkFolders();
    assert.deepEqual(rewatched, [], 'gone: nothing to watch yet');
    mkdirSync(fixture.journalDirectory);
    await monitor.checkFolders();
    assert.deepEqual(rewatched, [fixture.journalDirectory], 'back');
  });
});

test('journal watcher: a folder deleted and made again between checks is watched again', async () => {
  // Gone for a moment, as a sync tool might do, and back before the once-a-minute check could see
  // it missing. The file watcher may stop watching it (chokidar 5 on Linux, chokidar 6 everywhere),
  // so the check notices it's a new folder.
  await withMonitor({}, async ({ fixture, monitor }) => {
    const folder = fixture.journalDirectory;
    rmSync(folder, { recursive: true });
    await new Promise((resolve) => setTimeout(resolve, 500));
    mkdirSync(folder);
    await monitor.checkFolders();
    await waitUntilWatching(monitor, folder);

    const fileName = newJournalName();
    writeFileSync(path.join(folder, fileName), lines(sessionStart()));
    await waitUntil(fixture, 'a journal in the recreated folder is read', () => storedFile(fixture, fileName)?.entry_count === 3);
  });
});
