/**
 * What pausing goes by. Market data goes stale, so while it's paused it's dropped rather than held.
 * "Everything" pauses all three.
 */
export const REPORTING_CATEGORIES = ['exploration', 'market', 'other'];
export const DROPPED_WHEN_PAUSED = new Set(['market']);

/** Journal events whose messages count as exploration data (EDDN's and EDSM's). */
export const EXPLORATION_EVENTS = new Set([
  'Scan', 'FSSDiscoveryScan', 'FSSAllBodiesFound', 'FSSBodySignals', 'FSSSignalDiscovered', 'SAASignalsFound', 'SAAScanComplete',
  'CodexEntry', 'ScanBaryCentre', 'NavBeaconScan', 'ScanOrganic',
]);

/** Journal events (and the files they come with) whose messages count as market data. */
export const MARKET_EVENTS = new Set(['Market', 'Outfitting', 'Shipyard', 'FCMaterials']);

/** The pause category for a message built from an event. */
export function categoryOfEvent(event) {
  if (EXPLORATION_EVENTS.has(event)) return 'exploration';
  if (MARKET_EVENTS.has(event)) return 'market';
  return 'other';
}
