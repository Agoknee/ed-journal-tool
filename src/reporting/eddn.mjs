import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { appVersion } from '../cli.mjs';
import { categoryOfEvent } from './categories.mjs';

/**
 * EDDN: turning journal entries into EDDN messages, and sending them. The rules are EDDN's
 * (schema READMEs and docs/Developers.md, on EDCD/EDDN's master branch), checked against EDMC's
 * plugins/eddn.py; the research is in docs/data-networks.md. The schemas EDJT sends are copied into
 * test/fixtures/eddn-schemas, and the tests check every message against them.
 *
 * Messages are built from each schema's own list of fields (not by removing known ones), because
 * most schemas refuse any field they don't list: a field the game adds later would otherwise make
 * EDDN refuse the message. Nothing about the commander is sent besides their name as uploaderID
 * (which EDDN hides) and the horizons/odyssey flags.
 *
 * Not sent: ScanOrganic (its schema isn't on EDDN's live branch yet), anything while the commander
 * is crew on someone else's ship (EDMC does the same), journals from the Legacy game client.
 */
export const EDDN_SOFTWARE_NAME = 'ED Journal Tool';
const SCHEMA_BASE = 'https://eddn.edcd.io/schemas';
const SEND_TIMEOUT_MS = 20 * 1000;

/** Events whose message needs the commander's location (to add StarSystem or StarPos, after checking it). */
const JOURNAL_EVENTS = new Set(['Docked', 'FSDJump', 'Scan', 'Location', 'SAASignalsFound', 'CarrierJump']);
const LOCATION_EVENTS = new Set(['Location', 'FSDJump', 'CarrierJump']);
/** Keys journal/1 refuses at the top level (personal data, or covered by other schemas). */
const JOURNAL_DISALLOWED = ['ActiveFine', 'CockpitBreach', 'BoostUsed', 'FuelLevel', 'FuelUsed', 'JumpDist', 'Latitude', 'Longitude', 'Wanted', 'IsNewEntry', 'NewTraitsDiscovered', 'Traits', 'VoucherAmount'];
/** Personal keys journal/1 refuses in each faction. */
const FACTION_DISALLOWED = ['HappiestSystem', 'HomeSystem', 'MyReputation', 'SquadronFaction'];
/** Module names outfitting/2 accepts; anything else (decals, paint jobs, ship kits) makes it refuse the whole message. */
const OUTFITTING_MODULE_PATTERN = /(^Hpt_|^hpt_|^Int_|^int_|_Armour_|_armour_)/;
const MISSION_TARGET_SIGNAL = '$USS_Type_MissionTarget;';

/**
 * Builds the EDDN messages for one journal entry (see services.mjs for the contract). `state` is
 * kept between entries: the game version, the horizons/odyssey flags, where the commander is, the
 * body they're near, whether they're crew, signals waiting to be sent together, and the last market
 * data sent (to skip sending the same again).
 */
export function buildEddnMessages(entry, { journalFile, commander, state }) {
  const { data } = entry;
  const messages = [];
  trackSession(entry, journalFile, state);
  if (journalFile.isLegacy) return messages;

  // Signals found by the FSS go together, sent when any other event comes (EDDN requires it).
  if (entry.event === 'FSSSignalDiscovered') {
    if (!state.isCrew) (state.pendingSignals ??= []).push(data);
    return messages;
  }
  if (state.pendingSignals?.length > 0) {
    const signalsMessage = buildSignalsMessage(state.pendingSignals, LOCATION_EVENTS.has(entry.event) ? locationOf(data) : state.location);
    state.pendingSignals = [];
    if (signalsMessage) messages.push(envelope('fsssignaldiscovered/1', signalsMessage, { state, commander }));
  }

  trackLocation(entry, state);
  if (state.isCrew) return messages;

  const message = buildMessage(entry, { journalFile, state });
  if (message) messages.push(envelope(message.schema, message.message, { state, commander }));
  return messages;
}

