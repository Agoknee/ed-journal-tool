import assert from 'node:assert/strict';
import test from 'node:test';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

// A time on the test day; seconds past 59 carry into the minutes.
const T = (hour, minute = 0, second = 0) => new Date(Date.UTC(2026, 0, 1, hour, minute, second)).toISOString().replace('.000Z', 'Z');
const RING = 'Peng A 7 A Ring';
const dropIntoRing = (at, body = RING) => event('SupercruiseExit', { StarSystem: 'Peng', Body: body, BodyType: 'PlanetaryRing' }, at);
const leave = (at) => event('SupercruiseEntry', { StarSystem: 'Peng' }, at);
const prospect = (at, materials, motherlode = null) => event('ProspectedAsteroid', {
  Materials: materials.map((name) => ({ Name: name, Proportion: 10 })),
  ...(motherlode ? { MotherlodeMaterial: motherlode } : {}),
  Content: '$AsteroidMaterialContent_High;', Content_Localised: 'Material Content: High', Remaining: 100,
}, at);
const crack = (at) => event('AsteroidCracked', { Body: RING }, at);
const refine = (at, type) => event('MiningRefined', { Type: `$${type.toLowerCase()}_name;`, Type_Localised: type }, at);
/** Tonnes of one commodity, one every 10 seconds from a start time. */
const refineMany = (hour, minute, type, count, second = 0) => Array.from({ length: count }, (unused, index) => refine(T(hour, minute, second + index * 10), type));
const launch = (at, type) => event('LaunchDrone', { Type: type }, at);

async function withMining(events, check) {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([
      ...sessionStart({ ship: 'corsair' }),
      event('Loadout', { Ship: 'corsair', ShipName: 'Digger', ShipID: 1, CargoCapacity: 256, Modules: [] }, T(0)),
      event('Location', { StarSystem: 'Peng', Docked: false }, T(0, 0, 1)),
      ...events,
    ]);
    await fixture.build();
    const get = async (path) => (await fixture.get(`/api/stats/mining${path}${path.includes('?') ? '&' : '?'}commander=${fixture.commanderId()}`)).body;
    await check(get, fixture);
  } finally {
    await fixture.close();
  }
}

test('mining: a core rock, its yield, the next rock’s cycle, and laser mining after', async () => {
  await withMining([
    dropIntoRing(T(1)),
    launch(T(1, 2), 'Prospector'),
    prospect(T(1, 2, 10), ['Bertrandite']),
    launch(T(1, 4), 'Prospector'),
    prospect(T(1, 4, 10), ['Bertrandite', 'Gold'], 'Platinum'),
    crack(T(1, 6, 30)),
    launch(T(1, 7), 'Collection'),
    ...refineMany(1, 7, 'Platinum', 6),
    refine(T(1, 8, 5), 'Gold'),
    // A late fragment with nothing in between still belongs to the rock.
    refine(T(1, 20), 'Platinum'),
    // The next core: found while nothing else came in, cracked, then laser mining something it didn't list.
    prospect(T(1, 25), ['Painite'], 'Painite'),
    crack(T(1, 27)),
    ...refineMany(1, 27, 'Painite', 3),
    refine(T(1, 30), 'Osmium'),
    refine(T(1, 30, 30), 'Painite'),
    leave(T(1, 40)),
    // A ring visited without mining isn't a session.
    dropIntoRing(T(2)),
    leave(T(2, 5)),
  ], async (get) => {
    const sessions = await get('/sessions');
    assert.equal(sessions.total, 1);
    const [session] = sessions.rows;
    assert.equal(session.body, RING);
    assert.equal(session.ship_type_name, 'Corsair');
    assert.equal(session.ship_name, 'Digger');
    assert.equal(session.tonnes, 13);
    assert.equal(session.core_tonnes, 11, 'the first rock’s 8 (gold too, which it listed) and the second’s 3');
    assert.equal(session.laser_tonnes, 2, 'osmium the second rock didn’t list, and painite after it');
    assert.equal(session.cores, 2);
    assert.equal(session.prospects, 3);
    assert.equal(session.prospectors, 2);
    assert.equal(session.collectors, 1);
    assert.equal(session.end_reason, 'supercruise');
    assert.equal(session.active_seconds, 40 * 60);
    assert.deepEqual(session.commodities.map((commodity) => commodity.name), ['Platinum', 'Painite', 'Gold', 'Osmium']);

    const cores = (await get('/cores?sort=cracked_at&order=asc')).rows;
    assert.equal(cores.length, 2);
    const [first, second] = cores;
    assert.equal(first.material_name, 'Platinum');
    assert.equal(first.content, 'High');
    assert.equal(first.tonnes, 7);
    assert.equal(first.other_tonnes, 1);
    assert.equal(first.collectors, 1);
    assert.equal(first.is_first_in_ring, 1);
    assert.equal(first.cycle_seconds, 6 * 60 + 30, 'from dropping in to the crack');
    assert.equal(first.find_seconds, 4 * 60 + 10);
    assert.equal(first.crack_seconds, 2 * 60 + 20);
    assert.equal(first.prospects_to_find, 2);
    assert.equal(first.collecting_seconds, 13 * 60 + 30);
    assert.equal(second.is_first_in_ring, 0);
    assert.equal(second.cycle_seconds, 7 * 60, 'from the first rock’s last fragment');
    assert.equal(second.tonnes, 3);

    const summary = await get('/summary');
    assert.deepEqual(summary.tonnes, { total: 13, core: 11, laser: 2, surface: 0 });
    assert.equal(summary.cores.count, 2);
    assert.equal(summary.cores.yield.best.material, 'Platinum');
    assert.deepEqual(summary.cores.byMaterial.map((material) => [material.name, material.cores, material.best]), [['Painite', 1, 3], ['Platinum', 1, 7]]);

    assert.deepEqual((await get('/commodities?method=laser')).commodities.map((row) => [row.name, row.total]), [['Osmium', 1], ['Painite', 1]]);
    assert.equal((await get('/sessions?method=surface')).total, 0);
    assert.equal((await get('/sessions?material=osmium')).total, 1);
    assert.equal((await get('/cores?material=painite')).total, 1);
    assert.equal((await get(`/cores/summary?session=${session.id}`)).count, 2);
  });
});

