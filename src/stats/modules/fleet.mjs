import { gzipSync } from 'node:zlib';
import { Router } from 'express';
import { appVersion } from '../../cli.mjs';
import { defineStatModule } from '../define-stat-module.mjs';
import { DOCKING_EVENTS, getDockedLocation, trackDockingState } from '../docking-state.mjs';
import { createModuleDescriber, getCurrentModuleName, isCosmeticSlot, tidySlot } from '../../game-data/modules.mjs';
import { cleanLocalised, getItemClass, normalizeItem, tidyBlueprint, tidyName } from '../../game-data/names.mjs';
import { getModificationName, getSuitName } from '../../game-data/on-foot.mjs';
import { getShipTypeName, isOwnShip, VEHICLE_NAMES } from '../../game-data/ships.mjs';
import { getCommanderIdFilter, requireCommanderId } from '../query-helpers.mjs';
import { getEffectiveLocation } from './carriers.mjs';

/**
 * Each commander's ships, on-foot suits and weapons, suit loadouts and the SRVs and fighters
 * they've used.
 *
 * - A ship's full loadout (modules, engineering, values) is the last Loadout logged while flying
 *   it, so ships not flown since the journals began only have what StoredShips says (type, name,
 *   value and where it is).
 * - StoredShips (at a shipyard) lists every ship but the one being flown, so a ship missing from it
 *   has been sold or lost.
 * - The game can give a sold ship's ID to the next ship bought; the sold ship's record then moves to
 *   a negative archive ID so both are kept. A fleet wiped and given back (the Odyssey upgrade did
 *   this) comes back under new IDs: each ship's record follows it to its new ID (see loseFleet).
 * - When a ship was bought is only logged at the time (ShipyardNew), so ships bought before the
 *   journals began have no purchase date.
 * - Each ship's jumps, distance and time flown are counted on its record, so they follow it when its
 *   ID changes. Only from the journals: the game's Statistics totals aren't split by ship. Jumps are
 *   the ones Travel counts as the commander's own (FSDJump, not in a taxi or crewing). Time flown is
 *   time logged in with the ship as theirs (its SRVs included), not on foot, in a taxi or crewing,
 *   up to the last event logged before leaving the game.
 * - There's no full list of suits and weapons in the journal: they're built from purchases, sales,
 *   upgrades and suit loadouts. Statistics gives how many of each are owned, to compare.
 * - Module and ship names come from the localised names the game logs (when modules are bought,
 *   stored and so on), falling back to the internal names tidied up.
 * - Each ship's last Loadout event is also kept as logged, for exporting to EDSY, Coriolis and SLEF.
 * - A ship's value is from whichever is newer: its loadout (hull + modules) or the shipyard listing.
 * - Stored modules are the latest StoredModules listing (logged at outfitting), with modules stored,
 *   taken out, sold and sent for since then applied to it. Listed modules and ships name the market
 *   they're at; one on a carrier is shown where the carrier is now, if that's known and newer. The listing doesn't
 *   say whether a module is pre-engineered; that's remembered when one goes from a ship into storage
 *   (so not for modules bought straight into storage, nor stored before the journals began).
 * - Vehicles are listed one per type, with the loadouts used and launches by the commander and for
 *   crew. Fighter launches mostly don't say which fighter; it's worked out from the loadout.
 */
