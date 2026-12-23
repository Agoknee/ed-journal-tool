import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { FrontierCarrierPolling } from '../src/frontier/carrier-polling.mjs';
import { decodeMemberName, fleetCarrierCopyTime, fleetCarrierRows, frontierCarrierDetails, frontierSquadronDetails, recordFrontierSnapshot } from '../src/journals/carrier-snapshots.mjs';
import { addOrdersOnlyFrontierKnows, applyFrontierDetails, chooseJumps } from '../src/stats/modules/carriers.mjs';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

// Carrier orders and holds from Frontier's API (carrier-snapshots.mjs, carrier-polling.mjs). The
// answers are shaped like the real API's (2026-12-21/22), cut down.

const T = (hour, minute = 0, second = 0) => `2026-01-01T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}Z`;
/** Frontier's API writes times as "2026-01-01 03:15:59" (UTC). */
const apiTime = (time) => time.replace('T', ' ').replace('Z', '');
const CARRIER_ID = 3704241408;
const carrierStats = (at) => event('CarrierStats', {
  CarrierID: CARRIER_ID, CarrierType: 'FleetCarrier', Callsign: 'G1M-95Y', Name: 'Planet Express', SpaceUsage: { Cargo: 3000, FreeSpace: 1000 },
}, at);
const order = (commodity, fields, at) => event('CarrierTradeOrder', { CarrierID: CARRIER_ID, CarrierType: 'FleetCarrier', BlackMarket: false, Commodity: commodity, ...fields }, at);
const dockedAtCarrier = (at) => event('Docked', { StationName: 'G1M-95Y', StationType: 'FleetCarrier', MarketID: CARRIER_ID, StarSystem: 'HIP 35254' }, at);
const transfer = (type, count, direction, at) => event('CargoTransfer', { Transfers: [{ Type: type, Count: count, Direction: direction }] }, at);

/** A /fleetcarrier answer, its copy made at copyTime. */
function fleetCarrierAnswer(copyTime, { cargo, sales = [], purchases = [] }) {
  return {
    name: { callsign: 'G1M-95Y' },
    servicesCrew: {
      // Wages "until" the copy's time: the only place it's given.
      refuel: { invoicesWeekToDate: [{ wage: 10000, from: '2025-12-29 07:00:00', until: apiTime(copyTime), type: 'current' }, { wage: 90000, until: '2025-12-29 07:00:00', type: 'previous' }] },
    },
    cargo,
    orders: { commodities: { sales, purchases }, onfootmicroresources: { sales: [], purchases: [] } },
    market: { id: CARRIER_ID, name: 'G1M-95Y', outpostType: 'fleetcarrier' },
    commodities: { commodities: [{ id: 128066403, categoryname: 'NonMarketable', name: 'Drones', stock: 999999, demand: 9999999, buyPrice: 95, sellPrice: 95, locName: 'Limpet' }] },
  };
}
const stack = (commodity, qty, locName = commodity) => ({ commodity, originSystem: null, mission: false, qty, value: 1000 * qty, stolen: false, locName });

/** A /market answer for the carrier, as when the commander last docked there. */
function marketAnswer(rows) {
  return {
    id: CARRIER_ID, name: 'G1M-95Y', outpostType: 'fleetcarrier',
    commodities: rows.map(([name, stock, demand, buyPrice, sellPrice]) => ({ id: 1, name, locName: name, stock, demand, buyPrice, sellPrice, categoryname: 'Chemicals' })),
  };
}

async function withCarrier(events, check) {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([...sessionStart(), carrierStats(T(0, 1)), ...events]);
    await fixture.build();
    const getCarrier = async () => (await fixture.get(`/api/stats/carriers?commander=${fixture.commanderId()}`)).body.carriers.find((carrier) => carrier.carrier_id === CARRIER_ID);
    await check(getCarrier, fixture);
  } finally {
    await fixture.close();
  }
}

