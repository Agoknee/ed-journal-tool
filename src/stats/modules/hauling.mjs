import { Router } from 'express';
import { toJournalTimestamp } from '../../journals/journal-timestamp.mjs';
import { defineStatModule } from '../define-stat-module.mjs';
import { getCommodityDisplayName, getCommodityKey } from '../commodity-names.mjs';
import { getDockedLocation, trackDockingState } from '../docking-state.mjs';
import { getCommanderIdFilter } from '../query-helpers.mjs';
import { UNKNOWN_CARGO, detectHaulingProjects, isConstructionDepot, summarizeProject } from '../hauling-projects.mjs';

/**
 * Cargo moved on and off ships at markets, which hauling projects are worked out from (see
 * hauling-projects.mjs): commodities bought and sold, delivered to a construction depot, and moved
 * between the ship and a carrier's hold. Each move remembers the docking it happened in, so moves
 * at one stop count as one load, and the ship's cargo space then, so small top-ups can be told from
 * loads.
 *
 * Projects themselves aren't stored: they're worked out from the moves when asked for, so the rules
 * can change without a rebuild. What the user decides about them (projects of their own, titles,
 * hidden or finished projects) is user data in the core schema (hauling_projects and
 * hauling_project_overrides), kept through rebuilds.
 */
const VISIT_STATE_KEY = 'visit';
const CARGO_CAPACITY_STATE_KEY = 'cargoCapacity';
const CARGO_COUNT_STATE_KEY = 'cargoCount';
const HAS_CONTRIBUTED_STATE_KEY = 'hasContributed';
const UNLOAD_VISIT_STATE_KEY = 'unloadVisit';
const CARRIER_STATION_TYPES = new Set(['FleetCarrier', 'SquadronCarrier']);
/** N0, N1 and N2 (as the dashboard calls them, client/src/format.js): where the Booze Cruise goes. */
const BOOZE_CRUISE_SYSTEMS = new Set(['HIP 58832', 'HD 105341', 'HD 104495']);

