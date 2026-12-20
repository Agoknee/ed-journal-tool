import { readFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { dataDirectoryPath } from './data-paths.mjs';
import { defaultJournalDirectories } from './journals/journal-locations.mjs';

/** In the standalone executable, this is the read-only bundled copy holding package.json and client/dist. */
const projectRootPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const { version: appVersion } = JSON.parse(readFileSync(path.join(projectRootPath, 'package.json'), 'utf8'));

const defaultDatabasePath = path.join(dataDirectoryPath, 'journals.db');

// Several journal folders can be given in one -j value: ";" separates them everywhere, and ":" too
// where paths can't contain it (not Windows, where it's in drive letters).
const JOURNAL_DIRECTORY_SEPARATOR = process.platform === 'win32' ? /;/ : /[;:]/;
const JOURNAL_DIRECTORY_SEPARATOR_LABEL = process.platform === 'win32' ? ';' : '; or :';

/**
 * The journal folders from the -j values: split on the separators, made absolute, without blanks
 * or repeats (letter case aside on Windows).
 * @param {string[]} values
 * @returns {string[]}
 */
export function splitJournalDirectories(values) {
  const seen = new Set();
  const directories = [];
  for (const value of [values].flat()) {
    for (const part of String(value ?? '').split(JOURNAL_DIRECTORY_SEPARATOR)) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const resolved = path.resolve(trimmed);
      const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
      if (seen.has(key)) continue;
      seen.add(key);
      directories.push(resolved);
    }
  }
  if (directories.length === 0) throw new Error('No journal folder given for --journaldir');
  return directories;
}

// Express's names for groups of addresses. Its "trust everything" (true) isn't offered: any device
// could then claim HTTPS by sending the header itself.
const TRUSTED_PROXY_NAMES = new Set(['loopback', 'linklocal', 'uniquelocal']);

/**
 * The --trust-proxy values (each may also be comma-separated) as Express's "trust proxy" list:
 * IP addresses, ranges (address/bits) and the names above.
 * @param {string[]} values
 * @returns {string[]}
 */
export function parseTrustedProxies(values) {
  const proxies = [values].flat().flatMap((value) => String(value ?? '').split(',')).map((part) => part.trim()).filter(Boolean);
  if (proxies.length === 0) throw new Error('No address given for --trust-proxy');
  for (const proxy of proxies) {
    if (TRUSTED_PROXY_NAMES.has(proxy)) continue;
    const [address, bits, ...rest] = proxy.split('/');
    const version = net.isIP(address);
    const maxBits = version === 4 ? 32 : 128;
    const isRange = bits === undefined || (/^\d+$/.test(bits) && Number(bits) <= maxBits);
    if (!version || !isRange || rest.length > 0) {
      throw new Error(`--trust-proxy: "${proxy}" isn't an IP address, a range (10.0.0.0/8) or one of ${[...TRUSTED_PROXY_NAMES].join(', ')}`);
    }
  }
  return proxies;
}

/**
 * The --frontier-callback-host value: a host name (as the HTTPS proxy serves EDJT), lower case.
 * @param {string} value
 */
export function parseFrontierCallbackHost(value) {
  const host = String(value ?? '').trim().toLowerCase();
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(host)) {
    throw new Error(`--frontier-callback-host: "${value}" isn't a host name (give it without https:// or a path)`);
  }
  return host;
}

/**
 * Parses command-line options.
 * @returns {{ port: number, bind: string, trustProxy?: string[], frontierCallbackHost?: string, debug: boolean, journaldir: string[], isJournalDirAutomatic: boolean, database: string, devClient: boolean, rebuildStats: boolean, downloadImages: boolean, chat?: boolean, mockReporting: boolean, tray?: boolean, logFile?: string, console: boolean }}
 */