/** The game version and build (from Fileheader, untrimmed), horizons/odyssey (from LoadGame), crewing. */
function trackSession(entry, journalFile, state) {
  const { data } = entry;
  if (entry.event === 'Fileheader') {
    state.header = { journalFileId: entry.journalFileId, gameVersion: data.gameversion ?? '', gameBuild: data.build ?? '' };
    // A new journal: where the commander is will come again (Location at the start of a session).
    state.location = null;
    state.body = null;
    state.isCrew = false;
  } else if (state.header?.journalFileId !== entry.journalFileId) {
    // Started part-way through a journal: its stored version (the build trimmed, which is all there is).
    state.header = { journalFileId: entry.journalFileId, gameVersion: journalFile.gameVersion ?? '', gameBuild: journalFile.gameBuild ?? '' };
  }
  if (entry.event === 'LoadGame') {
    state.flags = {};
    if (typeof data.Horizons === 'boolean') state.flags.horizons = data.Horizons;
    if (typeof data.Odyssey === 'boolean') state.flags.odyssey = data.Odyssey;
    state.isCrew = false;
  }
  if (entry.event === 'JoinACrew') state.isCrew = data.Captain !== undefined && data.Captain !== state.commanderName;
  if (entry.event === 'QuitACrew' || entry.event === 'EndCrewSession') state.isCrew = false;
  if (entry.event === 'Commander' || entry.event === 'LoadGame') state.commanderName = data.Name ?? data.Commander ?? state.commanderName;
}

/** Where the commander is (from Location, FSDJump and CarrierJump), and the body they're near. */
function trackLocation(entry, state) {
  const { data } = entry;
  if (LOCATION_EVENTS.has(entry.event)) {
    state.location = locationOf(data);
    state.body = entry.event === 'Location' && data.BodyID !== undefined ? { id: data.BodyID, name: data.Body } : null;
  }
  if (entry.event === 'ApproachBody') state.body = { id: data.BodyID, name: data.Body };
  if (entry.event === 'LeaveBody') state.body = null;
}

function locationOf(data) {
  if (!Number.isInteger(data.SystemAddress) || !data.StarSystem || !Array.isArray(data.StarPos) || data.StarPos.length !== 3) return null;
  return { systemAddress: data.SystemAddress, starSystem: data.StarSystem, starPos: data.StarPos };
}

/**
 * The tracked location if it's the event's system (by address, and by name when the event has
 * one), else null: EDDN says to drop a message rather than add the wrong system to it (journal
 * events can arrive late, after a jump).
 */
function checkedLocation(state, systemAddress, systemName = null) {
  const location = state.location;
  if (!location || systemAddress !== location.systemAddress) return null;
  if (systemName && systemName !== location.starSystem) return null;
  return location;
}

