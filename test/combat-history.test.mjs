import assert from 'node:assert/strict';
import test from 'node:test';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

const T = (hour, minute = 0, second = 0) => `2026-01-01T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}Z`;
const RES_DROP = { Type: '$MULTIPLAYER_SCENARIO79_TITLE;', Type_Localised: 'Resource Extraction Site [High]' };
const bounty = (at, { reward = 100_000, faction = 'Earls of Anana', target = 'empire_eagle', pilot = 'Vigus' } = {}) => event('Bounty', {
  Rewards: [{ Faction: faction, Reward: reward }], PilotName: `$npc_name_decorate:#name=${pilot};`, PilotName_Localised: pilot,
  Target: target, TotalReward: reward, VictimFaction: 'Anana Brotherhood',
}, at);

async function withCombatHistory(events, check) {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([...sessionStart({ ship: 'anaconda' }), event('Loadout', { Ship: 'anaconda', ShipName: 'Big Stick', ShipID: 1, Modules: [] }, T(0)), ...events]);
    await fixture.build();
    const get = async (path) => (await fixture.get(`/api/stats/combat-history${path}${path.includes('?') ? '&' : '?'}commander=${fixture.commanderId()}`)).body;
    await check(get, fixture);
  } finally {
    await fixture.close();
  }
}

test('combat history: sessions with their kills, ship, place, rate and how they ended', async () => {
  await withCombatHistory([
    event('Location', { StarSystem: 'Anana' }, T(0, 1)),
    event('SupercruiseDestinationDrop', RES_DROP, T(1)),
    event('ShipTargeted', { TargetLocked: true, ScanStage: 3, PilotName_Localised: 'Vigus', PilotRank: 'Deadly', Ship: 'empire_eagle' }, T(1, 5)),
    bounty(T(1, 10)),
    bounty(T(1, 20), { pilot: 'Unscanned', target: 'thargon' }),
    event('ShieldState', { ShieldsUp: false }, T(1, 25)),
    event('HullDamage', { Health: 0.6, PlayerPilot: true, Fighter: false }, T(1, 26)),
    event('HullDamage', { Health: 0.2, PlayerPilot: false, Fighter: true }, T(1, 27)),
    event('StartJump', { JumpType: 'Supercruise' }, T(1, 59, 50)),
    event('FighterDestroyed', { ID: 1 }, T(1, 59, 55)),
    event('SupercruiseEntry', { StarSystem: 'Anana' }, T(2)),
    // A drop with no kills isn't a session worth keeping.
    event('SupercruiseDestinationDrop', RES_DROP, T(2, 10)),
    event('SupercruiseEntry', { StarSystem: 'Anana' }, T(2, 20)),
    // A kill outside a session starts one, backdated a minute; the game then closes without a Shutdown.
    bounty(T(3)),
    bounty(T(3, 30)),
    ...sessionStart({ ship: 'anaconda', at: T(9) }),
  ], async (get) => {
    const { rows, total } = await get('/sessions?sort=started_at&order=asc');
    assert.equal(total, 2);
    const [res, crashed] = rows;
    assert.equal(res.location, 'Resource Extraction Site [High]');
    assert.equal(res.star_system, 'Anana');
    assert.equal(res.ship_name, 'Big Stick');
    assert.equal(res.ship_type_name, 'Anaconda');
    assert.equal(res.kills, 2);
    assert.equal(res.duration_s, 3600);
    assert.equal(res.kills_per_hour, 2);
    assert.equal(res.credits, 200_000);
    assert.equal(res.shields_down, 1);
    assert.equal(res.lowest_hull, 0.6, 'only the ship’s own hull, not the fighter’s');
    assert.equal(res.fighters_lost, 0, 'a fighter lost to the jump isn’t shot down');
    assert.equal(res.end_reason, 'supercruise');
    assert.equal(crashed.started_at, T(2, 59));
    assert.equal(crashed.ended_at, T(3, 30), 'a session cut short by the game closing ends at its last kill, not the next login');
    assert.equal(crashed.end_reason, 'crash');

    // Filtering sessions by system and ship, with the choices to filter by.
    assert.equal((await get('/sessions?system=Anana&ship=anaconda')).total, 2);
    assert.equal((await get('/sessions?system=Sol')).total, 0);
    const choices = await get('/filters');
    assert.deepEqual(choices.sessions.systems, [{ value: 'Anana', count: 2, label: 'Anana' }]);
    assert.deepEqual(choices.sessions.ships, [{ value: 'anaconda', count: 2, label: 'Anaconda' }]);
    // And kills by your ship.
    assert.deepEqual(choices.kills.ships, [{ value: 'anaconda', count: 4, label: 'Anaconda' }]);
    assert.equal((await get('/kills?ship=anaconda')).total, 4);
    assert.equal((await get('/kills?ship=python')).total, 0);

    const victims = await get('/victims');
    assert.deepEqual(victims.byVictim.map((row) => [row.name, row.kills, row.isThargoid]), [['Imperial Eagle', 3, false], ['Thargon', 1, true]]);
    assert.equal(victims.byRank.find((row) => row.rank === 'Deadly').kills, 3, 'the scanned pilot’s rank, for each of their kills');
    assert.equal(victims.byRank.find((row) => row.rank === null).kills, 1);

    const summary = await get('/summary');
    assert.equal(summary.kills.kills, 4);
    assert.equal(summary.sessions.sessions, 2);
  });
});

