import assert from 'node:assert/strict';
import test from 'node:test';
import { EventHub } from '../src/events/event-hub.mjs';
import { CarrierNoteKeeper } from '../src/stats/carrier-notes.mjs';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

const CARRIER_ID = 3700000001;
const carrierStats = (at) => event('CarrierStats', { CarrierID: CARRIER_ID, CarrierType: 'FleetCarrier', Callsign: 'ABC-123', Name: 'TEST CARRIER', FuelLevel: 500 }, at);

function readNotes(database) {
  return {
    commander: database.prepare('SELECT note FROM commander_notes').all().map((row) => row.note),
    carrier: database.prepare('SELECT carrier_id AS carrierId, note FROM carrier_notes').all().map((row) => [row.carrierId, row.note]),
  };
}

test('carrier notes: reading the overview writes nothing; the keeper moves notes when ownership changes and when a carrier is gone', async () => {
  const fixture = await createFixture();
  const eventHub = new EventHub();
  const published = [];
  eventHub.on('update', ({ topic }) => published.push(topic));
  const clock = { now: Date.parse('2026-01-02T00:00:00Z') };
  const keeper = new CarrierNoteKeeper({ database: fixture.database, statsEngine: fixture.statsEngine, eventHub, now: () => clock.now });
  try {
    fixture.writeJournal(sessionStart());
    await fixture.build();
    const commanderId = fixture.commanderId();
    fixture.database.prepare('INSERT INTO commander_notes (commander_id, note, updated_at) VALUES (?, ?, ?)').run(commanderId, 'my note', '2026-01-01T00:00:00Z');
    keeper.start();
    assert.equal(await keeper.moveWhenUpToDate(), false, 'no carrier yet');

    // The commander gets a carrier: the overview shows the note where it was until the keeper runs.
    fixture.writeJournal([...sessionStart({ at: '2026-01-01T01:00:00Z' }), carrierStats('2026-01-01T01:00:05Z')]);
    await fixture.build();
    const overview = await fixture.get('/api/stats/carriers');
    assert.equal(overview.status, 200);
    assert.equal(overview.body.commanderStatuses[0].commanderNote, 'my note');
    assert.deepEqual(readNotes(fixture.database), { commander: ['my note'], carrier: [] }, 'a GET moves nothing');

    eventHub.publish('stats', { modules: ['carriers'] });
    assert.equal(await keeper.moveWhenUpToDate(), true);
    assert.deepEqual(readNotes(fixture.database), { commander: [], carrier: [[CARRIER_ID, 'my note']] });
    assert.ok(published.includes('notes'), 'the dashboard is told');

    // Decommissioning: nothing moves until the scrap time passes, then the note goes back.
    const scrapTime = Date.parse('2026-01-03T00:00:00Z');
    fixture.writeJournal([...sessionStart({ at: '2026-01-01T02:00:00Z' }), event('CarrierDecommission', { CarrierID: CARRIER_ID, ScrapRefund: 1, ScrapTime: scrapTime / 1000 }, '2026-01-01T02:00:05Z')]);
    await fixture.build();
    assert.equal(await keeper.moveWhenUpToDate(), false, 'still decommissioning');
    assert.ok(keeper.timer, 'waits for the scrap time');
    clock.now = scrapTime + 1000;
    assert.equal(await keeper.moveWhenUpToDate(), true);
    assert.deepEqual(readNotes(fixture.database), { commander: ['my note'], carrier: [] });
    assert.equal(keeper.timer, null, 'nothing left to wait for');
  } finally {
    keeper.stop();
    await fixture.close();
  }
});

test('carrier notes: nothing moves while the stats aren\'t up to date', async () => {
  const fixture = await createFixture();
  const keeper = new CarrierNoteKeeper({ database: fixture.database, statsEngine: fixture.statsEngine, eventHub: new EventHub() });
  try {
    fixture.writeJournal([...sessionStart(), carrierStats('2026-01-01T00:00:05Z')]);
    await fixture.build();
    fixture.database.prepare('INSERT INTO commander_notes (commander_id, note, updated_at) VALUES (?, ?, ?)').run(fixture.commanderId(), 'my note', '2026-01-01T00:00:00Z');
    fixture.statsEngine.resetAllModules();
    keeper.start();
    assert.equal(await keeper.moveWhenUpToDate(), false);
    assert.deepEqual(readNotes(fixture.database).commander, ['my note']);

    await fixture.statsEngine.processNewEntries();
    assert.equal(await keeper.moveWhenUpToDate(), true);
    assert.deepEqual(readNotes(fixture.database), { commander: [], carrier: [[CARRIER_ID, 'my note']] });
  } finally {
    keeper.stop();
    await fixture.close();
  }
});