test('frontier carrier: a /fleetcarrier answer gives its copy time, its orders, and its hold by commodity', () => {
  const body = fleetCarrierAnswer(T(3, 15, 59), {
    // An entry per transaction: the same commodity more than once.
    cargo: [stack('Hydrogenfuel', 3, 'Hydrogen Fuel'), stack('Alexandrite', 846), stack('Alexandrite', 22), stack('Silver', 41)],
    // A sell order's numbers come as strings.
    sales: [{ name: 'hydrogenfuel', stock: '3', price: '114', blackmarket: false }],
    purchases: [{ name: 'thargoidtitandrivecomponent', total: 4, outstanding: 4, price: 36207500, blackmarket: false }],
  });
  assert.equal(fleetCarrierCopyTime(body), T(3, 15, 59));
  const rows = new Map(fleetCarrierRows(body).map((row) => [row.commodity, row]));
  assert.deepEqual(rows.get('hydrogenfuel'), { commodity: 'hydrogenfuel', name: 'Hydrogen Fuel', stock: 3, demand: 0, buyPrice: 114, sellPrice: null, cargo: 3 });
  assert.deepEqual([rows.get('alexandrite').cargo, rows.get('alexandrite').buyPrice, rows.get('alexandrite').sellPrice], [868, null, null], 'cargo without an order');
  assert.deepEqual([rows.get('thargoidtitandrivecomponent').demand, rows.get('thargoidtitandrivecomponent').sellPrice, rows.get('thargoidtitandrivecomponent').cargo], [4, 36207500, 0]);
  assert.equal(rows.has('drones'), false, 'limpets aren\'t cargo');

  // Without crew wages, the current itinerary stop: arrived, and how long it's been there.
  const itineraryOnly = { ...body, servicesCrew: {}, itinerary: { completed: [{ departureTime: null, arrivalTime: '2026-01-01 01:55:00', visitDurationSeconds: 1196, starsystem: 'Sol' }] } };
  assert.equal(fleetCarrierCopyTime(itineraryOnly), T(2, 14, 56));
});

test('frontier carrier: the hold is the newest copy plus the commanders\' own moves since it was made', async () => {
  await withCarrier([
    dockedAtCarrier(T(1)),
    // Before the copy: already in it.
    transfer('silver', 10, 'tocarrier', T(1, 5)),
    // After it: added. A sale to the carrier's buy order puts cargo in its hold too.
    transfer('silver', 5, 'tocarrier', T(2, 30)),
    transfer('alexandrite', 100, 'toship', T(2, 31)),
    event('MarketSell', { MarketID: CARRIER_ID, Type: 'gold', Count: 7, SellPrice: 50000, TotalSale: 350000 }, T(2, 32)),
    // Every tonne of it taken off: gone from the hold.
    transfer('painite', 20, 'toship', T(2, 33)),
  ], async (getCarrier, fixture) => {
    assert.equal((await getCarrier()).hold, null, 'no hold without Frontier\'s API');
    recordFrontierSnapshot(fixture.database, '/fleetcarrier', fleetCarrierAnswer(T(2), { cargo: [stack('Silver', 51), stack('Alexandrite', 868), stack('Painite', 20)] }), Date.parse(T(2, 20)));
    const { hold } = await getCarrier();
    assert.equal(hold.takenAt, T(2), 'when the copy was made, not when it was asked');
    assert.equal(hold.movesSince, 4);
    assert.deepEqual(hold.commodities.map((row) => [row.commodity, row.tonnes]), [['alexandrite', 768], ['silver', 56], ['gold', 7]]);
    assert.equal(hold.totalTonnes, 831);

    // The moves are the hauling module's: a change there refreshes the Carriers page too.
    assert.ok(fixture.statsEngine.withDependentModules(['hauling']).includes('carriers'));

    // The same copy again (Frontier serves it for an hour) isn't saved twice.
    assert.equal(recordFrontierSnapshot(fixture.database, '/fleetcarrier', fleetCarrierAnswer(T(2), { cargo: [stack('Silver', 51)] }), Date.parse(T(2, 50))), null);
  });
});