export function parseCommandLineOptions(argv = process.argv) {
  const options = yargs(hideBin(argv))
    .scriptName('ed-journal-monitor')
    .usage('$0 [options]\n\nMonitors Elite Dangerous journal files and serves stats through an API and dashboard.')
    .option('port', {
      alias: 'p',
      type: 'number',
      default: 4267,
      describe: 'Port for the web server',
    })
    .option('bind', {
      alias: 'b',
      type: 'string',
      default: '0.0.0.0',
      describe: 'Host/IP address for the web server to bind to (default: all interfaces)',
    })
    .option('trust-proxy', {
      type: 'string',
      array: true,
      describe: 'A reverse proxy serving EDJT over HTTPS, whose X-Forwarded-Proto and X-Forwarded-For are believed: an IP address, a range (10.0.0.0/8), or loopback when it runs on this computer. Repeatable. Over HTTPS, other devices can then change reporting services and API keys',
      coerce: parseTrustedProxies,
    })
    // Not in --help or the README: it only works where the host is registered as a redirect address
    // for EDJT's Frontier client, which only EDJT's maintainer can do (frontier-routes.mjs).
    .option('frontier-callback-host', {
      type: 'string',
      hidden: true,
      coerce: parseFrontierCallbackHost,
    })
    .option('debug', {
      alias: 'd',
      type: 'boolean',
      default: false,
      describe: 'Enable debug mode (verbose logging)',
    })
    .option('journaldir', {
      alias: 'j',
      type: 'string',
      array: true,
      defaultDescription: process.platform === 'win32'
        ? '"Saved Games/Frontier Developments/Elite Dangerous" in your user folder'
        : 'found on its own (Steam/Proton, Heroic, Lutris, Bottles or Wine folders)',
      describe: `Elite Dangerous journal folder. Repeat it (-j A -j B), or separate folders with "${JOURNAL_DIRECTORY_SEPARATOR_LABEL}", to read several (e.g. one synced from another computer)`,
      coerce: splitJournalDirectories,
    })
    .option('database', {
      type: 'string',
      default: defaultDatabasePath,
      describe: 'Path to the SQLite database file',
    })
    .option('dev-client', {
      type: 'boolean',
      default: false,
      describe: 'Serve the dashboard from client source with the Vite dev server (hot reload) instead of client/dist',
    })
    .option('rebuild-stats', {
      type: 'boolean',
      default: false,
      describe: 'Clear and rebuild all parsed stats from stored journal entries on launch',
    })
    .option('download-images', {
      type: 'boolean',
      default: true,
      describe: 'Download the rank, Powerplay and engineer images from Inara when they\'re missing. --no-download-images goes without them',
    })
    .option('chat', {
      type: 'boolean',
      describe: 'Record chat messages (on unless turned off). --no-chat turns it off and saves that, removing the chat already stored (pirate cargo scans are kept for the combat stats); turn it back on in Settings or with --chat, from then on',
    })
    .option('mock-reporting', {
      type: 'boolean',
      default: false,
      describe: 'For testing EDJT itself: send EDDN, Inara and EDSM reports to the local stand-ins (npm run mock-reporting) instead of the real services. npm start (the development server) does this',
    })
    .option('tray', {
      type: 'boolean',
      defaultDescription: 'on (Windows)',
      describe: 'Windows: show an icon in the system tray (open the dashboard, show the log, quit). --no-tray turns it off',
    })
    .option('log-file', {
      type: 'string',
      describe: 'Windows: the file this run\'s output is written to (redirected there, say), for the tray icon\'s "Show Log"',
    })
    .option('console', {
      type: 'boolean',
      default: false,
      describe: 'Windows executable: keep running in this console window, instead of in the background with only the tray icon',
    })
    .check((options) => {
      if (options.frontierCallbackHost && !options.trustProxy) throw new Error('--frontier-callback-host needs --trust-proxy: Frontier\'s logins only come back through the HTTPS proxy');
      if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) {
        throw new Error('Port must be an integer between 1 and 65535');
      }
      return true;
    })
    .help()
    .alias('help', 'h')
    .version(appVersion)
    .alias('version', 'v')
    .strict()
    .parseSync();
  // Searched for only when not given (on Linux, through Steam's and Wine's folders); none found is
  // an empty list, and the app keeps looking.
  options.isJournalDirAutomatic = !options.journaldir;
  if (options.isJournalDirAutomatic) options.journaldir = defaultJournalDirectories();
  return options;
}

export { appVersion, projectRootPath };
