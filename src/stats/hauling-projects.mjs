/**
 * Hauling projects: runs of loads carried to or from one place, worked out from the hauling
 * module's cargo moves (see modules/hauling.mjs), plus the ones the user makes by giving a time span.
 *
 * Worked out in four steps, checked against two years of the user's journals (colonisation builds,
 * PTN Booze Cruises, carrier trade orders):
 * 1. Stops: a commander's moves in one docking, onto the ship or off it, are one stop. A stop
 *    smaller than a load (a quarter of the ship's cargo space, at least 16 t) is left out, so gifts
 *    and top-ups don't make projects.
 * 2. Trips: a stop unloading is joined to the commander's last load before it (within a few hours)
 *    that had one of its commodities. A load nothing was unloaded from is no trip: hauling is
 *    taking cargo somewhere.
 *    Tritium put in a carrier's tank, and cargo handed in for a mission, use their loads up but are
 *    no trips: filling a depot and doing missions aren't hauling projects (the Depots and Missions
 *    pages have them), and neither is cargo taken off and put back at the same place.
 * 3. Hubs: every trip has a pickup and a drop-off; a project is about the one that repeats (wine is
 *    bought at one station and sold to many carriers; a construction depot takes cargo from several
 *    carriers). Each end's trips are split where nothing happened there for PROJECT_GAP_MS (the one
 *    rule for every kind of project: the user adjusts the odd one by changing its times), and a
 *    trip goes to the end with more trips, so it belongs to one project only. Ends left with fewer
 *    than MINIMUM_TRIPS make no project. Hubs are shared by commanders: two commanders hauling to
 *    the same depot at the same time are one project.
 * 4. Names: construction depots are colonisation builds, and a carrier filled for one shortly before
 *    is its loading; wine is a Booze Cruise (bought at a station: the prep, sold at a station: the
 *    cruise itself), and so is wine and tritium carried for the fleet where it loads (the prep). The
 *    rest are named by what was carried and where.
 *
 * A project the user made takes every stop of its commander(s) in its time span, and those stops
 * are left out of the found ones.
 */
import { toJournalTimestamp as toTimestamp } from '../journals/journal-timestamp.mjs';

const MINIMUM_LOAD_TONNES = 16;
const MINIMUM_LOAD_SHARE_OF_HOLD = 0.25;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** How long cargo can be carried between being loaded and unloaded, for the two to be one trip. */
const TRIP_WINDOW_MS = 6 * HOUR_MS;
/**
 * A gap this long with no trips ends a project, and a found project is current until then (while
 * it could still go on). Measured on the user's projects: 92% of the gaps between trips are within
 * a session, most of the rest under two days (the next day, the next evening); longer ones were
 * nearly all separate errands joined up (a carrier topped up with tritium every few days).
 */
const PROJECT_GAP_MS = 2 * DAY_MS;
const MINIMUM_TRIPS = 3;
/**
 * A delivery the journal doesn't say the cargo of (the 2025 colonisation beta: the hold just emptied
 * at the construction site); its trip carries what was loaded for it.
 */
export const UNKNOWN_CARGO = 'unknown';
/** Never hauled: limpets are the ship's own kit, moved to and from carriers along with the cargo. */
const IGNORED_COMMODITIES = new Set(['drones']);
/** Moves that use cargo up without taking it anywhere: a carrier's tank filled, a mission handed in. */
const USED_UP_KINDS = new Set(['fuel', 'mission']);
/** Loading a carrier counts toward a build if it ended at most this long before the build started. */
const BUILD_LOADING_LEAD_MS = 30 * DAY_MS;
/** Trips this close together count as one stretch of hauling, for the active time and the rate. */
const ACTIVE_GAP_MS = HOUR_MS;

/** Prep up to this long before a cruise is for that cruise. */
const BOOZE_CRUISE_PREP_LEAD_MS = 60 * DAY_MS;
/**
 * Carrier arrivals in N0-N2 this close together are one cruise: any number riding someone else's
 * carrier, at least this many on the commanders' own (findCruises).
 */
const CRUISE_ARRIVAL_GAP_MS = 4 * DAY_MS;
const MINIMUM_CRUISE_ARRIVALS = 5;
/** Prep carries wine or tritium for the fleet: at least this many carriers, not the commanders' own. */
const MINIMUM_PREP_CARRIERS = 2;
/** Cruises have been three weeks to two months apart; arrivals sooner after one are carriers moving about. */
const MINIMUM_DAYS_BETWEEN_CRUISES_MS = 14 * DAY_MS;
const BOOZE_CRUISE_COMMODITY = 'wine';
const BOOZE_CRUISE_FUEL_COMMODITY = 'tritium';
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * @param {object} input
 * @param {object[]} input.moves          hauling_moves rows, oldest first
 * @param {Map<number, object>} input.markets   market directory rows by market id
 * @param {Map<number, object>} input.depots    construction depots by market id
 * @param {object[]} input.manualProjects  the user's own projects
 * @param {Map<string, object>} input.overrides  the user's changes to found projects, by key
 * @param {{ timeMs: number, isOwnCarrier: boolean }[]} [input.cruiseArrivals]  commanders arriving in N0-N2 aboard a carrier
 * @param {Set<number>} [input.ownCarrierIds]   market ids of the carriers the commanders own
 * @param {(carrierId: number, fromMs: number, untilMs: number) => ({ id: number, takenAtMs: number, coversAllCargo?: boolean, commodities: object[] } | null)} [input.findCarrierSnapshot]
 *   a carrier's newest market snapshot (Market.json's or Frontier's API's) taken in that time, or null
 * @param {object[]} [input.communityGoals]     goals a commander contributed to, with each commander's part
 * @param {number} input.now              ms since the epoch
 * @returns {object[]} projects, newest first
 */
