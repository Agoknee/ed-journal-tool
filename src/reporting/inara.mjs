import { createHash } from 'node:crypto';
import { appVersion } from '../cli.mjs';
import { describeMaterial } from '../game-data/materials.mjs';
import { categoryOfEvent } from './categories.mjs';
import { readCompanionFile } from '../journals/companion-files.mjs';
import { isSameJournalInteger } from '../journals/journal-json.mjs';

/**
 * Inara: turning journal entries into Inara API events, and sending them. Inara's API isn't a
 * journal API: each journal event becomes zero or more of Inara's own calls. The calls and their
 * fields are from Inara's API docs (https://inara.cz/elite/inara-api-docs/) and developer guide;
 * where the docs say nothing about mapping a journal event, EDMC's plugins/inara.py is followed.
 * The research and rules are in docs/data-networks.md ("Inara").
 *
 * Each outbox message is one Inara event: { eventName, eventData, collapseKey }. Events with the
 * same collapseKey replace each other: when several wait, only the newest is sent (Inara: "Do NOT
 * send the same events and things over and over"). Whole-list updates (cargo, materials, loadout,
 * stored modules, ...) are also only built when the list changed since the last one built.
 *
 * Not sent: anything from the Legacy game client or a beta, anything while crewing on someone
 * else's ship, a dock in the same session start as the Location that says where the commander is
 * docked (Inara asks), credits other than at session start (the journal doesn't follow them
 * reliably). Community goals change the goal for everyone on Inara, so they were left until
 * isBeingDeveloped was off (Inara ignores them while it's set).
 */
export const INARA_APP_NAME = 'ED Journal Tool';
const SEND_TIMEOUT_MS = 30 * 1000;

const SHIP_LOCKER_TYPES = { Items: 'Item', Components: 'Component', Consumables: 'Consumable', Data: 'Data' };
const PILOT_RANKS = ['Combat', 'Trade', 'Explore', 'Soldier', 'Exobiologist', 'Empire', 'Federation', 'CQC'];
const MAJOR_FACTIONS = ['Empire', 'Federation', 'Independent', 'Alliance'];

/**
 * Builds the Inara events for one journal entry (see services.mjs for the contract). `state` is
 * kept between entries: the game version, crewing, where the commander is and in which ship, the
 * pilot ranks and power, the materials they have, and fingerprints of the lists last built.
 */
export function buildInaraMessages(entry, { journalFile, state }) {
  trackSession(entry, journalFile, state);
  if (journalFile.isLegacy || /alpha|beta/i.test(state.header?.gameVersion ?? '')) {
    trackLocation(entry, state);
    return [];
  }
  const events = [];
  const add = (eventName, eventData, collapseKey = null) => events.push({ eventName, eventData, collapseKey });
  if (!state.isCrew) buildEvents(entry, journalFile, state, add);
  trackLocation(entry, state);
  return events.map((inaraEvent) => ({ category: categoryOfEvent(entry.event), event: entry.event, timestamp: entry.data.timestamp, message: inaraEvent }));
}

/** The game version, crewing, and a new session (LoadGame) starting from nothing. */
function trackSession(entry, journalFile, state) {
  const { data } = entry;
  if (entry.event === 'Fileheader') {
    state.header = { journalFileId: entry.journalFileId, gameVersion: data.gameversion ?? '' };
    state.isCrew = false;
  } else if (state.header?.journalFileId !== entry.journalFileId) {
    state.header = { journalFileId: entry.journalFileId, gameVersion: journalFile.gameVersion ?? '' };
  }
  if (entry.event === 'Commander' || entry.event === 'LoadGame') state.commanderName = data.Name ?? data.Commander ?? state.commanderName;
  if (entry.event === 'JoinACrew') state.isCrew = data.Captain !== undefined && data.Captain !== state.commanderName;
  if (entry.event === 'QuitACrew' || entry.event === 'EndCrewSession') state.isCrew = false;
  // A new session (Commander comes first; Materials comes before LoadGame) sends the whole profile again.
  if (entry.event === 'Commander') {
    state.fingerprints = {};
    state.friendsAddedThisSession = [];
    state.materials = null;
    state.station = null;
    state.isUndocked = false;
    state.suppressDocked = false;
  }
  if (entry.event === 'LoadGame') {
    state.isCrew = false;
    state.credits = { journalFileId: entry.journalFileId, credits: data.Credits, loan: data.Loan };
    if (data.Ship && Number.isInteger(data.ShipID)) state.ship = { type: data.Ship, id: data.ShipID };
  }
}

/** Where the commander is (system, station), and in which ship; after the events for an entry are built. */
function trackLocation(entry, state) {
  const { event, data } = entry;
  if (event === 'Location' || event === 'FSDJump' || event === 'CarrierJump') {
    state.location = { starSystem: data.StarSystem, systemAddress: data.SystemAddress, starPos: Array.isArray(data.StarPos) ? data.StarPos : null };
    state.station = data.Docked && data.StationName ? { name: data.StationName, marketId: data.MarketID } : null;
  }
  if (event === 'Docked') {
    state.isUndocked = false;
    // Compared by digits: past 2^53 an address is a JSON.rawJSON value (journal-json.mjs).
    if (!isSameJournalInteger(state.location?.systemAddress, data.SystemAddress)) state.location ={ starSystem: data.StarSystem, systemAddress: data.SystemAddress, starPos: null };
    state.station = { name: data.StationName, marketId: data.MarketID };
  }
  if (event === 'Undocked') {
    state.station = null;
    state.isUndocked = true;
    state.suppressDocked = false;
  }
  if (event === 'SupercruiseEntry' || event === 'FSDJump') state.isUndocked = false;
  if (event === 'BookDropship') state.isDropship = true;
  if (event === 'BookTaxi') state.isDropship = false;
  if (event === 'ShipyardSwap' && data.ShipType && Number.isInteger(data.ShipID)) state.ship = { type: data.ShipType, id: data.ShipID };
  if (event === 'ShipyardNew' && data.ShipType && Number.isInteger(data.NewShipID)) state.ship = { type: data.ShipType, id: data.NewShipID };
  if (event === 'Loadout' && data.Ship && Number.isInteger(data.ShipID)) state.ship = { type: data.Ship, id: data.ShipID };
}

