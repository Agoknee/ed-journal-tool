/**
 * Journal JSON with every number exactly as the game wrote it, for anything that passes entries on
 * (reporting, the journal entries API).
 *
 * The journal has integers too big for a JavaScript number: 4.5's FactionID and PowerID (18 digits),
 * and 18446744073709551615 (2^64 - 1, the game's "none") for MarketID, MissionID and ShipMarketID.
 * JSON.parse rounds those (180148742006051554 becomes 180148742006051550), and writing the entry out
 * again would send the rounded number. Here they're kept as JSON.rawJSON values instead: written out
 * by JSON.stringify digit for digit, but objects, not numbers, so Number.isInteger() is false for them
 * and they can't be bound to SQLite. That's why the stats engine keeps plain JSON.parse: no stat uses
 * these IDs, and 2^64 - 1 always rounds to the same number, so comparing it still works.
 *
 * Decimals with more digits than a double holds (Scan's SemiMajorAxis, say) aren't kept: the game
 * writes a double's value with extra digits, and the shorter number JSON.parse gives is that double.
 */
export function parseJournalJson(text) {
  return JSON.parse(text, keepLargeIntegers);
}

function keepLargeIntegers(key, value, context) {
  if (typeof value === 'number' && !Number.isSafeInteger(value) && /^-?\d+$/.test(context?.source ?? '')) return JSON.rawJSON(context.source);
  return value;
}