export function detectHaulingProjects({
  moves, markets, depots, manualProjects, overrides, cruiseArrivals = [], ownCarrierIds = new Set(), findCarrierSnapshot = () => null, communityGoals = [], now,
}) {
  const describeMarket = createMarketDescriber(markets, depots);
  const stops = buildStops(moves, describeMarket);

  const manual = manualProjects.map((manualProject) => ({
    ...manualProject,
    startMs: Date.parse(manualProject.startAt),
    endMs: manualProject.endAt ? Date.parse(manualProject.endAt) : Infinity,
    stops: [],
  }));
  const unclaimedStops = [];
  for (const stop of stops) {
    const claimant = manual.find((manualProject) => (manualProject.commanderId === null || manualProject.commanderId === stop.commanderId)
      && stop.startMs >= manualProject.startMs && stop.startMs <= manualProject.endMs);
    if (claimant) claimant.stops.push(stop);
    else unclaimedStops.push(stop);
  }

  // Hauling for a community goal is that goal's project, however it's spread out; the rest is
  // grouped by where it went.
  const { goalProjects, otherTrips } = claimCommunityGoalTrips(buildTrips(unclaimedStops), communityGoals);
  const foundProjects = findProjects(otherTrips, describeMarket);
  nameFoundProjects(foundProjects, { depots, cruiseArrivals, ownCarrierIds });
  const allFound = [...foundProjects, ...goalProjects];
  const overrideOf = matchOverrides(allFound, overrides);
  const projects = [
    ...allFound.map((project) => addOrdersLeft(finishFoundProject(project, overrideOf.get(project), depots, now), findCarrierSnapshot)),
    ...manual.map((manualProject) => finishManualProject(manualProject, buildTrips(manualProject.stops), now)),
  ];
  return projects.sort((first, second) => second.lastActivityMs - first.lastActivityMs);
}

/**
 * A trip's id, the same every time projects are worked out: who made it and when its pickup and
 * drop-off were.
 */
export function getTripId(trip) {
  return [trip.commanderId, trip.source ? toTimestamp(trip.source.startMs) : '', trip.destination ? toTimestamp(trip.destination.startMs) : ''].join('|');
}

/**
 * The user's changes (title, finished, hidden) for each found project. A project's key is its hub,
 * direction and first trip, and more hauling can change those (the other end turns out to be the
 * one in common, or a pause splits it); a change saved under a key no project has now goes to the
 * project holding most of the trips it was saved with. A change saved under a project's own key
 * comes first, and when several want one project, the one sharing most trips with it wins.
 */
function matchOverrides(projects, overrides) {
  const overrideOf = new Map();
  const projectsByKey = new Map(projects.map((project) => [project.key, project]));
  for (const [key, override] of overrides) {
    const project = projectsByKey.get(key);
    if (project) overrideOf.set(project, override);
  }

  const projectOfTrip = new Map();
  for (const project of projects) for (const trip of project.trips) projectOfTrip.set(getTripId(trip), project);
  const claims = [];
  for (const [key, override] of overrides) {
    if (projectsByKey.has(key) || !override.tripIds?.length) continue;
    const shared = new Map();
    for (const tripId of override.tripIds) {
      const project = projectOfTrip.get(tripId);
      if (project) shared.set(project, (shared.get(project) ?? 0) + 1);
    }
    for (const [project, count] of shared) claims.push({ project, override, count });
  }
  // Most trips in common first; each project and each change used once.
  const usedOverrides = new Set();
  for (const claim of claims.sort((first, second) => second.count - first.count)) {
    if (overrideOf.has(claim.project) || usedOverrides.has(claim.override)) continue;
    overrideOf.set(claim.project, claim.override);
    usedOverrides.add(claim.override);
  }
  return overrideOf;
}

/**
 * Trips for community goals: cargo dropped at a goal's station while it ran (from a day before a
 * commander first saw it, as the journal may only mention it after signing up, until it ended).
 * A station can have a trade and a combat goal at once; trade goals count tonnes and combat goals
 * credits, so a trip goes to the goal whose commanders' contribution is nearest the tonnes taken
 * there. Even one trip makes a goal's project, unlike other projects (MINIMUM_TRIPS): the journal
 * names the goal, so it's no guess, and it's where the commanders' part in it is shown.
 */
function claimCommunityGoalTrips(trips, communityGoals) {
  const normalize = (name) => String(name ?? '').trim().toLowerCase();
  const goals = communityGoals.map((goal) => ({
    ...goal,
    startMs: Date.parse(goal.firstSeen) - DAY_MS,
    endMs: goal.expiry ? Date.parse(goal.expiry) : Date.parse(goal.firstSeen) + 30 * DAY_MS,
    contribution: goal.commanders.reduce((total, commander) => total + (commander.contribution ?? 0), 0),
    candidates: [],
  }));
  const candidatesOfTrip = new Map();
  for (const trip of trips) {
    const destination = trip.destination;
    if (!destination || destination.market.isCarrier) continue;
    const matching = goals.filter((goal) => normalize(goal.marketName) === normalize(destination.market.name)
      && normalize(goal.starSystem) === normalize(destination.starSystem ?? destination.market.starSystem)
      && trip.startMs >= goal.startMs && trip.startMs <= goal.endMs);
    for (const goal of matching) goal.candidates.push(trip);
    if (matching.length) candidatesOfTrip.set(trip, matching);
  }
  const tonnesOf = (goal) => goal.candidates.reduce((total, trip) => total + trip.tonnes, 0) || 1;
  const nearness = (goal) => Math.abs(Math.log((goal.contribution || 1) / tonnesOf(goal)));
  const claimed = new Map();
  for (const [trip, matching] of candidatesOfTrip) {
    const goal = matching.reduce((best, candidate) => (nearness(candidate) < nearness(best) ? candidate : best));
    claimed.set(goal, [...(claimed.get(goal) ?? []), trip]);
  }

  const goalProjects = [];
  const claimedTrips = new Set();
  for (const [goal, goalTrips] of claimed) {
    goalTrips.sort((first, second) => first.startMs - second.startMs);
    for (const trip of goalTrips) claimedTrips.add(trip);
    const hub = goalTrips[0].destination.market;
    goalProjects.push({
      hub,
      hubIsLoad: false,
      trips: goalTrips,
      key: `${hub.marketId}:unload:${toTimestamp(goalTrips[0].startMs)}`,
      startMs: goalTrips[0].startMs,
      lastActivityMs: Math.max(...goalTrips.map((trip) => trip.endMs)),
      kind: 'community_goal',
      autoTitle: `Community Goal: ${goal.title}`,
      communityGoal: goal,
    });
  }
  return { goalProjects, otherTrips: trips.filter((trip) => !claimedTrips.has(trip)) };
}

