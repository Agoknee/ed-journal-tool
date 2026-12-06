/**
 * A simulated game session, for screenshots of what only shows while someone is playing: the live
 * combat panel (an AFK massacre run under way) and cargo missions being worked on.
 *
 * It writes one journal, as the game would, for a made-up commander (CMDR BENDER) who took a stack
 * of massacre missions plus mining and delivery missions (some mining missions delivered in full and
 * waiting to be handed in, from two stations), flew to the target system and has been
 * fighting in a Resource Extraction Site for the last hour and a half. The timestamps are relative
 * to now and the journal isn't closed, so EDJT sees it as the game running right now; a Status.json
 * beside it gives the live ship state (shields, hardpoints, fuel), as the game writes.
 *
 * Two earlier, finished journals give him a fleet carrier with trade orders in every state the
 * carrier card shows: sell orders sold out (which the game keeps open), buy orders partly filled, a
 * filled buy order the game removed without saying so, and one set after the last market visit. A
 * Market.json from that visit, as the game writes it, gives what's left on each.
 *
 * startSimulatedEdjt runs a separate EDJT from source on those journals alone, with its own data
 * folder in %TEMP%, so it goes through the real ingester and stats like a real session, and neither
 * your EDJT, its database nor the test copy is touched. Systems, stations and factions are made up.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, openSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SIMULATION_ROOT = path.join(os.tmpdir(), 'edjt-simulation');
export const SIMULATION_PORT = 4270;
const READY_TIMEOUT_MS = 120 * 1000;

const COMMANDER = { name: 'BENDER', fid: 'F00002716' };
const CREDITS = 1_729_000_000;
const ORIGIN = { system: 'Omicron Persei', address: 9_000_001, starPos: [104.2, -33.1, 61.5], station: 'Lrrr Orbital', marketId: 3_299_000_001 };
// The other station in the home system that mining missions came from.
const SECOND_STATION = { name: "Elzar's Fine Cuisine", marketId: 3_299_000_002 };
const TARGET = { system: 'Decapod 10', address: 9_000_002, starPos: [112.7, -30.4, 55.9] };
const TARGET_FACTION = 'Robot Mafia';
const OTHER_PIRATE_FACTION = 'Decapod Liberals';
const ISSUING_FACTIONS = ['Omicronian Empire Party', 'Decapodian Doctors Union', 'Planet Express Co.', "Mom's Friendly Robot Company"];
// Kills each massacre mission asks for, two missions per issuing faction.
const MASSACRE_KILL_COUNTS = [36, 48, 30, 42, 40, 44, 28, 33];
const FUEL_CAPACITY = 64;

const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
const daysFromNow = (days) => new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
const entry = (minutes, event, fields = {}) => ({ timestamp: minutesAgo(minutes), event, ...fields });

function buildSessionEvents() {
  const events = [
    entry(130, 'Fileheader', { part: 1, language: 'English/UK', Odyssey: true, gameversion: '4.2.1.0', build: 'r310000/r0 ' }),
    entry(130, 'Commander', { FID: COMMANDER.fid, Name: COMMANDER.name }),
    entry(130, 'LoadGame', { FID: COMMANDER.fid, Commander: COMMANDER.name, Horizons: true, Odyssey: true, Ship: 'federation_corvette', Ship_Localised: 'Federal Corvette', ShipID: 7, ShipName: 'Bending Unit', ShipIdent: 'BR-22', FuelLevel: FUEL_CAPACITY, FuelCapacity: FUEL_CAPACITY, GameMode: 'Solo', Credits: CREDITS, Loan: 0 }),
    entry(130, 'Loadout', {
      Ship: 'federation_corvette', ShipID: 7, ShipName: 'Bending Unit', ShipIdent: 'BR-22', HullValue: 182_000_000, ModulesValue: 410_000_000, HullHealth: 1, UnladenMass: 1180, CargoCapacity: 256, MaxJumpRange: 18.4,
      FuelCapacity: { Main: FUEL_CAPACITY, Reserve: 1.13 }, Rebuy: 29_600_000,
      Modules: [{ Slot: 'Slot02_Size6', Item: 'int_fighterbay_size6_class1', On: true, Priority: 0, Health: 1 }],
    }),
    entry(129, 'Location', { Docked: true, StationName: ORIGIN.station, StationType: 'Orbis', MarketID: ORIGIN.marketId, StarSystem: ORIGIN.system, SystemAddress: ORIGIN.address, StarPos: ORIGIN.starPos }),
    entry(129, 'Docked', { StationName: ORIGIN.station, StationType: 'Orbis', MarketID: ORIGIN.marketId, StarSystem: ORIGIN.system, SystemAddress: ORIGIN.address }),
  ];

  let missionId = 1_000_900_000;
  MASSACRE_KILL_COUNTS.forEach((killCount, index) => {
    const isWing = index % 3 === 0;
    events.push(entry(128 - index * 0.5, 'MissionAccepted', {
      Faction: ISSUING_FACTIONS[index % ISSUING_FACTIONS.length],
      Name: isWing ? 'Mission_MassacreWing' : 'Mission_Massacre', LocalisedName: `Kill ${TARGET_FACTION} faction Pirates`,
      TargetType: '$MissionUtil_FactionTag_Pirate;', TargetType_Localised: 'Pirates', TargetFaction: TARGET_FACTION,
      DestinationSystem: TARGET.system, KillCount: killCount, Expiry: daysFromNow(5 + index * 0.3), Wing: isWing,
      Influence: '++', Reputation: '++', Reward: 9_000_000 + killCount * 160_000, MissionID: (missionId += 1),
    }));
  });
  const cargoMission = (minutes, name, localisedName, commodity, commodityName, count, reward, faction, extra = {}) => entry(minutes, 'MissionAccepted', {
    Faction: faction, Name: name, LocalisedName: localisedName, Commodity: `$${commodity}_Name;`, Commodity_Localised: commodityName,
    Count: count, Expiry: daysFromNow(3), Wing: name.includes('Wing'), Influence: '+', Reputation: '+', Reward: reward, MissionID: (missionId += 1), ...extra,
  });
  // A small mining stack from two stations: every Painite mission and one Gold mission delivered in
  // full but not handed in (filled), the rest of the Gold still to mine. Plus a delivery under way.
  const miningMission = (minutes, commodity, count, reward, faction) => cargoMission(minutes, 'Mission_MiningWing', `Mine ${count} units of ${commodity}`,
    commodity, commodity, count, reward, faction, { DestinationSystem: ORIGIN.system, DestinationStation: ORIGIN.station });
  const fullDelivery = (minutes, mission) => entry(minutes, 'CargoDepot', {
    MissionID: mission.MissionID, UpdateType: 'Deliver', CargoType: mission.Commodity_Localised, Count: mission.Count, StartMarketID: 0, EndMarketID: ORIGIN.marketId,
    ItemsCollected: 0, ItemsDelivered: mission.Count, TotalItemsToDeliver: mission.Count, Progress: 0,
  });
  const goldFromLrrr = miningMission(124, 'Gold', 300, 31_500_000, ISSUING_FACTIONS[2]);
  const painiteFromLrrr = miningMission(124, 'Painite', 96, 24_800_000, ISSUING_FACTIONS[0]);
  events.push(
    goldFromLrrr,
    miningMission(124, 'Gold', 260, 27_300_000, ISSUING_FACTIONS[0]),
    painiteFromLrrr,
    cargoMission(123.8, 'Mission_Delivery', 'Deliver 400 units of Robotics', 'Robotics', 'Robotics', 400, 18_200_000, ISSUING_FACTIONS[3],
      { DestinationSystem: ORIGIN.system, DestinationStation: ORIGIN.station }),
  );
  const deliveryMissionId = missionId;
  events.push(
    entry(123.6, 'Undocked', { StationName: ORIGIN.station, MarketID: ORIGIN.marketId }),
    entry(123.2, 'Docked', { StationName: SECOND_STATION.name, StationType: 'Coriolis', MarketID: SECOND_STATION.marketId, StarSystem: ORIGIN.system, SystemAddress: ORIGIN.address }),
  );
  const painiteFromElzar = miningMission(123, 'Painite', 120, 30_100_000, ISSUING_FACTIONS[1]);
  const painiteFromElzarWing = miningMission(123, 'Painite', 88, 22_400_000, ISSUING_FACTIONS[3]);
  events.push(
    miningMission(123, 'Gold', 280, 29_400_000, ISSUING_FACTIONS[3]),
    painiteFromElzar,
    painiteFromElzarWing,
    entry(122.8, 'Undocked', { StationName: SECOND_STATION.name, MarketID: SECOND_STATION.marketId }),
    entry(122.5, 'Docked', { StationName: ORIGIN.station, StationType: 'Orbis', MarketID: ORIGIN.marketId, StarSystem: ORIGIN.system, SystemAddress: ORIGIN.address }),
    fullDelivery(122.2, goldFromLrrr),
    fullDelivery(122.2, painiteFromLrrr),
    fullDelivery(122.1, painiteFromElzar),
    fullDelivery(122.1, painiteFromElzarWing),
    entry(122, 'CargoDepot', { MissionID: deliveryMissionId, UpdateType: 'Deliver', CargoType: 'Robotics', Count: 160, StartMarketID: ORIGIN.marketId, EndMarketID: ORIGIN.marketId, ItemsCollected: 160, ItemsDelivered: 160, TotalItemsToDeliver: 400, Progress: 0.4 }),
    entry(121, 'Cargo', { Vessel: 'Ship', Count: 138, Inventory: [
      { Name: 'gold', Count: 138, Stolen: 0 },
    ] }),
    entry(120, 'Undocked', { StationName: ORIGIN.station, MarketID: ORIGIN.marketId }),
    entry(110, 'FSDJump', { StarSystem: TARGET.system, SystemAddress: TARGET.address, StarPos: TARGET.starPos, JumpDist: 11.8, FuelUsed: 3.1, FuelLevel: 60.9, SystemAllegiance: 'Independent', SystemEconomy: '$economy_Extraction;', SystemGovernment: '$government_Anarchy;', SystemSecurity: '$SYSTEM_SECURITY_low;', Population: 0 }),
    entry(96, 'SupercruiseDestinationDrop', { Type: '$MULTIPLAYER_SCENARIO79_TITLE;', Type_Localised: 'Resource Extraction Site [High]', Threat: 2 }),
    entry(95.5, 'ShieldState', { ShieldsUp: true }),
    entry(95, 'LaunchFighter', { Loadout: 'one', ID: 13, PlayerControlled: false }),
  );

  // About forty kills of the target faction over the session, a couple of others, and pirates
  // scanning the cargo now and then.
  const pirateShips = ['anaconda', 'python', 'federation_dropship_mkii', 'krait_mkii', 'ferdelance', 'vulture'];
  const pirateNames = ['Calculon', 'Donbot', 'Clamps', 'Joey Mousepad', 'Francis X. Clampazzo', 'Roberto', 'URL', 'Flexo'];
  for (let kill = 0; kill < 41; kill += 1) {
    const minutes = 93 - kill * 2.2;
    events.push(entry(minutes, 'Bounty', {
      Rewards: [{ Faction: ISSUING_FACTIONS[kill % 4], Reward: 410_000 + (kill % 5) * 60_000 }],
      PilotName: '$npc_name_decorate:#name=Pirate;', PilotName_Localised: 'Pirate', Target: pirateShips[kill % pirateShips.length],
      TotalReward: 410_000 + (kill % 5) * 60_000, VictimFaction: kill % 17 === 16 ? OTHER_PIRATE_FACTION : TARGET_FACTION,
    }));
    if (kill % 4 === 1) {
      events.push(entry(minutes - 0.6, 'ReceiveText', { From: `$npc_name_decorate:#name=${pirateNames[kill % pirateNames.length]};`, From_Localised: pirateNames[kill % pirateNames.length], Message: '$Pirate_OnStartScanCargo07;', Message_Localised: "Let's see what you're carrying.", Channel: 'npc' }));
    }
  }
  // Fuel readings, to measure the burn rate; the hull and fighter took a few hits.
  [[90, 59.8], [70, 58.7], [50, 57.6], [30, 56.5], [10, 55.4]].forEach(([minutes, fuel]) => {
    events.push(entry(minutes, 'ReservoirReplenished', { FuelMain: fuel, FuelReservoir: 1.1 }));
  });
  events.push(
    entry(62, 'HullDamage', { Health: 0.79, PlayerPilot: true, Fighter: false }),
    entry(41, 'HullDamage', { Health: 0.62, PlayerPilot: false, Fighter: true }),
  );
  return events.sort((first, second) => first.timestamp.localeCompare(second.timestamp));
}

const CARRIER = { id: 3_799_000_042, callsign: 'BND-22B', name: 'BENDING BARGAINS' };
const daysAgo = (days) => minutesAgo(days * 24 * 60);
const carrierEntry = (days, event, fields = {}) => ({ timestamp: daysAgo(days), event, ...fields });

/** A finished game session (from LoadGame to Shutdown) docked at the carrier, starting the given days ago. */
function carrierSession(days, events) {
  const at = (minutesLater) => days - minutesLater / (24 * 60);
  const dockedAtCarrier = {
    Docked: true, StationName: CARRIER.callsign, StationType: 'FleetCarrier', MarketID: CARRIER.id,
    StarSystem: ORIGIN.system, SystemAddress: ORIGIN.address, StarPos: ORIGIN.starPos,
  };
  return [
    carrierEntry(at(0), 'Fileheader', { part: 1, language: 'English/UK', Odyssey: true, gameversion: '4.2.1.0', build: 'r310000/r0 ' }),
    carrierEntry(at(0), 'Commander', { FID: COMMANDER.fid, Name: COMMANDER.name }),
    carrierEntry(at(0), 'LoadGame', { FID: COMMANDER.fid, Commander: COMMANDER.name, Horizons: true, Odyssey: true, Ship: 'federation_corvette', ShipID: 7, ShipName: 'Bending Unit', ShipIdent: 'BR-22', GameMode: 'Solo', Credits: CREDITS, Loan: 0 }),
    carrierEntry(at(1), 'Location', dockedAtCarrier),
    carrierEntry(at(2), 'CarrierStats', {
      CarrierID: CARRIER.id, CarrierType: 'FleetCarrier', Callsign: CARRIER.callsign, Name: CARRIER.name, DockingAccess: 'all', AllowNotorious: false,
      FuelLevel: 820, JumpRangeCurr: 500, JumpRangeMax: 500, PendingDecommission: false,
      SpaceUsage: { TotalCapacity: 25_000, Crew: 3_370, Cargo: 6_420, CargoSpaceReserved: 14_200, ShipPacks: 0, ModulePacks: 0, FreeSpace: 1_010 },
      Finance: { CarrierBalance: 4_210_000_000, ReserveBalance: 0, AvailableBalance: 3_870_000_000, ReservePercent: 0, TaxRate_refuel: 0, TaxRate_repair: 0, TaxRate_rearm: 0 },
      Crew: ['Refuel', 'Repair', 'Rearm', 'Commodities', 'CarrierFuel'].map((role) => ({ CrewRole: role, Activated: true, Enabled: true, CrewName: 'Crew' })),
      ShipPacks: [], ModulePacks: [],
    }),
    carrierEntry(at(2), 'CarrierLocation', { CarrierType: 'FleetCarrier', CarrierID: CARRIER.id, StarSystem: ORIGIN.system, SystemAddress: ORIGIN.address, BodyID: 0 }),
    ...events(at),
    carrierEntry(at(90), 'Shutdown'),
  ];
}