test('mining: a rock’s window closes on prospecting after its fragments stop', async () => {
  await withMining([
    dropIntoRing(T(1)),
    prospect(T(1, 1), ['Gold'], 'Platinum'),
    crack(T(1, 3)),
    ...refineMany(1, 4, 'Platinum', 4),
    // Prospecting with nothing coming in for 2 minutes: looking for another rock, so what's refined
    // next is laser mining, even of the same material.
    prospect(T(1, 8), ['Platinum']),
    ...refineMany(1, 9, 'Platinum', 5),
    leave(T(1, 15)),
  ], async (get) => {
    const [rock] = (await get('/cores')).rows;
    assert.equal(rock.tonnes, 4);
    const [session] = (await get('/sessions')).rows;
    assert.equal(session.core_tonnes, 4);
    assert.equal(session.laser_tonnes, 5);
  });
});

test('mining: an unprospected rock is what’s refined most after the crack', async () => {
  await withMining([
    dropIntoRing(T(1)),
    crack(T(1, 2)),
    refine(T(1, 3), 'Bromellite'),
    ...refineMany(1, 3, 'Low Temperature Diamonds', 4, 5),
    leave(T(1, 10)),
  ], async (get) => {
    const [rock] = (await get('/cores')).rows;
    assert.equal(rock.material_name, 'Low Temperature Diamonds');
    assert.equal(rock.is_prospected, false);
    assert.equal(rock.tonnes, 4);
    assert.equal(rock.other_tonnes, 1);
  });
});

test('mining: time away is left out of a session’s time and of the core cycle it falls in', async () => {
  await withMining([
    dropIntoRing(T(1)),
    prospect(T(1, 1), [], 'Platinum'),
    crack(T(1, 2)),
    ...refineMany(1, 3, 'Platinum', 2),
    // Away for an hour, then back to find and crack another rock.
    prospect(T(2, 10), [], 'Platinum'),
    crack(T(2, 12)),
    ...refineMany(2, 13, 'Platinum', 2),
    prospect(T(2, 20), [], 'Platinum'),
    crack(T(2, 22)),
    leave(T(2, 30)),
  ], async (get) => {
    const [session] = (await get('/sessions')).rows;
    // 90 minutes in all; the gap from the last tonne (1:03:10) to 2:10 counts 30 of its minutes.
    const gap = 66 * 60 + 50;
    assert.equal(session.idle_seconds, gap - 30 * 60, 'only the part of the gap past 30 minutes is away');
    assert.equal(session.active_seconds, 90 * 60 - (gap - 30 * 60));
    const cores = (await get('/cores?sort=cracked_at&order=asc')).rows;
    assert.equal(cores[1].cycle_seconds, null, 'the hour away was in its cycle');
    assert.equal(cores[2].cycle_seconds, 22 * 60 - (13 * 60 + 10), 'what came after still counts');
  });
});

test('mining: moving to another spot in the same ring carries the session on', async () => {
  await withMining([
    dropIntoRing(T(1)),
    prospect(T(1, 1), ['Painite']),
    refine(T(1, 2), 'Painite'),
    leave(T(1, 10)),
    dropIntoRing(T(1, 15)),
    refine(T(1, 16), 'Painite'),
    leave(T(1, 20)),
  ], async (get) => {
    const { total, rows } = await get('/sessions');
    assert.equal(total, 1);
    assert.equal(rows[0].tonnes, 2);
    assert.equal(rows[0].laser_tonnes, 2);
  });
});

test('mining: surface mining in the Rhino, and its cargo lost with the SRV after logging back in', async () => {
  await withMining([
    event('Touchdown', { Body: 'Col 285 7 a', StarSystem: 'Col 285' }, T(1)),
    event('LaunchSRV', { SRVType: 'mev_rhino', SRVType_Localised: 'Rhino', ID: 1 }, T(1, 1)),
    refine(T(1, 5), 'Tritium'),
    refine(T(1, 6), 'Tritium'),
    event('Shutdown', {}, T(1, 30)),
    ...sessionStart({ ship: 'mev_rhino', shipId: 1, at: T(3) }),
    event('SRVDestroyed', { SRVType: 'mev_rhino', ID: 1 }, T(3, 5)),
  ], async (get) => {
    const { total, rows } = await get('/sessions');
    assert.equal(total, 1);
    const [session] = rows;
    assert.equal(session.kind, 'surface');
    assert.equal(session.body, 'Col 285 7 a');
    assert.equal(session.ship_type_name, 'SRV Rhino');
    assert.equal(session.surface_tonnes, 2);
    assert.equal(session.lost_tonnes, 2);
    const summary = await get('/summary');
    assert.deepEqual([summary.losses.tonnes, summary.losses.destroyed], [2, 2]);
    assert.equal(summary.losses.recent[0].vessel, 'srv');
  });
});

