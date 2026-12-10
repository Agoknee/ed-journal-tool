import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { EventHub } from '../src/events/event-hub.mjs';
import { mockEndpoints } from '../src/reporting/endpoints.mjs';
import { startMockReportingServers } from '../src/reporting/mock-servers.mjs';
import { Reporter } from '../src/reporting/reporter.mjs';
import { ReportingSettings } from '../src/reporting/reporting-settings.mjs';
import { REPORTING_SERVICES } from '../src/reporting/services.mjs';
import { SecretStore } from '../src/settings/secret-store.mjs';
import { SettingsStore } from '../src/settings/settings-store.mjs';
import { eddnSchemaErrors } from './helpers/eddn-schemas.mjs';
import { createFixture, event } from './helpers/journal-fixture.mjs';

// The real EDDN code, sending to the local stand-in: nothing reaches EDDN. Every message sent is
// checked against EDDN's own schemas (test/fixtures/eddn-schemas).

const STARTED_AT = Date.parse('2026-01-01T00:30:00Z');
const NO_SWITCHES = { check: () => ({ isOff: false, reason: null, removeFields: [] }) };
const EDDN = REPORTING_SERVICES.find((service) => service.name === 'eddn');

const SOL = { StarSystem: 'Sol', SystemAddress: 10477373803, StarPos: [0, 0, 0] };
const ALPHA = { StarSystem: 'Alpha Centauri', SystemAddress: 1458376315610, StarPos: [3.03125, -0.09375, 3.15625] };

/** Session start with a build that ends in a space (EDDN wants it untouched). */
function sessionStart(at, { odyssey = true } = {}) {
  return [
    event('Fileheader', { part: 1, Odyssey: true, gameversion: '4.2.1.0', build: 'r321/r0 ' }, at),
    event('Commander', { FID: 'F1', Name: 'TESTER' }, at),
    event('LoadGame', { FID: 'F1', Commander: 'TESTER', Horizons: true, ...(odyssey ? { Odyssey: true } : {}), Ship: 'sidewinder', ShipID: 1, Credits: 1000, GameMode: 'Solo' }, at),
  ];
}

async function createEddnFixture() {
  const fixture = await createFixture();
  const servers = await startMockReportingServers();
  const settingsDirectory = mkdtempSync(path.join(os.tmpdir(), 'edjt-eddn-'));
  const settings = new SettingsStore({ filePath: path.join(settingsDirectory, 'settings.json') });
  const reportingSettings = new ReportingSettings({ settings, secrets: new SecretStore({ method: 'keyfile', keyDirectory: settingsDirectory }) });
  const clock = { now: Date.parse('2026-01-01T01:05:00Z') };
  const reporter = new Reporter({
    database: fixture.database,
    eventHub: new EventHub(),
    reportingSettings,
    killSwitches: NO_SWITCHES,
    endpoints: { ...mockEndpoints(servers.port), eddnTestSchemas: true },
    services: [EDDN],
    now: () => clock.now,
    startedAt: STARTED_AT,
  });
  return {
    fixture,
    servers,
    reporter,
    clock,
    /** What the stand-in got, unzipped. */
    sent: () => servers.requests.filter((request) => request.service === 'eddn').map((request) => request.body),
    outbox: () => fixture.database.prepare('SELECT event, state, reason, attempts, http_status AS httpStatus FROM report_outbox ORDER BY id').all().map((row) => ({ ...row })),
    /** A companion file (Market.json, ...) in the journal folder. */
    writeCompanionFile(name, contents) {
      writeFileSync(path.join(fixture.journalDirectory, name), JSON.stringify(contents));
    },
    async start() {
      fixture.writeJournal(sessionStart('2026-01-01T00:00:00Z'));
      await fixture.build();
      reporter.start();
      reporter.setServiceEnabled(reporter.findCommander(fixture.commanderId()), 'eddn', true);
    },
    async play(events) {
      fixture.writeJournal(events);
      await fixture.build();
      await reporter.processNewEntries();
    },
    /** Sends until nothing is waiting (each turn sends a batch). */
    async sendAll() {
      for (let turn = 0; turn < 20; turn++) await reporter.sendDue();
    },
    async close() {
      await reporter.stop();
      await servers.close();
      await fixture.close();
      rmSync(settingsDirectory, { recursive: true, force: true });
    },
  };
}

