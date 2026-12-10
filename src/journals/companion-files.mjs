import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { isSameJournalInteger, parseJournalJson } from './journal-json.mjs';

/**
 * A companion file the game writes beside the journal (Market.json, Cargo.json, ShipLocker.json,
 * ...), if it's the one this entry announced: same event and timestamp (and market). It's
 * overwritten by the next one, so an entry read late (a catch-up) usually finds a newer file, and
 * nothing is built from it.
 * @param {{ event: string, data: object }} entry
 * @param {{ directory: string | null }} journalFile
 * @param {string} fileName
 * @returns {object | null}
 */
export function readCompanionFile(entry, journalFile, fileName) {
  if (!journalFile.directory) return null;
  const filePath = path.join(journalFile.directory, fileName);
  if (!existsSync(filePath)) return null;
  let contents;
  try {
    // Exact numbers (journal-json.mjs): reporting passes these on (NavRoute.json's SystemAddress, say).
    contents = parseJournalJson(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
  if (contents?.event !== entry.event || contents.timestamp !== entry.data.timestamp) return null;
  if (entry.data.MarketID !== undefined && !isSameJournalInteger(contents.MarketID, entry.data.MarketID)) return null;
  return contents;
}