test('mining: the Rhino’s hull as last logged on this drive, not the ship’s or fighter’s', async () => {
  const launchRhino = (at) => event('LaunchSRV', { SRVType: 'mev_rhino', SRVType_Localised: 'SRV Rhino', ID: 1, PlayerControlled: true }, at);
  await withMining([
    event('HullDamage', { Health: 0.5, PlayerPilot: true, Fighter: false }, T(0, 50)),
    event('Touchdown', { Body: 'Col 285 7 a', StarSystem: 'Col 285' }, T(1)),
    launchRhino(T(1, 1)),
    refine(T(1, 5), 'Alexandrite'),
    event('HullDamage', { Health: 0.21, PlayerPilot: true }, T(1, 6)),
    event('HullDamage', { Health: 0.4, PlayerPilot: false }, T(1, 7)),
  ], async (get, fixture) => {
    let [status] = (await get('/status')).commanders;
    assert.equal(status.srvHull.health, 0.21);

    // Docked and out again: a new drive, nothing logged yet.
    fixture.writeJournal([
      ...sessionStart({ ship: 'mev_rhino', shipId: 1, at: T(2) }),
      event('DockSRV', { SRVType: 'mev_rhino', ID: 1 }, T(2, 1)),
      launchRhino(T(2, 3)),
    ]);
    await fixture.build();
    [status] = (await get('/status')).commanders;
    assert.equal(status.srvHull, null);
  });
});

test('mining: the Rhino’s session shows from its launch, and a drive without mining isn’t kept', async () => {
  const launchRhino = (at) => event('LaunchSRV', { SRVType: 'mev_rhino', SRVType_Localised: 'SRV Rhino', ID: 1, PlayerControlled: true }, at);
  await withMining([
    event('Touchdown', { Body: 'Col 285 7 a', StarSystem: 'Col 285' }, T(1)),
    launchRhino(T(1, 1)),
  ], async (get, fixture) => {
    fixture.database.exec('UPDATE journal_files SET is_active = 1');
    const [status] = (await get('/status')).commanders;
    assert.deepEqual([status.session.kind, status.session.is_open, status.session.started_at], ['surface', true, T(1, 1)], 'placing rigs, nothing refined yet');

    fixture.writeJournal([
      ...sessionStart({ ship: 'mev_rhino', shipId: 1, at: T(2) }),
      event('DockSRV', { SRVType: 'mev_rhino', ID: 1 }, T(2, 30)),
    ]);
    await fixture.build();
    assert.equal((await get('/sessions')).total, 0, 'docked without refining anything');
  });
});

test('mining: launching the Rhino again soon after docking it carries the session on', async () => {
  const launchRhino = (at) => event('LaunchSRV', { SRVType: 'mev_rhino', SRVType_Localised: 'SRV Rhino', ID: 1, PlayerControlled: true }, at);
  const dockRhino = (at) => event('DockSRV', { SRVType: 'mev_rhino', ID: 1 }, at);
  await withMining([
    event('Touchdown', { Body: 'Col 285 7 a', StarSystem: 'Col 285' }, T(1)),
    launchRhino(T(1, 1)),
    refine(T(1, 5), 'Alexandrite'),
    dockRhino(T(1, 10)),
    // Unloaded and back out within ten minutes: the same session.
    launchRhino(T(1, 15)),
    refine(T(1, 20), 'Alexandrite'),
    dockRhino(T(1, 30)),
    // Back out much later: a new session.
    launchRhino(T(2, 0)),
    refine(T(2, 5), 'Alexandrite'),
  ], async (get) => {
    const { total, rows } = await get('/sessions?sort=started&direction=asc');
    assert.equal(total, 2);
    const byStart = [...rows].sort((first, second) => first.started_at.localeCompare(second.started_at));
    assert.deepEqual(byStart.map((session) => [session.started_at, session.surface_tonnes, session.end_reason]), [
      [T(1, 1), 2, 'srv_docked'],
      [T(2, 0), 1, null],
    ]);
  });
});

