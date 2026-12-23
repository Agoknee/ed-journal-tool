import { Router } from 'express';
import { runInTransaction } from '../../database/database.mjs';
import { readLatestCarrierHolds, readLatestCarrierSnapshots, readLatestFrontierCarrierDetails } from '../../journals/carrier-snapshots.mjs';
import { isSystemAddress } from '../../journals/journal-json.mjs';
import { getCommodityDisplayName, getCommodityKey } from '../commodity-names.mjs';
import { defineStatModule } from '../define-stat-module.mjs';
import {
  SqlFilter, addStandardFilters, getCommanderIdFilter, getOrderByClause, getPagination, parseJsonColumns, runPaginatedQuery,
} from '../query-helpers.mjs';

const CARRIER_RELATIONSHIPS = { FleetCarrier: 'owner', SquadronCarrier: 'squadron' };
const CARRIER_TYPE_LABELS = { FleetCarrier: 'FC', SquadronCarrier: 'SFC' };

/**
 * What Carrier History's search box matches in all three of its tables (jumps, bank transfers, trade
 * orders): the carrier and the commander. Each table adds its own (a jump's system, an order's commodity).
 */
const CARRIER_HISTORY_SEARCH_COLUMNS = ['carriers.name', 'carriers.callsign', 'directory.carrier_name', 'directory.callsign', 'commanders.name'];

/** Events that end a commander's squadron membership (and so their squadron carrier link). */
const SQUADRON_CHANGE_EVENTS = new Set(['JoinedSquadron', 'LeftSquadron', 'KickedFromSquadron', 'DisbandedSquadron']);
const CURRENT_SQUADRON_STATE_KEY = 'currentSquadron';

/** Journals don't log cooldowns: a jump starts a 4:50 cooldown when it departs, a cancelled jump 1 minute. */
const JUMP_COOLDOWN_MS = (4 * 60 + 50) * 1000;
const CANCELLED_JUMP_COOLDOWN_MS = 60 * 1000;

function addMilliseconds(timestamp, milliseconds) {
  return timestamp ? new Date(Date.parse(timestamp) + milliseconds).toISOString().replace('.000Z', 'Z') : null;
}

/**
 * Events that name a body along with its system address and body id. CarrierLocation only reports a
 * body id, so these let the carrier's body be shown by name.
 */
const BODY_NAME_EVENTS = [
  'Scan', 'FSSBodySignals', 'SAASignalsFound', 'Location', 'FSDJump', 'SupercruiseExit', 'ApproachBody',
  'Touchdown', 'Liftoff', 'Embark', 'Disembark', 'CarrierJump', 'CarrierJumpRequest',
];

/**
 * Fleet carriers (FC) and squadron fleet carriers (SFC) the commanders manage:
 * location, jumps, balances, services, trade orders and capacity.
 *
 * A commander can only be in one squadron, so only their current squadron's carrier is linked;
 * the link is dropped when they join, leave or are removed from a squadron.
 *
 * A fleet carrier is always owned by the commander managing it. A squadron carrier is only
 * considered owned when the commander's journals contain its CarrierBuy; otherwise it's a squadron link.
 */
