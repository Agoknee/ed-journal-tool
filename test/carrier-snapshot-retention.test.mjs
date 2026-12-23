import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { isVacuumDue } from '../src/database/entry-compression.mjs';
import {
  pruneCarrierSnapshots, readLatestCarrierHolds, readLatestCarrierSnapshots, readLatestFrontierCarrierDetails,
} from '../src/journals/carrier-snapshots.mjs';
import { CarrierSnapshotRetention } from '../src/stats/carrier-snapshot-retention.mjs';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

const CARRIER_ID = 3700000060;
const OTHER_CARRIER_ID = 3700000061;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A journal time the given days ago, at 01:00 UTC plus the given minutes: from the start of the
 * day, not from now, so copies a few hours apart stay on the same UTC day (thinning goes by day)
 * whatever time the tests run.
 */
const daysAgo = (days, minutes = 0) => {
  const startOfToday = Math.floor(Date.now() / DAY_MS) * DAY_MS;
  return new Date(startOfToday - days * DAY_MS + (60 + minutes) * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
};

/** Saves a snapshot as carrier-snapshots.mjs would, and returns its id. */
function insertSnapshot(database, { carrierId = CARRIER_ID, source = 'capi-carrier', takenAt, commodities = [], details = null }) {
  const coversAllCargo = source === 'capi-carrier' || source === 'capi-squadron' ? 1 : 0;
  return Number(database.prepare(`
    INSERT INTO carrier_snapshots (carrier_id, source, taken_at, covers_all_cargo, commodities, entry_id, details) VALUES (?, ?, ?, ?, ?, NULL, ?)
  `).run(carrierId, source, takenAt, coversAllCargo, typeof commodities === 'string' ? commodities : JSON.stringify(commodities), details ? JSON.stringify(details) : null).lastInsertRowid);
}

const snapshotIds = (database) => database.prepare('SELECT id FROM carrier_snapshots ORDER BY id').all().map((row) => row.id);

test('carrier snapshots: each carrier\'s newest, of all, of whole holds and with details; in a tie, the one saved last', async () => {
  const fixture = await createFixture();
  try {
    const { database } = fixture;
    insertSnapshot(database, { source: 'market', takenAt: daysAgo(3) });
    insertSnapshot(database, { takenAt: daysAgo(2), details: { fuel: 500 } });
    insertSnapshot(database, { source: 'capi-squadron', takenAt: daysAgo(1), details: { fuel: 400 } });
    // A market at the carrier in the same second as its newest whole hold, saved after it.
    insertSnapshot(database, { source: 'capi-market', takenAt: daysAgo(1) });
    insertSnapshot(database, { carrierId: OTHER_CARRIER_ID, source: 'market', takenAt: daysAgo(5) });

    const latest = readLatestCarrierSnapshots(database);
    assert.deepEqual([...latest.keys()].sort(), [CARRIER_ID, OTHER_CARRIER_ID]);
    assert.deepEqual([latest.get(CARRIER_ID).source, latest.get(CARRIER_ID).coversAllCargo], ['capi-market', false], 'the one saved last');
    assert.equal(latest.get(OTHER_CARRIER_ID).source, 'market');

    const holds = readLatestCarrierHolds(database);
    assert.deepEqual([holds.get(CARRIER_ID).source, holds.get(CARRIER_ID).takenAt], ['capi-squadron', daysAgo(1)], 'only whole holds');
    assert.equal(holds.has(OTHER_CARRIER_ID), false);

    const details = readLatestFrontierCarrierDetails(database);
    assert.deepEqual(details.get(CARRIER_ID).details, { fuel: 400 }, 'only copies with details');
    assert.equal(details.size, 1);
  } finally {
    await fixture.close();
  }
});

test('carrier snapshots: Frontier\'s older copies are thinned to one a day; Market.json\'s, recent ones and those to keep stay', async () => {
  const fixture = await createFixture();
  try {
    const { database } = fixture;
    const kept = [];
    const removed = [];
    // Market.json's are never thinned, however old or many.
    kept.push(insertSnapshot(database, { source: 'market', takenAt: daysAgo(60, 0) }), insertSnapshot(database, { source: 'market', takenAt: daysAgo(60, 5) }));
    // 40 days ago: three /fleetcarrier copies (the newest stays), two /market answers (the newest stays).
    removed.push(insertSnapshot(database, { takenAt: daysAgo(40, 0) }), insertSnapshot(database, { takenAt: daysAgo(40, 120) }));
    kept.push(insertSnapshot(database, { takenAt: daysAgo(40, 240) }));
    removed.push(insertSnapshot(database, { source: 'capi-market', takenAt: daysAgo(40, 10) }));
    kept.push(insertSnapshot(database, { source: 'capi-market', takenAt: daysAgo(40, 20) }));
    // One asked to be kept (a hauling project's), though not its day's newest.
    const projectsOwn = insertSnapshot(database, { takenAt: daysAgo(40, 60) });
    // Another carrier's, the same day: each carrier has its own newest.
    kept.push(insertSnapshot(database, { carrierId: OTHER_CARRIER_ID, takenAt: daysAgo(40, 0) }));
    // The last 30 days: all of them stay.
    kept.push(insertSnapshot(database, { takenAt: daysAgo(10, 0) }), insertSnapshot(database, { takenAt: daysAgo(10, 120) }));

    assert.equal(pruneCarrierSnapshots(database, { now: Date.now(), keepIds: [projectsOwn] }), removed.length);
    assert.deepEqual(snapshotIds(database), [...kept, projectsOwn].sort((first, second) => first - second));
    assert.equal(pruneCarrierSnapshots(database, { now: Date.now(), keepIds: [projectsOwn] }), 0, 'nothing more the next time');
    assert.equal(isVacuumDue(database), false, 'too little freed to be worth shrinking the file');
  } finally {
    await fixture.close();
  }
});

test('carrier snapshots: a prune that frees much of the file has it shrunk on the next start', async () => {
  const fixture = await createFixture();
  try {
    const { database } = fixture;
    // 60 old copies of a megabyte each, on one day: all but the newest go.
    const hold = JSON.stringify([{ commodity: 'tritium', name: 'x'.repeat(1024 * 1024) }]);
    for (let index = 0; index < 60; index += 1) insertSnapshot(database, { takenAt: daysAgo(40, index), commodities: hold });
    assert.equal(isVacuumDue(database), false);
    assert.equal(pruneCarrierSnapshots(database, { now: Date.now() }), 59);
    assert.equal(isVacuumDue(database), true);
  } finally {
    await fixture.close();
  }
});

test('carrier snapshots: the one an ended hauling project shows its orders from is kept, so its figures stay', async () => {
  const fixture = await createFixture();
  try {
    const at = (minutes) => new Date(Date.UTC(2026, 0, 1, 0, minutes)).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const chadwick = { MarketID: 3230817536, StationName: 'Chadwick Dock', StationType: 'Coriolis', StarSystem: 'Gali' };
    const carrier = { MarketID: CARRIER_ID, StationName: 'TRD-001', StationType: 'FleetCarrier', StarSystem: 'Talta' };
    // Three loads sold to the carrier's buy order in January (long ended), its market opened each time.
    const events = [0, 1, 2].flatMap((index) => {
      const minute = 10 + index * 10;
      return [
        event('Docked', chadwick, at(minute)), event('Market', chadwick, at(minute)),
        event('MarketBuy', { MarketID: chadwick.MarketID, Type: 'tritium', Count: 700, BuyPrice: 100, TotalCost: 70_000 }, at(minute + 1)),
        event('Undocked', { MarketID: chadwick.MarketID, StationName: chadwick.StationName }, at(minute + 2)),
        event('Docked', carrier, at(minute + 5)), event('Market', carrier, at(minute + 5)),
        event('MarketSell', { MarketID: carrier.MarketID, Type: 'tritium', Count: 700, SellPrice: 150, TotalSale: 105_000, AvgPricePaid: 100 }, at(minute + 6)),
        event('Undocked', { MarketID: carrier.MarketID, StationName: carrier.StationName }, at(minute + 7)),
      ];
    });
    fixture.writeJournal([...sessionStart(), ...events]);
    // Market.json from the last visit, at 00:35: 5,000 t wanted.
    writeFileSync(path.join(fixture.journalDirectory, 'Market.json'), JSON.stringify({
      timestamp: at(35), event: 'Market', MarketID: CARRIER_ID, StationName: 'TRD-001', StationType: 'FleetCarrier', StarSystem: 'Talta',
      Items: [{ Name: '$tritium_name;', Name_Localised: 'Tritium', BuyPrice: 0, SellPrice: 52_000, Stock: 0, Demand: 5_000 }],
    }));
    await fixture.build();
    // Frontier's copies of the carrier that day: one during the project before the last visit, the
    // project's newest (00:35:30, after the market was opened and before the last load was sold:
    // 4,000 t wanted), and the day's last, after it ended.
    const frontierCopy = (takenAt, demand) => insertSnapshot(fixture.database, {
      takenAt, commodities: [{ commodity: 'tritium', name: 'Tritium', stock: 0, demand, buyPrice: null, sellPrice: 52_000, cargo: 0 }],
    });
    const projectsTime = '2026-01-01T00:35:30Z';
    frontierCopy(at(20), 9_999);
    const projectsOwn = frontierCopy(projectsTime, 4_000);
    frontierCopy(at(12 * 60), 1_000);

    const ordersLeft = async () => {
      const [project] = (await fixture.get('/api/stats/hauling/projects')).body.projects;
      return [project.tradeOrders.asOf, project.tradeOrders.orders.map((order) => order.left)];
    };
    assert.deepEqual(await ordersLeft(), [projectsTime, [3_300]], 'the newest snapshot during the project, less the load sold after it');

    const retention = new CarrierSnapshotRetention({ database: fixture.database, statsEngine: fixture.statsEngine });
    assert.equal(retention.prune(), 1, 'the 00:20 copy goes');
    assert.equal(fixture.database.prepare('SELECT COUNT(*) AS count FROM carrier_snapshots WHERE id = ?').get(projectsOwn).count, 1);
    assert.deepEqual(await ordersLeft(), [projectsTime, [3_300]], 'the same figures after the prune');

    // Without it kept, the 00:35:30 copy would have gone, and the project would show another.
    pruneCarrierSnapshots(fixture.database, { now: Date.now() });
    assert.deepEqual(await ordersLeft(), [at(35), [4_300]], 'Market.json\'s, less the load sold after it');
  } finally {
    await fixture.close();
  }
});

test('carrier snapshots: nothing is pruned while the stats aren\'t up to date', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal(sessionStart());
    await fixture.build();
    insertSnapshot(fixture.database, { takenAt: daysAgo(40, 0) });
    insertSnapshot(fixture.database, { takenAt: daysAgo(40, 60) });
    const retention = new CarrierSnapshotRetention({ database: fixture.database, statsEngine: fixture.statsEngine });

    // A rebuild under way: the hauling module hasn't read the entries again yet.
    fixture.statsEngine.resetModule(fixture.statsEngine.statModules.find((statModule) => statModule.name === 'hauling'));
    assert.equal(retention.prune(), null);
    assert.equal(snapshotIds(fixture.database).length, 2);

    await fixture.statsEngine.processNewEntries();
    assert.equal(retention.prune(), 1);
  } finally {
    await fixture.close();
  }
});
