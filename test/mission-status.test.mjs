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

test('missions: an active mission in the login list that the journal never showed accepted is added from the list', async () => {
  const fixture = await createFixture();
  const massacre = (missionId, faction, killCount) => event('MissionAccepted', {
    Faction: faction, Name: 'Mission_MassacreWing', LocalisedName: 'Kill Pirates', MissionID: missionId, TargetFaction: 'Bad Guys',
    TargetType: '$MissionUtil_FactionTag_Pirate;', TargetType_Localised: 'Pirates', KillCount: killCount, DestinationSystem: 'Target',
    Reward: 5_000_000, Wing: true, Expiry: '2099-01-01T00:00:00Z',
  }, T(1));
  const location = (at) => event('Location', { StarSystem: 'Home', SystemAddress: 7, Docked: true, StationName: 'Port', MarketID: 9, Factions: [] }, at);
  try {
    fixture.writeJournal([
      ...sessionStart(),
      location(T(0)),
      event('Missions', { Active: [], Failed: [], Complete: [] }, T(0)),
      massacre(1, 'Alpha', 40),
      // Missions 2 and 3 are taken here too, but the game doesn't log them before the relog.
      event('Shutdown', {}, T(2)),
    ]);
    // Mission 2 is from mission 1's board (the same expiry); mission 3 isn't. Both far off, so
    // they're still open whenever the test runs.
    const secondsToBoardExpiry = (Date.parse('2099-01-01T00:00:00Z') - Date.parse(T(3))) / 1000;
    fixture.writeJournal([
      ...sessionStart({ at: T(3) }),
      location(T(3)),
      event('Missions', {
        Active: [
          { MissionID: 1, Name: 'Mission_MassacreWing_name', PassengerMission: false, Expires: secondsToBoardExpiry },
          { MissionID: 2, Name: 'Mission_MassacreWing_name', PassengerMission: false, Expires: secondsToBoardExpiry },
          { MissionID: 3, Name: 'Mission_MassacreWing_name', PassengerMission: false, Expires: 3_000_000_000 },
        ],
        Failed: [], Complete: [],
      }, T(3)),
      event('Shutdown', {}, T(4)),
    ]);
    await fixture.build();
    const commander = `commander=${fixture.commanderId()}`;
    const { open } = (await fixture.get(`/api/stats/missions/summary?${commander}`)).body;
    assert.equal(open.count, 3, 'every mission the game lists is open');

    const { rows } = (await fixture.get(`/api/stats/missions/missions?${commander}`)).body;
    const byId = new Map(rows.map((mission) => [mission.mission_id, mission]));
    const unmatched = byId.get(3);
    assert.equal(unmatched.is_from_mission_list, 1);
    assert.equal(unmatched.name, 'Mission_MassacreWing');
    assert.equal(unmatched.category, 'massacre');
    assert.equal(unmatched.is_wing, 1);
    assert.equal(unmatched.origin_station, 'Port');
    assert.equal(unmatched.expiry, '2121-01-25T05:23:00Z', 'the time left counts from the list');
    assert.deepEqual([unmatched.target_faction, unmatched.is_target_inferred], [null, 0]);
    assert.equal(byId.get(1).is_from_mission_list, 0, 'a mission seen accepted keeps its own details');
    const matched = byId.get(2);
    assert.deepEqual([matched.target_faction, matched.target_system, matched.target_type, matched.is_target_inferred, matched.faction, matched.kill_count],
      ['Bad Guys', 'Target', 'Pirates', 1, null, null], 'the target comes from the mission from the same board');

    // The one from the same board joins its stack; the other has a stack of its own.
    const { stacks } = (await fixture.get(`/api/stats/missions/massacre?${commander}`)).body;
    assert.deepEqual(stacks.map((stack) => [stack.targetFaction, stack.totals.missionCount, stack.totals.killsRequired]), [['Bad Guys', 2, 40], [null, 1, 0]]);

    // Completing it gives the game's details, which replace the inferred target.
    fixture.writeJournal([
      ...sessionStart({ at: T(5) }),
      event('MissionCompleted', {
        Faction: 'Beta', Name: 'Mission_MassacreWing_name', LocalisedName: 'Kill Pirates', MissionID: 2, TargetFaction: 'Other Guys', KillCount: 30, Reward: 6_000_000,
      }, T(6)),
      event('Shutdown', {}, T(7)),
    ]);
    await fixture.build();
    const completed = (await fixture.get(`/api/stats/missions/missions?${commander}&status=completed`)).body.rows[0];
    assert.deepEqual(
      [completed.mission_id, completed.title, completed.faction, completed.target_faction, completed.is_target_inferred, completed.kill_count, completed.kills, completed.final_reward],
      [2, 'Kill Pirates', 'Beta', 'Other Guys', 0, 30, 30, 6_000_000],
    );
  } finally {
    await fixture.close();
  }
});

