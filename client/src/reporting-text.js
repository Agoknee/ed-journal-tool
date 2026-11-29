/** Words for reporting's pause categories (src/reporting/services.mjs REPORTING_CATEGORIES). */
export const CATEGORY_LABELS = {
  exploration: 'Exploration data',
  market: 'Market data',
  other: 'Everything else',
};

export const CATEGORY_DETAILS = {
  exploration: 'Scans, discoveries, codex entries',
  market: 'Commodities, outfitting, shipyard (dropped while paused: it goes stale)',
  other: 'Location, flight log, ships, ranks and the rest of your profile',
};

/** What's paused for a commander, in a few words. */
export function describePaused(paused) {
  if (paused.length === 0) return 'Not paused';
  if (paused.length === 3) return 'Everything paused';
  return `Paused: ${paused.map((category) => CATEGORY_LABELS[category].replace(' data', '').toLowerCase()).join(', ')}`;
}
