import { getCommodityDisplayName, getCommodityKey } from '../stats/commodity-names.mjs';
import { readCompanionFile } from './companion-files.mjs';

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
 * Orders always come from the newest snapshot, whatever its source; the hold from the newest one
 * that covers all the cargo (readLatestCarrierHolds).
 */
const CARRIER_STATION_TYPES = new Set(['FleetCarrier', 'SquadronCarrier']);

/** "2026-12-22 03:15:59" (Frontier's API, UTC) or a Date's ms -> "2026-12-22T03:15:59Z", as journals write times. */
function toJournalTime(value) {
  const ms = typeof value === 'number' ? value : Date.parse(`${String(value).replace(' ', 'T')}Z`);
  return Number.isFinite(ms) ? new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z') : null;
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
 * Saves what Frontier's API said about a carrier's market or hold: /market's answer when the
 * station last docked at is a carrier, or /fleetcarrier's. Returns the saved snapshot's carrier and
 * time, or null when there was nothing to save (a station's market, no carrier, or an answer
 * already saved: the same /fleetcarrier copy comes back for an hour).
 * @param {import('node:sqlite').DatabaseSync} database
 * @param {'/market' | '/fleetcarrier'} path
 * @param {object} body  the answer, parsed
 * @param {number} askedAtMs  when it was asked
 * @returns {{ carrierId: number, takenAt: string } | null}
 */
export function recordFrontierSnapshot(database, path, body, askedAtMs) {
  let carrierId;
  let source;
  let takenAt;
  let coversAllCargo;
  let commodities;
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
  } else {
    return null;
  }
  const result = database.prepare(`
    INSERT OR IGNORE INTO carrier_snapshots (carrier_id, source, taken_at, covers_all_cargo, commodities, entry_id)
    VALUES (?, ?, ?, ?, ?, NULL)
  `).run(carrierId, source, takenAt, coversAllCargo, JSON.stringify(commodities));
  return result.changes > 0 ? { carrierId, takenAt } : null;
}

/**
 * When each carrier's newest /fleetcarrier copy was made (journal-style time), for asking again
 * once it's run out.
 * @returns {Map<number, string>}
 */
export function readLatestFrontierCopyTimes(database) {
  const rows = database.prepare("SELECT carrier_id, MAX(taken_at) AS taken_at FROM carrier_snapshots WHERE source = 'capi-carrier' GROUP BY carrier_id").all();
  return new Map(rows.map((row) => [row.carrier_id, row.taken_at]));
}

/**
 * Each carrier's newest snapshot of its whole hold (one that covers all the cargo: Frontier's
 * /fleetcarrier), as { takenAt, commodities }.
 * @returns {Map<number, { source: string, takenAt: string, commodities: object[] }>}
 */
export function readLatestCarrierHolds(database) {
  const rows = database.prepare(`
    SELECT carrier_id, source, taken_at, commodities FROM carrier_snapshots AS snapshot
    WHERE covers_all_cargo = 1
      AND taken_at = (SELECT MAX(taken_at) FROM carrier_snapshots WHERE carrier_id = snapshot.carrier_id AND covers_all_cargo = 1)
  `).all();
  return new Map(rows.map((row) => [row.carrier_id, { source: row.source, takenAt: row.taken_at, commodities: JSON.parse(row.commodities) }]));
}

/**
 * Each carrier's newest snapshot.
 * @returns {Map<number, { source: string, takenAt: string, coversAllCargo: boolean, commodities: object[] }>}
 */
export function readLatestCarrierSnapshots(database) {
  const rows = database.prepare(`
    SELECT carrier_id, source, taken_at, covers_all_cargo, commodities FROM carrier_snapshots AS snapshot
    WHERE taken_at = (SELECT MAX(taken_at) FROM carrier_snapshots WHERE carrier_id = snapshot.carrier_id)
  `).all();
  return new Map(rows.map((row) => [row.carrier_id, {
    source: row.source,
    takenAt: row.taken_at,
    coversAllCargo: Boolean(row.covers_all_cargo),
    commodities: JSON.parse(row.commodities),
  }]));
}
