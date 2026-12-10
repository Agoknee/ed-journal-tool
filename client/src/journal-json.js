/**
 * A journal line for display, with every number as the game wrote it. JSON.parse rounds integers
 * too big for a JavaScript number (4.5's FactionID, the game's 18446744073709551615 for "none"), so
 * they're kept as JSON.rawJSON values, which JSON.stringify writes out digit for digit. A browser
 * that can't do that gets the line as it is (unformatted) when it has such a number.
 */
const canKeepExactIntegers = (() => {
  try {
    return typeof JSON.rawJSON === 'function' && JSON.parse('[1]', (key, value, context) => (key === '0' ? context?.source : value))[0] === '1';
  } catch {
    return false;
  }
})();
// More digits than any integer a JavaScript number holds exactly (2^53 has 16).
const LONG_INTEGER_PATTERN = /(?<![\d.])\d{16,}(?![\d.])/;

function keepLargeIntegers(key, value, context) {
  if (typeof value === 'number' && !Number.isSafeInteger(value) && /^-?\d+$/.test(context?.source ?? '')) return JSON.rawJSON(context.source);
  return value;
}

/** Pretty-printed (two-space indent) when it's JSON, otherwise the text as it is. */
export function formatJournalJson(text) {
  try {
    if (canKeepExactIntegers) return JSON.stringify(JSON.parse(text, keepLargeIntegers), null, 2);
    if (LONG_INTEGER_PATTERN.test(text)) return text;
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}
