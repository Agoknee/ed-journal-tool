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
import { inaraStateKeys } from '../src/reporting/inara.mjs';
import { REPORTING_SERVICES } from '../src/reporting/services.mjs';
import { SecretStore } from '../src/settings/secret-store.mjs';
import { SettingsStore } from '../src/settings/settings-store.mjs';
import { createFixture, event } from './helpers/journal-fixture.mjs';

// The real Inara code, sending to the local stand-in: nothing reaches Inara.

const STARTED_AT = Date.parse('2026-01-01T00:30:00Z');
const NO_SWITCHES = { check: () => ({ isOff: false, reason: null, removeFields: [] }) };
const INARA = REPORTING_SERVICES.find((service) => service.name === 'inara');
const SOL = { StarSystem: 'Sol', SystemAddress: 10477373803, StarPos: [0, 0, 0] };
const ALPHA = { StarSystem: 'Alpha Centauri', SystemAddress: 1458376315610, StarPos: [3.03125, -0.09375, 3.15625] };

function sessionStart(at, { gameVersion = '4.2.1.0' } = {}) {
  return [
    event('Fileheader', { part: 1, Odyssey: true, gameversion: gameVersion, build: 'r321/r0 ' }, at),
    event('Commander', { FID: 'F1', Name: 'TESTER' }, at),
    event('LoadGame', { FID: 'F1', Commander: 'TESTER', Horizons: true, Odyssey: true, Ship: 'sidewinder', ShipID: 1, Credits: 123456, Loan: 0, GameMode: 'Solo' }, at),
  ];
}