const tradeOrder = (days, commodity, fields) => carrierEntry(days, 'CarrierTradeOrder', {
  CarrierID: CARRIER.id, CarrierType: 'FleetCarrier', BlackMarket: false, Commodity: commodity, ...fields,
});

/** The carrier's market when it was last opened: every open order, with what's left (sold-out sell orders at 0). */
const MARKET_ITEMS = [
  ['superconductors', 'Superconductors', 0, 0], ['robotics', 'Robotics', 0, 0], ['painite', 'Painite', 0, 0],
  ['tritium', 'Tritium', 0, 12_450], ['gold', 'Gold', 0, 120],
];

/** The carrier's journals (two finished sessions), and the Market.json of its last market visit. */
function buildCarrierJournals() {
  let marketEntry = null;
  const journals = [
    // Sell orders set weeks ago and sold out since, and a buy order that filled up (the game removes those silently).
    carrierSession(62, (at) => [
      tradeOrder(at(10), 'superconductors', { SaleOrder: 1_320, Price: 328 }),
      tradeOrder(at(11), 'robotics', { SaleOrder: 400, Price: 2_100 }),
      tradeOrder(at(12), 'painite', { SaleOrder: 96, Price: 412_000, Commodity_Localised: 'Painite' }),
      tradeOrder(at(14), 'palladium', { PurchaseOrder: 500, Price: 52_000 }),
    ]),
    // Buy orders, the market opened (what's left is read from it), then one more order set after.
    carrierSession(2, (at) => {
      marketEntry = carrierEntry(at(40), 'Market', { MarketID: CARRIER.id, StationName: CARRIER.callsign, StationType: 'FleetCarrier', StarSystem: ORIGIN.system });
      return [
        tradeOrder(at(10), 'tritium', { PurchaseOrder: 18_000, Price: 85_086 }),
        tradeOrder(at(12), 'gold', { PurchaseOrder: 300, Price: 48_000 }),
        marketEntry,
        tradeOrder(at(60), 'bauxite', { PurchaseOrder: 2_000, Price: 9_800 }),
      ];
    }),
  ];
  const marketFile = {
    timestamp: marketEntry.timestamp, event: 'Market', MarketID: CARRIER.id, StationName: CARRIER.callsign, StationType: 'FleetCarrier', StarSystem: ORIGIN.system,
    Items: MARKET_ITEMS.map(([commodity, name, stock, demand], index) => ({
      id: 128_049_000 + index, Name: `$${commodity}_name;`, Name_Localised: name, Category: '$MARKET_category_metals;', Category_Localised: 'Metals',
      BuyPrice: stock > 0 ? 1 : 0, SellPrice: demand > 0 ? 1 : 0, MeanPrice: 0, StockBracket: 0, DemandBracket: 0, Stock: stock, Demand: demand,
      Consumer: demand > 0, Producer: stock > 0, Rare: false,
    })),
  };
  return { journals, marketFile };
}