test('frontier carrier: orders take what\'s left from the newest snapshot, whichever source it is', async () => {
  await withCarrier([
    order('hydrogenfuel', { SaleOrder: 5, Price: 114 }, T(1)),
    order('thargoidtitandrivecomponent', { PurchaseOrder: 5, Price: 36207500 }, T(1)),
    order('steel', { PurchaseOrder: 100, Price: 4000 }, T(1)),
  ], async (getCarrier, fixture) => {
    // An hour-old copy: hydrogen fuel 3 left, TDC 4 wanted; steel's buy order isn't listed (filled),
    // though some steel is in the hold.
    recordFrontierSnapshot(fixture.database, '/fleetcarrier', fleetCarrierAnswer(T(2), {
      cargo: [stack('Hydrogenfuel', 3), stack('Steel', 100)],
      sales: [{ name: 'hydrogenfuel', stock: '3', price: '114' }],
      purchases: [{ name: 'thargoidtitandrivecomponent', total: 5, outstanding: 4, price: 36207500 }],
    }), Date.parse(T(2, 30)));
    let carrier = await getCarrier();
    assert.deepEqual([carrier.market_seen_at, carrier.market_seen_source], [T(2), 'capi-carrier']);
    assert.deepEqual([carrier.trade_orders.hydrogenfuel.left, carrier.trade_orders.hydrogenfuel.leftSource], [3, 'capi-carrier']);
    assert.equal(carrier.trade_orders.thargoidtitandrivecomponent.left, 4);
    assert.equal(carrier.trade_orders.steel, undefined, 'a buy order the copy doesn\'t list is filled, whatever is in the hold');

    // Docked there later: /market, live. A sell order it leaves out is taken as sold out.
    recordFrontierSnapshot(fixture.database, '/market', marketAnswer([['ThargoidTitanDriveComponent', 0, 3, 0, 36207500]]), Date.parse(T(2, 45)));
    carrier = await getCarrier();
    assert.deepEqual([carrier.market_seen_at, carrier.market_seen_source], [T(2, 45), 'capi-market']);
    assert.equal(carrier.trade_orders.thargoidtitandrivecomponent.left, 3);
    assert.equal(carrier.trade_orders.hydrogenfuel.left, 0);

    // A newer copy doesn't pass for newer than the market: it's timed when it was made.
    recordFrontierSnapshot(fixture.database, '/fleetcarrier', fleetCarrierAnswer(T(2, 40), {
      cargo: [], purchases: [{ name: 'thargoidtitandrivecomponent', total: 5, outstanding: 5, price: 36207500 }],
    }), Date.parse(T(3, 41)));
    assert.equal((await getCarrier()).trade_orders.thargoidtitandrivecomponent.left, 3);
  });
});

test('frontier carrier: /market is only saved for a carrier', async () => {
  await withCarrier([], async (getCarrier, fixture) => {
    // A station's market (the commander last docked at a station).
    assert.equal(recordFrontierSnapshot(fixture.database, '/market', { id: 128666762, name: 'Jameson Memorial', outpostType: 'starport', commodities: [] }, Date.parse(T(2))), null);
    // One of the commanders' carriers, even if its type isn't said.
    assert.deepEqual(recordFrontierSnapshot(fixture.database, '/market', { ...marketAnswer([]), outpostType: undefined }, Date.parse(T(2))), { carrierId: CARRIER_ID, takenAt: T(2) });
  });
});

test('frontier carrier: a Market.json snapshot newer than Frontier\'s still wins, as before', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([
      ...sessionStart(), carrierStats(T(0, 1)),
      order('tritium', { SaleOrder: 100, Price: 600_000 }, T(1)),
      event('Market', { MarketID: CARRIER_ID, StationName: 'G1M-95Y', StationType: 'FleetCarrier', StarSystem: 'HIP 35254' }, T(3)),
    ]);
    writeFileSync(path.join(fixture.journalDirectory, 'Market.json'), JSON.stringify({
      timestamp: T(3), event: 'Market', MarketID: CARRIER_ID, StationName: 'G1M-95Y', StationType: 'FleetCarrier', StarSystem: 'HIP 35254',
      Items: [{ id: 1, Name: '$tritium_name;', Name_Localised: 'Tritium', BuyPrice: 600_000, SellPrice: 0, Stock: 40, Demand: 0 }],
    }));
    await fixture.build();
    recordFrontierSnapshot(fixture.database, '/fleetcarrier', fleetCarrierAnswer(T(2), { cargo: [stack('Tritium', 60)], sales: [{ name: 'tritium', stock: '60', price: '600000' }] }), Date.parse(T(2, 30)));
    const carrier = (await fixture.get(`/api/stats/carriers?commander=${fixture.commanderId()}`)).body.carriers.find((candidate) => candidate.carrier_id === CARRIER_ID);
    assert.deepEqual([carrier.trade_orders.tritium.left, carrier.market_seen_source], [40, 'market']);
    // The hold still comes from Frontier's copy.
    assert.equal(carrier.hold.commodities[0].tonnes, 60);
  } finally {
    await fixture.close();
  }
});

