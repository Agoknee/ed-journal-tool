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

/**
 * Staging, both optional. Systems shown under another name on every page (and bodies named after
 * them), except in records about the commanders in keepFor (real names): to keep a system you play
 * in a lot from turning up everywhere.
 */
export const systemRenames = [
  { from: 'HIP 12345', to: 'Plaa Trua AB-C d1-2', keepFor: ['My Commander'] },
];

/**
 * Where the Commanders page shows each commander (by made-up name), instead of where they are: any
 * of the travel locations' fields. A carrier shows as "carrier_name (station_name)" when it has a name.
 */
export const locations = {
  'Philip J. Fry': {
    star_system: 'Sol', system_address: 10477373803, body: 'Abraham Lincoln', body_type: 'Station',
    is_docked: 1, station_name: 'Abraham Lincoln', station_type: 'Orbis', carrier_name: null,
  },
};
