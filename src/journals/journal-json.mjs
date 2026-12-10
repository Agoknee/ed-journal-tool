/**
 * Journal JSON with every number exactly as the game wrote it, for anything that passes entries on
 * (reporting, the journal entries API).
 *
 * The journal has integers too big for a JavaScript number: 4.5's FactionID (17 or 18 digits), and
 * 18446744073709551615 (2^64 - 1, the game's "none") for MarketID, MissionID and ShipMarketID.
 * JSON.parse rounds those (180148742006051554 becomes 180148742006051550), and writing the entry out
 * again would send the rounded number. Here they're kept as JSON.rawJSON values instead: written out
 * by JSON.stringify digit for digit, but objects, not numbers, so Number.isInteger() is false for them
 * and they can't be bound to SQLite. That's why the stats engine has its own parse (parseEntryForStats).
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

/**
 * A journal entry for the stats engine. A SystemAddress is 55 bits, so one past 2^53 can come (a
 * system far into a dense boxel, "... a12-600" or "... c3-40000"). Rounded, it would be the wrong
 * system, and node:sqlite throws when reading any integer past 2^53 back. So such an address is kept
 * as its decimal string, stored as text in system_address columns declared without a type (an
 * INTEGER column would turn the text back into an integer). Every address up to 2^53 stays a number,
 * and a given address is always the same type, so ===, SQL = and grouping all still work.
 *
 * Other large integers stay as JSON.parse rounds them: no stat uses FactionID, and 2^64 - 1 always
 * rounds to the same number.
 */
export function parseEntryForStats(text) {
  // Nearly every line has no number that large; JSON.parse is much quicker without a reviver.
  return hasPossiblyLargeInteger(text) ? JSON.parse(text, keepLargeSystemAddresses) : JSON.parse(text);
}

// A number that can be 2^53 or more: 17 or more digits, or 16 starting with a 9 (2^53 is
// 9007199254740992). Every line with a SystemAddress has 16 digits, so a pattern for 16 would match most.
const POSSIBLY_LARGE_INTEGER_PATTERN = /(?<![\d.])(?:\d{17,}|9\d{15})(?![\d.])/;

/** Whether a line of JSON may have an integer past 2^53 (it can also be in a string; parse to be sure). */
export function hasPossiblyLargeInteger(text) {
  return POSSIBLY_LARGE_INTEGER_PATTERN.test(text);
}

function keepLargeSystemAddresses(key, value, context) {
  if (key === 'SystemAddress' && typeof value === 'number' && !Number.isSafeInteger(value) && /^\d+$/.test(context?.source ?? '')) return context.source;
  return value;
}

/**
 * A number from a journal entry as its digits: a number, a decimal string (parseEntryForStats) or a
 * JSON.rawJSON value (parseJournalJson). Null for anything else.
 */
export function journalIntegerText(value) {
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : null;
  if (typeof value === 'string') return /^-?\d+$/.test(value) ? value : null;
  if (JSON.isRawJSON(value)) return JSON.stringify(value);
  return null;
}

/** Whether a value is a system address, however it was parsed (see journalIntegerText). */
export function isSystemAddress(value) {
  const text = journalIntegerText(value);
  return text !== null && !text.startsWith('-');
}

/** Whether two system addresses (or other journal integers) are the same, however each was parsed. */
export function isSameJournalInteger(first, second) {
  const firstText = journalIntegerText(first);
  return firstText !== null && firstText === journalIntegerText(second);
}