export default defineStatModule({
  name: 'fleet',
  title: 'Fleet',
  description: 'Ships with their loadouts, suits, weapons, suit loadouts and vehicles.',
  // 15: localised names start each word with a capital ("FSD destabiliser"), and no hot flag (4.5
  // stopped logging it; docs/decisions.md). 16: purchase dates. 17: jumps, distance and time flown per ship.
  version: 17,
  events: [
    'LoadGame', 'Loadout', 'FSDJump', 'Shutdown', 'Embark', 'Disembark', 'JoinACrew', 'QuitACrew', 'EndCrewSession', 'StoredShips', 'ShipyardSwap', 'ShipyardNew', 'ShipyardBuy', 'ShipyardSell', 'ShipyardTransfer',
    'SellShipOnRebuy', 'SetUserShipName', 'ModuleBuy', 'ModuleSell', 'ModuleSellRemote', 'ModuleStore', 'ModuleRetrieve',
    'ModuleBuyAndStore', 'MassModuleStore', 'StoredModules', 'FetchRemoteModule', 'BuySuit', 'SellSuit', 'UpgradeSuit', 'BuyWeapon', 'SellWeapon',
    'UpgradeWeapon', 'SuitLoadout', 'CreateSuitLoadout', 'DeleteSuitLoadout', 'RenameSuitLoadout', 'LaunchSRV', 'DockSRV', 'LaunchFighter',
    'RestockVehicle', 'Statistics', ...DOCKING_EVENTS,
  ],
  ownedObjects: [
    { type: 'table', name: 'fleet_ships' },
    { type: 'table', name: 'fleet_current_ship' },
    { type: 'table', name: 'fleet_item_names' },
    { type: 'table', name: 'fleet_suits' },
    { type: 'table', name: 'fleet_weapons' },
    { type: 'table', name: 'fleet_suit_loadouts' },
    { type: 'table', name: 'fleet_vehicles' },
    { type: 'table', name: 'fleet_owned_counts' },
    { type: 'table', name: 'fleet_stored_modules' },
  ],
  schemaSql: `
    CREATE TABLE IF NOT EXISTS fleet_ships (
      commander_id    INTEGER NOT NULL REFERENCES commanders(id),
      ship_id         INTEGER NOT NULL,
      ship_type       TEXT,
      ship_name       TEXT,
      ship_ident      TEXT,
      hull_value      INTEGER,
      modules_value   INTEGER,
      stored_value    INTEGER,       -- the value StoredShips gives (hull and modules)
      rebuy           INTEGER,
      hull_health     REAL,
      max_jump_range  REAL,
      cargo_capacity  INTEGER,
      fuel_capacity   REAL,
      unladen_mass    REAL,
      modules         TEXT,          -- JSON, from the last Loadout
      raw_loadout     TEXT,          -- the last Loadout event as logged, for export
      loadout_at      TEXT,
      star_system     TEXT,
      station_name    TEXT,
      market_id       INTEGER,       -- the station's or carrier's, to name it and follow a carrier
      in_transit      INTEGER NOT NULL DEFAULT 0,
      location_at     TEXT,
      last_flown_at   TEXT,          -- when the commander last left it (or boarded it, for the ship being flown)
      first_seen_at   TEXT,
      purchased_at    TEXT,          -- from ShipyardNew; NULL when bought before the journals began
      took_id_after   TEXT,          -- took over another ship's ID with no purchase logged: when that ship was last listed
      lost_in_reset   INTEGER NOT NULL DEFAULT 0,  -- gone when the fleet was wiped (see loseFleet), until given back
      renumbered_at   TEXT,          -- given back under a new ID after a fleet wipe
      jump_count      INTEGER NOT NULL DEFAULT 0,
      jump_distance   REAL NOT NULL DEFAULT 0,     -- light years
      seconds_flown   INTEGER NOT NULL DEFAULT 0,
      sold_at        TEXT,          -- sold or lost; NULL while owned
      PRIMARY KEY (commander_id, ship_id)
    );
    CREATE TABLE IF NOT EXISTS fleet_current_ship (
      commander_id  INTEGER PRIMARY KEY REFERENCES commanders(id),
      ship_id       INTEGER
    );
    -- Localised names the game has logged for internal item names (ships and modules).
    CREATE TABLE IF NOT EXISTS fleet_item_names (
      item  TEXT PRIMARY KEY,
      name  TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS fleet_suits (
      commander_id  INTEGER NOT NULL REFERENCES commanders(id),
      suit_id       INTEGER NOT NULL,
      item          TEXT,
      class         INTEGER,
      mods          TEXT NOT NULL DEFAULT '[]',
      price         INTEGER,
      acquired_at   TEXT,
      sold_at       TEXT,
      PRIMARY KEY (commander_id, suit_id)
    );
    CREATE TABLE IF NOT EXISTS fleet_weapons (
      commander_id  INTEGER NOT NULL REFERENCES commanders(id),
      weapon_id     INTEGER NOT NULL,
      item          TEXT,
      name          TEXT,
      class         INTEGER,
      mods          TEXT NOT NULL DEFAULT '[]',
      price         INTEGER,
      acquired_at   TEXT,
      sold_at       TEXT,
      PRIMARY KEY (commander_id, weapon_id)
    );
    CREATE TABLE IF NOT EXISTS fleet_suit_loadouts (
      commander_id  INTEGER NOT NULL REFERENCES commanders(id),
      loadout_id    INTEGER NOT NULL,
      name          TEXT,
      suit_id       INTEGER,
      modules       TEXT NOT NULL DEFAULT '[]',
      updated_at    TEXT,
      PRIMARY KEY (commander_id, loadout_id)
    );
    CREATE TABLE IF NOT EXISTS fleet_vehicles (
      commander_id  INTEGER NOT NULL REFERENCES commanders(id),
      kind          TEXT NOT NULL,   -- srv | fighter
      type          TEXT NOT NULL,
      name          TEXT,
      loadout       TEXT NOT NULL DEFAULT '',
      use_count     INTEGER NOT NULL DEFAULT 0,   -- launched by the commander
      crew_use_count INTEGER NOT NULL DEFAULT 0,  -- launched for crew to fly
      last_used_at  TEXT,
      PRIMARY KEY (commander_id, kind, type, loadout)
    );
    -- The latest StoredModules listing per commander (JSON list of modules), with the storage
    -- changes logged since applied to it (changed_at: the latest of those).
    CREATE TABLE IF NOT EXISTS fleet_stored_modules (
      commander_id  INTEGER PRIMARY KEY REFERENCES commanders(id),
      modules       TEXT NOT NULL,
      updated_at    TEXT,
      changed_at    TEXT
    );
    CREATE TABLE IF NOT EXISTS fleet_owned_counts (
      commander_id  INTEGER PRIMARY KEY REFERENCES commanders(id),
      ships         INTEGER,
      suits         INTEGER,
      weapons       INTEGER,
      updated_at    TEXT
    );
  `,

  createProcessor(database) {
    const ensureShip = database.prepare(`
      INSERT INTO fleet_ships (commander_id, ship_id, ship_type, first_seen_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (commander_id, ship_id) DO UPDATE SET ship_type = COALESCE(excluded.ship_type, ship_type)
    `);
    const updateLoadout = database.prepare(`
      UPDATE fleet_ships SET ship_name = ?, ship_ident = ?, hull_value = ?, modules_value = ?, rebuy = ?, hull_health = ?,
        max_jump_range = ?, cargo_capacity = ?, fuel_capacity = ?, unladen_mass = ?, modules = ?, raw_loadout = ?, loadout_at = ?, sold_at = NULL,
        lost_in_reset = 0
      WHERE commander_id = ? AND ship_id = ?
    `);
    const updateStored = database.prepare(`
      UPDATE fleet_ships SET ship_name = COALESCE(?, ship_name), stored_value = ?, star_system = ?, station_name = ?, market_id = ?,
        in_transit = ?, location_at = ?, sold_at = NULL, lost_in_reset = 0
      WHERE commander_id = ? AND ship_id = ?
    `);
    const updateLocation = database.prepare(`
      UPDATE fleet_ships SET star_system = ?, station_name = ?, market_id = ?, in_transit = ?, location_at = ? WHERE commander_id = ? AND ship_id = ?
    `);
    const updateShipName = database.prepare('UPDATE fleet_ships SET ship_name = ?, ship_ident = ? WHERE commander_id = ? AND ship_id = ?');
    const markPurchased = database.prepare('UPDATE fleet_ships SET purchased_at = ? WHERE commander_id = ? AND ship_id = ?');
    const addJump = database.prepare('UPDATE fleet_ships SET jump_count = jump_count + 1, jump_distance = jump_distance + ? WHERE commander_id = ? AND ship_id = ?');
    const addTimeFlown = database.prepare('UPDATE fleet_ships SET seconds_flown = seconds_flown + ? WHERE commander_id = ? AND ship_id = ?');
    const markSold = database.prepare('UPDATE fleet_ships SET sold_at = ? WHERE commander_id = ? AND ship_id = ? AND sold_at IS NULL');
    // The game gives a sold ship's ID to the next ship bought. The old ship's record moves to an
    // archive ID (negative, so it never clashes with a game ID) and stays as sold or lost.
    const selectShipExists = database.prepare('SELECT 1 FROM fleet_ships WHERE commander_id = ? AND ship_id = ?');
    const selectShipType = database.prepare('SELECT ship_type, sold_at FROM fleet_ships WHERE commander_id = ? AND ship_id = ?');
    const markTookId = database.prepare('UPDATE fleet_ships SET took_id_after = ? WHERE commander_id = ? AND ship_id = ?');
    const selectLowestArchiveId = database.prepare('SELECT MIN(ship_id) AS id FROM fleet_ships WHERE commander_id = ? AND ship_id < 0');
    const archiveShip = database.prepare('UPDATE fleet_ships SET ship_id = ?, sold_at = COALESCE(sold_at, ?) WHERE commander_id = ? AND ship_id = ?');
    /** @returns {number | null} the archive ID the ship's record moved to */
    const retireReusedShipId = (commanderId, shipId, timestamp) => {
      if (!Number.isInteger(shipId) || !selectShipExists.get(commanderId, shipId)) return null;
      const archiveId = Math.min(0, selectLowestArchiveId.get(commanderId)?.id ?? 0) - 1;
      archiveShip.run(archiveId, timestamp, commanderId, shipId);
      return archiveId;
    };

    /*
     * A fleet wiped and given back renumbered. Upgrading to Odyssey had a bug that did this: on the
     * first Odyssey login the commander was in a free Sidewinder and the shipyard listed nothing;
     * Frontier gave the ships back later, under new IDs. The ships lost are kept (as lost_in_reset)
     * and, as each one turns up under an ID without being bought, its record moves to that ID.
     */
    const selectStoredShipCount = database.prepare(`
      SELECT COUNT(*) AS count FROM fleet_ships WHERE commander_id = ? AND sold_at IS NULL AND ship_id >= 0 AND ship_id IS NOT ?
    `);
    const markFleetLost = database.prepare(`
      UPDATE fleet_ships SET sold_at = ?, lost_in_reset = 1 WHERE commander_id = ? AND sold_at IS NULL AND ship_id >= 0 AND ship_id IS NOT ?
    `);
    const markLostInReset = database.prepare('UPDATE fleet_ships SET lost_in_reset = 1 WHERE commander_id = ? AND ship_id = ?');
    const selectLostShips = database.prepare(`
      SELECT ship_id, ship_name, stored_value FROM fleet_ships WHERE commander_id = ? AND lost_in_reset = 1 AND ship_type = ?
    `);
    const moveShipRecord = database.prepare(`
      UPDATE fleet_ships SET ship_id = ?, sold_at = NULL, lost_in_reset = 0, renumbered_at = ? WHERE commander_id = ? AND ship_id = ?
    `);
    /**
     * The lost ship given back under shipId, if there's one to match: the one of its type with its
     * name, or the only one of its type, or the one of its type with its value.
     * @returns {boolean} whether a lost ship's record moved to shipId
     */
    const restoreLostShip = (commanderId, shipId, type, { name, value }, timestamp) => {
      const candidates = selectLostShips.all(commanderId, type);
      const pickOnly = (matches) => (matches.length === 1 ? matches[0] : null);
      const match = (name ? pickOnly(candidates.filter((candidate) => candidate.ship_name === name)) : null)
        ?? pickOnly(candidates)
        ?? (value ? pickOnly(candidates.filter((candidate) => candidate.stored_value === value)) : null);
      if (!match) return false;
      moveShipRecord.run(shipId, timestamp, commanderId, match.ship_id);
      return true;
    };
    const markUnlistedSold = database.prepare(`
      UPDATE fleet_ships SET sold_at = ? WHERE commander_id = ? AND sold_at IS NULL
        AND ship_id NOT IN (SELECT value FROM json_each(?))
    `);
    const setCurrentShip = database.prepare(`
      INSERT INTO fleet_current_ship (commander_id, ship_id) VALUES (?, ?)
      ON CONFLICT (commander_id) DO UPDATE SET ship_id = excluded.ship_id
    `);
    const selectCurrentShip = database.prepare('SELECT ship_id FROM fleet_current_ship WHERE commander_id = ?');
    const markFlown = database.prepare(`
      UPDATE fleet_ships SET last_flown_at = ?1 WHERE commander_id = ?2 AND ship_id = ?3 AND (last_flown_at IS NULL OR last_flown_at < ?1)
    `);
    const upsertName = database.prepare(`
      INSERT INTO fleet_item_names (item, name) VALUES (?, ?) ON CONFLICT (item) DO UPDATE SET name = excluded.name
    `);
    const upsertSuit = database.prepare(`
      INSERT INTO fleet_suits (commander_id, suit_id, item, class, mods, price, acquired_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (commander_id, suit_id) DO UPDATE SET item = excluded.item, class = excluded.class, mods = excluded.mods,
        price = COALESCE(excluded.price, price), acquired_at = COALESCE(acquired_at, excluded.acquired_at), sold_at = NULL
    `);
    const sellSuit = database.prepare('UPDATE fleet_suits SET sold_at = ? WHERE commander_id = ? AND suit_id = ?');
    const upgradeSuit = database.prepare('UPDATE fleet_suits SET class = ? WHERE commander_id = ? AND suit_id = ?');
    const upsertWeapon = database.prepare(`
      INSERT INTO fleet_weapons (commander_id, weapon_id, item, name, class, mods, price, acquired_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (commander_id, weapon_id) DO UPDATE SET item = excluded.item, name = COALESCE(excluded.name, name),
        class = excluded.class, mods = excluded.mods, price = COALESCE(excluded.price, price),
        acquired_at = COALESCE(acquired_at, excluded.acquired_at), sold_at = NULL
    `);
    const sellWeapon = database.prepare('UPDATE fleet_weapons SET sold_at = ? WHERE commander_id = ? AND weapon_id = ?');
    const upgradeWeapon = database.prepare('UPDATE fleet_weapons SET class = ? WHERE commander_id = ? AND weapon_id = ?');
    const upsertSuitLoadout = database.prepare(`
      INSERT INTO fleet_suit_loadouts (commander_id, loadout_id, name, suit_id, modules, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (commander_id, loadout_id) DO UPDATE SET name = excluded.name, suit_id = excluded.suit_id,
        modules = excluded.modules, updated_at = excluded.updated_at
    `);
    const deleteSuitLoadout = database.prepare('DELETE FROM fleet_suit_loadouts WHERE commander_id = ? AND loadout_id = ?');
    const renameSuitLoadout = database.prepare('UPDATE fleet_suit_loadouts SET name = ? WHERE commander_id = ? AND loadout_id = ?');
    const useVehicle = database.prepare(`
      INSERT INTO fleet_vehicles (commander_id, kind, type, name, loadout, use_count, crew_use_count, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (commander_id, kind, type, loadout) DO UPDATE SET name = COALESCE(excluded.name, name),
        use_count = use_count + excluded.use_count, crew_use_count = crew_use_count + excluded.crew_use_count,
        last_used_at = excluded.last_used_at
    `);
    // A launch: by the commander, or for crew to fly (PlayerControlled false).
    const launchVehicle = (commanderId, kind, type, name, loadout, data, timestamp) => {
      const isCrew = data.PlayerControlled === false;
      useVehicle.run(commanderId, kind, type, name, loadout, isCrew ? 0 : 1, isCrew ? 1 : 0, timestamp);
    };
    const selectCurrentShipId = database.prepare('SELECT ship_id FROM fleet_current_ship WHERE commander_id = ?');
    /**
     * Most LaunchFighter events don't say what was launched, only its loadout ("four") and ID, and
     * the Nomad is launched with one too. Restocks, SRV events and the odd launch do name it. So
     * vehicles are matched by their ID first, then by the loadout on the ship (a loadout two types
     * share on one ship stays unknown rather than guessed). A launch still unknown is settled when
     * the vehicle docks as an SRV with the same ID.
     */
    const fighterTypeKey = (commanderId, loadout) => `${selectCurrentShipId.get(commanderId)?.ship_id ?? ''}|${loadout}`;
    const learnVehicle = (commanderId, { kind, type, id, loadout }, moduleState) => {
      if (!type || type === 'fighter') return;
      if (Number.isInteger(id)) {
        const vehiclesById = moduleState.get(VEHICLES_BY_ID_STATE_KEY) ?? {};
        if (vehiclesById[id]?.type !== type) moduleState.set(VEHICLES_BY_ID_STATE_KEY, { ...vehiclesById, [id]: { kind, type } });
      }
      if (kind !== 'fighter' || !loadout) return;
      const typesByLoadout = moduleState.get(FIGHTER_TYPES_STATE_KEY) ?? {};
      const key = fighterTypeKey(commanderId, loadout);
      const types = typesByLoadout[key] ?? [];
      if (types.includes(type)) return;
      typesByLoadout[key] = [...types, type];
      moduleState.set(FIGHTER_TYPES_STATE_KEY, typesByLoadout);
    };
    /** @returns {{ kind: 'fighter' | 'srv', type: string } | null} */
    const findLaunchedVehicle = (commanderId, id, loadout, moduleState) => {
      const byId = Number.isInteger(id) ? (moduleState.get(VEHICLES_BY_ID_STATE_KEY) ?? {})[id] : null;
      if (byId) return byId;
      const types = (moduleState.get(FIGHTER_TYPES_STATE_KEY) ?? {})[fighterTypeKey(commanderId, loadout)] ?? [];
      return types.length === 1 ? { kind: 'fighter', type: types[0] } : null;
    };
    const upsertStoredModules = database.prepare(`
      INSERT INTO fleet_stored_modules (commander_id, modules, updated_at, changed_at) VALUES (?, ?, ?, NULL)
      ON CONFLICT (commander_id) DO UPDATE SET modules = excluded.modules, updated_at = excluded.updated_at, changed_at = NULL
    `);
    const updateOwnedCounts = database.prepare(`
      INSERT INTO fleet_owned_counts (commander_id, ships, suits, weapons, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (commander_id) DO UPDATE SET ships = excluded.ships, suits = excluded.suits, weapons = excluded.weapons, updated_at = excluded.updated_at
    `);

    const rememberName = (item, localisedName) => {
      const key = normalizeItem(item);
      const name = cleanLocalised(localisedName);
      if (key && name) upsertName.run(key, name);
    };

    // Storage listings don't say whether a module is pre-engineered (no EngineerID), so it's
    // remembered when one leaves a ship for storage, from that ship's last loadout.
    const selectShipModulesForStorage = database.prepare('SELECT modules FROM fleet_ships WHERE commander_id = ? AND ship_id = ?');
    const notePreEngineeredStored = (commanderId, shipId, slot, moduleState) => {
      const shipRow = selectShipModulesForStorage.get(commanderId, shipId);
      const module = shipRow?.modules ? JSON.parse(shipRow.modules).find((candidate) => candidate.slot === slot) : null;
      if (!module?.engineering?.isPreEngineered) return;
      const signature = storedSignature(module.item, module.engineering.blueprint, module.engineering.level);
      moduleState.set(PRE_ENGINEERED_STORED_STATE_KEY, [...(moduleState.get(PRE_ENGINEERED_STORED_STATE_KEY) ?? []), signature]);
    };
    const takePreEngineeredStored = (signature, moduleState) => {
      const stored = [...(moduleState.get(PRE_ENGINEERED_STORED_STATE_KEY) ?? [])];
      const index = signature ? stored.indexOf(signature) : -1;
      if (index < 0) return false;
      stored.splice(index, 1);
      moduleState.set(PRE_ENGINEERED_STORED_STATE_KEY, stored);
      return true;
    };

    // Storage changes logged after the last StoredModules listing are applied to it, so it stays
    // right until the next outfitting visit lists storage again and replaces it.
    const selectStoredModuleList = database.prepare('SELECT modules FROM fleet_stored_modules WHERE commander_id = ?');
    const updateStoredModuleList = database.prepare('UPDATE fleet_stored_modules SET modules = ?, changed_at = ? WHERE commander_id = ?');
    const changeStoredModules = (commanderId, timestamp, change) => {
      const listing = selectStoredModuleList.get(commanderId);
      // Before the first listing the rest of storage isn't known, so there's nothing to change.
      if (!listing) return;
      const items = change(JSON.parse(listing.modules));
      if (items) updateStoredModuleList.run(JSON.stringify(items), timestamp, commanderId);
    };
    const addStoredModule = (commanderId, timestamp, moduleState, storedModule) => changeStoredModules(commanderId, timestamp, (items) => {
      const docked = getDockedLocation(moduleState, storedModule.marketId);
      return [...items, {
        item: normalizeItem(storedModule.item),
        name: cleanLocalised(storedModule.localisedName),
        // The game numbers the slot; the next listing gives it.
        storageSlot: null,
        marketId: storedModule.marketId ?? docked?.marketId ?? null,
        starSystem: docked?.starSystem ?? null,
        value: storedModule.value ?? null,
        inTransit: false,
        blueprint: storedModule.blueprint ?? null,
        level: storedModule.level ?? null,
        isPreEngineered: Boolean(storedModule.isPreEngineered),
        changedAt: timestamp,
      }];
    });
    /** A module leaving a ship's slot for storage: what the event doesn't say comes from the ship's last loadout. */
    const storeFromShip = (commanderId, timestamp, moduleState, { shipId, slot, item, ...storedModule }) => {
      const shipRow = selectShipModulesForStorage.get(commanderId, shipId);
      const shipModule = shipRow?.modules ? JSON.parse(shipRow.modules).find((candidate) => candidate.slot === slot) : null;
      const fromShip = shipModule?.item === normalizeItem(item) ? shipModule : null;
      addStoredModule(commanderId, timestamp, moduleState, {
        item,
        ...storedModule,
        blueprint: storedModule.blueprint ?? fromShip?.engineering?.blueprint,
        level: storedModule.level ?? fromShip?.engineering?.level,
        isPreEngineered: fromShip?.engineering?.isPreEngineered,
        value: fromShip?.value,
      });
    };
    /** Changes the stored module in a storage slot, if it's the module the event names. */
    const changeStorageSlot = (commanderId, timestamp, storageSlot, item, change) => changeStoredModules(commanderId, timestamp, (items) => {
      const index = items.findIndex((candidate) => candidate.storageSlot === storageSlot && candidate.item === normalizeItem(item));
      if (!Number.isInteger(storageSlot) || index < 0) return null;
      const changed = change(items[index]);
      return changed ? items.with(index, { ...changed, changedAt: timestamp }) : items.toSpliced(index, 1);
    });

    /**
     * Adds the time since the last event to the current ship, if the commander was in it, and keeps
     * the clock for the next one. Every event this module reads moves the clock on, so time between
     * them (a long fight with nothing logged here, say) still counts; only the time after the last
     * event before leaving the game without a Shutdown (to the menu, or a crash) is lost.
     */
    const keepFlightClock = (commanderId, event, timestamp, data, moduleState) => {
      const clock = moduleState.get(FLIGHT_CLOCK_STATE_KEY);
      if (clock?.isInShip && event !== 'LoadGame') {
        const seconds = Math.round((Date.parse(timestamp) - Date.parse(clock.lastAt)) / 1000);
        const currentShipId = selectCurrentShip.get(commanderId)?.ship_id;
        if (seconds > 0 && Number.isInteger(currentShipId)) addTimeFlown.run(seconds, commanderId, currentShipId);
      }
      // A new session starts at login; before the first one seen, whether they're in a ship isn't known.
      if (event === 'LoadGame') {
        const shipKey = normalizeItem(data.Ship);
        moduleState.set(FLIGHT_CLOCK_STATE_KEY, { lastAt: timestamp, isInShip: isOwnShip(data.Ship, data.ShipID) || Boolean(VEHICLE_NAMES[shipKey]) });
        return;
      }
      if (!clock) return;
      if (event === 'Shutdown') {
        moduleState.set(FLIGHT_CLOCK_STATE_KEY, null);
        return;
      }
      const isInShip = {
        // Into their ship or its SRV; a taxi or someone else's ship (crewing) isn't theirs.
        Embark: data.Taxi !== true && data.Multicrew !== true,
        Disembark: false,
        JoinACrew: false,
        // Back in their own ship (QuitACrew), or ending the crew they were captain of (EndCrewSession).
        QuitACrew: true,
        EndCrewSession: true,
      }[event] ?? clock.isInShip;
      moduleState.set(FLIGHT_CLOCK_STATE_KEY, { lastAt: timestamp, isInShip });
    };

    return ({ commanderId, event, timestamp, data }, moduleState) => {
      keepFlightClock(commanderId, event, timestamp, data, moduleState);
      // The same jumps Travel counts as the commander's own.
      if (event === 'FSDJump' && data.Taxi !== true && data.Multicrew !== true) {
        const currentShipId = selectCurrentShip.get(commanderId)?.ship_id;
        if (Number.isInteger(currentShipId)) addJump.run(data.JumpDist ?? 0, commanderId, currentShipId);
      }
      if (trackDockingState(event, data, moduleState)) return;
      /**
       * Makes sure there's a record for the ship. identity ({ name, value }, as far as the event says)
       * matches a ship lost in a fleet wipe; isPurchase: the ship was just bought, so it isn't one.
       */
      const touchShip = (shipId, shipType = null, { identity = {}, isPurchase = false } = {}) => {
        if (!Number.isInteger(shipId)) return;
        const type = shipType ? normalizeItem(shipType) : null;
        // A ship's type never changes, so another type under its ID is another ship: the ID was given
        // out again without a purchase logged (a wiped fleet given back renumbered, say).
        const known = type ? selectShipType.get(commanderId, shipId) : null;
        const isAnotherShip = Boolean(known?.ship_type) && known.ship_type !== type;
        if (isAnotherShip) retireReusedShipId(commanderId, shipId, timestamp);
        const isNewHere = type && (!known || isAnotherShip);
        if (isNewHere && !isPurchase && restoreLostShip(commanderId, shipId, type, identity, timestamp)) return;
        ensureShip.run(commanderId, shipId, type, timestamp);
        if (isAnotherShip) markTookId.run(known.sold_at ?? timestamp, commanderId, shipId);
      };
      // Boarding a ship marks it flown now, and the ship left behind as flown until now.
      const becomeCurrent = (shipId, shipType, { isBoardedHere = false } = {}) => {
        touchShip(shipId, shipType);
        if (!Number.isInteger(shipId)) return;
        const previousShipId = selectCurrentShip.get(commanderId)?.ship_id;
        // In another ship without having swapped to it (or bought it): the journals don't say how.
        // Normally that's play the journals here didn't see; in a fleet wipe, it's the free Sidewinder.
        if (isBoardedHere) moduleState.set(UNEXPLAINED_BOARDING_STATE_KEY, null);
        else if (Number.isInteger(previousShipId) && previousShipId !== shipId) moduleState.set(UNEXPLAINED_BOARDING_STATE_KEY, { shipId, at: timestamp });
        if (Number.isInteger(previousShipId) && previousShipId !== shipId) markFlown.run(timestamp, commanderId, previousShipId);
        markFlown.run(timestamp, commanderId, shipId);
        setCurrentShip.run(commanderId, shipId);
      };
      /**
       * The fleet's been wiped: every stored ship is lost (until given back). If the commander was
       * put in another ship without swapping to it, that's the free one handed out in the wipe, under
       * the ID of a ship of theirs, so that ship's record is set aside as lost too.
       */
      const loseFleet = (currentShipId) => {
        markFleetLost.run(timestamp, commanderId, currentShipId);
        const boarding = moduleState.get(UNEXPLAINED_BOARDING_STATE_KEY);
        if (!boarding || boarding.shipId !== currentShipId) return;
        const shipType = selectShipType.get(commanderId, currentShipId)?.ship_type ?? null;
        const archiveId = retireReusedShipId(commanderId, currentShipId, boarding.at);
        if (archiveId !== null) markLostInReset.run(commanderId, archiveId);
        ensureShip.run(commanderId, currentShipId, shipType, boarding.at);
        markTookId.run(boarding.at, commanderId, currentShipId);
        markFlown.run(timestamp, commanderId, currentShipId);
      };
      // A ship left at the station the commander is docked at.
      const storeHere = (shipId, shipType) => {
        if (!Number.isInteger(shipId)) return;
        touchShip(shipId, shipType);
        const docked = getDockedLocation(moduleState);
        updateLocation.run(docked?.starSystem ?? null, docked?.stationName ?? null, docked?.marketId ?? null, 0, timestamp, commanderId, shipId);
      };

      switch (event) {
        case 'LoadGame':
          rememberName(data.Ship, data.Ship_Localised);
          // Logged in on foot, in an SRV or on a transport: that's not a ship of theirs, and the
          // ship they came in stays their current one.
          if (!isOwnShip(data.Ship, data.ShipID)) return;
          becomeCurrent(data.ShipID, data.Ship);
          if (data.ShipName !== undefined) updateShipName.run(data.ShipName.trim() || null, data.ShipIdent?.trim() || null, commanderId, data.ShipID);
          return;

        case 'Loadout':
          becomeCurrent(data.ShipID, data.Ship);
          updateLoadout.run(
            data.ShipName?.trim() || null, data.ShipIdent?.trim() || null, data.HullValue ?? null, data.ModulesValue ?? null,
            data.Rebuy ?? null, data.HullHealth ?? null, data.MaxJumpRange ?? null, data.CargoCapacity ?? null,
            data.FuelCapacity?.Main ?? null, data.UnladenMass ?? null, JSON.stringify((data.Modules ?? []).map(summarizeModule)),
            JSON.stringify(data), timestamp, commanderId, data.ShipID,
          );
          return;

        case 'StoredShips': {
          const listedIds = [];
          const currentShipId = selectCurrentShip.get(commanderId)?.ship_id ?? null;
          // Nothing listed, though there were ships stored and none was sold: the fleet's been wiped.
          const isListEmpty = (data.ShipsHere ?? []).length === 0 && (data.ShipsRemote ?? []).length === 0;
          if (isListEmpty && selectStoredShipCount.get(commanderId, currentShipId).count > 0) loseFleet(currentShipId);
          const store = (ship, isHere) => {
            if (!Number.isInteger(ship.ShipID)) return;
            rememberName(ship.ShipType, ship.ShipType_Localised);
            touchShip(ship.ShipID, ship.ShipType, { identity: { name: ship.Name?.trim() || null, value: ship.Value ?? null } });
            listedIds.push(ship.ShipID);
            updateStored.run(
              ship.Name?.trim() || null, ship.Value ?? null,
              isHere ? data.StarSystem ?? null : ship.StarSystem ?? null, isHere ? data.StationName ?? null : null,
              (isHere ? data.MarketID : ship.ShipMarketID) ?? null, ship.InTransit ? 1 : 0, timestamp, commanderId, ship.ShipID,
            );
          };
          for (const ship of data.ShipsHere ?? []) store(ship, true);
          for (const ship of data.ShipsRemote ?? []) store(ship, false);
          if (Number.isInteger(currentShipId)) listedIds.push(currentShipId);
          markUnlistedSold.run(timestamp, commanderId, JSON.stringify(listedIds));
          // A wipe's empty listing comes straight after the login that put the commander in the free ship.
          moduleState.set(UNEXPLAINED_BOARDING_STATE_KEY, null);
          return;
        }

        case 'ShipyardSwap':
          rememberName(data.ShipType, data.ShipType_Localised);
          if (Number.isInteger(data.SellShipID)) markSold.run(timestamp, commanderId, data.SellShipID);
          storeHere(data.StoreShipID, data.StoreOldShip);
          becomeCurrent(data.ShipID, data.ShipType, { isBoardedHere: true });
          return;

        case 'ShipyardNew':
          rememberName(data.ShipType, data.ShipType_Localised);
          // A brand-new ship: anything already recorded under its ID was an earlier ship, since sold.
          retireReusedShipId(commanderId, data.NewShipID, timestamp);
          touchShip(data.NewShipID, data.ShipType, { isPurchase: true });
          becomeCurrent(data.NewShipID, data.ShipType, { isBoardedHere: true });
          // The only record of when a ship was bought: nothing later (StoredShips, Loadout) says.
          if (Number.isInteger(data.NewShipID)) markPurchased.run(timestamp, commanderId, data.NewShipID);
          return;

        case 'ShipyardBuy':
          rememberName(data.ShipType, data.ShipType_Localised);
          if (Number.isInteger(data.SellShipID)) markSold.run(timestamp, commanderId, data.SellShipID);
          storeHere(data.StoreShipID, data.StoreOldShip);
          return;

        case 'ShipyardSell':
          rememberName(data.ShipType, data.ShipType_Localised);
          markSold.run(timestamp, commanderId, data.SellShipID);
          return;

        case 'SellShipOnRebuy':
          markSold.run(timestamp, commanderId, data.SellShipId ?? data.SellShipID);
          return;

        case 'ShipyardTransfer': {
          rememberName(data.ShipType, data.ShipType_Localised);
          touchShip(data.ShipID, data.ShipType);
          const docked = getDockedLocation(moduleState);
          updateLocation.run(docked?.starSystem ?? null, docked?.stationName ?? null, docked?.marketId ?? data.MarketID ?? null, 1, timestamp, commanderId, data.ShipID);
          return;
        }

        case 'SetUserShipName':
          touchShip(data.ShipID, data.Ship);
          updateShipName.run(data.UserShipName?.trim() || null, data.UserShipId?.trim() || null, commanderId, data.ShipID);
          return;

        case 'ModuleBuy':
          rememberName(data.BuyItem, data.BuyItem_Localised);
          rememberName(data.SellItem, data.SellItem_Localised);
          rememberName(data.StoredItem, data.StoredItem_Localised);
          // Buying can send the module that was in the slot to storage.
          if (data.StoredItem) {
            notePreEngineeredStored(commanderId, data.ShipID, data.Slot, moduleState);
            storeFromShip(commanderId, timestamp, moduleState, { shipId: data.ShipID, slot: data.Slot, item: data.StoredItem, localisedName: data.StoredItem_Localised, marketId: data.MarketID });
          }
          return;
        case 'ModuleSell':
          rememberName(data.SellItem, data.SellItem_Localised);
          return;
        case 'ModuleSellRemote':
          rememberName(data.SellItem, data.SellItem_Localised);
          changeStorageSlot(commanderId, timestamp, data.StorageSlot, data.SellItem, () => null);
          return;
        case 'ModuleStore':
          rememberName(data.StoredItem, data.StoredItem_Localised);
          rememberName(data.ReplacementItem, data.ReplacementItem_Localised);
          notePreEngineeredStored(commanderId, data.ShipID, data.Slot, moduleState);
          storeFromShip(commanderId, timestamp, moduleState, {
            shipId: data.ShipID, slot: data.Slot, item: data.StoredItem, localisedName: data.StoredItem_Localised, marketId: data.MarketID,
            blueprint: data.EngineerModifications, level: data.Level,
          });
          return;
        case 'MassModuleStore':
          for (const item of data.Items ?? []) {
            rememberName(item.Name, item.Name_Localised);
            notePreEngineeredStored(commanderId, data.ShipID, item.Slot, moduleState);
            storeFromShip(commanderId, timestamp, moduleState, {
              shipId: data.ShipID, slot: item.Slot, item: item.Name, localisedName: item.Name_Localised, marketId: data.MarketID,
              blueprint: item.EngineerModifications, level: item.Level,
            });
          }
          return;
        case 'ModuleRetrieve': {
          rememberName(data.RetrievedItem, data.RetrievedItem_Localised);
          rememberName(data.SwapOutItem, data.SwapOutItem_Localised);
          // The module taken out goes onto the ship (its next Loadout shows it); the one it replaces goes to storage.
          const wasPreEngineered = takePreEngineeredStored(storedSignature(data.RetrievedItem, data.EngineerModifications, data.Level), moduleState);
          // The event doesn't give the storage slot. Modules here with the same name and engineering
          // look the same in the list (but for being marked pre-engineered, which is matched too),
          // so whichever is taken off it, the list reads the same.
          changeStoredModules(commanderId, timestamp, (items) => {
            const isRetrieved = (candidate) => !candidate.inTransit && candidate.marketId === data.MarketID
              && candidate.item === normalizeItem(data.RetrievedItem)
              && (candidate.blueprint ?? null) === (data.EngineerModifications ?? null) && (candidate.level ?? null) === (data.Level ?? null);
            const exactIndex = items.findIndex((candidate) => isRetrieved(candidate) && Boolean(candidate.isPreEngineered) === wasPreEngineered);
            const index = exactIndex >= 0 ? exactIndex : items.findIndex(isRetrieved);
            return index < 0 ? null : items.toSpliced(index, 1);
          });
          if (data.SwapOutItem) {
            notePreEngineeredStored(commanderId, data.ShipID, data.Slot, moduleState);
            storeFromShip(commanderId, timestamp, moduleState, { shipId: data.ShipID, slot: data.Slot, item: data.SwapOutItem, localisedName: data.SwapOutItem_Localised, marketId: data.MarketID });
          }
          return;
        }
        case 'ModuleBuyAndStore':
          rememberName(data.BuyItem, data.BuyItem_Localised);
          addStoredModule(commanderId, timestamp, moduleState, { item: data.BuyItem, localisedName: data.BuyItem_Localised, marketId: data.MarketID, value: data.BuyPrice });
          return;
        case 'FetchRemoteModule': {
          rememberName(data.StoredItem, data.StoredItem_Localised);
          // Sent to where the commander is docked, arriving after the transfer time (longer the further it comes).
          const docked = getDockedLocation(moduleState);
          const arrivesAt = Number.isFinite(data.TransferTime) ? new Date(Date.parse(timestamp) + data.TransferTime * 1000).toISOString() : null;
          changeStorageSlot(commanderId, timestamp, data.StorageSlot, data.StoredItem, (storedModule) => ({
            ...storedModule, inTransit: true, marketId: docked?.marketId ?? null, starSystem: docked?.starSystem ?? null, arrivesAt,
          }));
          return;
        }
        case 'StoredModules': {
          for (const item of data.Items ?? []) rememberName(item.Name, item.Name_Localised);
          // Match the listing against the pre-engineered modules seen going into storage. Ones no
          // longer listed (sold from storage, say) are forgotten.
          const unmatched = [...(moduleState.get(PRE_ENGINEERED_STORED_STATE_KEY) ?? [])];
          const matched = [];
          // The listing doesn't say where a module in transit is going, or when it arrives: that's
          // kept from the transfer, while the module's still on its way.
          const previousItems = JSON.parse(selectStoredModuleList.get(commanderId)?.modules ?? '[]');
          const findTransfer = (item) => (item.InTransit
            ? previousItems.find((previous) => previous.inTransit && previous.arrivesAt && previous.storageSlot === item.StorageSlot && previous.item === normalizeItem(item.Name))
            : null);
          const items = (data.Items ?? []).map((item) => {
            const signature = storedSignature(item.Name, item.EngineerModifications, item.Level);
            const matchIndex = signature ? unmatched.indexOf(signature) : -1;
            if (matchIndex >= 0) matched.push(...unmatched.splice(matchIndex, 1));
            const transfer = findTransfer(item);
            return {
              item: normalizeItem(item.Name),
              name: cleanLocalised(item.Name_Localised),
              storageSlot: item.StorageSlot ?? null,
              marketId: item.MarketID ?? transfer?.marketId ?? null,
              starSystem: item.StarSystem ?? transfer?.starSystem ?? null,
              arrivesAt: transfer?.arrivesAt ?? null,
              value: item.BuyPrice ?? null,
              inTransit: Boolean(item.InTransit),
              blueprint: item.EngineerModifications ?? null,
              level: item.Level ?? null,
              isPreEngineered: matchIndex >= 0,
            };
          });
          moduleState.set(PRE_ENGINEERED_STORED_STATE_KEY, matched);
          upsertStoredModules.run(commanderId, JSON.stringify(items), timestamp);
          return;
        }

        case 'BuySuit':
          upsertSuit.run(commanderId, data.SuitID, normalizeItem(data.Name), getItemClass(data.Name) ?? 1, JSON.stringify(data.SuitMods ?? []), data.Price ?? null, timestamp);
          return;
        case 'SellSuit':
          sellSuit.run(timestamp, commanderId, data.SuitID);
          return;
        case 'UpgradeSuit':
          if (Number.isInteger(data.Class)) upgradeSuit.run(data.Class, commanderId, data.SuitID);
          return;
        case 'BuyWeapon':
          upsertWeapon.run(commanderId, data.SuitModuleID, normalizeItem(data.Name), cleanLocalised(data.Name_Localised), data.Class ?? null, JSON.stringify(data.WeaponMods ?? []), data.Price ?? null, timestamp);
          return;
        case 'SellWeapon':
          sellWeapon.run(timestamp, commanderId, data.SuitModuleID);
          return;
        case 'UpgradeWeapon':
          if (Number.isInteger(data.Class)) upgradeWeapon.run(data.Class, commanderId, data.SuitModuleID);
          return;

        case 'SuitLoadout':
        case 'CreateSuitLoadout':
          if (Number.isInteger(data.SuitID)) {
            upsertSuit.run(commanderId, data.SuitID, normalizeItem(data.SuitName), getItemClass(data.SuitName) ?? 1, JSON.stringify(data.SuitMods ?? []), null, timestamp);
          }
          for (const weapon of data.Modules ?? []) {
            if (!Number.isInteger(weapon.SuitModuleID)) continue;
            upsertWeapon.run(commanderId, weapon.SuitModuleID, normalizeItem(weapon.ModuleName), cleanLocalised(weapon.ModuleName_Localised), weapon.Class ?? null, JSON.stringify(weapon.WeaponMods ?? []), null, timestamp);
          }
          if (Number.isInteger(data.LoadoutID)) {
            const modules = (data.Modules ?? []).map((weapon) => ({ slot: weapon.SlotName, weaponId: weapon.SuitModuleID }));
            upsertSuitLoadout.run(commanderId, data.LoadoutID, data.LoadoutName ?? null, data.SuitID ?? null, JSON.stringify(modules), timestamp);
          }
          return;
        case 'DeleteSuitLoadout':
          deleteSuitLoadout.run(commanderId, data.LoadoutID);
          return;
        case 'RenameSuitLoadout':
          renameSuitLoadout.run(data.LoadoutName ?? null, commanderId, data.LoadoutID);
          return;

        case 'LaunchSRV':
          if (data.SRVType) {
            learnVehicle(commanderId, { kind: 'srv', type: normalizeItem(data.SRVType), id: data.ID }, moduleState);
            launchVehicle(commanderId, 'srv', normalizeItem(data.SRVType), cleanLocalised(data.SRVType_Localised), data.Loadout ?? '', data, timestamp);
          }
          return;
        case 'LaunchFighter': {
          // When the game names the type, it's under an empty key ("": "independent_fighter", "_Localised": "Taipan").
          const loadout = data.Loadout ?? '';
          const loggedType = normalizeItem(data.Type ?? data['']);
          learnVehicle(commanderId, { kind: 'fighter', type: loggedType, id: data.ID, loadout }, moduleState);
          const vehicle = loggedType ? { kind: 'fighter', type: loggedType } : findLaunchedVehicle(commanderId, data.ID, loadout, moduleState);
          launchVehicle(commanderId, vehicle?.kind ?? 'fighter', vehicle?.type ?? 'fighter', cleanLocalised(data.Type_Localised ?? data._Localised), loadout, data, timestamp);
          moduleState.set(UNKNOWN_LAUNCH_STATE_KEY, vehicle ? null : { id: data.ID ?? null, loadout, isCrew: data.PlayerControlled === false });
          return;
        }
        case 'DockSRV': {
          const type = normalizeItem(data.SRVType);
          learnVehicle(commanderId, { kind: 'srv', type, id: data.ID }, moduleState);
          // The launch that didn't say what it was (the Nomad's, typically) was this SRV.
          const unknownLaunch = moduleState.get(UNKNOWN_LAUNCH_STATE_KEY);
          if (type && unknownLaunch && Number.isInteger(data.ID) && unknownLaunch.id === data.ID) {
            const [ownLaunches, crewLaunches] = unknownLaunch.isCrew ? [0, 1] : [1, 0];
            useVehicle.run(commanderId, 'fighter', 'fighter', null, unknownLaunch.loadout, -ownLaunches, -crewLaunches, timestamp);
            useVehicle.run(commanderId, 'srv', type, cleanLocalised(data.SRVType_Localised), unknownLaunch.loadout, ownLaunches, crewLaunches, timestamp);
            moduleState.set(UNKNOWN_LAUNCH_STATE_KEY, null);
          }
          return;
        }
        case 'RestockVehicle':
          if (data.Type) {
            const kind = /fighter/i.test(data.Type) ? 'fighter' : 'srv';
            learnVehicle(commanderId, { kind, type: normalizeItem(data.Type), id: data.ID, loadout: data.Loadout ?? '' }, moduleState);
            useVehicle.run(commanderId, kind, normalizeItem(data.Type), cleanLocalised(data.Type_Localised), data.Loadout ?? '', 0, 0, timestamp);
          }
          return;

        case 'Statistics':
          updateOwnedCounts.run(commanderId, data.Bank_Account?.Owned_Ship_Count ?? null, data.Bank_Account?.Suits_Owned ?? null, data.Bank_Account?.Weapons_Owned ?? null, timestamp);
          return;
      }
    };
  },

  createRouter(database) {
    const router = Router();
    const selectNames = database.prepare('SELECT item, name FROM fleet_item_names');
    const selectRawLoadout = database.prepare('SELECT ship_type, ship_name, raw_loadout FROM fleet_ships WHERE commander_id = ? AND ship_id = ?');
    const selectShips = database.prepare(`
      SELECT fleet_ships.*, fleet_current_ship.ship_id IS NOT NULL AS is_current, commanders.last_seen AS commander_last_seen
      FROM fleet_ships LEFT JOIN fleet_current_ship
        ON fleet_current_ship.commander_id = fleet_ships.commander_id AND fleet_current_ship.ship_id = fleet_ships.ship_id
      JOIN commanders ON commanders.id = fleet_ships.commander_id
      WHERE fleet_ships.commander_id = ? ORDER BY fleet_ships.sold_at IS NOT NULL, is_current DESC, fleet_ships.ship_id
    `);
    const selectSuits = database.prepare('SELECT * FROM fleet_suits WHERE commander_id = ? ORDER BY sold_at IS NOT NULL, acquired_at');
    const selectWeapons = database.prepare('SELECT * FROM fleet_weapons WHERE commander_id = ? ORDER BY sold_at IS NOT NULL, acquired_at');
    const selectSuitLoadouts = database.prepare('SELECT * FROM fleet_suit_loadouts WHERE commander_id = ? ORDER BY loadout_id');
    const selectVehicles = database.prepare('SELECT * FROM fleet_vehicles WHERE commander_id = ? ORDER BY kind, last_used_at DESC');
    const selectOwnedCounts = database.prepare('SELECT * FROM fleet_owned_counts WHERE commander_id = ?');
    const selectStoredModules = database.prepare('SELECT modules, updated_at, changed_at FROM fleet_stored_modules WHERE commander_id = ?');
    const selectStorageMarket = database.prepare('SELECT display_name, is_carrier FROM market_directory WHERE market_id = ?');
    const selectCarrierLocation = database.prepare('SELECT star_system, body, location_updated_at, pending_jump FROM carriers WHERE carrier_id = ?');
    /**
     * Where a ship or stored module is: the station or carrier (by name, when it's been seen) and its
     * system. A carrier may have jumped since, so where it is now is used when that's newer than knownAt.
     */
    const describeMarketLocation = ({ marketId, starSystem, stationName }, knownAt) => {
      const market = Number.isSafeInteger(marketId) ? selectStorageMarket.get(marketId) : null;
      let currentSystem = starSystem ?? null;
      if (market?.is_carrier) {
        const carrierRow = selectCarrierLocation.get(marketId);
        const carrierLocation = carrierRow ? getEffectiveLocation({ ...carrierRow, pending_jump: JSON.parse(carrierRow.pending_jump ?? 'null') }) : null;
        if (carrierLocation?.starSystem && (!currentSystem || String(carrierLocation.since ?? '') > (knownAt ?? ''))) currentSystem = carrierLocation.starSystem;
      }
      return { stationName: market?.display_name ?? stationName ?? null, isCarrier: Boolean(market?.is_carrier), starSystem: currentSystem };
    };

    const selectShipModules = database.prepare('SELECT modules FROM fleet_ships WHERE commander_id = ? AND ship_id = ?');
    /** A ship's last loadout with display names, cosmetic slots left out; null when it hasn't been flown. */
    const describeLoadout = (modulesJson, describeModule) => (modulesJson
      ? JSON.parse(modulesJson).filter((module) => !isCosmeticSlot(module.slot)).map(describeModule)
      : null);

    // GET /api/stats/fleet?commander=<id>
    // Ships (without their loadouts: see /ship), stored modules, suits, weapons, suit loadouts and vehicles.
    router.get('/', (request, response) => {
      const commanderId = requireCommanderId(request, response);
      if (commanderId === null) return;
      const names = new Map(selectNames.all().map((row) => [row.item, row.name]));
      const describeModule = createModuleDescriber(names);
      const ships = selectShips.all(commanderId).map((row) => {
        const modules = describeLoadout(row.modules, describeModule);
        const value = getShipValue(row);
        return {
          shipId: row.ship_id,
          shipType: row.ship_type,
          shipTypeName: names.get(row.ship_type) ?? getShipTypeName(row.ship_type),
          name: row.ship_name,
          ident: row.ship_ident,
          isCurrent: Boolean(row.is_current),
          isSold: Boolean(row.sold_at),
          soldAt: row.sold_at,
          value,
          hullValue: row.hull_value,
          modulesValue: row.modules_value,
          rebuy: row.rebuy,
          hullHealth: row.hull_health,
          maxJumpRange: row.max_jump_range,
          cargoCapacity: row.cargo_capacity,
          fuelCapacity: row.fuel_capacity,
          unladenMass: row.unladen_mass,
          loadoutAt: row.loadout_at,
          // The ship being flown was in use up to the commander's latest journal entry.
          lastFlownAt: row.is_current ? latest(row.last_flown_at, row.commander_last_seen) : row.last_flown_at,
          location: {
            ...describeMarketLocation({ marketId: row.market_id, starSystem: row.star_system, stationName: row.station_name }, row.location_at),
            isInTransit: Boolean(row.in_transit),
            at: row.location_at,
          },
          firstSeenAt: row.first_seen_at,
          purchasedAt: row.purchased_at,
          tookIdAfter: row.took_id_after,
          renumberedAt: row.renumbered_at,
          jumpCount: row.jump_count,
          jumpDistance: row.jump_distance,
          secondsFlown: row.seconds_flown,
          hasLoadout: modules !== null,
          engineeredCount: modules?.filter((module) => module.engineering).length ?? 0,
          preEngineeredCount: modules?.filter((module) => module.engineering?.isPreEngineered).length ?? 0,
          // Only used here, for the hangars; the loadout itself is fetched per ship.
          modules,
        };
      });
      addPurchaseWindows(ships);
      const weapons = selectWeapons.all(commanderId).map((row) => ({
        weaponId: row.weapon_id,
        name: row.name ?? tidyName(row.item),
        class: row.class,
        mods: JSON.parse(row.mods).map(getModificationName),
        price: row.price,
        acquiredAt: row.acquired_at,
        isSold: Boolean(row.sold_at),
        soldAt: row.sold_at,
      }));
      const weaponsById = new Map(weapons.map((weapon) => [weapon.weaponId, weapon]));
      const suits = selectSuits.all(commanderId).map((row) => ({
        suitId: row.suit_id,
        name: getSuitName(row.item),
        class: row.class,
        mods: JSON.parse(row.mods).map(getModificationName),
        price: row.price,
        acquiredAt: row.acquired_at,
        isSold: Boolean(row.sold_at),
        soldAt: row.sold_at,
      }));
      const suitsById = new Map(suits.map((suit) => [suit.suitId, suit]));
      const suitLoadouts = selectSuitLoadouts.all(commanderId).map((row) => ({
        loadoutId: row.loadout_id,
        name: row.name,
        suit: suitsById.get(row.suit_id) ?? null,
        weapons: JSON.parse(row.modules).map((slot) => ({ slot: tidySlot(slot.slot), weapon: weaponsById.get(slot.weaponId) ?? null })),
        updatedAt: row.updated_at,
      }));
      const vehicles = summarizeVehicles(selectVehicles.all(commanderId));
      const hangars = ships.filter((ship) => !ship.isSold).flatMap((ship) => (ship.modules ?? [])
        .filter((module) => /fighterbay|buggybay/.test(module.item))
        .map((module) => ({ shipId: ship.shipId, shipName: ship.name, shipTypeName: ship.shipTypeName, module: module.name, rating: module.rating })));
      const ownedCounts = selectOwnedCounts.get(commanderId) ?? null;
      const storedModulesRow = selectStoredModules.get(commanderId);
      const storedModules = {
        items: storedModulesRow ? JSON.parse(storedModulesRow.modules).map((storedModule) => {
          const described = describeModule({ item: storedModule.item });
          // A transfer that's had its time has arrived, whether or not storage has been listed since.
          const hasArrived = Boolean(storedModule.arrivesAt) && Date.parse(storedModule.arrivesAt) <= Date.now();
          return {
            name: getCurrentModuleName(storedModule.item, storedModule.name) ?? described.name,
            rating: described.rating,
            ...describeMarketLocation(storedModule, storedModule.changedAt ?? storedModulesRow.updated_at),
            value: storedModule.value,
            inTransit: storedModule.inTransit && !hasArrived,
            arrivesAt: storedModule.arrivesAt ?? null,
            changedAt: storedModule.changedAt ?? null,
            engineering: storedModule.blueprint
              ? { blueprintName: tidyBlueprint(storedModule.blueprint), level: storedModule.level, isPreEngineered: Boolean(storedModule.isPreEngineered) }
              : null,
          };
        }) : [],
        updatedAt: storedModulesRow?.updated_at ?? null,
        changedAt: storedModulesRow?.changed_at ?? null,
      };
      response.json({ ships: ships.map(({ modules, ...ship }) => ship), suits, weapons, suitLoadouts, vehicles, hangars, ownedCounts, storedModules });
    });

    // GET /api/stats/fleet/ship?commander=<id>&ship=<ship id> -> { shipId, modules }
    // One ship's loadout: each module with its name, rating, slot and engineering.
    router.get('/ship', (request, response) => {
      const commanderId = requireCommanderId(request, response);
      if (commanderId === null) return;
      const shipId = Number(request.query.ship);
      const row = Number.isInteger(shipId) ? selectShipModules.get(commanderId, shipId) : null;
      if (!row) {
        response.status(404).json({ error: 'Ship not found' });
        return;
      }
      const describeModule = createModuleDescriber(new Map(selectNames.all().map((nameRow) => [nameRow.item, nameRow.name])));
      response.json({ shipId, modules: describeLoadout(row.modules, describeModule) });
    });

    // GET /api/stats/fleet/export?commander=<id>&ship=<ship id>
    // A ship's last loadout as EDSY and Coriolis import links and as SLEF (Ship Loadout Exchange
    // Format). The links carry the journal's Loadout event the way EDMarketConnector sends it:
    // compact JSON with sorted keys, gzipped, URL-safe base64 with "=" written as %3D.
    router.get('/export', (request, response) => {
      const commanderId = getCommanderIdFilter(request.query);
      const shipId = Number(request.query.ship);
      const row = commanderId === null || !Number.isInteger(shipId) ? null : selectRawLoadout.get(commanderId, shipId);
      if (!row?.raw_loadout) {
        response.status(404).json({ error: 'No loadout recorded for this ship' });
        return;
      }
      const loadout = JSON.parse(row.raw_loadout);
      const encoded = gzipSync(Buffer.from(stableStringify(loadout), 'utf8')).toString('base64url');
      // Buffer's base64url leaves out the padding; EDSY and Coriolis expect it (as %3D).
      const padded = encoded + '%3D'.repeat((4 - (encoded.length % 4)) % 4);
      response.json({
        fileName: `${[row.ship_name, getShipTypeName(row.ship_type)].filter(Boolean).join(' ')}`.replace(/[^\w -]+/g, '').trim() || 'ship',
        edsyUrl: `https://edsy.org/#/I=${padded}`,
        coriolisUrl: `https://coriolis.io/import?data=${padded}`,
        slef: [{ header: { appName: 'ED Journal Tool', appVersion }, data: loadout }],
      });
    });

    return router;
  },
});