/**
 * FrontierApi as the poller sees it: which commanders it may ask for, and query, which calls the
 * answer listeners as the real one does. Answers come from respond(path), or a cooldown.
 */
function createFakeFrontierApi(database, { respond }) {
  const listeners = new Set();
  const asked = [];
  const cooldowns = new Map();
  return {
    asked,
    cooldowns,
    listCommanders: () => database.prepare('SELECT id, commander_key AS key, fid, name FROM commanders').all(),
    canAsk: () => true,
    addAnswerListener(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async query(commanderId, path) {
      if (cooldowns.get(path)) throw Object.assign(new Error('too soon'), { code: 'cooldown', retryAfterSeconds: cooldowns.get(path) });
      asked.push(path);
      const record = { path, httpStatus: 200, requestedAt: new Date(clock.now).toISOString(), body: JSON.stringify(respond(path)) };
      for (const listener of listeners) listener({ id: commanderId }, record);
      return record;
    },
  };
}
const clock = { now: Date.parse(T(5)) };

test('frontier carrier: polling asks /fleetcarrier 2 hours after its copy, and /market on docking at a carrier', async () => {
  const fixture = await createFixture();
  const updates = [];
  const eventHub = { listeners: new Set(), on(name, listener) { this.listeners.add(listener); }, off(name, listener) { this.listeners.delete(listener); }, publish(topic, payload) { updates.push({ topic, payload }); } };
  let polling;
  try {
    fixture.writeJournal([...sessionStart(), carrierStats(T(0, 1)), event('Docked', { StationName: 'Port', StationType: 'Orbis', MarketID: 128000000 }, T(0, 2))]);
    await fixture.build();
    clock.now = Date.parse(T(5));
    const frontierApi = createFakeFrontierApi(fixture.database, {
      respond: (path) => (path === '/fleetcarrier'
        // Frontier's copy is made when asked after the last ran out.
        ? fleetCarrierAnswer(new Date(clock.now).toISOString().replace(/\.\d{3}Z$/, 'Z'), { cargo: [stack('Silver', 5)] })
        : marketAnswer([['Tritium', 10, 0, 600000, 0]])),
    });
    polling = new FrontierCarrierPolling({ database: fixture.database, frontierApi, eventHub, now: () => clock.now });
    polling.start();
    await polling.checking;
    // The commander's last docking was at a station: only the carrier's copy is asked for.
    assert.deepEqual(frontierApi.asked, ['/fleetcarrier']);
    assert.ok(updates.some((update) => update.topic === 'stats' && update.payload.modules.includes('carriers')), 'the dashboard refreshes the carriers');

    // Nothing more for 2 hours, leaving the second hour free for Refresh to get a new copy.
    clock.now = Date.parse(T(5, 59));
    await polling.checkCarriers();
    clock.now = Date.parse(T(6, 59));
    await polling.checkCarriers();
    assert.deepEqual(frontierApi.asked, ['/fleetcarrier']);
    clock.now = Date.parse(T(7, 0, 1));
    await polling.checkCarriers();
    assert.deepEqual(frontierApi.asked, ['/fleetcarrier', '/fleetcarrier']);

    // Docking at a carrier: its market, live.
    fixture.writeJournal([...sessionStart({ at: T(6, 2) }), dockedAtCarrier(T(6, 2))]);
    await fixture.build();
    polling.readNewEntries();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(frontierApi.asked.at(-1), '/market');
    assert.equal(fixture.database.prepare("SELECT COUNT(*) AS count FROM carrier_snapshots WHERE source = 'capi-market'").get().count, 1);

    // Asked too soon (the explorer asked it a moment ago, say): tried again once it may be.
    frontierApi.cooldowns.set('/market', 1);
    fixture.writeJournal([...sessionStart({ at: T(6, 3) }), dockedAtCarrier(T(6, 3)), order('tritium', { SaleOrder: 10, Price: 600000 }, T(6, 3))]);
    await fixture.build();
    polling.readNewEntries();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(polling.marketRetries.size, 1);
    frontierApi.cooldowns.delete('/market');
    await new Promise((resolve) => setTimeout(resolve, 2100));
    assert.equal(frontierApi.asked.filter((asked) => asked === '/market').length, 2);
  } finally {
    await polling?.stop();
    polling?.close();
    await fixture.close();
  }
});

test('frontier carrier: Refresh asks for a new copy once the last is an hour old, through a logged-in owner', async () => {
  const fixture = await createFixture();
  let polling;
  try {
    fixture.writeJournal([...sessionStart(), carrierStats(T(0, 1)), dockedAtCarrier(T(0, 2))]);
    await fixture.build();
    clock.now = Date.parse(T(5));
    let isLoggedIn = true;
    const frontierApi = createFakeFrontierApi(fixture.database, {
      respond: (path) => (path === '/fleetcarrier'
        ? fleetCarrierAnswer(new Date(clock.now).toISOString().replace(/\.\d{3}Z$/, 'Z'), { cargo: [stack('Silver', 5)] })
        : marketAnswer([['Tritium', 10, 0, 600000, 0]])),
    });
    frontierApi.canAsk = () => isLoggedIn;
    polling = new FrontierCarrierPolling({ database: fixture.database, frontierApi, now: () => clock.now });
    recordFrontierSnapshot(fixture.database, '/fleetcarrier', fleetCarrierAnswer(T(5), { cargo: [stack('Silver', 5)] }), clock.now);

    // Within the hour Frontier would send the same copy back: nothing is asked, and it says when.
    clock.now = Date.parse(T(5, 30));
    assert.deepEqual(await polling.refreshCarrier(CARRIER_ID), { isRefreshed: false, takenAt: T(5), freshFrom: T(6, 0, 30) });
    assert.deepEqual(frontierApi.asked, []);

    // After it: a new copy, and the carrier's market too, as the owner last docked there.
    clock.now = Date.parse(T(6, 1));
    assert.deepEqual(await polling.refreshCarrier(CARRIER_ID), { isRefreshed: true, takenAt: T(6, 1), freshFrom: T(7, 1, 30) });
    assert.deepEqual(frontierApi.asked, ['/fleetcarrier', '/market']);

    // Asked too soon by something else: the button hears so.
    clock.now = Date.parse(T(7, 2));
    frontierApi.cooldowns.set('/fleetcarrier', 40);
    await assert.rejects(polling.refreshCarrier(CARRIER_ID), { code: 'cooldown', retryAfterSeconds: 40 });

    // No owner logged in.
    isLoggedIn = false;
    await assert.rejects(polling.refreshCarrier(CARRIER_ID), { code: 'no-login' });

    // An Epic login refused while its game isn't running: says to play.
    frontierApi.isWaitingForGame = () => true;
    await assert.rejects(polling.refreshCarrier(CARRIER_ID), { code: 'waiting-for-game' });
  } finally {
    polling?.close();
    await fixture.close();
  }
});

// A squadron carrier: /squadron's answer has it in /fleetcarrier's shape, without a market id, and
// with every member of the squadron, none of whom are kept.
const SQUADRON_CARRIER_ID = 3713931520;
const squadronCarrierLocation = (at) => event('CarrierLocation', { CarrierType: 'SquadronCarrier', CarrierID: SQUADRON_CARRIER_ID, StarSystem: 'Col 285 Sector YF-D c13-18', SystemAddress: 1, BodyID: 0 }, at);
const squadronCarrierStats = (at) => event('CarrierStats', {
  CarrierID: SQUADRON_CARRIER_ID, CarrierType: 'SquadronCarrier', Callsign: 'WINE', Name: 'P.T.N. BOOZE SNOOZE', SpaceUsage: { Cargo: 50500, FreeSpace: 1050 },
}, at);
function squadronAnswer(copyTime, { callsign = 'WINE', cargo, sales = [] }) {
  const carrier = fleetCarrierAnswer(copyTime, { cargo, sales });
  delete carrier.market;
  delete carrier.commodities;
  carrier.name = { callsign, vanityName: 'P.T.N. BOOZE SNOOZE' };
  const hex = (name) => Buffer.from(name, 'utf8').toString('hex');
  return {
    id: 94792, name: 'Test Squadron', tag: 'TEST', memberCount: 2, active7Days: 1, active30Days: 2, acceptingNewMembers: 1, full: 0,
    perks: { primary: 'colonisationTradeBond', secondary: 'bonusMiningFragment' },
    bank: { credits: { All: [{ name: 'credits', locName: 'credits', qty: '1000' }], 'Carrier Balance': [{ name: 'credits', qty: '0' }] }, commodities: { All: [{ name: 'Tritium', locName: 'Tritium', qty: '25' }] } },
    squadronCarrier: carrier,
    members: [
      { name: hex('Someone Else'), member_id: 1, status: 'MEMBER', lastLocation: 'Somewhere', requestletter: 'hi' },
      { name: hex('New Pilot'), member_id: 2, status: 'APPLIED', requested: '2026-12-20 10:00:00', requestletter: 'let me in' },
    ],
  };
}

test('frontier carrier: /squadron gives the squadron carrier\'s orders and cargo, found by callsign, and nothing about the members', async () => {
  await withCarrier([squadronCarrierLocation(T(0, 2)), squadronCarrierStats(T(0, 3))], async (getCarrier, fixture) => {
    const answer = squadronAnswer(T(4), { cargo: [stack('Wine', 50500)], sales: [{ name: 'Wine', stock: '500', price: '300', blackmarket: false }] });
    assert.deepEqual(recordFrontierSnapshot(fixture.database, '/squadron', answer, Date.parse(T(4))), { carrierId: SQUADRON_CARRIER_ID, takenAt: T(4) });
    const saved = fixture.database.prepare('SELECT source, covers_all_cargo, commodities FROM carrier_snapshots WHERE carrier_id = ?').get(SQUADRON_CARRIER_ID);
    assert.equal(saved.source, 'capi-squadron');
    assert.equal(saved.covers_all_cargo, 1);
    assert.equal(saved.commodities.includes('Someone Else'), false, 'no member is kept');
    // Another squadron's carrier (not one of the commanders'): nothing to save.
    assert.equal(recordFrontierSnapshot(fixture.database, '/squadron', squadronAnswer(T(5), { callsign: 'NOPE', cargo: [] }), Date.parse(T(5))), null);
    // No squadron: {}.
    assert.equal(recordFrontierSnapshot(fixture.database, '/squadron', {}, Date.parse(T(5))), null);

    const carriers = (await fixture.get(`/api/stats/carriers?commander=${fixture.commanderId()}`)).body.carriers;
    const carrier = carriers.find((entry) => entry.carrier_id === SQUADRON_CARRIER_ID);
    assert.equal(carrier.hold.source, 'capi-squadron');
    assert.equal(carrier.hold.totalTonnes, 50500);
    assert.equal((await getCarrier()).hold, null, 'the fleet carrier has no copy of its own');
  });
});

test('frontier carrier: a squadron carrier whose callsign isn\'t known yet is the commander\'s own squadron carrier', async () => {
  await withCarrier([squadronCarrierLocation(T(0, 2))], async (getCarrier, fixture) => {
    const answer = squadronAnswer(T(4), { cargo: [stack('Wine', 10)] });
    assert.equal(recordFrontierSnapshot(fixture.database, '/squadron', answer, Date.parse(T(4))), null, 'not without knowing who asked');
    assert.deepEqual(recordFrontierSnapshot(fixture.database, '/squadron', answer, Date.parse(T(4)), { commanderId: fixture.commanderId() }), { carrierId: SQUADRON_CARRIER_ID, takenAt: T(4) });
  });
});

test('frontier carrier: polling asks /squadron every 2 hours, and Refresh asks it any time', async () => {
  const fixture = await createFixture();
  let polling;
  try {
    fixture.writeJournal([...sessionStart(), event('SquadronStartup', { SquadronID: 94792, SquadronName: 'TEST SQUADRON', CurrentRank: 3, CurrentRankName: 'Connoisseur' }, T(0, 1)), squadronCarrierLocation(T(0, 1)), squadronCarrierStats(T(0, 2))]);
    await fixture.build();
    clock.now = Date.parse(T(5));
    const frontierApi = createFakeFrontierApi(fixture.database, {
      respond: (path) => (path === '/squadron' ? squadronAnswer(new Date(clock.now).toISOString().replace(/\.\d{3}Z$/, 'Z'), { cargo: [stack('Wine', 50500)] }) : {}),
    });
    polling = new FrontierCarrierPolling({ database: fixture.database, frontierApi, now: () => clock.now });
    polling.isRunning = true;
    await polling.checkCarriers();
    assert.deepEqual(frontierApi.asked, ['/squadron']);
    clock.now = Date.parse(T(6, 59));
    await polling.checkCarriers();
    assert.deepEqual(frontierApi.asked, ['/squadron'], 'not again within 2 hours');
    // The squadron, with the commander in it and their rank (the journal's name for it).
    const [squadron] = polling.listSquadrons();
    assert.equal(squadron.squadronId, 94792);
    assert.deepEqual(squadron.commanders, [{ id: fixture.commanderId(), name: 'TESTER', rank: 'Connoisseur' }]);
    assert.deepEqual(squadron.details.applications.map((application) => application.name), ['New Pilot']);

    // Live, so Refresh doesn't wait for the hour.
    clock.now = Date.parse(T(5, 10));
    assert.deepEqual(await polling.refreshCarrier(SQUADRON_CARRIER_ID), { isRefreshed: true, takenAt: T(5, 10), freshFrom: null });
    assert.deepEqual(frontierApi.asked, ['/squadron', '/squadron']);
  } finally {
    if (polling) polling.isRunning = false;
    polling?.close();
    await fixture.close();
  }
});

test('frontier carrier: a squadron keeps its own details and open applications, never the rest of its members', () => {
  assert.equal(decodeMemberName('4147204b4e4545'), 'AG KNEE');
  assert.equal(decodeMemberName('Not Hex'), 'Not Hex');
  const details = frontierSquadronDetails(squadronAnswer(T(4), { cargo: [] }));
  assert.deepEqual(details.applications, [{ name: 'New Pilot', appliedAt: '2026-12-20T10:00:00Z' }]);
  assert.deepEqual(details.perks, ['Colonisation Trade Bond', 'Bonus Mining Fragment']);
  assert.deepEqual(details.bank, { credits: [{ section: 'General', credits: 1000 }], commodities: [{ name: 'Tritium', quantity: 25 }], materials: [] });
  const kept = JSON.stringify(details);
  for (const text of ['Someone Else', 'Somewhere', 'let me in', 'hi"']) assert.equal(kept.includes(text), false, `${text} isn't kept`);
});

test('frontier carrier: Frontier\'s carrier details replace the journal\'s only where they\'re newer', () => {
  const journalCarrier = {
    star_system: 'Old System', body: 'Old System A', body_id: 3, system_address: 1, location_updated_at: T(1),
    stats_updated_at: T(2), fuel_level: 500, docking_access: 'squadron', allow_notorious: 0,
    space_usage: { Cargo: 0, FreeSpace: 100 }, finance: { carrierBalance: 10, reservePercent: 5, taxRates: { refuel: 5 } }, pending_jump: null,
  };
  const frontier = {
    takenAt: T(3),
    details: {
      starSystem: 'New System', arrivedAt: T(2, 30), fuel: 900, state: 'normalOperation', dockingAccess: 'all', notoriousAccess: true,
      balance: 2000, reserve: 100, available: 1800, space: { crew: 10, cargo: 50, cargoSpaceReserved: 0, shipPacks: 0, modulePacks: 0, freeSpace: 40 },
      upkeep: 7_991_062, jumps: 0, jumpsCost: 0,
    },
  };
  const shown = applyFrontierDetails(journalCarrier, frontier);
  assert.equal(shown.weekly_upkeep, 7_991_062, 'Frontier\'s own upkeep, in place of the estimate');
  assert.deepEqual([shown.star_system, shown.body, shown.location_updated_at], ['New System', null, T(2, 30)], 'it jumped while no one played');
  assert.deepEqual([shown.fuel_level, shown.docking_access, shown.allow_notorious, shown.space_usage.Cargo, shown.space_usage.TotalCapacity], [900, 'all', 1, 50, 100]);
  assert.deepEqual(shown.finance, { carrierBalance: 2000, reserveBalance: 100, availableBalance: 1800, reservePercent: 5, taxRates: { refuel: 5 } });
  assert.deepEqual(shown.details_from, { stats: T(3), location: T(3), upkeep: T(3) });

  // The journal's newer: it stays.
  const older = applyFrontierDetails({ ...journalCarrier, stats_updated_at: T(4), location_updated_at: T(4) }, frontier);
  assert.deepEqual([older.star_system, older.fuel_level, older.finance.carrierBalance, older.weekly_upkeep], ['Old System', 500, 10, undefined]);
  assert.deepEqual(older.details_from, { stats: null, location: null, upkeep: null });
});

test('frontier carrier: the week\'s jumps are Frontier\'s when its copy is as new as the journal\'s last jump', () => {
  const frontier = { takenAt: T(5), details: { jumps: 3, jumpsCost: 300_000 } };
  const rate = { perWeek: 2.5, costPerJump: 100_000, costFrom: T(5) };
  assert.deepEqual(chooseJumps({ total: 40, count: 2, perWeek: 2.5, lastDepartureAt: T(4) }, frontier), { total: 40, week: 3, weekCost: 300_000, weekFrom: T(5), ...rate });
  assert.deepEqual(chooseJumps({ total: 40, count: 4, perWeek: 2.5, lastDepartureAt: T(6) }, frontier), { total: 40, week: 4, weekCost: null, weekFrom: null, ...rate }, 'a jump since the copy; its cost per jump still counts');
  // Frontier's cost per jump replaces the estimate; with no jumps in its week, there's none to take.
  assert.equal(chooseJumps({ total: 1, count: 1, perWeek: 1, lastDepartureAt: T(4) }, { takenAt: T(5), details: { jumps: 2, jumpsCost: 250_000 } }).costPerJump, 125_000);
  assert.deepEqual(chooseJumps(undefined, { takenAt: T(5), details: { jumps: 0, jumpsCost: 0 } }), { total: 0, week: 0, weekCost: 0, weekFrom: T(5), perWeek: 0, costPerJump: 100_000, costFrom: null });
  assert.deepEqual(chooseJumps(undefined, undefined), { total: 0, week: 0, weekCost: null, weekFrom: null, perWeek: 0, costPerJump: 100_000, costFrom: null });
  assert.deepEqual(frontierCarrierDetails({ finance: { maintenance: '7991062', numJumps: 0, jumpsCost: 0 } }).upkeep, 7_991_062);
});

test('frontier carrier: orders only Frontier lists are shown, unless the journal or a newer market says otherwise', () => {
  const wholeHold = {
    takenAt: T(3), source: 'capi-squadron',
    commodities: [
      { commodity: 'wine', name: 'Wine', stock: 400, demand: 0, buyPrice: 300, sellPrice: null, cargo: 50000 },
      { commodity: 'gold', name: 'Gold', stock: 0, demand: 20, buyPrice: null, sellPrice: 9000, cargo: 0 },
      { commodity: 'tritium', name: 'Tritium', stock: 0, demand: 0, buyPrice: null, sellPrice: null, cargo: 100 },
    ],
  };
  const orders = addOrdersOnlyFrontierKnows({}, {}, { wholeHold });
  assert.deepEqual(Object.keys(orders).sort(), ['frontier:gold:buy', 'frontier:wine:sell']);
  assert.deepEqual(orders['frontier:wine:sell'], { commodity: 'Wine', orderType: 'sell', quantity: null, price: 300, isBlackMarket: false, updatedAt: null, left: 400, leftAt: T(3), leftSource: 'capi-squadron', isFromFrontierOnly: true });
  // The journal cancelled the gold order after the copy: not shown.
  assert.deepEqual(Object.keys(addOrdersOnlyFrontierKnows({}, {}, { wholeHold }, () => ['gold'])), ['frontier:wine:sell']);
  // A newer market lists only the wine: the gold order's gone since.
  const newest = { takenAt: T(4), source: 'capi-market', coversAllCargo: false, commodities: [{ commodity: 'wine', stock: 350, demand: 0 }] };
  const later = addOrdersOnlyFrontierKnows({}, {}, { wholeHold, newest });
  assert.deepEqual(Object.keys(later), ['frontier:wine:sell']);
  assert.equal(later['frontier:wine:sell'].left, 350);
});
