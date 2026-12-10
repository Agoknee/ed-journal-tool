import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { EventHub } from '../src/events/event-hub.mjs';
import { resetEdsmDiscardLists } from '../src/reporting/edsm.mjs';
import { mockEndpoints } from '../src/reporting/endpoints.mjs';
import { startMockReportingServers } from '../src/reporting/mock-servers.mjs';
import { Reporter } from '../src/reporting/reporter.mjs';
import { ReportingSettings } from '../src/reporting/reporting-settings.mjs';
import { REPORTING_SERVICES } from '../src/reporting/services.mjs';
import { SecretStore } from '../src/settings/secret-store.mjs';
import { SettingsStore } from '../src/settings/settings-store.mjs';
import { createFixture, event } from './helpers/journal-fixture.mjs';

// The real EDSM code, sending to the local stand-in: nothing reaches EDSM. The stand-in's discard
// list: Music, Status, Market, Shipyard, Outfitting, ReceiveText, SendText, Fileheader, Commander.

const STARTED_AT = Date.parse('2026-01-01T00:30:00Z');
const NO_SWITCHES = { check: () => ({ isOff: false, reason: null, removeFields: [] }) };
const EDSM = REPORTING_SERVICES.find((service) => service.name === 'edsm');
const SOL = { StarSystem: 'Sol', SystemAddress: 10477373803, StarPos: [0, 0, 0] };
const ALPHA = { StarSystem: 'Alpha Centauri', SystemAddress: 1458376315610, StarPos: [3.03125, -0.09375, 3.15625] };

function sessionStart(at, { gameVersion = '4.2.1.0', build = 'r321/r0 ' } = {}) {
  return [
    event('Fileheader', { part: 1, Odyssey: true, gameversion: gameVersion, build }, at),
    event('Commander', { FID: 'F1', Name: 'TESTER' }, at),
    event('LoadGame', { FID: 'F1', Commander: 'TESTER', Horizons: true, Odyssey: true, Ship: 'sidewinder', ShipID: 1, Credits: 1000, GameMode: 'Solo' }, at),
  ];
}

async function createEdsmFixture({ sendsLive = true } = {}) {
  resetEdsmDiscardLists();
  const fixture = await createFixture();
  const servers = await startMockReportingServers();
  const settingsDirectory = mkdtempSync(path.join(os.tmpdir(), 'edjt-edsm-'));
  const settings = new SettingsStore({ filePath: path.join(settingsDirectory, 'settings.json') });
  const reportingSettings = new ReportingSettings({ settings, secrets: new SecretStore({ method: 'keyfile', keyDirectory: settingsDirectory }) });
  const clock = { now: Date.parse('2026-01-01T01:05:00Z') };
  const reporter = new Reporter({
    database: fixture.database,
    eventHub: new EventHub(),
    reportingSettings,
    killSwitches: NO_SWITCHES,
    endpoints: { ...mockEndpoints(servers.port), edsmSendsLive: sendsLive },
    services: [EDSM],
    now: () => clock.now,
    startedAt: STARTED_AT,
  });
  return {
    fixture,
    servers,
    reporter,
    reportingSettings,
    /** The journal API requests the stand-in got (not the discard list). */
    sent: () => servers.requests.filter((request) => request.service === 'edsm' && request.method === 'POST').map((request) => request.body),
    sentEvents: () => servers.requests.filter((request) => request.service === 'edsm' && request.method === 'POST').flatMap((request) => request.body.message),
    discardListReads: () => servers.requests.filter((request) => request.service === 'edsm' && request.method === 'GET').length,
    outbox: () => fixture.database.prepare('SELECT event, state, reason, attempts, http_status AS httpStatus FROM report_outbox ORDER BY id').all().map((row) => ({ ...row })),
    writeCompanionFile(name, contents) {
      writeFileSync(path.join(fixture.journalDirectory, name), JSON.stringify(contents));
    },
    commander: () => reporter.findCommander(fixture.commanderId()),
    async start() {
      fixture.writeJournal(sessionStart('2026-01-01T00:00:00Z'));
      await fixture.build();
      reporter.start();
      const commander = reporter.findCommander(fixture.commanderId());
      reportingSettings.setServiceName(commander.key, 'edsm', 'Tester On EDSM');
      await reportingSettings.setApiKey(commander.key, 'edsm', 'test-edsm-key');
      reporter.setServiceEnabled(commander, 'edsm', true);
    },
    async play(events, journalOptions) {
      fixture.writeJournal(events, journalOptions);
      await fixture.build();
      await reporter.processNewEntries();
    },
    /** Sends until nothing is waiting, past EDSM's 10 s between requests each turn. */
    async sendAll() {
      for (let turn = 0; turn < 10; turn++) {
        await reporter.sendDue();
        clock.now += 15 * 1000;
      }
    },
    async close() {
      await reporter.stop();
      await servers.close();
      await fixture.close();
      rmSync(settingsDirectory, { recursive: true, force: true });
    },
  };
}