/**
 * Fleet totals per commander for the commander overview: ships owned, their value, stored modules
 * and the ship being flown. Keyed by commander id.
 */
export function getFleetSummaries(database) {
  const summaries = new Map();
  const shipRows = database.prepare(`
    SELECT fleet_ships.*, fleet_current_ship.ship_id IS NOT NULL AS is_current, fleet_item_names.name AS localised_type
    FROM fleet_ships
    LEFT JOIN fleet_current_ship ON fleet_current_ship.commander_id = fleet_ships.commander_id AND fleet_current_ship.ship_id = fleet_ships.ship_id
    LEFT JOIN fleet_item_names ON fleet_item_names.item = fleet_ships.ship_type
    WHERE fleet_ships.sold_at IS NULL
  `).all();
  for (const row of shipRows) {
    const summary = summaries.get(row.commander_id) ?? { shipCount: 0, fleetValue: 0, storedModuleCount: 0, currentShip: null };
    summary.shipCount += 1;
    summary.fleetValue += getShipValue(row) ?? 0;
    if (row.is_current) {
      summary.currentShip = {
        shipId: row.ship_id,
        shipTypeName: row.localised_type ?? getShipTypeName(row.ship_type),
        name: row.ship_name,
        ident: row.ship_ident,
        cargoCapacity: row.cargo_capacity,
        loadoutAt: row.loadout_at,
      };
    }
    summaries.set(row.commander_id, summary);
  }
  for (const row of database.prepare('SELECT commander_id, json_array_length(modules) AS count FROM fleet_stored_modules').all()) {
    const summary = summaries.get(row.commander_id) ?? { shipCount: 0, fleetValue: 0, storedModuleCount: 0, currentShip: null };
    summary.storedModuleCount = row.count;
    summaries.set(row.commander_id, summary);
  }
  return summaries;
}

