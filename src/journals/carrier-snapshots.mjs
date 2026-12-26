import { markVacuumDueIfFreed } from '../database/entry-compression.mjs';
import { getCommodityDisplayName, getCommodityKey } from '../stats/commodity-names.mjs';
import { readCompanionFile } from './companion-files.mjs';
import { toJournalTimestamp } from './journal-timestamp.mjs';

/**
 * Snapshots of what a carrier's market or hold held (the carrier_snapshots table).
 *
 * The journal never logs other players filling a carrier's trade orders, so what's left on them can
 * only be read from the carrier's market: Market.json, written when its commodity market is opened
 * while docked there. For a carrier it lists every open order and nothing else: Stock is what's left
 * of a sell order, Demand of a buy order (a sold-out sell order stays, at 0, until it's cancelled; a
 * filled buy order is gone). It's not the hold (cargo without an order isn't listed),
 * so a market snapshot doesn't cover all the cargo. The game overwrites the file with the next
 * market opened, so it's read as its Market entry is stored, and only if it's still that entry's.
 *
 * Each snapshot says where it came from (source) and whether it covers all the cargo:
 * - market: Market.json, docked at the carrier, its market opened. Orders only.
 * - capi-market: Frontier's /market, which answers live for the station the commander last docked
 *   at, so for a carrier only while that's where they docked. Orders only, as Market.json.
 * - capi-carrier: Frontier's /fleetcarrier, the owner's own carrier from anywhere: every order and
 *   the whole hold (each row's cargo). Frontier makes a copy when asked after the last one ran out
 *   and serves it unchanged for an hour, so it's timed when the copy was made, not when it was
 *   asked: an older copy never passes for newer than a market opened since.
 * - capi-squadron: Frontier's /squadron, for a member of the squadron, its carrier from anywhere:
 *   like /fleetcarrier (every order and the whole hold), but live: each ask gets a new copy, made
 *   as it's asked (tested 2026-12-22). The answer has no market id, so the carrier is found by its
 *   callsign. Nothing else in the answer is kept: other members' details stay out.
 * Orders always come from the newest snapshot, whatever its source; the hold from the newest one
 * that covers all the cargo (readLatestCarrierHolds). Of two taken in the same second, the one
 * saved last is the newest.
 *
 * Frontier's copies come every couple of hours, so older ones are thinned (pruneCarrierSnapshots).
 */
const CARRIER_STATION_TYPES = new Set(['FleetCarrier', 'SquadronCarrier']);

/** "2026-12-22 03:15:59" (Frontier's API, UTC) or a Date's ms -> "2026-12-22T03:15:59Z", as journals write times. */
function toJournalTime(value) {
  const ms = typeof value === 'number' ? value : Date.parse(`${String(value).replace(' ', 'T')}Z`);
  return Number.isFinite(ms) ? toJournalTimestamp(ms) : null;
}

/**
 * Each carrier's newest snapshot of those matching a condition, in one pass: numbered newest first
 * per carrier, the first kept. (A MAX(taken_at) subquery per row read every snapshot of the carrier
 * again for each of them.)
 * @param {string} columns  of carrier_snapshots
 * @param {string} [condition]  SQL, of carrier_snapshots' columns
 */
function readNewestPerCarrier(database, columns, condition = '1') {
  return database.prepare(`
    SELECT ${columns} FROM (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY carrier_id ORDER BY taken_at DESC, id DESC) AS newness
      FROM carrier_snapshots WHERE ${condition}
    ) WHERE newness = 1
  `).all();
}

/**
 * When a /fleetcarrier answer's copy was made. It carries no header saying so, but the current
 * week's crew wages run "until" then, and so does the current itinerary stop (arrival + how long
 * it's been there, to the minute). Tested against the real API, 2026-12-21.
 * @returns {string | null} a journal-style time
 */