test('EDSM: journal lines go as written, with EDSM’s transient state, and without the discard list’s events', async () => {
  const setup = await createEdsmFixture();
  try {
    await setup.start();
    setup.writeCompanionFile('Cargo.json', { timestamp: '2026-01-01T01:00:40Z', event: 'Cargo', Vessel: 'Ship', Count: 2, Inventory: [{ Name: 'gold', Count: 2, Stolen: 0 }] });
    await setup.play([
      ...sessionStart('2026-01-01T01:00:00Z'),
      event('Music', { MusicTrack: 'MainMenu' }, '2026-01-01T01:00:01Z'),
      event('Location', { ...SOL, Docked: true, StationName: 'Abraham Lincoln', MarketID: 128016640, StationType: 'Orbis' }, '2026-01-01T01:00:02Z'),
      event('Loadout', { Ship: 'sidewinder', ShipID: 7, Modules: [] }, '2026-01-01T01:00:03Z'),
      event('Undocked', { StationName: 'Abraham Lincoln', MarketID: 128016640 }, '2026-01-01T01:00:10Z'),
      event('FSDJump', { ...ALPHA, JumpDist: 4.38 }, '2026-01-01T01:00:30Z'),
      event('Cargo', { Vessel: 'Ship', Count: 2 }, '2026-01-01T01:00:40Z'),
      event('Docked', { ...ALPHA, StationName: 'Hutton Orbital', MarketID: 128000000 }, '2026-01-01T01:01:00Z'),
    ]);
    await setup.sendAll();

    const requests = setup.sent();
    assert.equal(requests.length, 1);
    const { message, ...fields } = requests[0];
    assert.deepEqual(fields, {
      commanderName: 'Tester On EDSM', apiKey: 'test-edsm-key', fromSoftware: 'ED Journal Tool', fromSoftwareVersion: fields.fromSoftwareVersion,
      fromGameVersion: '4.2.1.0', fromGameBuild: 'r321/r0 ',
    });
    assert.deepEqual(message.map((entry) => entry.event), ['LoadGame', 'Location', 'Loadout', 'Undocked', 'FSDJump', 'Cargo', 'Docked'], 'Music, Fileheader and Commander are on the discard list');

    const byEvent = Object.fromEntries(message.map((entry) => [entry.event, entry]));
    assert.deepEqual(byEvent.LoadGame, { ...sessionStart('2026-01-01T01:00:00Z')[2], _systemAddress: null, _systemName: null, _systemCoordinates: null, _marketId: null, _stationName: null, _shipId: null });
    assert.deepEqual(pickTransient(byEvent.Location), { _systemAddress: SOL.SystemAddress, _systemName: 'Sol', _systemCoordinates: [0, 0, 0], _marketId: 128016640, _stationName: 'Abraham Lincoln', _shipId: null });
    assert.equal(byEvent.Loadout._shipId, 7);
    assert.deepEqual(pickTransient(byEvent.Undocked), { _systemAddress: SOL.SystemAddress, _systemName: 'Sol', _systemCoordinates: [0, 0, 0], _marketId: null, _stationName: null, _shipId: 7 });
    assert.deepEqual(pickTransient(byEvent.FSDJump), { _systemAddress: ALPHA.SystemAddress, _systemName: 'Alpha Centauri', _systemCoordinates: ALPHA.StarPos, _marketId: null, _stationName: null, _shipId: 7 });
    assert.deepEqual(byEvent.Cargo.Inventory, [{ Name: 'gold', Count: 2, Stolen: 0 }], 'the inventory from Cargo.json');
    assert.deepEqual(pickTransient(byEvent.Docked), { _systemAddress: ALPHA.SystemAddress, _systemName: 'Alpha Centauri', _systemCoordinates: ALPHA.StarPos, _marketId: 128000000, _stationName: 'Hutton Orbital', _shipId: 7 });
    assert.equal(setup.discardListReads(), 1);
    assert.ok(setup.outbox().every((row) => row.state === 'sent' && row.httpStatus === 100));
  } finally {
    await setup.close();
  }
});