test('mining: two Rhinos out at once, walked between, are one surface session until the last docks', async () => {
  const launchRhino = (at, id) => event('LaunchSRV', { SRVType: 'mev_rhino', SRVType_Localised: 'SRV Rhino', ID: id, PlayerControlled: true }, at);
  const dockRhino = (at, id) => event('DockSRV', { SRVType: 'mev_rhino', ID: id }, at);
  const getInto = (at, id, isSrv = true) => event('Embark', { SRV: isSrv, Taxi: false, Multicrew: false, ID: id, OnPlanet: true }, at);
  const getOut = (at, id, isSrv = true) => event('Disembark', { SRV: isSrv, Taxi: false, Multicrew: false, ID: id, OnPlanet: true }, at);
  await withMining([
    event('Touchdown', { Body: 'Col 285 7 a', StarSystem: 'Peng' }, T(1)),
    launchRhino(T(1, 1), 46),
    refine(T(1, 5), 'Tritium'),
    event('HullDamage', { Health: 0.39, PlayerPilot: true }, T(1, 6)),
    // Out of A, back to the ship, and B launched.
    getOut(T(1, 10), 46),
    getInto(T(1, 12), 1, false),
    launchRhino(T(1, 20), 47),
    refine(T(1, 25), 'Tritium'),
    // Walked over to A.
    getOut(T(1, 30), 47),
    getInto(T(1, 31), 46),
    refine(T(1, 35), 'Tritium'),
    dockRhino(T(1, 40), 46),
    // Out of the ship and into B: still the same drive.
    getOut(T(1, 45), 1, false),
    getInto(T(1, 50), 47),
    refine(T(1, 55), 'Tritium'),
    dockRhino(T(2), 47),
  ], async (get) => {
    const { rows } = await get('/sessions');
    assert.deepEqual(rows.map((session) => [session.kind, session.started_at, session.surface_tonnes, session.laser_tonnes, session.end_reason]), [
      ['surface', T(1, 1), 4, 0, 'srv_docked'],
    ]);
  });

  // A Scarab is no Rhino; a Rhino still out after a relog on foot becomes one when it refines.
  await withMining([
    event('Touchdown', { Body: 'Col 285 7 a', StarSystem: 'Peng' }, T(1)),
    event('LaunchSRV', { SRVType: 'testbuggy', SRVType_Localised: 'SRV Scarab', ID: 5 }, T(1, 1)),
    getOut(T(1, 5), 5),
    getInto(T(1, 6), 5),
    event('Music', { MusicTrack: 'MainMenu' }, T(1, 10)),
  ], async (get, fixture) => {
    fixture.database.exec('UPDATE journal_files SET is_active = 1');
    assert.equal((await get('/status')).commanders.length, 0, 'no session in the Scarab');
    fixture.writeJournal([
      ...sessionStart({ ship: 'flightsuit', at: T(2) }),
      getInto(T(2, 1), 46),
      refine(T(2, 2), 'Tritium'),
      refine(T(2, 3), 'Tritium'),
    ]);
    await fixture.build();
    const { rows } = await get('/sessions');
    assert.deepEqual(rows.map((session) => [session.kind, session.surface_tonnes, session.laser_tonnes]), [['surface', 2, 0]]);
  });

  // Out of the Rhino, quit on foot, and back in it soon after logging in: the same drive.
  await withMining([
    event('Touchdown', { Body: 'Col 285 7 a', StarSystem: 'Peng' }, T(1)),
    launchRhino(T(1, 1), 46),
    refine(T(1, 5), 'Tritium'),
    getOut(T(1, 6), 46),
    event('Music', { MusicTrack: 'MainMenu' }, T(1, 8)),
  ], async (get, fixture) => {
    fixture.writeJournal([
      ...sessionStart({ ship: 'flightsuit', at: T(1, 12) }),
      event('Location', { StarSystem: 'Peng', Body: 'Col 285 7 a', BodyType: 'Planet' }, T(1, 12)),
      getInto(T(1, 13), 46),
      refine(T(1, 15), 'Tritium'),
    ]);
    await fixture.build();
    const { rows } = await get('/sessions');
    assert.deepEqual(rows.map((session) => [session.kind, session.started_at, session.surface_tonnes]), [['surface', T(1, 1), 2]]);
  });
});

test('mining: each Rhino’s mined cargo is its own: lost with it, or into the ship when it docks', async () => {
  const launchRhino = (at, id) => event('LaunchSRV', { SRVType: 'mev_rhino', SRVType_Localised: 'SRV Rhino', ID: id, PlayerControlled: true }, at);
  const getOut = (at, id) => event('Disembark', { SRV: true, ID: id, OnPlanet: true }, at);
  const getInto = (at, id) => event('Embark', { SRV: true, ID: id, OnPlanet: true }, at);
  await withMining([
    event('Touchdown', { Body: 'Col 285 7 a', StarSystem: 'Peng' }, T(1)),
    launchRhino(T(1, 1), 46),
    ...refineMany(1, 2, 'Tritium', 3),
    getOut(T(1, 10), 46),
    launchRhino(T(1, 20), 47),
    ...refineMany(1, 21, 'Tritium', 2),
    event('SRVDestroyed', { SRVType: 'mev_rhino', ID: 47 }, T(1, 25)),
    getInto(T(1, 30), 46),
    event('DockSRV', { SRVType: 'mev_rhino', ID: 46 }, T(1, 35)),
    // Then the ship is lost: only A's tonnes, now in it, are there to lose.
    event('Died', {}, T(1, 40)),
  ], async (get) => {
    const summary = await get('/summary');
    assert.deepEqual(summary.losses.recent.map((loss) => [loss.vessel, loss.tonnes]).sort(), [['ship', 3], ['srv', 2]]);
  });

  // Killed in a full Rhino: the commander rejoins at the ship with its cargo; the Rhino held 72 t.
  await withMining([
    dropIntoRing(T(0, 30)),
    ...refineMany(0, 31, 'Painite', 4),
    leave(T(0, 50)),
    event('Touchdown', { Body: 'Col 285 7 a', StarSystem: 'Peng' }, T(1)),
    launchRhino(T(1, 1), 46),
    ...Array.from({ length: 75 }, (unused, index) => refine(T(1, 2, index), 'Tritium')),
    event('SRVDestroyed', { SRVType: 'mev_rhino', ID: 46 }, T(1, 30)),
    event('Died', {}, T(1, 30)),
    event('Resurrect', { Option: 'rejoin', Cost: 0 }, T(1, 31)),
  ], async (get) => {
    const summary = await get('/summary');
    assert.deepEqual(summary.losses.recent.map((loss) => [loss.vessel, loss.tonnes]), [['srv', 72]]);
  });
});

