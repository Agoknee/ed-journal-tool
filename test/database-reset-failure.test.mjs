import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import os from 'node:os';
import { createDatabaseReset } from '../src/app.mjs';

/**
 * A reset with stand-ins for what it stops and starts, counting each start. The options pick what
 * goes wrong: the stats engine after the tables are emptied, the journal scan, or one start.
 * `done()` lets the scan finish and resolves once everything's been started.
 */
function createResetWithStandIns({ failInitialize = false, failScan = false, failingStart = null } = {}) {
  const database = new DatabaseSync(':memory:');
  database.exec(`
    CREATE TABLE things (id INTEGER PRIMARY KEY); INSERT INTO things DEFAULT VALUES;
    CREATE TABLE storage_state (key TEXT PRIMARY KEY, value TEXT);
  `);
  const starts = {};
  let scanCount = 0;
  // The scan waits for the test, so what's refused while it runs can be checked.
  let finishScan;
  const scanFinished = new Promise((resolve) => { finishScan = resolve; });
  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  const service = (name, extra = {}) => ({
    start() {
      starts[name] = (starts[name] ?? 0) + 1;
      if (name === failingStart) throw new Error(`${name} won't start`);
    },
    async stop() {},
    ...extra,
  });
  const journalMonitor = service('journalMonitor', {
    scanProgress: { isScanning: false },
    async pauseForReset() {},
    resumeAfterReset() {},
    async scanJournalDirectory() {
      scanCount += 1;
      await scanFinished;
      if (failScan) throw new Error('the journal folder is gone');
    },
  });
  const reset = createDatabaseReset({
    database,
    databasePath: path.join(os.tmpdir(), 'edjt-no-such-folder', 'journals.db'),
    statsEngine: {
      runningUpdate: null,
      buildProgress: { isBuilding: false },
      statModules: [],
      initialize() {
        if (failInitialize) throw new Error('the stats tables could not be made');
      },
    },
    journalMonitor,
    statusMonitor: service('statusMonitor', { stop() {}, forgetCommanders() {} }),
    eventHub: { publish: (topic, body) => { if (body?.reason === 'database-reset-done') resolveDone(); } },
    compression: { status: { isCompressing: false }, onProgress() {}, finish() {} },
    reporter: service('reporter'),
    chatRecording: { isRemoving: () => false, async applySetting() {}, startRemoval() {} },
    carrierPolling: service('carrierPolling'),
    snapshotRetention: service('snapshotRetention', { stop() {} }),
  });
  reset.markStarted();
  return { reset, database, starts, done: () => { finishScan(); return done; }, scanCount: () => scanCount };
}

const everyServiceOnce = { journalMonitor: 1, statusMonitor: 1, reporter: 1, carrierPolling: 1, snapshotRetention: 1 };

function quietLogs(t) {
  for (const method of ['error', 'warn', 'info', 'log']) t.mock.method(console, method, () => {});
}

test('database reset: a failure after emptying the tables reads the journals again once and starts everything', async (t) => {
  quietLogs(t);
  const { reset, database, starts, done, scanCount } = createResetWithStandIns({ failInitialize: true });
  await assert.rejects(reset.reset(), /stats tables/);
  assert.equal(reset.busyReason(), 'The database is being reset.', 'a second reset waits for the journals to be read');
  await done();
  assert.equal(database.prepare('SELECT COUNT(*) AS n FROM things').get().n, 0, 'the tables were emptied');
  assert.equal(scanCount(), 1, 'read once, not tried again');
  assert.deepEqual(starts, everyServiceOnce);
  assert.equal(reset.busyReason(), null, 'and another reset can be asked for');
});

test('database reset: if reading the journals fails too, everything is still started, once', async (t) => {
  quietLogs(t);
  const { reset, starts, done, scanCount } = createResetWithStandIns({ failInitialize: true, failScan: true });
  await assert.rejects(reset.reset(), /stats tables/);
  await done();
  assert.equal(scanCount(), 1);
  assert.deepEqual(starts, everyServiceOnce);
  assert.equal(reset.busyReason(), null);
});

test('database reset: one service failing to start doesn\'t keep the rest stopped', async (t) => {
  quietLogs(t);
  const { reset, starts, done } = createResetWithStandIns({ failInitialize: true, failingStart: 'reporter' });
  await assert.rejects(reset.reset());
  await done();
  assert.deepEqual(starts, everyServiceOnce);
  assert.equal(reset.busyReason(), null);
});

test('database reset: when no copy can be kept, nothing is deleted and everything starts again', async (t) => {
  quietLogs(t);
  const { reset, database, starts, done, scanCount } = createResetWithStandIns();
  await assert.rejects(reset.reset({ keepCopy: true }));
  await done();
  assert.equal(database.prepare('SELECT COUNT(*) AS n FROM things').get().n, 1, 'nothing was deleted');
  assert.equal(scanCount(), 1);
  assert.deepEqual(starts, everyServiceOnce);
});

test('database reset: a reset that works starts everything once, after reading the journals', async (t) => {
  quietLogs(t);
  const { reset, starts, done, scanCount } = createResetWithStandIns();
  await reset.reset();
  await done();
  assert.equal(scanCount(), 1);
  assert.deepEqual(starts, everyServiceOnce);
  assert.equal(reset.busyReason(), null);
});