test('EDSM: integers too big for a JavaScript number go digit for digit', async () => {
  const setup = await createEdsmFixture();
  try {
    await setup.start();
    // JSON.rawJSON writes these into the test journal exactly, as the game does.
    const factionId = JSON.rawJSON('180148742006051554');
    const none = JSON.rawJSON('18446744073709551615');
    await setup.play([
      ...sessionStart('2026-01-01T01:00:00Z'),
      event('Missions', { Active: [{ MissionID: none, Name: '$Mission_Colonisation_Initial_Name;', PassengerMission: false, Expires: 1743013636 }], Failed: [], Complete: [] }, '2026-01-01T01:00:01Z'),
      event('CommitCrime', {
        CrimeType: 'assault', Victim: 'John Roger',
        Jurisdictions: [{ Type: 'Faction', Name: 'Delta Squadron', FactionID: factionId, Bounty: 5000, Confirmed: false, Hostile: true }],
      }, '2026-01-01T01:00:02Z'),
    ]);
    await setup.sendAll();

    const byEvent = Object.fromEntries(setup.sentEvents().map((entry) => [entry.event, entry]));
    assert.match(JSON.stringify(byEvent.CommitCrime), /"FactionID":180148742006051554,/);
    assert.match(JSON.stringify(byEvent.Missions), /"MissionID":18446744073709551615,/);
    assert.equal(byEvent.CommitCrime.Jurisdictions[0].Bounty, 5000, 'other numbers stay numbers');
  } finally {
    await setup.close();
  }
});

function pickTransient(entry) {
  return Object.fromEntries(Object.entries(entry).filter(([key]) => key.startsWith('_')));
}

test('EDSM: turned on mid-session, it knows the ship and system from the session so far', async () => {
  const setup = await createEdsmFixture();
  try {
    const sessionSoFar = [
      ...sessionStart('2026-01-01T01:00:00Z'),
      event('Location', { ...SOL, Docked: true, StationName: 'Abraham Lincoln', MarketID: 128016640, StationType: 'Orbis' }, '2026-01-01T01:00:02Z'),
      event('Loadout', { Ship: 'sidewinder', ShipID: 7, Modules: [] }, '2026-01-01T01:00:03Z'),
      event('Undocked', { StationName: 'Abraham Lincoln', MarketID: 128016640 }, '2026-01-01T01:00:10Z'),
    ];
    const fileName = setup.fixture.writeJournal(sessionSoFar);
    await setup.fixture.build();
    setup.reporter.start();
    const commander = setup.commander();
    setup.reportingSettings.setServiceName(commander.key, 'edsm', 'Tester On EDSM');
    await setup.reportingSettings.setApiKey(commander.key, 'edsm', 'test-edsm-key');
    setup.reporter.setServiceEnabled(commander, 'edsm', true);

    await setup.play([...sessionSoFar, event('FSSDiscoveryScan', { Progress: 0.5, BodyCount: 3, NonBodyCount: 1, SystemName: 'Sol', SystemAddress: SOL.SystemAddress }, '2026-01-01T01:00:20Z')], { fileName });
    await setup.sendAll();
    const events = setup.sentEvents();
    assert.deepEqual(events.map((entry) => entry.event), ['FSSDiscoveryScan'], 'nothing from before it was turned on');
    assert.deepEqual(pickTransient(events[0]), { _systemAddress: SOL.SystemAddress, _systemName: 'Sol', _systemCoordinates: [0, 0, 0], _marketId: null, _stationName: null, _shipId: 7 });
    assert.equal(setup.sent()[0].fromGameVersion, '4.2.1.0');
  } finally {
    await setup.close();
  }
});

test('EDSM: outside the test copy it isn’t sent yet, and builds nothing', async () => {
  const setup = await createEdsmFixture({ sendsLive: false });
  try {
    await setup.start();
    await setup.play([...sessionStart('2026-01-01T01:00:00Z'), event('FSDJump', { ...ALPHA, JumpDist: 4.38 }, '2026-01-01T01:00:30Z')]);
    await setup.sendAll();
    assert.equal(setup.reporter.getSummary().services[0].isSending, false);
    assert.deepEqual(setup.outbox(), []);
    assert.equal(setup.servers.requests.length, 0);
  } finally {
    await setup.close();
  }
});

