import assert from 'node:assert/strict';
import test from 'node:test';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

const T = (minute) => `2026-01-01T00:${String(minute).padStart(2, '0')}:00Z`;
const miningMission = (missionId, count) => event('MissionAccepted', {
  Faction: 'Miners', Name: 'Mission_Mining_Expansion', LocalisedName: `Mine ${count} Gallite`, MissionID: missionId,
  Commodity: '$Gallite_Name;', Commodity_Localised: 'Gallite', Count: count, Reward: 1_000_000, Wing: true, Expiry: '2099-01-01T00:00:00Z',
}, T(1));
const delivery = (missionId, delivered, total) => event('CargoDepot', {
  MissionID: missionId, UpdateType: 'Deliver', CargoType: 'Gallite', Count: delivered, StartMarketID: 0, EndMarketID: 5,
  ItemsCollected: 0, ItemsDelivered: delivered, TotalItemsToDeliver: total, Progress: 0,
}, T(2));

test('missions: a cargo mission with everything delivered is filled until it’s handed in', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([
      ...sessionStart(),
      event('Loadout', { Ship: 'panthermkii', ShipID: 1, ShipName: 'Rock Hauler', CargoCapacity: 784, Modules: [] }, T(1)),
      miningMission(1, 700),
      miningMission(2, 600),
      miningMission(3, 500),
      delivery(1, 700, 700),
      // Part of one: still active.
      delivery(2, 200, 600),
      event('Shutdown', {}, T(3)),
    ]);
    await fixture.build();
    const commander = `commander=${fixture.commanderId()}`;
    const { missions, currentShips } = (await fixture.get(`/api/stats/missions/cargo?${commander}`)).body;
    assert.deepEqual(missions.map((mission) => [mission.mission_id, mission.status, mission.remaining]), [[1, 'filled', 0], [2, 'active', 400], [3, 'active', 500]]);
    // The ship being flown, for the overview's trips left.
    assert.deepEqual(currentShips.map((ship) => [ship.shipName, ship.cargoCapacity]), [['Rock Hauler', 784]]);
    const { open } = (await fixture.get(`/api/stats/missions/summary?${commander}`)).body;
    assert.equal(open.redirected, 1, 'a filled mission is ready to turn in');

    // Handed in, it's completed like any other.
    fixture.writeJournal([
      ...sessionStart({ at: T(4) }),
      event('MissionCompleted', { Faction: 'Miners', Name: 'Mission_Mining_Expansion_name', MissionID: 1, Commodity: '$Gallite_Name;', Count: 700, Reward: 1_000_000 }, T(5)),
      event('Shutdown', {}, T(6)),
    ]);
    await fixture.build();
    const afterHandIn = (await fixture.get(`/api/stats/missions/cargo?${commander}`)).body.missions;
    assert.deepEqual(afterHandIn.map((mission) => mission.mission_id), [2, 3]);
  } finally {
    await fixture.close();
  }
});
