import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getCommodityDisplayName, getCommodityKey } from './commodity-names.mjs';

/**
 * The ship's cargo, kept current between the game's full cargo lists.
 *
 * The journal lists the whole hold only now and then (a Cargo event with an Inventory, at login).
 * After every change the game writes a Cargo event with just the vessel and the tonnes aboard, and
 * puts the full list in Cargo.json, which only ever holds the latest one. So:
 *
 * - Each full list replaces what's known, and the cargo is exact.
 * - Between full lists, the events that load or unload cargo are tallied. Each Cargo event gives
 *   the game's own total, and the cargo is exact while the tally adds up to it; when it doesn't,
 *   it's shown as approximate. That's checked again at every Cargo event rather than given up on
 *   until the next full list, because the game doesn't always write Cargo after the change it
 *   follows: two limpets launched together can be followed by a Cargo counting only one, and a
 *   Cargo of 0 can come before the ColonisationContribution that emptied the hold. An empty hold
 *   is always exact.
 * - When the cargo is asked for, Cargo.json is used if it belongs to the latest Cargo event (same
 *   timestamp, vessel and tonnes): that's the exact list. It's read then rather than while stats
 *   are built, so a rebuild gives the same tally as live play, and there's no race with the game
 *   writing the file.
 *
 * The SRV has a hold of its own: cargo collected while driving goes there, and moves to the ship
 * when the SRV docks. Cargo can also be moved between the ship and the SRV, or a fleet carrier.
 */
export const CARGO_EVENTS = [
  'LoadGame', 'Cargo', 'MarketBuy', 'MarketSell', 'MiningRefined', 'CollectCargo', 'EjectCargo', 'CargoTransfer',
  'BuyDrones', 'SellDrones', 'LaunchDrone', 'Synthesis', 'CargoDepot', 'MissionCompleted',
  'EngineerContribution', 'TechnologyBroker', 'CarrierDepositFuel', 'ColonisationContribution', 'SearchAndRescue', 'PowerplayCollect', 'PowerplayDeliver',
  'LaunchSRV', 'DockSRV', 'SRVDestroyed', 'Embark', 'Disembark', 'Died',
];

export const CARGO_FILE_NAME = 'Cargo.json';

/** The SRVs, as LoadGame names them when logging in while driving one (Scarab, Scorpion, Rhino). */
const SRV_TYPES = new Set(['testbuggy', 'combat_multicrew_srv_01', 'mev_rhino']);

/** Limpets made by one "Limpet Basic" synthesis (the journal's Cargo totals rise by four). */
const LIMPETS_PER_SYNTHESIS = 4;

/**
 * @typedef {object} CargoItem
 * @property {string} key          e.g. "tritium"
 * @property {string} name         for display
 * @property {number} count
 * @property {number} stolen
 * @property {number | null} missionId  cargo that belongs to a mission
 *
 * @typedef {object} Cargo
 * @property {number} count        tonnes in the ship's hold
 * @property {CargoItem[]} inventory
 * @property {boolean} isExact     false when the list was worked out and didn't add up
 * @property {{ count: number, inventory: CargoItem[], isExact: boolean }} srv
 * @property {boolean} isInSrv     driving the SRV: cargo collected goes into its hold
 * @property {number[]} depotMissionIds  missions with cargo collected or delivered at a depot
 * @property {{ timestamp: string, directory: string | null, count: number } | null} lastShipCargo
 *   the latest Cargo event for the ship, to match Cargo.json with
 * @property {boolean} hasChangedSinceCargoEvent  tallied changes since then (Cargo.json is older)
 */

/** @returns {Cargo} */
export function createEmptyCargo() {
  return {
    count: 0, inventory: [], isExact: false,
    srv: { count: 0, inventory: [], isExact: true },
    isInSrv: false, depotMissionIds: [], lastShipCargo: null, hasChangedSinceCargoEvent: false,
  };
}

/**
 * Applies one journal event to the cargo (changed in place).
 * @param {Cargo} cargo
 * @param {{ event: string, timestamp: string, data: object }} entry
 * @param {{ isDocked: boolean, directory: string | null }} context
 *   isDocked: cargo moved "to the ship" while docked comes from a fleet carrier, else from the SRV
 *   directory: the journal folder, where Cargo.json is
 * @returns {boolean} whether the event concerned cargo
 */