test('combat history: dying forfeits unclaimed bounties and bonds, but not Thargoid bonds', async () => {
  await withCombatHistory([
    event('SupercruiseDestinationDrop', RES_DROP, T(1)),
    bounty(T(1, 1), { reward: 1_000, faction: 'Earls of Anana' }),
    bounty(T(1, 2), { reward: 2_000, faction: 'Other Faction' }),
    event('SupercruiseEntry', {}, T(1, 3)),
    // Hand-ins pay a bonus on top; what was paid doesn't matter, only which factions were claimed.
    event('RedeemVoucher', { Type: 'bounty', Amount: 1_400, Factions: [{ Faction: 'Earls of Anana', Amount: 1_400 }] }, T(1, 4)),
    event('FactionKillBond', { Reward: 60_000_000, AwardingFaction: '$faction_PilotsFederation;', AwardingFaction_Localised: 'Pilots\' Federation', VictimFaction: '$faction_Thargoid;', VictimFaction_Localised: 'Thargoids' }, T(1, 5)),
    event('FactionKillBond', { Reward: 5_000, AwardingFaction: 'Kumo Council', VictimFaction: 'Youbee Dominion' }, T(1, 6)),
    event('Died', { KillerName: 'Cmdr Frank', KillerShip: 'corsair', KillerRank: 'Elite' }, T(1, 7)),
    // After death: nothing is owed, so an empty-faction hand-in later clears new vouchers only.
    event('Resurrect', { Option: 'rebuy', Cost: 100, Bankrupt: false }, T(1, 8)),
    bounty(T(1, 10), { reward: 7_000 }),
    event('RedeemVoucher', { Type: 'bounty', Amount: 9_800, Factions: [{ Faction: '', Amount: 9_800 }] }, T(1, 11)),
    bounty(T(1, 12), { reward: 500 }),
    event('SelfDestruct', {}, T(1, 13)),
    event('Died', {}, T(1, 13, 31)),
  ], async (get) => {
    const { rows } = await get('/deaths?sort=timestamp&order=asc');
    assert.equal(rows.length, 2);
    const [byPlayer, selfDestruct] = rows;
    assert.equal(byPlayer.cause, 'player');
    assert.equal(byPlayer.killer_name, 'Frank');
    assert.equal(byPlayer.killer_ship_name, 'Corsair');
    assert.equal(byPlayer.vouchers_lost, 2_000 + 5_000, 'the unclaimed faction’s bounty and the ordinary bond, not the Thargoid bond');
    assert.equal(byPlayer.ship_name, 'Big Stick');
    assert.equal(selfDestruct.cause, 'self_destruct');
    assert.equal(selfDestruct.vouchers_lost, 500);
    // Filtering deaths by your ship, with the choices to filter by.
    assert.deepEqual((await get('/filters')).deaths.ships, [{ value: 'anaconda', count: 2, label: 'Anaconda' }]);
    assert.equal((await get('/deaths?ship=anaconda')).total, 2);
    assert.equal((await get('/deaths?ship=python')).total, 0);
    const summary = await get('/summary');
    assert.equal(summary.deaths.vouchersLost, 7_500);
    assert.deepEqual(summary.deaths.byCause.map((cause) => cause.cause).sort(), ['player', 'self_destruct']);
  });
});

