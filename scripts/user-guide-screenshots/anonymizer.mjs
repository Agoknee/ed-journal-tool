/**
 * Renames everything that identifies a player in the dashboard's API responses, so the user guide's
 * screenshots can be taken from real data. The database isn't touched: take-screenshots.mjs runs this
 * over each /api response as the browser receives it, so every page, chart and canvas label (they all
 * come from the API) shows the made-up names.
 *
 * - Your own names (commanders, carriers, ships, squadrons) come from names.local.mjs, which git
 *   ignores: the real names in it are what the screenshots hide.
 * - Other players are found in the database: carrier names (from the market directory and carrier
 *   signals), chat senders, player interdictors and killers, and squadron applicants. They get names
 *   made from Futurama ones.
 * - Player chat messages, and squadrons' mottos and descriptions, are replaced with stock lines: other
 *   people's words aren't ours to publish.
 * - FIDs, carrier IDs (market IDs), callsigns and the Windows/Linux user name in paths are replaced
 *   by rule, wherever they appear.
 * NPCs, stations, systems and factions keep their game names, apart from staging in names.local.mjs:
 * systems shown under other names (systemRenames), and where the Commanders page shows each
 * commander (locations).
 * The page also mustn't warn about the clock of the computer taking the shots, or say it's a test copy.
 */
import os from 'node:os';

function hashText(text) {
  let value = 2166136261;
  for (const character of String(text)) {
    value ^= character.codePointAt(0);
    value = Math.imul(value, 16777619) >>> 0;
  }
  return value;
}

const PERSON_FIRST_NAMES = ['Hypnotoad', 'Slurms', 'Nibbler', 'Kif', 'Zapp', 'Hermes', 'Scruffy', 'Calculon', 'Lrrr', 'Morbo',
  'Linda', 'Elzar', 'Hedonismbot', 'Roberto', 'URL', 'Smitty', 'Flexo', 'Walt', 'Larry', 'Igner', 'Clamps', 'Joey',
  'Donbot', 'Cubert', 'Seymour', 'Nudar', 'Sal', 'Petunia', 'Barbados', 'Kwanzaabot', 'Abner', 'Hattie', 'Wernstrom',
  'Mandy', 'Labarbara', 'Dwight', 'Nd-Nd', 'Yivo', 'Fishy Joe', 'Bubblegum', 'Sweet Clyde', 'Hutch', 'Ethan Tate',
  'Leo', 'Inez', 'Glab', 'Bont', 'Sinclair', 'Michelle', 'Tinny Tim', 'Billionairebot', 'Boxy', 'Lucy Liubot',
  'Ogden', 'Pazuzu', 'Tonya', 'Langdon', 'Zip', 'Kwanzaa', 'Malachi'];
const PERSON_SUFFIXES = ['', ' 7', ' 42', ' Prime', ' Jr', ' 9000', ' III', ' of Omicron', ' XL', ' 1729', ' 2ACV', ' Mk II',
  ' the Great', ' 3000', ' of Decapod', ' Unit 1', ' 6', ' DOOP', ' Galt', ' 15'];
const CARRIER_FIRST_WORDS = ['Slurm', 'Brain Slug', 'Bachelor Chow', 'Popplers', 'Hypnotoad', 'Omicron', 'Decapodian',
  'Neutral', 'Robot', "Mom's", "Fishy Joe's", 'DOOP', 'Wormulon', 'Vergon', 'Amphibios', 'Chapek', 'Cookieville',
  'Tornadus', 'Luna', 'Mars Vegas', 'Spheron', 'Trisol', 'Eternium', 'Kwanzaa', 'Anthology', 'Lollipop', 'Momcorp'];
const CARRIER_LAST_WORDS = ['Express', 'Hauler', 'Depot', 'Barge', 'Lounge', 'Outpost', 'Freighter', 'Tanker', 'Diner',
  'Emporium', 'Market', 'Hub', 'Trader', 'Den', 'Dockyard', 'Ark', 'Bazaar', 'Palace', 'Annex', 'Cruiser'];
const CALLSIGN_CHARACTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789';
const CHAT_LINES = ['o7', 'Good news, everyone!', 'Shut up and take my credits!', 'I need a pad, any pad',
  'All Glory to the Hypnotoad', 'Bite my shiny metal hull', 'o7 cmdr', 'Why not Zoidberg?', 'thanks all!',
  'Slurm run, anyone?', 'stack is done, handing in', 'Neat', 'Not sure if docking or just crashing', 'fly safe',
  'Wing up?', 'carrier jumping in 15', 'I am the Delivery Boy', 'Sweet zombie Jesus, that was close',
  'Hooray, a happy ending for the rich people', 'ok', 'lol', 'gg'];
const SQUADRON_MOTTO = 'We deliver!';
const SQUADRON_DESCRIPTION = 'The finest delivery crew this side of the Neutral Planet. New crew welcome: bring your own ship.';

