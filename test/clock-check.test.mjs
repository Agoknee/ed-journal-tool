import assert from 'node:assert/strict';
import test from 'node:test';
import { ClockMonitor } from '../src/clock-check.mjs';
import { EventHub } from '../src/events/event-hub.mjs';

// Nothing here reaches Frontier's server: the measurement and both clocks are faked.

function createMonitor() {
  const clocks = { systemMs: 1_000_000, steadyMs: 0 };
  const measurement = { offsetSeconds: -1.6, uncertaintySeconds: 0.55 };
  let measureCount = 0;
  const monitor = new ClockMonitor({
    eventHub: new EventHub(),
    measureOffset: async () => {
      measureCount++;
      return { ...measurement };
    },
    readSystemClock: () => clocks.systemMs,
    readSteadyClock: () => clocks.steadyMs,
  });
  /** Lets time pass with the system clock keeping pace with the steady one. */
  const passTime = (milliseconds) => {
    clocks.systemMs += milliseconds;
    clocks.steadyMs += milliseconds;
  };
  return { monitor, clocks, measurement, passTime, measureCount: () => measureCount };
}

test('clock check: waits for the hourly check while the clock is left alone', async () => {
  const { monitor, passTime, measureCount } = createMonitor();
  await monitor.check();
  assert.equal(monitor.status.isOff, true);

  passTime(60_000);
  await monitor.checkIfClockWasSet();
  passTime(5 * 60_000);
  await monitor.checkIfClockWasSet();
  assert.equal(measureCount(), 1, 'an unchanged clock doesn’t ask the game server again');
});

test('clock check: checks again straight away once the clock is set', async () => {
  const { monitor, clocks, measurement, passTime, measureCount } = createMonitor();
  await monitor.check();
  assert.equal(monitor.status.isOff, true);

  // Syncing moves the system clock 1.6s forward; the steady clock doesn't move.
  passTime(60_000);
  clocks.systemMs += 1600;
  measurement.offsetSeconds = 0.05;
  await monitor.checkIfClockWasSet();
  assert.equal(measureCount(), 2);
  assert.equal(monitor.status.isOff, false, 'the warning clears');

  passTime(60_000);
  await monitor.checkIfClockWasSet();
  assert.equal(measureCount(), 2, 'one clock change is one check');
});

test('clock check: a gradual sync counts once it adds up', async () => {
  const { monitor, clocks, passTime, measureCount } = createMonitor();
  await monitor.check();

  for (let minute = 0; minute < 3; minute++) {
    passTime(60_000);
    clocks.systemMs += 200;
    await monitor.checkIfClockWasSet();
  }
  assert.equal(measureCount(), 2, '0.4s isn’t enough, 0.6s is');
});

test('clock check: a failed check doesn’t retry the same clock change every minute', async () => {
  const eventHub = new EventHub();
  const clocks = { systemMs: 1_000_000, steadyMs: 0 };
  let measureCount = 0;
  const monitor = new ClockMonitor({
    eventHub,
    measureOffset: async () => {
      measureCount++;
      throw new Error('unreachable');
    },
    readSystemClock: () => clocks.systemMs,
    readSteadyClock: () => clocks.steadyMs,
  });
  await monitor.check();
  clocks.systemMs += 2000;
  await monitor.checkIfClockWasSet();
  await monitor.checkIfClockWasSet();
  assert.equal(measureCount, 2);
  assert.equal(monitor.status, null);
});

test('clock check: a clock change noticed during a check doesn’t start a second one', async () => {
  const { monitor, clocks, measureCount } = createMonitor();
  await monitor.check();
  clocks.systemMs += 2000;
  const first = monitor.check();
  const second = monitor.checkIfClockWasSet();
  await Promise.all([first, second]);
  assert.equal(measureCount(), 2);
});
