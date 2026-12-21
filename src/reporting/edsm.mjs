import { appVersion } from '../cli.mjs';
import { categoryOfEvent } from './categories.mjs';
import { readCompanionFile } from '../journals/companion-files.mjs';
import { isSystemAddress } from '../journals/journal-json.mjs';

/**
 * EDSM: journal entries sent to EDSM's journal API (https://www.edsm.net/en/api-journal-v1; the
 * research is in docs/data-networks.md, "EDSM"). Unlike EDDN and Inara, EDSM takes journal lines
 * as the game wrote them, plus the "transient state" fields its page asks clients to add (where the
 * commander is, and in which ship), and decides itself what to keep. Events on EDSM's discard list
 * aren't sent; the list is read from EDSM while running, as EDSM asks, with a copy built in until
 * then. EDMC's plugins/edsm.py was checked for what the page leaves out.
 *
 * Each outbox message is one event: { entry, gameVersion, gameBuild }. A request carries one game
 * version and build (EDSM's fields are per request).
 *
 * Not sent: anything from the Legacy client, a beta, or an unknown game version (EDSM takes only
 * the live game), anything while crewing on someone else's ship.
 */
export const EDSM_SOFTWARE_NAME = 'ED Journal Tool';
const SEND_TIMEOUT_MS = 20 * 1000;
const DISCARD_LIST_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const DISCARD_LIST_RETRY_MS = 10 * 60 * 1000;

/**
 * Events EDSM throws away, until its own list has been read: the frequent ones from the list on
 * its page (2026-11-25). The list read from EDSM replaces it, so this only saves building messages
 * EDSM would discard.
 */
const BUILT_IN_DISCARD_LIST = [
  'Music', 'Status', 'Market', 'Shipyard', 'Outfitting', 'ModuleInfo', 'SendText', 'ReceiveText', 'Fileheader', 'Commander',
  'DockingRequested', 'DockingGranted', 'DockingDenied', 'DockingCancelled', 'DockingTimeout', 'SupercruiseEntry', 'SupercruiseExit',
  'NavRoute', 'NavRouteClear', 'FSSSignalDiscovered', 'ScanBaryCentre', 'FSSBodySignals', 'SAASignalsFound', 'ScanOrganic',
  'Bounty', 'FactionKillBond', 'CapShipBond', 'UnderAttack', 'HullDamage', 'ShieldState', 'CockpitBreached', 'HeatWarning',
  'ShipTargeted', 'Scanned', 'Touchdown', 'Liftoff', 'ApproachBody', 'LeaveBody', 'Embark', 'Disembark', 'LaunchSRV', 'DockSRV',
  'VehicleSwitch', 'NavBeaconScan', 'DiscoveryScan', 'DatalinkScan', 'MaterialDiscovered', 'ProspectedAsteroid', 'AsteroidCracked',
  'SuitLoadout', 'CreateSuitLoadout', 'SwitchSuitLoadout', 'PVPKill',
  // Carrier and colonisation events on EDSM's list. CarrierLocation isn't (checked 2026-12-01: a
  // fleet carrier's position is kept), though the page's list once suggested it.
  'CarrierStats', 'ColonisationConstructionDepot',
];

/** The discard list read from EDSM, by its address: { events: Set, readAt, isStale }. */
const discardLists = new Map();

function currentDiscardList(discardUrl) {
  return discardLists.get(discardUrl)?.events ?? new Set(BUILT_IN_DISCARD_LIST);
}

