import assert from 'node:assert/strict';
import test from 'node:test';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

const DAY = '2026-01-01';
const FUELLED_CARRIER = { id: 3700000001, callsign: 'FUL-001' };
const FULL_CARRIER = { id: 3700000002, callsign: 'FUL-002' };

const at = (time) => `${DAY}T${time}Z`;
const cargo = (tritium, time) => event('Cargo', { Vessel: 'Ship', Count: tritium, Inventory: tritium ? [{ Name: 'tritium', Count: tritium, Stolen: 0 }] : [] }, at(time));
const docked = (carrier, time, fields = {}) => event('Docked', {
  StationName: carrier.callsign, StationType: 'FleetCarrier', MarketID: carrier.id, StarSystem: 'Sol', SystemAddress: 1, ...fields,
}, at(time));
const undocked = (carrier, time) => event('Undocked', { StationName: carrier.callsign, StationType: 'FleetCarrier', MarketID: carrier.id }, at(time));
const deposit = (carrier, time, amount = 100) => event('CarrierDepositFuel', { CarrierID: carrier.id, Amount: amount, Total: 1000 }, at(time));

/** A deposit at another carrier from 12:00:00 to 12:00:20. */
const fuelled = [docked(FUELLED_CARRIER, '12:00:00'), deposit(FUELLED_CARRIER, '12:00:10'), undocked(FUELLED_CARRIER, '12:00:20')];

/** The Deposits rows after a session, with the possibly full ones unless told otherwise. */
async function readDeposits(sessions, { query = 'includePossiblyFull=true', inspect } = {}) {
  const fixture = await createFixture();
  try {
    for (const [index, events] of sessions.entries()) {
      // A second file goes on from the first (part 2, as the game splits long journals), with a
      // header of its own: files with the same header are taken as copies of one journal.
      const start = index === 0 ? sessionStart({ at: at('11:00:00') }) : [
        event('Fileheader', { part: index + 1, Odyssey: true, gameversion: '4.2.0.0', build: 'r1' }, at('12:03:15')),
        event('Commander', { FID: 'F1', Name: 'TESTER' }, at('12:03:15')),
      ];
      fixture.writeJournal([...start, ...events]);
      // Built after each file, as live play is: a visit can span two updates.
      await fixture.build();
    }
    const { status, body } = await fixture.get(`/api/stats/fuel-deposits/deposits?${query}`);
    assert.equal(status, 200);
    await inspect?.(fixture);
    return body;
  } finally {
    await fixture.close();
  }
}

const possiblyFull = (body) => body.rows.filter((row) => row.is_possibly_full).map((row) => row.carrier_name);

test('fuel deposits: a short stop with tritium aboard near a deposit is possibly full, listed only when asked for', async () => {
  const session = [cargo(500, '11:00:05'), ...fuelled, docked(FULL_CARRIER, '12:03:00'), undocked(FULL_CARRIER, '12:03:10')];
  const body = await readDeposits([session], {
    inspect: async (fixture) => {
      const plain = (await fixture.get('/api/stats/fuel-deposits/deposits')).body;
      assert.equal(plain.total, 1);
      assert.deepEqual(plain.rows.map((row) => [row.carrier_name, row.amount, row.is_possibly_full]), [['FUL-001', 100, 0]]);
      const totals = (await fixture.get('/api/stats/fuel-deposits/totals?includePossiblyFull=true')).body;
      assert.equal(totals.combined.deposit_count, 1, 'never counted as a deposit');
      assert.deepEqual(totals.byCarrier.map((carrier) => carrier.carrier_name), ['FUL-001']);
      for (const [filter, total] of [['search=FUL-002', 1], [`carrier=${FULL_CARRIER.id}`, 1], ['search=nowhere', 0], ['from=2026-01-02', 0]]) {
        assert.equal((await fixture.get(`/api/stats/fuel-deposits/deposits?includePossiblyFull=true&${filter}`)).body.total, total, filter);
      }
    },
  });
  assert.equal(body.total, 2);
  const [visit] = body.rows;
  assert.deepEqual(
    [visit.carrier_name, visit.star_system, visit.timestamp, visit.amount, visit.carrier_fuel_total, visit.is_possibly_full],
    ['FUL-002', 'Sol', at('12:03:00'), null, null, 1],
  );
  assert.equal(new Set(body.rows.map((row) => row.id)).size, 2, 'ids differ, as the table keys its rows by them');
});