/** Moves grouped into stops (one docking, one direction), keeping only those the size of a load. */
function buildStops(moves, describeMarket) {
  const stops = [];
  const openStops = new Map();
  for (const move of moves) {
    if (IGNORED_COMMODITIES.has(move.commodity)) continue;
    // Tritium put in a carrier's tank, and cargo handed in for a mission, are stops of their own: they
    // use loads up but make no trip (buildTrips).
    const isUsedUp = USED_UP_KINDS.has(move.kind);
    const stopKey = `${move.commanderId}|${move.visit}|${move.marketId}|${move.isLoad}|${isUsedUp}`;
    let stop = openStops.get(stopKey);
    if (!stop) {
      stop = {
        commanderId: move.commanderId,
        commanderName: move.commanderName,
        marketId: move.marketId,
        isLoad: Boolean(move.isLoad),
        isUsedUp,
        market: describeMarket(move),
        // Where it was then: carriers move, so the directory's system is only where it is now.
        starSystem: move.starSystem ?? null,
        startMs: Date.parse(move.timestamp),
        endMs: Date.parse(move.timestamp),
        tonnes: 0,
        value: 0,
        cargoCapacity: null,
        kinds: new Set(),
        commodities: new Map(),
      };
      openStops.set(stopKey, stop);
      stops.push(stop);
    }
    stop.endMs = Date.parse(move.timestamp);
    stop.tonnes += move.quantity;
    stop.value += move.value ?? 0;
    stop.cargoCapacity = Math.max(stop.cargoCapacity ?? 0, move.cargoCapacity ?? 0) || null;
    stop.kinds.add(move.kind);
    const commodity = stop.commodities.get(move.commodity) ?? { commodity: move.commodity, name: move.commodityName, tonnes: 0 };
    commodity.tonnes += move.quantity;
    stop.commodities.set(move.commodity, commodity);
  }
  // Kept whatever their size: a tank topped up, or a mission handed, in small amounts still uses the load up.
  return stops.filter((stop) => stop.isUsedUp || stop.tonnes >= Math.max(MINIMUM_LOAD_TONNES, MINIMUM_LOAD_SHARE_OF_HOLD * (stop.cargoCapacity ?? 0)));
}

/**
 * Stops joined into trips: each unload with the commander's latest load before it that carried
 * one of its commodities (any, for a delivery of unknown cargo). An unload without a load is a trip
 * without a pickup (mined cargo, or bought too long before); a load nothing was unloaded from is no
 * trip: hauling is taking cargo somewhere (an alt keeping tritium in its hold for its carrier's
 * tank, say, never delivers it).
 */
function buildTrips(stops) {
  const trips = [];
  const loadsByCommander = new Map();
  for (const stop of [...stops].sort((first, second) => first.startMs - second.startMs)) {
    const loads = loadsByCommander.get(stop.commanderId) ?? [];
    loadsByCommander.set(stop.commanderId, loads);
    if (stop.isLoad) {
      loads.push(stop);
      continue;
    }
    let source = null;
    for (let index = loads.length - 1; index >= 0; index -= 1) {
      const load = loads[index];
      if (stop.startMs - load.endMs > TRIP_WINDOW_MS) break;
      if ([...stop.commodities.keys()].some((commodity) => commodity === UNKNOWN_CARGO || load.commodities.has(commodity))) {
        source = load;
        break;
      }
    }
    // Filling a carrier's tank and handing in a mission aren't hauling projects (the Depots and
    // Missions pages have them), and cargo taken off and put back at the same place went nowhere.
    if (stop.isUsedUp || source?.marketId === stop.marketId) continue;
    trips.push(createTrip(source, stop));
  }
  return trips.sort((first, second) => first.startMs - second.startMs);
}

/** A trip to a drop-off, from its pickup if known. */
function createTrip(source, destination) {
  // Unknown cargo delivered: it was what had been loaded.
  const isCargoUnknown = destination.commodities.has(UNKNOWN_CARGO);
  return {
    commanderId: destination.commanderId,
    commanderName: destination.commanderName,
    source,
    destination,
    startMs: (source ?? destination).startMs,
    endMs: destination.endMs,
    tonnes: destination.tonnes,
    commodities: isCargoUnknown && source ? source.commodities : destination.commodities,
    // The run of trips each end is in (findProjects).
    runs: new Map(),
  };
}

