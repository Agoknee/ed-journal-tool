import assert from 'node:assert/strict';
import { utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { SRV_FUEL_WINDOW_MS, StatusMonitor, getTargetedCarrier, recordSrvFuel } from '../src/journals/status-monitor.mjs';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

const MAIN_SHIP = 1 << 24;
const IN_SRV = 1 << 26;
const SHIELDS = 1 << 3;
const HARDPOINTS = 1 << 6;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('status monitor: the Rhino’s recent fuel readings, started over on a refuel or another tank', () => {
  const entry = {};
  const readings = () => entry.srvFuelReadings.get('srv').map((reading) => [reading.atMs / 1000, reading.reservoir]);
  // Driving: a write every 2 seconds, burning 0.6 t an hour; one is kept every 10 seconds.
  for (let second = 0; second <= 30; second += 2) recordSrvFuel(entry, 0.5 - second * (0.6 / 3600), second * 1000);
  assert.deepEqual(readings().map(([second]) => second), [0, 10, 20, 30]);

  // Only the window is kept, with the reading before it (the level at its start).
  const windowSeconds = SRV_FUEL_WINDOW_MS / 1000;
  recordSrvFuel(entry, 0.49, (windowSeconds + 25) * 1000);
  assert.deepEqual(readings().map(([second]) => second), [20, 30, windowSeconds + 25]);

  // A synthesis refuel: from the new level.
  recordSrvFuel(entry, 0.6, (windowSeconds + 40) * 1000);
  assert.deepEqual(readings(), [[windowSeconds + 40, 0.6]]);
  // Into the other Rhino, with less in it: more than any Rhino burns in 15 seconds.
  recordSrvFuel(entry, 0.3, (windowSeconds + 55) * 1000);
  assert.deepEqual(readings(), [[windowSeconds + 55, 0.3]]);
});

test('status monitor: the targeted carrier\'s callsign, from the destination\'s name', () => {
  assert.equal(getTargetedCarrier('P.T.N. Nisqually B1W-GQL'), 'B1W-GQL');
  assert.equal(getTargetedCarrier('B1W-GQL'), 'B1W-GQL');
  assert.equal(getTargetedCarrier('P.T.N. ALESSA MERRICK | PTNS'), 'PTNS');
  for (const other of ['Ohm City', 'Col 285 Sector VF-E c12-5 5', 'STARBASE NINE', '$USS_Type_Salvage;', '', undefined]) assert.equal(getTargetedCarrier(other), null, other);
});

test('status monitor: a targeted carrier goes to the commander playing, and is announced only when it changes', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal(sessionStart({ commander: 'ALPHA', fid: 'F1', credits: 1000 }));
    fixture.writeJournal(sessionStart({ commander: 'BRAVO', fid: 'F2', credits: 5000 }));
    await fixture.build();
    fixture.database.exec('UPDATE journal_files SET is_active = 1');
    const published = [];
    const monitor = new StatusMonitor({ database: fixture.database, journalDirectory: fixture.journalDirectory, eventHub: { publish: (topic) => published.push(topic) } });
    const statusPath = path.join(fixture.journalDirectory, 'Status.json');
    let writeCount = 0;
    const writeStatus = async (balance, name) => {
      writeCount += 1;
      const destination = name ? { Destination: { System: 1, Body: 6, Name: name } } : {};
      writeFileSync(statusPath, JSON.stringify({ timestamp: '2026-01-01T01:00:00Z', event: 'Status', Flags: MAIN_SHIP, Balance: balance, Cargo: 0, ...destination }));
      const modified = new Date(Date.now() + writeCount * 10_000);
      utimesSync(statusPath, modified, modified);
      await monitor.poll();
    };
    const targets = () => Object.fromEntries(monitor.getStatus().commanders.map((status) => [status.commanderName, status.targetedCarrier]));
    const announced = () => published.filter((topic) => topic === 'carrierTarget').length;

    await writeStatus(1000, 'Ohm City');
    await writeStatus(5000);
    assert.equal(announced(), 0, 'nothing for a target that is not a carrier, or none');
    await writeStatus(1000, 'P.T.N. Nisqually B1W-GQL');
    assert.deepEqual(targets(), { ALPHA: 'B1W-GQL', BRAVO: null });
    for (let repeat = 0; repeat < 5; repeat += 1) await writeStatus(1000, 'P.T.N. Nisqually B1W-GQL');
    assert.equal(announced(), 1, 'the same target again is not news');
    await writeStatus(1000);
    assert.deepEqual(targets(), { ALPHA: null, BRAVO: null });
    assert.equal(announced(), 2);
  } finally {
    await fixture.close();
  }
});

