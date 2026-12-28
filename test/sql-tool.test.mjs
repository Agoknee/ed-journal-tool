import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createSqlRoutes } from '../src/server/routes/sql-routes.mjs';
import { createFixture, sessionStart } from './helpers/journal-fixture.mjs';

const APP_ENTRY_SCRIPT = fileURLToPath(new URL('../src/index.mjs', import.meta.url));
// Never ends, inside one step of SQLite's (COUNT reads every row before answering).
const ENDLESS_QUERY = 'WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers) SELECT COUNT(*) FROM numbers';

test('SQL tool: queries run in their own process; one that runs too long is stopped, and the server keeps answering', async () => {
  const fixture = await createFixture();
  const app = express();
  app.use(express.json());
  const sqlRoutes = createSqlRoutes({ databasePath: fixture.databasePath, database: fixture.database, entryScript: APP_ENTRY_SCRIPT, timeLimitMs: 2000 });
  app.use('/api/sql', sqlRoutes);
  app.get('/api/ping', (request, response) => response.json({ ok: true }));
  const server = await new Promise((resolve) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const sql = async (query) => {
    const response = await fetch(`${base}/api/sql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query }) });
    return { status: response.status, body: await response.json() };
  };
  try {
    fixture.writeJournal(sessionStart());
    await fixture.build();

    const first = await sql('SELECT name FROM commanders');
    assert.equal(first.status, 200);
    assert.deepEqual(first.body.rows, [['TESTER']]);
    assert.equal((await sql('SELEC nonsense')).status, 400, 'a bad query is the query\'s fault');
    assert.equal((await sql('DELETE FROM commanders')).status, 400, 'read-only');

    const endless = sql(ENDLESS_QUERY);
    // Wait until it's under way, then: the server answers meanwhile, and a second query waits its turn.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const startedAt = Date.now();
    assert.deepEqual(await (await fetch(`${base}/api/ping`)).json(), { ok: true });
    assert.ok(Date.now() - startedAt < 1000, 'not frozen by the query');
    const meanwhile = await sql('SELECT 1');
    assert.equal(meanwhile.status, 409);

    const stopped = await endless;
    assert.equal(stopped.status, 400);
    assert.match(stopped.body.error, /stopped after 2 seconds/);

    // The next query starts a new process.
    const after = await sql('SELECT COUNT(*) AS commanders FROM commanders');
    assert.equal(after.status, 200);
    assert.deepEqual(after.body.rows, [[1]]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await sqlRoutes.closeDatabase();
    await fixture.close();
  }
});
