import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { createJournalRoutes } from '../src/server/routes/journal-routes.mjs';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

test('journals: the last entry is the newest entry read, for the status bar', async () => {
  const fixture = await createFixture();
  const app = express();
  app.use('/api', createJournalRoutes(fixture.database));
  const server = await new Promise((resolve) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
  const getLastEntry = async () => (await fetch(`http://127.0.0.1:${server.address().port}/api/journals/last-entry`)).json();
  try {
    assert.deepEqual(await getLastEntry(), { lastEntryAt: null }, 'no journals yet');
    fixture.writeJournal([...sessionStart({ at: '2026-12-03T05:00:00Z' }), event('Shutdown', {}, '2026-12-03T05:39:54Z')]);
    await fixture.build();
    assert.deepEqual(await getLastEntry(), { lastEntryAt: '2026-12-03T05:39:54Z' });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fixture.close();
  }
});