test('mining: the hull shown is the driven Rhino’s own', async () => {
  const launchRhino = (at, id) => event('LaunchSRV', { SRVType: 'mev_rhino', SRVType_Localised: 'SRV Rhino', ID: id, PlayerControlled: true }, at);
  const getOut = (at, id) => event('Disembark', { SRV: true, ID: id, OnPlanet: true }, at);
  const getInto = (at, id) => event('Embark', { SRV: true, ID: id, OnPlanet: true }, at);
  await withMining([
    event('Touchdown', { Body: 'Col 285 7 a', StarSystem: 'Peng' }, T(1)),
    launchRhino(T(1, 1), 46),
    event('HullDamage', { Health: 0.19, PlayerPilot: true }, T(1, 6)),
    getOut(T(1, 10), 46),
    launchRhino(T(1, 20), 47),
    event('HullDamage', { Health: 0.78, PlayerPilot: true }, T(1, 21)),
    getOut(T(1, 22), 47),
    getInto(T(1, 25), 46),
  ], async (get) => {
    const [status] = (await get('/status')).commanders;
    assert.equal(status.srvHull.health, 0.19, 'back in A, not B’s');
  });
});

test('mining: the live status numbers the Rhinos out in launch order, each with its cargo', async () => {
  const launchRhino = (at, id) => event('LaunchSRV', { SRVType: 'mev_rhino', SRVType_Localised: 'SRV Rhino', ID: id, PlayerControlled: true }, at);
  const dockRhino = (at, id) => event('DockSRV', { SRVType: 'mev_rhino', ID: id }, at);
  const getOut = (at, id) => event('Disembark', { SRV: true, ID: id, OnPlanet: true }, at);
  const getInto = (at, id) => event('Embark', { SRV: true, ID: id, OnPlanet: true }, at);
  const srvCargo = (at, count) => event('Cargo', { Vessel: 'SRV', Count: count }, at);
  const bothOut = [
    event('Touchdown', { Body: 'Col 285 7 a', StarSystem: 'Peng' }, T(1)),
    launchRhino(T(1, 1), 46),
    srvCargo(T(1, 1, 5), 0),
    ...refineMany(1, 2, 'Tritium', 3),
    srvCargo(T(1, 3), 3),
    getOut(T(1, 10), 46),
    launchRhino(T(1, 20), 47),
    srvCargo(T(1, 20, 5), 0),
    ...refineMany(1, 21, 'Tritium', 2),
    srvCargo(T(1, 22), 2),
    getOut(T(1, 25), 47),
    getInto(T(1, 26), 46),
  ];
  const rhinosOf = async (get) => (await get('/status')).commanders[0].rhinos;
  await withMining(bothOut, async (get) => {
    assert.deepEqual(await rhinosOf(get), [
      { number: 1, cargo: 3, isCurrent: true, isUnconfirmed: false },
      { number: 2, cargo: 2, isCurrent: false, isUnconfirmed: false },
    ], 'back in #1, the first launched');
  });

  // #2 docks and goes out again: #1 keeps its number, and the relaunch takes the free #2.
  const relaunched = [...bothOut, getOut(T(1, 27), 46), getInto(T(1, 28), 47), dockRhino(T(1, 30), 47), launchRhino(T(1, 32), 47), srvCargo(T(1, 32, 5), 0)];
  await withMining(relaunched, async (get) => {
    assert.deepEqual(await rhinosOf(get), [
      { number: 1, cargo: 3, isCurrent: false, isUnconfirmed: false },
      { number: 2, cargo: 0, isCurrent: true, isUnconfirmed: false },
    ]);
  });

  // Both docked: numbering starts again.
  await withMining([...relaunched, dockRhino(T(1, 40), 47), getInto(T(1, 41), 46), dockRhino(T(1, 45), 46), launchRhino(T(1, 50), 47)], async (get) => {
    assert.deepEqual(await rhinosOf(get), [{ number: 1, cargo: null, isCurrent: true, isUnconfirmed: false }]);
  });

  // #2 never seen to dock, and a new drive hours later: it isn't listed, and the launch is #1.
  await withMining([...bothOut, event('Shutdown', {}, T(1, 30))], async (get, fixture) => {
    fixture.writeJournal([
      ...sessionStart({ ship: 'corsair', shipId: 1, at: T(9) }),
      launchRhino(T(9, 5), 46),
    ]);
    await fixture.build();
    assert.deepEqual(await rhinosOf(get), [{ number: 1, cargo: null, isCurrent: true, isUnconfirmed: false }]);
  });
});