export function fleetCarrierCopyTime(body) {
  for (const crew of Object.values(body?.servicesCrew ?? {})) {
    const current = (crew?.invoicesWeekToDate ?? []).find((invoice) => invoice?.type === 'current');
    if (current?.until) return toJournalTime(current.until);
  }
  const stops = body?.itinerary?.completed ?? [];
  const here = stops.at(-1);
  if (here?.arrivalTime && Number.isFinite(here.visitDurationSeconds) && !here.departureTime) {
    return toJournalTime(Date.parse(`${here.arrivalTime.replace(' ', 'T')}Z`) + here.visitDurationSeconds * 1000);
  }
  return null;
}

/** A market's commodity rows (/market's, or /fleetcarrier's copy of it) as snapshot rows. */
function capiMarketRows(commodities) {
  return (Array.isArray(commodities) ? commodities : [])
    .filter((row) => row?.name && row.categoryname !== 'NonMarketable' && row.name !== 'Drones')
    .map((row) => {
      const commodity = getCommodityKey(row.name);
      return {
        commodity,
        name: getCommodityDisplayName(row.locName, commodity),
        stock: Number(row.stock) || 0,
        demand: Number(row.demand) || 0,
        buyPrice: Number.isFinite(Number(row.buyPrice)) ? Number(row.buyPrice) : null,
        sellPrice: Number.isFinite(Number(row.sellPrice)) ? Number(row.sellPrice) : null,
      };
    });
}

/**
 * Frontier's /fleetcarrier answer as snapshot rows: the orders (a sell order's stock left, a buy
 * order's demand left; its numbers sometimes come as strings), and each commodity's tonnes in the
 * hold (cargo comes an entry per transaction, so the same commodity comes more than once). Cargo
 * without an order gets a row too, with no stock or demand.
 */
export function fleetCarrierRows(body) {
  const rows = new Map();
  const rowFor = (name, localisedName) => {
    const commodity = getCommodityKey(name);
    if (!rows.has(commodity)) rows.set(commodity, { commodity, name: getCommodityDisplayName(localisedName, commodity), stock: 0, demand: 0, buyPrice: null, sellPrice: null, cargo: 0 });
    const row = rows.get(commodity);
    if (localisedName && row.name === getCommodityDisplayName(null, commodity)) row.name = getCommodityDisplayName(localisedName, commodity);
    return row;
  };
  // The market's rows first: they have the display names the orders lack.
  const listed = new Map(capiMarketRows(body?.commodities?.commodities ?? body?.commodities).map((row) => [row.commodity, row]));
  for (const sale of body?.orders?.commodities?.sales ?? []) {
    const row = rowFor(sale.name, listed.get(getCommodityKey(sale.name))?.name);
    row.stock = Number(sale.stock) || 0;
    row.buyPrice = Number(sale.price) || 0;
  }
  for (const purchase of body?.orders?.commodities?.purchases ?? []) {
    const row = rowFor(purchase.name, listed.get(getCommodityKey(purchase.name))?.name);
    row.demand = Number(purchase.outstanding) || 0;
    row.sellPrice = Number(purchase.price) || 0;
  }
  for (const stack of Array.isArray(body?.cargo) ? body.cargo : []) {
    if (!stack?.commodity) continue;
    rowFor(stack.commodity, stack.locName).cargo += Number(stack.qty) || 0;
  }
  return [...rows.values()];
}

/** A number from Frontier's API, which sends some as strings; null when there isn't one. */
function toNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/**
 * A carrier's details beside its orders and hold, from /fleetcarrier's answer or /squadron's
 * squadronCarrier, as of the copy: where it is (and since when, if it's stayed put), its fuel,
 * state, docking, bank, and space. The carriers module shows them in place of the journal's when
 * they're newer. The available balance is the bank less the reserve and what's set aside for buy
 * orders (market, black market, and bar), as the game's Available is.
 */