/** The message for one event: { schema, message }, or null when nothing's sent for it. */
function buildMessage(entry, { journalFile, state }) {
  const { event, data } = entry;
  if (JOURNAL_EVENTS.has(event)) return buildJournalMessage(entry, state);
  switch (event) {
    case 'FSSDiscoveryScan':
    case 'FSSAllBodiesFound': {
      const location = checkedLocation(state, data.SystemAddress, data.SystemName);
      if (!location) return null;
      const fields = event === 'FSSDiscoveryScan' ? ['BodyCount', 'NonBodyCount'] : ['Count'];
      return { schema: `${event.toLowerCase()}/1`, message: { timestamp: data.timestamp, event, SystemName: data.SystemName, StarPos: location.starPos, SystemAddress: data.SystemAddress, ...pick(data, fields) } };
    }
    case 'FSSBodySignals': {
      const location = checkedLocation(state, data.SystemAddress);
      if (!location || !Number.isInteger(data.BodyID) || !Array.isArray(data.Signals)) return null;
      return {
        schema: 'fssbodysignals/1',
        message: {
          timestamp: data.timestamp, event, StarSystem: location.starSystem, StarPos: location.starPos, SystemAddress: data.SystemAddress,
          BodyID: data.BodyID, ...(data.BodyName ? { BodyName: data.BodyName } : {}),
          Signals: data.Signals.map((signal) => pick(signal, ['Type', 'Count'])),
        },
      };
    }
    case 'CodexEntry':
      return buildCodexMessage(data, state);
    case 'ApproachSettlement': {
      const location = checkedLocation(state, data.SystemAddress);
      if (!location || typeof data.Latitude !== 'number' || typeof data.Longitude !== 'number' || !Number.isInteger(data.BodyID) || !data.BodyName || !data.Name) return null;
      return {
        schema: 'approachsettlement/1',
        message: {
          timestamp: data.timestamp, event, StarSystem: location.starSystem, StarPos: location.starPos, SystemAddress: data.SystemAddress,
          ...pick(data, ['Name', 'MarketID', 'BodyID', 'BodyName', 'Latitude', 'Longitude', 'StationGovernment', 'StationAllegiance', 'StationServices', 'StationEconomy']),
          ...(data.StationFaction ? { StationFaction: pick(data.StationFaction, ['Name', 'FactionState']) } : {}),
          ...(Array.isArray(data.StationEconomies) ? { StationEconomies: data.StationEconomies.map((economy) => pick(economy, ['Name', 'Proportion'])) } : {}),
        },
      };
    }
    case 'NavBeaconScan': {
      const location = checkedLocation(state, data.SystemAddress);
      if (!location) return null;
      return { schema: 'navbeaconscan/1', message: { timestamp: data.timestamp, event, StarSystem: location.starSystem, StarPos: location.starPos, SystemAddress: data.SystemAddress, ...pick(data, ['NumBodies']) } };
    }
    case 'ScanBaryCentre': {
      const location = checkedLocation(state, data.SystemAddress, data.StarSystem);
      if (!location || !Number.isInteger(data.BodyID)) return null;
      return {
        schema: 'scanbarycentre/1',
        message: {
          timestamp: data.timestamp, event, StarSystem: location.starSystem, StarPos: location.starPos, SystemAddress: data.SystemAddress, BodyID: data.BodyID,
          ...pick(data, ['SemiMajorAxis', 'Eccentricity', 'OrbitalInclination', 'Periapsis', 'OrbitalPeriod', 'AscendingNode', 'MeanAnomaly']),
        },
      };
    }
    case 'DockingGranted':
    case 'DockingDenied':
      if (!Number.isInteger(data.MarketID) || typeof data.StationName !== 'string') return null;
      return { schema: `${event.toLowerCase()}/1`, message: { timestamp: data.timestamp, event, ...pick(data, ['MarketID', 'StationName', 'StationType', event === 'DockingGranted' ? 'LandingPad' : 'Reason']) } };
    case 'NavRoute':
      return buildNavRouteMessage(entry, journalFile);
    case 'Market':
      return buildCommodityMessage(entry, journalFile, state);
    case 'Outfitting':
      return buildOutfittingMessage(entry, journalFile, state);
    case 'Shipyard':
      return buildShipyardMessage(entry, journalFile, state);
    case 'FCMaterials':
      return buildCarrierMaterialsMessage(entry, journalFile, state);
    default:
      return null;
  }
}

/** journal/1: the event with personal and localised fields taken out, and the location added where it's missing. */
function buildJournalMessage({ event, data }, state) {
  if (!Number.isInteger(data.SystemAddress)) return null;
  const message = withoutLocalised(data);
  for (const key of JOURNAL_DISALLOWED) delete message[key];
  if (Array.isArray(message.Factions)) {
    message.Factions = message.Factions.map((faction) => {
      const kept = { ...faction };
      for (const key of FACTION_DISALLOWED) delete kept[key];
      return kept;
    });
  }
  if (!message.StarSystem || !Array.isArray(message.StarPos)) {
    const location = checkedLocation(state, data.SystemAddress, data.StarSystem);
    if (!location) return null;
    message.StarSystem ??= location.starSystem;
    message.StarPos ??= location.starPos;
  }
  return { schema: 'journal/1', message: { ...message, event } };
}