test('EDDN: a session’s messages match EDDN’s schemas, without personal data', async () => {
  const setup = await createEddnFixture();
  try {
    await setup.start();
    const market = {
      timestamp: '2026-01-01T01:00:40Z', event: 'Market', MarketID: 128016640, StationName: 'Abraham Lincoln', StationType: 'Orbis', StarSystem: 'Sol',
      Items: [
        { id: 128049204, Name: '$explosives_name;', Name_Localised: 'Explosives', Category: '$MARKET_category_chemicals;', BuyPrice: 300, SellPrice: 280, MeanPrice: 290, StockBracket: 2, DemandBracket: 0, Stock: 900, Demand: 0, Consumer: false, Producer: true, Rare: false },
        { id: 128667728, Name: '$drones_name;', Category: '$MARKET_category_nonmarketable;', BuyPrice: 101, SellPrice: 101, MeanPrice: 101, StockBracket: 3, DemandBracket: 0, Stock: 9999999, Demand: 0, Consumer: false, Producer: false, Rare: false },
      ],
    };
    const outfitting = { timestamp: '2026-01-01T01:00:41Z', event: 'Outfitting', MarketID: 128016640, StationName: 'Abraham Lincoln', StarSystem: 'Sol', Horizons: true, Items: [
      { id: 1, Name: 'hpt_pulselaser_fixed_small', BuyPrice: 2000 },
      { id: 2, Name: 'int_planetapproachsuite', BuyPrice: 500 },
      { id: 3, Name: 'sidewinder_armour_grade1', BuyPrice: 0 },
      { id: 4, Name: 'decal_explorer_elite', BuyPrice: 0 },
    ] };
    const shipyard = { timestamp: '2026-01-01T01:00:42Z', event: 'Shipyard', MarketID: 128016640, StationName: 'Abraham Lincoln', StarSystem: 'Sol', Horizons: true, PriceList: [
      { id: 1, ShipType: 'sidewinder', ShipType_Localised: 'Sidewinder', ShipPrice: 30000 },
      { id: 2, ShipType: 'cobramkiii', ShipPrice: 300000 },
    ] };
    const navRoute = { timestamp: '2026-01-01T01:00:43Z', event: 'NavRoute', Route: [
      { StarSystem: 'Sol', SystemAddress: SOL.SystemAddress, StarPos: SOL.StarPos, StarClass: 'G' },
      { StarSystem: 'Alpha Centauri', SystemAddress: ALPHA.SystemAddress, StarPos: ALPHA.StarPos, StarClass: 'G' },
    ] };
    setup.writeCompanionFile('Market.json', market);
    setup.writeCompanionFile('Outfitting.json', outfitting);
    setup.writeCompanionFile('Shipyard.json', shipyard);
    setup.writeCompanionFile('NavRoute.json', navRoute);

    const factions = [{ Name: 'Mother Gaia', FactionState: 'None', Influence: 0.5, MyReputation: 50, HappiestSystem: true, HomeSystem: true, SquadronFaction: false }];
    await setup.play([
      ...sessionStart('2026-01-01T01:00:00Z'),
      event('Location', { ...SOL, Docked: false, Latitude: 1, Longitude: 2, Wanted: false, Factions: factions, SystemEconomy: '$economy_HighTech;', SystemEconomy_Localised: 'High Tech' }, '2026-01-01T01:00:01Z'),
      event('Scan', { ScanType: 'AutoScan', BodyName: 'Earth', BodyID: 3, StarSystem: 'Sol', SystemAddress: SOL.SystemAddress, DistanceFromArrivalLS: 500 }, '2026-01-01T01:00:02Z'),
      event('SAASignalsFound', { BodyName: 'Earth', BodyID: 3, SystemAddress: SOL.SystemAddress, Signals: [{ Type: '$SAA_SignalType_Human;', Type_Localised: 'Human', Count: 4 }] }, '2026-01-01T01:00:03Z'),
      event('FSSDiscoveryScan', { Progress: 0.4, BodyCount: 10, NonBodyCount: 3, SystemName: 'Sol', SystemAddress: SOL.SystemAddress }, '2026-01-01T01:00:04Z'),
      event('FSSAllBodiesFound', { SystemName: 'Sol', SystemAddress: SOL.SystemAddress, Count: 10 }, '2026-01-01T01:00:05Z'),
      event('FSSBodySignals', { BodyName: 'Earth', BodyID: 3, SystemAddress: SOL.SystemAddress, Signals: [{ Type: '$SAA_SignalType_Human;', Type_Localised: 'Human', Count: 4 }] }, '2026-01-01T01:00:06Z'),
      event('FSSSignalDiscovered', { SystemAddress: SOL.SystemAddress, SignalName: 'Abraham Lincoln', IsStation: true }, '2026-01-01T01:00:07Z'),
      event('FSSSignalDiscovered', { SystemAddress: SOL.SystemAddress, SignalName: '$USS;', SignalName_Localised: 'Unidentified signal source', USSType: '$USS_Type_MissionTarget;', TimeRemaining: 900 }, '2026-01-01T01:00:07Z'),
      event('FSSSignalDiscovered', { SystemAddress: SOL.SystemAddress, SignalName: '$USS;', USSType: '$USS_Type_Salvage;', USSType_Localised: 'Degraded emissions', ThreatLevel: 0, TimeRemaining: 600 }, '2026-01-01T01:00:07Z'),
      event('ApproachBody', { StarSystem: 'Sol', SystemAddress: SOL.SystemAddress, Body: 'Earth', BodyID: 3 }, '2026-01-01T01:00:08Z'),
      event('CodexEntry', { EntryID: 1400102, Name: '$Codex_Ent_Earth;', Name_Localised: 'Earth', SubCategory: '$Codex_SubCategory_Planets;', Category: '$Codex_Category_Astro;', Region: '$Codex_RegionName_18;', System: 'Sol', SystemAddress: SOL.SystemAddress, BodyID: 3, IsNewEntry: true, NewTraitsDiscovered: false, VoucherAmount: 0 }, '2026-01-01T01:00:09Z'),
      event('ApproachSettlement', { Name: 'Somewhere', MarketID: 3700000000, SystemAddress: SOL.SystemAddress, BodyID: 3, BodyName: 'Earth', Latitude: 10, Longitude: 20, StationFaction: { Name: 'Mother Gaia', Name_Localised: 'Mother Gaia' }, StationEconomies: [{ Name: '$economy_Tourism;', Name_Localised: 'Tourism', Proportion: 1 }] }, '2026-01-01T01:00:10Z'),
      event('NavBeaconScan', { SystemAddress: SOL.SystemAddress, NumBodies: 10 }, '2026-01-01T01:00:11Z'),
      event('ScanBaryCentre', { StarSystem: 'Sol', SystemAddress: SOL.SystemAddress, BodyID: 1, SemiMajorAxis: 1000, Eccentricity: 0.1 }, '2026-01-01T01:00:12Z'),
      event('DockingGranted', { LandingPad: 5, MarketID: 128016640, StationName: 'Abraham Lincoln', StationName_Localised: 'Abraham Lincoln', StationType: 'Orbis' }, '2026-01-01T01:00:13Z'),
      event('Docked', { StationName: 'Abraham Lincoln', StationType: 'Orbis', StarSystem: 'Sol', SystemAddress: SOL.SystemAddress, MarketID: 128016640, Wanted: false, ActiveFine: true, CockpitBreach: false, StationEconomies: [{ Name: '$economy_Service;', Name_Localised: 'Service', Proportion: 1 }] }, '2026-01-01T01:00:14Z'),
      event('Market', { MarketID: 128016640, StationName: 'Abraham Lincoln', StarSystem: 'Sol' }, market.timestamp),
      event('Outfitting', { MarketID: 128016640, StationName: 'Abraham Lincoln', StarSystem: 'Sol' }, outfitting.timestamp),
      event('Shipyard', { MarketID: 128016640, StationName: 'Abraham Lincoln', StarSystem: 'Sol' }, shipyard.timestamp),
      event('NavRoute', {}, navRoute.timestamp),
      event('FSDJump', { ...ALPHA, Body: 'Alpha Centauri', JumpDist: 4.3, FuelUsed: 1, FuelLevel: 10, BoostUsed: 1, Wanted: false, Factions: factions }, '2026-01-01T01:01:00Z'),
    ]);
    await setup.sendAll();

    const sent = setup.sent();
    for (const message of sent) assert.deepEqual(eddnSchemaErrors(message), [], `${message.$schemaRef} ${message.message.event ?? ''}`);
    const bySchema = (name) => sent.filter((message) => message.$schemaRef === `https://eddn.edcd.io/schemas/${name}/test`).map((message) => message.message);
    assert.deepEqual([...new Set(sent.map((message) => message.$schemaRef.replace('https://eddn.edcd.io/schemas/', '')))].sort(), [
      'approachsettlement/1/test', 'codexentry/1/test', 'commodity/3/test', 'dockinggranted/1/test', 'fssallbodiesfound/1/test', 'fssbodysignals/1/test',
      'fssdiscoveryscan/1/test', 'fsssignaldiscovered/1/test', 'journal/1/test', 'navbeaconscan/1/test', 'navroute/1/test', 'outfitting/2/test', 'scanbarycentre/1/test', 'shipyard/2/test',
    ], 'every schema, all on /test');

    assert.deepEqual(sent[0].header, { uploaderID: 'TESTER', softwareName: 'ED Journal Tool', softwareVersion: sent[0].header.softwareVersion, gameversion: '4.2.1.0', gamebuild: 'r321/r0 ' });
    const text = JSON.stringify(sent);
    for (const personal of ['_Localised', 'MyReputation', 'HappiestSystem', 'FuelUsed', 'JumpDist', 'Wanted', 'ActiveFine', 'Progress', 'TimeRemaining', 'IsNewEntry', 'MissionTarget']) {
      assert.equal(text.includes(personal), false, `${personal} isn’t sent`);
    }

    const journal = bySchema('journal/1');
    assert.deepEqual(journal.map((message) => message.event), ['Location', 'Scan', 'SAASignalsFound', 'Docked', 'FSDJump']);
    assert.deepEqual(journal[1].StarPos, SOL.StarPos, 'Scan gets the position of the system it was in');
    assert.equal(journal[2].StarSystem, 'Sol');
    assert.equal(journal[0].horizons, true);
    assert.equal(journal[0].odyssey, true);

    const [signals] = bySchema('fsssignaldiscovered/1');
    assert.deepEqual(signals.signals.map((signal) => signal.SignalName), ['Abraham Lincoln', '$USS;'], 'one message, without the mission target');
    assert.equal(signals.timestamp, '2026-01-01T01:00:07Z');

    assert.equal(bySchema('codexentry/1')[0].BodyName, 'Earth', 'the body it was found at');
    assert.deepEqual(bySchema('commodity/3')[0].commodities.map((commodity) => commodity.name), ['explosives'], 'names made plain; drones left out');
    assert.deepEqual(bySchema('outfitting/2')[0].modules, ['Hpt_pulselaser_fixed_small', 'sidewinder_Armour_grade1']);
    assert.deepEqual(bySchema('shipyard/2')[0].ships, ['cobramkiii', 'sidewinder']);
    assert.equal(bySchema('navroute/1')[0].Route.length, 2);
    assert.deepEqual(setup.outbox().filter((row) => row.state !== 'sent'), []);
  } finally {
    await setup.close();
  }
});