test('mining: after a relog the other Rhinos are unconfirmed, and one that went is left behind at its next launch', async () => {
  const launchRhino = (at, id) => event('LaunchSRV', { SRVType: 'mev_rhino', SRVType_Localised: 'SRV Rhino', ID: id, PlayerControlled: true }, at);
  const dockRhino = (at, id) => event('DockSRV', { SRVType: 'mev_rhino', ID: id }, at);
  const getOut = (at, id) => event('Disembark', { SRV: true, ID: id, OnPlanet: true }, at);
  const getInto = (at, id) => event('Embark', { SRV: true, ID: id, OnPlanet: true }, at);
  const twoRhinosOut = [
    event('Touchdown', { Body: 'Col 285 7 a', StarSystem: 'Peng' }, T(1)),
    launchRhino(T(1, 1), 46),
    ...refineMany(1, 2, 'Tritium', 5),
    getOut(T(1, 10), 46),
    launchRhino(T(1, 20), 47),
    ...refineMany(1, 21, 'Water', 2),
    getOut(T(1, 25), 47),
    getInto(T(1, 26), 46),
    event('Music', { MusicTrack: 'MainMenu' }, T(1, 30)),
  ];

  // Logged back in in A: B is unconfirmed (it was gone, five times in game), so A docking ends the
  // drive. B's bay launching (empty) then counts its 2 t as left behind, in the drive it carries on.
  await withMining(twoRhinosOut, async (get, fixture) => {
    fixture.writeJournal([
      ...sessionStart({ ship: 'MEV_Rhino', shipId: 46, at: T(1, 32) }),
      refine(T(1, 33), 'Tritium'),
    ]);
    await fixture.build();
    assert.deepEqual((await get('/status')).commanders[0].rhinos.map((rhino) => [rhino.number, rhino.isCurrent, rhino.isUnconfirmed]), [
      [1, true, false],
      [2, false, true],
    ]);
    fixture.writeJournal([
      ...sessionStart({ ship: 'MEV_Rhino', shipId: 46, at: T(1, 34) }),
      dockRhino(T(1, 35), 46),
      event('Shutdown', {}, T(1, 36)),
    ]);
    await fixture.build();
    assert.equal((await get('/sessions')).rows[0].end_reason, 'srv_docked', 'unconfirmed B doesn’t keep it open');
    fixture.writeJournal([
      ...sessionStart({ ship: 'corsair', shipId: 1, at: T(1, 38) }),
      launchRhino(T(1, 39), 47),
    ]);
    await fixture.build();
    const summary = await get('/summary');
    assert.deepEqual(summary.losses.recent.map((loss) => [loss.kind, loss.vessel, loss.name, loss.tonnes]), [['left_behind', 'srv', 'Water', 2]]);
    const { rows } = await get('/sessions');
    assert.deepEqual(rows.map((session) => [session.started_at, session.end_reason, session.lost_tonnes]), [[T(1, 1), null, 2]], 'carried on after the dock');
    assert.deepEqual((await get('/status')).commanders[0].rhinos, [{ number: 1, cargo: null, isCurrent: true, isUnconfirmed: false }]);
  });

  // Logged back in in A, and B was still there after all: getting into it confirms it, and its
  // cargo goes into the ship when it docks, nothing lost.
  await withMining(twoRhinosOut, async (get, fixture) => {
    fixture.writeJournal([
      ...sessionStart({ ship: 'MEV_Rhino', shipId: 46, at: T(1, 32) }),
      getOut(T(1, 33), 46),
      getInto(T(1, 34), 47),
    ]);
    await fixture.build();
    assert.deepEqual((await get('/status')).commanders[0].rhinos.map((rhino) => [rhino.number, rhino.isUnconfirmed]), [[1, false], [2, false]]);
    fixture.writeJournal([
      ...sessionStart({ ship: 'MEV_Rhino', shipId: 47, at: T(1, 35) }),
      dockRhino(T(1, 36), 47),
      event('Died', {}, T(1, 40)),
    ]);
    await fixture.build();
    const summary = await get('/summary');
    assert.equal(summary.losses.leftBehind, 0);
  });

  // Logged back in on foot: both are still listed, and B's 2 t go into the ship when it docks.
  await withMining([...twoRhinosOut.slice(0, -1), getOut(T(1, 28), 46), event('Music', { MusicTrack: 'MainMenu' }, T(1, 30))], async (get, fixture) => {
    fixture.writeJournal([
      ...sessionStart({ ship: 'ExplorationSuit_Class5', shipId: 4293000002, at: T(1, 32) }),
      event('Location', { StarSystem: 'Peng', Body: 'Col 285 7 a', BodyType: 'Planet' }, T(1, 32)),
    ]);
    await fixture.build();
    fixture.writeJournal([
      ...sessionStart({ ship: 'ExplorationSuit_Class5', shipId: 4293000002, at: T(1, 33) }),
      event('Location', { StarSystem: 'Peng', Body: 'Col 285 7 a', BodyType: 'Planet' }, T(1, 33)),
      getInto(T(1, 34), 47),
      refine(T(1, 35), 'Water'),
      dockRhino(T(1, 36), 47),
      event('Died', {}, T(1, 40)),
    ]);
    await fixture.build();
    const summary = await get('/summary');
    assert.equal(summary.losses.leftBehind, 0);
    assert.deepEqual(summary.losses.recent.map((loss) => [loss.kind, loss.vessel, loss.name, loss.tonnes]).sort(), [
      ['destroyed', 'ship', 'Water', 3],
      ['destroyed', 'srv', 'Tritium', 5],
    ], 'A never docked, so its 5 t were still in it');
  });

  // Flown off with B still out: it's off the list, and its 2 t count as left behind when its bay
  // next launches (empty, as every launch is).
  const boardShip = (at) => event('Embark', { SRV: false, ID: 1, OnPlanet: true }, at);
  await withMining([...twoRhinosOut.slice(0, -1), getOut(T(1, 28), 46), boardShip(T(1, 29)), leave(T(1, 30))], async (get, fixture) => {
    fixture.writeJournal([
      ...sessionStart({ ship: 'corsair', shipId: 1, at: T(2) }),
      event('Touchdown', { Body: 'Col 285 7 b', StarSystem: 'Peng' }, T(2, 1)),
      launchRhino(T(2, 2), 47),
    ]);
    await fixture.build();
    const summary = await get('/summary');
    assert.deepEqual(summary.losses.recent.map((loss) => [loss.kind, loss.name, loss.tonnes]), [['left_behind', 'Water', 2]]);
    assert.deepEqual((await get('/status')).commanders[0].rhinos.map((rhino) => rhino.number), [1], 'A, left behind too, isn’t listed');
  });
});

