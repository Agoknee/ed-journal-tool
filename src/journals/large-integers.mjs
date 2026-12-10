import { GITHUB_REPOSITORY } from '../github/github-requests.mjs';
import { parseJournalJson } from './journal-json.mjs';

/**
 * Notices journal integers too big for a JavaScript number in fields EDJT doesn't expect them in,
 * so a game update that adds one (as 4.5 did with FactionID) shows on the Journals page instead of
 * quietly rounding. See journal-json.mjs for what happens to these numbers.
 *
 * Expected, so not shown: FactionID, and 18446744073709551615 (2^64 - 1, the game's "none") in any
 * field. Lines are only parsed again when they have a number that can be 2^53 or more (17 or more
 * digits, or 16 starting with a 9): every line with a SystemAddress has 16 digits, below that.
 */
const POSSIBLY_LARGE_NUMBER_PATTERN = /(?<![\d.])(?:\d{17,}|9\d{15})(?![\d.])/;
const NONE_VALUE = '18446744073709551615';
const EXPECTED_FIELDS = new Set(['FactionID']);

/** Whether a field path ('Jurisdictions[].FactionID') ends in a field expected to be large. */
function isExpectedField(path) {
  return EXPECTED_FIELDS.has(path.split('.').at(-1).replace(/(\[\])+$/, ''));
}

/** The unexpected large integers in a journal line: [{ field: 'Jurisdictions[].FactionID', value: '…' }]. */
export function findUnexpectedLargeIntegers(lineText) {
  if (!POSSIBLY_LARGE_NUMBER_PATTERN.test(lineText)) return [];
  const found = [];
  const visit = (value, path) => {
    if (JSON.isRawJSON(value)) {
      const digits = JSON.stringify(value);
      if (digits !== NONE_VALUE && !isExpectedField(path)) found.push({ field: path, value: digits });
    } else if (Array.isArray(value)) {
      for (const item of value) visit(item, `${path}[]`);
    } else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) visit(child, path ? `${path}.${key}` : key);
    }
  };
  try {
    visit(parseJournalJson(lineText), '');
  } catch {
    return [];
  }
  return found;
}

/** Records what a stored journal line has (by event and field, with the first value seen as the example). */
export function createLargeIntegerRecorder(database) {
  const upsert = database.prepare(`
    INSERT INTO journal_large_integers (event, field, example_value, first_seen, last_seen, entry_count) VALUES (?, ?, ?, ?, ?, 1)
    ON CONFLICT (event, field) DO UPDATE SET
      first_seen = MIN(COALESCE(first_seen, excluded.first_seen), COALESCE(excluded.first_seen, first_seen)),
      last_seen = MAX(COALESCE(last_seen, excluded.last_seen), COALESCE(excluded.last_seen, last_seen)),
      entry_count = entry_count + 1
    RETURNING entry_count
  `);
  /** Returns the fields seen for the first time (to log once). */
  return (lineText, journalEntry) => {
    const found = findUnexpectedLargeIntegers(lineText);
    // Several values of one field in a line (an array's) count as one entry.
    const fields = new Map();
    for (const { field, value } of found) if (!fields.has(field)) fields.set(field, value);
    const newFields = [];
    for (const [field, value] of fields) {
      const { entry_count: entryCount } = upsert.get(journalEntry.event, field, value, journalEntry.timestamp ?? null, journalEntry.timestamp ?? null);
      if (entryCount === 1) newFields.push(field);
    }
    return newFields;
  };
}

/**
 * What the Journals page shows: each field, and a link to report them. Fields recorded by an older
 * EDJT that this one expects (it was updated for them) are left out.
 */
export function getLargeIntegerReport(database) {
  const fields = database.prepare(`
    SELECT event, field, example_value AS exampleValue, first_seen AS firstSeen, last_seen AS lastSeen, entry_count AS entryCount
    FROM journal_large_integers ORDER BY first_seen, event, field
  `).all().map((row) => ({ ...row })).filter((row) => !isExpectedField(row.field));
  if (fields.length === 0) return { fields, reportUrl: null };
  const title = `Journal values too large to read exactly: ${fields.map((field) => `${field.event} ${field.field}`).join(', ')}`;
  const body = [
    'The Journals page lists journal values too large for EDJT to read exactly:',
    '',
    ...fields.map((field) => `- \`${field.event}\` \`${field.field}\`: e.g. ${field.exampleValue}, first seen ${field.firstSeen ?? 'unknown'}, ${field.entryCount} entries`),
  ].join('\n');
  const reportUrl = `https://github.com/${GITHUB_REPOSITORY}/issues/new?${new URLSearchParams({ title: title.slice(0, 200), body })}`;
  return { fields, reportUrl };
}