test('status monitor: matches Status.json writes to the right commander and settles flags', async () => {
  const fixture = await createFixture();
  try {
    // Two commanders playing: A has 1,000 cr and 60 t of fuel, B has 5,000 cr and 120 t.
    const fileA = fixture.writeJournal([...sessionStart({ commander: 'ALPHA', fid: 'F1', credits: 1000 }), event('ReservoirReplenished', { FuelMain: 60, FuelReservoir: 1 })]);
    const fileB = fixture.writeJournal([...sessionStart({ commander: 'BRAVO', fid: 'F2', credits: 5000 }), event('ReservoirReplenished', { FuelMain: 120, FuelReservoir: 1 })]);
    await fixture.build();
    fixture.database.exec('UPDATE journal_files SET is_active = 1');
    const alpha = fixture.commanderId('ALPHA');
    const bravo = fixture.commanderId('BRAVO');

    const published = [];
    const monitor = new StatusMonitor({ database: fixture.database, journalDirectory: fixture.journalDirectory, eventHub: { publish: (topic) => published.push(topic) } });
    const statusPath = path.join(fixture.journalDirectory, 'Status.json');
    let writeCount = 0;
    const writeStatus = async ({ balance, fuel, flags }) => {
      writeCount += 1;
      writeFileSync(statusPath, JSON.stringify({ timestamp: new Date(Date.UTC(2026, 0, 1, 1, 0, writeCount)).toISOString(), event: 'Status', Flags: flags, Balance: balance, Cargo: 0, Fuel: { FuelMain: fuel, FuelReservoir: 1 } }));
      const modified = new Date(Date.now() + writeCount * 1000);
      utimesSync(statusPath, modified, modified);
      await monitor.poll();
    };
    const hardpointsOf = () => Object.fromEntries(monitor.getStatus().commanders.map((status) => [status.commanderId, status.flags?.hardpointsDeployed ?? 'unsettled']));

    await writeStatus({ balance: 1000, fuel: 59.5, flags: MAIN_SHIP | SHIELDS | HARDPOINTS });
    await writeStatus({ balance: 5000, fuel: 119, flags: MAIN_SHIP | SHIELDS });
    assert.deepEqual(hardpointsOf(), { [alpha]: 'unsettled', [bravo]: 'unsettled' }, 'flags wait to settle');
    await wait(3100);
    await monitor.poll();
    assert.deepEqual(hardpointsOf(), { [alpha]: true, [bravo]: false });

    await writeStatus({ balance: 777, fuel: 80, flags: MAIN_SHIP });
    assert.deepEqual(hardpointsOf(), { [alpha]: true, [bravo]: false }, 'a write matching neither is ignored');

    await writeStatus({ balance: 1000, fuel: 59.4, flags: MAIN_SHIP | SHIELDS });
    await writeStatus({ balance: 1000, fuel: 59.4, flags: MAIN_SHIP | SHIELDS | HARDPOINTS });
    await wait(3100);
    await monitor.poll();
    assert.equal(hardpointsOf()[alpha], true, 'a blip that reverts within 3 seconds never shows');

    // A's balance changes (bounties redeemed) as A's journal is written: still A.
    const nowish = new Date(Date.now() + (writeCount + 1) * 1000);
    utimesSync(path.join(fixture.journalDirectory, fileA), nowish, nowish);
    await writeStatus({ balance: 2500, fuel: 59.3, flags: MAIN_SHIP | SHIELDS });
    await wait(3100);
    await monitor.poll();
    assert.equal(hardpointsOf()[alpha], false);
    assert.ok(published.includes('shipStatus'));

    // With one playing commander, every write is theirs.
    fixture.database.prepare('UPDATE journal_files SET is_active = 0 WHERE file_name = ?').run(fileB);
    await writeStatus({ balance: 1, fuel: 1, flags: MAIN_SHIP });
    const statuses = monitor.getStatus().commanders;
    assert.deepEqual(statuses.map((status) => [status.commanderId, status.matchedBy]), [[alpha, 'onlyClient']]);
  } finally {
    await fixture.close();
  }
});

