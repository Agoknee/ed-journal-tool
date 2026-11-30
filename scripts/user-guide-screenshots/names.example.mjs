/**
 * Copy this to names.local.mjs (which git ignores) and fill in your own names: the real ones are what
 * the screenshots hide, so they never go in the repository. Other players' names, callsigns, FIDs,
 * carrier IDs and your user name in paths are handled without being listed here (see anonymizer.mjs).
 */

/** Exact text, replaced wherever it appears (longest first): commanders, carriers, ship names, squadrons. */
export const replacements = [
  ['MY COMMANDER', 'PHILIP J. FRY'],
  ['My Commander', 'Philip J. Fry'],
  ['N.A.C. My Carrier', 'N.A.C. Planet Express'],
  ['My Ship Name', 'Bessie'],
  ['MY SQUADRON NAME', 'DELIVERY BOY NETWORK'],
];

/** Regular expressions, for names in any case or ship idents ("AB-01C"). */
export const patterns = [
  [/my commander/gi, 'Fry'],
  [/\bAB-(\d\d[A-Z])\b/gi, 'PE-$1'],
];

/** Four-character squadron carrier callsigns and squadron tags, and what to show instead. */
export const shortCallsigns = {
  ABCD: 'DBNS',
};

/** The user name shown in paths instead of yours. */
export const fakeUserName = 'fry';

/** More text that must never show on a page (checked case-insensitively after each screenshot). */
export const leakChecks = [];
