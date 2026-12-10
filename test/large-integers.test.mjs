import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { findUnexpectedLargeIntegers } from '../src/journals/large-integers.mjs';
import { createJournalRoutes } from '../src/server/routes/journal-routes.mjs';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

// JSON.rawJSON writes these into test journals digit for digit, as the game does.
const big = (digits) => JSON.rawJSON(digits);

test('large integers: only unexpected fields past 2^53 are found', () => {
  const line = (fields) => JSON.stringify({ timestamp: '2026-12-10T00:00:00Z', event: 'Test', ...fields });
  assert.deepEqual(findUnexpectedLargeIntegers(line({ NewID: big('9007199254740993') })), [{ field: 'NewID', value: '9007199254740993' }]);
  assert.deepEqual(findUnexpectedLargeIntegers(line({ Route: [{ NewID: big('36028797018963967') }] })), [{ field: 'Route[].NewID', value: '36028797018963967' }]);
  assert.deepEqual(findUnexpectedLargeIntegers(line({ Jurisdictions: [{ FactionID: big('180148742006051554') }] })), [], 'FactionID is expected');
  assert.deepEqual(findUnexpectedLargeIntegers(line({ SystemAddress: big('9007199254740993') })), [], 'SystemAddress is handled past 2^53');
  assert.deepEqual(findUnexpectedLargeIntegers(line({ MarketID: big('18446744073709551615') })), [], 'the game\'s "none" is expected anywhere');
  assert.deepEqual(findUnexpectedLargeIntegers(line({ NewID: 2230440974526162 })), [], 'below 2^53');
  assert.deepEqual(findUnexpectedLargeIntegers(line({ NewID: 9007199254740991 })), [], '2^53 - 1 is still exact');
  assert.deepEqual(findUnexpectedLargeIntegers(line({ Name: '123456789012345678901' })), [], 'digits in text are no number');
});

test('large integers: recorded while reading journals, and listed with a link to report them', async () => {
  const fixture = await createFixture();
  const app = express();
  app.use('/api', createJournalRoutes(fixture.database));
  const server = await new Promise((resolve) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
  const get = async (apiPath) => (await fetch(`http://127.0.0.1:${server.address().port}${apiPath}`)).json();
  try {
    assert.deepEqual(await get('/api/journals/large-integers'), { fields: [], reportUrl: null });
    fixture.writeJournal([
      ...sessionStart(),
      event('CommitCrime', { CrimeType: 'assault', Jurisdictions: [{ Type: 'Faction', Name: 'Delta Squadron', FactionID: big('180148742006051554'), Bounty: 5000 }] }, '2026-12-10T00:01:00Z'),
      event('FSDJump', { StarSystem: 'Far Away AA-A a1-600', SystemAddress: big('9007199254740993'), NewID: big('9007199254740993') }, '2026-12-10T00:02:00Z'),
      event('NewThing', { Values: [big('12345678901234567890'), big('12345678901234567891')] }, '2026-12-10T00:03:00Z'),
      event('FSDJump', { StarSystem: 'Further Away AA-A a1-601', SystemAddress: big('9007199254741001'), NewID: big('9007199254741001') }, '2026-12-10T00:04:00Z'),
      event('Shutdown', {}, '2026-12-10T00:05:00Z'),
    ]);
    await fixture.build();

    const report = await get('/api/journals/large-integers');
    assert.deepEqual(report.fields, [
      { event: 'FSDJump', field: 'NewID', exampleValue: '9007199254740993', firstSeen: '2026-12-10T00:02:00Z', lastSeen: '2026-12-10T00:04:00Z', entryCount: 2 },
      { event: 'NewThing', field: 'Values[]', exampleValue: '12345678901234567890', firstSeen: '2026-12-10T00:03:00Z', lastSeen: '2026-12-10T00:03:00Z', entryCount: 1 },
    ]);
    const reportUrl = new URL(report.reportUrl);
    assert.equal(reportUrl.origin + reportUrl.pathname, 'https://github.com/Agoknee/ed-journal-tool/issues/new');
    assert.match(reportUrl.searchParams.get('body'), /`FSDJump` `NewID`: e\.g\. 9007199254740993/);

    // A field a newer EDJT expects isn't shown, though an older one recorded it.
    fixture.database.prepare("INSERT INTO journal_large_integers (event, field, example_value, entry_count) VALUES ('CrimeConfirm', 'Jurisdictions[].FactionID', '1', 1)").run();
    assert.equal((await get('/api/journals/large-integers')).fields.length, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fixture.close();
  }
});
