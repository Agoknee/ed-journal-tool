import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { parseJournalJson } from '../src/journals/journal-json.mjs';
import { createJournalRoutes } from '../src/server/routes/journal-routes.mjs';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

// Lines as the game writes them: 4.5's FactionID, and 2^64 - 1 for "no market".
const CRIME_LINE = '{ "timestamp":"2026-12-10T02:20:36Z", "event":"CommitCrime", "CrimeType":"assault", "Victim":"John Roger", "Jurisdictions":[ { "Type":"Faction", "Name":"Delta Squadron", "FactionID":180148742006051554, "Bounty":5000, "Confirmed":false, "Hostile":true } ] }';
const SCAN_LINE = '{ "timestamp":"2026-12-10T02:20:36Z", "event":"Scan", "SemiMajorAxis":3273477613925.933594, "MarketID":18446744073709551615, "Negative":-12, "Small":0.5 }';

test('journal JSON: integers too big for a number keep their digits, everything else is as JSON.parse gives it', () => {
  const crime = parseJournalJson(CRIME_LINE);
  assert.ok(JSON.isRawJSON(crime.Jurisdictions[0].FactionID));
  assert.match(JSON.stringify(crime), /"FactionID":180148742006051554,/);
  assert.equal(crime.Jurisdictions[0].Bounty, 5000);

  const scan = parseJournalJson(SCAN_LINE);
  assert.match(JSON.stringify(scan), /"MarketID":18446744073709551615,/);
  assert.equal(Number.isInteger(scan.MarketID), false, 'not taken for a real market ID');
  assert.equal(scan.SemiMajorAxis, JSON.parse(SCAN_LINE).SemiMajorAxis, 'decimals are the double the game wrote');
  assert.equal(scan.Negative, -12);
  assert.equal(scan.Small, 0.5);
});

test('journal entries API: each entry\'s line as written, and its data with exact numbers', async () => {
  const fixture = await createFixture();
  const app = express();
  app.use('/api', createJournalRoutes(fixture.database));
  const server = await new Promise((resolve) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
  try {
    const crime = JSON.parse(CRIME_LINE, (key, value, context) => (key === 'FactionID' ? JSON.rawJSON(context.source) : value));
    fixture.writeJournal([...sessionStart(), crime, event('Shutdown')]);
    await fixture.build();
    const fileId = fixture.database.prepare('SELECT id FROM journal_files').get().id;

    const responseText = await (await fetch(`http://127.0.0.1:${server.address().port}/api/journals/${fileId}/entries?event=CommitCrime`)).text();
    const [entry] = parseJournalJson(responseText).rows;
    assert.equal(entry.text, JSON.stringify(crime));
    assert.match(responseText, /"FactionID":180148742006051554,/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fixture.close();
  }
});