/** Trips grouped by the end that repeats (step 3 above). */
function findProjects(trips, describeMarket) {
  const endKey = (stop) => `${stop.marketId}|${stop.isLoad ? 'load' : 'unload'}`;
  const ends = (trip) => [trip.source, trip.destination].filter((stop) => stop && stop.marketId !== null);

  // Each end's trips (trips are oldest first), split into runs where nothing happened there for
  // PROJECT_GAP_MS. A stop is one end of each trip it's in, so the run is kept per trip and stop.
  const lastRunByEnd = new Map();
  for (const trip of trips) {
    for (const stop of ends(trip)) {
      const key = endKey(stop);
      let run = lastRunByEnd.get(key);
      if (run && trip.startMs - run.lastMs <= PROJECT_GAP_MS) {
        run.trips.push(trip);
        run.lastMs = Math.max(run.lastMs, trip.endMs);
      } else {
        run = { hubStop: stop, trips: [trip], lastMs: trip.endMs };
        lastRunByEnd.set(key, run);
      }
      trip.runs.set(stop, run);
    }
  }
  const getRun = (trip, stop) => trip.runs.get(stop);

  // A depot is always the hub of a trip to it; otherwise the busier end, the drop-off on a tie.
  const preference = (trip, stop) => {
    const run = getRun(trip, stop);
    return [stop.market.isDepot ? 1 : 0, run.trips.length, stop === trip.destination ? 1 : 0];
  };
  const isBetter = (first, second) => {
    for (let index = 0; index < first.length; index += 1) if (first[index] !== second[index]) return first[index] > second[index];
    return false;
  };
  const assigned = new Map();
  for (const trip of trips) {
    const candidates = ends(trip);
    if (candidates.length === 0) continue;
    const best = candidates.reduce((first, second) => (isBetter(preference(trip, second), preference(trip, first)) ? second : first));
    assigned.set(trip, getRun(trip, best));
  }
  // Trips whose hub has too few go to their other end, when that one has enough.
  const countAssigned = () => {
    const counts = new Map();
    for (const run of assigned.values()) counts.set(run, (counts.get(run) ?? 0) + 1);
    return counts;
  };
  let counts = countAssigned();
  for (const trip of trips) {
    const run = assigned.get(trip);
    if (!run || counts.get(run) >= MINIMUM_TRIPS) continue;
    const other = ends(trip).map((stop) => getRun(trip, stop)).find((candidate) => candidate !== run && counts.get(candidate) >= MINIMUM_TRIPS);
    if (other) assigned.set(trip, other);
  }
  counts = countAssigned();

  const projects = new Map();
  for (const trip of trips) {
    const run = assigned.get(trip);
    if (!run || counts.get(run) < MINIMUM_TRIPS) continue;
    if (!projects.has(run)) {
      projects.set(run, { hub: describeMarket({ marketId: run.hubStop.marketId }), hubIsLoad: run.hubStop.isLoad, trips: [] });
    }
    projects.get(run).trips.push(trip);
  }
  return [...projects.values()].map((project) => ({
    ...project,
    key: `${project.hub.marketId}:${project.hubIsLoad ? 'load' : 'unload'}:${toTimestamp(project.trips[0].startMs)}`,
    startMs: project.trips[0].startMs,
    lastActivityMs: Math.max(...project.trips.map((trip) => trip.endMs)),
  }));
}

/**
 * Names found projects, links carrier loading to builds and Booze Cruise prep to its cruise, and
 * merges the parts of one prep.
 */
function nameFoundProjects(projects, { depots, cruiseArrivals, ownCarrierIds }) {
  const builds = projects.filter((project) => project.hub.isDepot);
  for (const build of builds) {
    build.kind = 'colonisation';
    build.autoTitle = `Colonization Build ${build.hub.name} - ${build.hub.starSystem ?? 'Unknown System'}`;
    build.depot = depots.get(build.hub.marketId) ?? null;
  }

  // When each cruise was: commanders arriving in N0-N2 aboard a carrier (findCruises). Wine bought
  // from carriers and sold at a station (Rackham's Peak) is the cruise's own project, when there is
  // one; without arrivals (a commander who flew there in their own ship) it marks the cruise by itself.
  const cruises = findCruises(cruiseArrivals);
  for (const project of projects) {
    if (project.kind || project.hub.isCarrier || project.hubIsLoad) continue;
    if (getMainCommodity(project) !== BOOZE_CRUISE_COMMODITY || !getOtherEnds(project).some((market) => market.isCarrier)) continue;
    project.kind = 'booze_cruise';
    project.autoTitle = `Booze Cruise - ${formatMonth(project.startMs)}`;
    const cruise = cruises.find((candidate) => !candidate.project
      && project.startMs >= candidate.startMs - DAY_MS && project.startMs <= candidate.endMs + CRUISE_ARRIVAL_GAP_MS);
    if (cruise) cruise.project = project;
    else cruises.push({ startMs: project.startMs, endMs: project.lastActivityMs, project });
  }
  cruises.sort((first, second) => first.startMs - second.startMs);
  const loadingSystems = findLoadingSystems(projects);

  for (const project of projects) {
    if (project.kind) continue;

    // Filling a carrier that then supplied a build: the build's loading.
    if (project.hub.isCarrier && !project.hubIsLoad) {
      const build = builds.find((candidate) => candidate.startMs >= project.startMs
        && candidate.startMs - project.lastActivityMs <= BUILD_LOADING_LEAD_MS
        && candidate.trips.some((trip) => trip.source?.marketId === project.hub.marketId));
      if (build) {
        project.kind = 'colonisation_loading';
        project.autoTitle = `${build.autoTitle} (Loading)`;
        // A build can be loaded for in several stretches, days apart: each links to it, and it to each.
        linkProjects(project, build);
        continue;
      }
    }

    // Possibly prep: whether it is depends on the other carriers loaded around then (below).
    if (isPrepCandidate(project, loadingSystems)) {
      project.kind = 'booze_cruise_prep';
      continue;
    }
    nameOrdinaryProject(project);
  }

  // A prep's parts (wine bought at a station, tritium and wine carried between carriers) are found
  // apart, at different hubs, and a busy hub's run can go on through several cruises. So the prep
  // trips are regrouped by the cruise each came before or during (a hub's trips after a cruise
  // belong to the next one); trips with no cruise after them yet are one prep while they're within
  // PROJECT_GAP_MS of each other.
  const prepParts = projects.filter((project) => project.kind === 'booze_cruise_prep');
  const prepTrips = prepParts.flatMap((part) => part.trips.map((trip) => ({ trip, part, hub: part.hub, hubIsLoad: part.hubIsLoad })))
    .sort((first, second) => first.trip.startMs - second.trip.startMs);
  const preps = [];
  let openPrep = null;
  for (const prepTrip of prepTrips) {
    // Before a cruise, or while it's going on (carriers still arriving).
    const cruise = cruises.find((candidate) => candidate.endMs + DAY_MS >= prepTrip.trip.startMs
      && candidate.startMs - prepTrip.trip.startMs <= BOOZE_CRUISE_PREP_LEAD_MS) ?? null;
    const isSamePrep = openPrep && (cruise ? openPrep.cruise === cruise : !openPrep.cruise && prepTrip.trip.startMs - openPrep.lastActivityMs <= PROJECT_GAP_MS);
    if (!isSamePrep) {
      openPrep = { hub: prepTrip.hub, hubIsLoad: prepTrip.hubIsLoad, extraHubs: new Map(), trips: [], partOfTrip: new Map(), cruise, lastActivityMs: 0 };
      preps.push(openPrep);
    }
    openPrep.trips.push(prepTrip.trip);
    openPrep.partOfTrip.set(prepTrip.trip, prepTrip.part);
    openPrep.lastActivityMs = Math.max(openPrep.lastActivityMs, prepTrip.trip.endMs);
    if (prepTrip.hub.marketId !== openPrep.hub.marketId) openPrep.extraHubs.set(prepTrip.hub.marketId, prepTrip.hub);
  }
  // A few trips left on their own after a cruise (fewer than a project needs) stay with the prep before.
  for (let index = preps.length - 1; index > 0; index -= 1) {
    const prep = preps[index];
    const earlier = preps[index - 1];
    if (prep.trips.length >= MINIMUM_TRIPS || prep.trips[0].startMs - earlier.lastActivityMs > PROJECT_GAP_MS) continue;
    earlier.trips.push(...prep.trips);
    for (const [trip, part] of prep.partOfTrip) earlier.partOfTrip.set(trip, part);
    earlier.lastActivityMs = Math.max(earlier.lastActivityMs, prep.lastActivityMs);
    for (const [marketId, hub] of prep.extraHubs) earlier.extraHubs.set(marketId, hub);
    if (prep.hub.marketId !== earlier.hub.marketId) earlier.extraHubs.set(prep.hub.marketId, prep.hub);
    preps.splice(index, 1);
  }
  for (let index = projects.length - 1; index >= 0; index -= 1) if (projects[index].kind === 'booze_cruise_prep') projects.splice(index, 1);
  for (const prep of preps) {
    // Prep loads the fleet: other carriers than the commanders' own. The commanders' own carriers
    // are part of it when others are being loaded too; without them, it's their own business.
    if (countFleetCarriers(prep.trips, loadingSystems, ownCarrierIds) < MINIMUM_PREP_CARRIERS) {
      projects.push(...unmakePrep(prep));
      continue;
    }
    const startMs = prep.trips[0].startMs;
    const project = {
      ...prep,
      kind: 'booze_cruise_prep',
      key: `${prep.hub.marketId}:${prep.hubIsLoad ? 'load' : 'unload'}:${toTimestamp(startMs)}`,
      autoTitle: `Booze Cruise Prep - ${formatMonth(prep.cruise?.startMs ?? startMs)}`,
      extraHubs: [...prep.extraHubs.values()],
      startMs,
      cruiseAtMs: prep.cruise?.startMs ?? null,
    };
    if (prep.cruise?.project) linkProjects(project, prep.cruise.project);
    projects.push(project);
  }
}