export default defineStatModule({
  name: 'hauling',
  title: 'Hauling',
  description: 'Cargo moved at markets, carriers and construction depots, grouped into hauling projects.',
  version: 2,
  dependsOn: ['markets', 'carriers'],
  events: [
    'Docked', 'Undocked', 'Location', 'CarrierJump', 'FSDJump', 'Loadout',
    'MarketBuy', 'MarketSell', 'CargoTransfer', 'CarrierDepositFuel', 'CargoDepot', 'ColonisationContribution', 'ColonisationConstructionDepot',
    'CommunityGoal', 'Cargo',
    // Nothing is built from it here, but a carrier market opened saves a snapshot (carrier-snapshots.mjs)
    // that changes what's left on a Trade Orders project's orders, so the dashboard should refresh.
    'Market',
  ],
  ownedObjects: [
    { type: 'table', name: 'hauling_moves' },
    { type: 'table', name: 'hauling_depots' },
    { type: 'table', name: 'hauling_cruise_arrivals' },
    { type: 'table', name: 'hauling_community_goals' },
    { type: 'table', name: 'hauling_community_goal_commanders' },
  ],
  schemaSql: `
    CREATE TABLE IF NOT EXISTS hauling_moves (
      id              INTEGER PRIMARY KEY,
      commander_id    INTEGER NOT NULL REFERENCES commanders(id),
      entry_id        INTEGER NOT NULL,
      timestamp       TEXT NOT NULL,
      visit           INTEGER NOT NULL,   -- counts the commander's dockings: moves in one docking are one stop
      market_id       INTEGER,
      station_name    TEXT,
      station_type    TEXT,
      star_system     TEXT,
      kind            TEXT NOT NULL,      -- buy | sell | deliver (construction depot) | to_carrier | from_carrier | fuel (carrier's tank) | mission (handed in); a delivery in the 2025 colonisation beta has commodity "unknown"
      is_load         INTEGER NOT NULL,   -- 1: onto the ship, 0: off it
      commodity       TEXT NOT NULL,      -- internal key, e.g. ceramiccomposites
      commodity_name  TEXT NOT NULL,
      quantity        INTEGER NOT NULL,
      value           INTEGER,            -- credits paid (buy) or received (sell)
      cargo_capacity  INTEGER             -- the ship's cargo space, from its last loadout
    );
    CREATE INDEX IF NOT EXISTS idx_hauling_moves_time ON hauling_moves(timestamp);

    -- Each construction depot's progress, as last seen by any commander.
    CREATE TABLE IF NOT EXISTS hauling_depots (
      market_id     INTEGER PRIMARY KEY,
      progress      REAL,
      is_complete   INTEGER NOT NULL DEFAULT 0,
      is_failed     INTEGER NOT NULL DEFAULT 0,
      resources     TEXT NOT NULL,   -- JSON: [{ commodity, name, required, provided }]
      updated_at    TEXT NOT NULL
    );

    -- Community goals the commanders have seen, and each commander's part in them: hauling to a
    -- goal's station while it runs is that goal's project (see hauling-projects.mjs).
    CREATE TABLE IF NOT EXISTS hauling_community_goals (
      goal_id       INTEGER PRIMARY KEY,   -- the game's CGID
      title         TEXT,
      star_system   TEXT,
      market_name   TEXT,
      expiry        TEXT,
      first_seen    TEXT NOT NULL,
      is_complete   INTEGER NOT NULL DEFAULT 0,
      tier_reached  TEXT,
      top_tier      TEXT,
      updated_at    TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS hauling_community_goal_commanders (
      goal_id          INTEGER NOT NULL,
      commander_id     INTEGER NOT NULL REFERENCES commanders(id),
      contribution     INTEGER,
      percentile_band  INTEGER,
      is_in_top_rank   INTEGER NOT NULL DEFAULT 0,
      updated_at       TEXT NOT NULL,
      PRIMARY KEY (goal_id, commander_id)
    );

    -- Carrier jumps (with a commander aboard) into the Booze Cruise's systems, N0-N2: when the
    -- cruise happened, even without wine unloaded (see hauling-projects.mjs).
    CREATE TABLE IF NOT EXISTS hauling_cruise_arrivals (
      id            INTEGER PRIMARY KEY,
      commander_id  INTEGER NOT NULL REFERENCES commanders(id),
      timestamp     TEXT NOT NULL,
      star_system   TEXT NOT NULL,
      carrier_id    INTEGER            -- the carrier's market id; null when the journal doesn't say (on foot aboard)
    );
  `,

  createProcessor(database) {
    const insertMove = database.prepare(`
      INSERT INTO hauling_moves (commander_id, entry_id, timestamp, visit, market_id, station_name, station_type, star_system,
        kind, is_load, commodity, commodity_name, quantity, value, cargo_capacity)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    // The newest report wins; first_seen keeps the earliest.
    const upsertCommunityGoal = database.prepare(`
      INSERT INTO hauling_community_goals (goal_id, title, star_system, market_name, expiry, first_seen, is_complete, tier_reached, top_tier, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (goal_id) DO UPDATE SET
        first_seen = MIN(first_seen, excluded.first_seen),
        title = CASE WHEN excluded.updated_at >= updated_at THEN excluded.title ELSE title END,
        star_system = CASE WHEN excluded.updated_at >= updated_at THEN excluded.star_system ELSE star_system END,
        market_name = CASE WHEN excluded.updated_at >= updated_at THEN excluded.market_name ELSE market_name END,
        expiry = CASE WHEN excluded.updated_at >= updated_at THEN excluded.expiry ELSE expiry END,
        is_complete = CASE WHEN excluded.updated_at >= updated_at THEN excluded.is_complete ELSE is_complete END,
        tier_reached = CASE WHEN excluded.updated_at >= updated_at THEN excluded.tier_reached ELSE tier_reached END,
        top_tier = CASE WHEN excluded.updated_at >= updated_at THEN excluded.top_tier ELSE top_tier END,
        updated_at = MAX(updated_at, excluded.updated_at)
    `);
    const upsertCommunityGoalCommander = database.prepare(`
      INSERT INTO hauling_community_goal_commanders (goal_id, commander_id, contribution, percentile_band, is_in_top_rank, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (goal_id, commander_id) DO UPDATE SET contribution = excluded.contribution, percentile_band = excluded.percentile_band,
        is_in_top_rank = excluded.is_in_top_rank, updated_at = excluded.updated_at
      WHERE excluded.updated_at >= hauling_community_goal_commanders.updated_at
    `);
    const insertCruiseArrival = database.prepare('INSERT INTO hauling_cruise_arrivals (commander_id, timestamp, star_system, carrier_id) VALUES (?, ?, ?, ?)');
    // The newest report wins, whichever commander it came from.
    const upsertDepot = database.prepare(`
      INSERT INTO hauling_depots (market_id, progress, is_complete, is_failed, resources, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (market_id) DO UPDATE SET progress = excluded.progress, is_complete = excluded.is_complete,
        is_failed = excluded.is_failed, resources = excluded.resources, updated_at = excluded.updated_at
      WHERE excluded.updated_at >= hauling_depots.updated_at
    `);

    return ({ id: entryId, commanderId, event, timestamp, data }, moduleState) => {
      if (event === 'CarrierJump' && BOOZE_CRUISE_SYSTEMS.has(data.StarSystem)) insertCruiseArrival.run(commanderId, timestamp, data.StarSystem, data.MarketID ?? null);
      if (trackDockingState(event, data, moduleState)) {
        if (event === 'Docked' || ((event === 'Location' || event === 'CarrierJump') && data.Docked)) {
          moduleState.set(VISIT_STATE_KEY, (moduleState.get(VISIT_STATE_KEY) ?? 0) + 1);
        }
        return;
      }

      const addMove = ({ marketId, kind, isLoad, commodity, commodityName, quantity, value = null }) => {
        if (!(quantity > 0) || !commodity) return;
        // An unload the journal says (not one worked out from the hold emptying, which can come in parts).
        if (!isLoad && commodity !== UNKNOWN_CARGO) moduleState.set(UNLOAD_VISIT_STATE_KEY, moduleState.get(VISIT_STATE_KEY) ?? 0);
        const docked = getDockedLocation(moduleState);
        // The docking's station, when it's the market the move was at.
        const station = docked && (marketId === undefined || marketId === null || docked.marketId === marketId) ? docked : null;
        insertMove.run(
          commanderId, entryId, timestamp, moduleState.get(VISIT_STATE_KEY) ?? 0,
          marketId ?? station?.marketId ?? null, station?.stationName ?? null, station?.stationType ?? null, station?.starSystem ?? null,
          kind, isLoad ? 1 : 0, commodity, commodityName, quantity, value, moduleState.get(CARGO_CAPACITY_STATE_KEY) ?? null,
        );
      };

      switch (event) {
        case 'Loadout':
          if (Number.isFinite(data.CargoCapacity)) moduleState.set(CARGO_CAPACITY_STATE_KEY, data.CargoCapacity);
          return;

        // The 2025 colonisation beta wrote nothing when cargo was delivered to a construction site:
        // the hold just emptied while docked there. So until a commander's journals have shown a
        // ColonisationContribution, cargo leaving the ship at a depot is a delivery of "unknown
        // cargo" (the trip takes its commodities from where it was loaded). Once they have, the
        // event says it, and Cargo (sometimes written before it) is left alone.
        case 'Cargo': {
          if (data.Vessel !== 'Ship' || !Number.isFinite(data.Count)) return;
          const previousCount = moduleState.get(CARGO_COUNT_STATE_KEY);
          moduleState.set(CARGO_COUNT_STATE_KEY, data.Count);
          const docked = getDockedLocation(moduleState);
          if (moduleState.get(HAS_CONTRIBUTED_STATE_KEY) || !docked || !isConstructionDepot(docked)) return;
          // Already unloaded in this docking (sold to the colonisation ship's market, say): the drop is that.
          if (moduleState.get(UNLOAD_VISIT_STATE_KEY) === moduleState.get(VISIT_STATE_KEY)) return;
          if (Number.isFinite(previousCount) && data.Count < previousCount) {
            addMove({ marketId: docked.marketId, kind: 'deliver', isLoad: false, commodity: UNKNOWN_CARGO, commodityName: 'Cargo', quantity: previousCount - data.Count });
          }
          return;
        }

        case 'MarketBuy':
        case 'MarketSell': {
          const isPurchase = event === 'MarketBuy';
          const commodity = getCommodityKey(data.Type);
          addMove({
            marketId: data.MarketID,
            kind: isPurchase ? 'buy' : 'sell',
            isLoad: isPurchase,
            commodity,
            commodityName: getCommodityDisplayName(data.Type_Localised, commodity),
            quantity: data.Count,
            value: (isPurchase ? data.TotalCost : data.TotalSale) ?? null,
          });
          return;
        }

        case 'CargoTransfer': {
          // Only to and from a carrier docked at (not an SRV or fighter).
          const docked = getDockedLocation(moduleState);
          if (!docked || !CARRIER_STATION_TYPES.has(docked.stationType)) return;
          for (const transfer of data.Transfers ?? []) {
            if (transfer.Direction !== 'tocarrier' && transfer.Direction !== 'toship') continue;
            const commodity = getCommodityKey(transfer.Type);
            addMove({
              marketId: docked.marketId,
              kind: transfer.Direction === 'toship' ? 'from_carrier' : 'to_carrier',
              isLoad: transfer.Direction === 'toship',
              commodity,
              commodityName: getCommodityDisplayName(transfer.Type_Localised, commodity),
              quantity: transfer.Count,
            });
          }
          return;
        }

        // Tritium put in the carrier's fuel tank: unloaded there, though not into a market.
        case 'CarrierDepositFuel':
          addMove({ marketId: data.CarrierID, kind: 'fuel', isLoad: false, commodity: 'tritium', commodityName: 'Tritium', quantity: data.Amount });
          return;

        case 'CommunityGoal':
          for (const goal of data.CurrentGoals ?? []) {
            if (!Number.isSafeInteger(goal.CGID)) continue;
            upsertCommunityGoal.run(goal.CGID, goal.Title?.trim() ?? null, goal.SystemName ?? null, goal.MarketName ?? null, goal.Expiry ?? null,
              timestamp, goal.IsComplete ? 1 : 0, goal.TierReached ?? null, goal.TopTier?.Name ?? null, timestamp);
            upsertCommunityGoalCommander.run(goal.CGID, commanderId, goal.PlayerContribution ?? null, goal.PlayerPercentileBand ?? null,
              goal.PlayerInTopRank ? 1 : 0, timestamp);
          }
          return;

        // Cargo handed in for a mission (mining, delivery, source): unloaded, though not to a market.
        case 'CargoDepot': {
          if (data.UpdateType !== 'Deliver') return;
          const commodity = getCommodityKey(data.CargoType);
          addMove({
            marketId: data.EndMarketID || undefined,
            kind: 'mission',
            isLoad: false,
            commodity,
            commodityName: getCommodityDisplayName(data.CargoType_Localised, commodity),
            quantity: data.Count,
          });
          return;
        }

        case 'ColonisationContribution':
          moduleState.set(HAS_CONTRIBUTED_STATE_KEY, true);
          for (const contribution of data.Contributions ?? []) {
            const commodity = getCommodityKey(contribution.Name);
            addMove({
              marketId: data.MarketID,
              kind: 'deliver',
              isLoad: false,
              commodity,
              commodityName: getCommodityDisplayName(contribution.Name_Localised, commodity),
              quantity: contribution.Amount,
            });
          }
          return;

        case 'ColonisationConstructionDepot': {
          if (!Number.isSafeInteger(data.MarketID)) return;
          const resources = (data.ResourcesRequired ?? []).map((resource) => {
            const commodity = getCommodityKey(resource.Name);
            return {
              commodity,
              name: getCommodityDisplayName(resource.Name_Localised, commodity),
              required: resource.RequiredAmount ?? 0,
              provided: resource.ProvidedAmount ?? 0,
            };
          });
          upsertDepot.run(data.MarketID, data.ConstructionProgress ?? null, data.ConstructionComplete ? 1 : 0, data.ConstructionFailed ? 1 : 0,
            JSON.stringify(resources), timestamp);
          return;
        }
      }
    };
  },

  createRouter(database) {
    const router = Router();
    const getProjects = createHaulingProjectSource(database);

    // GET /api/stats/hauling/projects?commander=
    // Every project (worked out, and the user's own) the commander took part in, newest first, as
    // summaries: { projects: [...] }, each with isCurrent.
    router.get('/projects', (request, response) => {
      const commanderId = getCommanderIdFilter(request.query);
      const projects = getProjects()
        .filter((project) => !project.isHidden || request.query.hidden === 'true')
        .filter((project) => commanderId === null || project.commanderIds.includes(commanderId) || (project.isManual && project.commanderId === null))
        .map((project) => summarizeProject(project, { includeTrips: false }));
      response.json({ projects });
    });

    // GET /api/stats/hauling/projects/:key -> one project with its trips
    router.get('/projects/:key', (request, response) => {
      const project = getProjects().find((candidate) => candidate.key === request.params.key);
      if (!project) return response.status(404).json({ error: 'No such project.' });
      response.json({ project: summarizeProject(project, { includeTrips: true }) });
    });

    return router;
  },
});

/**
 * Works projects out from the moves and the user's choices, again only when either has changed (or
 * after a minute, as whether a project is current depends on the time). Also used by the routes
 * that save the user's choices (src/server/routes/hauling-project-routes.mjs), to save a found
 * project's trips with them.
 * @returns {() => object[]} the projects, as detectHaulingProjects gives them
 */
export function createHaulingProjectSource(database) {
  const selectVersion = database.prepare(`
    SELECT (SELECT COALESCE(MAX(id), 0) || ':' || COUNT(*) FROM hauling_moves)
      || '|' || (SELECT COALESCE(MAX(updated_at), '') || ':' || COUNT(*) FROM hauling_depots)
      || '|' || (SELECT COALESCE(MAX(updated_at), '') || ':' || COUNT(*) FROM hauling_projects)
      || '|' || (SELECT COALESCE(MAX(updated_at), '') || ':' || COUNT(*) FROM hauling_project_overrides)
      || '|' || (SELECT COUNT(*) FROM market_directory_entries)
      || '|' || (SELECT COUNT(*) FROM hauling_cruise_arrivals)
      || '|' || (SELECT COUNT(*) FROM carrier_commanders WHERE relationship = 'owner')
      || '|' || (SELECT COALESCE(MAX(updated_at), '') FROM hauling_community_goal_commanders)
      || '|' || (SELECT COALESCE(MAX(taken_at), '') || ':' || COUNT(*) FROM carrier_snapshots) AS version
  `);
  const selectMoves = database.prepare(`
    SELECT hauling_moves.id, hauling_moves.commander_id AS commanderId, commanders.name AS commanderName, hauling_moves.timestamp,
      hauling_moves.visit, hauling_moves.market_id AS marketId, hauling_moves.kind, hauling_moves.is_load AS isLoad,
      hauling_moves.commodity, hauling_moves.commodity_name AS commodityName, hauling_moves.quantity, hauling_moves.value,
      hauling_moves.cargo_capacity AS cargoCapacity,
      hauling_moves.station_name AS stationName, hauling_moves.station_type AS stationType, hauling_moves.star_system AS starSystem
    FROM hauling_moves JOIN commanders ON commanders.id = hauling_moves.commander_id
    ORDER BY hauling_moves.timestamp, hauling_moves.id
  `);
  const selectMarkets = database.prepare(`
    SELECT market_id AS marketId, station_name AS stationName, station_type AS stationType, star_system AS starSystem,
      carrier_name AS carrierName, callsign, is_carrier AS isCarrier, display_name AS displayName
    FROM market_directory WHERE market_id IN (SELECT DISTINCT market_id FROM hauling_moves)
  `);
  const selectDepots = database.prepare('SELECT market_id AS marketId, progress, is_complete AS isComplete, is_failed AS isFailed, resources, updated_at AS updatedAt FROM hauling_depots');
  const selectManualProjects = database.prepare(`
    SELECT hauling_projects.id, hauling_projects.title, hauling_projects.commander_id AS commanderId, commanders.name AS commanderName,
      hauling_projects.start_at AS startAt, hauling_projects.end_at AS endAt
    FROM hauling_projects LEFT JOIN commanders ON commanders.id = hauling_projects.commander_id
    ORDER BY hauling_projects.id   -- overlapping ones: the hauling goes to the one made first
  `);
  // Goals a commander took part in, with each commander's part.
  const selectCommunityGoals = database.prepare(`
    SELECT goals.goal_id AS goalId, goals.title, goals.star_system AS starSystem, goals.market_name AS marketName, goals.expiry,
      goals.first_seen AS firstSeen, goals.is_complete AS isComplete, goals.tier_reached AS tierReached, goals.top_tier AS topTier,
      json_group_array(json_object('commanderId', parts.commander_id, 'commanderName', commanders.name, 'contribution', parts.contribution,
        'percentileBand', parts.percentile_band, 'isInTopRank', parts.is_in_top_rank)) AS commanders
    FROM hauling_community_goals AS goals
    JOIN hauling_community_goal_commanders AS parts ON parts.goal_id = goals.goal_id AND parts.contribution > 0
    JOIN commanders ON commanders.id = parts.commander_id
    GROUP BY goals.goal_id
  `);
  // The carriers module's: carriers a commander owns (not squadron carriers).
  const selectOwnCarriers = database.prepare("SELECT DISTINCT carrier_id AS carrierId FROM carrier_commanders WHERE relationship = 'owner'");
  const selectCruiseArrivals = database.prepare('SELECT timestamp, carrier_id AS carrierId FROM hauling_cruise_arrivals ORDER BY timestamp');
  // What a carrier hauled to or from had on its orders: its newest snapshot in a project's time
  // (hauling-projects.mjs addOrdersLeft), the only one read for it. Of two in the same second, the
  // one saved last, as carrier-snapshots.mjs takes it.
  const selectNewestCarrierSnapshot = database.prepare(`
    SELECT id, taken_at AS takenAt, covers_all_cargo AS coversAllCargo, commodities FROM carrier_snapshots
    WHERE carrier_id = ? AND taken_at >= ? AND taken_at <= ? ORDER BY taken_at DESC, id DESC LIMIT 1
  `);
  const findCarrierSnapshot = (carrierId, fromMs, untilMs) => {
    // Journal times sort as text; with no end, anything from fromMs on.
    const row = selectNewestCarrierSnapshot.get(carrierId, toJournalTimestamp(fromMs), Number.isFinite(untilMs) ? toJournalTimestamp(untilMs) : '9999');
    return row ? { id: row.id, takenAtMs: Date.parse(row.takenAt), coversAllCargo: Boolean(row.coversAllCargo), commodities: JSON.parse(row.commodities) } : null;
  };
  const selectOverrides = database.prepare('SELECT project_key AS projectKey, title, is_hidden AS isHidden, is_ended AS isEnded, trip_ids AS tripIds FROM hauling_project_overrides');

  let cached = { version: null, computedAt: 0, projects: [] };
  return () => {
    const { version } = selectVersion.get();
    const now = Date.now();
    if (cached.version !== version || now - cached.computedAt > 60_000) {
      const ownCarrierIds = new Set(selectOwnCarriers.all().map((carrier) => carrier.carrierId));
      const projects = detectHaulingProjects({
        moves: selectMoves.all(),
        markets: new Map(selectMarkets.all().map((market) => [market.marketId, market])),
        depots: new Map(selectDepots.all().map((depot) => [depot.marketId, { ...depot, resources: JSON.parse(depot.resources) }])),
        manualProjects: selectManualProjects.all(),
        overrides: new Map(selectOverrides.all().map((override) => [override.projectKey, { ...override, tripIds: override.tripIds ? JSON.parse(override.tripIds) : [] }])),
        cruiseArrivals: selectCruiseArrivals.all().map((arrival) => ({
          timeMs: Date.parse(arrival.timestamp),
          // A carrier the journal doesn't name counts as someone else's: commanders without a carrier ride along.
          isOwnCarrier: arrival.carrierId !== null && ownCarrierIds.has(arrival.carrierId),
        })),
        ownCarrierIds,
        findCarrierSnapshot,
        communityGoals: selectCommunityGoals.all().map((goal) => ({ ...goal, commanders: JSON.parse(goal.commanders) })),
        now,
      });
      cached = { version, computedAt: now, projects };
    }
    return cached.projects;
  };
}