test('EDDN: nothing goes with the wrong system, while crewing, or from an old companion file', async () => {
  const setup = await createEddnFixture();
  try {
    await setup.start();
    // Market.json is from another visit (its timestamp isn't the event's).
    setup.writeCompanionFile('Market.json', { timestamp: '2026-01-01T00:59:00Z', event: 'Market', MarketID: 1, StationName: 'X', StarSystem: 'Sol', Items: [] });
    await setup.play([
      ...sessionStart('2026-01-01T01:00:00Z', { odyssey: false }),
      event('Location', { ...SOL, Docked: false }, '2026-01-01T01:00:01Z'),
      event('FSDJump', { ...ALPHA }, '2026-01-01T01:00:02Z'),
      // A scan from Sol written after the jump: it can't be given Alpha Centauri's position.
      event('Scan', { ScanType: 'AutoScan', BodyName: 'Earth', BodyID: 3, StarSystem: 'Sol', SystemAddress: SOL.SystemAddress }, '2026-01-01T01:00:03Z'),
      event('Market', { MarketID: 1, StationName: 'X', StarSystem: 'Sol' }, '2026-01-01T01:00:04Z'),
      event('JoinACrew', { Captain: 'SOMEONE ELSE' }, '2026-01-01T01:00:05Z'),
      event('FSDJump', { ...SOL }, '2026-01-01T01:00:06Z'),
      event('QuitACrew', { Captain: 'SOMEONE ELSE' }, '2026-01-01T01:00:07Z'),
      event('FSDJump', { ...ALPHA }, '2026-01-01T01:00:08Z'),
    ]);
    await setup.sendAll();
    const sent = setup.sent();
    assert.deepEqual(sent.map((message) => `${message.message.event} ${message.message.StarSystem}`), ['Location Sol', 'FSDJump Alpha Centauri', 'FSDJump Alpha Centauri']);
    assert.equal(sent[0].message.horizons, true);
    assert.equal('odyssey' in sent[0].message, false, 'no odyssey flag when LoadGame doesn’t say');
  } finally {
    await setup.close();
  }
});