export function frontierCarrierDetails(carrier) {
  if (!carrier || typeof carrier !== 'object') return null;
  const here = (carrier.itinerary?.completed ?? []).at(-1);
  const finance = carrier.finance ?? {};
  const balance = toNumber(finance.bankBalance ?? carrier.balance);
  const reserve = toNumber(finance.bankReservedBalance);
  const setAside = [carrier.marketFinances, carrier.blackmarketFinances, finance.bartender]
    .reduce((total, part) => total + (toNumber(part?.balanceAllocForPurchaseOrders) ?? 0), 0);
  const capacity = carrier.capacity;
  return {
    starSystem: carrier.currentStarSystem ?? null,
    arrivedAt: here && !here.departureTime && here.arrivalTime ? toJournalTime(here.arrivalTime) : null,
    fuel: toNumber(carrier.fuel),
    state: carrier.state ?? null,
    dockingAccess: carrier.dockingAccess ?? null,
    notoriousAccess: typeof carrier.notoriousAccess === 'boolean' ? carrier.notoriousAccess : null,
    balance,
    reserve,
    available: balance === null ? null : balance - (reserve ?? 0) - setAside,
    // Frontier's own weekly figures: maintenance is the core and services (jumps aside), and
    // numJumps and jumpsCost are the past week's jumps.
    upkeep: toNumber(finance.maintenance),
    jumps: toNumber(finance.numJumps),
    jumpsCost: toNumber(finance.jumpsCost),
    space: capacity && typeof capacity === 'object' ? {
      crew: toNumber(capacity.crew) ?? 0,
      cargo: (toNumber(capacity.cargoForSale) ?? 0) + (toNumber(capacity.cargoNotForSale) ?? 0),
      cargoSpaceReserved: toNumber(capacity.cargoSpaceReserved) ?? 0,
      shipPacks: toNumber(capacity.shipPacks) ?? 0,
      modulePacks: toNumber(capacity.modulePacks) ?? 0,
      freeSpace: toNumber(capacity.freeSpace) ?? 0,
    } : null,
  };
}

/**
 * A squadron member's name: /squadron sends each as hex of its UTF-8 ("4147..." for "AG..."; every
 * one, checked 2026-12-22), so it's decoded, and anything that isn't hex is kept as it is.
 */
export function decodeMemberName(name) {
  const text = String(name ?? '');
  return /^(?:[0-9a-f]{2})+$/i.test(text) ? Buffer.from(text, 'hex').toString('utf8') : text;
}

/** "colonisationTradeBond" -> "Colonisation Trade Bond": Frontier's perk names, for showing. */
function toPerkLabel(name) {
  return name ? String(name).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (first) => first.toUpperCase()) : null;
}

/** A bank section's items, with quantities as numbers, leaving out the empty ones. */
function bankItems(items) {
  return (Array.isArray(items) ? items : [])
    .map((item) => ({ name: item?.locName || item?.name || null, quantity: toNumber(item?.qty) ?? 0 }))
    .filter((item) => item.name && item.quantity > 0);
}

/**
 * What's kept of a /squadron answer: the squadron's own details, its bank, and the names of
 * commanders with an open application (status APPLIED, as the user chose). The rest of its members
 * (names, ranks, last locations, letters) aren't other players' details EDJT keeps.
 */
export function frontierSquadronDetails(body) {
  const bank = body?.bank ?? {};
  const credits = Object.entries(bank.credits ?? {})
    .map(([section, items]) => ({ section: section === 'All' ? 'General' : section, credits: bankItems(items).reduce((total, item) => total + item.quantity, 0) }))
    .filter((entry) => entry.credits > 0);
  return {
    id: toNumber(body.id),
    name: body.name ?? null,
    tag: body.tag ?? null,
    platform: body.platform ?? null,
    createdAt: body.created ? toJournalTime(body.created) : null,
    isAcceptingNewMembers: Boolean(body.acceptingNewMembers),
    isFull: Boolean(body.full),
    memberCount: toNumber(body.memberCount),
    active7Days: toNumber(body.active7Days),
    active30Days: toNumber(body.active30Days),
    superpower: body.superpowerName || null,
    power: body.powerName || null,
    faction: body.factionName || null,
    factionHomeSystem: body.factionHomeSystemName || null,
    motto: body.motto || null,
    description: body.description || null,
    perks: [toPerkLabel(body.perks?.primary), toPerkLabel(body.perks?.secondary)].filter(Boolean),
    carrierCallsign: body.squadronCarrier?.name?.callsign ?? null,
    bank: {
      credits,
      commodities: Object.values(bank.commodities ?? {}).flatMap(bankItems),
      materials: Object.values(bank.microresources ?? {}).flatMap(bankItems),
    },
    applications: (Array.isArray(body.members) ? body.members : [])
      .filter((member) => member?.status === 'APPLIED' && member.name)
      .map((member) => ({ name: decodeMemberName(member.name), appliedAt: member.requested ? toJournalTime(member.requested) : null })),
  };
}