/** Reads EDSM's discard list when it's missing, old or said to be out of date (a 304). Failing, the last one is kept. */
async function refreshDiscardList(discardUrl, { fetchFunction, signal, now }) {
  const known = discardLists.get(discardUrl);
  if (known && !known.isStale && now - known.readAt < DISCARD_LIST_MAX_AGE_MS) return;
  if (known?.failedAt && now - known.failedAt < DISCARD_LIST_RETRY_MS) return;
  try {
    const response = await fetchFunction(discardUrl, {
      headers: { 'User-Agent': `${EDSM_SOFTWARE_NAME}/${appVersion}` },
      signal: AbortSignal.any([signal, AbortSignal.timeout(SEND_TIMEOUT_MS)].filter(Boolean)),
    });
    const list = response.ok ? await response.json() : null;
    if (!Array.isArray(list) || list.length === 0) throw new Error(`EDSM answered ${response.status}`);
    // EDMC keeps sending Docked whatever the list says; EDSM's own page doesn't list it either.
    discardLists.set(discardUrl, { events: new Set(list.filter((event) => typeof event === 'string' && event !== 'Docked')), readAt: now, isStale: false });
  } catch {
    discardLists.set(discardUrl, { ...(known ?? { events: new Set(BUILT_IN_DISCARD_LIST), readAt: 0 }), failedAt: now });
  }
}

/** For tests: forget the discard lists read. */
export function resetEdsmDiscardLists() {
  discardLists.clear();
}

const LOCATION_EVENTS = new Set(['Location', 'FSDJump', 'CarrierJump', 'Docked']);
const COMPANION_FILES = { Cargo: { file: 'Cargo.json', has: ['Inventory'] }, ShipLocker: { file: 'ShipLocker.json', has: ['Items', 'Components', 'Consumables', 'Data'] }, Backpack: { file: 'Backpack.json', has: ['Items', 'Components', 'Consumables', 'Data'] } };

/**
 * Builds the EDSM message for one journal entry (see services.mjs for the contract), with EDSM's
 * transient state fields added as of that entry. `state` is kept between entries: the game version
 * and build, crewing, the system and station, and the ship.
 */
export function buildEdsmMessages(entry, { journalFile, state, endpoints }) {
  const { event, data } = entry;
  trackSession(entry, journalFile, state);
  trackTransientState(entry, state);
  const gameVersion = state.header?.gameVersion ?? '';
  if (journalFile.isLegacy || !gameVersion || /alpha|beta/i.test(gameVersion) || state.isCrew) return [];
  if (currentDiscardList(endpoints?.edsmDiscard).has(event)) return [];

  // The game writes some lists only to a companion file after session start; EDSM wants them in the event.
  let journalEntry = data;
  const companion = COMPANION_FILES[event];
  if (companion && !companion.has.some((key) => Array.isArray(data[key]))) {
    const file = readCompanionFile(entry, journalFile, companion.file);
    if (file) journalEntry = file;
  }
  const transient = {
    _systemAddress: state.systemAddress ?? null,
    _systemName: state.systemName ?? null,
    _systemCoordinates: state.systemCoordinates ?? null,
    _marketId: state.marketId ?? null,
    _stationName: state.stationName ?? null,
    _shipId: state.shipId ?? null,
  };
  return [{
    category: categoryOfEvent(event),
    event,
    timestamp: data.timestamp,
    message: { entry: { ...journalEntry, ...transient }, gameVersion, gameBuild: state.header?.gameBuild ?? '' },
  }];
}

/**
 * Catches up on where the commander is from entries that won't be sent: the session so far, when
 * EDSM is turned on mid-session (reporter.mjs startCursor). Otherwise the ship (from the session's
 * Loadout) would be missing until the next ship change, and the system until the next jump.
 */
export function primeEdsmState(entry, { journalFile, state }) {
  trackSession(entry, journalFile, state);
  trackTransientState(entry, state);
}

/** The game version and build (Fileheader's, untrimmed), and crewing on someone else's ship. */
function trackSession(entry, journalFile, state) {
  const { data } = entry;
  if (entry.event === 'Fileheader') {
    state.header = { journalFileId: entry.journalFileId, gameVersion: data.gameversion ?? '', gameBuild: data.build ?? '' };
    state.isCrew = false;
  } else if (state.header?.journalFileId !== entry.journalFileId) {
    state.header = { journalFileId: entry.journalFileId, gameVersion: journalFile.gameVersion ?? '', gameBuild: journalFile.gameBuild ?? '' };
  }
  if (entry.event === 'Commander' || entry.event === 'LoadGame') state.commanderName = data.Name ?? data.Commander ?? state.commanderName;
}

/**
 * EDSM's transient state, as the JavaScript on its page keeps it (with CarrierJump moving the
 * system like FSDJump, and the system's address kept too).
 */
