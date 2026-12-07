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
 * Each snapshot says where it came from (source) and whether it covers all the cargo, so a complete
 * source (Frontier's API, which lists the whole hold and every order) can be added later beside it.
 */
const CARRIER_STATION_TYPES = new Set(['FleetCarrier', 'SquadronCarrier']);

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