/** The game names a journal by when it was started, in UTC. */
function journalFileName(events) {
  return `Journal.${events[0].timestamp.replace(/[-:]/g, '').replace('Z', '').replace(/^(\d{4})(\d{2})(\d{2})/, '$1-$2-$3')}.01.log`;
}

/** The game's Status.json while the session is under way: in the ship, shields up, hardpoints out. */
function buildStatusFile() {
  const SHIELDS_UP = 1 << 3;
  const HARDPOINTS_DEPLOYED = 1 << 6;
  const IN_MAIN_SHIP = 1 << 24;
  return {
    timestamp: minutesAgo(0), event: 'Status', Flags: SHIELDS_UP | HARDPOINTS_DEPLOYED | IN_MAIN_SHIP, Flags2: 0,
    Pips: [4, 8, 0], FireGroup: 0, GuiFocus: 0, Fuel: { FuelMain: 55.1, FuelReservoir: 0.9 }, Cargo: 182, LegalState: 'Clean', Balance: CREDITS,
  };
}

function writeSimulatedJournals(journalDirectory) {
  mkdirSync(journalDirectory, { recursive: true });
  const writeJournal = (events) => writeFileSync(path.join(journalDirectory, journalFileName(events)), events.map((event) => JSON.stringify(event)).join('\r\n') + '\r\n');
  const { journals: carrierJournals, marketFile } = buildCarrierJournals();
  for (const events of carrierJournals) writeJournal(events);
  writeJournal(buildSessionEvents());
  // The session under way opened no market, so Market.json is still the carrier's.
  writeFileSync(path.join(journalDirectory, 'Market.json'), JSON.stringify(marketFile));
  writeFileSync(path.join(journalDirectory, 'Status.json'), JSON.stringify(buildStatusFile()));
}