function buildEvents(entry, journalFile, state, add) {
  const { event, data } = entry;
  switch (event) {
    // Ranks, reputation, power ---------------------------------------------------------------------
    case 'Rank':
      state.ranks = pick(data, PILOT_RANKS);
      break;
    case 'Progress': {
      const ranks = PILOT_RANKS.filter((rank) => typeof data[rank] === 'number').map((rank) => ({
        rankName: rank.toLowerCase(),
        ...(Number.isInteger(state.ranks?.[rank]) ? { rankValue: state.ranks[rank] } : {}),
        rankProgress: data[rank] / 100,
      }));
      if (ranks.length > 0) add('setCommanderRankPilot', ranks);
      break;
    }
    case 'Promotion': {
      const ranks = PILOT_RANKS.filter((rank) => Number.isInteger(data[rank])).map((rank) => ({ rankName: rank.toLowerCase(), rankValue: data[rank], rankProgress: 0 }));
      state.ranks = { ...state.ranks, ...pick(data, PILOT_RANKS) };
      if (ranks.length > 0) add('setCommanderRankPilot', ranks);
      break;
    }
    case 'Reputation': {
      const reputations = MAJOR_FACTIONS.filter((faction) => typeof data[faction] === 'number')
        .map((faction) => ({ majorfactionName: faction.toLowerCase(), majorfactionReputation: data[faction] / 100 }));
      if (reputations.length > 0 && isChanged(state, 'major-reputation', reputations)) add('setCommanderReputationMajorFaction', reputations, 'major-reputation');
      break;
    }
    case 'EngineerProgress': {
      const engineers = (Array.isArray(data.Engineers) ? data.Engineers : [data])
        .filter((engineer) => engineer.Engineer && (engineer.Progress || Number.isInteger(engineer.Rank)))
        .map((engineer) => ({ engineerName: engineer.Engineer, ...(engineer.Progress ? { rankStage: engineer.Progress } : {}), ...(Number.isInteger(engineer.Rank) ? { rankValue: engineer.Rank } : {}) }));
      if (engineers.length > 0) add('setCommanderRankEngineer', engineers.length === 1 && !Array.isArray(data.Engineers) ? engineers[0] : engineers);
      break;
    }
    case 'Powerplay':
      state.power = { name: data.Power, rank: data.Rank };
      if (data.Power) add('setCommanderRankPower', { powerName: data.Power, ...(Number.isInteger(data.Rank) ? { rankValue: data.Rank } : {}), ...(Number.isInteger(data.Merits) ? { meritsValue: data.Merits } : {}) });
      break;
    case 'PowerplayJoin':
      state.power = { name: data.Power, rank: 1 };
      if (data.Power) add('setCommanderRankPower', { powerName: data.Power, rankValue: 1 });
      break;
    case 'PowerplayDefect':
      state.power = { name: data.ToPower, rank: 1 };
      // No need to leave the old power first (Inara's docs).
      if (data.ToPower) add('setCommanderRankPower', { powerName: data.ToPower, rankValue: 1 });
      break;
    case 'PowerplayLeave':
      state.power = null;
      // -1 is leaving the power (Inara's docs).
      if (data.Power) add('setCommanderRankPower', { powerName: data.Power, rankValue: -1 });
      break;
    case 'PowerplayRank':
      state.power = { name: data.Power, rank: data.Rank };
      if (data.Power && Number.isInteger(data.Rank)) add('setCommanderRankPower', { powerName: data.Power, rankValue: data.Rank });
      break;
    case 'PowerplayMerits':
      if (data.Power && Number.isInteger(data.TotalMerits)) {
        add('setCommanderRankPower', { powerName: data.Power, ...(state.power?.name === data.Power && Number.isInteger(state.power.rank) ? { rankValue: state.power.rank } : {}), meritsValue: data.TotalMerits });
      }
      break;

    // Credits and statistics: at session start only (the Statistics that follows LoadGame) -------
    case 'Statistics': {
      const credits = state.credits;
      if (credits?.journalFileId === entry.journalFileId && Number.isInteger(credits.credits)) {
        const wealth = data.Bank_Account?.Current_Wealth;
        add('setCommanderCredits', {
          commanderCredits: credits.credits,
          ...(Number.isInteger(credits.loan) ? { commanderLoan: credits.loan } : {}),
          ...(Number.isInteger(wealth) ? { commanderAssets: wealth } : {}),
        }, 'credits');
      }
      state.credits = null;
      const { timestamp, event: eventName, ...statistics } = data;
      add('setCommanderGameStatistics', statistics, 'statistics');
      break;
    }

    // Inventory ------------------------------------------------------------------------------------
    case 'Materials':
      state.materials = {};
      for (const category of ['Raw', 'Manufactured', 'Encoded']) {
        for (const material of data[category] ?? []) if (material.Name) state.materials[material.Name.toLowerCase()] = material.Count;
      }
      addMaterials(state, add);
      break;
    case 'MaterialCollected':
      changeMaterials(state, add, [[data.Name, data.Count]]);
      break;
    case 'MaterialDiscarded':
    case 'ScientificResearch':
      changeMaterials(state, add, [[data.Name, -data.Count]]);
      break;
    case 'MaterialTrade':
      changeMaterials(state, add, [[data.Paid?.Material, -data.Paid?.Quantity], [data.Received?.Material, data.Received?.Quantity]]);
      break;
    case 'EngineerCraft':
      changeMaterials(state, add, (data.Ingredients ?? []).map((ingredient) => [ingredient.Name, -ingredient.Count]));
      break;
    case 'Synthesis':
    case 'TechnologyBroker':
      changeMaterials(state, add, (data.Materials ?? []).map((material) => [material.Name, -material.Count]));
      break;
    case 'EngineerContribution':
      if (data.Type === 'Materials') changeMaterials(state, add, [[data.Material, -data.Quantity]]);
      break;
    case 'Cargo': {
      if (data.Vessel && data.Vessel !== 'Ship') break;
      const inventory = Array.isArray(data.Inventory) ? data.Inventory : readCompanionFile(entry, journalFile, 'Cargo.json')?.Inventory;
      if (!Array.isArray(inventory)) break;
      const cargo = inventory.flatMap((item) => {
        const stolen = Number.isInteger(item.Stolen) ? item.Stolen : 0;
        const mission = Number.isInteger(item.MissionID) ? { missionGameID: item.MissionID } : {};
        return [
          ...(item.Count - stolen > 0 ? [{ itemName: item.Name, itemCount: item.Count - stolen, isStolen: false, ...mission }] : []),
          ...(stolen > 0 ? [{ itemName: item.Name, itemCount: stolen, isStolen: true, ...mission }] : []),
        ];
      }).sort(byItemName);
      if (isChanged(state, 'cargo', cargo)) add('setCommanderInventoryCargo', cargo, 'cargo');
      break;
    }
    case 'ShipLocker': {
      const locker = Object.keys(SHIP_LOCKER_TYPES).some((key) => Array.isArray(data[key])) ? data : readCompanionFile(entry, journalFile, 'ShipLocker.json');
      if (!locker) break;
      const counts = new Map();
      for (const [key, itemType] of Object.entries(SHIP_LOCKER_TYPES)) {
        for (const item of locker[key] ?? []) {
          const countKey = `${itemType}/${item.Name}`;
          counts.set(countKey, { itemName: item.Name, itemType, itemCount: (counts.get(countKey)?.itemCount ?? 0) + item.Count });
        }
      }
      const items = [...counts.values()].map((item) => ({ ...item, itemLocation: 'ShipLocker' })).sort(byItemName);
      if (!isChanged(state, 'ship-locker', items)) break;
      // The whole locker: types it has none of now are emptied first (Inara's docs).
      add('resetCommanderInventory', Object.values(SHIP_LOCKER_TYPES).map((itemType) => ({ itemType, itemLocation: 'ShipLocker' })), 'ship-locker-reset');
      if (items.length > 0) add('setCommanderInventory', items, 'ship-locker');
      break;
    }

    // Ships and modules ----------------------------------------------------------------------------
    case 'Loadout': {
      if (!data.Ship || !Number.isInteger(data.ShipID)) break;
      const ship = {
        shipType: data.Ship, shipGameID: data.ShipID, isCurrentShip: true,
        ...pickAs(data, { ShipName: 'shipName', ShipIdent: 'shipIdent', MaxJumpRange: 'shipMaxJumpRange', CargoCapacity: 'shipCargoCapacity', HullValue: 'shipHullValue', ModulesValue: 'shipModulesValue', Rebuy: 'shipRebuyCost' }),
      };
      if (isChanged(state, `ship/${data.ShipID}`, ship)) add('setCommanderShip', ship, `ship/${data.ShipID}`);
      const loadout = { shipType: data.Ship, shipGameID: data.ShipID, shipLoadout: (data.Modules ?? []).map(loadoutModule) };
      if (isChanged(state, `loadout/${data.ShipID}`, loadout)) add('setCommanderShipLoadout', loadout, `loadout/${data.ShipID}`);
      break;
    }
    case 'StoredModules': {
      const modules = (data.Items ?? []).map((module) => ({
        itemName: module.Name,
        ...pickAs(module, { BuyPrice: 'itemValue', Hot: 'isHot', StarSystem: 'starsystemName', MarketID: 'marketID' }),
        ...(module.EngineerModifications ? { engineering: { blueprintName: module.EngineerModifications, ...pickAs(module, { Level: 'blueprintLevel', Quality: 'blueprintQuality' }) } } : {}),
      }));
      if (isChanged(state, 'stored-modules', modules)) add('setCommanderStorageModules', modules, 'stored-modules');
      break;
    }
    case 'StoredShips': {
      const here = { starsystemName: data.StarSystem, stationName: data.StationName, ...(Number.isInteger(data.MarketID) ? { marketID: data.MarketID } : {}) };
      const ships = [
        ...(data.ShipsHere ?? []).map((ship) => ({ ship, location: here })),
        ...(data.ShipsRemote ?? []).map((ship) => ({ ship, location: ship.InTransit ? {} : { ...(ship.StarSystem ? { starsystemName: ship.StarSystem } : {}), ...(Number.isInteger(ship.ShipMarketID) ? { marketID: ship.ShipMarketID } : {}) } })),
      ];
      for (const { ship, location } of ships) {
        if (!ship.ShipType || !Number.isInteger(ship.ShipID)) continue;
        const shipData = { shipType: ship.ShipType, shipGameID: ship.ShipID, ...pickAs(ship, { Name: 'shipName', Hot: 'isHot' }), ...location };
        if (isChanged(state, `stored-ship/${ship.ShipID}`, shipData)) add('setCommanderShip', shipData);
      }
      break;
    }
    case 'ShipyardBuy':
      addOldShip(data, state, add, { storeType: data.StoreOldShip, storeId: data.StoreShipID, sellType: data.SellOldShip, sellId: data.SellShipID });
      break;
    case 'ShipyardNew':
      if (data.ShipType && Number.isInteger(data.NewShipID)) add('addCommanderShip', { shipType: data.ShipType, shipGameID: data.NewShipID });
      // The game docks the commander again in their new ship; that's no journey.
      state.suppressDocked = true;
      break;
    case 'ShipyardSwap':
      addOldShip(data, state, add, { storeType: data.StoreOldShip, storeId: data.StoreShipID, sellType: data.SellOldShip, sellId: data.SellShipID });
      if (data.ShipType && Number.isInteger(data.ShipID)) add('setCommanderShip', { shipType: data.ShipType, shipGameID: data.ShipID, isCurrentShip: true, ...stationOf(state) });
      state.suppressDocked = true;
      break;
    case 'ShipyardSell':
      if (data.ShipType && Number.isInteger(data.SellShipID)) add('delCommanderShip', { shipType: data.ShipType, shipGameID: data.SellShipID });
      break;
    case 'SellShipOnRebuy':
      if (data.ShipType && Number.isInteger(data.SellShipId)) add('delCommanderShip', { shipType: data.ShipType, shipGameID: data.SellShipId });
      break;
    case 'ShipyardTransfer':
      // Where the ship is going is where the commander is, not the journal's System (where it was).
      if (data.ShipType && Number.isInteger(data.ShipID)) add('setCommanderShipTransfer', { shipType: data.ShipType, shipGameID: data.ShipID, ...stationOf(state), ...pickAs(data, { TransferTime: 'transferTime' }) });
      break;
    case 'SetUserShipName':
      if (data.Ship && Number.isInteger(data.ShipID)) add('setCommanderShip', { shipType: data.Ship, shipGameID: data.ShipID, ...pickAs(data, { UserShipName: 'shipName', UserShipId: 'shipIdent' }) });
      break;

    // Travel ---------------------------------------------------------------------------------------
    case 'Location': {
      if (!data.StarSystem) break;
      const location = { starsystemName: data.StarSystem, ...(Array.isArray(data.StarPos) ? { starsystemCoords: data.StarPos } : {}) };
      if (data.Docked && data.StationName) Object.assign(location, { stationName: data.StationName, ...(Number.isInteger(data.MarketID) ? { marketID: data.MarketID } : {}) });
      if (data.Body && (data.BodyType === 'Planet' || typeof data.Latitude === 'number')) location.starsystemBodyName = data.Body;
      if (typeof data.Latitude === 'number' && typeof data.Longitude === 'number') location.starsystemBodyCoords = [data.Latitude, data.Longitude];
      add('setCommanderTravelLocation', location, 'location');
      addMinorFactionReputation(data, add);
      // Docked at session start: the game may write a Docked too, which isn't a journey (Inara asks).
      if (data.Docked) state.suppressDocked = true;
      break;
    }
    case 'Docked': {
      const isSameStationAgain = state.isUndocked && state.lastDockedMarketId === data.MarketID;
      state.lastDockedMarketId = data.MarketID;
      if (state.suppressDocked || isSameStationAgain || !data.StarSystem || !data.StationName) {
        state.suppressDocked = false;
        break;
      }
      add('addCommanderTravelDock', {
        starsystemName: data.StarSystem, stationName: data.StationName, ...(Number.isInteger(data.MarketID) ? { marketID: data.MarketID } : {}),
        ...vessel(data.Taxi, state),
      });
      break;
    }
    case 'FSDJump':
      if (!data.StarSystem) break;
      add('addCommanderTravelFSDJump', {
        starsystemName: data.StarSystem, ...(Array.isArray(data.StarPos) ? { starsystemCoords: data.StarPos } : {}),
        ...pickAs(data, { JumpDist: 'jumpDistance' }), ...vessel(data.Taxi, state),
      });
      addMinorFactionReputation(data, add);
      break;
    case 'CarrierJump':
      if (!data.StarSystem) break;
      // No jumpDistance: the journal doesn't give it (Inara's docs).
      add('addCommanderTravelCarrierJump', {
        starsystemName: data.StarSystem, ...(Array.isArray(data.StarPos) ? { starsystemCoords: data.StarPos } : {}),
        ...pickAs(data, { StationName: 'stationName', MarketID: 'marketID' }), ...vessel(false, state),
      });
      addMinorFactionReputation(data, add);
      state.suppressDocked = true;
      break;
    case 'Touchdown': {
      if (data.PlayerControlled === false || data.OnPlanet === false) break;
      const starSystem = data.StarSystem ?? state.location?.starSystem;
      if (!starSystem || !data.Body) break;
      add('addCommanderTravelLand', {
        starsystemName: starSystem, starsystemBodyName: data.Body,
        ...(typeof data.Latitude === 'number' && typeof data.Longitude === 'number' ? { starsystemBodyCoords: [data.Latitude, data.Longitude] } : {}),
        ...vessel(false, state),
      });
      break;
    }
    case 'DropshipDeploy':
      if (data.StarSystem && data.Body) add('addCommanderTravelLand', { starsystemName: data.StarSystem, starsystemBodyName: data.Body, isTaxiDropship: true });
      break;
    case 'ApproachSettlement':
      if (!state.location?.starSystem || !data.Name) break;
      add('setCommanderTravelLocation', {
        starsystemName: state.location.starSystem, stationName: data.Name, ...pickAs(data, { BodyName: 'starsystemBodyName', MarketID: 'marketID' }),
        ...(typeof data.Latitude === 'number' && typeof data.Longitude === 'number' ? { starsystemBodyCoords: [data.Latitude, data.Longitude] } : {}),
      }, 'location');
      break;

    // Missions -------------------------------------------------------------------------------------
    case 'MissionAccepted':
      if (!data.Name || !Number.isInteger(data.MissionID)) break;
      add('addCommanderMission', {
        missionName: data.Name, missionGameID: data.MissionID,
        ...(state.location?.starSystem ? { starsystemNameOrigin: state.location.starSystem } : {}),
        ...(state.station?.name ? { stationNameOrigin: state.station.name } : {}),
        ...pickAs(data, {
          Faction: 'minorfactionNameOrigin', Expiry: 'missionExpiry', Influence: 'influenceGain', Reputation: 'reputationGain',
          DestinationSystem: 'starsystemNameTarget', DestinationStation: 'stationNameTarget', TargetFaction: 'minorfactionNameTarget',
          Commodity: 'commodityName', Count: 'commodityCount', Target: 'targetName', TargetType: 'targetType', KillCount: 'killCount',
          PassengerType: 'passengerType', PassengerCount: 'passengerCount', PassengerVIPs: 'passengerIsVIP', PassengerWanted: 'passengerIsWanted',
        }),
      });
      break;
    case 'MissionAbandoned':
    case 'MissionFailed':
      if (Number.isInteger(data.MissionID)) add(event === 'MissionFailed' ? 'setCommanderMissionFailed' : 'setCommanderMissionAbandoned', { missionGameID: data.MissionID });
      break;
    case 'MissionCompleted': {
      if (!Number.isInteger(data.MissionID)) break;
      const permits = (data.PermitsAwarded ?? []).filter((system) => typeof system === 'string' && system);
      for (const system of permits) add('addCommanderPermit', { starsystemName: system });
      const toNumber = (value) => (value === undefined || value === null || Number.isNaN(Number(value)) ? undefined : Number(value));
      add('setCommanderMissionCompleted', {
        missionGameID: data.MissionID,
        ...pickAs({ donationCredits: toNumber(data.Donated ?? data.Donation), rewardCredits: toNumber(data.Reward) }, { donationCredits: 'donationCredits', rewardCredits: 'rewardCredits' }),
        ...(permits.length > 0 ? { rewardPermits: permits.map((system) => ({ starsystemName: system })) } : {}),
        ...(Array.isArray(data.CommodityReward) && data.CommodityReward.length > 0 ? { rewardCommodities: data.CommodityReward.map((item) => ({ itemName: item.Name, itemCount: item.Count })) } : {}),
        ...(Array.isArray(data.MaterialsReward) && data.MaterialsReward.length > 0 ? { rewardMaterials: data.MaterialsReward.map((item) => ({ itemName: item.Name, itemCount: item.Count })) } : {}),
        ...(Array.isArray(data.FactionEffects) && data.FactionEffects.length > 0 ? { minorfactionEffects: data.FactionEffects.filter((effect) => effect.Faction).map(factionEffect) } : {}),
      });
      // The mission's rewards don't change the inventory on Inara by themselves (Inara's docs).
      changeMaterials(state, add, (data.MaterialsReward ?? []).map((item) => [item.Name, item.Count]));
      break;
    }

    // Community goals: each goal separately, the goal first (Inara's docs) -------------------------
    case 'CommunityGoal':
      buildCommunityGoals(data, state, add);
      break;

    // Combat: Inara records commander kills only ---------------------------------------------------
    case 'Died': {
      const wing = (data.Killers ?? []).map((killer) => killer.Name).filter(Boolean);
      const opponent = data.KillerName ?? data.KillerShip;
      // No killer named (a collision, say): Inara accepts it but doesn't record it, so it isn't sent.
      if (wing.length === 0 && !opponent) break;
      add('addCommanderCombatDeath', { ...systemOf(state), ...(wing.length > 0 ? { wingOpponentNames: wing } : { opponentName: opponent }) });
      break;
    }
    case 'Interdicted': {
      const opponent = data.Interdictor || data.Faction || data.Power || (data.IsThargoid ? 'Thargoid' : null);
      if (opponent) add('addCommanderCombatInterdicted', { ...systemOf(state), opponentName: opponent, ...pickAs(data, { IsPlayer: 'isPlayer', Submitted: 'isSubmit' }) });
      break;
    }
    case 'Interdiction': {
      const opponent = data.Interdicted || data.Faction || data.Power;
      if (opponent) add('addCommanderCombatInterdiction', { ...systemOf(state), opponentName: opponent, ...pickAs(data, { IsPlayer: 'isPlayer', Success: 'isSuccess' }) });
      break;
    }
    case 'EscapeInterdiction': {
      const opponent = data.Interdictor || data.Faction || data.Power || (data.IsThargoid ? 'Thargoid' : null);
      if (opponent) add('addCommanderCombatInterdictionEscape', { ...systemOf(state), opponentName: opponent, ...pickAs(data, { IsPlayer: 'isPlayer' }) });
      break;
    }
    case 'PVPKill':
      if (data.Victim) add('addCommanderCombatKill', { ...systemOf(state), opponentName: data.Victim });
      break;

    // Friends: the journal never lists them, so a friend coming online is added too (once a
    // session), as EDMC does; adding one Inara already has keeps the friendship. EDJT reads PC journals.
    case 'Friends': {
      if (!data.Name) break;
      state.friendsAddedThisSession ??= [];
      if (data.Status === 'Added' || (data.Status === 'Online' && !state.friendsAddedThisSession.includes(data.Name))) {
        state.friendsAddedThisSession.push(data.Name);
        add('addCommanderFriend', { commanderName: data.Name, gamePlatform: 'pc' });
      } else if (data.Status === 'Lost' || data.Status === 'Declined') {
        state.friendsAddedThisSession = state.friendsAddedThisSession.filter((name) => name !== data.Name);
        add('delCommanderFriend', { commanderName: data.Name, gamePlatform: 'pc' });
      }
      break;
    }

    // Odyssey suit loadouts: each one is kept in the state as Inara has it, and sent whole when it
    // changes (EDMC sends renames empty and never sends a weapon taken out).
    case 'SuitLoadout':
    case 'SwitchSuitLoadout':
    case 'CreateSuitLoadout':
      if (!Number.isInteger(data.LoadoutID) || !Number.isInteger(data.SuitID)) break;
      (state.suitLoadouts ??= {})[data.LoadoutID] = {
        loadoutGameID: data.LoadoutID, loadoutName: data.LoadoutName ?? '', suitGameID: data.SuitID, suitType: data.SuitName,
        suitMods: (data.SuitMods ?? []).filter((mod) => typeof mod === 'string'),
        suitLoadout: (data.Modules ?? []).map(suitModule).filter(Boolean),
      };
      addSuitLoadout(state, add, data.LoadoutID);
      break;
    case 'LoadoutEquipModule':
    case 'LoadoutRemoveModule': {
      const loadout = state.suitLoadouts?.[data.LoadoutID];
      if (!loadout || !data.SlotName) break;
      const others = loadout.suitLoadout.filter((module) => module.slotName !== data.SlotName);
      const equipped = event === 'LoadoutEquipModule' ? suitModule(data) : null;
      loadout.suitLoadout = equipped ? [...others, equipped] : others;
      if (data.LoadoutName) loadout.loadoutName = data.LoadoutName;
      addSuitLoadout(state, add, data.LoadoutID);
      break;
    }
    case 'RenameSuitLoadout': {
      if (!Number.isInteger(data.LoadoutID) || !data.LoadoutName) break;
      const loadout = state.suitLoadouts?.[data.LoadoutID];
      if (loadout) {
        loadout.loadoutName = data.LoadoutName;
        addSuitLoadout(state, add, data.LoadoutID);
      } else {
        add('updateCommanderSuitLoadout', { loadoutGameID: data.LoadoutID, loadoutName: data.LoadoutName });
      }
      break;
    }
    case 'UpgradeWeapon':
      // A weapon's class changes in every loadout it's in.
      for (const [loadoutId, loadout] of Object.entries(state.suitLoadouts ?? {})) {
        const module = loadout.suitLoadout.find((candidate) => candidate.itemGameID === data.SuitModuleID);
        if (!module || !Number.isInteger(data.Class)) continue;
        module.itemClass = data.Class;
        addSuitLoadout(state, add, Number(loadoutId));
      }
      break;
    case 'DeleteSuitLoadout':
      if (!Number.isInteger(data.LoadoutID)) break;
      if (state.suitLoadouts) delete state.suitLoadouts[data.LoadoutID];
      delete state.fingerprints?.[`suit-loadout/${data.LoadoutID}`];
      add('delCommanderSuitLoadout', { loadoutGameID: data.LoadoutID });
      break;
    default:
      break;
  }
}

