/**
 * The services EDJT can report to, and what the reporter (reporter.mjs) needs to know about each.
 * Research and the agreed plan: docs/data-networks.md.
 *
 * A service turns a commander's journal entries into messages (buildMessages) and sends them
 * (send). Until those are written a service is listed, can be set up and keeps its place in the
 * journals, but builds and sends nothing (the dashboard says it isn't sending yet). The same goes
 * for a service whose isReady(endpoints) says no (EDSM, outside the test copy, until it's checked).
 *
 * buildMessages(entry, context) returns [{ category, event, timestamp, message }]:
 * - entry: { id, journalFileId, commanderId, timestamp, event, data }
 * - context: { journalFile: { gameVersion, gameBuild, isOdyssey, isLegacy, directory }, commander: { id, name, fid },
 *   state, endpoints } where state is this service's own object for the commander, kept between
 *   entries (and restarts) and changed in place, and endpoints is where reports go (endpoints.mjs).
 *
 * send({ messages, commander, credentials, endpoints, signal }) sends one batch (the outbox rows,
 * oldest first, their message parsed) and returns { results: [{ id, outcome, reason, httpStatus }],
 * stop }:
 * - outcome: sent | retry (try again later) | skipped (dropped, nothing wrong with sending) | failed
 *   (dropped as an error) | later (not tried this time; left as it was);
 * - stop, optional: { scope: 'commander' | 'service', reason } when nothing more should be sent for
 *   this commander (a refused API key) or at all (EDJT's version blocked), until the user acts or
 *   EDJT restarts.
 */

import { buildEddnMessages, sendEddnMessages } from './eddn.mjs';
import { buildEdsmMessages, primeEdsmState, sendEdsmMessages } from './edsm.mjs';
import { buildInaraMessages, inaraStateKeys, sendInaraMessages } from './inara.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * @typedef {object} ReportingService
 * @property {string} name
 * @property {string} title
 * @property {string} description
 * @property {boolean} needsApiKey
 * @property {string | null} serviceNameLabel  a name the service needs besides the in-game one (EDSM's commander name), or null
 * @property {(message: object) => string[]} [stateKeys]  for a service that keeps only the newest of
 *   some things (Inara: a ship, the location), what a message sets: a catch-up's message is skipped
 *   when one sent after it set the same thing (reporter.mjs releaseHeld)
 * @property {number | null} maxMessageAgeMs  older messages are skipped rather than sent
 * @property {number} batchSize
 * @property {number} minSendIntervalMs  per commander
 * @property {boolean} isSending  whether building and sending are written yet
 * @property {(endpoints: object) => boolean} [isReady]  whether it sends where these endpoints go (sends everywhere when missing)
 * @property {(entry: object, context: { journalFile: object, state: object }) => void} [primeState]  when the service is
 *   turned on, reads the session so far into its state without building messages (EDSM: where the commander is)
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
    maxMessageAgeMs: null,
    // One message per request, sent one after another (eddn.mjs).
    batchSize: 20,
    minSendIntervalMs: 0,
    isSending: true,
    buildMessages: buildEddnMessages,
    send: sendEddnMessages,
  },
  {
    name: 'inara',
    title: 'Inara',
    description: 'Your Inara commander profile: travel log, ships, materials, ranks, missions and more. Needs your Inara API key (Inara → Settings → API key).',
    needsApiKey: true,
    serviceNameLabel: null,
    maxMessageAgeMs: 30 * DAY_MS,
    // One request per commander at most every 35 s, with what's waiting (inara.mjs; EDMC's pace).
    batchSize: 100,
    minSendIntervalMs: 35 * 1000,
    isSending: true,
    stateKeys: inaraStateKeys,
    buildMessages: buildInaraMessages,
    send: sendInaraMessages,
  },
  {
    name: 'edsm',
    title: 'EDSM',
    description: 'Your EDSM flight log and commander profile, and the discoveries credited to you. Needs your EDSM commander name and API key (EDSM → My API Key).',
    needsApiKey: true,
    serviceNameLabel: 'EDSM commander name',
    maxMessageAgeMs: null,
    // Up to 200 events a request (EDDiscovery's cap; EDSM states none), following its rate-limit headers (edsm.mjs).
    batchSize: 200,
    minSendIntervalMs: 10 * 1000,
    isSending: true,
    // Held back to the test copy's stand-ins until EDJT's EDSM messages were checked; now live (endpoints.mjs EDSM_SENDS_LIVE).
    isReady: (endpoints) => endpoints.edsmSendsLive === true,
    primeState: primeEdsmState,
    buildMessages: buildEdsmMessages,
    send: sendEdsmMessages,
  },
];

// Pause categories, in their own file so service modules can use them without importing this one.
export { categoryOfEvent, DROPPED_WHEN_PAUSED, EXPLORATION_EVENTS, MARKET_EVENTS, REPORTING_CATEGORIES } from './categories.mjs';