function trackTransientState({ event, data }, state) {
  if (event === 'LoadGame') {
    clearLocation(state);
    state.isCrew = false;
  }
  if (LOCATION_EVENTS.has(event)) {
    if (data.StarSystem && data.StarSystem !== state.systemName) state.systemCoordinates = null;
    if (data.StarSystem) state.systemName = data.StarSystem;
    // Past 2^53 a JSON.rawJSON value, sent digit for digit (journal-json.mjs).
    if (isSystemAddress(data.SystemAddress)) state.systemAddress = data.SystemAddress;
    if (Array.isArray(data.StarPos)) state.systemCoordinates = data.StarPos;
    if (Number.isInteger(data.MarketID)) state.marketId = data.MarketID;
    if (data.StationName) state.stationName = data.StationName;
    // Arriving somewhere undocked: no station.
    if ((event === 'FSDJump' || event === 'Location') && !data.Docked) {
      state.marketId = null;
      state.stationName = null;
    }
  }
  if (event === 'Undocked') {
    state.marketId = null;
    state.stationName = null;
  }
  if (event === 'SetUserShipName' || event === 'ShipyardSwap' || event === 'Loadout') {
    if (Number.isInteger(data.ShipID)) state.shipId = data.ShipID;
  }
  if (event === 'ShipyardBuy') state.shipId = null;
  if (event === 'JoinACrew') {
    state.isCrew = data.Captain !== undefined && data.Captain !== state.commanderName;
    clearLocation(state);
  }
  if (event === 'QuitACrew') {
    state.isCrew = false;
    clearLocation(state);
  }
}

function clearLocation(state) {
  state.systemAddress = null;
  state.systemName = null;
  state.systemCoordinates = null;
  state.marketId = null;
  state.stationName = null;
}

/** When EDSM's rate limit lets the next request go, by EDSM address and commander. */
const rateLimitedUntil = new Map();

/**
 * Sends a batch of events in one request, as form fields (as EDMC does), with the commander's EDSM
 * name and key. One game version and build per request: the rest wait for the next turn. Events
 * now on EDSM's discard list are skipped. EDSM's answers (its msgnum codes, docs/data-networks.md):
 * - for the request: 1xx fine (each event has its own code), 201-203 the name or key is wrong
 *   (stop for the commander), 205 EDJT's version is blocked (stop EDSM), 204 and 206-208 a fault in
 *   EDJT's request (not retried), anything else tried again later;
 * - per event: 1xx done (101-103: already had it), 304 on the discard list (skipped, the list is
 *   read again), 451-453 a system EDSM doesn't know or a repeated visit (skipped, not an error),
 *   500 tried again, anything else failed (not retried).
 * When X-Rate-Limit-Remaining reaches 0, nothing more goes until X-Rate-Limit-Reset.
 */