export function applyCargoEvent(cargo, { event, timestamp, data }, { isDocked, directory }) {
  const ship = createHold(cargo, 'ship');
  const collecting = cargo.isInSrv ? createHold(cargo, 'srv') : ship;
  switch (event) {
    case 'LoadGame':
      // Logging in while driving names the SRV as the ship.
      cargo.isInSrv = SRV_TYPES.has(String(data.Ship ?? '').toLowerCase());
      return true;

    case 'Cargo':
      applyCargoCount(cargo, data, timestamp, directory);
      return true;

    case 'MarketBuy':
      ship.add({ type: data.Type, name: data.Type_Localised, count: data.Count });
      return true;
    case 'MarketSell':
      ship.remove({ type: data.Type, count: data.Count, isStolen: Boolean(data.StolenGoods) });
      return true;
    case 'MiningRefined':
      // The Rhino refines into its own hold.
      collecting.add({ type: data.Type, name: data.Type_Localised, count: 1 });
      return true;
    case 'CollectCargo':
      collecting.add({ type: data.Type, name: data.Type_Localised, count: 1, isStolen: Boolean(data.Stolen), missionId: data.MissionID });
      return true;
    case 'EjectCargo':
      collecting.remove({ type: data.Type, count: data.Count, missionId: data.MissionID });
      return true;

    case 'CargoTransfer':
      for (const transfer of data.Transfers ?? []) {
        const moved = { type: transfer.Type, name: transfer.Type_Localised, count: transfer.Count };
        if (transfer.Direction === 'tocarrier') {
          ship.remove(moved);
        } else if (transfer.Direction === 'tosrv') {
          ship.remove(moved);
          createHold(cargo, 'srv').add(moved);
        } else if (transfer.Direction === 'toship') {
          if (!isDocked) createHold(cargo, 'srv').remove(moved);
          ship.add(moved);
        }
      }
      return true;

    case 'BuyDrones':
      ship.add({ type: 'drones', name: 'Limpet', count: data.Count });
      return true;
    case 'SellDrones':
      ship.remove({ type: 'drones', count: data.Count });
      return true;
    case 'LaunchDrone':
      ship.remove({ type: 'drones', count: 1 });
      return true;
    case 'Synthesis':
      // Limpets are the only synthesis that goes in the hold: four of them. A nearly full hold
      // takes fewer, which the next Cargo total shows (and Cargo.json corrects).
      if (data.Name !== 'Limpet Basic') return false;
      ship.add({ type: 'drones', name: 'Limpet', count: LIMPETS_PER_SYNTHESIS });
      return true;

    case 'CargoDepot': {
      // Wing missions: cargo is collected and delivered at depots, wingmates' deliveries too.
      if (data.MissionID && !cargo.depotMissionIds.includes(data.MissionID)) cargo.depotMissionIds.push(data.MissionID);
      const moved = { type: data.CargoType, name: data.CargoType_Localised, count: data.Count, missionId: data.MissionID };
      if (data.UpdateType === 'Collect') ship.add(moved);
      if (data.UpdateType === 'Deliver') ship.remove(moved);
      return true;
    }

    case 'MissionCompleted': {
      let hasChanged = false;
      // The commodity handed in, unless it went through a depot (already counted there).
      if (data.Commodity && data.Count > 0 && !cargo.depotMissionIds.includes(data.MissionID) && !/^Mission_Altruism/i.test(data.Name ?? '')) {
        ship.remove({ type: data.Commodity, count: data.Count, missionId: data.MissionID });
        hasChanged = true;
      }
      for (const reward of data.CommodityReward ?? []) {
        ship.add({ type: reward.Name, name: reward.Name_Localised, count: reward.Count });
        hasChanged = true;
      }
      cargo.depotMissionIds = cargo.depotMissionIds.filter((missionId) => missionId !== data.MissionID);
      return hasChanged;
    }

    case 'EngineerContribution':
      if (data.Type !== 'Commodity') return false;
      ship.remove({ type: data.Commodity, count: data.Quantity });
      return true;
    case 'TechnologyBroker':
      for (const commodity of data.Commodities ?? []) ship.remove({ type: commodity.Name, count: commodity.Count });
      return (data.Commodities ?? []).length > 0;
    case 'CarrierDepositFuel':
      // Fleet carrier fuel is tritium from the hold.
      ship.remove({ type: 'tritium', count: data.Amount });
      return true;
    case 'ColonisationContribution':
      for (const contribution of data.Contributions ?? []) ship.remove({ type: contribution.Name, count: contribution.Amount });
      return (data.Contributions ?? []).length > 0;
    case 'SearchAndRescue':
      ship.remove({ type: data.Name, count: data.Count });
      return true;
    case 'PowerplayCollect':
      ship.add({ type: data.Type, name: data.Type_Localised, count: data.Count });
      return true;
    case 'PowerplayDeliver':
      ship.remove({ type: data.Type, count: data.Count });
      return true;

    case 'LaunchSRV':
      cargo.isInSrv = data.PlayerControlled !== false;
      return true;
    case 'DockSRV':
      for (const item of cargo.srv.inventory) ship.add({ type: item.key, name: item.name, count: item.count, stolenCount: item.stolen, missionId: item.missionId });
      if (!cargo.srv.isExact) cargo.isExact = false;
      cargo.srv = { count: 0, inventory: [], isExact: true };
      cargo.isInSrv = false;
      return true;
    case 'SRVDestroyed':
      cargo.srv = { count: 0, inventory: [], isExact: true };
      cargo.isInSrv = false;
      return true;
    case 'Embark':
      cargo.isInSrv = Boolean(data.SRV);
      return true;
    case 'Disembark':
      cargo.isInSrv = false;
      return true;

    case 'Died':
      // Everything aboard is lost: an empty hold is known exactly.
      cargo.inventory = [];
      cargo.count = 0;
      cargo.isExact = true;
      cargo.srv = { count: 0, inventory: [], isExact: true };
      cargo.isInSrv = false;
      cargo.hasChangedSinceCargoEvent = true;
      return true;

    default:
      return false;
  }
}

