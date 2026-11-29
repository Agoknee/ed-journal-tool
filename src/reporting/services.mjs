/**
 * The services EDJT can report to, and what the reporter (reporter.mjs) needs to know about each.
 * Research and the agreed plan: docs/data-networks.md.
 *
 * A service turns a commander's journal entries into messages (buildMessages) and sends them
 * (send). Until those are written a service is listed, can be set up and keeps its place in the
 * journals, but builds and sends nothing (isSending is false and the dashboard says so).
 *
 * buildMessages(entry, context) returns [{ category, event, timestamp, message }]:
 * - entry: { id, journalFileId, commanderId, timestamp, event, data }
 * - context: { journalFile: { gameVersion, gameBuild, isOdyssey, isLegacy }, commander: { id, name, fid },
 *   state } where state is this service's own object for the commander, kept between entries (and
 *   restarts) and changed in place.
 *
 * send({ messages, commander, credentials, endpoints, signal }) sends one batch (the outbox rows,
 * oldest first, their message parsed) and returns { results: [{ id, outcome, reason, httpStatus }],
 * stop }:
 * - outcome: sent | retry (try again later) | skipped (dropped, nothing wrong with sending) | failed
 *   (dropped as an error);
 * - stop, optional: { scope: 'commander' | 'service', reason } when nothing more should be sent for
 *   this commander (a refused API key) or at all (EDJT's version blocked), until the user acts or
 *   EDJT restarts.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * @typedef {object} ReportingService
 * @property {string} name
 * @property {string} title
 * @property {string} description
 * @property {boolean} needsApiKey
 * @property {string | null} serviceNameLabel  a name the service needs besides the in-game one (EDSM's commander name), or null
 * @property {boolean} waitsForCatchUp  newer messages wait until a commander's catch-up is sent or
 *   discarded, because the service could be confused by older ones arriving after them
 * @property {number | null} maxMessageAgeMs  older messages are skipped rather than sent
 * @property {number} batchSize
 * @property {number} minSendIntervalMs  per commander
 * @property {boolean} isSending  whether building and sending are written yet
 * @property {((entry: object, context: object) => object[]) | null} buildMessages
 * @property {((batch: object) => Promise<object>) | null} send
 */

/** @type {ReportingService[]} */
export const REPORTING_SERVICES = [
  {
    name: 'eddn',
    title: 'EDDN',
    description: 'The Elite Dangerous Data Network: systems, bodies, stations and markets, shared with Spansh, Inara, EDSM and other sites. Nothing about you is sent besides your commander name, which EDDN hides.',
    needsApiKey: false,
    serviceNameLabel: null,
    waitsForCatchUp: false,
    maxMessageAgeMs: null,
    batchSize: 1,
    minSendIntervalMs: 0,
    isSending: false,
    buildMessages: null,
    send: null,
  },
  {
    name: 'inara',
    title: 'Inara',
    description: 'Your Inara commander profile: travel log, ships, materials, ranks, missions and more. Needs your Inara API key (Inara → Settings → API key).',
    needsApiKey: true,
    serviceNameLabel: null,
    waitsForCatchUp: true,
    maxMessageAgeMs: 30 * DAY_MS,
    batchSize: 100,
    minSendIntervalMs: 35 * 1000,
    isSending: false,
    buildMessages: null,
    send: null,
  },
  {
    name: 'edsm',
    title: 'EDSM',
    description: 'Your EDSM flight log and commander profile, and the discoveries credited to you. Needs your EDSM commander name and API key (EDSM → My API Key).',
    needsApiKey: true,
    serviceNameLabel: 'EDSM commander name',
    waitsForCatchUp: true,
    maxMessageAgeMs: null,
    batchSize: 200,
    minSendIntervalMs: 10 * 1000,
    isSending: false,
    buildMessages: null,
    send: null,
  },
];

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