/** Links two projects both ways (a build and its loading, a cruise and its prep). */
function linkProjects(first, second) {
  first.related = [...(first.related ?? []), second];
  second.related = [...(second.related ?? []), first];
}

/**
 * Cruises from commanders arriving in N0-N2 aboard a carrier: arrivals at most CRUISE_ARRIVAL_GAP_MS
 * apart are one cruise. Riding someone else's carrier there (or one the journal doesn't name) is the
 * cruise, even once: a commander with no carrier of their own rides one carrier, arriving once or
 * twice (N1 or N2, then N0). The commanders' own carriers count only as several, at least
 * MINIMUM_CRUISE_ARRIVALS: carrier-owning alts move their carriers there now and then between
 * cruises, and the cruise is the whole fleet arriving.
 */
function findCruises(arrivals) {
  const runs = [];
  for (const arrival of [...arrivals].sort((first, second) => first.timeMs - second.timeMs)) {
    const run = runs.at(-1);
    if (run && arrival.timeMs - run.endMs <= CRUISE_ARRIVAL_GAP_MS) {
      run.endMs = arrival.timeMs;
      run.arrivals += 1;
      run.isRidden ||= !arrival.isOwnCarrier;
    } else {
      runs.push({ startMs: arrival.timeMs, endMs: arrival.timeMs, arrivals: 1, isRidden: !arrival.isOwnCarrier, project: null });
    }
  }
  // Carriers moved there soon after a cruise (to wait for the next, or one arriving late) aren't another.
  const cruises = [];
  for (const run of runs) {
    if (!run.isRidden && run.arrivals < MINIMUM_CRUISE_ARRIVALS) continue;
    if (cruises.length && run.startMs - cruises.at(-1).endMs < MINIMUM_DAYS_BETWEEN_CRUISES_MS) continue;
    cruises.push(run);
  }
  return cruises;
}

/** Wine bought at a station and sold to carriers: loading the cruise's fleet. */
function isWineLoading(project) {
  return getMainCommodity(project) === BOOZE_CRUISE_COMMODITY && project.hubIsLoad && !project.hub.isCarrier
    && getOtherEnds(project).some((market) => market.isCarrier);
}

/**
 * The systems the cruise's fleet is loaded in (Gali; Col 285 Sector YF-D c13-18 since 2026): where
 * wine was bought at a station and sold to carriers.
 */
function findLoadingSystems(projects) {
  const systems = new Set();
  for (const project of projects) {
    if (!project.kind && isWineLoading(project)) {
      for (const trip of project.trips) if (trip.source?.starSystem) systems.add(trip.source.starSystem);
    }
  }
  return systems;
}

/**
 * Possibly Booze Cruise prep: loading wine, or wine and tritium carried to or from carriers in a
 * system the fleet is loaded in (the carriers need the tritium to get to N0), for most of its
 * trips. A PTN tag doesn't say it (the fleet is PTN's own and many others), and tritium taken to a
 * carrier's depot elsewhere is just a depot fill. Whether it is prep depends on the other carriers
 * loaded around then (countFleetCarriers).
 */
function isPrepCandidate(project, loadingSystems) {
  if (isWineLoading(project)) return true;
  if (!isOnlyCommodities(project, [BOOZE_CRUISE_COMMODITY, BOOZE_CRUISE_FUEL_COMMODITY])) return false;
  const isAtLoadingSystem = (trip) => [trip.source, trip.destination].some((stop) => stop?.market.isCarrier && loadingSystems.has(stop.starSystem));
  return project.trips.filter(isAtLoadingSystem).length * 2 > project.trips.length;
}

/**
 * The carriers a prep loaded or unloaded in a loading system, besides the commanders' own: the
 * fleet. Prep is always for several (a trade order for one carrier, or filling their own, isn't).
 */
