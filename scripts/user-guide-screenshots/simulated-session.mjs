/**
 * A simulated game session, for screenshots of what only shows while someone is playing: the live
 * combat panel (an AFK massacre run under way), cargo missions being worked on, and the live mining
 * panel (a second made-up commander, CMDR LEELA, core mining in a ring at the same time; see
 * buildMiningEvents).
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
 * Market.json from that visit, as the game writes it, gives what's left on each. A third, from a few
 * hours ago, has him hauling from the carrier to a colonisation build: a current hauling project.
 *
 * AFK Monitor is set up in its settings (a made-up command, never run), so the combat panel shows
 * its button ready to start one.
 *
 * Once EDJT has read the finished ones, reporting is turned on for him (EDDN, Inara and EDSM, with
 * made-up keys) and only then is the session under way written, and sent as a catch-up, so the
 * Reporting button on his card is green with something sent. It goes to the local stand-ins
 * (--mock-reporting): the development server's, or this EDJT's own.
 *
 * For the last shots, writeCatchUp adds a finished journal from yesterday (an exploration trip),
 * held as a catch-up and left waiting: the banner, and choosing what of it to send.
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
/** After the first scan, before writing the session under way: the file watcher's own start-up. */
const WATCHER_SETTLE_MS = 3000;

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

