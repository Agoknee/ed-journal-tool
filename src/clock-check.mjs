import { logger } from './logger.mjs';

/**
 * Carrier jump and cooldown timers count down to times set by the game server, so they're only
 * accurate if this computer's clock matches it. This compares the local clock with Frontier's
 * server time (at startup, then hourly) and warns if they differ noticeably. Nothing is sent
 * besides the request itself.
 */
const CHECK_INTERVAL_MS = 60 * 60 * 1000;
const SERVER_TIME_URL = 'https://api.orerve.net/2.0/server/time';
const SAMPLE_COUNT = 3;
const SAMPLE_SPACING_MS = 1100;
const REQUEST_TIMEOUT_MS = 3000;
const WARNING_THRESHOLD_S = 1.5;
// How often the system clock is compared with the steady one, to notice it being set (local only).
const ADJUSTMENT_WATCH_INTERVAL_MS = 60 * 1000;
// How far the system clock has to move against the steady one to count as set.
const ADJUSTMENT_THRESHOLD_MS = 500;

/** Measures (local - server) seconds using the sample with the shortest round trip. */
async function measureClockOffset() {
  let bestSample = null;
  for (let sampleIndex = 0; sampleIndex < SAMPLE_COUNT; sampleIndex++) {
    if (sampleIndex > 0) await new Promise((resolve) => setTimeout(resolve, SAMPLE_SPACING_MS));
    const startedAt = Date.now();
    const response = await fetch(SERVER_TIME_URL, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    const { unixTimestamp } = await response.json();
    const finishedAt = Date.now();
    if (!Number.isFinite(unixTimestamp)) throw new Error('unexpected response');

    const roundTripMs = finishedAt - startedAt;
    // The server reports whole seconds, so its time is taken as the middle of that second.
    const offsetSeconds = (startedAt + finishedAt) / 2000 - (unixTimestamp + 0.5);
    if (!bestSample || roundTripMs < bestSample.roundTripMs) bestSample = { roundTripMs, offsetSeconds };
  }
  return { ...bestSample, uncertaintySeconds: 0.5 + bestSample.roundTripMs / 2000 };
}

/**
 * Checks the clock at startup and then hourly. The latest result is in `status` and each check
 * publishes a "clock" update so the dashboard can show or clear its warning.
 *
 * Between those checks it also checks straight away when the system clock is set, so the warning
 * clears soon after someone syncs their clock. Setting the clock moves the system time
 * (`Date.now()`) but not the steady counter (`performance.now()`), so a change in the gap between
 * them shows it without asking Frontier's server anything; checking that server more often instead
 * would keep polling it for as long as someone leaves their clock wrong. A gradual sync shows up
 * once enough of it has added up. On Linux the steady counter stops while the computer sleeps, so
 * waking up also counts as the clock being set, which costs one check.
 */
export class ClockMonitor {
  /**
   * @param {{
   *   eventHub: import('./events/event-hub.mjs').EventHub,
   *   measureOffset?: typeof measureClockOffset,
   *   readSystemClock?: () => number,
   *   readSteadyClock?: () => number,
   * }} options The clock readers and measurement are replaceable for tests.
   */
  constructor({ eventHub, measureOffset = measureClockOffset, readSystemClock = () => Date.now(), readSteadyClock = () => performance.now() }) {
    this.eventHub = eventHub;
    this.measureOffset = measureOffset;
    this.readSystemClock = readSystemClock;
    this.readSteadyClock = readSteadyClock;
    this.timer = null;
    this.adjustmentTimer = null;
    /** System time minus steady time when the last check started; null before the first check. */
    this.clockGapAtLastCheck = null;
    /** The check under way, so a clock change noticed during one doesn't start another. */
    this.checkInProgress = null;
    /** null until the first check; isOff is only true when the offset is clearly beyond measurement error. */
    this.status = null;
  }

  start() {
    this.check();
    this.timer = setInterval(() => this.check(), CHECK_INTERVAL_MS);
    this.timer.unref();
    this.adjustmentTimer = setInterval(() => this.checkIfClockWasSet(), ADJUSTMENT_WATCH_INTERVAL_MS);
    this.adjustmentTimer.unref();
  }

  stop() {
    clearInterval(this.timer);
    clearInterval(this.adjustmentTimer);
  }

  readClockGap() {
    return this.readSystemClock() - this.readSteadyClock();
  }

  /** Checks against the game server only if the system clock has been set since the last check. */
  async checkIfClockWasSet() {
    if (this.clockGapAtLastCheck === null || this.checkInProgress) return;
    const movedMs = this.readClockGap() - this.clockGapAtLastCheck;
    if (Math.abs(movedMs) < ADJUSTMENT_THRESHOLD_MS) return;
    logger.debug(`The system clock moved ${(movedMs / 1000).toFixed(2)}s; checking it against the game server.`);
    await this.check();
  }

  /** Never throws; a failed check keeps the previous result's warning state. */
  check() {
    this.checkInProgress ??= this.runCheck().finally(() => { this.checkInProgress = null; });
    return this.checkInProgress;
  }

  async runCheck() {
    // Taken even if the check fails, so one clock change doesn't retry every minute while
    // Frontier's server is unreachable; the hourly check still runs.
    this.clockGapAtLastCheck = this.readClockGap();
    try {
      const { offsetSeconds, uncertaintySeconds } = await this.measureOffset();
      const isOff = Math.abs(offsetSeconds) > Math.max(WARNING_THRESHOLD_S, uncertaintySeconds + 0.5);
      this.status = { checkedAt: new Date().toISOString(), offsetSeconds, uncertaintySeconds, isOff };

      const summary = `${offsetSeconds >= 0 ? '+' : ''}${offsetSeconds.toFixed(2)}s, ±${uncertaintySeconds.toFixed(2)}s`;
      if (isOff) {
        const direction = offsetSeconds > 0 ? 'ahead of' : 'behind';
        logger.warn(`This computer's clock is about ${Math.abs(offsetSeconds).toFixed(1)}s ${direction} the game server (${summary}). `
          + 'Carrier jump and cooldown timers will be off by that much; synchronize the system clock to fix it.');
      } else {
        logger.debug(`Clock matches the game server (${summary}).`);
      }
      this.eventHub.publish('clock', this.status);
    } catch (error) {
      logger.debug(`Could not check the clock against the game server: ${error.message}`);
    }
  }
}