/** The ship given up in a purchase or swap: stored where the commander is, or sold. */
function addOldShip(data, state, add, { storeType, storeId, sellType, sellId }) {
  if (storeType && Number.isInteger(storeId)) add('setCommanderShip', { shipType: storeType, shipGameID: storeId, ...stationOf(state) });
  else if (sellType && Number.isInteger(sellId)) add('delCommanderShip', { shipType: sellType, shipGameID: sellId });
}

/** Materials changed by an event: [[name, change]]. Sent as the whole list, once it's known this session. */
function changeMaterials(state, add, changes) {
  if (!state.materials) return;
  let hasChanged = false;
  for (const [name, change] of changes) {
    if (typeof name !== 'string' || !Number.isFinite(change) || change === 0) continue;
    const key = name.toLowerCase();
    // The game won't hold more than the grade's cap (it still logs the whole pickup).
    const maxCount = describeMaterial(key)?.maxCount ?? Infinity;
    state.materials[key] = Math.min(maxCount, Math.max(0, (state.materials[key] ?? 0) + change));
    if (state.materials[key] === 0) delete state.materials[key];
    hasChanged = true;
  }
  if (hasChanged) addMaterials(state, add);
}

function addMaterials(state, add) {
  const materials = Object.entries(state.materials).map(([itemName, itemCount]) => ({ itemName, itemCount })).sort(byItemName);
  if (isChanged(state, 'materials', materials)) add('setCommanderInventoryMaterials', materials, 'materials');
}