/**
 * When a ship bought before the journals (or bought where they weren't kept) was bought, narrowed
 * down from its ID: sets purchasedAfter and purchasedBefore on owned ships with no purchase date, and
 * purchaseSortKey on every ship (purchase order, for sorting).
 *
 * A new ship's ID is one more than the highest ID in use (ships and SRVs share the numbers, so some
 * are skipped), so a ship's ID only goes back to a sold one's when that was the highest. So of two
 * ships owned now, the one with the lower ID was bought first. (From the journals: in about forty
 * purchases IDs never went down and gaps were never filled; the two reused IDs were each the highest
 * when sold. No ship that wasn't the highest has been seen sold and its ID then given out, so if a
 * window ever contradicts a known date, none is given.) Sold ships are left out: a ship bought after
 * one was sold can have a lower ID.
 *
 * A wiped fleet given back comes back renumbered, out of purchase order, so ships given back (their
 * records carried over: see loseFleet) aren't placed by their ID. A ship that took over another's ID
 * without being bought is only known to have got it between that ship's last listing and its own first.
 */
function addPurchaseWindows(ships) {
  const ownedShips = ships
    .filter((ship) => !ship.isSold && ship.shipId >= 0)
    .sort((first, second) => first.shipId - second.shipId);
  for (const ship of ownedShips) {
    if (ship.purchasedAt) continue;
    if (ship.tookIdAfter) {
      ship.purchasedAfter = ship.tookIdAfter;
      ship.purchasedBefore = ship.firstSeenAt;
    } else if (ship.renumberedAt) {
      ship.purchasedAfter = null;
      ship.purchasedBefore = ship.firstSeenAt;
    }
  }
  const numberedShips = ownedShips.filter((ship) => !ship.renumberedAt && !ship.tookIdAfter);
  let latestEarlierPurchase = null;
  for (const [index, ship] of numberedShips.entries()) {
    if (ship.purchasedAt) {
      latestEarlierPurchase = ship.purchasedAt;
      continue;
    }
    const laterPurchases = numberedShips.slice(index + 1).map((laterShip) => laterShip.purchasedAt).filter(Boolean);
    const before = [ship.firstSeenAt, ...laterPurchases].filter(Boolean).sort()[0] ?? null;
    const isConsistent = !latestEarlierPurchase || !before || latestEarlierPurchase <= before;
    ship.purchasedAfter = isConsistent ? latestEarlierPurchase : null;
    ship.purchasedBefore = isConsistent ? before : null;
  }
  // Owned ships in ID order, each placed after the latest known purchase before it; sold ships by
  // their own date (or when first seen). The ID breaks ties, keeping the order among undated ships.
  for (const ship of ships) {
    const time = ship.purchasedAt ?? (ship.isSold ? ship.firstSeenAt : ship.purchasedAfter) ?? '';
    ship.purchaseSortKey = `${time}|${String(Math.max(ship.shipId, 0)).padStart(6, '0')}`;
  }
}

