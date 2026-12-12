import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { parseEntryForStats } from '../src/journals/journal-json.mjs';
import { createBgsAdjustmentRoutes } from '../src/server/routes/bgs-adjustment-routes.mjs';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

// System addresses are 55 bits, so one past 2^53 (9007199254740992) can come. These two differ by 2,
// which JSON.parse would round to the same number. JSON.rawJSON writes them into the test journal
// digit for digit, as the game does.
const FAR = '9007199254740993';
const FURTHER = '9007199254740995';
const T = (minute) => `2026-12-10T00:${String(minute).padStart(2, '0')}:00Z`;

test('system addresses: past 2^53 the stats keep the digits as text, everything else is a number', () => {
  const entry = parseEntryForStats(`{ "event":"FSDJump", "SystemAddress":${FAR}, "Route":[ { "SystemAddress":${FURTHER} } ], "MarketID":18446744073709551615, "Count":3 }`);
  assert.equal(entry.SystemAddress, FAR);
  assert.equal(entry.Route[0].SystemAddress, FURTHER);
  assert.equal(entry.MarketID, 2 ** 64, 'other large integers are rounded, as before (2^64 - 1 to 2^64)');
  assert.equal(parseEntryForStats('{ "event":"FSDJump", "SystemAddress":2230440974526162 }').SystemAddress, 2230440974526162);
});

test('system addresses: a system past 2^53 is its own system in travel, BGS and BGS adjustments', async () => {
  const fixture = await createFixture();
  const app = express();
  app.use(express.json());
  app.use('/api/bgs-adjustments', createBgsAdjustmentRoutes(fixture.database, { publish() {} }));
  const server = await new Promise((resolve) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
  const adjustmentsUrl = `http://127.0.0.1:${server.address().port}/api/bgs-adjustments`;
  try {
    const factions = [{ Name: 'Far Traders', FactionState: 'None', Influence: 1 }];
    const jump = (name, address, minute) => event('FSDJump', { StarSystem: name, SystemAddress: JSON.rawJSON(address), StarPos: [0, 0, minute], JumpDist: 10, FuelUsed: 1, Factions: factions }, T(minute));
    fixture.writeJournal([
      ...sessionStart({ at: T(0) }),
      jump('Far Away AA-A a1-600', FAR, 1),
      event('Docked', { StationName: 'Far Port', StationType: 'Coriolis', StarSystem: 'Far Away AA-A a1-600', SystemAddress: JSON.rawJSON(FAR), MarketID: 5, StationFaction: { Name: 'Far Traders' } }, T(2)),
      event('MarketSell', { MarketID: 5, Type: 'gold', Count: 10, SellPrice: 1000, TotalSale: 10_000, AvgPricePaid: 900 }, T(3)),
      event('Undocked', { StationName: 'Far Port', MarketID: 5 }, T(4)),
      jump('Further Away AA-A a1-601', FURTHER, 5),
      jump('Far Away AA-A a1-600', FAR, 6),
      event('Shutdown', {}, T(7)),
    ]);
    await fixture.build();
    const commanderId = fixture.commanderId();

    const [location] = (await fixture.get(`/api/stats/travel/locations?commander=${commanderId}`)).body.locations;
    assert.equal(location.system_address, FAR);
    const { combined } = (await fixture.get(`/api/stats/travel/summary?commander=${commanderId}`)).body;
    assert.equal(combined.unique_systems, 2);
    assert.equal(combined.first_visits, 2);

    const activity = async () => (await fixture.get(`/api/stats/bgs/activity?commander=${commanderId}`)).body.systems;
    const [farSystem] = await activity();
    assert.equal(farSystem.systemAddress, FAR);
    assert.deepEqual(farSystem.factions.map((faction) => [faction.name, faction.totals]), [['Far Traders', { tradeProfit: 1000 }]]);

    // A manual correction for that system: stored by name (its INTEGER column can't hold the address),
    // and shown with the tracked activity.
    fixture.database.prepare('INSERT INTO bgs_ticks (tick_time, first_seen_at) VALUES (?, ?)').run(T(0), T(0));
    const target = { commanderId, tick: T(0), systemAddress: FAR, starSystem: 'Far Away AA-A a1-600', faction: 'Far Traders' };
    const saved = await fetch(adjustmentsUrl, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...target, totals: { trade_profit: 1500 } }) });
    assert.equal(saved.status, 200, await saved.clone().text());
    const fields = await (await fetch(`${adjustmentsUrl}/fields?${new URLSearchParams({ ...target, commanderId: String(commanderId) })}`)).json();
    assert.deepEqual(fields.fields.trade_profit, { tracked: 1000, manual: 500 });
    const [adjustedSystem] = await activity();
    assert.equal(adjustedSystem.systemAddress, FAR);
    assert.equal(adjustedSystem.factions[0].totals.tradeProfit, 1500);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fixture.close();
  }
});