test('EDSM: one game version a request, and nothing from a beta or while crewing', async () => {
  const setup = await createEdsmFixture();
  try {
    await setup.start();
    await setup.play([...sessionStart('2026-01-01T01:00:00Z'), event('FSDJump', { ...ALPHA, JumpDist: 4.38 }, '2026-01-01T01:00:30Z')]);
    await setup.play([...sessionStart('2026-01-01T01:01:00Z', { gameVersion: '4.2.2.0', build: 'r400/r0 ' }), event('FSDJump', { ...SOL, JumpDist: 4.38 }, '2026-01-01T01:01:30Z')]);
    await setup.play([...sessionStart('2026-01-01T01:02:00Z', { gameVersion: '4.3.0.0 Beta' }), event('FSDJump', { ...ALPHA, JumpDist: 4.38 }, '2026-01-01T01:02:30Z')]);
    await setup.play([
      ...sessionStart('2026-01-01T01:03:00Z'),
      event('JoinACrew', { Captain: 'SOMEONE ELSE' }, '2026-01-01T01:03:05Z'),
      event('FSDJump', { ...SOL, JumpDist: 4.38 }, '2026-01-01T01:03:10Z'),
    ]);
    await setup.sendAll();
    const requests = setup.sent();
    assert.deepEqual(requests.map((request) => [request.fromGameVersion, request.message.map((entry) => entry.event).join(',')]), [
      ['4.2.1.0', 'LoadGame,FSDJump'], ['4.2.2.0', 'LoadGame,FSDJump'], ['4.2.1.0', 'LoadGame'],
    ], 'split by game version; no beta; nothing after joining a crew');
  } finally {
    await setup.close();
  }
});

test('EDSM: its answers — a refused key stops the commander, a blocked version stops EDSM, repeats are no error', async () => {
  const setup = await createEdsmFixture();
  try {
    await setup.start();
    setup.servers.respondWith('edsm', (record) => (record.method === 'GET'
      ? { status: 200, body: ['Music', 'Fileheader', 'Commander'] }
      : { status: 200, body: { msgnum: 203, msg: 'Commander name/API Key not found' } }));
    await setup.play([...sessionStart('2026-01-01T01:00:00Z'), event('FSDJump', { ...ALPHA, JumpDist: 4.38 }, '2026-01-01T01:00:30Z')]);
    await setup.sendAll();
    assert.equal(setup.sent().length, 1, 'tried once, then stopped for the commander');
    assert.ok(setup.outbox().every((row) => row.state === 'pending' && row.attempts === 0));
    assert.match(setup.reporter.getSummary().commanders[0].services.edsm.error, /refused the commander name or API key \(EDSM answered 203/);

    // Fixed key: per-event answers.
    setup.servers.respondWith('edsm', (record) => (record.method === 'GET'
      ? { status: 200, body: ['Music', 'Fileheader', 'Commander'] }
      : { status: 200, body: { msgnum: 100, msg: 'OK', events: [{ msgnum: 100, msg: 'Message processed' }, { msgnum: 452, msg: 'An entry for the same system already exists just before the visited date.' }] } }));
    await setup.reportingSettings.setApiKey(setup.commander().key, 'edsm', 'right-key');
    await setup.sendAll();
    assert.deepEqual(setup.outbox().map((row) => [row.event, row.state, row.httpStatus]), [['LoadGame', 'sent', 100], ['FSDJump', 'skipped', 452]]);

    setup.servers.respondWith('edsm', (record) => (record.method === 'GET'
      ? { status: 200, body: ['Music'] }
      : { status: 200, body: { msgnum: 205, msg: 'Software blacklisted' } }));
    await setup.play([...sessionStart('2026-01-01T01:05:00Z'), event('FSDJump', { ...SOL, JumpDist: 4.38 }, '2026-01-01T01:05:30Z')]);
    await setup.sendAll();
    assert.match(setup.reporter.getSummary().services[0].stoppedReason, /no longer accepts this version of EDJT/);
  } finally {
    await setup.close();
  }
});