test('missions: a done mission stays open past its expiry until the game drops it; one still being worked on expires', async () => {
  const fixture = await createFixture();
  // The first three expired long ago; the fourth hasn't yet.
  const expiry = '2026-01-02T00:00:00Z';
  const laterExpiry = '2099-01-02T00:00:00Z';
  const massacre = (missionId, faction, missionExpiry = expiry) => event('MissionAccepted', {
    Faction: faction, Name: 'Mission_Massacre', LocalisedName: 'Kill Pirates', MissionID: missionId, TargetFaction: 'Bad Guys',
    TargetType: '$MissionUtil_FactionTag_Pirate;', TargetType_Localised: 'Pirates', KillCount: 20, DestinationSystem: 'Target',
    Reward: 5_000_000, Expiry: missionExpiry,
  }, T(1));
  const redirect = (missionId) => event('MissionRedirected', {
    MissionID: missionId, Name: 'Mission_Massacre', LocalisedName: 'Kill Pirates', NewDestinationStation: 'Port', NewDestinationSystem: 'Home',
    OldDestinationStation: '', OldDestinationSystem: 'Target',
  }, T(2));
  try {
    fixture.writeJournal([
      ...sessionStart(),
      massacre(1, 'Alpha'),
      massacre(2, 'Beta'),
      event('MissionAccepted', {
        Faction: 'Miners', Name: 'Mission_Mining', LocalisedName: 'Mine 10 Gallite', MissionID: 3,
        Commodity: '$Gallite_Name;', Commodity_Localised: 'Gallite', Count: 10, Reward: 1_000_000, Expiry: expiry,
      }, T(1)),
      massacre(4, 'Gamma', laterExpiry),
      redirect(1),
      redirect(4),
      delivery(3, 10, 10),
      event('Shutdown', {}, T(3)),
    ]);
    await fixture.build();
    const commander = `commander=${fixture.commanderId()}`;
    const { stacks } = (await fixture.get(`/api/stats/missions/massacre?${commander}`)).body;
    assert.deepEqual(stacks.map((stack) => [stack.totals.missionCount, stack.totals.redirectedCount, stack.totals.nextExpiry]), [[2, 2, laterExpiry]],
      'the redirected mission past its expiry stays in its stack; the next expiry is the one still ahead');
    const { open, totals } = (await fixture.get(`/api/stats/missions/summary?${commander}`)).body;
    assert.deepEqual([open.count, open.redirected, open.nextExpiry, totals.expired], [3, 3, laterExpiry, 1]);
    const { rows } = (await fixture.get(`/api/stats/missions/missions?${commander}`)).body;
    // Taken at the same moment, so in ID order.
    const statuses = (missionRows) => missionRows.map((mission) => [mission.mission_id, mission.status]).sort(([first], [second]) => first - second);
    assert.deepEqual(statuses(rows), [[1, 'redirected'], [2, 'expired'], [3, 'filled'], [4, 'redirected']]);

    // When the game has let it go, the login list leaves it out.
    fixture.writeJournal([
      ...sessionStart({ at: T(4) }),
      event('Missions', { Active: [{ MissionID: 3, Name: 'Mission_Mining_name', PassengerMission: false, Expires: 0 }], Failed: [], Complete: [] }, T(4)),
      event('Shutdown', {}, T(5)),
    ]);
    await fixture.build();
    const afterLogin = (await fixture.get(`/api/stats/missions/missions?${commander}`)).body.rows;
    assert.deepEqual(statuses(afterLogin), [[1, 'expired'], [2, 'expired'], [3, 'filled'], [4, 'expired']]);
  } finally {
    await fixture.close();
  }
});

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