test('fuel deposits: the deposit can come after the visit, and repairs or a look at the market change nothing', async () => {
  const session = [
    cargo(500, '11:00:05'),
    docked(FULL_CARRIER, '11:55:00'), event('RefuelAll', { Cost: 1, Amount: 1 }, at('11:55:10')), event('Market', { MarketID: FULL_CARRIER.id }, at('11:55:20')), undocked(FULL_CARRIER, '11:55:40'),
    ...fuelled,
  ];
  assert.deepEqual(possiblyFull(await readDeposits([session])), ['FUL-002']);
});

test('fuel deposits: tritium still aboard after a refused deposit was logged counts, by the game\'s own tonnes', async () => {
  // As the game logged it: 993 t offered to a depot with room for 908 t, which then went in.
  const session = [
    cargo(1320, '11:00:05'),
    docked(FUELLED_CARRIER, '12:00:00'),
    event('CarrierDepositFuel', { CarrierID: FUELLED_CARRIER.id, Amount: 993, Total: 92 }, at('12:00:11')),
    event('CarrierDepositFuel', { CarrierID: FUELLED_CARRIER.id, Amount: 908, Total: 1000 }, at('12:00:13')),
    event('Cargo', { Vessel: 'Ship', Count: 412 }, at('12:00:13')),
    undocked(FUELLED_CARRIER, '12:00:23'),
    docked(FULL_CARRIER, '12:03:00'), undocked(FULL_CARRIER, '12:03:09'),
  ];
  assert.deepEqual(possiblyFull(await readDeposits([session])), ['FUL-002']);
});

test('fuel deposits: a deposit the depot refused is left out only when the game shows it never left the hold', async () => {
  const put = (amount, total, time) => event('CarrierDepositFuel', { CarrierID: FUELLED_CARRIER.id, Amount: amount, Total: total }, at(time));
  const count = (tonnes, time) => event('Cargo', { Vessel: 'Ship', Count: tonnes }, at(time));
  const cases = [
    ['more than the depot holds afterwards', [put(993, 92, '12:00:10'), put(908, 1000, '12:00:12'), count(412, '12:00:12')], [908]],
    ['the hold is down by only the second', [put(293, 884, '12:00:10'), put(116, 1000, '12:00:12'), count(1204, '12:00:12')], [116]],
    ['the same, with a count in between', [put(293, 884, '12:00:10'), count(1320, '12:00:11'), put(116, 1000, '12:00:12'), count(1204, '12:00:12')], [116]],
    ['both went in', [put(293, 884, '12:00:10'), put(116, 1000, '12:00:12'), count(911, '12:00:12')], [293, 116]],
    ['both went in, counted together after the first', [put(161, 995, '12:00:10'), count(1154, '12:00:11'), put(5, 1000, '12:00:12'), count(1154, '12:00:13')], [161, 5]],
    // As the game logged it: the first deposit's count came just ahead of the deposit.
    ['both went in, the first counted before it was logged', [
      count(1285, '12:00:10'), put(35, 988, '12:00:10'), count(1285, '12:00:12'), put(12, 1000, '12:00:13'), count(1273, '12:00:15'),
    ], [35, 12]],
    ['no count to tell by', [put(293, 884, '12:00:10'), put(116, 1000, '12:00:12')], [293, 116]],
    ['cargo moved before the count', [
      put(293, 884, '12:00:10'), put(116, 1000, '12:00:12'),
      event('MarketBuy', { MarketID: FUELLED_CARRIER.id, Type: 'gold', Count: 1, BuyPrice: 1, TotalCost: 1 }, at('12:00:13')), count(1204, '12:00:14'),
    ], [293, 116]],
    ['the first would have fitted', [put(100, 884, '12:00:10'), put(116, 1000, '12:00:12'), count(1204, '12:00:12')], [100, 116]],
    ['the hold unchanged after a lone deposit (the count can be late)', [put(256, 956, '12:00:10'), count(1320, '12:00:11')], [256]],
  ];
  await Promise.all(cases.map(async ([name, events, expected]) => {
    const body = await readDeposits([[cargo(1320, '11:00:05'), docked(FUELLED_CARRIER, '12:00:00'), ...events, undocked(FUELLED_CARRIER, '12:00:30')]], {
      query: 'sort=timestamp&order=asc',
      inspect: async (fixture) => {
        const { combined } = (await fixture.get('/api/stats/fuel-deposits/totals')).body;
        assert.equal(combined.total_amount, expected.reduce((total, amount) => total + amount, 0), name);
      },
    });
    assert.deepEqual(body.rows.map((row) => row.amount), expected, name);
  }));
});