/** codexentry/1, with BodyName added when the event's BodyID is the body the commander is known to be at. */
function buildCodexMessage(data, state) {
  const location = checkedLocation(state, data.SystemAddress, data.System);
  const required = ['System', 'Name', 'Region', 'Category', 'SubCategory'];
  if (!location || !Number.isInteger(data.EntryID) || required.some((key) => typeof data[key] !== 'string' || !data[key])) return null;
  const message = {
    timestamp: data.timestamp, event: 'CodexEntry', System: data.System, StarPos: location.starPos, SystemAddress: data.SystemAddress,
    ...pick(data, ['EntryID', 'Name', 'Region', 'Category', 'SubCategory', 'Latitude', 'Longitude', 'NearestDestination', 'VoucherAmount', 'BodyID']),
  };
  if (Array.isArray(data.Traits)) {
    if (data.Traits.some((trait) => typeof trait !== 'string' || !trait)) return null;
    message.Traits = data.Traits;
  }
  if (Number.isInteger(data.BodyID) && state.body?.id === data.BodyID && state.body.name) message.BodyName = state.body.name;
  return { schema: 'codexentry/1', message };
}

/**
 * fsssignaldiscovered/1 from the signals waiting, in the system they were found in: the jump event
 * that follows them (Odyssey writes signals before the jump), or the tracked location. Signals from
 * another system, and mission targets (which only that commander can use), are left out.
 */
function buildSignalsMessage(signals, location) {
  if (!location) return null;
  const kept = signals
    .filter((signal) => signal.SystemAddress === location.systemAddress && signal.USSType !== MISSION_TARGET_SIGNAL && signal.SignalName)
    .map((signal) => pick(signal, ['timestamp', 'SignalName', 'SignalType', 'IsStation', 'USSType', 'SpawningState', 'SpawningFaction', 'SpawningPower', 'OpposingPower', 'ThreatLevel']));
  if (kept.length === 0) return null;
  return { event: 'FSSSignalDiscovered', timestamp: kept[0].timestamp, SystemAddress: location.systemAddress, StarSystem: location.starSystem, StarPos: location.starPos, signals: kept };
}

/**
 * A companion file the game writes beside the journal (Market.json, NavRoute.json, ...), if it's
 * the one this entry announced: same event and timestamp (and market). It's overwritten by the next
 * one, so an entry read late (a catch-up) usually finds a newer file, and nothing is sent.
 */