test('EDDN: a carrier’s bartender is sent, an unchanged market isn’t sent again, and beta data only goes to /test', async () => {
  const setup = await createEddnFixture();
  try {
    await setup.start();
    // As after the switch to live schemas: only beta data still goes to /test.
    setup.reporter.endpoints = { ...setup.reporter.endpoints, eddnTestSchemas: false };
    const materials = { timestamp: '2026-01-01T01:00:02Z', event: 'FCMaterials', MarketID: 3700000001, CarrierName: 'TEST CARRIER', CarrierID: 'ABC-123', Items: [
      { id: 128961524, Name: '$aerogel_name;', Name_Localised: 'Aerogel', Price: 500, Stock: 0, Demand: 10 },
    ] };
    setup.writeCompanionFile('FCMaterials.json', materials);
    const market = { timestamp: '2026-01-01T01:00:03Z', event: 'Market', MarketID: 1, StationName: 'X', StarSystem: 'Sol', Items: [] };
    setup.writeCompanionFile('Market.json', market);
    await setup.play([
      ...sessionStart('2026-01-01T01:00:00Z'),
      event('FCMaterials', { MarketID: 3700000001, CarrierName: 'TEST CARRIER', CarrierID: 'ABC-123' }, materials.timestamp),
      event('Market', { MarketID: 1, StationName: 'X', StarSystem: 'Sol' }, market.timestamp),
    ]);
    // The market screen opened again with nothing changed.
    setup.writeCompanionFile('Market.json', { ...market, timestamp: '2026-01-01T01:00:20Z' });
    await setup.play([...sessionStart('2026-01-01T01:00:19Z'), event('Market', { MarketID: 1, StationName: 'X', StarSystem: 'Sol' }, '2026-01-01T01:00:20Z')]);

    // A beta game.
    setup.fixture.writeJournal([
      event('Fileheader', { part: 1, Odyssey: true, gameversion: '4.3.0.0 Beta', build: 'r400/r0 ' }, '2026-01-01T01:01:00Z'),
      event('Commander', { FID: 'F1', Name: 'TESTER' }, '2026-01-01T01:01:00Z'),
      event('LoadGame', { FID: 'F1', Commander: 'TESTER', Horizons: true, Odyssey: true, Ship: 'sidewinder', ShipID: 1, Credits: 1000, GameMode: 'Solo' }, '2026-01-01T01:01:00Z'),
      event('Location', { ...SOL, Docked: false }, '2026-01-01T01:01:01Z'),
    ]);
    await setup.fixture.build();
    await setup.reporter.processNewEntries();
    await setup.sendAll();

    const sent = setup.sent();
    for (const message of sent) assert.deepEqual(eddnSchemaErrors(message), []);
    assert.deepEqual(sent.map((message) => message.$schemaRef.replace('https://eddn.edcd.io/schemas/', '')), ['fcmaterials_journal/1', 'commodity/3', 'journal/1/test']);
    assert.deepEqual(sent[0].message.Items, [{ id: 128961524, Name: '$aerogel_name;', Price: 500, Stock: 0, Demand: 10 }]);
    assert.deepEqual(sent[1].message.commodities, [], 'an empty market is sent: a carrier’s orders ending matters');
  } finally {
    await setup.close();
  }
});

