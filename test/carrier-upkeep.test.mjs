import assert from 'node:assert/strict';
import test from 'node:test';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

// A carrier's weekly upkeep: the journal never gives it, so it's added up from CarrierStats' crew
// list (estimateWeeklyUpkeep in carriers.mjs), and follows crew services changed since.
const T = (hour, minute = 0) => `2026-01-01T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00Z`;
const CARRIER_ID = 3708393728;
const crewMember = (role, activated, enabled) => ({ CrewRole: role, Activated: activated, ...(activated && { Enabled: enabled, CrewName: 'Someone' }) });
const crewService = (role, operation, at) => event('CarrierCrewServices', { CarrierID: CARRIER_ID, CarrierType: 'FleetCarrier', CrewRole: role, Operation: operation, CrewName: 'Someone' }, at);

test('carrier upkeep: the core and each installed service, less while suspended, following crew changes', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([
      ...sessionStart(),
      event('CarrierStats', {
        CarrierID: CARRIER_ID, CarrierType: 'FleetCarrier', Callsign: 'N8N-09L', Name: 'Test Carrier',
        Crew: [
          crewMember('Captain', true, true),
          crewMember('Commodities', true, true),
          crewMember('Refuel', true, true),
          crewMember('Shipyard', true, false),
          crewMember('Outfitting', false),
          crewMember('BlackMarket', false),
        ],
      }, T(0, 1)),
    ]);
    await fixture.build();
    const getUpkeep = async () => (await fixture.get(`/api/stats/carriers?commander=${fixture.commanderId()}`)).body.carriers
      .find((carrier) => carrier.carrier_id === CARRIER_ID).weekly_upkeep;
    // 5M core, 1.5M refuel, 1.8M for the suspended shipyard; the captain and commodities are free.
    assert.equal(await getUpkeep(), 8_300_000);

    fixture.writeJournal([...sessionStart({ at: T(0, 30) }), crewService('Outfitting', 'Activate', T(1)), crewService('Shipyard', 'Resume', T(1, 1)), crewService('Refuel', 'Deactivate', T(1, 2))]);
    await fixture.build();
    assert.equal(await getUpkeep(), 5_000_000 + 6_500_000 + 5_000_000);
  } finally {
    await fixture.close();
  }
});

test('carrier jumps: every jump in Carrier History, and those that departed in the past 7 days', async () => {
  const fixture = await createFixture();
  // Relative to now: the week is the 7 days before the request.
  const daysAgo = (days, minutes = 0) => new Date(Date.now() - days * 86_400_000 + minutes * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const request = (days, departsAfterMinutes = 15) => event('CarrierJumpRequest', {
    CarrierID: CARRIER_ID, CarrierType: 'FleetCarrier', SystemName: 'Somewhere', SystemAddress: 2, DepartureTime: daysAgo(days, departsAfterMinutes),
  }, daysAgo(days));
  try {
    fixture.writeJournal([
      ...sessionStart({ at: daysAgo(30) }),
      event('CarrierStats', { CarrierID: CARRIER_ID, CarrierType: 'FleetCarrier', Callsign: 'N8N-09L', Name: 'Test Carrier' }, daysAgo(30, 1)),
      request(20),
      request(3),
      // Cancelled before it departed: not a jump.
      request(2),
      event('CarrierJumpCancelled', { CarrierID: CARRIER_ID }, daysAgo(2, 5)),
      request(1),
      // Departs after now: not yet.
      request(0, 60),
    ]);
    await fixture.build();
    const carrier = (await fixture.get(`/api/stats/carriers?commander=${fixture.commanderId()}`)).body.carriers.find((row) => row.carrier_id === CARRIER_ID);
    const { perWeek, ...jumps } = carrier.jumps;
    assert.deepEqual(jumps, { total: 3, week: 2, weekCost: null, weekFrom: null, costPerJump: 100_000, costFrom: null });
    // 3 jumps since the first, 20 days ago (under the 8 weeks averaged over).
    assert.ok(Math.abs(perWeek - 3 / (20 / 7)) < 0.01, `${perWeek} a week`);
  } finally {
    await fixture.close();
  }
});

test('carrier upkeep: unknown without a crew list', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([...sessionStart(), event('CarrierLocation', { CarrierID: CARRIER_ID, CarrierType: 'SquadronCarrier', StarSystem: 'Sol', SystemAddress: 1, BodyID: 0 }, T(0, 1))]);
    await fixture.build();
    const carriers = (await fixture.get(`/api/stats/carriers?commander=${fixture.commanderId()}&showUnowned=1`)).body.carriers;
    for (const carrier of carriers) assert.equal(carrier.weekly_upkeep, null);
  } finally {
    await fixture.close();
  }
});