/** Reputation with the system's minor factions, from FSDJump, Location and CarrierJump (-100..100 becomes -1..1). */
function addMinorFactionReputation(data, add) {
  const factions = (data.Factions ?? []).filter((faction) => faction.Name && typeof faction.MyReputation === 'number');
  if (factions.length > 0) add('setCommanderReputationMinorFaction', factions.map((faction) => ({ minorfactionName: faction.Name, minorfactionReputation: faction.MyReputation / 100 })));
}

/** A mission's effect on a minor faction: the biggest influence change of its systems, as + strings. */
function factionEffect(effect) {
  const influence = (effect.Influence ?? []).map((change) => change.Influence).filter((value) => typeof value === 'string')
    .reduce((biggest, value) => (value.length > biggest.length ? value : biggest), '');
  return { minorfactionName: effect.Faction, ...(influence ? { influenceGain: influence } : {}), ...(typeof effect.Reputation === 'string' && effect.Reputation ? { reputationGain: effect.Reputation } : {}) };
}

/** A suit loadout's module (a weapon) as Inara's setCommanderSuitLoadout takes it, or null. */
function suitModule(module) {
  if (!module.SlotName || !module.ModuleName) return null;
  const weaponMods = (module.WeaponMods ?? []).filter((mod) => typeof mod === 'string' && mod);
  return {
    slotName: module.SlotName, itemName: module.ModuleName,
    ...pickAs(module, { Class: 'itemClass', SuitModuleID: 'itemGameID' }),
    ...(weaponMods.length > 0 ? { engineering: weaponMods.map((blueprintName) => ({ blueprintName })) } : {}),
  };
}

