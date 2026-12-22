import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { addOrderProgress } from '../src/stats/modules/carriers.mjs';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

const T = (hour, minute = 0) => `2026-01-01T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00Z`;
const CARRIER_ID = 3708393728;
const carrierStats = (at, spaceUsage = {}) => event('CarrierStats', {
  CarrierID: CARRIER_ID, CarrierType: 'FleetCarrier', Callsign: 'N8N-09L', Name: 'Test Carrier', SpaceUsage: { Cargo: 20_192, FreeSpace: 1000, ...spaceUsage },
}, at);
const order = (commodity, fields, at) => event('CarrierTradeOrder', { CarrierID: CARRIER_ID, CarrierType: 'FleetCarrier', BlackMarket: false, Commodity: commodity, ...fields }, at);
const carrierMarket = (at) => event('Market', { MarketID: CARRIER_ID, StationName: 'N8N-09L', StationType: 'FleetCarrier', StarSystem: 'HIP 57784' }, at);
/** Market.json as the game writes it for a carrier: only the commodities with orders. */
const marketFile = (at, items, { marketId = CARRIER_ID, stationType = 'FleetCarrier' } = {}) => ({
  timestamp: at, event: 'Market', MarketID: marketId, StationName: 'N8N-09L', StationType: stationType, StarSystem: 'HIP 57784',
  Items: items.map(([name, stock, demand]) => ({ id: 1, Name: `$${name}_name;`, Name_Localised: name[0].toUpperCase() + name.slice(1), Category: '$MARKET_category_chemicals;', BuyPrice: 600_581, SellPrice: 0, MeanPrice: 0, StockBracket: 2, DemandBracket: 0, Stock: stock, Demand: demand, Consumer: false, Producer: true, Rare: false })),
});

async function withCarrier(events, marketJson, check) {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([...sessionStart(), carrierStats(T(0, 1)), ...events]);
    if (marketJson) writeFileSync(path.join(fixture.journalDirectory, 'Market.json'), JSON.stringify(marketJson));
    await fixture.build();
    const getCarrier = async () => (await fixture.get(`/api/stats/carriers?commander=${fixture.commanderId()}`)).body.carriers.find((carrier) => carrier.carrier_id === CARRIER_ID);
    await check(getCarrier, fixture);
  } finally {
    await fixture.close();
  }
}

test('carrier snapshots: a carrier market opened gives what’s left on its orders', async () => {
  await withCarrier([
    order('tritium', { SaleOrder: 21_276, Price: 600_581 }, T(1)),
    order('wine', { PurchaseOrder: 22_520, Price: 10_432 }, T(1)),
    order('steel', { SaleOrder: 500, Price: 209 }, T(1)),
    // A filled buy order: the game removes it without a journal entry.
    order('titanium', { PurchaseOrder: 5_282, Price: 54_386 }, T(1)),
    carrierMarket(T(2)),
    // Set after the market was opened: nothing known about it yet.
    order('gold', { SaleOrder: 10, Price: 50_000 }, T(3)),
  ], marketFile(T(2), [['tritium', 20_192, 0], ['wine', 0, 4_100], ['steel', 0, 0]]), async (getCarrier, fixture) => {
    const carrier = await getCarrier();
    assert.equal(carrier.market_seen_at, T(2));
    const orders = carrier.trade_orders;
    assert.deepEqual([orders.tritium.quantity, orders.tritium.left, orders.tritium.leftAt], [21_276, 20_192, T(2)], 'a sell order’s stock');
    assert.equal(orders.wine.left, 4_100, 'a buy order’s demand');
    assert.equal(orders.steel.left, 0, 'sold out, but the game keeps it open');
    assert.equal(orders.titanium, undefined, 'not on the market: gone');
    assert.equal(orders.gold.left, null);

    // Saved outside the stat modules' tables, so a rebuild (which can't read Market.json again) keeps it.
    fixture.statsEngine.resetAllModules();
    await fixture.statsEngine.processNewEntries();
    assert.equal((await getCarrier()).trade_orders.tritium.left, 20_192);
  });
});

test('carrier snapshots: only a carrier’s market, and only while Market.json is still that entry’s', async () => {
  // Market.json from a later market: this entry's file is gone.
  await withCarrier([
    order('tritium', { SaleOrder: 21_276, Price: 600_581 }, T(1)),
    carrierMarket(T(2)),
  ], marketFile(T(4), [['tritium', 1, 0]]), async (getCarrier, fixture) => {
    assert.equal((await getCarrier()).market_seen_at, null);
    assert.equal(fixture.database.prepare('SELECT COUNT(*) AS count FROM carrier_snapshots').get().count, 0);
  });
  // A station's market isn't a carrier's.
  await withCarrier([
    event('Market', { MarketID: 128_000_000, StationName: 'Port', StationType: 'Orbis', StarSystem: 'Sol' }, T(2)),
  ], marketFile(T(2), [['tritium', 5, 0]], { marketId: 128_000_000, stationType: 'Orbis' }), async (getCarrier, fixture) => {
    assert.equal(fixture.database.prepare('SELECT COUNT(*) AS count FROM carrier_snapshots').get().count, 0);
  });
});