export default defineStatModule({
  name: 'carriers',
  title: 'Carriers',
  description: 'Fleet carrier and squadron carrier details: location, jumps, finances, crew services and trade orders.',
  // 10: system_address columns without a type (addresses past 2^53 as text: journal-json.mjs).
  version: 10,
  // hauling: its record of the commanders' own cargo moves, added to the hold (buildCarrierHold), so
  // a transfer at the carrier refreshes the page. Hauling reads the carriers table in turn.
  dependsOn: ['markets', 'commanders', 'hauling'],
  events: [
    'CarrierStats', 'CarrierBuy', 'CarrierLocation', 'CarrierJumpRequest', 'CarrierJumpCancelled', 'CarrierJump',
    'CarrierFinance', 'CarrierBankTransfer', 'CarrierCrewServices', 'CarrierDepositFuel', 'CarrierNameChange',
    'CarrierDockingPermission', 'CarrierTradeOrder', 'CarrierDecommission', 'CarrierCancelDecommission',
    'SquadronStartup', ...SQUADRON_CHANGE_EVENTS, ...BODY_NAME_EVENTS,
    // Nothing is built from it here, but a carrier market opened saves a snapshot (carrier-snapshots.mjs)
    // that changes what's left on its orders, so the dashboard should refresh.
    'Market',
  ],
  ownedObjects: [
    { type: 'table', name: 'carriers' },
    { type: 'table', name: 'carrier_commanders' },
    { type: 'table', name: 'carrier_jump_history' },
    { type: 'table', name: 'carrier_transactions' },
    { type: 'table', name: 'carrier_order_history' },
    { type: 'table', name: 'carrier_body_names' },
  ],
  schemaSql: `
    CREATE TABLE IF NOT EXISTS carriers (
      carrier_id            INTEGER PRIMARY KEY,   -- the carrier's market id
      carrier_type          TEXT,                  -- FleetCarrier | SquadronCarrier
      callsign              TEXT,
      name                  TEXT,
      docking_access        TEXT,
      allow_notorious       INTEGER,
      fuel_level            INTEGER,
      jump_range_current    REAL,
      jump_range_max        REAL,
      space_usage           TEXT,
      finance               TEXT NOT NULL DEFAULT '{}',
      crew_services         TEXT NOT NULL DEFAULT '{}',
      ship_packs            TEXT,
      module_packs          TEXT,
      trade_orders          TEXT NOT NULL DEFAULT '{}',
      star_system           TEXT,
      system_address,                              -- no type: past 2^53 it's text (parseEntryForStats)
      body                  TEXT,
      body_id               INTEGER,
      location_updated_at   TEXT,
      pending_jump          TEXT,
      pending_decommission  INTEGER NOT NULL DEFAULT 0,
      decommission_time     TEXT,
      bought_at             TEXT,
      purchase_price        INTEGER,
      stats_updated_at      TEXT,
      cooldown_starts_at    TEXT,                  -- when the last requested jump departs/departed, or when it was cancelled
      cooldown_ends_at      TEXT,
      first_seen_at         TEXT,
      updated_at            TEXT
    );

    CREATE TABLE IF NOT EXISTS carrier_commanders (
      carrier_id     INTEGER NOT NULL,
      commander_id   INTEGER NOT NULL REFERENCES commanders(id),
      relationship   TEXT NOT NULL,   -- owner | squadron
      last_seen      TEXT,
      PRIMARY KEY (carrier_id, commander_id)
    );

    CREATE TABLE IF NOT EXISTS carrier_jump_history (
      id              INTEGER PRIMARY KEY,
      carrier_id      INTEGER NOT NULL,
      commander_id    INTEGER NOT NULL,
      timestamp       TEXT NOT NULL,
      jump_event      TEXT NOT NULL,   -- requested | cancelled | arrived
      star_system     TEXT,
      body            TEXT,
      departure_time  TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_carrier_jump_history_carrier ON carrier_jump_history(carrier_id, timestamp);

    CREATE TABLE IF NOT EXISTS carrier_transactions (
      id                INTEGER PRIMARY KEY,
      carrier_id        INTEGER NOT NULL,
      commander_id      INTEGER NOT NULL,
      timestamp         TEXT NOT NULL,
      transaction_type  TEXT NOT NULL,   -- deposit | withdraw
      amount            INTEGER NOT NULL,
      carrier_balance   INTEGER,
      player_balance    INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_carrier_transactions_carrier ON carrier_transactions(carrier_id, timestamp);

    -- Every trade order set, changed or cancelled (CarrierTradeOrder), with what a change replaced.
    CREATE TABLE IF NOT EXISTS carrier_order_history (
      id                   INTEGER PRIMARY KEY,
      carrier_id           INTEGER NOT NULL,
      commander_id         INTEGER NOT NULL,
      timestamp            TEXT NOT NULL,
      action               TEXT NOT NULL,   -- set | changed | cancelled (the order cancelled, as it was)
      commodity            TEXT,
      commodity_name       TEXT,
      order_type           TEXT,            -- buy | sell; NULL for a cancel of an order these journals never saw set
      quantity             INTEGER,
      price                INTEGER,
      is_black_market      INTEGER NOT NULL DEFAULT 0,
      previous_order_type  TEXT,            -- changed: the order it replaced
      previous_quantity    INTEGER,
      previous_price       INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_carrier_order_history_carrier ON carrier_order_history(carrier_id, timestamp);

    CREATE TABLE IF NOT EXISTS carrier_body_names (
      system_address  NOT NULL,        -- no type: past 2^53 it's text (parseEntryForStats)
      body_id         INTEGER NOT NULL,
      body_name       TEXT NOT NULL,
      PRIMARY KEY (system_address, body_id)
    );
  `,

  createProcessor(database) {
    const selectCarrier = database.prepare('SELECT * FROM carriers WHERE carrier_id = ?');
    const upsertBodyName = database.prepare(`
      INSERT INTO carrier_body_names (system_address, body_id, body_name) VALUES (?, ?, ?)
      ON CONFLICT (system_address, body_id) DO UPDATE SET body_name = excluded.body_name
    `);
    const insertCarrier = database.prepare('INSERT OR IGNORE INTO carriers (carrier_id, carrier_type, first_seen_at, updated_at) VALUES (?, ?, ?, ?)');
    const upsertCarrierCommander = database.prepare(`
      INSERT INTO carrier_commanders (carrier_id, commander_id, relationship, last_seen) VALUES (?, ?, ?, ?)
      ON CONFLICT (carrier_id, commander_id) DO UPDATE SET last_seen = excluded.last_seen,
        relationship = CASE WHEN carrier_commanders.relationship = 'owner' THEN 'owner' ELSE excluded.relationship END
    `);
    const deleteOtherSquadronLinks = database.prepare(`
      DELETE FROM carrier_commanders WHERE commander_id = ? AND relationship = 'squadron' AND carrier_id != ?
    `);
    const insertJumpHistory = database.prepare(`
      INSERT INTO carrier_jump_history (carrier_id, commander_id, timestamp, jump_event, star_system, body, departure_time)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const insertTransaction = database.prepare(`
      INSERT INTO carrier_transactions (carrier_id, commander_id, timestamp, transaction_type, amount, carrier_balance, player_balance)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const insertOrderHistory = database.prepare(`
      INSERT INTO carrier_order_history (carrier_id, commander_id, timestamp, action, commodity, commodity_name, order_type, quantity, price,
        is_black_market, previous_order_type, previous_quantity, previous_price)
      VALUES (:carrierId, :commanderId, :timestamp, :action, :commodity, :commodityName, :orderType, :quantity, :price,
        :isBlackMarket, :previousOrderType, :previousQuantity, :previousPrice)
    `);

    /** Updates the given columns of a carrier row. Column names come from this module only. */
    const updateStatementsBySql = new Map();
    const updateCarrier = (carrierId, timestamp, columnValues) => {
      const columnNames = Object.keys(columnValues);
      const setClause = [...columnNames.map((columnName) => `${columnName} = ?`), 'updated_at = ?'].join(', ');
      const updateSql = `UPDATE carriers SET ${setClause} WHERE carrier_id = ?`;
      if (!updateStatementsBySql.has(updateSql)) updateStatementsBySql.set(updateSql, database.prepare(updateSql));
      updateStatementsBySql.get(updateSql).run(...columnNames.map((columnName) => columnValues[columnName]), timestamp, carrierId);
    };

    /** Creates the carrier (if needed) and links the commander to it. Returns the carrier row. */
    const ensureCarrier = (carrierId, carrierType, commanderId, timestamp) => {
      const knownCarrierType = CARRIER_RELATIONSHIPS[carrierType] ? carrierType : null;
      insertCarrier.run(carrierId, knownCarrierType, timestamp, timestamp);
      const carrierRow = selectCarrier.get(carrierId);
      const effectiveCarrierType = knownCarrierType ?? carrierRow.carrier_type;
      if (knownCarrierType && !carrierRow.carrier_type) updateCarrier(carrierId, timestamp, { carrier_type: knownCarrierType });
      if (effectiveCarrierType) {
        const relationship = CARRIER_RELATIONSHIPS[effectiveCarrierType];
        // Only one squadron at a time, so a squadron carrier replaces any previous one.
        if (relationship === 'squadron') deleteOtherSquadronLinks.run(commanderId, carrierId);
        upsertCarrierCommander.run(carrierId, commanderId, relationship, timestamp);
      }
      return carrierRow;
    };

    /** Drops the commander's squadron carrier link when their squadron membership changes. */
    const handleSquadronEvent = (commanderId, event, data, moduleState) => {
      const squadronName = event === 'SquadronStartup' || event === 'JoinedSquadron' ? data.SquadronName ?? null : null;
      const previousSquadronName = moduleState.get(CURRENT_SQUADRON_STATE_KEY) ?? null;
      const hasChangedSquadron = SQUADRON_CHANGE_EVENTS.has(event) || squadronName !== previousSquadronName;
      if (hasChangedSquadron) deleteOtherSquadronLinks.run(commanderId, -1);
      moduleState.set(CURRENT_SQUADRON_STATE_KEY, squadronName);
    };

    const updateJsonColumn = (carrierRow, columnName, timestamp, updateFunction) => {
      const currentValue = JSON.parse(carrierRow[columnName] ?? '{}');
      updateCarrier(carrierRow.carrier_id, timestamp, { [columnName]: JSON.stringify(updateFunction(currentValue)) });
    };

    const setLocation = (carrierRow, timestamp, location) => {
      // A location reported before a requested jump departs doesn't cancel that jump.
      const pendingJump = carrierRow.pending_jump ? JSON.parse(carrierRow.pending_jump) : null;
      const isJumpStillPending = Boolean(pendingJump?.departureTime && timestamp < pendingJump.departureTime);
      updateCarrier(carrierRow.carrier_id, timestamp, {
        star_system: location.starSystem ?? null,
        system_address: location.systemAddress ?? null,
        body: location.body ?? null,
        body_id: location.bodyId ?? null,
        location_updated_at: timestamp,
        pending_jump: isJumpStillPending ? carrierRow.pending_jump : null,
      });
    };

    return ({ commanderId, event, timestamp, data }, moduleState) => {
      const bodyName = data.BodyName ?? data.Body;
      if (isSystemAddress(data.SystemAddress) && Number.isInteger(data.BodyID) && typeof bodyName === 'string' && bodyName) {
        upsertBodyName.run(data.SystemAddress, data.BodyID, bodyName);
      }
      if (event !== 'CarrierJump' && event !== 'CarrierJumpRequest' && BODY_NAME_EVENTS.includes(event)) return;

      if (event === 'SquadronStartup' || SQUADRON_CHANGE_EVENTS.has(event)) {
        handleSquadronEvent(commanderId, event, data, moduleState);
        return;
      }

      // CarrierJump and CarrierDepositFuel can involve anyone's carrier; only track known ones.
      if (event === 'CarrierJump' || event === 'CarrierDepositFuel') {
        const carrierId = event === 'CarrierJump' ? data.MarketID : data.CarrierID;
        const carrierRow = carrierId ? selectCarrier.get(carrierId) : null;
        if (!carrierRow) return;

        if (event === 'CarrierJump') {
          setLocation(carrierRow, timestamp, { starSystem: data.StarSystem, systemAddress: data.SystemAddress, body: data.Body, bodyId: data.BodyID });
          insertJumpHistory.run(carrierRow.carrier_id, commanderId, timestamp, 'arrived', data.StarSystem ?? null, data.Body ?? null, null);
        } else {
          updateCarrier(carrierRow.carrier_id, timestamp, { fuel_level: data.Total ?? carrierRow.fuel_level });
        }
        return;
      }

      const carrierId = data.CarrierID;
      if (!carrierId) return;
      const carrierRow = ensureCarrier(carrierId, data.CarrierType, commanderId, timestamp);

      switch (event) {
        case 'CarrierStats':
          updateCarrier(carrierId, timestamp, {
            callsign: data.Callsign ?? carrierRow.callsign,
            name: data.Name ?? carrierRow.name,
            docking_access: data.DockingAccess ?? null,
            allow_notorious: data.AllowNotorious === undefined ? null : Number(data.AllowNotorious),
            fuel_level: data.FuelLevel ?? null,
            jump_range_current: data.JumpRangeCurr ?? null,
            jump_range_max: data.JumpRangeMax ?? null,
            pending_decommission: Number(Boolean(data.PendingDecommission)),
            space_usage: JSON.stringify(data.SpaceUsage ?? null),
            finance: JSON.stringify(normalizeFinance(data.Finance ?? {})),
            crew_services: JSON.stringify(Object.fromEntries((data.Crew ?? []).map((crewMember) => [crewMember.CrewRole, {
              activated: Boolean(crewMember.Activated),
              enabled: Boolean(crewMember.Enabled),
              crewName: crewMember.CrewName ?? null,
            }]))),
            ship_packs: JSON.stringify(data.ShipPacks ?? []),
            module_packs: JSON.stringify(data.ModulePacks ?? []),
            stats_updated_at: timestamp,
          });
          break;

        case 'CarrierBuy':
          // Buying a carrier makes the commander its owner, including squadron carriers.
          upsertCarrierCommander.run(carrierId, commanderId, 'owner', timestamp);
          updateCarrier(carrierId, timestamp, {
            callsign: data.Callsign ?? null,
            bought_at: timestamp,
            purchase_price: data.Price ?? null,
            star_system: data.Location ?? null,
            system_address: data.SystemAddress ?? null,
            location_updated_at: timestamp,
          });
          break;

        case 'CarrierNameChange':
          updateCarrier(carrierId, timestamp, { name: data.Name ?? carrierRow.name, callsign: data.Callsign ?? carrierRow.callsign });
          break;

        case 'CarrierLocation':
          setLocation(carrierRow, timestamp, { starSystem: data.StarSystem, systemAddress: data.SystemAddress, bodyId: data.BodyID });
          break;

        case 'CarrierJumpRequest': {
          const pendingJump = {
            starSystem: data.SystemName ?? null,
            systemAddress: data.SystemAddress ?? null,
            body: data.Body ?? null,
            bodyId: data.BodyID ?? null,
            departureTime: data.DepartureTime ?? null,
            requestedAt: timestamp,
          };
          updateCarrier(carrierId, timestamp, {
            pending_jump: JSON.stringify(pendingJump),
            cooldown_starts_at: pendingJump.departureTime,
            cooldown_ends_at: addMilliseconds(pendingJump.departureTime, JUMP_COOLDOWN_MS),
          });
          insertJumpHistory.run(carrierId, commanderId, timestamp, 'requested', pendingJump.starSystem, pendingJump.body, pendingJump.departureTime);
          break;
        }

        case 'CarrierJumpCancelled':
          updateCarrier(carrierId, timestamp, {
            pending_jump: null,
            cooldown_starts_at: timestamp,
            cooldown_ends_at: addMilliseconds(timestamp, CANCELLED_JUMP_COOLDOWN_MS),
          });
          insertJumpHistory.run(carrierId, commanderId, timestamp, 'cancelled', null, null, null);
          break;

        case 'CarrierFinance':
          updateJsonColumn(carrierRow, 'finance', timestamp, (finance) => ({ ...finance, ...normalizeFinance(data) }));
          break;

        case 'CarrierBankTransfer': {
          const transactionType = data.Deposit !== undefined ? 'deposit' : 'withdraw';
          const amount = data.Deposit ?? data.Withdraw ?? 0;
          insertTransaction.run(carrierId, commanderId, timestamp, transactionType, amount, data.CarrierBalance ?? null, data.PlayerBalance ?? null);
          updateJsonColumn(carrierRow, 'finance', timestamp, (finance) => ({ ...finance, carrierBalance: data.CarrierBalance ?? finance.carrierBalance }));
          break;
        }

        case 'CarrierCrewServices':
          updateJsonColumn(carrierRow, 'crew_services', timestamp, (crewServices) => ({
            ...crewServices,
            [data.CrewRole]: applyCrewOperation(crewServices[data.CrewRole] ?? {}, data),
          }));
          break;

        case 'CarrierDockingPermission':
          updateCarrier(carrierId, timestamp, {
            docking_access: data.DockingAccess ?? carrierRow.docking_access,
            allow_notorious: data.AllowNotorious === undefined ? carrierRow.allow_notorious : Number(data.AllowNotorious),
          });
          break;

        case 'CarrierTradeOrder':
          updateJsonColumn(carrierRow, 'trade_orders', timestamp, (tradeOrders) => {
            const commodityKey = data.Commodity;
            const previousOrder = tradeOrders[commodityKey] ?? null;
            // Each order event is kept, with what it replaced: the order list only holds the latest.
            const recordedOrder = data.CancelTrade ? previousOrder : {
              orderType: data.PurchaseOrder !== undefined ? 'buy' : 'sell',
              quantity: data.PurchaseOrder ?? data.SaleOrder ?? 0,
              price: data.Price ?? null,
            };
            insertOrderHistory.run({
              carrierId, commanderId, timestamp,
              action: data.CancelTrade ? 'cancelled' : previousOrder ? 'changed' : 'set',
              commodity: commodityKey ?? null,
              commodityName: getCommodityDisplayName(data.Commodity_Localised, data.Commodity) || previousOrder?.commodity || null,
              orderType: recordedOrder?.orderType ?? null,
              quantity: recordedOrder?.quantity ?? null,
              price: recordedOrder?.price ?? null,
              isBlackMarket: Number(Boolean(data.BlackMarket)),
              previousOrderType: !data.CancelTrade ? previousOrder?.orderType ?? null : null,
              previousQuantity: !data.CancelTrade ? previousOrder?.quantity ?? null : null,
              previousPrice: !data.CancelTrade ? previousOrder?.price ?? null : null,
            });
            if (data.CancelTrade) {
              const { [commodityKey]: cancelledOrder, ...remainingOrders } = tradeOrders;
              return remainingOrders;
            }
            return {
              ...tradeOrders,
              [commodityKey]: {
                commodity: getCommodityDisplayName(data.Commodity_Localised, data.Commodity),
                orderType: data.PurchaseOrder !== undefined ? 'buy' : 'sell',
                quantity: data.PurchaseOrder ?? data.SaleOrder ?? 0,
                price: data.Price ?? null,
                isBlackMarket: Boolean(data.BlackMarket),
                updatedAt: timestamp,
              },
            };
          });
          break;

        case 'CarrierDecommission':
          updateCarrier(carrierId, timestamp, {
            pending_decommission: 1,
            decommission_time: data.ScrapTime ? new Date(data.ScrapTime * 1000).toISOString() : null,
          });
          break;

        case 'CarrierCancelDecommission':
          updateCarrier(carrierId, timestamp, { pending_decommission: 0, decommission_time: null });
          break;
      }
    };
  },

  createRouter(database) {
    const router = Router();

    const loadCarriers = (commanderIdFilter) => {
      // Only carriers a commander currently owns or belongs to. Names/callsigns fall back to the
      // market directory, since squadron members may never see the carrier's management stats.
      const carrierRows = database.prepare(`
        SELECT carriers.*,
          COALESCE(carriers.name, directory.carrier_name) AS name,
          COALESCE(carriers.callsign, directory.callsign) AS callsign,
          body_names.body_name AS looked_up_body_name,
          carrier_notes.note
        FROM carriers
        LEFT JOIN market_directory AS directory ON directory.market_id = carriers.carrier_id
        LEFT JOIN carrier_notes ON carrier_notes.carrier_id = carriers.carrier_id
        LEFT JOIN carrier_body_names AS body_names
          ON body_names.system_address = carriers.system_address AND body_names.body_id = carriers.body_id
        WHERE carriers.carrier_id IN (SELECT carrier_id FROM carrier_commanders WHERE ?1 IS NULL OR commander_id = ?1)
        ORDER BY carriers.carrier_type, name
      `).all(commanderIdFilter);
      const commanderLinks = database.prepare(`
        SELECT links.carrier_id, links.commander_id, links.relationship, links.last_seen, commanders.name AS commander_name
        FROM carrier_commanders AS links JOIN commanders ON commanders.id = links.commander_id
      `).all();
      const selectBodyName = database.prepare('SELECT body_name FROM carrier_body_names WHERE system_address = ? AND body_id = ?');
      const journalJumps = readJournalJumps(database, Date.now());
      const snapshots = readLatestCarrierSnapshots(database);
      const holds = readLatestCarrierHolds(database);
      const frontierDetails = readLatestFrontierCarrierDetails(database);
      // Commodities whose orders the journal changed (set, changed, cancelled) after a time.
      const selectOrderChangesSince = database.prepare('SELECT DISTINCT commodity FROM carrier_order_history WHERE carrier_id = ? AND timestamp >= ? AND commodity IS NOT NULL');
      // The hauling module's record of the commanders' own cargo moves, for the hold since its snapshot.
      const selectHoldMoves = database.prepare(`
        SELECT kind, commodity, commodity_name AS commodityName, quantity, timestamp FROM hauling_moves
        WHERE market_id = ? AND timestamp > ? AND kind IN ('to_carrier', 'from_carrier', 'buy', 'sell') ORDER BY timestamp, id
      `);
      // CarrierLocation and some jump requests only give a body id; look up its name from other events.
      const withBodyName = (location) => (location && !location.body && location.systemAddress != null && location.bodyId != null
        ? { ...location, body: selectBodyName.get(location.systemAddress, location.bodyId)?.body_name ?? null }
        : location);

      return parseJsonColumns(carrierRows, ['space_usage', 'finance', 'crew_services', 'ship_packs', 'module_packs', 'trade_orders', 'pending_jump'])
        .map(({ looked_up_body_name: lookedUpBodyName, ...carrierRow }) => applyFrontierDetails(carrierRow, frontierDetails.get(carrierRow.carrier_id), lookedUpBodyName))
        .map(({ looked_up_body_name: lookedUpBodyName, ...carrierRow }) => ({
          ...carrierRow,
          // Frontier's figure when its copy is newer than the journal's stats (applyFrontierDetails).
          weekly_upkeep: carrierRow.weekly_upkeep ?? estimateWeeklyUpkeep(carrierRow.carrier_type, carrierRow.crew_services),
          jumps: chooseJumps(journalJumps.get(carrierRow.carrier_id), frontierDetails.get(carrierRow.carrier_id)),
          body: carrierRow.body ?? lookedUpBodyName ?? null,
          pending_jump: withBodyName(carrierRow.pending_jump),
          trade_orders: addOrdersOnlyFrontierKnows(
            addOrderProgress(carrierRow.trade_orders, snapshots.get(carrierRow.carrier_id), {
              takenAt: carrierRow.stats_updated_at, spaceReserved: carrierRow.space_usage?.CargoSpaceReserved,
            }),
            carrierRow.trade_orders,
            { wholeHold: holds.get(carrierRow.carrier_id), newest: snapshots.get(carrierRow.carrier_id) },
            (takenAt) => selectOrderChangesSince.all(carrierRow.carrier_id, takenAt).map((row) => row.commodity),
          ),
          market_seen_at: snapshots.get(carrierRow.carrier_id)?.takenAt ?? null,
          market_seen_source: snapshots.get(carrierRow.carrier_id)?.source ?? null,
          hold: buildCarrierHold(holds.get(carrierRow.carrier_id), (takenAt) => selectHoldMoves.all(carrierRow.carrier_id, takenAt)),
        }))
        .map((carrier) => ({
          ...carrier,
          carrier_type_label: CARRIER_TYPE_LABELS[carrier.carrier_type] ?? carrier.carrier_type,
          commanders: commanderLinks.filter((link) => link.carrier_id === carrier.carrier_id),
          acquired_at: carrier.bought_at ?? carrier.first_seen_at,
          effective_location: getEffectiveLocation(carrier),
          is_decommissioned: Boolean(carrier.pending_decommission && carrier.decommission_time && Date.parse(carrier.decommission_time) < Date.now()),
        }));
    };

    // GET /api/stats/carriers?commander= -> carriers plus each commander's squadron, owned carriers and status (None/FC/SFC/FC + SFC)
    const selectCarrierNote = database.prepare('SELECT note FROM carrier_notes WHERE carrier_id = ?');
    const selectCommanderNote = database.prepare('SELECT note FROM commander_notes WHERE commander_id = ?');
    const upsertCarrierNote = database.prepare(`
      INSERT INTO carrier_notes (carrier_id, note, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (carrier_id) DO UPDATE SET note = excluded.note, updated_at = excluded.updated_at
    `);
    const upsertCommanderNote = database.prepare(`
      INSERT INTO commander_notes (commander_id, note, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (commander_id) DO UPDATE SET note = excluded.note, updated_at = excluded.updated_at
    `);
    const deleteCarrierNote = database.prepare('DELETE FROM carrier_notes WHERE carrier_id = ?');
    const deleteCommanderNote = database.prepare('DELETE FROM commander_notes WHERE commander_id = ?');

    /**
     * Keeps notes on the rows the overview shows: a commander's note moves to their (oldest) carrier
     * once they own one, and a decommissioned carrier's note moves back to its owner. A note moved
     * onto one that already exists is appended to it. Returns true if anything moved.
     */
    const moveNotesToVisibleRows = (carriers, commanderStatuses) => runInTransaction(database, () => {
      const now = new Date().toISOString();
      let hasMovedNotes = false;
      for (const status of commanderStatuses) {
        const ownedCarrierIds = new Set([...status.fleetCarrierIds, ...status.squadronCarrierIds]);
        const ownedCarriers = carriers
          .filter((carrier) => ownedCarrierIds.has(carrier.carrier_id))
          .sort((first, second) => (first.acquired_at ?? '￿').localeCompare(second.acquired_at ?? '￿'));
        const lostCarriers = carriers.filter((carrier) => carrier.is_decommissioned && carrier.note
          && carrier.commanders.some((link) => link.commander_id === status.commanderId && link.relationship === 'owner'));

        let commanderNote = selectCommanderNote.get(status.commanderId)?.note ?? null;
        for (const lostCarrier of lostCarriers) {
          commanderNote = joinNotes(commanderNote, lostCarrier.note);
          deleteCarrierNote.run(lostCarrier.carrier_id);
          hasMovedNotes = true;
        }

        if (commanderNote && ownedCarriers.length > 0) {
          const targetCarrierId = ownedCarriers[0].carrier_id;
          upsertCarrierNote.run(targetCarrierId, joinNotes(selectCarrierNote.get(targetCarrierId)?.note, commanderNote), now);
          deleteCommanderNote.run(status.commanderId);
          hasMovedNotes = true;
        } else if (lostCarriers.length > 0) {
          upsertCommanderNote.run(status.commanderId, commanderNote, now);
        }
      }
      return hasMovedNotes;
    });

    const loadOverview = (commanderIdFilter) => {
      const carriers = loadCarriers(commanderIdFilter);

      const commanderRows = database.prepare(`
        SELECT commanders.id, commanders.name, profiles.squadron_name, commander_notes.note
        FROM commanders
        LEFT JOIN commander_profiles AS profiles ON profiles.commander_id = commanders.id
        LEFT JOIN commander_notes ON commander_notes.commander_id = commanders.id
        WHERE ?1 IS NULL OR commanders.id = ?1 ORDER BY commanders.name
      `).all(commanderIdFilter);
      const commanderStatuses = commanderRows.map((commander) => {
        const ownedCarriers = carriers.filter((carrier) => !carrier.is_decommissioned
          && carrier.commanders.some((link) => link.commander_id === commander.id && link.relationship === 'owner'));
        const getCarrierIds = (carrierType) => ownedCarriers
          .filter((carrier) => carrier.carrier_type === carrierType)
          .map((carrier) => carrier.carrier_id);
        const fleetCarrierIds = getCarrierIds('FleetCarrier');
        const squadronCarrierIds = getCarrierIds('SquadronCarrier');
        const carrierStatus = [fleetCarrierIds.length > 0 && 'FC', squadronCarrierIds.length > 0 && 'SFC'].filter(Boolean).join(' + ') || 'None';
        // Journals don't log the commander's own squadron ID, but a squadron carrier's callsign is its squadron's ID.
        const squadronCarrier = commander.squadron_name ? carriers.find((carrier) => carrier.carrier_type === 'SquadronCarrier'
          && !carrier.is_decommissioned
          && carrier.commanders.some((link) => link.commander_id === commander.id)) : null;
        return {
          commanderId: commander.id,
          commanderName: commander.name,
          squadronName: commander.squadron_name,
          commanderNote: commander.note,
          squadronId: squadronCarrier?.callsign ?? null,
          carrierStatus,
          fleetCarrierIds,
          squadronCarrierIds,
        };
      });
      return { carriers, commanderStatuses };
    };

    router.get('/', (request, response) => {
      const commanderIdFilter = getCommanderIdFilter(request.query);
      let overview = loadOverview(commanderIdFilter);
      if (moveNotesToVisibleRows(overview.carriers, overview.commanderStatuses)) overview = loadOverview(commanderIdFilter);
      response.json(overview);
    });

    // GET /api/stats/carriers/jumps?carrier=&commander=&period=&search=&limit=&offset=
    router.get('/jumps', (request, response) => {
      const sqlFilter = addStandardFilters(new SqlFilter(), request.query, {
        timestampColumn: 'history.timestamp',
        searchColumns: ['history.star_system', ...CARRIER_HISTORY_SEARCH_COLUMNS],
      });
      if (request.query.carrier) sqlFilter.add('history.carrier_id = ?', Number(request.query.carrier));
      const commanderIdFilter = getCommanderIdFilter(request.query);
      if (commanderIdFilter !== null) {
        sqlFilter.add('history.carrier_id IN (SELECT carrier_id FROM carrier_commanders WHERE commander_id = ?)', commanderIdFilter);
      }

      response.json(runPaginatedQuery(database, {
        selectSql: `
          SELECT history.*, COALESCE(carriers.name, directory.carrier_name) AS carrier_name, COALESCE(carriers.callsign, directory.callsign) AS callsign, commanders.name AS commander_name
          FROM carrier_jump_history AS history
          LEFT JOIN carriers ON carriers.carrier_id = history.carrier_id
          LEFT JOIN market_directory AS directory ON directory.market_id = history.carrier_id
          LEFT JOIN commanders ON commanders.id = history.commander_id
        `,
        sqlFilter,
        orderByClause: getOrderByClause(request.query, { timestamp: 'history.timestamp' }, 'timestamp'),
        pagination: getPagination(request.query),
      }));
    });

    // GET /api/stats/carriers/transactions?carrier=&commander=&period=&search=&limit=&offset=
    router.get('/transactions', (request, response) => {
      const sqlFilter = addStandardFilters(new SqlFilter(), request.query, {
        commanderColumn: 'transactions.commander_id',
        timestampColumn: 'transactions.timestamp',
        // Its type too ("deposit", "withdraw"), as the table shows it.
        searchColumns: ['transactions.transaction_type', ...CARRIER_HISTORY_SEARCH_COLUMNS],
      });
      if (request.query.carrier) sqlFilter.add('transactions.carrier_id = ?', Number(request.query.carrier));

      response.json(runPaginatedQuery(database, {
        selectSql: `
          SELECT transactions.*, COALESCE(carriers.name, directory.carrier_name) AS carrier_name, COALESCE(carriers.callsign, directory.callsign) AS callsign, commanders.name AS commander_name
          FROM carrier_transactions AS transactions
          LEFT JOIN carriers ON carriers.carrier_id = transactions.carrier_id
          LEFT JOIN market_directory AS directory ON directory.market_id = transactions.carrier_id
          LEFT JOIN commanders ON commanders.id = transactions.commander_id
        `,
        sqlFilter,
        orderByClause: getOrderByClause(request.query, { timestamp: 'transactions.timestamp', amount: 'transactions.amount' }, 'timestamp'),
        pagination: getPagination(request.query),
      }));
    });

    // GET /api/stats/carriers/orders?carrier=&commander=&period=&search=&limit=&offset=
    // Every trade order set, changed or cancelled, for the carriers a commander has (like the jumps).
    router.get('/orders', (request, response) => {
      const sqlFilter = addStandardFilters(new SqlFilter(), request.query, {
        timestampColumn: 'history.timestamp',
        searchColumns: ['history.commodity_name', ...CARRIER_HISTORY_SEARCH_COLUMNS],
      });
      if (request.query.carrier) sqlFilter.add('history.carrier_id = ?', Number(request.query.carrier));
      const commanderIdFilter = getCommanderIdFilter(request.query);
      if (commanderIdFilter !== null) {
        sqlFilter.add('history.carrier_id IN (SELECT carrier_id FROM carrier_commanders WHERE commander_id = ?)', commanderIdFilter);
      }

      response.json(runPaginatedQuery(database, {
        selectSql: `
          SELECT history.*, COALESCE(carriers.name, directory.carrier_name) AS carrier_name, COALESCE(carriers.callsign, directory.callsign) AS callsign, commanders.name AS commander_name
          FROM carrier_order_history AS history
          LEFT JOIN carriers ON carriers.carrier_id = history.carrier_id
          LEFT JOIN market_directory AS directory ON directory.market_id = history.carrier_id
          LEFT JOIN commanders ON commanders.id = history.commander_id
        `,
        sqlFilter,
        // Ties (several orders set in one second) keep the order they were logged in.
        orderByClause: `${getOrderByClause(request.query, {
          timestamp: 'history.timestamp', quantity: 'history.quantity', price: 'history.price', commodity: 'history.commodity_name COLLATE NOCASE',
        }, 'timestamp')}, history.id DESC`,
        pagination: getPagination(request.query),
      }));
    });

    return router;
  },
});

/**
 * Trade orders with what the carrier's newest snapshot says is left on them. An order's quantity is
 * what it was set to: the journal never logs other players filling it. A snapshot taken after the
 * order was set gives what's left (a sell order's stock, a buy order's demand). A carrier's market
 * lists every open order, even a sell order sold out (the game keeps those open, at 0), so an order
 * it doesn't list is gone: a filled buy order is removed by the game without a journal entry.
 *
 * A market with nothing left to list writes no Market entry (nor Market.json) at all, so a
 * carrier's last buy order being filled is never seen there. The carrier's stats say it instead:
 * an open buy order holds cargo space for what it still wants (CargoSpaceReserved), so stats taken
 * after a buy order was set, with no space reserved, mean it's gone. Any other amount is a total
 * across the buy orders, which doesn't say which are still open.
 * @param {Record<string, object>} tradeOrders  by commodity
 * Frontier's API (a snapshot whose source starts "capi") says the same, sooner: /market at the
 * carrier lists its orders as Market.json does, and /fleetcarrier lists every order beside the
 * whole hold (coversAllCargo), where a row's price says which order it has, if any.
 * @param {{ takenAt: string, source?: string, coversAllCargo?: boolean, commodities: object[] } | undefined} snapshot
 * @param {{ takenAt: string | null, spaceReserved: number | null | undefined }} [carrierStats]
 */
export function addOrderProgress(tradeOrders, snapshot, carrierStats) {
  const hasNoSpaceReserved = carrierStats?.takenAt && carrierStats.spaceReserved === 0;
  const isFromFrontier = snapshot?.source?.startsWith('capi');
  const orders = {};
  for (const [commodityKey, order] of Object.entries(tradeOrders ?? {})) {
    if (hasNoSpaceReserved && order.orderType === 'buy' && order.updatedAt < carrierStats.takenAt) continue;
    if (!snapshot || snapshot.takenAt < order.updatedAt) {
      orders[commodityKey] = { ...order, left: null, leftAt: null, leftSource: null };
      continue;
    }
    const row = snapshot.commodities.find((commodity) => commodity.commodity === getCommodityKey(commodityKey));
    // A whole-hold snapshot has rows for cargo without orders too: only a price set means an order
    // of that kind (a sell order's is what players buy at).
    const listed = row && (!snapshot.coversAllCargo || (order.orderType === 'buy' ? row.sellPrice !== null : row.buyPrice !== null)) ? row : null;
    const leftFields = { leftAt: snapshot.takenAt, leftSource: snapshot.source ?? null };
    if (listed && (order.orderType === 'buy' ? listed.demand : listed.stock) > 0) {
      orders[commodityKey] = { ...order, left: order.orderType === 'buy' ? listed.demand : listed.stock, ...leftFields };
    } else if (listed || (order.orderType === 'sell' && isFromFrontier)) {
      // Nothing left. Market.json keeps a sold-out sell order, at 0; whether Frontier's API lists
      // one isn't known, so one it leaves out is taken as sold out too (cancelling is in the
      // journal, which takes the order off the list anyway).
      orders[commodityKey] = { ...order, left: 0, ...leftFields };
    }
    // Otherwise it's not on the market: a filled buy order, which the game removes without a journal entry.
  }
  return orders;
}

/**
 * Orders Frontier's API lists that the journals never saw set: on a squadron carrier, those other
 * members set; on any carrier, ones set before the journals start. They come from the newest
 * whole-hold snapshot (/fleetcarrier or /squadron, where a price means an order), with what's left
 * on them then, and no quantity set or time (quantity and updatedAt null, isFromFrontierOnly).
 * Left out when the journal changed that commodity's order after the snapshot (it knows better),
 * or when a newer market snapshot no longer lists it (gone since).
 * @param {Record<string, object>} orders  addOrderProgress's
 * @param {Record<string, object>} journalOrders  the journal's open orders, by commodity
 * @param {{ wholeHold?: { takenAt: string, source: string, commodities: object[] }, newest?: { takenAt: string, coversAllCargo: boolean, commodities: object[] } }} snapshots
 * @param {(takenAt: string) => string[]} readOrderChangesSince  commodities whose orders the journal changed since
 */
export function addOrdersOnlyFrontierKnows(orders, journalOrders, { wholeHold, newest } = {}, readOrderChangesSince = () => []) {
  if (!wholeHold) return orders;
  const known = new Set([...Object.keys(journalOrders ?? {}), ...readOrderChangesSince(wholeHold.takenAt)].map((commodity) => getCommodityKey(commodity)));
  const newerMarket = newest && newest.takenAt > wholeHold.takenAt && !newest.coversAllCargo ? newest : null;
  const added = { ...orders };
  for (const row of wholeHold.commodities) {
    if (known.has(row.commodity)) continue;
    // A sell order's price is what players buy at; a buy order's what they sell at.
    for (const [orderType, price, snapshotLeft] of [['sell', row.buyPrice, row.stock], ['buy', row.sellPrice, row.demand]]) {
      if (price === null || price === undefined) continue;
      let left = snapshotLeft;
      let leftAt = wholeHold.takenAt;
      let leftSource = wholeHold.source;
      if (newerMarket) {
        const listed = newerMarket.commodities.find((commodity) => commodity.commodity === row.commodity);
        if (!listed) continue;
        left = orderType === 'buy' ? listed.demand : listed.stock;
        leftAt = newerMarket.takenAt;
        leftSource = newerMarket.source;
      }
      if (orderType === 'buy' && !(left > 0)) continue;
      added[`frontier:${row.commodity}:${orderType}`] = {
        commodity: row.name, orderType, quantity: null, price, isBlackMarket: false, updatedAt: null, left, leftAt, leftSource, isFromFrontierOnly: true,
      };
    }
  }
  return added;
}

/**
 * The carrier's details from Frontier's API in place of the journal's, where they're newer
 * (frontierCarrierDetails in carrier-snapshots.mjs): its stats (fuel, docking, space, bank) when the
 * copy is newer than the last CarrierStats, and its location when it's moved since the journal last
 * placed it (a jump made while none of the commanders were playing). details_from tells the card
 * which came from Frontier: { stats, location, upkeep } as the copy's time, or null. Frontier's
 * upkeep (its maintenance: the core and services) replaces EDJT's estimate along with the stats.
 */
export function applyFrontierDetails(carrierRow, frontier, lookedUpBodyName = null) {
  const result = { ...carrierRow, looked_up_body_name: lookedUpBodyName, details_from: { stats: null, location: null, upkeep: null } };
  if (!frontier?.details) return result;
  const { details, takenAt } = frontier;
  if (!carrierRow.stats_updated_at || takenAt > carrierRow.stats_updated_at) {
    if (details.fuel !== null) result.fuel_level = details.fuel;
    if (details.dockingAccess) result.docking_access = details.dockingAccess;
    if (details.notoriousAccess !== null) result.allow_notorious = details.notoriousAccess ? 1 : 0;
    if (details.space) {
      const { crew, cargo, cargoSpaceReserved, shipPacks, modulePacks, freeSpace } = details.space;
      result.space_usage = {
        ...carrierRow.space_usage,
        TotalCapacity: crew + cargo + cargoSpaceReserved + shipPacks + modulePacks + freeSpace,
        Crew: crew, Cargo: cargo, CargoSpaceReserved: cargoSpaceReserved, ShipPacks: shipPacks, ModulePacks: modulePacks, FreeSpace: freeSpace,
      };
    }
    if (details.balance !== null) {
      result.finance = {
        ...carrierRow.finance,
        carrierBalance: details.balance,
        ...(details.reserve !== null && { reserveBalance: details.reserve }),
        ...(details.available !== null && { availableBalance: details.available }),
      };
    }
    if (details.upkeep !== null && details.upkeep !== undefined) {
      result.weekly_upkeep = details.upkeep;
      result.details_from.upkeep = takenAt;
    }
    result.stats_updated_at = takenAt;
    result.details_from.stats = takenAt;
  }
  const hasMoved = details.starSystem && details.starSystem !== carrierRow.star_system;
  if (hasMoved && (!carrierRow.location_updated_at || takenAt > carrierRow.location_updated_at)) {
    // Only the system is known: the body and its address were the old system's.
    Object.assign(result, { star_system: details.starSystem, system_address: null, body: null, body_id: null, looked_up_body_name: null });
    result.location_updated_at = details.arrivedAt ?? takenAt;
    // A jump that departed before the copy has landed: the copy says where.
    if (result.pending_jump?.departureTime && result.pending_jump.departureTime <= takenAt) result.pending_jump = null;
    result.details_from.location = takenAt;
  }
  return result;
}

/**
 * The carrier's hold by commodity: its newest whole-hold snapshot (Frontier's /fleetcarrier or /squadron), plus
 * the commanders' own cargo moves at the carrier since (transfers, and trades on its market: the
 * hauling module's record). Other players' trades on the carrier's orders after the snapshot show
 * up at the next one, within the hour. Null when there's no such snapshot.
 * @param {{ takenAt: string, commodities: object[] } | undefined} snapshot
 * @param {(takenAt: string) => { kind: string, commodity: string, commodityName: string, quantity: number, timestamp: string }[]} readMovesSince
 */
export function buildCarrierHold(snapshot, readMovesSince) {
  if (!snapshot) return null;
  const commodities = new Map();
  for (const row of snapshot.commodities) {
    if (row.cargo > 0) commodities.set(row.commodity, { commodity: row.commodity, name: row.name, tonnes: row.cargo, inSnapshot: row.cargo });
  }
  const moves = readMovesSince(snapshot.takenAt);
  for (const move of moves) {
    // Onto the carrier: transferred to it, or sold to its buy order. Off it: the reverse.
    const change = move.kind === 'to_carrier' || move.kind === 'sell' ? move.quantity : -move.quantity;
    const row = commodities.get(move.commodity) ?? { commodity: move.commodity, name: move.commodityName, tonnes: 0, inSnapshot: 0 };
    row.tonnes = Math.max(0, row.tonnes + change);
    commodities.set(move.commodity, row);
  }
  // A commodity taken off the carrier since isn't in its hold any more.
  const rows = [...commodities.values()].filter((row) => row.tonnes > 0)
    .sort((first, second) => second.tonnes - first.tonnes || first.name.localeCompare(second.name));
  return {
    takenAt: snapshot.takenAt,
    // capi-carrier (an owner's /fleetcarrier, served for an hour) or capi-squadron (live).
    source: snapshot.source ?? null,
    movesSince: moves.length,
    lastMoveAt: moves.at(-1)?.timestamp ?? null,
    totalTonnes: rows.reduce((sum, row) => sum + row.tonnes, 0),
    commodities: rows,
  };
}

// What a carrier costs each week, from Frontier's published figures: its core, plus each crew service
// installed, at a lower rate while suspended. The journal never says the upkeep itself, so it's added
// up from CarrierStats' Crew list (Activated: installed; Enabled: not suspended), as EDCM does.
// Commodities, Captain, and CarrierFuel come with every carrier and cost nothing extra. The week's
// jumps also add to the upkeep, but how much isn't known for sure, so they're left out.
const CORE_UPKEEP = { FleetCarrier: 5_000_000, SquadronCarrier: 10_000_000 };
const SERVICE_UPKEEP = {
  Refuel: { active: 1_500_000, suspended: 750_000 },
  Repair: { active: 1_500_000, suspended: 750_000 },
  Rearm: { active: 1_500_000, suspended: 750_000 },
  Shipyard: { active: 6_500_000, suspended: 1_800_000 },
  Outfitting: { active: 5_000_000, suspended: 1_500_000 },
  Exploration: { active: 1_850_000, suspended: 700_000 },
  VistaGenomics: { active: 1_500_000, suspended: 700_000 },
  PioneerSupplies: { active: 5_000_000, suspended: 1_500_000 },
  Bartender: { active: 1_750_000, suspended: 1_250_000 },
  VoucherRedemption: { active: 1_850_000, suspended: 850_000 },
  BlackMarket: { active: 2_000_000, suspended: 1_250_000 },
};

/**
 * The carrier's weekly upkeep in credits, or null when it can't be told: no CarrierStats yet (only
 * the owner's, or a squadron carrier's managers', give the crew list), or a carrier type not known.
 * @param {string | null} carrierType
 * @param {Record<string, { activated: boolean, enabled: boolean }>} crewServices
 */
export function estimateWeeklyUpkeep(carrierType, crewServices) {
  const core = CORE_UPKEEP[carrierType];
  if (core === undefined || !crewServices || Object.keys(crewServices).length === 0) return null;
  let upkeep = core;
  for (const [role, crewService] of Object.entries(crewServices)) {
    const cost = SERVICE_UPKEEP[role];
    if (cost && crewService.activated) upkeep += crewService.enabled ? cost.active : cost.suspended;
  }
  return upkeep;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

// The weeks of Carrier History the jump rate is averaged over, as EDCM does: long enough to even
// out a busy week, short enough to follow how the carrier's used now.
const JUMP_RATE_WEEKS = 8;
// What a jump costs when Frontier hasn't said: EDCM's figure, not confirmed. A Frontier copy with
// jumps in its week gives the real one (jumpsCost / numJumps), which replaces it.
const ESTIMATED_JUMP_COST = 100_000;

/**
 * Each carrier's jumps as Carrier History lists them: all told, in the 7 days before now, and per
 * week over the last 8 (or since its first jump, if that's sooner, counted as at least a week). A
 * jump is a request not cancelled before it departed. Arrivals aren't counted, since every
 * commander aboard logs one. A jump only another squadron member plotted isn't in the journals.
 * @returns {Map<number, { total: number, count: number, perWeek: number, lastDepartureAt: string | null }>}
 */
export function readJournalJumps(database, now) {
  const toJournalTime = (milliseconds) => new Date(milliseconds).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const rateFrom = now - JUMP_RATE_WEEKS * WEEK_MS;
  const rows = database.prepare(`
    SELECT request.carrier_id, COUNT(*) AS total, SUM(request.departure_time > ?1) AS count, SUM(request.departure_time > ?3) AS rate_count,
      MIN(request.departure_time) AS first_departure_at, MAX(request.departure_time) AS last_departure_at
    FROM carrier_jump_history AS request
    WHERE request.jump_event = 'requested' AND request.departure_time <= ?2
      AND NOT EXISTS (
        SELECT 1 FROM carrier_jump_history AS later
        WHERE later.carrier_id = request.carrier_id AND later.jump_event IN ('cancelled', 'requested')
          AND later.timestamp > request.timestamp AND later.timestamp <= request.departure_time
      )
    GROUP BY request.carrier_id
  `).all(toJournalTime(now - WEEK_MS), toJournalTime(now), toJournalTime(rateFrom));
  return new Map(rows.map((row) => {
    const rateWeeks = Math.min(JUMP_RATE_WEEKS, Math.max(1, (now - Math.max(rateFrom, Date.parse(row.first_departure_at))) / WEEK_MS));
    return [row.carrier_id, { total: row.total, count: row.count ?? 0, perWeek: (row.rate_count ?? 0) / rateWeeks, lastDepartureAt: row.last_departure_at }];
  }));
}

/**
 * The carrier's jumps for the card: total, the journal's; week, the past week's, Frontier's count
 * and their cost when its copy is as new as the journal's last jump, otherwise the journal's count
 * (weekFrom is the copy's time when it's Frontier's). perWeek and costPerJump are for Funded Until:
 * the journal's rate, and Frontier's cost per jump when its copy's week had any (costFrom), or
 * the estimate.
 * @param {{ total: number, count: number, perWeek: number, lastDepartureAt: string | null } | undefined} journal
 * @param {{ takenAt: string, details: { jumps?: number | null, jumpsCost?: number | null } } | undefined} frontier
 */
export function chooseJumps(journal, frontier) {
  const total = journal?.total ?? 0;
  const frontierJumps = frontier?.details?.jumps;
  const frontierCost = frontier?.details?.jumpsCost;
  const hasFrontierCost = frontierJumps > 0 && frontierCost !== null && frontierCost !== undefined;
  const rate = {
    perWeek: journal?.perWeek ?? 0,
    costPerJump: hasFrontierCost ? Math.round(frontierCost / frontierJumps) : ESTIMATED_JUMP_COST,
    costFrom: hasFrontierCost ? frontier.takenAt : null,
  };
  if (frontierJumps !== null && frontierJumps !== undefined && (!journal?.lastDepartureAt || frontier.takenAt >= journal.lastDepartureAt)) {
    return { total, week: frontierJumps, weekCost: frontierCost ?? null, weekFrom: frontier.takenAt, ...rate };
  }
  return { total, week: journal?.count ?? 0, weekCost: null, weekFrom: null, ...rate };
}

function joinNotes(existingNote, addedNote) {
  if (!existingNote || existingNote === addedNote) return addedNote;
  return `${existingNote} · ${addedNote}`;
}

function normalizeFinance(financeData) {
  const taxRates = Object.fromEntries(
    Object.entries(financeData)
      .filter(([key]) => key.startsWith('TaxRate_'))
      .map(([key, value]) => [key.replace('TaxRate_', ''), value]),
  );
  const normalizedFinance = {
    carrierBalance: financeData.CarrierBalance,
    reserveBalance: financeData.ReserveBalance,
    availableBalance: financeData.AvailableBalance,
    reservePercent: financeData.ReservePercent,
    ...(financeData.TaxRate !== undefined && { taxRate: financeData.TaxRate }),
    ...(Object.keys(taxRates).length > 0 && { taxRates }),
  };
  return Object.fromEntries(Object.entries(normalizedFinance).filter(([, value]) => value !== undefined));
}

function applyCrewOperation(crewService, { Operation: operation, CrewName: crewName }) {
  switch (operation) {
    case 'Activate': return { ...crewService, activated: true, enabled: true, crewName: crewName ?? crewService.crewName };
    case 'Deactivate': return { ...crewService, activated: false, enabled: false };
    case 'Pause': return { ...crewService, enabled: false };
    case 'Resume': return { ...crewService, enabled: true };
    case 'Replace': return { ...crewService, crewName: crewName ?? crewService.crewName };
    default: return crewService;
  }
}

/** If a requested jump's departure time has passed, the carrier is most likely at the destination. */
export function getEffectiveLocation(carrier) {
  const pendingJump = carrier.pending_jump;
  const hasDeparted = pendingJump?.departureTime && Date.parse(pendingJump.departureTime) <= Date.now();
  if (hasDeparted) {
    return { starSystem: pendingJump.starSystem, body: pendingJump.body, isAssumed: true, since: pendingJump.departureTime };
  }
  return { starSystem: carrier.star_system, body: carrier.body, isAssumed: false, since: carrier.location_updated_at };
}