/** A suit loadout, whole, when it differs from the last sent (slots in a steady order). */
function addSuitLoadout(state, add, loadoutId) {
  const loadout = state.suitLoadouts[loadoutId];
  const data = { ...loadout, suitLoadout: [...loadout.suitLoadout].sort((a, b) => (a.slotName < b.slotName ? -1 : a.slotName > b.slotName ? 1 : 0)) };
  const key = `suit-loadout/${loadoutId}`;
  if (isChanged(state, key, data)) add('setCommanderSuitLoadout', data, key);
}

/** A Loadout module as Inara's setCommanderShipLoadout takes it. */
function loadoutModule(module) {
  const result = {
    slotName: module.Slot, itemName: module.Item,
    ...pickAs(module, { Value: 'itemValue', Health: 'itemHealth', On: 'isOn', Hot: 'isHot', Priority: 'itemPriority', AmmoInClip: 'itemAmmoClip', AmmoInHopper: 'itemAmmoHopper' }),
  };
  const engineering = module.Engineering;
  if (engineering?.BlueprintName) {
    result.engineering = {
      blueprintName: engineering.BlueprintName,
      ...pickAs(engineering, { Level: 'blueprintLevel', Quality: 'blueprintQuality', ExperimentalEffect: 'experimentalEffect' }),
      modifiers: (engineering.Modifiers ?? []).filter((modifier) => modifier.Label).map((modifier) => (modifier.OriginalValue !== undefined
        ? { name: modifier.Label, value: modifier.Value, originalValue: modifier.OriginalValue, lessIsGood: Boolean(modifier.LessIsGood) }
        : { name: modifier.Label, value: modifier.ValueStr ?? modifier.Value })),
    };
  }
  return result;
}

