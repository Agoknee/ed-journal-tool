import { appVersion } from '../cli.mjs';
import { logger } from '../logger.mjs';
import { fetchLatestRelease } from './github-requests.mjs';

/**
 * Checks GitHub for a newer release: at startup, then hourly, unless turned off on the Settings
 * page (the checkForUpdates setting). The latest result is in `status`, and each change publishes
 * an "update" event, so the dashboard can show or hide its banner. Nothing is sent besides the
 * request itself.
 */
const CHECK_INTERVAL_MS = 60 * 60 * 1000;

export class UpdateMonitor {
  /**
   * @param {object} options
   * @param {import('../events/event-hub.mjs').EventHub} options.eventHub
   * @param {import('../settings/settings-store.mjs').SettingsStore} options.settings
   * @param {string} [options.currentVersion]  (for tests)
   * @param {typeof fetchLatestRelease} [options.fetchLatest]  (for tests)
   */
  constructor({ eventHub, settings, currentVersion = appVersion, fetchLatest = fetchLatestRelease }) {
    this.eventHub = eventHub;
    this.settings = settings;
    this.currentVersion = currentVersion;
    this.fetchLatest = fetchLatest;
    this.timer = null;
    this.runningCheck = null;
    this.runningCheckIsManual = false;
    /**
     * null until a check has worked, and from when checking is turned off until a check is asked for.
     * @type {{ checkedAt: string, currentVersion: string, latestVersion: string | null, url: string | null, publishedAt: string | null, isNewer: boolean } | null}
     */
    this.status = null;
    // Turned on, it checks straight away; turned off, the last result is forgotten at once.
    settings.onChange((changedKeys) => {
      if (!changedKeys.includes('checkForUpdates')) return;
      if (this.isEnabled) this.check();
      else if (this.status) this.setStatus(null);
    });
  }

  get isEnabled() {
    return this.settings.getSettings().checkForUpdates === true;
  }

  start() {
    this.check();
    this.timer = setInterval(() => this.check(), CHECK_INTERVAL_MS);
    this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
  }

  /**
   * Never throws. A failed check keeps the last result. The automatic checks (at startup and
   * hourly) ask GitHub only while checking is turned on; one asked for (Settings → Updates →
   * Check Now, isManual) asks it either way.
   * @param {{ isManual?: boolean }} [options]
   * @returns {Promise<string | null>} why the check failed (for Check Now to show), or null
   */
  check({ isManual = false } = {}) {
    // An automatic check already under way, while checking is off, asks nothing: start the asked-for one after it.
    if (isManual && this.runningCheck && !this.runningCheckIsManual && !this.isEnabled) {
      return this.runningCheck.then(() => this.check({ isManual }));
    }
    if (!this.runningCheck) {
      this.runningCheckIsManual = isManual;
      this.runningCheck = this.runCheck(isManual).finally(() => {
        this.runningCheck = null;
      });
    }
    return this.runningCheck;
  }

  async runCheck(isManual) {
    if (!isManual && !this.isEnabled) return null;
    try {
      const release = await this.fetchLatest();
      // Turned off while GitHub was answering an automatic check: nothing to show.
      if (!isManual && !this.isEnabled) return null;
      const isNewer = Boolean(release) && compareVersions(release.version, this.currentVersion) > 0;
      if (isNewer && this.status?.latestVersion !== release.version) {
        logger.info(`ED Journal Tool ${release.version} is available (this is ${this.currentVersion}): ${release.url}`);
      }
      this.setStatus({
        checkedAt: new Date().toISOString(),
        currentVersion: this.currentVersion,
        latestVersion: release?.version ?? null,
        url: release?.url ?? null,
        publishedAt: release?.publishedAt ?? null,
        isNewer,
      });
      return null;
    } catch (error) {
      logger.debug(`Couldn't check GitHub for a newer release: ${error.message}`);
      return error.message;
    }
  }

  setStatus(status) {
    this.status = status;
    this.eventHub.publish('update', status ?? {});
  }
}

const VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * Compares two versions the semver way: >0 when a is newer, <0 when older, 0 when the same. Build
 * metadata (the "+abc1234" of a build from any branch) is ignored, and a prerelease
 * ("1.2.0-beta.1") comes before its release. A version that doesn't parse counts as older than
 * any that does, so a bad tag never claims to be an update.
 * @param {string} a
 * @param {string} b
 */
export function compareVersions(a, b) {
  const parsedA = VERSION_PATTERN.exec(a);
  const parsedB = VERSION_PATTERN.exec(b);
  if (!parsedA || !parsedB) return (parsedA ? 1 : 0) - (parsedB ? 1 : 0);
  for (let index = 1; index <= 3; index++) {
    const difference = Number(parsedA[index]) - Number(parsedB[index]);
    if (difference !== 0) return Math.sign(difference);
  }
  return comparePrereleases(parsedA[4], parsedB[4]);
}

function comparePrereleases(a, b) {
  if (a === b) return 0;
  if (a === undefined) return 1;
  if (b === undefined) return -1;
  const partsA = a.split('.');
  const partsB = b.split('.');
  for (let index = 0; index < Math.min(partsA.length, partsB.length); index++) {
    const [partA, partB] = [partsA[index], partsB[index]];
    if (partA === partB) continue;
    const [isNumberA, isNumberB] = [/^\d+$/.test(partA), /^\d+$/.test(partB)];
    if (isNumberA && isNumberB) return Math.sign(Number(partA) - Number(partB));
    // Numbers come before words ("beta.2" < "beta.rc").
    if (isNumberA !== isNumberB) return isNumberA ? -1 : 1;
    return partA < partB ? -1 : 1;
  }
  return Math.sign(partsA.length - partsB.length);
}