// Since game 4.5 a Bounty's Rewards often lists several factions (the victim was wanted by more
// than one); seen on 202 of 256 kills in a 2026-12-12 AFK massacre run.
test('combat history and missions: a bounty paid by several factions is one kill, worth its TotalReward', async () => {
  const multiFactionBounty = (at) => event('Bounty', {
    Rewards: [{ Faction: 'Earls of Anana', Reward: 1_000 }, { Faction: 'Confederation of Anana', Reward: 300 }, { Faction: 'Denton Patreus', Reward: 50 }],
    PilotName: '$npc_name_decorate:#name=Vigus;', PilotName_Localised: 'Vigus', Target: 'empire_eagle', TotalReward: 1_350, VictimFaction: 'Anana Brotherhood',
  }, at);
  const massacreMission = (missionId, faction, killCount) => event('MissionAccepted', {
    Name: 'Mission_MassacreWing', LocalisedName: 'Kill Anana Brotherhood pirates', MissionID: missionId, Faction: faction,
    TargetFaction: 'Anana Brotherhood', TargetType: '$MissionUtil_FactionTag_Pirate;', TargetType_Localised: 'Pirates', KillCount: killCount,
    DestinationSystem: 'Anana', Reward: 10_000_000, Wing: true, Expiry: '2099-01-01T00:00:00Z', // still open now
  }, T(0, 2));
  await withCombatHistory([
    event('Location', { StarSystem: 'Anana' }, T(0, 1)),
    massacreMission(1, 'Pilots Trade Network', 2),
    massacreMission(2, 'Crimson Armada', 3),
    event('SupercruiseDestinationDrop', RES_DROP, T(1)),
    multiFactionBounty(T(1, 1)),
    multiFactionBounty(T(1, 2)),
    event('SupercruiseEntry', { StarSystem: 'Anana' }, T(1, 3)),
    // Claiming one faction's share leaves the others' owed, and lost on dying.
    event('RedeemVoucher', { Type: 'bounty', Amount: 2_000, Factions: [{ Faction: 'Earls of Anana', Amount: 2_000 }] }, T(1, 4)),
    event('Died', { KillerName: 'Stanley Lenox', KillerShip: 'ferdelance', KillerRank: 'Novice' }, T(1, 5)),
  ], async (get, fixture) => {
    const [session] = (await get('/sessions')).rows;
    assert.equal(session.kills, 2, 'one kill per Bounty, however many factions pay for it');
    assert.equal(session.credits, 2 * 1_350, 'TotalReward, counted once');
    assert.equal((await get('/summary')).kills.bountyCredits, 2 * 1_350);
    const [death] = (await get('/deaths')).rows;
    assert.equal(death.vouchers_lost, 2 * (300 + 50), 'the unclaimed factions’ shares');

    const commanderId = fixture.commanderId();
    const [stack] = (await fixture.get(`/api/stats/missions/massacre?commander=${commanderId}`)).body.stacks;
    assert.deepEqual(stack.factions.map((faction) => [faction.faction, faction.kills]), [['Crimson Armada', 2], ['Pilots Trade Network', 2]],
      'each kill counts once for every issuing faction');
    assert.equal(stack.totals.killsRemaining, 1);
    const [combat] = (await fixture.get(`/api/stats/combat/status?commander=${commanderId}`)).body.commanders;
    assert.equal(combat.kills.total, 2);
  });
});

const thargoidBond = (reward, at) => event('FactionKillBond', {
  Reward: reward, AwardingFaction: '$faction_PilotsFederation;', AwardingFaction_Localised: 'Pilots\' Federation',
  VictimFaction: '$faction_Thargoid;', VictimFaction_Localised: 'Thargoids',
}, at);
const AX_DROP = { Type: '$Warzone_TG_Med:#index=1;', Type_Localised: 'AX Conflict Zone [Medium Intensity]', Threat: 0 };
const AX_BODY = { StarSystem: 'California Sector HR-W d1-28', Body: 'California Sector HR-W d1-28 3', BodyType: 'Planet' };