function countFleetCarriers(trips, loadingSystems, ownCarrierIds) {
  const carriers = new Set();
  for (const trip of trips) {
    for (const stop of [trip.source, trip.destination]) {
      if (stop?.market.isCarrier && loadingSystems.has(stop.starSystem) && !ownCarrierIds.has(stop.marketId)) carriers.add(stop.marketId);
    }
  }
  return carriers.size;
}

/**
 * A would-be prep that loaded no fleet: its trips go back to the projects they were found in
 * (as much of each as was in it), named as ordinary projects; a piece too small to be a project
 * is no project.
 */
function unmakePrep(prep) {
  const tripsByPart = new Map();
  for (const trip of prep.trips) {
    const part = prep.partOfTrip.get(trip);
    tripsByPart.set(part, [...(tripsByPart.get(part) ?? []), trip]);
  }
  const projects = [];
  for (const [part, trips] of tripsByPart) {
    if (trips.length < MINIMUM_TRIPS) continue;
    trips.sort((first, second) => first.startMs - second.startMs);
    const project = {
      hub: part.hub,
      hubIsLoad: part.hubIsLoad,
      trips,
      key: `${part.hub.marketId}:${part.hubIsLoad ? 'load' : 'unload'}:${toTimestamp(trips[0].startMs)}`,
      startMs: trips[0].startMs,
      lastActivityMs: Math.max(...trips.map((trip) => trip.endMs)),
    };
    nameOrdinaryProject(project);
    projects.push(project);
  }
  return projects;
}

/** Names a project that's nothing in particular by what was carried, and where. */
function nameOrdinaryProject(project) {
  const commodities = describeCommodities(project);
  if (project.hub.isCarrier) {
    const isTradeOrders = project.trips.every((trip) => (project.hubIsLoad ? trip.source : trip.destination)?.kinds.has(project.hubIsLoad ? 'buy' : 'sell'));
    project.kind = 'carrier';
    // The carrier's order the cargo went through: it buys what's sold to it, and sells what's bought from it.
    project.tradeOrderType = isTradeOrders ? (project.hubIsLoad ? 'sell' : 'buy') : null;
    project.autoTitle = project.hubIsLoad
      ? `${isTradeOrders ? 'Buying' : 'Unloading'} ${commodities} from ${project.hub.name}`
      : `${isTradeOrders ? 'Trade Orders' : 'Loading'}: ${commodities} to ${project.hub.name}`;
  } else {
    project.kind = 'station';
    project.autoTitle = `${commodities} ${project.hubIsLoad ? 'from' : 'to'} ${project.hub.name} - ${project.hub.starSystem ?? 'Unknown System'}`;
  }
}

/** Whether nearly everything carried (all but a tenth) is these commodities. */
function isOnlyCommodities(project, commodityKeys) {
  let total = 0;
  let matching = 0;
  for (const trip of project.trips) {
    for (const item of trip.commodities.values()) {
      total += item.tonnes;
      if (commodityKeys.includes(item.commodity)) matching += item.tonnes;
    }
  }
  return total > 0 && matching >= total * 0.9;
}

function finishFoundProject(project, override, depots, now) {
  const isEnded = Boolean(override?.isEnded);
  const depot = project.depot ?? null;
  // A community goal can be hauled for until it ends, however long the gap; a complete build or
  // goal is done.
  const goal = project.communityGoal;
  const isGoalRunning = Boolean(goal && !goal.isComplete && now < goal.endMs);
  const isComplete = Boolean(depot?.isComplete || depot?.isFailed || (goal && !isGoalRunning));
  return {
    ...project,
    isManual: false,
    // The key the user's change was saved under: this project's, or an earlier one's (matchOverrides).
    overrideKey: override?.projectKey ?? null,
    title: override?.title || project.autoTitle,
    isHidden: Boolean(override?.isHidden),
    isEnded,
    // While it could still go on: not finished, and no longer than the project gap since its last
    // trip (or its community goal still running).
    isComplete,
    isCurrent: !isEnded && !isComplete && (now - project.lastActivityMs <= PROJECT_GAP_MS || isGoalRunning),
    depot: depot ?? (project.hub.isDepot ? depots.get(project.hub.marketId) ?? null : null),
  };
}

/**
 * What's left on the orders of a Trade Orders (or Buying from a carrier) project's carrier: the
 * journal never logs other players filling them, so it's read from the carrier's market snapshot
 * (carrier-snapshots.mjs), taken when a commander opened its market, which works for anyone's
 * carrier. The newest one during the project (any time since it began, while it's current) is used,
 * and which one it was is kept (snapshotId): old snapshots are thinned, but not those
 * (CarrierSnapshotRetention), so an ended project's figures stay as they were.
 * A snapshot is taken on opening the market, before selling, so what the commanders sold or bought
 * there after it is taken off. An order the market no longer lists is gone: filled, or cancelled.
 */
function addOrdersLeft(project, findCarrierSnapshot) {
  if (!project.tradeOrderType) return project;
  const untilMs = project.isCurrent ? Infinity : project.lastActivityMs;
  const snapshot = findCarrierSnapshot(project.hub.marketId, project.startMs, untilMs);
  if (!snapshot) return project;
  const isBuyOrder = project.tradeOrderType === 'buy';
  const hubStops = project.trips.map((trip) => (project.hubIsLoad ? trip.source : trip.destination))
    .filter((stop) => stop?.marketId === project.hub.marketId);
  const movedSince = new Map();
  const commodityNames = new Map();
  for (const stop of hubStops) {
    for (const item of stop.commodities.values()) {
      commodityNames.set(item.commodity, item.name);
      if (stop.startMs >= snapshot.takenAtMs) movedSince.set(item.commodity, (movedSince.get(item.commodity) ?? 0) + item.tonnes);
    }
  }
  const orders = [...commodityNames].map(([commodity, name]) => {
    const row = snapshot.commodities.find((candidate) => candidate.commodity === commodity);
    // A whole-hold snapshot (Frontier's /fleetcarrier) has rows for cargo without orders too: only
    // a price set means an order of that kind.
    const listed = row && (!snapshot.coversAllCargo || (isBuyOrder ? row.sellPrice !== null : row.buyPrice !== null)) ? row : null;
    return {
      commodity,
      name,
      left: listed ? Math.max(0, (isBuyOrder ? listed.demand : listed.stock) - (movedSince.get(commodity) ?? 0)) : 0,
      // What the carrier pays for it (a buy order) or asks (a sell order).
      price: listed ? (isBuyOrder ? listed.sellPrice : listed.buyPrice) : null,
      isGone: !listed,
    };
  });
  return { ...project, ordersLeft: { orderType: project.tradeOrderType, asOfMs: snapshot.takenAtMs, snapshotId: snapshot.id, orders } };
}