async function readJson(url) {
  try {
    const response = await fetch(url);
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

/**
 * Writes a fresh simulated session and starts an EDJT on it (port SIMULATION_PORT). Resolves once the
 * session shows as under way, with the live ship state matched; returns its address and how to stop it.
 */
export async function startSimulatedEdjt() {
  rmSync(SIMULATION_ROOT, { recursive: true, force: true });
  const journalDirectory = path.join(SIMULATION_ROOT, 'journals');
  writeSimulatedJournals(journalDirectory);
  const logPath = path.join(SIMULATION_ROOT, 'edjt.log');
  const logFile = openSync(logPath, 'w');
  const child = spawn(process.execPath, [
    'src/index.mjs', '--port', String(SIMULATION_PORT), '--bind', '127.0.0.1', '--journaldir', journalDirectory,
    // --mock-reporting: whatever its settings say, nothing from the made-up session can reach the
    // real EDDN, Inara or EDSM (a fresh data folder has every service off anyway).
    '--dev-client', '--no-tray', '--no-download-images', '--mock-reporting',
  ], {
    cwd: repositoryRoot,
    // Its own data folder (database and settings), as the test copy does: data-paths.mjs reads LOCALAPPDATA.
    env: { ...process.env, LOCALAPPDATA: path.join(SIMULATION_ROOT, 'data') },
    stdio: ['ignore', logFile, logFile],
  });
  const stop = () => {
    if (child.exitCode === null) child.kill();
  };
  const origin = `http://localhost:${SIMULATION_PORT}`;

  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`The simulated EDJT stopped (exit code ${child.exitCode}); see ${logPath}`);
    const combat = await readJson(`${origin}/api/stats/combat/status?commander=all`);
    const shipStatus = await readJson(`${origin}/api/ship-status`);
    if (combat?.commanders?.[0]?.isJournalActive && shipStatus?.commanders?.[0]?.flags) return { origin, stop };
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  stop();
  throw new Error(`The simulated session didn't show as under way within ${READY_TIMEOUT_MS / 1000} s; see ${logPath}`);
}