test('status monitor: in the SRV, the fuel is the SRV’s tank', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal(sessionStart({ commander: 'ALPHA', fid: 'F1', credits: 1000 }));
    await fixture.build();
    fixture.database.exec('UPDATE journal_files SET is_active = 1');
    const monitor = new StatusMonitor({ database: fixture.database, journalDirectory: fixture.journalDirectory, eventHub: { publish() {} } });
    const statusPath = path.join(fixture.journalDirectory, 'Status.json');
    const writeStatus = async (flags, fuel, at) => {
      writeFileSync(statusPath, JSON.stringify({ timestamp: '2026-01-01T01:00:00Z', event: 'Status', Flags: flags, Balance: 1000, Cargo: 0, Fuel: fuel }));
      utimesSync(statusPath, at, at);
      await monitor.poll();
    };
    // In the SRV the game reports the ship's main tank as 0 and the SRV's tank as the reservoir.
    await writeStatus(IN_SRV | SHIELDS, { FuelMain: 0, FuelReservoir: 0.457 }, new Date(Date.now() + 1000));
    assert.deepEqual(monitor.getStatus().commanders[0].fuel, { main: 0, reservoir: 0.457, vessel: 'srv' });
    await writeStatus(MAIN_SHIP | SHIELDS, { FuelMain: 32, FuelReservoir: 0.6 }, new Date(Date.now() + 2000));
    assert.equal(monitor.getStatus().commanders[0].fuel.vessel, 'ship');
  } finally {
    await fixture.close();
  }
});

test('status monitor: a balance that has drifted from the journal’s still matches when it’s clearly one commander’s', async () => {
  const fixture = await createFixture();
  try {
    // Balances from login, long since moved by refuelling, repairs and restocking the journal doesn't log.
    const fileA = fixture.writeJournal([...sessionStart({ commander: 'ALPHA', fid: 'F1', credits: 37_989_040_590 }), event('ReservoirReplenished', { FuelMain: 125.78, FuelReservoir: 1 })]);
    const fileB = fixture.writeJournal([...sessionStart({ commander: 'BRAVO', fid: 'F2', credits: 18_929_105_539 }), event('ReservoirReplenished', { FuelMain: 32, FuelReservoir: 1 })]);
    await fixture.build();
    fixture.database.exec('UPDATE journal_files SET is_active = 1');
    const alpha = fixture.commanderId('ALPHA');
    const bravo = fixture.commanderId('BRAVO');
    // Neither journal was written alongside these Status.json writes.
    const longAgo = new Date(Date.now() - 3_600_000);
    for (const fileName of [fileA, fileB]) utimesSync(path.join(fixture.journalDirectory, fileName), longAgo, longAgo);

    const monitor = new StatusMonitor({ database: fixture.database, journalDirectory: fixture.journalDirectory, eventHub: { publish() {} } });
    const statusPath = path.join(fixture.journalDirectory, 'Status.json');
    let writeCount = 0;
    const writeStatus = async ({ balance, fuel, flags }) => {
      writeCount += 1;
      writeFileSync(statusPath, JSON.stringify({ timestamp: new Date(Date.UTC(2026, 0, 1, 1, 0, writeCount)).toISOString(), event: 'Status', Flags: flags, Balance: balance, Cargo: 0, Fuel: { FuelMain: fuel, FuelReservoir: 1 } }));
      const modified = new Date(Date.now() + writeCount * 1000);
      utimesSync(statusPath, modified, modified);
      await monitor.poll();
    };

    // A refuelled (fuel up) and spent 20k; B moved to a ship with a bigger tank and spent 560k.
    await writeStatus({ balance: 37_989_019_738, fuel: 128, flags: MAIN_SHIP | SHIELDS | HARDPOINTS });
    await writeStatus({ balance: 18_928_544_960, fuel: 64, flags: MAIN_SHIP | SHIELDS });
    await wait(3100);
    await monitor.poll();
    const hardpoints = Object.fromEntries(monitor.getStatus().commanders.map((status) => [status.commanderId, status.flags?.hardpointsDeployed]));
    assert.deepEqual(hardpoints, { [alpha]: true, [bravo]: false });
  } finally {
    await fixture.close();
  }
});