function finishManualProject(manualProject, trips, now) {
  const isOpen = manualProject.endMs === Infinity;
  return {
    key: `manual:${manualProject.id}`,
    id: manualProject.id,
    isManual: true,
    kind: 'manual',
    commanderId: manualProject.commanderId,
    title: manualProject.title,
    autoTitle: null,
    hub: null,
    hubIsLoad: null,
    trips,
    startMs: manualProject.startMs,
    endAt: manualProject.endAt,
    lastActivityMs: Math.max(manualProject.startMs, ...trips.map((trip) => trip.endMs)),
    isHidden: false,
    isEnded: !isOpen && manualProject.endMs <= now,
    isCurrent: isOpen || manualProject.endMs > now,
    depot: null,
  };
}

/** A project as the API gives it: totals, by commodity, commander and place, and its trips if asked. */
export function summarizeProject(project, { includeTrips }) {
  const commodities = new Map();
  const commanders = new Map();
  const places = new Map();
  const sources = new Set();
  const destinations = new Set();
  for (const trip of project.trips) {
    for (const item of trip.commodities.values()) {
      const commodity = commodities.get(item.commodity) ?? { commodity: item.commodity, name: item.name, tonnes: 0, trips: 0 };
      commodity.tonnes += item.tonnes;
      commodity.trips += 1;
      commodities.set(item.commodity, commodity);
    }
    const commander = commanders.get(trip.commanderId) ?? { commanderId: trip.commanderId, commanderName: trip.commanderName, tonnes: 0, trips: 0 };
    commander.tonnes += trip.tonnes;
    commander.trips += 1;
    commanders.set(trip.commanderId, commander);
    for (const stop of [trip.source, trip.destination]) {
      if (!stop) continue;
      (stop.isLoad ? sources : destinations).add(stop);
      const placeKey = `${stop.marketId}|${stop.isLoad}`;
      const place = places.get(placeKey) ?? { ...stop.market, isLoad: stop.isLoad, tonnes: 0, trips: 0, commodities: new Map() };
      // The trip's cargo, picked up or dropped off here, and what it was (a place can have several).
      place.tonnes += trip.tonnes;
      place.trips += 1;
      for (const item of trip.commodities.values()) {
        const placeCommodity = place.commodities.get(item.commodity) ?? { commodity: item.commodity, name: item.name, tonnes: 0 };
        placeCommodity.tonnes += item.tonnes;
        place.commodities.set(item.commodity, placeCommodity);
      }
      places.set(placeKey, place);
    }
  }
  // Credits: what was paid at pickups and received at drop-offs, each stop counted once.
  const spent = [...sources].filter((stop) => stop.kinds.has('buy')).reduce((total, stop) => total + stop.value, 0);
  const earned = [...destinations].filter((stop) => stop.kinds.has('sell')).reduce((total, stop) => total + stop.value, 0);
  const tonnes = project.trips.reduce((total, trip) => total + trip.tonnes, 0);
  const activeMs = getActiveMs(project.trips);
  const depot = project.depot;
  const commanderIds = [...commanders.keys()];

  return {
    key: project.key,
    id: project.id ?? null,
    isManual: project.isManual,
    kind: project.kind,
    title: project.title,
    autoTitle: project.autoTitle,
    // Projects linked to this one (a build and each stretch of its loading, a cruise and its prep), oldest first.
    related: (project.related ?? [])
      .map((other) => ({ key: other.key, kind: other.kind, startAt: toTimestamp(other.startMs) }))
      .sort((first, second) => first.startAt.localeCompare(second.startAt)),
    // Booze Cruise prep: when the cruise it was for began (commanders arriving in N0-N2 aboard
    // carriers, or the cruise's wine first unloaded).
    cruiseAt: project.cruiseAtMs ? toTimestamp(project.cruiseAtMs) : null,
    communityGoal: project.communityGoal ? {
      goalId: project.communityGoal.goalId,
      title: project.communityGoal.title,
      expiry: project.communityGoal.expiry,
      isComplete: Boolean(project.communityGoal.isComplete),
      tierReached: project.communityGoal.tierReached,
      topTier: project.communityGoal.topTier,
      commanders: project.communityGoal.commanders,
    } : null,
    commanderId: project.commanderId ?? null,
    commanderIds,
    hub: project.hub ? { ...project.hub, isLoad: project.hubIsLoad } : null,
    extraHubs: project.extraHubs ?? [],
    startAt: toTimestamp(project.startMs),
    endAt: project.isManual ? project.endAt : null,
    lastActivityAt: project.trips.length ? toTimestamp(project.lastActivityMs) : null,
    isCurrent: project.isCurrent,
    // The game says it's done (a build complete, a community goal over); finished (isEnded) is the user's.
    isComplete: Boolean(project.isComplete),
    isEnded: project.isEnded,
    isHidden: project.isHidden,
    totals: {
      trips: project.trips.length,
      tonnes,
      spent,
      earned,
      profit: earned && spent ? earned - spent : null,
      activeMs,
      tonnesPerHour: activeMs > 0 ? tonnes / (activeMs / HOUR_MS) : null,
    },
    commodities: [...commodities.values()].sort((first, second) => second.tonnes - first.tonnes),
    commanders: [...commanders.values()].sort((first, second) => second.tonnes - first.tonnes),
    places: [...places.values()]
      .map((place) => ({ ...place, commodities: [...place.commodities.values()].sort((first, second) => second.tonnes - first.tonnes) }))
      .sort((first, second) => second.trips - first.trips),
    depot: depot ? {
      progress: depot.progress,
      isComplete: Boolean(depot.isComplete),
      isFailed: Boolean(depot.isFailed),
      updatedAt: depot.updatedAt,
      resources: depot.resources.map((resource) => ({ ...resource, remaining: Math.max(0, resource.required - resource.provided) })),
      remaining: depot.resources.reduce((total, resource) => total + Math.max(0, resource.required - resource.provided), 0),
    } : null,
    // A Trade Orders project: what was left on the carrier's orders at the last market visit (addOrdersLeft).
    tradeOrders: project.ordersLeft ? {
      orderType: project.ordersLeft.orderType,
      asOf: toTimestamp(project.ordersLeft.asOfMs),
      orders: project.ordersLeft.orders,
    } : null,
    trips: includeTrips ? project.trips.map((trip) => ({
      commanderId: trip.commanderId,
      commanderName: trip.commanderName,
      startAt: toTimestamp(trip.startMs),
      endAt: toTimestamp(trip.endMs),
      tonnes: trip.tonnes,
      commodities: [...trip.commodities.values()],
      source: trip.source ? describeStop(trip.source) : null,
      destination: trip.destination ? describeStop(trip.destination) : null,
    })) : undefined,
  };
}