test('combat history: an AX conflict zone, left and dropped back into, is one session with its Thargoids and wing', async () => {
  await withCombatHistory([
    event('Location', { StarSystem: AX_BODY.StarSystem }, T(0, 1)),
    event('WingJoin', { Others: ['Sabrina'] }, T(0, 2)),
    event('SupercruiseDestinationDrop', AX_DROP, T(1)),
    event('SupercruiseExit', AX_BODY, T(1)),
    event('UnderAttack', { Target: 'You' }, T(1, 1)),
    event('UnderAttack', { Target: 'Fighter' }, T(1, 1, 30)),
    event('SystemsShutdown', {}, T(1, 2)),
    event('WingAdd', { Name: 'Jabba' }, T(1, 3)),
    // Out to supercruise and straight back to the zone's planet: the game logs no drop for that.
    event('SupercruiseEntry', { StarSystem: AX_BODY.StarSystem }, T(1, 9)),
    event('SupercruiseExit', AX_BODY, T(1, 10)),
    thargoidBond(8_000_000, T(1, 12)),
    thargoidBond(80_000, T(1, 13)),
    thargoidBond(123_000, T(1, 14)),
    event('SystemsShutdown', {}, T(1, 20)),
    event('WingLeave', {}, T(1, 25)),
    event('SupercruiseEntry', { StarSystem: AX_BODY.StarSystem }, T(1, 30)),
    // Another drop there later, too late to be the same visit, and with no fight: not kept.
    event('SupercruiseDestinationDrop', AX_DROP, T(1, 50)),
    event('SupercruiseExit', AX_BODY, T(1, 50)),
    event('SupercruiseEntry', { StarSystem: AX_BODY.StarSystem }, T(1, 55)),
    // Being shot at is a fight, even without a kill.
    event('SupercruiseDestinationDrop', RES_DROP, T(3)),
    event('SupercruiseExit', { StarSystem: AX_BODY.StarSystem, Body: 'California Sector HR-W d1-28 4', BodyType: 'Planet' }, T(3)),
    event('UnderAttack', { Target: 'You' }, T(3, 1)),
    event('Docked', { StarSystem: AX_BODY.StarSystem, StationName: 'Port' }, T(3, 5)),
  ], async (get) => {
    const { rows, total } = await get('/sessions?sort=started_at&order=asc');
    assert.equal(total, 2);
    const [ax, res] = rows;
    assert.equal(ax.kind, 'ax_conflict_zone');
    assert.equal(ax.location, 'AX Conflict Zone [Medium Intensity]');
    assert.equal(ax.body, AX_BODY.Body);
    assert.equal(ax.started_at, T(1), 'from the first drop, not the first kill');
    assert.equal(ax.ended_at, T(1, 30));
    assert.equal(ax.kills, 3);
    assert.equal(ax.shutdowns, 2);
    assert.equal(ax.times_attacked, 1, 'only attacks on the commander’s own ship');
    assert.deepEqual(ax.wingmates, ['Sabrina', 'Jabba']);
    assert.equal(res.kind, 'resource_extraction_site');
    assert.equal(res.kills, 0);
    assert.equal(res.times_attacked, 1);
    assert.equal(res.end_reason, 'docked');

    assert.equal((await get('/sessions?kind=ax_conflict_zone')).total, 1);
    const choices = await get('/filters');
    assert.deepEqual(choices.sessions.kinds.map((choice) => choice.value).sort(), ['ax_conflict_zone', 'resource_extraction_site']);
    assert.deepEqual(choices.kills.targets.map((choice) => choice.label), ['Cyclops Interceptor', 'Thargoid (unidentified)', 'Thargoid Scout']);

    // Thargoid variants from the bond's reward; an amount that matches none is unidentified.
    const kills = await get('/kills?sort=timestamp&order=asc');
    assert.equal(kills.total, 3);
    assert.deepEqual(kills.rows.map((kill) => [kill.kind, kill.target_name, kill.session_location, kill.star_system]), [
      ['bond', 'Cyclops Interceptor', 'AX Conflict Zone [Medium Intensity]', AX_BODY.StarSystem],
      ['bond', 'Thargoid Scout', 'AX Conflict Zone [Medium Intensity]', AX_BODY.StarSystem],
      ['bond', 'Thargoid (unidentified)', 'AX Conflict Zone [Medium Intensity]', AX_BODY.StarSystem],
    ]);
    // Victims are chosen by the name shown for them.
    assert.deepEqual((await get('/kills?target=Cyclops%20Interceptor')).rows.map((kill) => kill.reward), [8_000_000]);
    assert.equal((await get('/kills?target=Nothing')).total, 0);
    assert.deepEqual((await get('/kills?sort=reward&order=desc')).rows.map((kill) => kill.reward), [8_000_000, 123_000, 80_000]);
    assert.equal((await get('/kills?kind=bounty')).total, 0);

    // Thargoids are victims alongside ships; ?kind picks bounties or bonds.
    const victims = await get('/victims');
    assert.deepEqual(victims.byVictim.map((row) => [row.name, row.kills, row.isThargoid]).sort(), [
      ['Cyclops Interceptor', 1, true], ['Thargoid (unidentified)', 1, true], ['Thargoid Scout', 1, true],
    ]);
    assert.deepEqual((await get('/victims?kind=bounty')).byVictim, []);
    assert.equal((await get('/victims?kind=bounty')).byFaction.length, 1, 'factions have their own choice');
    assert.deepEqual((await get('/victims?factionKind=bounty')).byFaction, []);
    assert.equal((await get('/victims?factionKind=bond')).byFaction[0].kills, 3);
    assert.equal((await get('/victims?kind=bond')).byVictim.length, 3);

    // An exact time range (one session's) picks out just that session's kills.
    const sessionRange = `from=${encodeURIComponent(ax.started_at)}&to=${encodeURIComponent(ax.ended_at)}`;
    assert.equal((await get(`/kills?${sessionRange}`)).total, 3);
    assert.equal((await get(`/sessions?${sessionRange}`)).total, 1);
  });
});