async function createInaraFixture() {
  const fixture = await createFixture();
  const servers = await startMockReportingServers();
  const settingsDirectory = mkdtempSync(path.join(os.tmpdir(), 'edjt-inara-'));
  const settings = new SettingsStore({ filePath: path.join(settingsDirectory, 'settings.json') });
  const reportingSettings = new ReportingSettings({ settings, secrets: new SecretStore({ method: 'keyfile', keyDirectory: settingsDirectory }) });
  const clock = { now: Date.parse('2026-01-01T01:05:00Z') };
  const reporter = new Reporter({
    database: fixture.database,
    eventHub: new EventHub(),
    reportingSettings,
    killSwitches: NO_SWITCHES,
    endpoints: { ...mockEndpoints(servers.port), inaraIsBeingDeveloped: true },
    services: [INARA],
    now: () => clock.now,
    startedAt: STARTED_AT,
  });
  return {
    fixture,
    servers,
    reporter,
    reportingSettings,
    clock,
    /** The requests the stand-in got. */
    sent: () => servers.requests.filter((request) => request.service === 'inara').map((request) => request.body),
    /** Every event sent, in order. */
    sentEvents: () => servers.requests.filter((request) => request.service === 'inara').flatMap((request) => request.body.events),
    outbox: () => fixture.database.prepare('SELECT event, state, reason, attempts, http_status AS httpStatus, message FROM report_outbox ORDER BY id').all()
      .map((row) => ({ ...row, eventName: JSON.parse(row.message).eventName, message: undefined })),
    writeCompanionFile(name, contents) {
      writeFileSync(path.join(fixture.journalDirectory, name), JSON.stringify(contents));
    },
    commander: () => reporter.findCommander(fixture.commanderId()),
    async start() {
      fixture.writeJournal(sessionStart('2026-01-01T00:00:00Z'));
      await fixture.build();
      reporter.start();
      const commander = reporter.findCommander(fixture.commanderId());
      await reportingSettings.setApiKey(commander.key, 'inara', 'test-inara-key');
      reporter.setServiceEnabled(commander, 'inara', true);
    },
    async play(events) {
      fixture.writeJournal(events);
      await fixture.build();
      await reporter.processNewEntries();
    },
    /** Sends until nothing is waiting, past Inara's 35 s between requests each turn. */
    async sendAll() {
      for (let turn = 0; turn < 10; turn++) {
        await reporter.sendDue();
        clock.now += 40 * 1000;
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

const loadout = {
  Ship: 'sidewinder', ShipID: 1, ShipName: 'Little One', ShipIdent: 'LO-01', HullValue: 5000, ModulesValue: 20000, Rebuy: 1250, MaxJumpRange: 9.5, CargoCapacity: 4,
  Modules: [
    { Slot: 'SmallHardpoint1', Item: 'hpt_pulselaser_fixed_small', On: true, Priority: 0, Health: 1, Value: 2000,
      Engineering: { Engineer: 'Tod "The Blaster" McQuinn', EngineerID: 300260, BlueprintID: 128673590, BlueprintName: 'Weapon_Overcharged', Level: 2, Quality: 0.5, ExperimentalEffect: 'special_concordant_sequence', ExperimentalEffect_Localised: 'Concordant Sequence',
        Modifiers: [{ Label: 'DamagePerSecond', Value: 10.5, OriginalValue: 7.8, LessIsGood: 0 }, { Label: 'DamageType', ValueStr: '$Thermic;', ValueStr_Localised: 'Thermal' }] } },
    { Slot: 'MainEngines', Item: 'int_engine_size2_class1', On: true, Priority: 0, Health: 0.9 },
  ],
};

test('Inara: a session becomes one batch of Inara events, with the header Inara asks for', async () => {
  const setup = await createInaraFixture();
  try {
    await setup.start();
    await setup.play([
      ...sessionStart('2026-01-01T01:00:00Z'),
      event('Rank', { Combat: 3, Trade: 5, Explore: 8, Soldier: 0, Exobiologist: 0, Empire: 2, Federation: 0, CQC: 0 }, '2026-01-01T01:00:01Z'),
      event('Progress', { Combat: 50, Trade: 10, Explore: 99, Soldier: 0, Exobiologist: 0, Empire: 20, Federation: 0, CQC: 0 }, '2026-01-01T01:00:01Z'),
      event('Reputation', { Empire: 75.5, Federation: -10, Alliance: 0 }, '2026-01-01T01:00:01Z'),
      event('EngineerProgress', { Engineers: [{ Engineer: 'Felicity Farseer', EngineerID: 300100, Progress: 'Unlocked', RankProgress: 0, Rank: 3 }, { Engineer: 'Elvira Martuuk', EngineerID: 300160, Progress: 'Invited' }] }, '2026-01-01T01:00:01Z'),
      event('Materials', { Raw: [{ Name: 'iron', Count: 10 }], Manufactured: [{ Name: 'shieldemitters', Name_Localised: 'Shield Emitters', Count: 3 }], Encoded: [] }, '2026-01-01T01:00:01Z'),
      event('Location', { ...SOL, Docked: true, StationName: 'Abraham Lincoln', MarketID: 128016640, StationType: 'Orbis', Body: 'Earth', BodyType: 'Planet', Factions: [{ Name: 'Sol Workers', MyReputation: 50 }] }, '2026-01-01T01:00:02Z'),
      event('Statistics', { Bank_Account: { Current_Wealth: 999999 }, Combat: { Bounties_Claimed: 2 } }, '2026-01-01T01:00:03Z'),
      // The game docks the commander again at session start; that's no journey.
      event('Docked', { ...SOL, StationName: 'Abraham Lincoln', MarketID: 128016640, StationType: 'Orbis', Taxi: false, Multicrew: false }, '2026-01-01T01:00:04Z'),
      event('Loadout', loadout, '2026-01-01T01:00:05Z'),
      event('Cargo', { Vessel: 'Ship', Count: 3, Inventory: [{ Name: 'gold', Count: 3, Stolen: 1 }] }, '2026-01-01T01:00:06Z'),
      event('MissionAccepted', { Name: 'Mission_Delivery', MissionID: 42, Faction: 'Sol Workers', Influence: '++', Reputation: '+', Expiry: '2026-01-02T00:00:00Z', DestinationSystem: 'Alpha Centauri', DestinationStation: 'Hutton Orbital', Commodity: '$Gold_Name;', Count: 3 }, '2026-01-01T01:00:07Z'),
      event('Undocked', { StationName: 'Abraham Lincoln', MarketID: 128016640 }, '2026-01-01T01:00:10Z'),
      event('MaterialCollected', { Category: 'Raw', Name: 'iron', Count: 2 }, '2026-01-01T01:00:20Z'),
      event('FSDJump', { ...ALPHA, JumpDist: 4.38, Taxi: false, Factions: [{ Name: 'Alpha Rule', MyReputation: -25 }] }, '2026-01-01T01:01:00Z'),
      event('Docked', { ...ALPHA, StationName: 'Hutton Orbital', MarketID: 128000000, StationType: 'Outpost', Taxi: false, Multicrew: false }, '2026-01-01T01:02:00Z'),
    ]);
    await setup.sendAll();

    const requests = setup.sent();
    assert.equal(requests.length, 1, 'one request for the whole session');
    assert.deepEqual(requests[0].header, { appName: 'ED Journal Tool', appVersion: requests[0].header.appVersion, isBeingDeveloped: true, APIkey: 'test-inara-key', commanderName: 'TESTER', commanderFrontierID: 'F1' });

    const events = requests[0].events;
    const named = (name) => events.filter((inaraEvent) => inaraEvent.eventName === name);
    assert.deepEqual(named('setCommanderCredits').map((inaraEvent) => inaraEvent.eventData), [{ commanderCredits: 123456, commanderLoan: 0, commanderAssets: 999999 }]);
    assert.deepEqual(named('setCommanderGameStatistics')[0].eventData, { Bank_Account: { Current_Wealth: 999999 }, Combat: { Bounties_Claimed: 2 } });
    assert.deepEqual(named('setCommanderRankPilot')[0].eventData.find((rank) => rank.rankName === 'explore'), { rankName: 'explore', rankValue: 8, rankProgress: 0.99 });
    assert.deepEqual(named('setCommanderReputationMajorFaction')[0].eventData, [
      { majorfactionName: 'empire', majorfactionReputation: 0.755 }, { majorfactionName: 'federation', majorfactionReputation: -0.1 }, { majorfactionName: 'alliance', majorfactionReputation: 0 },
    ]);
    assert.deepEqual(named('setCommanderRankEngineer')[0].eventData, [{ engineerName: 'Felicity Farseer', rankStage: 'Unlocked', rankValue: 3 }, { engineerName: 'Elvira Martuuk', rankStage: 'Invited' }]);

    // Materials changed twice: only the newest list goes.
    assert.deepEqual(named('setCommanderInventoryMaterials').map((inaraEvent) => inaraEvent.eventData), [[{ itemName: 'iron', itemCount: 12 }, { itemName: 'shieldemitters', itemCount: 3 }]]);
    assert.deepEqual(named('setCommanderInventoryCargo')[0].eventData, [{ itemName: 'gold', itemCount: 2, isStolen: false }, { itemName: 'gold', itemCount: 1, isStolen: true }]);

    assert.deepEqual(named('setCommanderTravelLocation')[0].eventData, { starsystemName: 'Sol', starsystemCoords: [0, 0, 0], stationName: 'Abraham Lincoln', marketID: 128016640, starsystemBodyName: 'Earth' });
    assert.deepEqual(named('addCommanderTravelDock').map((inaraEvent) => inaraEvent.eventData), [{ starsystemName: 'Alpha Centauri', stationName: 'Hutton Orbital', marketID: 128000000, shipType: 'sidewinder', shipGameID: 1 }], 'only the dock after a journey');
    assert.deepEqual(named('addCommanderTravelFSDJump')[0].eventData, { starsystemName: 'Alpha Centauri', starsystemCoords: ALPHA.StarPos, jumpDistance: 4.38, shipType: 'sidewinder', shipGameID: 1 });
    assert.deepEqual(named('setCommanderReputationMinorFaction').map((inaraEvent) => inaraEvent.eventData), [[{ minorfactionName: 'Sol Workers', minorfactionReputation: 0.5 }], [{ minorfactionName: 'Alpha Rule', minorfactionReputation: -0.25 }]]);

    assert.deepEqual(named('setCommanderShip')[0].eventData, { shipType: 'sidewinder', shipGameID: 1, isCurrentShip: true, shipName: 'Little One', shipIdent: 'LO-01', shipMaxJumpRange: 9.5, shipCargoCapacity: 4, shipHullValue: 5000, shipModulesValue: 20000, shipRebuyCost: 1250 });
    assert.deepEqual(named('setCommanderShipLoadout')[0].eventData.shipLoadout[0], {
      slotName: 'SmallHardpoint1', itemName: 'hpt_pulselaser_fixed_small', itemValue: 2000, itemHealth: 1, isOn: true, itemPriority: 0,
      engineering: {
        blueprintName: 'Weapon_Overcharged', blueprintLevel: 2, blueprintQuality: 0.5, experimentalEffect: 'special_concordant_sequence',
        modifiers: [{ name: 'DamagePerSecond', value: 10.5, originalValue: 7.8, lessIsGood: false }, { name: 'DamageType', value: '$Thermic;' }],
      },
    });
    assert.deepEqual(named('addCommanderMission')[0].eventData, {
      missionName: 'Mission_Delivery', missionGameID: 42, starsystemNameOrigin: 'Sol', stationNameOrigin: 'Abraham Lincoln', minorfactionNameOrigin: 'Sol Workers',
      missionExpiry: '2026-01-02T00:00:00Z', influenceGain: '++', reputationGain: '+', starsystemNameTarget: 'Alpha Centauri', stationNameTarget: 'Hutton Orbital', commodityName: '$Gold_Name;', commodityCount: 3,
    });
    // Each event carries its journal time and its outbox id, to match Inara's answer to it.
    assert.ok(events.every((inaraEvent) => /^2026-01-01T01:0\d:\d\dZ$/.test(inaraEvent.eventTimestamp) && Number.isInteger(inaraEvent.eventCustomID)));

    const outbox = setup.outbox();
    assert.deepEqual(outbox.filter((row) => row.state === 'skipped').map((row) => [row.eventName, row.reason]), [['setCommanderInventoryMaterials', 'replaced by a newer update']]);
    assert.ok(outbox.filter((row) => row.state !== 'skipped').every((row) => row.state === 'sent'));
  } finally {
    await setup.close();
  }
});

test('Inara: materials picked up after session start are sent, up to the grade’s cap', async () => {
  const setup = await createInaraFixture();
  try {
    await setup.start();
    const [fileheader, commander, loadGame] = sessionStart('2026-01-01T01:00:00Z');
    await setup.play([
      // The game's order: Materials comes before LoadGame.
      fileheader, commander,
      event('Materials', { Raw: [], Manufactured: [{ Name: 'improvisedcomponents', Name_Localised: 'Improvised Components', Count: 90 }], Encoded: [] }, '2026-01-01T01:00:00Z'),
      loadGame,
      ...['01:00:10', '01:00:20', '01:00:30', '01:00:40'].map((time) => event('MaterialCollected', { Category: 'Manufactured', Name: 'improvisedcomponents', Count: 3 }, `2026-01-01T${time}Z`)),
    ]);
    await setup.sendAll();
    const lists = setup.sentEvents().filter((inaraEvent) => inaraEvent.eventName === 'setCommanderInventoryMaterials').map((inaraEvent) => inaraEvent.eventData);
    assert.deepEqual(lists, [[{ itemName: 'improvisedcomponents', itemCount: 100 }]], 'the newest list, capped at 100 for grade 5');
  } finally {
    await setup.close();
  }
});

test('Inara: friends are added when they come online (once a session) or accept, and removed when lost', async () => {
  const setup = await createInaraFixture();
  try {
    await setup.start();
    const friend = (status, name, time) => event('Friends', { Status: status, Name: name }, `2026-01-01T${time}Z`);
    await setup.play([
      ...sessionStart('2026-01-01T01:00:00Z'),
      friend('Online', 'ALICE', '01:00:10'), friend('Offline', 'ALICE', '01:00:20'), friend('Online', 'ALICE', '01:00:30'),
      friend('Requested', 'BOB', '01:00:40'), friend('Added', 'BOB', '01:00:50'),
      friend('Lost', 'CAROL', '01:01:00'), friend('Declined', 'DAVE', '01:01:10'),
    ]);
    await setup.play([...sessionStart('2026-01-01T01:02:00Z'), friend('Online', 'ALICE', '01:02:10')]);
    await setup.sendAll();
    assert.deepEqual(setup.sentEvents().filter((inaraEvent) => inaraEvent.eventName.endsWith('Friend')).map((inaraEvent) => [inaraEvent.eventName, inaraEvent.eventData.commanderName, inaraEvent.eventData.gamePlatform]), [
      ['addCommanderFriend', 'ALICE', 'pc'], ['addCommanderFriend', 'BOB', 'pc'], ['delCommanderFriend', 'CAROL', 'pc'], ['delCommanderFriend', 'DAVE', 'pc'],
      ['addCommanderFriend', 'ALICE', 'pc'],
    ]);
  } finally {
    await setup.close();
  }
});

test('Inara: each community goal is sent with the commander’s progress, and again only when either changes', async () => {
  const setup = await createInaraFixture();
  try {
    await setup.start();
    const goal = (contribution, overrides = {}) => ({
      CGID: 862, Title: 'Faulcon DeLacy Exploration Initiative', SystemName: 'HD 232819', MarketName: 'Magrathea II', Expiry: '2026-01-29T10:00:01Z',
      IsComplete: false, CurrentTotal: 3522312, PlayerContribution: contribution, NumContributors: 9265, TopTier: { Name: 'Tier 6', Bonus: '' },
      TopRankSize: 10, PlayerInTopRank: false, TierReached: 'Tier 5', PlayerPercentileBand: 75, Bonus: 250000000, ...overrides,
    });
    const otherGoal = { CGID: 900, Title: 'Other Goal', SystemName: 'Sol', MarketName: 'Abraham Lincoln', Expiry: '2026-02-01T00:00:00Z', IsComplete: false,
      CurrentTotal: 10, PlayerContribution: 0, NumContributors: 2, TopTier: { Name: 'Tier 3', Bonus: 'A new outpost' }, TopRankSize: 10, PlayerInTopRank: false, PlayerPercentileBand: 100 };
    const goals = (time, ...currentGoals) => event('CommunityGoal', { CurrentGoals: currentGoals }, `2026-01-01T${time}Z`);
    const sentGoalEvents = () => setup.sentEvents().filter((inaraEvent) => inaraEvent.eventName.includes('CommunityGoal'));

    await setup.play([...sessionStart('2026-01-01T01:00:00Z'), goals('01:00:10', goal(115), otherGoal), goals('01:00:20', goal(115), otherGoal)]);
    await setup.sendAll();
    assert.deepEqual(sentGoalEvents().map((inaraEvent) => inaraEvent.eventData), [
      { communitygoalGameID: 862, communitygoalName: 'Faulcon DeLacy Exploration Initiative', starsystemName: 'HD 232819', stationName: 'Magrathea II', goalExpiry: '2026-01-29T10:00:01Z',
        tierReached: 5, tierMax: 6, topRankSize: 10, isCompleted: false, contributorsNum: 9265, contributionsTotal: 3522312 },
      { communitygoalGameID: 862, contribution: 115, percentileBand: 75, percentileBandReward: 250000000, isTopRank: false },
      { communitygoalGameID: 900, communitygoalName: 'Other Goal', starsystemName: 'Sol', stationName: 'Abraham Lincoln', goalExpiry: '2026-02-01T00:00:00Z',
        tierMax: 3, topRankSize: 10, isCompleted: false, contributorsNum: 2, contributionsTotal: 10, completionBonus: 'A new outpost' },
      { communitygoalGameID: 900, contribution: 0, percentileBand: 100, isTopRank: false },
    ], 'each goal, then the commander’s progress in it; the unchanged second entry adds nothing');

    // A new session with the same goals sends nothing. Then: the commander's progress; new totals
    // within the hour (nothing); a new tier; new totals an hour after the goal was last sent.
    // One journal, written a step at a time and sent in between, so waiting events don't collapse.
    const journal = [...sessionStart('2026-01-01T01:12:00Z')];
    let fileName;
    for (const step of [
      goals('01:12:10', goal(115), otherGoal),
      goals('01:12:20', goal(200), otherGoal),
      goals('01:40:00', goal(200, { CurrentTotal: 3600000, NumContributors: 9300 }), otherGoal),
      goals('01:50:00', goal(200, { CurrentTotal: 3700000, NumContributors: 9310, TierReached: 'Tier 6' }), otherGoal),
      goals('02:30:00', goal(200, { CurrentTotal: 3700000, NumContributors: 9310, TierReached: 'Tier 6' }), { ...otherGoal, CurrentTotal: 20 }),
      goals('02:51:00', goal(200, { CurrentTotal: 3800000, NumContributors: 9320, TierReached: 'Tier 6' }), otherGoal),
    ]) {
      journal.push(step);
      // Read as it happens, not as a catch-up (the clock only goes forward).
      setup.clock.now = Math.max(setup.clock.now, Date.parse(step.timestamp) + 1000);
      fileName = setup.fixture.writeJournal(journal, fileName ? { fileName } : {});
      await setup.fixture.build();
      await setup.reporter.processNewEntries();
      await setup.sendAll();
    }
    assert.deepEqual(sentGoalEvents().slice(4).map((inaraEvent) => [inaraEvent.eventName, inaraEvent.eventData.communitygoalGameID, inaraEvent.eventData.contribution ?? inaraEvent.eventData.tierReached ?? null, inaraEvent.eventData.contributionsTotal ?? null]), [
      ['setCommanderCommunityGoalProgress', 862, 200, null],
      ['setCommunityGoal', 862, 6, 3700000],
      ['setCommunityGoal', 900, null, 20],
      ['setCommunityGoal', 862, 6, 3800000],
    ], 'goal 900’s total went back at 02:51, within the hour after 02:30, so it wasn’t sent again');
  } finally {
    await setup.close();
  }
});

test('Inara: a suit loadout is sent whole when it changes, and deleted when it is', async () => {
  const setup = await createInaraFixture();
  try {
    await setup.start();
    const suit = { SuitID: 1849961637757304, SuitName: 'explorationsuit_class5', SuitName_Localised: '$ExplorationSuit_Class1_Name;', SuitMods: ['suit_nightvision'], LoadoutID: 4293000002 };
    const rifle = { SlotName: 'PrimaryWeapon1', SuitModuleID: 1836585513300546, ModuleName: 'wpn_m_assaultrifle_kinetic_fauto', ModuleName_Localised: 'Karma AR-50', Class: 3, WeaponMods: ['weapon_stability'] };
    const pistol = { SlotName: 'SecondaryWeapon', SuitModuleID: 1819000000000001, ModuleName: 'wpn_s_pistol_kinetic_sauto', Class: 1, WeaponMods: [] };
    await setup.play([
      ...sessionStart('2026-01-01T01:00:00Z'),
      event('SuitLoadout', { ...suit, LoadoutName: 'Exo', Modules: [rifle] }, '2026-01-01T01:00:01Z'),
    ]);
    await setup.sendAll();
    // Each sendAll moves the clock on 400 s, so the next sessions come after it (not as a catch-up).
    await setup.play([
      ...sessionStart('2026-01-01T01:12:00Z'),
      // The same loadout at the next session start: sent again (a new session sends the profile once).
      event('SuitLoadout', { ...suit, LoadoutName: 'Exo', Modules: [rifle] }, '2026-01-01T01:12:01Z'),
      event('RenameSuitLoadout', { SuitID: suit.SuitID, SuitName: suit.SuitName, LoadoutID: suit.LoadoutID, LoadoutName: 'Explorer' }, '2026-01-01T01:12:10Z'),
      event('LoadoutEquipModule', { LoadoutName: 'Explorer', SuitID: suit.SuitID, SuitName: suit.SuitName, LoadoutID: suit.LoadoutID, ...pistol }, '2026-01-01T01:12:20Z'),
      event('UpgradeWeapon', { Name: 'wpn_s_pistol_kinetic_sauto', SuitModuleID: pistol.SuitModuleID, Class: 2, Cost: 1000 }, '2026-01-01T01:12:30Z'),
      event('LoadoutRemoveModule', { LoadoutName: 'Explorer', SuitID: suit.SuitID, SuitName: suit.SuitName, LoadoutID: suit.LoadoutID, ...rifle }, '2026-01-01T01:12:40Z'),
    ]);
    await setup.sendAll();
    await setup.play([...sessionStart('2026-01-01T01:19:00Z'), event('DeleteSuitLoadout', { SuitID: suit.SuitID, SuitName: suit.SuitName, LoadoutID: suit.LoadoutID, LoadoutName: 'Explorer' }, '2026-01-01T01:19:10Z')]);
    await setup.sendAll();

    const suitEvents = setup.sentEvents().filter((inaraEvent) => inaraEvent.eventName.endsWith('SuitLoadout'));
    assert.deepEqual(suitEvents.map((inaraEvent) => inaraEvent.eventName), ['setCommanderSuitLoadout', 'setCommanderSuitLoadout', 'delCommanderSuitLoadout'], 'the changes in a request collapse into the newest');
    assert.deepEqual(suitEvents[0].eventData, {
      loadoutGameID: 4293000002, loadoutName: 'Exo', suitGameID: 1849961637757304, suitType: 'explorationsuit_class5', suitMods: ['suit_nightvision'],
      suitLoadout: [{ slotName: 'PrimaryWeapon1', itemName: 'wpn_m_assaultrifle_kinetic_fauto', itemClass: 3, itemGameID: 1836585513300546, engineering: [{ blueprintName: 'weapon_stability' }] }],
    });
    assert.deepEqual(suitEvents[1].eventData, {
      loadoutGameID: 4293000002, loadoutName: 'Explorer', suitGameID: 1849961637757304, suitType: 'explorationsuit_class5', suitMods: ['suit_nightvision'],
      suitLoadout: [{ slotName: 'SecondaryWeapon', itemName: 'wpn_s_pistol_kinetic_sauto', itemClass: 2, itemGameID: 1819000000000001 }],
    });
    assert.deepEqual(suitEvents[2].eventData, { loadoutGameID: 4293000002 });
  } finally {
    await setup.close();
  }
});

test('Inara: nothing from a beta or while crewing on someone else’s ship, and unchanged lists aren’t sent again', async () => {
  const setup = await createInaraFixture();
  try {
    await setup.start();
    await setup.play([
      ...sessionStart('2026-01-01T01:00:00Z', { gameVersion: '4.3.0.0 Beta' }),
      event('FSDJump', { ...ALPHA, JumpDist: 4.38 }, '2026-01-01T01:00:10Z'),
    ]);
    // Cargo from Cargo.json (the journal's own Cargo lists nothing after session start).
    setup.writeCompanionFile('Cargo.json', { timestamp: '2026-01-01T01:01:50Z', event: 'Cargo', Vessel: 'Ship', Count: 1, Inventory: [{ Name: 'drones', Count: 1, Stolen: 0 }] });
    await setup.play([
      ...sessionStart('2026-01-01T01:01:00Z'),
      event('JoinACrew', { Captain: 'SOMEONE ELSE' }, '2026-01-01T01:01:05Z'),
      event('FSDJump', { ...SOL, JumpDist: 4.38 }, '2026-01-01T01:01:10Z'),
      event('QuitACrew', { Captain: 'SOMEONE ELSE' }, '2026-01-01T01:01:20Z'),
      event('Loadout', loadout, '2026-01-01T01:01:30Z'),
      event('Loadout', loadout, '2026-01-01T01:01:40Z'),
      event('Cargo', { Vessel: 'Ship', Count: 1 }, '2026-01-01T01:01:50Z'),
    ]);
    await setup.sendAll();

    const names = setup.sentEvents().map((inaraEvent) => inaraEvent.eventName);
    assert.equal(names.includes('addCommanderTravelFSDJump'), false, 'no beta jump, no jump as crew');
    assert.deepEqual(names.filter((name) => name === 'setCommanderShipLoadout'), ['setCommanderShipLoadout'], 'the same loadout once');
    assert.deepEqual(setup.sentEvents().find((inaraEvent) => inaraEvent.eventName === 'setCommanderInventoryCargo').eventData, [{ itemName: 'drones', itemCount: 1, isStolen: false }]);
  } finally {
    await setup.close();
  }
});

test('Inara: a refused API key stops sending for the commander and keeps the events; bad events aren’t retried', async () => {
  const setup = await createInaraFixture();
  try {
    await setup.start();
    setup.servers.respondWith('inara', () => ({ status: 200, body: { header: { eventStatus: 400, eventStatusText: 'Invalid API key.' } } }));
    await setup.play([...sessionStart('2026-01-01T01:00:00Z'), event('FSDJump', { ...ALPHA, JumpDist: 4.38 }, '2026-01-01T01:00:10Z')]);
    await setup.sendAll();
    assert.equal(setup.sent().length, 1, 'tried once, then stopped');
    assert.ok(setup.outbox().every((row) => row.state === 'pending' && row.attempts === 0));
    const summary = setup.reporter.getSummary().commanders[0].services.inara;
    assert.match(summary.error, /Inara refused the request: Invalid API key\. Check/);

    // A new key: sending goes on. One event is refused, one gets a warning.
    setup.servers.respondWith('inara', (record) => ({ status: 200, body: { header: { eventStatus: 200 }, events: record.body.events.map((inaraEvent, index) => (
      index === 0 ? { eventCustomID: inaraEvent.eventCustomID, eventStatus: 400, eventStatusText: 'Unknown star system.' } : { eventCustomID: inaraEvent.eventCustomID, eventStatus: 202, eventStatusText: 'Near-neutral status not stored.' })) } }));
    await setup.reportingSettings.setApiKey(setup.commander().key, 'inara', 'new-key');
    await setup.sendAll();
    const outbox = setup.outbox();
    assert.equal(outbox[0].state, 'failed');
    assert.match(outbox[0].reason, /400: Unknown star system/);
    assert.ok(outbox.slice(1).every((row) => row.state === 'sent' && /202/.test(row.reason)));
    assert.equal(setup.sent().at(-1).header.APIkey, 'new-key');
  } finally {
    await setup.close();
  }
});

test('Inara: an empty answer or a server error is tried again later', async () => {
  const setup = await createInaraFixture();
  try {
    await setup.start();
    setup.servers.respondWith('inara', () => ({ status: 200, body: '' }));
    await setup.play([...sessionStart('2026-01-01T01:00:00Z'), event('FSDJump', { ...ALPHA, JumpDist: 4.38 }, '2026-01-01T01:00:10Z')]);
    await setup.reporter.sendDue();
    assert.ok(setup.outbox().every((row) => row.state === 'pending' && row.attempts === 1 && /empty answer/.test(row.reason)));
    setup.servers.respondWith('inara', null);
    await setup.sendAll();
    assert.ok(setup.outbox().every((row) => row.state === 'sent'));
  } finally {
    await setup.close();
  }
});

test('Inara: what an event sets, for skipping a catch-up\'s older updates', () => {
  assert.deepEqual(inaraStateKeys({ eventName: 'setCommanderInventoryMaterials', eventData: [], collapseKey: 'materials' }), ['materials']);
  assert.deepEqual(inaraStateKeys({ eventName: 'setCommanderTravelLocation', eventData: { starsystemName: 'Sol' }, collapseKey: null }), ['location']);
  assert.deepEqual(inaraStateKeys({ eventName: 'setCommanderShip', eventData: { shipType: 'sidewinder', shipGameID: 3, isCurrentShip: true }, collapseKey: null }), ['ship/3', 'current-ship']);
  assert.deepEqual(inaraStateKeys({ eventName: 'delCommanderShip', eventData: { shipType: 'sidewinder', shipGameID: 3 }, collapseKey: null }), ['ship/3']);
  assert.deepEqual(inaraStateKeys({ eventName: 'delCommanderSuitLoadout', eventData: { loadoutGameID: 7 }, collapseKey: null }), ['suit-loadout/7']);
  // Ranks and log events are kept by their time on Inara.
  assert.deepEqual(inaraStateKeys({ eventName: 'setCommanderRankPilot', eventData: [], collapseKey: null }), []);
  assert.deepEqual(inaraStateKeys({ eventName: 'addCommanderTravelFSDJump', eventData: {}, collapseKey: null }), []);
});