/** The ship fields of a journey, or the taxi flags (Apex shuttle, Frontline dropship) when it's one. */
function vessel(isTaxi, state) {
  if (isTaxi) return state.isDropship ? { isTaxiDropship: true } : { isTaxiShuttle: true };
  return state.ship ? { shipType: state.ship.type, shipGameID: state.ship.id } : {};
}

function stationOf(state) {
  return {
    ...(state.location?.starSystem ? { starsystemName: state.location.starSystem } : {}),
    ...(state.station?.name ? { stationName: state.station.name } : {}),
    ...(Number.isInteger(state.station?.marketId) ? { marketID: state.station.marketId } : {}),
  };
}

const COMMUNITY_GOAL_TOTALS_INTERVAL_MS = 60 * 60 * 1000;

/**
 * A CommunityGoal entry lists every goal the commander has joined. The game writes one every few
 * minutes while a goal is on (about every 3.5 minutes in the user's journals), with the goal's
 * totals changed nearly every time, and keeps writing a finished goal for weeks. So the commander's
 * progress is sent when it changes; the goal when anything but its totals changes, or with new
 * totals at most once an hour. Remembered across sessions (state.communityGoals, not the session's
 * fingerprints), for the goals still listed.
 */
function buildCommunityGoals(data, state, add) {
  const goals = (data.CurrentGoals ?? []).filter((goal) => Number.isInteger(goal.CGID) && goal.Title && goal.SystemName && goal.MarketName && goal.Expiry);
  const known = state.communityGoals ?? {};
  const now = Date.parse(data.timestamp);
  const fingerprintOf = (value) => createHash('sha256').update(JSON.stringify(value)).digest('base64');
  state.communityGoals = {};
  const tier = (name) => {
    const number = Number.parseInt(String(name ?? '').replace(/^\D+/, ''), 10);
    return Number.isInteger(number) ? number : undefined;
  };
  for (const goal of goals) {
    const goalData = {
      communitygoalGameID: goal.CGID,
      communitygoalName: goal.Title,
      starsystemName: goal.SystemName,
      stationName: goal.MarketName,
      goalExpiry: goal.Expiry,
      ...pickAs({ tierReached: tier(goal.TierReached), tierMax: tier(goal.TopTier?.Name) }, { tierReached: 'tierReached', tierMax: 'tierMax' }),
      ...pickAs(goal, { TopRankSize: 'topRankSize', IsComplete: 'isCompleted', NumContributors: 'contributorsNum', CurrentTotal: 'contributionsTotal' }),
      ...(goal.TopTier?.Bonus ? { completionBonus: goal.TopTier.Bonus } : {}),
    };
    const progressData = {
      communitygoalGameID: goal.CGID,
      ...pickAs(goal, { PlayerContribution: 'contribution', PlayerPercentileBand: 'percentileBand', Bonus: 'percentileBandReward', PlayerInTopRank: 'isTopRank' }),
    };
    const { contributorsNum, contributionsTotal, ...goalWithoutTotals } = goalData;
    const last = known[goal.CGID] ?? {};
    const sent = { ...last, goal: fingerprintOf(goalWithoutTotals), totals: fingerprintOf([contributorsNum, contributionsTotal]), progress: fingerprintOf(progressData) };
    const isGoalChanged = sent.goal !== last.goal;
    const isTotalsDue = sent.totals !== last.totals && !(now - last.sentAt < COMMUNITY_GOAL_TOTALS_INTERVAL_MS);
    if (isGoalChanged || isTotalsDue) {
      add('setCommunityGoal', goalData, `community-goal/${goal.CGID}`);
      sent.sentAt = now;
    } else {
      // Not sent: the totals stay the last ones sent, so a change is still seen when it's due.
      sent.totals = last.totals;
    }
    if (sent.progress !== last.progress) add('setCommanderCommunityGoalProgress', progressData, `community-goal-progress/${goal.CGID}`);
    state.communityGoals[goal.CGID] = sent;
  }
}

