import { Router } from 'express';
import { CARGO_EVENTS, applyCargoEvent, createEmptyCargo } from '../cargo.mjs';
import { defineStatModule } from '../define-stat-module.mjs';
import { DOCKING_EVENTS, getDockedLocation, trackDockingState } from '../docking-state.mjs';
import { SqlFilter, addStandardFilters, getOrderByClause, getPagination, runPaginatedQuery } from '../query-helpers.mjs';

// Finding a depot full writes nothing to the journal, so it's guessed from the visit: a short stop
// at a carrier with tritium aboard where no cargo moved, between deposits at other carriers. In the
// user's journals such stops are nearly all under 40 seconds and within minutes of a deposit.
const MAX_FULL_DEPOT_VISIT_SECONDS = 60;
const MAX_MINUTES_FROM_DEPOSIT = 30;

/** What a commander does at a carrier that says the stop wasn't (only) to look at its depot. */
const CARGO_MOVED_EVENTS = new Set(['CarrierDepositFuel', 'CargoTransfer', 'MarketBuy', 'MarketSell', 'BuyDrones', 'SellDrones']);

// Offering a depot more than it has room for is logged as a deposit though nothing left the hold,
// and the deposit that does fit follows a second or three later.
const DEPOT_CAPACITY_TONNES = 1000;
const MAX_SECONDS_TO_SECOND_DEPOSIT = 10;
const MIN_SECONDS_SINCE_COUNT = 3;

const LAST_DEPOSIT_STATE_KEY = 'lastDeposit';
const REFUSED_CHECK_STATE_KEY = 'refusedCheck';
const CARGO_STATE_KEY = 'cargo';
const VISIT_STATE_KEY = 'carrierVisit';

const DEPOSIT_JOINS_SQL = `
  JOIN commanders ON commanders.id = deposits.commander_id
  LEFT JOIN market_directory AS directory ON directory.market_id = deposits.carrier_id
`;
const DEPOSIT_FROM_SQL = `FROM fuel_deposits AS deposits ${DEPOSIT_JOINS_SQL}`;

// The deposits, and the visits that look like a full depot, as one list. Whether a deposit was made
// around a visit is asked here, not when the visit is stored: the deposit can come after it. A
// commander's own carriers are left out: their fuel is known, and they're docked at for other reasons.
const DEPOSITS_AND_FULL_DEPOTS_FROM_SQL = `
  FROM (
    SELECT id, commander_id, timestamp, carrier_id, amount, carrier_fuel_total, carrier_callsign, star_system, 0 AS is_possibly_full
    FROM fuel_deposits
    UNION ALL
    SELECT 'visit-' || visits.id, visits.commander_id, visits.timestamp, visits.carrier_id, NULL, NULL, visits.carrier_callsign, visits.star_system, 1
    FROM full_depot_visits AS visits
    WHERE visits.carrier_id NOT IN (SELECT carrier_id FROM carrier_commanders WHERE relationship = 'owner')
      AND EXISTS (
        SELECT 1 FROM fuel_deposits AS nearby
        WHERE nearby.commander_id = visits.commander_id
          AND nearby.carrier_id != visits.carrier_id
          AND nearby.timestamp >= strftime('%Y-%m-%dT%H:%M:%SZ', visits.timestamp, '-${MAX_MINUTES_FROM_DEPOSIT} minutes')
          AND nearby.timestamp <= strftime('%Y-%m-%dT%H:%M:%SZ', visits.left_at, '+${MAX_MINUTES_FROM_DEPOSIT} minutes')
      )
  ) AS deposits
  ${DEPOSIT_JOINS_SQL}
`;

/**
 * Tritium deposited into carrier fuel depots (CarrierDepositFuel), and visits to carriers whose
 * depot was possibly full already.
 */