// The same real name always gets the same made-up one, so a player or carrier reads the same on every page.
function makePersonName(realName) {
  const value = hashText(realName);
  return PERSON_FIRST_NAMES[value % PERSON_FIRST_NAMES.length] + PERSON_SUFFIXES[(value >>> 8) % PERSON_SUFFIXES.length];
}
function makeCarrierName(realName) {
  const value = hashText(realName.toLowerCase());
  return `${CARRIER_FIRST_WORDS[value % CARRIER_FIRST_WORDS.length]} ${CARRIER_LAST_WORDS[(value >>> 8) % CARRIER_LAST_WORDS.length]}`;
}
function makeCallsign(realCallsign) {
  let value = hashText(`callsign:${realCallsign}`);
  let text = '';
  for (let index = 0; index < 6; index += 1) {
    text += CALLSIGN_CHARACTERS[value % CALLSIGN_CHARACTERS.length];
    value = Math.imul(value ^ (value >>> 13), 2654435761) >>> 0;
  }
  return `${text.slice(0, 3)}-${text.slice(3)}`;
}

// Fields holding other players' names (and NPCs', which are left alone, see isNpcRecord).
const PERSON_KEYS = new Set(['sender_name', 'senderName', 'recipient', 'killer_name', 'killerName', 'interdictor',
  'pilot_name', 'pilotName', 'killers', 'interdictors', 'senders', 'wingmates']);
// Fields that always hold a carrier's name.
const CARRIER_NAME_KEYS = new Set(['carrier_name', 'carrierName']);
// Fields where a four-character value is a squadron carrier's callsign or a squadron tag.
const SHORT_CALLSIGN_KEYS = new Set(['callsign', 'station_name', 'carrier_callsign', 'stationName', 'market_name',
  'place_name', 'squadronId', 'squadron_id', 'squadron_tag', 'squadronTag']);
// Fields that can hold another player's carrier name as a plain string. Only these: some carriers are
// named after ordinary words ("Anarchy") that also appear as governments and security levels.
// place_name: where the Travel page's Docking table says a commander docked.
const CARRIER_FIELD_PATTERN = /station|carrier|market|signal|display|killer|location|docked|^name$|^place_name$/i;
// A hauling project's titles, which end with the carrier the project is about, if it's about one.
const HAULING_TITLE_KEYS = new Set(['title', 'autoTitle']);
// A death's cause when the killer was another player: "player" now, "commander" in older databases.
const PLAYER_CAUSES = ['player', 'commander'];
const NPC_NAME_PATTERN = /^(System|Federal|Power|Spec Ops|Unknown|Pirate|Imperial|Alliance)/;

/**
 * @param {(query: string) => Promise<unknown[][]>} runQuery read-only SQL against the EDJT being shown
 * @param {object} names the personal names module (names.local.mjs)
 */