function readCompanionFile(entry, journalFile, fileName) {
  if (!journalFile.directory) return null;
  const filePath = path.join(journalFile.directory, fileName);
  if (!existsSync(filePath)) return null;
  let contents;
  try {
    contents = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
  if (contents?.event !== entry.event || contents.timestamp !== entry.data.timestamp) return null;
  if (entry.data.MarketID !== undefined && contents.MarketID !== entry.data.MarketID) return null;
  return contents;
}

function buildNavRouteMessage(entry, journalFile) {
  const file = readCompanionFile(entry, journalFile, 'NavRoute.json');
  if (!Array.isArray(file?.Route) || file.Route.length === 0) return null;
  return { schema: 'navroute/1', message: { timestamp: file.timestamp, event: 'NavRoute', Route: file.Route.map((stop) => pick(stop, ['StarSystem', 'SystemAddress', 'StarPos', 'StarClass'])) } };
}

/** commodity/3 from Market.json. An empty list is sent too: a carrier's market emptying matters. */
function buildCommodityMessage(entry, journalFile, state) {
  const file = readCompanionFile(entry, journalFile, 'Market.json');
  if (!file || !Array.isArray(file.Items) || !file.StarSystem || !file.StationName || !Number.isInteger(file.MarketID)) return null;
  const commodities = file.Items
    .filter((item) => item.Category !== '$MARKET_category_nonmarketable;')
    .map((item) => ({
      name: canonicalCommodityName(item.Name),
      meanPrice: item.MeanPrice, buyPrice: item.BuyPrice, stock: item.Stock, stockBracket: item.StockBracket,
      sellPrice: item.SellPrice, demand: item.Demand, demandBracket: item.DemandBracket,
    }))
    // By character code, like EDMC (Python's sort), not by language rules.
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const message = {
    systemName: file.StarSystem, stationName: file.StationName, marketId: file.MarketID, timestamp: file.timestamp,
    ...(file.StationType ? { stationType: file.StationType } : {}),
    ...(file.CarrierDockingAccess ? { carrierDockingAccess: file.CarrierDockingAccess } : {}),
    commodities,
  };
  return unlessUnchanged(state, 'commodity', file.MarketID, commodities, { schema: 'commodity/3', message });
}

/** "$platinum_name;" -> "platinum", as EDDN asks. */
function canonicalCommodityName(name) {
  const match = /\$(.+)_name;/.exec(name ?? '');
  return (match ? match[1] : String(name ?? '')).toLowerCase();
}

/** outfitting/2 from Outfitting.json: module names only, those the schema accepts, without the planetary approach suite. */
function buildOutfittingMessage(entry, journalFile, state) {
  const file = readCompanionFile(entry, journalFile, 'Outfitting.json');
  if (!file || !Array.isArray(file.Items) || !file.StarSystem || !file.StationName || !Number.isInteger(file.MarketID)) return null;
  const modules = [...new Set(file.Items
    .map((item) => String(item.Name ?? '').replace(/^hpt_|^int_|armour_/i, (prefix) => prefix[0].toUpperCase() + prefix.slice(1).toLowerCase()))
    .filter((name) => OUTFITTING_MODULE_PATTERN.test(name) && name.toLowerCase() !== 'int_planetapproachsuite'))].sort();
  if (modules.length === 0) return null;
  const message = { systemName: file.StarSystem, stationName: file.StationName, marketId: file.MarketID, timestamp: file.timestamp, modules };
  return unlessUnchanged(state, 'outfitting', file.MarketID, modules, { schema: 'outfitting/2', message });
}

/** shipyard/2 from Shipyard.json: the ship types for sale. */
function buildShipyardMessage(entry, journalFile, state) {
  const file = readCompanionFile(entry, journalFile, 'Shipyard.json');
  if (!file || !Array.isArray(file.PriceList) || !file.StarSystem || !file.StationName || !Number.isInteger(file.MarketID)) return null;
  const ships = [...new Set(file.PriceList.map((ship) => ship.ShipType).filter((shipType) => typeof shipType === 'string' && shipType))].sort();
  if (ships.length === 0) return null;
  const message = { systemName: file.StarSystem, stationName: file.StationName, marketId: file.MarketID, timestamp: file.timestamp, ships };
  return unlessUnchanged(state, 'shipyard', file.MarketID, ships, { schema: 'shipyard/2', message });
}

/** fcmaterials_journal/1 from FCMaterials.json (a carrier's bartender). */
function buildCarrierMaterialsMessage(entry, journalFile, state) {
  const file = readCompanionFile(entry, journalFile, 'FCMaterials.json');
  if (!file || !Array.isArray(file.Items) || !Number.isInteger(file.MarketID) || !file.CarrierName || !file.CarrierID) return null;
  const items = file.Items.map((item) => pick(item, ['id', 'Name', 'Price', 'Stock', 'Demand']));
  const message = { timestamp: file.timestamp, event: 'FCMaterials', MarketID: file.MarketID, CarrierName: file.CarrierName, CarrierID: file.CarrierID, Items: items };
  return unlessUnchanged(state, 'fcmaterials', file.MarketID, items, { schema: 'fcmaterials_journal/1', message });
}

/** The message, unless the same list was the last sent for this market (opening the screen again). */
function unlessUnchanged(state, kind, marketId, contents, message) {
  const fingerprint = createHash('sha256').update(JSON.stringify(contents)).digest('base64');
  state.lastSent ??= {};
  const last = state.lastSent[kind];
  if (last?.marketId === marketId && last.fingerprint === fingerprint) return null;
  state.lastSent[kind] = { marketId, fingerprint };
  return message;
}

/**
 * The outbox message: the schema it's for (without /test, which is decided when sending), the
 * header, and the message with the horizons/odyssey flags when LoadGame said them.
 */
function envelope(schema, message, { state, commander }) {
  const gameVersion = state.header?.gameVersion ?? '';
  return {
    category: categoryOfEvent(message.event ?? eventOfSchema(schema)),
    event: message.event ?? eventOfSchema(schema),
    timestamp: message.timestamp,
    message: {
      schemaRef: `${SCHEMA_BASE}/${schema}`,
      // Data from a test version of the game only ever goes to the test schemas.
      isBeta: /alpha|beta/i.test(gameVersion),
      header: { uploaderID: commander.name, softwareName: EDDN_SOFTWARE_NAME, softwareVersion: appVersion, gameversion: gameVersion, gamebuild: state.header?.gameBuild ?? '' },
      message: { ...message, ...state.flags },
    },
  };
}

function eventOfSchema(schema) {
  return { 'commodity/3': 'Market', 'outfitting/2': 'Outfitting', 'shipyard/2': 'Shipyard' }[schema] ?? schema;
}

/** The given keys of an object, those it has (undefined left out). */
function pick(source, keys) {
  return Object.fromEntries(keys.filter((key) => source?.[key] !== undefined && source[key] !== null).map((key) => [key, source[key]]));
}

/** A deep copy without any key ending in _Localised. */
function withoutLocalised(value) {
  if (Array.isArray(value)) return value.map(withoutLocalised);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !key.endsWith('_Localised')).map(([key, item]) => [key, withoutLocalised(item)]));
}