/** The later of two ISO timestamps, either of which may be missing. */
function latest(first, second) {
  if (!first || !second) return first ?? second ?? null;
  return first > second ? first : second;
}

/** A ship's value: its loadout's (hull + modules) or the shipyard listing's, whichever is newer. */
function getShipValue(row) {
  const loadoutValue = row.hull_value !== null && row.hull_value !== undefined ? row.hull_value + (row.modules_value ?? 0) : null;
  if (loadoutValue === null) return row.stored_value ?? null;
  if (row.stored_value === null || row.stored_value === undefined) return loadoutValue;
  return (row.loadout_at ?? '') >= (row.location_at ?? '') ? loadoutValue : row.stored_value;
}

/** JSON with object keys sorted at every level and no spaces, like Python's json.dumps(sort_keys=True). */
function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Modules bought already engineered (such as the SCO frame shift drives sold pre-engineered with
 * Increased Range) carry EngineerID 399999 and no engineer's name. Experimental effects added to
 * them later through the Remote Workshop keep it that way.
 */
const NO_ENGINEER_ID = 399999;
function isPreEngineered(engineering) {
  return engineering.EngineerID === NO_ENGINEER_ID && !engineering.Engineer;
}

/** Pre-engineered modules put into storage and not yet taken back out, as storedSignature()s. */
/**
 * One entry per vehicle type, from the rows per type and loadout. Fighter launches from before
 * their type was learned (stored as "fighter") join the one fighter type known to use that loadout;
 * the rest stay as "Fighter".
 */
