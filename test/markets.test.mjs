import assert from 'node:assert/strict';
import test from 'node:test';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

const T = (hour, minute = 0) => `2026-01-01T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00Z`;

const SOL = { StarSystem: 'Sol', SystemAddress: 10477373803, StarPos: [0, 0, 0] };
const ALPHA = { StarSystem: 'Alpha Centauri', SystemAddress: 1458376315610, StarPos: [3.03125, -0.09375, 3.15625] };
const BARNARD = { StarSystem: "Barnard's Star", SystemAddress: 10477373804, StarPos: [-3.03125, 1.375, 4.9375] };
const CARRIER = { StationName: 'X1X-X1X', StationType: 'FleetCarrier', MarketID: 3700000001 };

const carrierSignal = (system, at) => event('FSSSignalDiscovered', {
  SystemAddress: system.SystemAddress, SignalName: 'BENDER’S BARGE X1X-X1X', SignalType: 'FleetCarrier',
}, at);

async function withMarkets(events, check) {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([...sessionStart({ ship: 'anaconda' }), event('Location', { ...SOL, Docked: false }, T(0, 1)), ...events]);
    await fixture.build();
    const findCarrier = async () => (await fixture.get('/api/stats/markets?carriersOnly=true')).body.rows[0];
    await check(findCarrier);
  } finally {
    await fixture.close();
  }
}

test('markets: a carrier’s last seen system includes its signal and drops; its system stays where its market was', async () => {
  await withMarkets([
    event('Docked', { ...SOL, ...CARRIER }, T(1)),
    event('Undocked', { ...CARRIER }, T(1, 30)),
    event('FSDJump', { ...ALPHA, JumpDist: 4.38 }, T(2)),
    carrierSignal(ALPHA, T(2, 1)),
  ], async (findCarrier) => {
    const carrier = await findCarrier();
    assert.equal(carrier.display_name, 'BENDER’S BARGE (X1X-X1X)');
    assert.equal(carrier.star_system, 'Sol', 'where it was docked at');
    assert.equal(carrier.last_seen_system, 'Alpha Centauri', 'its signal, seen after the dock');
    assert.equal(carrier.last_seen, T(2, 1));
  });

  await withMarkets([
    carrierSignal(SOL, T(1)),
    event('Docked', { ...ALPHA, ...CARRIER }, T(2)),
    // A signal for another system than the commander's (as logged, or out of order) doesn't move it.
    carrierSignal(BARNARD, T(3)),
  ], async (findCarrier) => {
    const carrier = await findCarrier();
    assert.equal(carrier.last_seen_system, 'Alpha Centauri', 'the dock, newer than the signal in Sol');
    assert.equal(carrier.last_seen, T(3));
  });

  await withMarkets([
    event('Docked', { ...SOL, ...CARRIER }, T(1)),
    event('Undocked', { ...CARRIER }, T(1, 30)),
    event('FSDJump', { ...BARNARD, JumpDist: 6 }, T(2)),
    event('SupercruiseDestinationDrop', { Type: 'BENDER’S BARGE X1X-X1X', Threat: 0, MarketID: CARRIER.MarketID }, T(2, 5)),
  ], async (findCarrier) => {
    const carrier = await findCarrier();
    assert.equal(carrier.last_seen_system, "Barnard's Star", 'dropped in at it there');
    assert.equal(carrier.star_system, 'Sol');
  });
});