/** A Cargo event: a full list replaces what's known; a count alone checks the tally. */
function applyCargoCount(cargo, data, timestamp, directory) {
  const count = Number.isFinite(data.Count) ? data.Count : null;
  const target = data.Vessel === 'SRV' ? cargo.srv : cargo;
  if (Array.isArray(data.Inventory)) {
    target.inventory = data.Inventory.filter((item) => item.Name && item.Count > 0).map(toCargoItem);
    target.isExact = true;
  } else if (count === 0) {
    target.inventory = [];
    target.isExact = true;
  } else if (count !== null) {
    target.isExact = sumCounts(target.inventory) === count;
  }
  target.count = count ?? sumCounts(target.inventory);
  if (data.Vessel !== 'SRV') {
    cargo.lastShipCargo = { timestamp, directory, count: target.count };
    cargo.hasChangedSinceCargoEvent = false;
  }
}

/**
 * Adding to and taking from one hold. Taking more than is known to be there takes what there is
 * (it's often a change the game's Cargo event already counted); the next Cargo event checks it.
 * @param {Cargo} cargo
 * @param {'ship' | 'srv'} vessel
 */
function createHold(cargo, vessel) {
  const hold = () => (vessel === 'srv' ? cargo.srv : cargo);
  const changed = () => {
    hold().count = sumCounts(hold().inventory);
    if (vessel === 'ship') cargo.hasChangedSinceCargoEvent = true;
  };
  return {
    add({ type, name, count, isStolen = false, stolenCount = isStolen ? count : 0, missionId = null }) {
      const key = getCommodityKey(type);
      if (!key || !(count > 0)) return;
      const inventory = hold().inventory;
      let item = inventory.find((candidate) => candidate.key === key && candidate.missionId === (missionId ?? null));
      if (!item) {
        item = { key, name: name || getCommodityDisplayName(undefined, key), count: 0, stolen: 0, missionId: missionId ?? null };
        inventory.push(item);
      }
      item.count += count;
      item.stolen += stolenCount;
      changed();
    },
    remove({ type, count, isStolen = false, missionId = null }) {
      const key = getCommodityKey(type);
      if (!key || !(count > 0)) return;
      // The mission's own cargo first, then cargo of no mission, then any other.
      const rank = (item) => (missionId && item.missionId === missionId ? 0 : item.missionId === null ? 1 : 2);
      const items = hold().inventory.filter((item) => item.key === key).sort((first, second) => rank(first) - rank(second));
      let remaining = count;
      for (const item of items) {
        const taken = Math.min(item.count, remaining);
        item.count -= taken;
        item.stolen = isStolen ? Math.max(0, item.stolen - taken) : Math.min(item.stolen, item.count);
        remaining -= taken;
        if (remaining === 0) break;
      }
      hold().inventory = hold().inventory.filter((item) => item.count > 0);
      changed();
    },
  };
}

/** An item of a Cargo event's or Cargo.json's Inventory. */
function toCargoItem(item) {
  const key = getCommodityKey(item.Name);
  return {
    key,
    name: item.Name_Localised || getCommodityDisplayName(undefined, key),
    count: item.Count,
    stolen: item.Stolen ?? 0,
    missionId: item.MissionID ?? null,
  };
}

function sumCounts(items) {
  return items.reduce((total, item) => total + item.count, 0);
}

/**
 * The cargo as shown: Cargo.json's list when it belongs to the latest Cargo event, else the
 * tracked one. Cargo.json is only ever read. The SRV's hold (srv) is always the tracked one:
 * Cargo.json is the ship's.
 * @param {Cargo | null} cargo
 * @returns {Promise<{ count: number, inventory: CargoItem[], isExact: boolean, srv: Cargo['srv'] } | null>}
 */
export async function getShownCargo(cargo) {
  if (!cargo) return null;
  const srv = cargo.srv ?? createEmptyCargo().srv;
  const shown = { count: cargo.count, inventory: cargo.inventory, isExact: cargo.isExact, srv };
  const lastShipCargo = cargo.lastShipCargo;
  if (cargo.isExact || cargo.hasChangedSinceCargoEvent || !lastShipCargo?.directory) return shown;
  let cargoFile;
  try {
    cargoFile = JSON.parse(await readFile(path.join(lastShipCargo.directory, CARGO_FILE_NAME), 'utf8'));
  } catch {
    return shown; // not there, or being written
  }
  const isSameEvent = cargoFile?.timestamp === lastShipCargo.timestamp && cargoFile.Vessel === 'Ship'
    && cargoFile.Count === lastShipCargo.count && Array.isArray(cargoFile.Inventory);
  if (!isSameEvent) return shown;
  return { count: cargoFile.Count, inventory: cargoFile.Inventory.filter((item) => item.Name && item.Count > 0).map(toCargoItem), isExact: true, srv };
}
