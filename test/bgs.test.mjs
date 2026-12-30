import assert from 'node:assert/strict';
import test from 'node:test';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

const T = (minute) => `2026-01-01T00:${String(minute).padStart(2, '0')}:00Z`;

test('bgs: on-foot murders count against the faction in both CommitCrime formats', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([
      ...sessionStart(),
      event('Location', {
        StarSystem: 'Sol', SystemAddress: 10477373803,
        Factions: [{ Name: 'Old Format Faction' }, { Name: 'New Format Faction' }],
      }, T(1)),
      // Before 4.5: the faction is a top-level field.
      event('CommitCrime', { CrimeType: 'onFoot_murder', Faction: 'Old Format Faction', Victim: 'Someone', Bounty: 1000 }, T(2)),
      // From 4.5: the faction is a Jurisdictions entry, next to a Powerplay power's.
      event('CommitCrime', {
        CrimeType: 'onFoot_murder',
        Jurisdictions: [
          { Type: 'Faction', Name: 'New Format Faction', FactionID: 1, Bounty: 4000, Confirmed: true, Hostile: true },
          { Type: 'Power', Name: 'Nakato Kaine', PowerID: 200130, Bounty: 1000, Confirmed: true, Hostile: false },
        ],
      }, T(3)),
      // Other crimes aren't BGS activity.
      event('CommitCrime', {
        CrimeType: 'dockingMinorBlockingLandingPad',
        Jurisdictions: [{ Type: 'Faction', Name: 'New Format Faction', FactionID: 1, Fine: 800, Confirmed: true, Hostile: false }],
      }, T(4)),
      event('Shutdown', {}, T(5)),
    ]);
    await fixture.build();

    const { systems } = (await fixture.get(`/api/stats/bgs/activity?commander=${fixture.commanderId()}`)).body;
    assert.equal(systems.length, 1);
    const totalsByFaction = Object.fromEntries(systems[0].factions.map((faction) => [faction.name, faction.totals]));
    assert.deepEqual(totalsByFaction, {
      'Old Format Faction': { groundMurders: 1 },
      'New Format Faction': { groundMurders: 1 },
    });
  } finally {
    await fixture.close();
  }
});

test('bgs: mission influence is totalled and counted by reward level, manual adjustments only in the total', async () => {
  const fixture = await createFixture();
  try {
    const systemAddress = 10477373803;
    const effect = (faction, influence, trend = 'UpGood') => ({
      Faction: faction, Effects: [], Influence: [{ SystemAddress: systemAddress, Trend: trend, Influence: influence }], Reputation: '+',
    });
    const completeMission = (missionId, effects, minute) => event('MissionCompleted', {
      Faction: 'Giver', Name: 'Mission_Courier_name', MissionID: missionId, FactionEffects: effects,
    }, T(minute));
    fixture.writeJournal([
      ...sessionStart(),
      event('Location', { StarSystem: 'Sol', SystemAddress: systemAddress, Factions: [{ Name: 'Giver' }, { Name: 'Target' }] }, T(1)),
      completeMission(1, [effect('Giver', '++'), effect('Target', '+')], 2),
      completeMission(2, [effect('Giver', '++'), effect('Target', '+++', 'DownBad')], 3),
      completeMission(3, [effect('Giver', '+++++')], 4),
      event('Shutdown', {}, T(5)),
    ]);
    await fixture.build();
    const commanderId = fixture.commanderId();
    fixture.database.prepare(`
      INSERT INTO bgs_adjustments (commander_id, timestamp, system_address, star_system, faction, activity_type, detail, value, created_at, updated_at)
      VALUES (?, ?, ?, 'Sol', 'Giver', 'inf', 'primary', 4, ?, ?)
    `).run(commanderId, T(0), systemAddress, T(6), T(6));

    const { systems } = (await fixture.get(`/api/stats/bgs/activity?commander=${commanderId}`)).body;
    const totalsByFaction = Object.fromEntries(systems[0].factions.map((faction) => [faction.name, faction.totals]));
    assert.deepEqual(totalsByFaction, {
      Giver: { infPrimary: 13, infPrimaryLevels: { 2: 2, 5: 1 } },
      Target: { infSecondary: -2, infSecondaryLevels: { 1: 1, 3: -1 } },
    });
  } finally {
    await fixture.close();
  }
});
