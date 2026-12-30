import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSystemReport } from '../client/src/bgs-report.js';

/** The report's line for one faction, without the colour codes. */
function getFactionLine(totals, { includeSecondaryInf = true, showDetailedInf = false, state = null } = {}) {
  const report = buildSystemReport({ starSystem: 'Sol', factions: [{ name: 'Mother Gaia', state, totals }] }, { includeSecondaryInf, showDetailedInf });
  // eslint-disable-next-line no-control-regex
  return report?.replace(/\u001b\[[\d;]*m/g, '').split('\n')[2] ?? null;
}

test('the BGS report marks primary and secondary influence like BGS-Tally', () => {
  assert.equal(getFactionLine({ infPrimary: 19, infSecondary: 3 }), 'Mother Gaia INF 🅟+19 🅢+3');
  assert.equal(getFactionLine({ infPrimary: 19 }), 'Mother Gaia INF 🅟+19');
  assert.equal(getFactionLine({ infSecondary: -3, bounties: 1_200_000 }), 'Mother Gaia INF 🅢-3 BVs 1.2M');
  assert.equal(getFactionLine({ infPrimary: 2, infSecondary: 1 }, { state: 'War' }), 'Mother Gaia WarINF 🅟+2 🅢+1');
});

test('primary and secondary influence that cancel out are both reported', () => {
  assert.equal(getFactionLine({ infPrimary: 2, infSecondary: -2 }), 'Mother Gaia INF 🅟+2 🅢-2');
});

test('without secondary influence the BGS report has primary only, unmarked', () => {
  assert.equal(getFactionLine({ infPrimary: 19, infSecondary: 3 }, { includeSecondaryInf: false }), 'Mother Gaia INF +19');
  assert.equal(getFactionLine({ infSecondary: 3 }, { includeSecondaryInf: false }), null);
});

test('detailed influence lists the mission rewards of each level', () => {
  const totals = { infPrimary: 19, infPrimaryLevels: { 2: 4, 3: 2, 5: 1 }, infSecondary: 3, infSecondaryLevels: { 1: 3 } };
  assert.equal(getFactionLine(totals, { showDetailedInf: true }), 'Mother Gaia INF 🅟+19 (2\u20e3 x 4 3\u20e3 x 2 5\u20e3 x 1) 🅢+3 (1\u20e3 x 3)');
  assert.equal(getFactionLine(totals, { showDetailedInf: true, includeSecondaryInf: false }), 'Mother Gaia INF +19 (2\u20e3 x 4 3\u20e3 x 2 5\u20e3 x 1)');
  assert.equal(getFactionLine(totals), 'Mother Gaia INF 🅟+19 🅢+3');
  // Only manual adjustments: a total without levels.
  assert.equal(getFactionLine({ infPrimary: 5 }, { showDetailedInf: true }), 'Mother Gaia INF 🅟+5');
});