/**
 * Sends a batch of EDDN messages, one request each (EDDN takes one per request), one after another
 * over the same kept-alive connection: EDDN allows 50 connections per address, shared with every
 * other tool on the computer. Stops at the first that should be tried again later; the rest wait.
 */
export async function sendEddnMessages({ messages, endpoints, signal, fetch: fetchFunction = fetch }) {
  const results = [];
  for (const outboxMessage of messages) {
    const { schemaRef, isBeta, header, message } = outboxMessage.message;
    const body = gzipSync(JSON.stringify({ $schemaRef: endpoints.eddnTestSchemas || isBeta ? `${schemaRef}/test` : schemaRef, header, message }));
    let response;
    let text = '';
    try {
      response = await fetchFunction(endpoints.eddn, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'User-Agent': `${EDDN_SOFTWARE_NAME}/${appVersion}` },
        body,
        signal: AbortSignal.any([signal, AbortSignal.timeout(SEND_TIMEOUT_MS)].filter(Boolean)),
      });
      text = (await response.text()).trim();
    } catch (error) {
      results.push({ id: outboxMessage.id, outcome: 'retry', reason: `couldn't reach EDDN: ${error.message}` });
      break;
    }
    const result = { id: outboxMessage.id, httpStatus: response.status };
    if (response.status === 200) {
      results.push({ ...result, outcome: 'sent' });
      continue;
    }
    const reason = `EDDN answered ${response.status}${text ? `: ${text.slice(0, 300)}` : ''}`;
    if (response.status === 400 || response.status === 413) {
      // Never retried (EDDN's rules); one bad message doesn't hold up the rest.
      results.push({ ...result, outcome: 'failed', reason });
      continue;
    }
    if (response.status === 426) {
      results.push({ ...result, outcome: 'failed', reason });
      return { results, stop: { scope: 'service', reason: 'EDDN no longer accepts the schema EDJT sends. Update EDJT.' } };
    }
    if (response.status === 403) {
      results.push({ ...result, outcome: 'retry', reason });
      return { results, stop: { scope: 'service', reason: `EDDN refused EDJT's messages (${reason}).` } };
    }
    results.push({ ...result, outcome: 'retry', reason });
    break;
  }
  // Those not tried this time wait for the next turn, as they were.
  for (const outboxMessage of messages.slice(results.length)) results.push({ id: outboxMessage.id, outcome: 'later' });
  return { results };
}