export async function sendEdsmMessages({ messages, commander, credentials, endpoints, signal, fetch: fetchFunction = fetch, now = Date.now() }) {
  const results = [];
  const limitKey = `${endpoints.edsm}/${commander?.id ?? credentials.serviceName}`;
  if ((rateLimitedUntil.get(limitKey) ?? 0) > now) return { results: messages.map((message) => ({ id: message.id, outcome: 'later' })) };

  await refreshDiscardList(endpoints.edsmDiscard, { fetchFunction, signal, now });
  const discarded = currentDiscardList(endpoints.edsmDiscard);
  const first = messages.find((message) => !discarded.has(message.event));
  const batch = [];
  // In order, up to the first of another game version or build: that one and the rest wait.
  let hasVersionChanged = false;
  for (const message of messages) {
    hasVersionChanged ||= Boolean(first) && (message.message.gameVersion !== first.message.gameVersion || message.message.gameBuild !== first.message.gameBuild);
    if (hasVersionChanged) results.push({ id: message.id, outcome: 'later' });
    else if (discarded.has(message.event)) results.push({ id: message.id, outcome: 'skipped', reason: 'on EDSM\'s discard list' });
    else batch.push(message);
  }
  if (batch.length === 0) return { results };

  const form = new URLSearchParams({
    commanderName: credentials.serviceName,
    apiKey: credentials.apiKey,
    fromSoftware: EDSM_SOFTWARE_NAME,
    fromSoftwareVersion: appVersion,
    fromGameVersion: first.message.gameVersion,
    fromGameBuild: first.message.gameBuild,
    message: JSON.stringify(batch.map((message) => message.message.entry)),
  });
  const all = (outcome, reason, httpStatus = null) => ({ results: [...results, ...batch.map((message) => ({ id: message.id, outcome, reason, httpStatus }))] });

  let response;
  let text = '';
  try {
    response = await fetchFunction(endpoints.edsm, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': `${EDSM_SOFTWARE_NAME}/${appVersion}` },
      body: form.toString(),
      signal: AbortSignal.any([signal, AbortSignal.timeout(SEND_TIMEOUT_MS)].filter(Boolean)),
    });
    text = (await response.text()).trim();
  } catch (error) {
    return all('retry', `couldn't reach EDSM: ${error.message}`);
  }
  const remaining = Number.parseInt(response.headers.get('x-rate-limit-remaining') ?? '', 10);
  const reset = Number.parseInt(response.headers.get('x-rate-limit-reset') ?? '', 10);
  // The reset is a Unix time in seconds (as EDMC reads it).
  if (remaining === 0 && Number.isFinite(reset)) rateLimitedUntil.set(limitKey, reset * 1000);

  if (response.status !== 200) return all('retry', `EDSM answered ${response.status}${text ? `: ${text.slice(0, 300)}` : ''}`, response.status);
  let reply;
  try {
    reply = JSON.parse(text);
  } catch {
    return all('retry', `EDSM's answer couldn't be read: ${text.slice(0, 300)}`, response.status);
  }
  const code = reply?.msgnum;
  const describe = (number, message) => `EDSM answered ${number}${message ? `: ${String(message).slice(0, 300)}` : ''}`;
  if (!Number.isInteger(code)) return all('retry', `EDSM's answer has no msgnum: ${text.slice(0, 300)}`, response.status);
  if ([201, 202, 203].includes(code)) {
    return { results: [...results, ...batch.map((message) => ({ id: message.id, outcome: 'later' }))], stop: { scope: 'commander', reason: `EDSM refused the commander name or API key (${describe(code, reply.msg)}). Check them in Settings.` } };
  }
  if (code === 205) {
    return { results: [...results, ...batch.map((message) => ({ id: message.id, outcome: 'later' }))], stop: { scope: 'service', reason: `EDSM no longer accepts this version of EDJT (${describe(code, reply.msg)}). Update EDJT.` } };
  }
  if (code === 204 || (code >= 206 && code <= 208)) return all('failed', describe(code, reply.msg), code);
  if (Math.floor(code / 100) !== 1) return all('retry', describe(code, reply.msg), code);

  const replies = Array.isArray(reply.events) ? reply.events : [];
  batch.forEach((message, index) => {
    const eventReply = replies[index];
    const eventCode = eventReply?.msgnum;
    if (!Number.isInteger(eventCode)) {
      results.push({ id: message.id, outcome: 'retry', reason: 'no answer from EDSM for this event', httpStatus: response.status });
      return;
    }
    const reason = describe(eventCode, eventReply.msg);
    if (Math.floor(eventCode / 100) === 1) {
      results.push({ id: message.id, outcome: 'sent', httpStatus: eventCode, ...(eventCode === 100 ? {} : { reason }) });
    } else if (eventCode === 304) {
      const list = discardLists.get(endpoints.edsmDiscard);
      if (list) list.isStale = true;
      results.push({ id: message.id, outcome: 'skipped', reason, httpStatus: eventCode });
    } else if (eventCode >= 451 && eventCode <= 453) {
      results.push({ id: message.id, outcome: 'skipped', reason, httpStatus: eventCode });
    } else if (eventCode === 500) {
      results.push({ id: message.id, outcome: 'retry', reason, httpStatus: eventCode });
    } else {
      results.push({ id: message.id, outcome: 'failed', reason, httpStatus: eventCode });
    }
  });
  return { results };
}