test('combat history: going back to a zone carries the session on, or starts one there, until leaving the system', async () => {
  await withCombatHistory([
    event('Location', { StarSystem: AX_BODY.StarSystem }, T(0, 1)),
    event('SupercruiseDestinationDrop', AX_DROP, T(1)),
    event('SupercruiseExit', AX_BODY, T(1)),
    thargoidBond(80_000, T(1, 5)),
    event('SupercruiseEntry', { StarSystem: AX_BODY.StarSystem }, T(1, 10)),
    // A drop logged this time: still the same visit.
    event('SupercruiseDestinationDrop', AX_DROP, T(1, 12)),
    event('SupercruiseExit', AX_BODY, T(1, 12)),
    thargoidBond(80_000, T(1, 15)),
    event('SupercruiseEntry', { StarSystem: AX_BODY.StarSystem }, T(1, 20)),
    // Another planet's zone: a new session.
    event('SupercruiseDestinationDrop', AX_DROP, T(1, 22)),
    event('SupercruiseExit', { ...AX_BODY, Body: 'California Sector HR-W d1-28 5' }, T(1, 22)),
    thargoidBond(80_000, T(1, 25)),
    event('SupercruiseEntry', { StarSystem: AX_BODY.StarSystem }, T(1, 30)),
    // Back at that planet after docking to repair: a new session, in the zone, from dropping out there.
    event('Docked', { StarSystem: AX_BODY.StarSystem, StationName: 'Carrier' }, T(1, 32)),
    event('Undocked', { StationName: 'Carrier' }, T(1, 50)),
    event('SupercruiseEntry', { StarSystem: AX_BODY.StarSystem }, T(1, 51)),
    event('SupercruiseExit', { ...AX_BODY, Body: 'California Sector HR-W d1-28 5' }, T(1, 52)),
    thargoidBond(80_000, T(1, 55)),
    // The game closes mid-fight; logging back in there carries on in the zone.
    ...sessionStart({ ship: 'anaconda', at: T(1, 56) }),
    event('Location', { ...AX_BODY, Body: 'California Sector HR-W d1-28 5', Docked: false }, T(1, 56)),
    thargoidBond(80_000, T(1, 57)),
    event('SupercruiseEntry', { StarSystem: AX_BODY.StarSystem }, T(1, 58)),
    // After leaving the system and coming back, the zone isn't known any more.
    event('FSDJump', { StarSystem: 'Elsewhere' }, T(2)),
    event('FSDJump', { StarSystem: AX_BODY.StarSystem }, T(2, 10)),
    event('SupercruiseExit', { ...AX_BODY, Body: 'California Sector HR-W d1-28 5' }, T(2, 12)),
    thargoidBond(80_000, T(2, 15)),
    event('SupercruiseEntry', { StarSystem: AX_BODY.StarSystem }, T(2, 20)),
  ], async (get) => {
    const { rows } = await get('/sessions?sort=started_at&order=asc');
    assert.deepEqual(rows.map((session) => [session.started_at, session.ended_at, session.kills, session.kind, session.body]), [
      [T(1), T(1, 20), 2, 'ax_conflict_zone', AX_BODY.Body],
      [T(1, 22), T(1, 30), 1, 'ax_conflict_zone', 'California Sector HR-W d1-28 5'],
      [T(1, 52), T(1, 55), 1, 'ax_conflict_zone', 'California Sector HR-W d1-28 5'],
      [T(1, 56), T(1, 58), 1, 'ax_conflict_zone', 'California Sector HR-W d1-28 5'],
      [T(2, 14), T(2, 20), 1, null, null],
    ]);
  });
});