export default defineStatModule({
  name: 'fuel-deposits',
  title: 'Depot Fuel Deposits',
  description: 'Tritium deposited into carrier fuel depots, searchable by carrier name and filterable by time.',
  // 2: visits to carriers whose depot was possibly full, and no deposits the depot refused.
  version: 2,
  dependsOn: ['markets', 'carriers'],
  events: [...new Set([...CARGO_EVENTS, ...CARGO_MOVED_EVENTS, ...DOCKING_EVENTS])],
  ownedObjects: [{ type: 'table', name: 'fuel_deposits' }, { type: 'table', name: 'full_depot_visits' }],
  schemaSql: `
    CREATE TABLE IF NOT EXISTS fuel_deposits (
      id                   INTEGER PRIMARY KEY,
      commander_id         INTEGER NOT NULL REFERENCES commanders(id),
      entry_id             INTEGER NOT NULL,
      timestamp            TEXT NOT NULL,
      carrier_id           INTEGER NOT NULL,
      amount               INTEGER NOT NULL,
      carrier_fuel_total   INTEGER,
      carrier_callsign     TEXT,
      star_system          TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_fuel_deposits_time ON fuel_deposits(timestamp);
    CREATE INDEX IF NOT EXISTS idx_fuel_deposits_carrier ON fuel_deposits(carrier_id);
    -- For finding a commander's deposits around each full_depot_visits row.
    CREATE INDEX IF NOT EXISTS idx_fuel_deposits_commander_time ON fuel_deposits(commander_id, timestamp);

    -- Short stops at a carrier with tritium aboard where no cargo moved. Only those with a deposit
    -- at another carrier around them are shown (DEPOSITS_AND_FULL_DEPOTS_FROM_SQL).
    CREATE TABLE IF NOT EXISTS full_depot_visits (
      id                   INTEGER PRIMARY KEY,
      commander_id         INTEGER NOT NULL REFERENCES commanders(id),
      timestamp            TEXT NOT NULL,   -- when they docked
      left_at              TEXT NOT NULL,
      carrier_id           INTEGER NOT NULL,
      carrier_callsign     TEXT,
      star_system          TEXT
    );
  `,

  createProcessor(database) {
    const insertDeposit = database.prepare(`
      INSERT INTO fuel_deposits (commander_id, entry_id, timestamp, carrier_id, amount, carrier_fuel_total, carrier_callsign, star_system)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const deleteDeposit = database.prepare('DELETE FROM fuel_deposits WHERE id = ?');
    const insertVisit = database.prepare(`
      INSERT INTO full_depot_visits (commander_id, timestamp, left_at, carrier_id, carrier_callsign, star_system)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    /** Follows a visit to a carrier from docking to leaving, and keeps it if its depot may have been full. */
    const trackVisit = ({ commanderId, event, timestamp, data }, moduleState) => {
      const visit = moduleState.get(VISIT_STATE_KEY) ?? null;
      if (event === 'Docked') {
        // Not a taxi or someone else's ship: the tritium is in the commander's own.
        const isCandidate = data.StationType === 'FleetCarrier' && !data.Taxi && !data.Multicrew
          && mayHaveTritium(moduleState.get(CARGO_STATE_KEY));
        const nextVisit = isCandidate
          ? { carrierId: data.MarketID, dockedAt: timestamp, callsign: data.StationName ?? null, starSystem: data.StarSystem ?? null }
          : null;
        if (visit || nextVisit) moduleState.set(VISIT_STATE_KEY, nextVisit);
        return;
      }
      if (!visit) return;
      if (event === 'Undocked') {
        const visitSeconds = (Date.parse(timestamp) - Date.parse(visit.dockedAt)) / 1000;
        if (visitSeconds >= 0 && visitSeconds <= MAX_FULL_DEPOT_VISIT_SECONDS) {
          insertVisit.run(commanderId, visit.dockedAt, timestamp, visit.carrierId, visit.callsign, visit.starSystem);
        }
        moduleState.set(VISIT_STATE_KEY, null);
      } else if (CARGO_MOVED_EVENTS.has(event) || DOCKING_EVENTS.includes(event)) {
        // Cargo moved, or the commander logged in again or jumped with the carrier: not a quick look.
        moduleState.set(VISIT_STATE_KEY, null);
      }
    };

    /**
     * Notes a stored deposit, and whether the one before it looks refused: it didn't fit, and this
     * one took the depot from the same total. Two real deposits can look like that as well, so the
     * game's next count of the hold decides (checkRefusedDeposit).
     */
    const trackDeposit = (rowId, holdBefore, { timestamp, data }, moduleState) => {
      const previous = moduleState.get(LAST_DEPOSIT_STATE_KEY);
      const isPreviousSuspect = previous && previous.holdBefore !== null
        && previous.carrierId === data.CarrierID
        && Date.parse(timestamp) - Date.parse(previous.timestamp) <= MAX_SECONDS_TO_SECOND_DEPOSIT * 1000
        && previous.total + previous.amount > DEPOT_CAPACITY_TONNES
        && previous.total + data.Amount === data.Total
        // With equal amounts, a hold down by one of them doesn't say which.
        && previous.amount !== data.Amount;
      if (isPreviousSuspect) {
        moduleState.set(REFUSED_CHECK_STATE_KEY, { rowId: previous.rowId, holdBefore: previous.holdBefore, acceptedAmount: data.Amount });
      }
      moduleState.set(LAST_DEPOSIT_STATE_KEY, {
        rowId, holdBefore, timestamp, carrierId: data.CarrierID, amount: data.Amount ?? null, total: data.Total ?? null,
      });
    };

    /** Removes a deposit that looked refused once the hold is seen to be down by only the one after it. */
    const checkRefusedDeposit = ({ event, data }, moduleState) => {
      const check = moduleState.get(REFUSED_CHECK_STATE_KEY);
      if (!check) return;
      if (event === 'Cargo' && data.Vessel !== 'SRV' && check.holdBefore - data.Count === check.acceptedAmount) deleteDeposit.run(check.rowId);
      // Any other change to the hold first, and its count no longer tells: the deposit stays.
      moduleState.set(REFUSED_CHECK_STATE_KEY, null);
    };

    return (entry, moduleState) => {
      const { id: entryId, commanderId, event, timestamp, data } = entry;
      trackVisit(entry, moduleState);
      if (trackDockingState(event, data, moduleState)) return;

      checkRefusedDeposit(entry, moduleState);
      const cargo = moduleState.get(CARGO_STATE_KEY) ?? createEmptyCargo();
      const holdBefore = getSettledHoldCount(cargo, timestamp);
      const context = { isDocked: Boolean(getDockedLocation(moduleState)), directory: null };
      if (applyCargoEvent(cargo, entry, context)) moduleState.set(CARGO_STATE_KEY, cargo);
      if (event !== 'CarrierDepositFuel') return;
      // More than the depot holds afterwards can't have gone in.
      if (data.Amount > data.Total) return;

      const dockedLocation = getDockedLocation(moduleState, data.CarrierID);
      const { lastInsertRowid } = insertDeposit.run(
        commanderId, entryId, timestamp, data.CarrierID, data.Amount ?? 0, data.Total ?? null,
        dockedLocation?.stationName ?? null, dockedLocation?.starSystem ?? null,
      );
      trackDeposit(Number(lastInsertRowid), holdBefore, entry, moduleState);
    };
  },

  createRouter(database) {
    const router = Router();

    const buildDepositFilter = (query) => {
      const sqlFilter = addStandardFilters(new SqlFilter(), query, {
        commanderColumn: 'deposits.commander_id',
        timestampColumn: 'deposits.timestamp',
        searchColumns: ['directory.display_name', 'directory.carrier_name', 'directory.callsign', 'deposits.carrier_callsign', 'deposits.star_system'],
      });
      if (query.carrier) sqlFilter.add('deposits.carrier_id = ?', Number(query.carrier));
      // Exclude carriers owned by any commander we have journals for (owner links come from the carriers module).
      if (query.excludeOwned === 'true') {
        sqlFilter.add("deposits.carrier_id NOT IN (SELECT carrier_id FROM carrier_commanders WHERE relationship = 'owner')");
      }
      return sqlFilter;
    };

    const carrierNameSql = "COALESCE(directory.display_name, deposits.carrier_callsign, 'Carrier #' || deposits.carrier_id)";

    // GET /api/stats/fuel-deposits/deposits?commander=&carrier=&excludeOwned=true&includePossiblyFull=true&search=&period=&from=&to=&sort=&order=&limit=&offset=
    // includePossiblyFull adds the visits where the depot was possibly full (is_possibly_full 1, no amount or total).
    router.get('/deposits', (request, response) => {
      const includePossiblyFull = request.query.includePossiblyFull === 'true';
      response.json(runPaginatedQuery(database, {
        selectSql: `
          SELECT deposits.id, deposits.commander_id, commanders.name AS commander_name, deposits.timestamp,
            deposits.carrier_id, ${carrierNameSql} AS carrier_name, directory.callsign,
            -- Where the deposit was made, from the docked location then; a carrier's system
            -- since (the market directory) says nothing about that, so an unknown one stays unknown.
            deposits.star_system,
            deposits.amount, deposits.carrier_fuel_total, ${includePossiblyFull ? 'deposits.is_possibly_full' : '0'} AS is_possibly_full
          ${includePossiblyFull ? DEPOSITS_AND_FULL_DEPOTS_FROM_SQL : DEPOSIT_FROM_SQL}
        `,
        sqlFilter: buildDepositFilter(request.query),
        orderByClause: getOrderByClause(request.query, {
          timestamp: 'deposits.timestamp',
          amount: 'deposits.amount',
          carrier: 'carrier_name',
        }, 'timestamp'),
        pagination: getPagination(request.query),
      }));
    });

    // GET /api/stats/fuel-deposits/totals (same filters as /deposits; deposits only)
    router.get('/totals', (request, response) => {
      const sqlFilter = buildDepositFilter(request.query);
      const totalsColumns = `
        COUNT(*) AS deposit_count,
        COALESCE(SUM(deposits.amount), 0) AS total_amount,
        MIN(deposits.timestamp) AS first_deposit_at,
        MAX(deposits.timestamp) AS last_deposit_at
      `;
      const runTotalsQuery = (selectColumns, groupAndOrder = '') => database
        .prepare(`SELECT ${selectColumns} ${totalsColumns} ${DEPOSIT_FROM_SQL} ${sqlFilter.whereClause} ${groupAndOrder}`)
        .all(...sqlFilter.parameters);

      response.json({
        combined: runTotalsQuery('')[0],
        perCommander: runTotalsQuery('deposits.commander_id, commanders.name AS commander_name,', 'GROUP BY deposits.commander_id ORDER BY total_amount DESC'),
        byCarrier: runTotalsQuery(`deposits.carrier_id, MAX(${carrierNameSql}) AS carrier_name,`, 'GROUP BY deposits.carrier_id ORDER BY total_amount DESC'),
      });
    });

    return router;
  },
});

/**
 * The game's own count of the hold before an event, or null when it can't be relied on: something
 * was loaded or unloaded since, or it was written just before the event. The game sometimes writes
 * the count a deposit leaves ahead of the deposit itself, in the same second.
 */
function getSettledHoldCount(cargo, timestamp) {
  if (cargo.hasChangedSinceCargoEvent || !cargo.lastShipCargo) return null;
  const secondsSinceCount = (Date.parse(timestamp) - Date.parse(cargo.lastShipCargo.timestamp)) / 1000;
  return secondsSinceCount > MIN_SECONDS_SINCE_COUNT ? cargo.lastShipCargo.count : null;
}

/**
 * Whether the ship's hold may have tritium: the tally has some, or the game counts more tonnes
 * aboard than the tally does. Offering a depot more than it has room for is logged as a deposit
 * though nothing left the hold (993 t with a Total of 92, then the 908 t that fitted), so the tally
 * can run out of tritium that's still aboard.
 */
function mayHaveTritium(cargo) {
  if (!cargo) return false;
  const talliedTonnes = cargo.inventory.reduce((total, item) => total + item.count, 0);
  return cargo.count > talliedTonnes || cargo.inventory.some((item) => item.key === 'tritium' && item.count > 0);
}