/**
 * Saves the squadron /squadron describes, and that the commander is in it; an answer with no
 * squadron ({}) means they're in none, so their membership goes. Returns whether anything changed.
 * @param {import('node:sqlite').DatabaseSync} database
 */
export function recordFrontierSquadron(database, body, askedAtMs, commanderId) {
  const takenAt = toJournalTime(askedAtMs);
  const squadronId = toNumber(body?.id);
  if (squadronId === null) {
    return database.prepare('DELETE FROM frontier_squadron_members WHERE commander_id = ?').run(commanderId).changes > 0;
  }
  database.prepare(`
    INSERT INTO frontier_squadrons (squadron_id, taken_at, details) VALUES (?, ?, ?)
    ON CONFLICT (squadron_id) DO UPDATE SET taken_at = excluded.taken_at, details = excluded.details WHERE excluded.taken_at >= frontier_squadrons.taken_at
  `).run(squadronId, takenAt, JSON.stringify(frontierSquadronDetails(body)));
  database.prepare(`
    INSERT INTO frontier_squadron_members (commander_id, squadron_id, seen_at) VALUES (?, ?, ?)
    ON CONFLICT (commander_id) DO UPDATE SET squadron_id = excluded.squadron_id, seen_at = excluded.seen_at
  `).run(commanderId, squadronId, takenAt);
  return true;
}

/**
 * Each carrier's newest details from Frontier's API (frontierCarrierDetails), as { source, takenAt, details }.
 * @returns {Map<number, { source: string, takenAt: string, details: object }>}
 */
export function readLatestFrontierCarrierDetails(database) {
  const rows = readNewestPerCarrier(database, 'carrier_id, source, taken_at, details', 'details IS NOT NULL');
  return new Map(rows.map((row) => [row.carrier_id, { source: row.source, takenAt: row.taken_at, details: JSON.parse(row.details) }]));
}

/** @param {import('node:sqlite').DatabaseSync} database */
export function createCarrierSnapshotRecorder(database) {
  const insertSnapshot = database.prepare(`
    INSERT OR IGNORE INTO carrier_snapshots (carrier_id, source, taken_at, covers_all_cargo, commodities, entry_id)
    VALUES (?, 'market', ?, 0, ?, ?)
  `);
  return {
    /**
     * A Market entry just stored: if it's a carrier's and Market.json is still its file, saves what
     * the market listed. Returns whether a snapshot was saved.
     * @param {object} journalEntry  the parsed entry
     * @param {number} entryId
     * @param {string | null} directory  the journal folder (where Market.json is)
     */
    recordMarket(journalEntry, entryId, directory) {
      if (journalEntry.event !== 'Market' || !CARRIER_STATION_TYPES.has(journalEntry.StationType) || !journalEntry.MarketID) return false;
      const contents = readCompanionFile({ event: journalEntry.event, data: journalEntry }, { directory }, 'Market.json');
      if (!Array.isArray(contents?.Items)) return false;
      const commodities = contents.Items.map((item) => {
        const commodity = getCommodityKey(item.Name);
        return {
          commodity,
          name: getCommodityDisplayName(item.Name_Localised, commodity),
          stock: item.Stock ?? 0,
          demand: item.Demand ?? 0,
          buyPrice: item.BuyPrice ?? null,
          sellPrice: item.SellPrice ?? null,
        };
      });
      return insertSnapshot.run(journalEntry.MarketID, journalEntry.timestamp, JSON.stringify(commodities), entryId).changes > 0;
    },
  };
}