test('combat history: only a SelfDestruct one fuse before a death is the commander’s own', async () => {
  await withCombatHistory([
    // A wing mate's, a minute before: not the cause.
    event('SelfDestruct', {}, T(1)),
    event('Died', {}, T(1, 1)),
    // Moments before: not the commander's own either (theirs takes 31 seconds).
    event('SelfDestruct', {}, T(2)),
    event('Died', {}, T(2, 0, 10)),
    event('SelfDestruct', {}, T(3)),
    event('Died', {}, T(3, 0, 31)),
  ], async (get) => {
    const { rows } = await get('/deaths?sort=timestamp&order=asc');
    assert.deepEqual(rows.map((death) => death.cause), ['unknown', 'unknown', 'self_destruct']);
  });
});

test('combat history: death causes, interdictions, the timeline and heatmap', async () => {
  await withCombatHistory([
    event('Died', { KillerName: 'Rackham\'s Peak', KillerShip: 'outpostcivilian' }, T(1)),
    event('Died', { KillerShip: 'thargon' }, T(2)),
    event('Died', { Killers: [{ Name: 'Pirate One', Ship: 'viper', Rank: 'Expert' }, { Name: 'Pirate Two', Ship: 'eagle', Rank: 'Novice' }] }, T(3)),
    event('Died', { KillerName: 'Megan Hays', KillerShip: 'heavysuitai_class3', KillerRank: 'Dangerous' }, T(4)),
    event('HeatDamage', {}, T(4, 59, 50)),
    event('Died', {}, T(5)),
    event('Interdicted', { Submitted: true, Interdictor: 'Pirate', IsPlayer: false }, T(6)),
    event('Interdicted', { Submitted: false, Interdictor: 'Frank', IsPlayer: true, CombatRank: 9 }, T(6, 10)),
    event('EscapeInterdiction', { Interdictor: 'Pirate', IsPlayer: false }, T(6, 20)),
    bounty(T(23, 30)),
  ], async (get) => {
    const { rows } = await get('/deaths?sort=timestamp&order=asc');
    assert.deepEqual(rows.map((death) => [death.cause, death.killer_ship_name]), [
      ['structure', 'Outpost defences'],
      ['thargoid', 'Thargon'],
      ['npc', 'Viper Mk III'],
      ['on_foot', 'NPC soldier'],
      ['heat', null],
    ]);
    assert.equal(rows[2].killer_count, 2);

    // Filtering by cause and killer, and sorting by killer (deaths with no killer last either way).
    assert.deepEqual((await get('/deaths?cause=npc')).rows.map((death) => death.killer_name), ['Pirate One']);
    assert.deepEqual((await get('/deaths?killer=Megan%20Hays')).rows.map((death) => death.cause), ['on_foot']);
    const killerNames = async (order) => (await get(`/deaths?sort=killer&order=${order}`)).rows.map((death) => death.killer_name);
    assert.deepEqual(await killerNames('asc'), ['Megan Hays', 'Pirate One', 'Rackham\'s Peak', null, null]);
    assert.deepEqual(await killerNames('desc'), ['Rackham\'s Peak', 'Pirate One', 'Megan Hays', null, null]);
    const choices = await get('/filters');
    assert.deepEqual(choices.deaths.killers.map((choice) => [choice.value, choice.count]), [['Megan Hays', 1], ['Pirate One', 1], ['Rackham\'s Peak', 1]]);
    assert.equal(choices.deaths.causes.length, 5);

    const summary = await get('/summary');
    const interdictions = Object.fromEntries(summary.interdictions.map((row) => [`${row.outcome}${row.isPlayer ? ' (player)' : ''}`, row.count]));
    assert.deepEqual(interdictions, { submitted: 1, 'pulled_out (player)': 1, escaped: 1 });

    // In UTC+1 the 23:30 kill falls on Friday 2 January at 00:30.
    const { cells } = await get('/heatmap?utcOffset=60');
    assert.deepEqual(cells, [{ weekday: 5, hour: 0, kills: 1 }]);
    const timeline = await get('/timeline?utcOffset=60');
    assert.equal(timeline.bucket, 'day');
    assert.deepEqual(timeline.periods.map((period) => [period.period, period.bountyKills]), [['2026-01-02', 1]]);
  });
});