test('EDDN: a system address past 2^53 goes digit for digit', async () => {
  const setup = await createEddnFixture();
  try {
    await setup.start();
    // JSON.rawJSON writes it into the journal exactly, as the game does.
    const far = { StarSystem: 'Far Away AA-A a1-600', SystemAddress: JSON.rawJSON('9007199254740993'), StarPos: [1, 2, 3] };
    await setup.play([
      ...sessionStart('2026-01-01T01:00:00Z'),
      event('FSDJump', { ...far, JumpDist: 10, Factions: [] }, '2026-01-01T01:00:01Z'),
      event('FSSDiscoveryScan', { Progress: 0.4, BodyCount: 10, NonBodyCount: 3, SystemName: far.StarSystem, SystemAddress: far.SystemAddress }, '2026-01-01T01:00:02Z'),
    ]);
    await setup.sendAll();

    const messages = setup.sent().map((body) => body.message);
    const byEvent = Object.fromEntries(messages.map((message) => [message.event, message]));
    assert.ok(byEvent.FSDJump && byEvent.FSSDiscoveryScan, `both sent (got ${messages.map((message) => message.event)})`);
    for (const message of [byEvent.FSDJump, byEvent.FSSDiscoveryScan]) assert.match(JSON.stringify(message), /"SystemAddress":9007199254740993[,}]/);
  } finally {
    await setup.close();
  }
});