test('fuel deposits: visits that were not a look at a full depot are left out', async () => {
  const stop = (...events) => [docked(FULL_CARRIER, '12:03:00'), ...events, undocked(FULL_CARRIER, '12:03:30')];
  const cases = {
    'no tritium aboard': [cargo(0, '11:00:05'), ...fuelled, ...stop()],
    'the last of the tritium was deposited': [cargo(100, '11:00:05'), ...fuelled, ...stop()],
    'stayed over a minute': [cargo(500, '11:00:05'), ...fuelled, docked(FULL_CARRIER, '12:03:00'), undocked(FULL_CARRIER, '12:04:01')],
    'bought something': [cargo(500, '11:00:05'), ...fuelled, ...stop(event('MarketBuy', { MarketID: FULL_CARRIER.id, Type: 'gold', Count: 1, BuyPrice: 1, TotalCost: 1 }, at('12:03:10')))],
    'moved cargo': [cargo(500, '11:00:05'), ...fuelled, ...stop(event('CargoTransfer', { Transfers: [{ Type: 'tritium', Count: 5, Direction: 'tocarrier' }] }, at('12:03:10')))],
    'deposited there': [cargo(500, '11:00:05'), ...fuelled, ...stop(deposit(FULL_CARRIER, '12:03:10'))],
    'no deposit within half an hour': [cargo(500, '11:00:05'), ...fuelled, docked(FULL_CARRIER, '12:31:00'), undocked(FULL_CARRIER, '12:31:10')],
    'not a carrier': [cargo(500, '11:00:05'), ...fuelled, docked(FULL_CARRIER, '12:03:00', { StationType: 'Coriolis' }), undocked(FULL_CARRIER, '12:03:10')],
    'in a taxi': [cargo(500, '11:00:05'), ...fuelled, docked(FULL_CARRIER, '12:03:00', { Taxi: true }), undocked(FULL_CARRIER, '12:03:10')],
    'their own carrier': [
      cargo(500, '11:00:05'), event('CarrierStats', { CarrierID: FULL_CARRIER.id, CarrierType: 'FleetCarrier', Callsign: FULL_CARRIER.callsign, Name: 'MINE', FuelLevel: 1000 }, at('11:00:06')),
      ...fuelled, ...stop(),
    ],
  };
  await Promise.all(Object.entries(cases).map(async ([name, session]) => {
    assert.deepEqual(possiblyFull(await readDeposits([session])), [], name);
  }));
});

test('fuel deposits: a visit split by an update still counts; one split by a relog does not', async () => {
  const start = [cargo(500, '11:00:05'), ...fuelled, docked(FULL_CARRIER, '12:03:00')];
  const relog = event('Location', { Docked: true, StationName: FULL_CARRIER.callsign, StationType: 'FleetCarrier', MarketID: FULL_CARRIER.id, StarSystem: 'Sol' }, at('12:03:20'));
  const [continued, relogged] = await Promise.all([
    readDeposits([start, [undocked(FULL_CARRIER, '12:03:30')]]),
    readDeposits([start, [relog, undocked(FULL_CARRIER, '12:03:30')]]),
  ]);
  assert.deepEqual(possiblyFull(continued), ['FUL-002']);
  assert.deepEqual(possiblyFull(relogged), []);
});