export async function buildAnonymizer(runQuery, names) {
  const ownReplacements = [...names.replacements].sort((first, second) => second[0].length - first[0].length);
  const ownFakeNames = new Set(ownReplacements.map(([, fake]) => fake));
  const shortCallsigns = names.shortCallsigns ?? {};
  const fakeUserName = names.fakeUserName ?? 'commander';
  const userName = os.userInfo().username;

  const commanders = await runQuery('SELECT name, fid FROM commanders');
  const fakeFids = new Map(commanders.map(([, fid], index) => [fid, `F31${String(index + 1).padStart(6, '0')}`]));
  const carrierIds = (await runQuery('SELECT carrier_id FROM carriers')).map(([carrierId]) => carrierId);
  const fakeCarrierIds = new Map(carrierIds.map((carrierId, index) => [carrierId, 3999000000 + index * 1111]));
  const otherCarrierNames = new Map();
  for (const [name] of await runQuery(`SELECT DISTINCT carrier_name FROM carrier_signal_names WHERE coalesce(carrier_name, '') <> ''
      UNION SELECT DISTINCT carrier_name FROM market_directory WHERE coalesce(carrier_name, '') <> ''`)) {
    otherCarrierNames.set(name.toLowerCase(), makeCarrierName(name));
  }
  // Chat senders and player interdictors are players even in a record otherwise marked NPC.
  const knownPlayerNames = new Set((await runQuery(`SELECT DISTINCT sender_name FROM chat_messages WHERE sender_type <> 'npc' AND sender_name IS NOT NULL
      UNION SELECT DISTINCT interdictor FROM combat_interdictions WHERE is_player = 1 AND interdictor IS NOT NULL`)).map(([name]) => name));
  const playerKillers = (await runQuery(`SELECT DISTINCT killer_name FROM combat_deaths
      WHERE cause IN (${PLAYER_CAUSES.map((cause) => `'${cause}'`).join(', ')}) AND killer_name IS NOT NULL`)).map(([name]) => name);
  for (const name of playerKillers) knownPlayerNames.add(name);
  // Commanders applying to your squadrons (the Squadron section), from Frontier's answers.
  const applicantNames = [];
  // A database from before schema 7 has no frontier_squadrons table, and no applicants to hide.
  const squadronRows = await runQuery('SELECT details FROM frontier_squadrons').catch(() => []);
  for (const [details] of squadronRows) {
    for (const application of JSON.parse(details ?? '{}').applications ?? []) applicantNames.push(application.name);
  }

  // Staging (see names.example.mjs): systems shown under other names, and where commanders are shown.
  const systemRenames = (names.systemRenames ?? []).map(({ from, to, keepFor = [] }) => ({
    pattern: new RegExp(`\\b${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'),
    to,
    keepFor: new Set(keepFor),
  }));
  const stagedLocations = names.locations ?? {};

  function makeShortCallsign(realCallsign) {
    if (shortCallsigns[realCallsign]) return shortCallsigns[realCallsign];
    return makeCallsign(`short:${realCallsign}`).replace('-', '').replace(/\d/g, (digit) => 'KLMNPQRSTU'[digit]).slice(0, 4);
  }

  /** @param {Set<string>} recordCommanders the real names of the commanders the record is about */
  function renameSystems(text, recordCommanders) {
    let result = text;
    for (const { pattern, to, keepFor } of systemRenames) {
      if (![...recordCommanders].some((name) => keepFor.has(name))) result = result.replace(pattern, to);
    }
    return result;
  }

  function rewriteString(originalText, key, recordCommanders = new Set()) {
    if (typeof originalText !== 'string' || originalText === '') return originalText;
    const text = renameSystems(originalText, recordCommanders);
    if (PERSON_KEYS.has(key) && text.length > 1 && !NPC_NAME_PATTERN.test(text)) {
      if (/^[A-Z0-9]{3}-[A-Z0-9]{3}$/.test(text)) return makeCallsign(text);
      if (shortCallsigns[text]) return shortCallsigns[text];
      return makePersonName(text);
    }
    if (CARRIER_FIELD_PATTERN.test(key ?? '') && otherCarrierNames.has(text.toLowerCase())) return otherCarrierNames.get(text.toLowerCase());
    if (SHORT_CALLSIGN_KEYS.has(key) && /^[A-Z0-9]{4}$/.test(text)) return makeShortCallsign(text);

    let result = text;
    for (const [real, fake] of ownReplacements) if (result.includes(real)) result = result.split(real).join(fake);
    if (CARRIER_NAME_KEYS.has(key) && !ownFakeNames.has(result)) return makeCarrierName(result);
    // "Name (CAL-SGN)": another player's carrier, unless it's one of yours (already renamed above).
    // 3-3 callsigns are left to the general rule below; mapping them here as well would map them twice.
    // A hauling project's title ends with one ("Trade Orders: Tritium to Name (CAL-SGN)"): only the
    // carrier after "to" or "from" is renamed, not the whole title.
    const carrierWithCallsign = HAULING_TITLE_KEYS.has(key)
      ? /^(.+ (?:to|from) )(.+?) \(([A-Z0-9]{3}-[A-Z0-9]{3}|[A-Z0-9]{4})\)$/
      : /^()(.+?) \(([A-Z0-9]{3}-[A-Z0-9]{3}|[A-Z0-9]{4})\)$/;
    result = result.replace(carrierWithCallsign, (whole, before, name, callsign) => {
      const shownCallsign = callsign.length === 4 ? makeShortCallsign(callsign) : callsign;
      return `${before}${ownFakeNames.has(name) ? name : makeCarrierName(name)} (${shownCallsign})`;
    });
    for (const [pattern, fake] of names.patterns ?? []) result = result.replace(pattern, fake);
    for (const [real, fake] of Object.entries(shortCallsigns)) result = result.replace(new RegExp(`\\b${real}\\b`, 'g'), fake);
    result = result.replace(/\b[A-Z0-9]{3}-[A-Z0-9]{3}\b/g, (callsign) => makeCallsign(callsign));
    result = result.replace(/\bF\d{7,9}\b/g, (fid) => fakeFids.get(fid) ?? 'F31999999');
    for (const [real, fake] of fakeCarrierIds) result = result.split(String(real)).join(String(fake));
    result = result.replace(new RegExp(`([\\\\/](?:Users|home)[\\\\/])${userName}\\b`, 'gi'), `$1${fakeUserName}`);
    // The development server's copy of the data (scripts/test-copy.mjs) shown where the released app keeps it.
    result = result.replace(/([\\/])Temp[\\/]edjt-test[\\/]edjt\b/gi, '$1edjt').replace(/([\\/])edjt-test[\\/]edjt\b/gi, '$1edjt');
    return result;
  }

  // NPCs and stations keep their game-generated names; only players are renamed.
  function isNpcRecord(record) {
    return (record.cause && !PLAYER_CAUSES.includes(record.cause)) || record.is_player === 0 || record.is_player === false
      || record.sender_type === 'npc' || record.senderType === 'npc';
  }
  function isPlayerChat(record) {
    return (record.sender_type && record.sender_type !== 'npc') || (record.senderType && record.senderType !== 'npc');
  }

  /** The real names of the commanders a record is about: its own, any it lists, and its parents'. */
  function findRecordCommanders(record, parentCommanders) {
    const names = new Set(parentCommanders);
    for (const name of [record.commander_name, record.commanderName]) if (typeof name === 'string') names.add(name);
    // A carrier's commanders (links with commander_name), not a response's list of every commander.
    if (Array.isArray(record.commanders)) {
      for (const commander of record.commanders) if (typeof commander?.commander_name === 'string') names.add(commander.commander_name);
    }
    return names;
  }

  /** A current location (Commanders page) moved to where names.locations puts that commander. */
  function stageLocation(record) {
    const isLocation = 'commander_name' in record && 'star_system' in record && 'is_docked' in record;
    return isLocation && stagedLocations[record.commander_name] ? { ...record, ...stagedLocations[record.commander_name] } : record;
  }

  function rewriteValue(value, key, parentCommanders = new Set()) {
    if (typeof value === 'string') return rewriteString(value, key, parentCommanders);
    if (typeof value === 'number') return fakeCarrierIds.get(value) ?? value;
    if (Array.isArray(value)) return value.map((item) => rewriteValue(item, key, parentCommanders));
    if (!value || typeof value !== 'object') return value;
    const recordCommanders = findRecordCommanders(value, parentCommanders);
    const isNpc = isNpcRecord(value);
    const isChatFromPlayer = isPlayerChat(value);
    const result = {};
    for (const [childKey, child] of Object.entries(value)) {
      // The shots come from the development server, which reports to stand-ins (--mock-reporting); the
      // guide is about the released app, so Settings → Reporting mustn't say "This is a test copy".
      if (childKey === 'isMock' && child === true) {
        result[childKey] = false;
      } else if (childKey === 'clock' && child?.isOff) {
        // Nor carry a warning about the clock of whichever computer took them.
        result[childKey] = { ...child, isOff: false };
      } else if (isChatFromPlayer && (childKey === 'message' || childKey === 'raw_message') && typeof child === 'string') {
        result[childKey] = CHAT_LINES[hashText(child) % CHAT_LINES.length];
      } else if (isNpc && PERSON_KEYS.has(childKey) && !knownPlayerNames.has(child)) {
        result[childKey] = child;
      } else if (key === 'applications' && childKey === 'name' && typeof child === 'string') {
        result[childKey] = makePersonName(child);
      } else if ((childKey === 'motto' || childKey === 'description') && 'memberCount' in value) {
        // A squadron's own words, written by its leaders: stock lines instead.
        result[childKey] = childKey === 'motto' ? SQUADRON_MOTTO : SQUADRON_DESCRIPTION;
      } else if (PERSON_KEYS.has(key) && (childKey === 'value' || childKey === 'label') && knownPlayerNames.has(child)) {
        // A filter's options ("killers": [{ value, label }]): NPCs stay, players are renamed.
        result[childKey] = makePersonName(child);
      } else {
        result[rewriteString(childKey)] = rewriteValue(child, childKey, recordCommanders);
      }
    }
    return stageLocation(result);
  }

  /** The browser asks for fake carrier IDs and FIDs (it only has those): turned back into real ones for the server. */
  function restoreRealIds(url) {
    let result = url;
    for (const [real, fake] of fakeCarrierIds) result = result.split(String(fake)).join(String(real));
    for (const [real, fake] of fakeFids) result = result.split(fake).join(real);
    return result;
  }

  // What must never be readable on a page: checked after each screenshot. Some will be ordinary words
  // too (a carrier called "Wine"), so a hit means "look at this screenshot", not certainly a leak.
  const leakChecks = [
    ...commanders.map(([name]) => name), ...fakeFids.keys(), userName,
    ...ownReplacements.map(([real]) => real).filter((real) => real.length > 5),
    ...[...otherCarrierNames.keys()].filter((name) => name.length > 4),
    ...[...knownPlayerNames, ...playerKillers, ...applicantNames].filter((name) => name.length > 5),
    ...(await runQuery('SELECT callsign FROM carriers WHERE callsign IS NOT NULL')).map(([callsign]) => callsign),
    ...Object.keys(shortCallsigns),
    ...(names.leakChecks ?? []),
  ];
  return { rewriteValue, restoreRealIds, leakChecks };
}