test('EDDN: refused messages aren’t retried, a gateway that’s down is, and an outdated schema stops sending', async () => {
  const setup = await createEddnFixture();
  try {
    await setup.start();
    await setup.play([
      ...sessionStart('2026-01-01T01:00:00Z'),
      event('Location', { ...SOL, Docked: false }, '2026-01-01T01:00:01Z'),
      event('FSDJump', { ...ALPHA }, '2026-01-01T01:00:02Z'),
      event('FSDJump', { ...SOL }, '2026-01-01T01:00:03Z'),
    ]);

    let answers = [{ status: 400, body: 'FAIL: Schema Validation: bad' }, { status: 503, body: 'down' }];
    setup.servers.respondWith('eddn', () => answers.shift() ?? { status: 200, body: 'OK' });
    await setup.reporter.sendDue();
    assert.deepEqual(setup.outbox().map((row) => [row.event, row.state, row.httpStatus]), [['Location', 'failed', 400], ['FSDJump', 'pending', 503], ['FSDJump', 'pending', null]], 'the rest wait after a 503');
    assert.equal(setup.outbox()[2].attempts, 0, 'the one not tried isn’t counted as a try');

    setup.clock.now += 61 * 1000;
    await setup.reporter.sendDue();
    assert.deepEqual(setup.outbox().map((row) => row.state), ['failed', 'sent', 'sent']);

    answers = [{ status: 426, body: 'FAIL: Oudated Schema: journal/1' }];
    await setup.play([...sessionStart('2026-01-01T01:04:59Z'), event('FSDJump', { ...ALPHA }, '2026-01-01T01:05:00Z'), event('FSDJump', { ...SOL }, '2026-01-01T01:05:01Z')]);
    await setup.reporter.sendDue();
    await setup.reporter.sendDue();
    assert.deepEqual(setup.outbox().slice(3).map((row) => row.state), ['failed', 'pending']);
    assert.match(setup.reporter.getSummary().services[0].stoppedReason, /Update EDJT/);
  } finally {
    await setup.close();
  }
});
