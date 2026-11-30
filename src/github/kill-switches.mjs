import { appVersion } from '../cli.mjs';
import { logger } from '../logger.mjs';
import { fetchGitHubJson, GITHUB_REPOSITORY } from './github-requests.mjs';
import { compareVersions } from './update-check.mjs';

/**
 * A way to stop a released EDJT from sending something to EDDN, Inara or EDSM without waiting for
 * everyone to update: a file on the repository's `killswitches` branch (protected by
 * .github/rulesets/killswitches.json), read at startup and hourly, since EDJT runs for days. A
 * file that's missing or can't be read blocks nothing.
 *
 * {
 *   "version": 1,
 *   "switches": [
 *     { "appVersions": ">=0.6.0 <0.6.2", "service": "eddn", "event": "Scan", "reason": "Sends a wrong field" },
 *     { "service": "inara", "reason": "Inara asked us to stop" },
 *     { "appVersions": "<0.7.0", "service": "eddn", "event": "FSDJump", "removeFields": ["message.Foo"], "reason": "..." }
 *   ]
 * }
 *
 * A switch applies to the EDJT versions its appVersions allows (every one when it has none: space-
 * separated conditions, all of which must hold). Without an event it covers the whole service ("*"
 * for every service). With removeFields it doesn't stop anything; those fields (dotted paths in the
 * message) are taken out before sending.
 */
export const KILL_SWITCHES_URL = `https://raw.githubusercontent.com/${GITHUB_REPOSITORY}/killswitches/killswitches.json`;
const CHECK_INTERVAL_MS = 60 * 60 * 1000;

export class KillSwitchMonitor {
  /**
   * @param {object} [options]
   * @param {string} [options.currentVersion]  (for tests)
   * @param {() => Promise<object | null>} [options.fetchSwitches]  (for tests)
   */
  constructor({ currentVersion = appVersion, fetchSwitches = () => fetchGitHubJson(KILL_SWITCHES_URL) } = {}) {
    this.currentVersion = currentVersion;
    this.fetchSwitches = fetchSwitches;
    /** The switches that apply to this version. */
    this.switches = [];
    this.timer = null;
  }

  start() {
    this.refresh();
    this.timer = setInterval(() => this.refresh(), CHECK_INTERVAL_MS);
    this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
  }

  /** Never throws; a failed read keeps the switches from the last one. */
  async refresh() {
    try {
      const file = await this.fetchSwitches();
      const switches = Array.isArray(file?.switches) ? file.switches : [];
      this.switches = switches.filter((killSwitch) => typeof killSwitch?.service === 'string' && versionMatches(this.currentVersion, killSwitch.appVersions));
      for (const killSwitch of this.switches) {
        logger.warn(`Reporting switched off remotely: ${describeSwitch(killSwitch)}${killSwitch.reason ? ` (${killSwitch.reason})` : ''}.`);
      }
    } catch (error) {
      logger.debug(`Couldn't read the reporting switches from GitHub: ${error.message}`);
    }
  }

  /**
   * Whether a service (or one of its events) is switched off, and fields to take out of its
   * messages otherwise.
   * @returns {{ isOff: boolean, reason: string | null, removeFields: string[] }}
   */
  check(service, event = null) {
    let removeFields = [];
    for (const killSwitch of this.switches) {
      if (killSwitch.service !== '*' && killSwitch.service !== service) continue;
      if (killSwitch.event && killSwitch.event !== event) continue;
      if (Array.isArray(killSwitch.removeFields)) {
        removeFields = [...removeFields, ...killSwitch.removeFields];
        continue;
      }
      return { isOff: true, reason: killSwitch.reason ?? 'switched off remotely', removeFields: [] };
    }
    return { isOff: false, reason: null, removeFields };
  }
}

function describeSwitch(killSwitch) {
  const target = `${killSwitch.service === '*' ? 'every service' : killSwitch.service}${killSwitch.event ? ` ${killSwitch.event} events` : ''}`;
  return Array.isArray(killSwitch.removeFields) ? `${killSwitch.removeFields.join(', ')} removed from ${target}` : target;
}

/** Whether a version meets conditions like ">=0.6.0 <0.6.2" (all of them; none means every version). */
export function versionMatches(version, conditions) {
  if (!conditions) return true;
  return String(conditions).trim().split(/\s+/).every((condition) => {
    const [, operator = '=', target] = /^(>=|<=|>|<|=)?(.+)$/.exec(condition) ?? [];
    if (!target) return false;
    const comparison = compareVersions(version, target);
    return { '>=': comparison >= 0, '<=': comparison <= 0, '>': comparison > 0, '<': comparison < 0, '=': comparison === 0 }[operator];
  });
}

/** Takes dotted paths ("message.Factions") out of a message, in place. */
export function removeMessageFields(message, fieldPaths) {
  for (const fieldPath of fieldPaths) {
    const parts = fieldPath.split('.');
    let target = message;
    for (const part of parts.slice(0, -1)) target = target?.[part];
    if (target && typeof target === 'object') delete target[parts.at(-1)];
  }
  return message;
}