function systemOf(state) {
  return state.location?.starSystem ? { starsystemName: state.location.starSystem } : {};
}

/** Whether this list or object differs from the last one built under the same key (and remembers it). */
function isChanged(state, key, value) {
  const fingerprint = createHash('sha256').update(JSON.stringify(value)).digest('base64');
  state.fingerprints ??= {};
  if (state.fingerprints[key] === fingerprint) return false;
  state.fingerprints[key] = fingerprint;
  return true;
}

function byItemName(a, b) {
  const first = `${a.itemType ?? ''}/${a.itemName}/${a.isStolen ?? ''}/${a.missionGameID ?? ''}`;
  const second = `${b.itemType ?? ''}/${b.itemName}/${b.isStolen ?? ''}/${b.missionGameID ?? ''}`;
  return first < second ? -1 : first > second ? 1 : 0;
}

/** The given keys of an object, those it has (undefined and null left out). */
function pick(source, keys) {
  return Object.fromEntries(keys.filter((key) => source?.[key] !== undefined && source[key] !== null).map((key) => [key, source[key]]));
}

/**
 * What part of the commander's Inara profile an event sets, as keys: a newer event with one of the
 * same keys replaces it. The reporter uses them for a catch-up (reporter.mjs releaseHeld): what
 * happened while EDJT wasn't running is sent after newer events, and Inara keeps the last one it's
 * sent for a ship, the location, the cargo and so on, so an older one that a newer one replaced is
 * skipped instead. Ranks and reputation need no key (Inara ignores an update older than the one it
 * has), nor log events (missions, jumps, kills, ...), which Inara keeps by their time.
 * @returns {string[]}
 */