test('mining: logging back in soon after quitting carries the session on, with time away as usual', async () => {
  const quit = (at) => event('Music', { MusicTrack: 'MainMenu' }, at);
  await withMining([
    event('Touchdown', { Body: 'Col 285 7 a', StarSystem: 'Col 285' }, T(1)),
    event('LaunchSRV', { SRVType: 'mev_rhino', SRVType_Localised: 'SRV Rhino', ID: 1, PlayerControlled: true }, T(1, 1)),
    refine(T(1, 5), 'Alexandrite'),
    // 35 quiet minutes, then a relog.
    quit(T(1, 40)),
  ], async (get, fixture) => {
    fixture.writeJournal([...sessionStart({ ship: 'mev_rhino', shipId: 1, at: T(1, 45) }), refine(T(1, 50), 'Alexandrite'), quit(T(1, 55))]);
    // Too long away: a new session.
    fixture.writeJournal([...sessionStart({ ship: 'mev_rhino', shipId: 1, at: T(2, 10) }), refine(T(2, 12), 'Alexandrite')]);
    // Logged back in at a ring, within ten minutes of quitting there.
    fixture.writeJournal([
      ...sessionStart({ at: T(3) }),
      dropIntoRing(T(3, 1)),
      refine(T(3, 2), 'Painite'),
      quit(T(3, 5)),
    ]);
    fixture.writeJournal([
      ...sessionStart({ at: T(3, 8) }),
      event('Location', { StarSystem: 'Peng', Body: RING, BodyType: 'PlanetaryRing' }, T(3, 8)),
      refine(T(3, 10), 'Painite'),
    ]);
    await fixture.build();
    const { rows } = await get('/sessions');
    const byStart = [...rows].sort((first, second) => first.started_at.localeCompare(second.started_at));
    assert.deepEqual(byStart.map((session) => [session.kind, session.started_at, session.tonnes, session.end_reason]), [
      ['surface', T(1, 1), 2, 'quit'],
      // The game closed without a quit to the menu.
      ['surface', T(2, 10), 1, 'crash'],
      ['ring', T(3, 1), 2, null],
    ]);
    // The 45-minute quiet gap across the relog counts 30 minutes; the rest is away.
    assert.equal(byStart[0].idle_seconds, 15 * 60);
  });
});

test('mining: the live status shows a session paused while it can still carry on', async () => {
  // Paused is against the clock, so these happened just now.
  const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString().replace(/\.\d+Z$/, 'Z');
  const launchRhino = (at) => event('LaunchSRV', { SRVType: 'mev_rhino', SRVType_Localised: 'SRV Rhino', ID: 1, PlayerControlled: true }, at);
  await withMining([
    event('Touchdown', { Body: 'Col 285 7 a', StarSystem: 'Col 285' }, ago(30)),
    launchRhino(ago(29)),
    refine(ago(25), 'Alexandrite'),
    event('DockSRV', { SRVType: 'mev_rhino', ID: 1 }, ago(4)),
  ], async (get, fixture) => {
    fixture.database.exec('UPDATE journal_files SET is_active = 1');
    let [status] = (await get('/status')).commanders;
    assert.equal(status.session.isActive, false);
    assert.ok(Date.parse(status.session.pausedUntil) - Date.now() > 5 * 60_000, 'about six minutes left to carry on');

    // Going elsewhere ends it for good.
    fixture.writeJournal([...sessionStart({ ship: 'corsair', at: ago(3) }), event('FSDJump', { StarSystem: 'Somewhere', StarPos: [0, 0, 0] }, ago(1))]);
    await fixture.build();
    fixture.database.exec('UPDATE journal_files SET is_active = 1');
    [status] = (await get('/status')).commanders;
    assert.equal(status.session.pausedUntil, null);
  });
});

test('mining: ejected cargo counts as lost only up to the mined tonnes aboard', async () => {
  await withMining([
    event('MarketBuy', { Type: 'painite', Count: 10, BuyPrice: 1, TotalCost: 10 }, T(0, 30)),
    dropIntoRing(T(1)),
    refine(T(1, 1), 'Painite'),
    refine(T(1, 2), 'Painite'),
    refine(T(1, 3), 'Painite'),
    leave(T(1, 5)),
    event('MarketSell', { Type: 'painite', Count: 1, SellPrice: 1, TotalSale: 1 }, T(1, 10)),
    // A pirate's demand: 6 painite ejected, of which only 2 mined tonnes were still aboard.
    event('EjectCargo', { Type: 'painite', Count: 6, Abandoned: true }, T(1, 20)),
    event('EjectCargo', { Type: 'drones', Type_Localised: 'Limpet', Count: 1, Abandoned: false }, T(1, 21)),
  ], async (get) => {
    const summary = await get('/summary');
    assert.equal(summary.losses.tonnes, 2);
    assert.equal(summary.losses.ejected, 2);
    assert.equal((await get('/sessions')).rows[0].lost_tonnes, 2, 'the loss belongs to the session the cargo came from');
  });
});