test('carrier orders: the history keeps every order set, changed and cancelled, with what a change replaced', async () => {
  await withCarrier([
    order('tritium', { SaleOrder: 21_276, Price: 600_581, Commodity_Localised: 'Tritium' }, T(1)),
    order('tritium', { SaleOrder: 25_000, Price: 600_581 }, T(2)),
    order('wine', { PurchaseOrder: 100, Price: 10_000 }, T(3)),
    order('wine', { CancelTrade: true }, T(4)),
    // Cancelling an order set before these journals: nothing known about it but the commodity.
    order('gold', { CancelTrade: true }, T(5)),
  ], null, async (getCarrier, fixture) => {
    const { rows, total } = (await fixture.get(`/api/stats/carriers/orders?commander=${fixture.commanderId()}&sort=timestamp&order=asc`)).body;
    assert.equal(total, 5);
    assert.deepEqual(rows.map((row) => [row.action, row.order_type, row.commodity_name, row.quantity, row.previous_quantity]), [
      ['set', 'sell', 'Tritium', 21_276, null],
      ['changed', 'sell', 'Tritium', 25_000, 21_276],
      ['set', 'buy', 'Wine', 100, null],
      ['cancelled', 'buy', 'Wine', 100, null],
      ['cancelled', null, 'Gold', null, null],
    ]);
    assert.equal(rows[0].callsign, 'N8N-09L');
    // Searching by commodity, as the section's search box does.
    assert.equal((await fixture.get(`/api/stats/carriers/orders?commander=${fixture.commanderId()}&search=wine`)).body.total, 2);
    // The order list itself keeps only what wasn't cancelled.
    assert.deepEqual(Object.keys((await getCarrier()).trade_orders), ['tritium']);
  });
});

test('carrier history: the search box filters jumps, bank transfers, and trade orders alike', async () => {
  await withCarrier([
    event('CarrierBankTransfer', { CarrierID: CARRIER_ID, Deposit: 1_000_000, PlayerBalance: 5_000_000, CarrierBalance: 9_000_000 }, T(1)),
    event('CarrierBankTransfer', { CarrierID: CARRIER_ID, Withdraw: 500_000, PlayerBalance: 5_500_000, CarrierBalance: 8_500_000 }, T(2)),
    event('CarrierJumpRequest', { CarrierID: CARRIER_ID, CarrierType: 'FleetCarrier', SystemName: 'HIP 57784', SystemAddress: 1, DepartureTime: T(3, 15) }, T(3)),
    order('tritium', { SaleOrder: 100, Price: 50_000 }, T(4)),
  ], null, async (getCarrier, fixture) => {
    const count = async (table, search) => (await fixture.get(`/api/stats/carriers/${table}?commander=${fixture.commanderId()}&search=${encodeURIComponent(search)}`)).body.total;
    // The carrier (by name or callsign) and the commander are in every table.
    for (const table of ['jumps', 'transactions', 'orders']) {
      assert.ok(await count(table, 'N8N-09L') > 0, `${table} by callsign`);
      assert.ok(await count(table, 'test carrier') > 0, `${table} by carrier name`);
      assert.ok(await count(table, 'tester') > 0, `${table} by commander (sessionStart's)`);
      assert.equal(await count(table, 'nothing like it'), 0, `${table} with no match`);
    }
    assert.equal(await count('transactions', 'withdraw'), 1, 'a bank transfer by its type');
    assert.equal(await count('jumps', 'HIP 57784'), 1, 'a jump by its system');
    assert.equal(await count('orders', 'tritium'), 1, 'an order by its commodity');
  });
});

test('carrier orders: stats with no space reserved mean the buy orders set before them are filled', async () => {
  const ordersBefore = [
    order('wine', { PurchaseOrder: 22_520, Price: 10_432 }, T(1)),
    order('tritium', { PurchaseOrder: 1_601, Price: 2_565 }, T(1)),
    order('steel', { SaleOrder: 500, Price: 209 }, T(1)),
  ];
  // The last buy order filled leaves the market empty, so no Market entry ever shows it gone.
  await withCarrier([
    ...ordersBefore,
    carrierStats(T(2), { CargoSpaceReserved: 0 }),
    // Set after those stats: they say nothing about it.
    order('gold', { PurchaseOrder: 10, Price: 50_000 }, T(3)),
  ], null, async (getCarrier) => {
    assert.deepEqual(Object.keys((await getCarrier()).trade_orders).sort(), ['gold', 'steel'], 'sell orders are kept: the market lists them sold out');
  });
  // Some space reserved is a total over all the buy orders: none of them can be said to be filled.
  await withCarrier([...ordersBefore, carrierStats(T(2), { CargoSpaceReserved: 500 })], null, async (getCarrier) => {
    assert.deepEqual(Object.keys((await getCarrier()).trade_orders).sort(), ['steel', 'tritium', 'wine']);
  });
});

test('carrier snapshots: an order is only judged by a snapshot taken after it was set', () => {
  const orders = {
    tritium: { orderType: 'sell', quantity: 100, updatedAt: T(1) },
    wine: { orderType: 'buy', quantity: 50, updatedAt: T(3) },
  };
  const result = addOrderProgress(orders, { takenAt: T(2), commodities: [{ commodity: 'tritium', stock: 60, demand: 0 }] });
  assert.deepEqual([result.tritium.left, result.wine.left], [60, null], 'wine was set after the market was opened, so it stays');
});