/**
 * The squadron carrier a /squadron answer is about: the one with its callsign, or, while the
 * carrier's callsign isn't known yet (the journal only gives it once its stats are opened), the
 * commander's only squadron carrier without one. Null when it can't be told.
 */
function findSquadronCarrier(database, callsign, commanderId) {
  if (callsign) {
    const known = database.prepare("SELECT carrier_id FROM carriers WHERE carrier_type = 'SquadronCarrier' AND callsign = ?").all(callsign);
    if (known.length === 1) return known[0].carrier_id;
    if (known.length > 1) return null;
  }
  if (commanderId === null || commanderId === undefined) return null;
  const unnamed = database.prepare(`
    SELECT carriers.carrier_id FROM carrier_commanders AS links JOIN carriers ON carriers.carrier_id = links.carrier_id
    WHERE links.commander_id = ? AND links.relationship = 'squadron' AND carriers.carrier_type = 'SquadronCarrier' AND carriers.callsign IS NULL
  `).all(commanderId);
  return unnamed.length === 1 ? unnamed[0].carrier_id : null;
}

/**
 * Saves what Frontier's API said about a carrier's market or hold: /market's answer when the
 * station last docked at is a carrier, /fleetcarrier's, or /squadron's squadron carrier. Returns
 * the saved snapshot's carrier and time, or null when there was nothing to save (a station's
 * market, no carrier, or an answer already saved: the same /fleetcarrier copy comes back for an hour).
 * @param {import('node:sqlite').DatabaseSync} database
 * @param {'/market' | '/fleetcarrier' | '/squadron'} path
 * @param {object} body  the answer, parsed
 * @param {number} askedAtMs  when it was asked
 * @param {{ commanderId?: number }} [options]  who asked (to find a squadron carrier without a known callsign)
 * @returns {{ carrierId: number, takenAt: string } | null}
 */
export function recordFrontierSnapshot(database, path, body, askedAtMs, { commanderId = null } = {}) {
  let carrierId;
  let source;
  let takenAt;
  let coversAllCargo;
  let commodities;
  let details = null;
  if (path === '/market') {
    carrierId = Number(body?.id);
    // A fleet carrier's market says "fleetcarrier"; a squadron carrier's hasn't been seen, but the
    // commanders' own carriers are known (the carriers module's table) whatever it says.
    const isCarrier = /carrier/i.test(String(body?.outpostType ?? ''))
      || Boolean(database.prepare('SELECT 1 FROM carriers WHERE carrier_id = ?').get(carrierId));
    if (!Number.isFinite(carrierId) || !isCarrier) return null;
    source = 'capi-market';
    // Live: as of when it was asked.
    takenAt = toJournalTime(askedAtMs);
    coversAllCargo = 0;
    commodities = capiMarketRows(body.commodities);
  } else if (path === '/fleetcarrier') {
    carrierId = Number(body?.market?.id);
    if (!Number.isFinite(carrierId)) return null;
    source = 'capi-carrier';
    takenAt = fleetCarrierCopyTime(body) ?? toJournalTime(askedAtMs);
    coversAllCargo = 1;
    commodities = fleetCarrierRows(body);
    details = frontierCarrierDetails(body);
  } else if (path === '/squadron') {
    const carrier = body?.squadronCarrier;
    if (!carrier || typeof carrier !== 'object') return null;
    carrierId = findSquadronCarrier(database, carrier.name?.callsign ?? null, commanderId);
    if (carrierId === null) return null;
    source = 'capi-squadron';
    takenAt = fleetCarrierCopyTime(carrier) ?? toJournalTime(askedAtMs);
    coversAllCargo = 1;
    commodities = fleetCarrierRows(carrier);
    details = frontierCarrierDetails(carrier);
  } else {
    return null;
  }
  const result = database.prepare(`
    INSERT OR IGNORE INTO carrier_snapshots (carrier_id, source, taken_at, covers_all_cargo, commodities, entry_id, details)
    VALUES (?, ?, ?, ?, ?, NULL, ?)
  `).run(carrierId, source, takenAt, coversAllCargo, JSON.stringify(commodities), details ? JSON.stringify(details) : null);
  return result.changes > 0 ? { carrierId, takenAt } : null;
}