export function inaraStateKeys(message) {
  const keys = new Set();
  if (message.collapseKey) keys.add(message.collapseKey);
  const data = message.eventData ?? {};
  if (message.eventName === 'setCommanderTravelLocation') keys.add('location');
  if (message.eventName === 'setCommanderShip' || message.eventName === 'delCommanderShip') {
    keys.add(`ship/${data.shipGameID}`);
    if (data.isCurrentShip === true) keys.add('current-ship');
  }
  if (['setCommanderSuitLoadout', 'updateCommanderSuitLoadout', 'delCommanderSuitLoadout'].includes(message.eventName)) keys.add(`suit-loadout/${data.loadoutGameID}`);
  return [...keys];
}

/** The keys of an object that it has, renamed: { JournalName: 'inaraName' }. */
function pickAs(source, names) {
  return Object.fromEntries(Object.entries(names).filter(([key]) => source?.[key] !== undefined && source[key] !== null).map(([key, name]) => [name, source[key]]));
}

/**
 * Sends a batch of Inara events in one request (Inara wants batches, not one event per request; the
 * reporter sends at most every 35 s per commander, like EDMC). Of events with the same collapseKey,
 * only the newest is sent; the others are skipped as replaced.
 *
 * Inara answers with a status for the request and one per event, in the order sent. Per event:
 * 200 is done, 202 (a warning) and 204 (nothing found) are done too and keep Inara's text, and 400
 * (bad input) isn't retried. A request status that isn't 2xx cancels the whole batch, which Inara's
 * docs only describe for a refused login (a wrong API key, or an app it doesn't know): sending stops
 * for the commander, the events wait as they were, and the user is shown Inara's text. No answer,
 * an empty one ("something went wrong", Inara's docs) or an HTTP error are tried again later.
 */
export async function sendInaraMessages({ messages, credentials, endpoints, signal, fetch: fetchFunction = fetch }) {
  const results = [];
  const newestByKey = new Map();
  for (const message of messages) if (message.message.collapseKey) newestByKey.set(message.message.collapseKey, message.id);
  const batch = [];
  for (const message of messages) {
    const key = message.message.collapseKey;
    if (key && newestByKey.get(key) !== message.id) results.push({ id: message.id, outcome: 'skipped', reason: 'replaced by a newer update' });
    else batch.push(message);
  }
  if (batch.length === 0) return { results };

  const body = {
    header: {
      appName: INARA_APP_NAME,
      appVersion,
      isBeingDeveloped: endpoints.inaraIsBeingDeveloped !== false,
      APIkey: credentials.apiKey,
      commanderName: credentials.commanderName,
      ...(credentials.fid ? { commanderFrontierID: String(credentials.fid) } : {}),
    },
    events: batch.map((message) => ({ eventName: message.message.eventName, eventTimestamp: message.timestamp, eventCustomID: message.id, eventData: message.message.eventData })),
  };
  const retryAll = (reason, httpStatus = null) => ({ results: [...results, ...batch.map((message) => ({ id: message.id, outcome: 'retry', reason, httpStatus }))] });

  let response;
  let text = '';
  try {
    response = await fetchFunction(endpoints.inara, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': `${INARA_APP_NAME}/${appVersion}` },
      body: JSON.stringify(body),
      signal: AbortSignal.any([signal, AbortSignal.timeout(SEND_TIMEOUT_MS)].filter(Boolean)),
    });
    text = (await response.text()).trim();
  } catch (error) {
    return retryAll(`couldn't reach Inara: ${error.message}`);
  }
  if (response.status !== 200) return retryAll(`Inara answered ${response.status}${text ? `: ${text.slice(0, 300)}` : ''}`, response.status);
  if (!text) return retryAll('Inara gave an empty answer (it says to try again later)', response.status);
  let reply;
  try {
    reply = JSON.parse(text);
  } catch {
    return retryAll(`Inara's answer couldn't be read: ${text.slice(0, 300)}`, response.status);
  }

  const headerStatus = reply?.header?.eventStatus;
  if (!Number.isInteger(headerStatus) || Math.floor(headerStatus / 100) !== 2) {
    const statusText = String(reply?.header?.eventStatusText ?? `status ${headerStatus ?? 'missing'}`).trim().replace(/\.$/, '');
    return {
      results: [...results, ...batch.map((message) => ({ id: message.id, outcome: 'later' }))],
      stop: { scope: 'commander', reason: `Inara refused the request: ${statusText}. Check the API key in Settings.` },
    };
  }
  const replies = Array.isArray(reply.events) ? reply.events : [];
  batch.forEach((message, index) => {
    const eventReply = replies.find((candidate) => candidate?.eventCustomID === message.id) ?? (replies[index]?.eventCustomID === undefined ? replies[index] : undefined);
    if (!eventReply || !Number.isInteger(eventReply.eventStatus)) {
      results.push({ id: message.id, outcome: 'retry', reason: 'no answer from Inara for this event', httpStatus: response.status });
      return;
    }
    const statusText = eventReply.eventStatusText ? `: ${String(eventReply.eventStatusText).slice(0, 300)}` : '';
    if (eventReply.eventStatus === 200) results.push({ id: message.id, outcome: 'sent', httpStatus: eventReply.eventStatus });
    else if (eventReply.eventStatus === 202 || eventReply.eventStatus === 204) results.push({ id: message.id, outcome: 'sent', reason: `Inara answered ${eventReply.eventStatus}${statusText}`, httpStatus: eventReply.eventStatus });
    else results.push({ id: message.id, outcome: 'failed', reason: `Inara answered ${eventReply.eventStatus}${statusText}`, httpStatus: eventReply.eventStatus });
  });
  return { results };
}