// A second commander playing at the same time, core mining in a ring: the live mining panel.
const MINER = { name: 'LEELA', fid: 'F00003000', credits: 412_000_000 };
const MINING_RING = { system: ORIGIN.system, body: 'Omicron Persei 8 A Ring' };
const MINER_CARGO_CAPACITY = 448;
const MINER_LIMPETS = 64;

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
  // Mining missions are handed in where they were taken, so the Gold is wanted at both stations.
  const miningMission = (minutes, commodity, count, reward, faction, station = ORIGIN.station) => cargoMission(minutes, 'Mission_MiningWing',
    `Mine ${count} units of ${commodity}`, commodity, commodity, count, reward, faction, { DestinationSystem: ORIGIN.system, DestinationStation: station });
  const fullDelivery = (minutes, mission, marketId = ORIGIN.marketId) => entry(minutes, 'CargoDepot', {
    MissionID: mission.MissionID, UpdateType: 'Deliver', CargoType: mission.Commodity_Localised, Count: mission.Count, StartMarketID: 0, EndMarketID: marketId,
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
  const painiteFromElzar = miningMission(123, 'Painite', 120, 30_100_000, ISSUING_FACTIONS[1], SECOND_STATION.name);
  const painiteFromElzarWing = miningMission(123, 'Painite', 88, 22_400_000, ISSUING_FACTIONS[3], SECOND_STATION.name);
  events.push(
    miningMission(123, 'Gold', 280, 29_400_000, ISSUING_FACTIONS[3], SECOND_STATION.name),
    painiteFromElzar,
    painiteFromElzarWing,
    fullDelivery(122.9, painiteFromElzar, SECOND_STATION.marketId),
    fullDelivery(122.9, painiteFromElzarWing, SECOND_STATION.marketId),
    entry(122.8, 'Undocked', { StationName: SECOND_STATION.name, MarketID: SECOND_STATION.marketId }),
    entry(122.5, 'Docked', { StationName: ORIGIN.station, StationType: 'Orbis', MarketID: ORIGIN.marketId, StarSystem: ORIGIN.system, SystemAddress: ORIGIN.address }),
    fullDelivery(122.2, goldFromLrrr),
    fullDelivery(122.2, painiteFromLrrr),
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

/**
 * The miner's session under way: dropped into a ring 72 minutes ago, four cores cracked and
 * collected, and a fifth cracked a few minutes ago with its fragments still coming in. Each rock is
 * found by prospecting a few duds then a motherlode, cracked a couple of minutes later, and collected
 * by two collectors, as the game logs it.
 */
function buildMiningEvents() {
  const events = [
    entry(75, 'Fileheader', { part: 1, language: 'English/UK', Odyssey: true, gameversion: '4.2.1.0', build: 'r310000/r0 ' }),
    entry(75, 'Commander', { FID: MINER.fid, Name: MINER.name }),
    entry(75, 'LoadGame', { FID: MINER.fid, Commander: MINER.name, Horizons: true, Odyssey: true, Ship: 'type9', Ship_Localised: 'Type-9 Heavy', ShipID: 3, ShipName: 'Planet Express', ShipIdent: 'PE-01', FuelLevel: 64, FuelCapacity: 64, GameMode: 'Solo', Credits: MINER.credits, Loan: 0 }),
    entry(75, 'Loadout', {
      Ship: 'type9', ShipID: 3, ShipName: 'Planet Express', ShipIdent: 'PE-01', HullValue: 72_000_000, ModulesValue: 96_000_000, HullHealth: 1, UnladenMass: 640, CargoCapacity: MINER_CARGO_CAPACITY, MaxJumpRange: 14.2,
      FuelCapacity: { Main: 64, Reserve: 0.77 }, Rebuy: 8_400_000, Modules: [],
    }),
    entry(74.5, 'Location', { Docked: false, StarSystem: MINING_RING.system, SystemAddress: ORIGIN.address, StarPos: ORIGIN.starPos, Body: 'Omicron Persei 8', BodyType: 'Planet' }),
    entry(74, 'Cargo', { Vessel: 'Ship', Count: MINER_LIMPETS, Inventory: [{ Name: 'drones', Name_Localised: 'Limpet', Count: MINER_LIMPETS, Stolen: 0 }] }),
    entry(72, 'SupercruiseExit', { Taxi: false, Multicrew: false, StarSystem: MINING_RING.system, SystemAddress: ORIGIN.address, Body: MINING_RING.body, BodyID: 12, BodyType: 'PlanetaryRing' }),
  ];
  const prospect = (minutes, materials, motherlode = null, content = 'Medium') => entry(minutes, 'ProspectedAsteroid', {
    Materials: materials.map(([name, proportion]) => ({ Name: name, Name_Localised: name, Proportion: proportion })),
    ...(motherlode ? { MotherlodeMaterial: motherlode.toLowerCase(), MotherlodeMaterial_Localised: motherlode } : {}),
    Content: `$AsteroidMaterialContent_${content};`, Content_Localised: `Material Content: ${content}`, Remaining: 100,
  });
  const refine = (minutes, material) => entry(minutes, 'MiningRefined', { Type: `$${material.toLowerCase()}_name;`, Type_Localised: material });
  const launch = (minutes, type) => entry(minutes, 'LaunchDrone', { Type: type });
  let limpets = MINER_LIMPETS;
  let minedTonnes = 0;
  // [minutes ago it cracked, motherlode, its tonnes, another material's tonnes]: the last is under way.
  const rocks = [[62, 'Platinum', 17, 2], [49, 'Painite', 15, 1], [35, 'Platinum', 18, 0], [22, 'Monazite', 16, 2], [4, 'Platinum', 11, 1]];
  rocks.forEach(([crackedAt, material, tonnes, otherTonnes], index) => {
    // Three duds, then the motherlode, then the crack; a longer search before the last one.
    const foundAt = crackedAt + 2.5;
    const searchMinutes = index === rocks.length - 1 ? 9 : 5;
    for (let dud = 0; dud < 3; dud += 1) {
      const at = foundAt + searchMinutes - dud * (searchMinutes / 3);
      events.push(launch(at + 0.2, 'Prospector'), prospect(at, [['Bauxite', 21.4], ['Gold', 8.2], ['Silver', 5.1]], null, 'Low'));
    }
    events.push(
      launch(foundAt + 0.2, 'Prospector'),
      prospect(foundAt, [[material, 18.3], ['Gold', 9.6], ['Bauxite', 6.2]], material, 'High'),
      entry(crackedAt, 'AsteroidCracked', { Body: MINING_RING.body }),
      launch(crackedAt - 0.3, 'Collection'),
      launch(crackedAt - 0.4, 'Collection'),
    );
    limpets -= 6;
    // Fragments about every ten seconds after the crack.
    for (let tonne = 0; tonne < tonnes; tonne += 1) events.push(refine(crackedAt - 0.5 - tonne / 6, material));
    for (let tonne = 0; tonne < otherTonnes; tonne += 1) events.push(refine(crackedAt - 0.6 - tonne / 5, 'Gold'));
    minedTonnes += tonnes + otherTonnes;
  });
  // The game's total after the latest tonne, which the tally matches.
  events.push(entry(1.7, 'Cargo', { Vessel: 'Ship', Count: limpets + minedTonnes }));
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
  journals.push(buildHaulingJournal());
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

const CONSTRUCTION_SITE = { name: 'Orbital Construction Site: Hermes Conrad Hub', marketId: 3_299_100_001 };
/** The build's materials: [commodity, name, required, provided before this session]. */
const BUILD_MATERIALS = [
  ['steel', 'Steel', 6_200, 2_400], ['aluminium', 'Aluminium', 4_100, 1_500], ['ceramiccomposites', 'Ceramic Composites', 860, 860],
  ['polymers', 'Polymers', 520, 120], ['computercomponents', 'Computer Components', 90, 0], ['water', 'Water', 640, 640],
];
// Each trip carries a full hold of one material from the carrier to the site.
const BUILD_TRIPS = ['steel', 'aluminium', 'steel', 'aluminium', 'steel', 'polymers'];
const LOAD_TONNES = 256;

/**
 * A finished session a few hours ago: six trips from the carrier to a construction site, with the
 * site's progress after each delivery, as the game logs it.
 */
function buildHaulingJournal() {
  return carrierSession(0.3, (at) => {
    const provided = new Map(BUILD_MATERIALS.map(([commodity, , , already]) => [commodity, already]));
    const siteEntry = (minutes, event, fields) => carrierEntry(at(minutes), event, { MarketID: CONSTRUCTION_SITE.marketId, ...fields });
    const dockedAt = (minutes, station) => carrierEntry(at(minutes), 'Docked', {
      StationType: station === 'carrier' ? 'FleetCarrier' : 'SpaceConstructionDepot',
      StationName: station === 'carrier' ? CARRIER.callsign : CONSTRUCTION_SITE.name,
      MarketID: station === 'carrier' ? CARRIER.id : CONSTRUCTION_SITE.marketId,
      StarSystem: ORIGIN.system, SystemAddress: ORIGIN.address,
    });
    return BUILD_TRIPS.flatMap((commodity, index) => {
      const minute = 5 + index * 12;
      const [, name] = BUILD_MATERIALS.find(([candidate]) => candidate === commodity);
      provided.set(commodity, provided.get(commodity) + LOAD_TONNES);
      const progress = BUILD_MATERIALS.reduce((total, [key]) => total + provided.get(key), 0) / BUILD_MATERIALS.reduce((total, [, , required]) => total + required, 0);
      return [
        ...(index > 0 ? [dockedAt(minute, 'carrier')] : []),
        carrierEntry(at(minute + 1), 'CargoTransfer', { Transfers: [{ Type: commodity, Type_Localised: name, Count: LOAD_TONNES, Direction: 'toship' }] }),
        carrierEntry(at(minute + 2), 'Undocked', { StationName: CARRIER.callsign, MarketID: CARRIER.id }),
        dockedAt(minute + 6, 'site'),
        siteEntry(minute + 7, 'ColonisationContribution', { Contributions: [{ Name: `$${commodity}_name;`, Name_Localised: name, Amount: LOAD_TONNES }] }),
        siteEntry(minute + 7, 'ColonisationConstructionDepot', {
          ConstructionProgress: progress, ConstructionComplete: false, ConstructionFailed: false,
          ResourcesRequired: BUILD_MATERIALS.map(([key, materialName, required]) => ({
            Name: `$${key}_name;`, Name_Localised: materialName, RequiredAmount: required, ProvidedAmount: provided.get(key), Payment: 1_200,
          })),
        }),
        carrierEntry(at(minute + 8), 'Undocked', { StationName: CONSTRUCTION_SITE.name, MarketID: CONSTRUCTION_SITE.marketId }),
      ];
    });
  });
}

/** Made-up systems for the catch-up's exploration trip: [name, address, position, bodies scanned]. */
const CATCH_UP_SYSTEMS = [
  ['Vergon 6', 9_000_101, [131.4, -28.7, 70.2], 4],
  ['Chapek 9', 9_000_102, [148.9, -25.3, 77.6], 3],
  ['Amphibios 9', 9_000_103, [163.2, -21.8, 85.1], 5],
];

/**
 * A finished session from yesterday, while EDJT wasn't running: an exploration trip out from the
 * origin, jumping and scanning bodies, and back. Read now, it's held as a catch-up.
 */
function buildCatchUpEvents() {
  const startMinutes = 26 * 60;
  let minutes = startMinutes;
  const next = (step = 1) => (minutes -= step);
  const events = [
    entry(minutes, 'Fileheader', { part: 1, language: 'English/UK', Odyssey: true, gameversion: '4.2.1.0', build: 'r310000/r0 ' }),
    entry(minutes, 'Commander', { FID: COMMANDER.fid, Name: COMMANDER.name }),
    entry(minutes, 'LoadGame', { FID: COMMANDER.fid, Commander: COMMANDER.name, Horizons: true, Odyssey: true, Ship: 'federation_corvette', Ship_Localised: 'Federal Corvette', ShipID: 7, ShipName: 'Bending Unit', ShipIdent: 'BR-22', FuelLevel: FUEL_CAPACITY, FuelCapacity: FUEL_CAPACITY, GameMode: 'Solo', Credits: CREDITS, Loan: 0 }),
    entry(next(), 'Location', { Docked: true, StationName: ORIGIN.station, StationType: 'Orbis', MarketID: ORIGIN.marketId, StarSystem: ORIGIN.system, SystemAddress: ORIGIN.address, StarPos: ORIGIN.starPos }),
    entry(next(), 'Undocked', { StationName: ORIGIN.station, MarketID: ORIGIN.marketId }),
  ];
  for (const [system, address, starPos, bodyCount] of CATCH_UP_SYSTEMS) {
    events.push(
      entry(next(3), 'FSDJump', { StarSystem: system, SystemAddress: address, StarPos: starPos, JumpDist: 16.2, FuelUsed: 3.4, FuelLevel: 58.2, SystemAllegiance: '', SystemEconomy: '$economy_None;', SystemGovernment: '$government_None;', SystemSecurity: '$GAlAXY_MAP_INFO_state_anarchy;', Population: 0, Body: `${system} A`, BodyID: 1, BodyType: 'Star' }),
      entry(next(), 'FSSDiscoveryScan', { Progress: 1, BodyCount: bodyCount, NonBodyCount: 0, SystemName: system, SystemAddress: address }),
    );
    for (let body = 1; body <= bodyCount; body += 1) {
      events.push(entry(next(), 'Scan', {
        ScanType: 'Detailed', BodyName: `${system} ${body}`, BodyID: body + 1, Parents: [{ Star: 1 }], StarSystem: system, SystemAddress: address,
        DistanceFromArrivalLS: 220 * body, TidalLock: false, TerraformState: '', PlanetClass: body % 2 ? 'Icy body' : 'Rocky body', Atmosphere: '',
        Volcanism: '', MassEM: 0.12 * body, Radius: 2_100_000 * body, SurfaceGravity: 3.1, SurfaceTemperature: 140, Landable: true,
        WasDiscovered: false, WasMapped: false,
      }));
    }
  }
  events.push(
    entry(next(3), 'FSDJump', { StarSystem: ORIGIN.system, SystemAddress: ORIGIN.address, StarPos: ORIGIN.starPos, JumpDist: 16.2, FuelUsed: 3.4, FuelLevel: 48.1, SystemAllegiance: 'Independent', SystemEconomy: '$economy_Industrial;', SystemGovernment: '$government_Democracy;', SystemSecurity: '$SYSTEM_SECURITY_medium;', Population: 4_200_000 }),
    entry(next(5), 'Docked', { StationName: ORIGIN.station, StationType: 'Orbis', MarketID: ORIGIN.marketId, StarSystem: ORIGIN.system, SystemAddress: ORIGIN.address }),
    entry(next(), 'Shutdown'),
  );
  return events;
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

function writeJournal(journalDirectory, events) {
  writeFileSync(path.join(journalDirectory, journalFileName(events)), events.map((event) => JSON.stringify(event)).join('\r\n') + '\r\n');
}

/** The finished sessions (the carrier's, and the hauling), and the carrier's Market.json. */
function writeEarlierJournals(journalDirectory) {
  mkdirSync(journalDirectory, { recursive: true });
  const { journals: carrierJournals, marketFile } = buildCarrierJournals();
  for (const events of carrierJournals) writeJournal(journalDirectory, events);
  // The session under way opens no market, so Market.json stays the carrier's.
  writeFileSync(path.join(journalDirectory, 'Market.json'), JSON.stringify(marketFile));
}

/**
 * The session under way. Written once reporting is on, so EDJT reads it as new: a service turned on
 * starts from the newest entry, and this is all there is to send.
 */
function writeLiveSession(journalDirectory) {
  writeJournal(journalDirectory, buildSessionEvents());
  writeJournal(journalDirectory, buildMiningEvents());
}

/**
 * Status.json, written once the session counts as being played: a write is matched to a commander
 * playing from the folder, and isn't read again until the next one.
 */
function writeStatusFile(journalDirectory) {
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
 * Writes a fresh simulated session and starts an EDJT on it (port SIMULATION_PORT): the earlier
 * journals first, then (with reporting turned on) the session under way. Resolves once that shows
 * as under way, with the live ship state matched, and its reports are sent; returns its address and
 * how to stop it.
 */
export async function startSimulatedEdjt() {
  rmSync(SIMULATION_ROOT, { recursive: true, force: true });
  const journalDirectory = path.join(SIMULATION_ROOT, 'journals');
  writeEarlierJournals(journalDirectory);
  // AFK Monitor set up, so the combat panel's button offers to start it rather than linking to
  // Settings. Nothing is started: the screenshots don't click it.
  const settingsDirectory = path.join(SIMULATION_ROOT, 'data', 'edjt');
  mkdirSync(settingsDirectory, { recursive: true });
  writeFileSync(path.join(settingsDirectory, 'settings.json'), JSON.stringify({ afkMonitor: { runIn: SIMULATION_ROOT, command: 'afk_monitor.exe', showWindow: false } }, null, 2));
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
  /** Waits until check() gives something, or fails with what was being waited for. */
  const waitFor = async (description, check) => {
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(`The simulated EDJT stopped (exit code ${child.exitCode}); see ${logPath}`);
      const result = await check();
      if (result) return result;
      await wait(1000);
    }
    throw new Error(`The simulated EDJT didn't show ${description} within ${READY_TIMEOUT_MS / 1000} s; see ${logPath}`);
  };

  try {
    // The earlier journals read, and the folder watched: a file written while the watcher is still
    // starting counts as already there, and isn't read.
    await waitFor('the earlier journals read', async () => {
      const scan = (await readJson(`${origin}/api/status`))?.scan;
      return scan && scan.totalFiles > 0 && !scan.isScanning;
    });
    await wait(WATCHER_SETTLE_MS);
    const commander = await waitFor('the commander', async () => findCommanderByName(await readJson(`${origin}/api/reporting`)));
    const commanderUrl = `${origin}/api/reporting/commanders/${commander.id}`;
    await turnOnReporting(commanderUrl);
    writeLiveSession(journalDirectory);
    await waitFor('the session as under way', async () => (await readJson(`${origin}/api/stats/combat/status?commander=all`))?.commanders?.[0]?.isJournalActive);
    writeStatusFile(journalDirectory);
    await waitFor('the live ship state', async () => (await readJson(`${origin}/api/ship-status`))?.commanders?.[0]?.flags);
    // The session is from before it was read, so it's held as a catch-up: sent here, as the user would.
    let hasSentCatchUp = false;
    await waitFor('the reports sent', async () => {
      const current = findCommanderByName(await readJson(`${origin}/api/reporting`));
      const services = Object.values(current?.services ?? {});
      const errors = services.map((service) => service.error).filter(Boolean);
      if (errors.length > 0) throw new Error(`Reporting stopped for the simulated commander: ${errors.join('; ')}`);
      if (current?.catchUp.count > 0) {
        await sendJson(`${commanderUrl}/catch-up`, 'POST', { action: 'send' });
        hasSentCatchUp = true;
        return false;
      }
      return hasSentCatchUp && services.every((service) => !service.enabled || (service.pendingCount === 0 && service.failedCount === 0));
    });
  } catch (error) {
    stop();
    throw error;
  }

  /**
   * Writes yesterday's exploration trip (buildCatchUpEvents) and waits until it's held as a
   * catch-up, left undecided. For the last shots only: every page shows its banner from then on.
   */
  async function writeCatchUp() {
    writeJournal(journalDirectory, buildCatchUpEvents());
    const catchUpDeadline = Date.now() + READY_TIMEOUT_MS;
    while (Date.now() < catchUpDeadline) {
      const current = findCommanderByName(await readJson(`${origin}/api/reporting`));
      if (current?.catchUp.count > 0) {
        // The rest of the file read too, before the counts are shown.
        await wait(3000);
        return;
      }
      await wait(1000);
    }
    throw new Error(`The simulated EDJT didn't hold the catch-up within ${READY_TIMEOUT_MS / 1000} s; see ${logPath}`);
  }
  return { origin, stop, writeCatchUp };
}

/** The simulated commander in the reporting summary, by name: the miner joins once the session under way is read. */
const findCommanderByName = (reporting) => reporting?.commanders?.find((candidate) => candidate.name === COMMANDER.name);

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function sendJson(url, method, body) {
  const response = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`${method} ${url}: ${response.status} ${await response.text()}`);
}

/**
 * Turns on EDDN, Inara and EDSM for the simulated commander, with made-up keys (the stand-ins take
 * any), as the user would in Settings.
 */
async function turnOnReporting(commanderUrl) {
  await sendJson(`${commanderUrl}/services/eddn`, 'PUT', { enabled: true });
  await sendJson(`${commanderUrl}/services/inara/api-key`, 'PUT', { apiKey: 'simulated-inara-key' });
  await sendJson(`${commanderUrl}/services/edsm`, 'PUT', { serviceName: COMMANDER.name });
  await sendJson(`${commanderUrl}/services/edsm/api-key`, 'PUT', { apiKey: 'simulated-edsm-key' });
}