function summarizeVehicles(rows) {
  const fighterTypesByLoadout = new Map();
  for (const row of rows) {
    if (row.kind !== 'fighter' || row.type === 'fighter' || !row.loadout) continue;
    fighterTypesByLoadout.set(row.loadout, new Set([...(fighterTypesByLoadout.get(row.loadout) ?? []), row.type]));
  }
  const vehicles = new Map();
  for (const row of rows) {
    // Emptied when its launches turned out to be an SRV's.
    if (row.type === 'fighter' && row.use_count === 0 && row.crew_use_count === 0) continue;
    const candidates = row.type === 'fighter' ? [...(fighterTypesByLoadout.get(row.loadout) ?? [])] : [];
    const type = candidates.length === 1 ? candidates[0] : row.type;
    const key = `${row.kind}|${type}`;
    if (!vehicles.has(key)) {
      vehicles.set(key, {
        kind: row.kind,
        name: null,
        type,
        loadouts: new Set(),
        useCount: 0,
        crewUseCount: 0,
        lastUsedAt: null,
      });
    }
    const vehicle = vehicles.get(key);
    vehicle.name ??= type === row.type ? row.name : null;
    if (row.loadout) vehicle.loadouts.add(row.loadout);
    vehicle.useCount += row.use_count;
    vehicle.crewUseCount += row.crew_use_count;
    if (!vehicle.lastUsedAt || (row.last_used_at && row.last_used_at > vehicle.lastUsedAt)) vehicle.lastUsedAt = row.last_used_at;
  }
  return [...vehicles.values()]
    .map(({ type, loadouts, ...vehicle }) => ({
      ...vehicle,
      name: vehicle.name ?? VEHICLE_NAMES[type] ?? (type === 'fighter' ? 'Fighter' : tidyName(type)),
      loadouts: [...loadouts].sort(),
    }))
    .sort((first, second) => first.kind.localeCompare(second.kind) || (second.lastUsedAt ?? '').localeCompare(first.lastUsedAt ?? ''));
}