test('mining: profits from the game’s statistics, for all time and for a period', async () => {
  await withMining([
    event('Statistics', { Mining: { Mining_Profits: 1000, Quantity_Mined: 10, Materials_Collected: 5 } }, '2025-06-01T00:00:00Z'),
    event('Statistics', { Mining: { Mining_Profits: 1500, Quantity_Mined: 12, Materials_Collected: 5 } }, '2025-07-01T00:00:00Z'),
    event('Statistics', { Mining: { Mining_Profits: 4000, Quantity_Mined: 30, Materials_Collected: 5 } }, T(0, 30)),
  ], async (get) => {
    assert.equal((await get('/summary')).profits, 4000);
    assert.equal((await get('/summary?from=2025-06-15&to=2025-12-31')).profits, 500);
  });
});

test('mining: the live status has the session, the rock being collected, the hold and limpets', async () => {
  await withMining([
    event('Cargo', { Vessel: 'Ship', Count: 30, Inventory: [{ Name: 'drones', Name_Localised: 'Limpet', Count: 3, Stolen: 0 }, { Name: 'platinum', Count: 27, Stolen: 0 }] }, T(0, 59)),
    dropIntoRing(T(1)),
    prospect(T(1, 1), ['Gold'], 'Platinum'),
    crack(T(1, 3)),
    refine(T(1, 4), 'Platinum'),
    refine(T(1, 4, 10), 'Platinum'),
  ], async (get) => {
    const [status] = (await get('/status')).commanders;
    assert.equal(status.session.is_open, true);
    assert.equal(status.session.cores, 1);
    assert.deepEqual([status.rock.material, status.rock.tonnes], ['Platinum', 2]);
    assert.equal(status.hold.capacity, 256);
    assert.equal(status.limpets, 3);
    assert.equal(status.lastProspect, null, 'the report that found the rock being collected…');
    assert.deepEqual([status.rock.prospect.motherlode, status.rock.prospect.content], ['Platinum', 'High'], '…goes with the rock');
  });
});

test('mining: the live status in the Rhino has its own hold and tank, and no limpets', async () => {
  await withMining([
    event('Cargo', { Vessel: 'Ship', Count: 30, Inventory: [{ Name: 'drones', Name_Localised: 'Limpet', Count: 30, Stolen: 0 }] }, T(0, 59)),
    event('Touchdown', { Body: 'Col 285 7 a', StarSystem: 'Col 285' }, T(1)),
    event('LaunchSRV', { SRVType: 'mev_rhino', SRVType_Localised: 'Rhino', ID: 1 }, T(1, 1)),
    event('Cargo', { Vessel: 'SRV', Count: 0 }, T(1, 1, 5)),
    refine(T(1, 5), 'Tritium'),
    refine(T(1, 6), 'Tritium'),
    event('Cargo', { Vessel: 'SRV', Count: 2 }, T(1, 6, 3)),
  ], async (get) => {
    const [status] = (await get('/status')).commanders;
    assert.equal(status.session.kind, 'surface');
    assert.deepEqual(status.hold, { count: 2, capacity: 72, isExact: true }, 'the Rhino’s hold, not the ship’s');
    assert.equal(status.limpets, null);
    assert.equal(status.srvFuelCapacity, 0.6);
  });
});

test('mining: the live status lets a rock go once it’s done, and shows the next prospect', async () => {
  const beforeCrack = [
    dropIntoRing(T(1)),
    prospect(T(1, 1), ['Gold'], 'Platinum'),
  ];
  // Found but not cracked yet: the report shows, and there's no rock.
  await withMining(beforeCrack, async (get) => {
    const [status] = (await get('/status')).commanders;
    assert.equal(status.rock, null);
    assert.deepEqual([status.lastProspect.motherlode, status.lastProspect.content], ['Platinum', 'High']);
  });
  const collected = [...beforeCrack, crack(T(1, 3)), ...refineMany(1, 4, 'Platinum', 4)];
  // Prospecting after the fragments stopped: looking for the next rock.
  await withMining([...collected, prospect(T(1, 8), ['Bauxite', 'Gallite'])], async (get) => {
    const [status] = (await get('/status')).commanders;
    assert.equal(status.rock, null);
    assert.deepEqual(status.lastProspect.materials.map((material) => material.name), ['Bauxite', 'Gallite']);
    assert.equal(status.session.cores, 1);
  });
  // Refining something the rock didn't list: mining elsewhere.
  await withMining([...collected, refine(T(1, 6), 'Osmium')], async (get) => {
    const [status] = (await get('/status')).commanders;
    assert.equal(status.rock, null);
    assert.equal(status.lastProspect, null, 'still the report that found the finished rock');
  });
});

test('mining: being in a ring without mining isn’t a session, live or listed', async () => {
  await withMining([
    dropIntoRing(T(1)),
    ...refineMany(1, 1, 'Platinum', 2),
    leave(T(1, 10)),
    // Still in this ring, with nothing mined yet.
    dropIntoRing(T(2), 'Peng A 8 A Ring'),
  ], async (get) => {
    const sessions = await get('/sessions');
    assert.equal(sessions.total, 1);
    const [status] = (await get('/status')).commanders;
    assert.equal(status.session.body, RING, 'the latest session is the one with mining in it');
    assert.equal(status.session.is_open, false);
  });
});