/**
 * When each carrier's newest copy from Frontier's API was made (journal-style time), for asking
 * again: /fleetcarrier's (source capi-carrier, the default) or /squadron's (capi-squadron).
 * @returns {Map<number, string>}
 */
export function readLatestFrontierCopyTimes(database, source = 'capi-carrier') {
  const rows = database.prepare('SELECT carrier_id, MAX(taken_at) AS taken_at FROM carrier_snapshots WHERE source = ? GROUP BY carrier_id').all(source);
  return new Map(rows.map((row) => [row.carrier_id, row.taken_at]));
}

/**
 * Each carrier's newest snapshot of its whole hold (one that covers all the cargo: Frontier's
 * /fleetcarrier or /squadron), as { source, takenAt, commodities }.
 * @returns {Map<number, { source: string, takenAt: string, commodities: object[] }>}
 */
export function readLatestCarrierHolds(database) {
  const rows = readNewestPerCarrier(database, 'carrier_id, source, taken_at, commodities', 'covers_all_cargo = 1');
  return new Map(rows.map((row) => [row.carrier_id, { source: row.source, takenAt: row.taken_at, commodities: JSON.parse(row.commodities) }]));
}

/**
 * Each carrier's newest snapshot.
 * @returns {Map<number, { source: string, takenAt: string, coversAllCargo: boolean, commodities: object[] }>}
 */
export function readLatestCarrierSnapshots(database) {
  const rows = readNewestPerCarrier(database, 'carrier_id, source, taken_at, covers_all_cargo, commodities');
  return new Map(rows.map((row) => [row.carrier_id, {
    source: row.source,
    takenAt: row.taken_at,
    coversAllCargo: Boolean(row.covers_all_cargo),
    commodities: JSON.parse(row.commodities),
  }]));
}

/** Frontier's copies younger than this are all kept; older ones are thinned (pruneCarrierSnapshots). */
export const KEEP_ALL_FRONTIER_COPIES_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Thins Frontier's older copies: /fleetcarrier and /squadron come every couple of hours for each
 * carrier (carrier-polling.mjs), with the whole hold, and /market whenever a commander docks at one.
 * Kept:
 * - every Market.json snapshot (source "market"): saved as the game wrote it, it can't be had
 *   again, and it's small and only as often as a carrier's market is opened;
 * - every Frontier copy from the last 30 days;
 * - of older ones, the newest of each carrier's each day, from each source (so the newest of each
 *   source, which polling and the carriers page go by, always stays);
 * - any in keepIds: those hauling projects show what was left on the orders from (see
 *   CarrierSnapshotRetention), so an ended project's figures don't change.
 * Returns how many were removed. When that frees much of the file, it's shrunk on the next start.
 * @param {import('node:sqlite').DatabaseSync} database
 * @param {{ now: number, keepIds?: Iterable<number> }} options
 */
export function pruneCarrierSnapshots(database, { now, keepIds = [] }) {
  return markVacuumDueIfFreed(database, () => database.prepare(`
    DELETE FROM carrier_snapshots WHERE id IN (
      SELECT id FROM (
        SELECT id, source, taken_at,
          ROW_NUMBER() OVER (PARTITION BY carrier_id, source, substr(taken_at, 1, 10) ORDER BY taken_at DESC, id DESC) AS newness_that_day
        FROM carrier_snapshots
      )
      WHERE source != 'market' AND taken_at < ? AND newness_that_day > 1
        AND id NOT IN (SELECT value FROM json_each(?))
    )
  `).run(toJournalTimestamp(now - KEEP_ALL_FRONTIER_COPIES_MS), JSON.stringify([...keepIds])).changes);
}