function describeStop(stop) {
  return { ...stop.market, at: toTimestamp(stop.startMs), tonnes: stop.tonnes, value: stop.value, kinds: [...stop.kinds] };
}

/** Time spent hauling: trips this close together are one stretch, from its first pickup to its last drop-off. */
function getActiveMs(trips) {
  let total = 0;
  let stretch = null;
  for (const trip of [...trips].sort((first, second) => first.startMs - second.startMs)) {
    if (stretch && trip.startMs - stretch.endMs <= ACTIVE_GAP_MS) {
      stretch.endMs = Math.max(stretch.endMs, trip.endMs);
    } else {
      if (stretch) total += stretch.endMs - stretch.startMs;
      stretch = { startMs: trip.startMs, endMs: trip.endMs };
    }
  }
  if (stretch) total += stretch.endMs - stretch.startMs;
  return total;
}

/** The markets at the other end of a project's trips, each once. */
function getOtherEnds(project) {
  const markets = new Map();
  for (const trip of project.trips) {
    const other = project.hubIsLoad ? trip.destination : trip.source;
    if (other && other.marketId !== project.hub.marketId) markets.set(other.marketId, other.market);
  }
  return [...markets.values()];
}

/** The commodity making up most of the tonnes carried, if one makes up most of them. */
function getMainCommodity(project) {
  const tonnesByCommodity = new Map();
  let total = 0;
  for (const trip of project.trips) {
    for (const item of trip.commodities.values()) {
      tonnesByCommodity.set(item.commodity, (tonnesByCommodity.get(item.commodity) ?? 0) + item.tonnes);
      total += item.tonnes;
    }
  }
  const [commodity, tonnes] = [...tonnesByCommodity].sort((first, second) => second[1] - first[1])[0] ?? [];
  return tonnes * 2 > total ? commodity : null;
}

/** "Wine", "Steel & Titanium" or "Steel, Titanium +3 more", by tonnes. */
function describeCommodities(project) {
  const tonnesByName = new Map();
  for (const trip of project.trips) {
    for (const item of trip.commodities.values()) tonnesByName.set(item.name, (tonnesByName.get(item.name) ?? 0) + item.tonnes);
  }
  const names = [...tonnesByName].sort((first, second) => second[1] - first[1]).map(([name]) => name);
  if (names.length <= 2) return names.join(' & ');
  return `${names.slice(0, 2).join(', ')} +${names.length - 2} more`;
}

/**
 * A market's name, system and kind, from the directory or else what the move recorded. A finished
 * construction site keeps its market and becomes the new station, so the directory knows it only
 * as that: any move that saw it as a construction site makes it a depot.
 */
function createMarketDescriber(markets, depots) {
  const described = new Map();
  return (move) => {
    const cached = described.get(move.marketId);
    if (cached && !cached.isDepot && isConstructionDepot(move)) cached.isDepot = true;
    if (cached && (cached.name || !move.stationName)) return cached;
    const directory = markets.get(move.marketId) ?? {};
    const stationName = directory.stationName ?? move.stationName ?? null;
    const stationType = directory.stationType ?? move.stationType ?? null;
    const isCarrier = Boolean(directory.isCarrier) || stationType === 'FleetCarrier' || stationType === 'SquadronCarrier';
    const isDepot = depots.has(move.marketId) || isConstructionDepot({ stationType, stationName }) || isConstructionDepot(move);
    const market = {
      marketId: move.marketId,
      name: isCarrier ? (directory.displayName ?? stationName ?? 'Unknown carrier') : cleanStationName(stationName) ?? 'Unknown station',
      starSystem: directory.starSystem ?? move.starSystem ?? null,
      stationType,
      isCarrier,
      isDepot,
      carrierName: directory.carrierName ?? null,
    };
    described.set(move.marketId, market);
    return market;
  };
}

/**
 * Whether a station is where colonisation cargo is delivered: a construction site, or the "System
 * Colonisation Ship" (in the 2025 beta, cargo was sold to it).
 * @param {{ stationType?: string | null, stationName?: string | null }} station
 */
export function isConstructionDepot({ stationType, stationName }) {
  return /ConstructionDepot/i.test(stationType ?? '') || /Colonisation ?Ship|Construction Site:/i.test(stationName ?? '');
}

/**
 * "Orbital Construction Site: Burbank Landing" -> "Burbank Landing";
 * "$EXT_PANEL_ColonisationShip; Farrer Expedition" -> "Farrer Expedition";
 * "$EXT_PANEL_ColonisationShip:#index=1;" -> "System Colonisation Ship".
 */
export function cleanStationName(stationName) {
  if (!stationName) return null;
  const withoutShip = stationName.replace(/^\$EXT_PANEL_ColonisationShip[^;]*;\s*/i, '');
  if (!withoutShip) return 'System Colonisation Ship';
  return withoutShip.replace(/^(Orbital|Planetary) Construction Site:\s*/i, '');
}

function formatMonth(ms) {
  const date = new Date(ms);
  return `${MONTH_NAMES[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}