const PRE_ENGINEERED_STORED_STATE_KEY = 'preEngineeredStored';
// Fighter types seen with each ship's loadouts: { "<ship id>|<loadout>": ["independent_fighter"] }.
const FIGHTER_TYPES_STATE_KEY = 'fighterTypesByLoadout';
// Vehicles by the ID the game gives each: { "36": { kind: "srv", type: "lander01" } }.
const VEHICLES_BY_ID_STATE_KEY = 'vehiclesById';
// The ship the commander was last put in without swapping to it or buying it: { shipId, at }, or null.
const UNEXPLAINED_BOARDING_STATE_KEY = 'unexplainedBoarding';
/** { lastAt, isInShip } through a game session (from LoadGame to Shutdown), for time flown. */
const FLIGHT_CLOCK_STATE_KEY = 'flightClock';
// The latest launch that didn't say what was launched: { id, loadout, isCrew }, or null.
const UNKNOWN_LAUNCH_STATE_KEY = 'unknownLaunch';

/** What identifies an engineered module in storage: its item, blueprint and grade. */
function storedSignature(item, blueprint, level) {
  const key = normalizeItem(item);
  return key && blueprint ? `${key}|${blueprint}|${level ?? ''}` : null;
}

function summarizeModule(module) {
  const engineering = module.Engineering;
  return {
    slot: module.Slot,
    item: normalizeItem(module.Item),
    on: module.On !== false,
    priority: module.Priority ?? null,
    health: module.Health ?? null,
    value: module.Value ?? null,
    ammo: module.AmmoInClip !== undefined ? { clip: module.AmmoInClip, hopper: module.AmmoInHopper ?? null } : null,
    engineering: engineering ? {
      engineer: engineering.Engineer ?? null,
      isPreEngineered: isPreEngineered(engineering),
      blueprint: engineering.BlueprintName ?? null,
      level: engineering.Level ?? null,
      quality: engineering.Quality ?? null,
      experimental: engineering.ExperimentalEffect_Localised ?? engineering.ExperimentalEffect ?? null,
      modifiers: (engineering.Modifiers ?? []).map((modifier) => ({
        label: modifier.Label,
        value: modifier.Value ?? modifier.ValueStr ?? null,
        originalValue: modifier.OriginalValue ?? null,
        lessIsGood: Boolean(modifier.LessIsGood),
      })),
    } : null,
  };
}

