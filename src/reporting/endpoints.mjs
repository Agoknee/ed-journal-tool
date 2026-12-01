/**
 * Where reports go. Normally the real services, from the executables and from source alike, so
 * EDJT run from source (npm start) works for playing too. Testing changes to EDJT happens in a
 * separate copy (npm run start:test: a copy of the database and settings in a scratch folder, on
 * port 4269), started with --mock-reporting, which sends everything to the local stand-ins
 * (mock-servers.mjs) instead. Tests start their own stand-ins.
 *
 * EDDN messages go to its live schemas, since EDJT's messages were checked on the test ones
 * (`/test` on $schemaRef, which listeners ignore; docs/data-networks.md, "Moving EDDN from /test
 * to live"). Setting EDDN_USES_TEST_SCHEMAS back to true sends everything to /test again, for a
 * release whose EDDN messages change a lot. Beta game data always goes to /test, and the stand-ins
 * get /test too. There's no user setting for any of this.
 */
export const LIVE_ENDPOINTS = Object.freeze({
  eddn: 'https://eddn.edcd.io:4430/upload/',
  inara: 'https://inara.cz/inapi/v1/',
  edsm: 'https://www.edsm.net/api-journal-v1',
  edsmDiscard: 'https://www.edsm.net/api-journal-v1/discard',
});

export const EDDN_USES_TEST_SCHEMAS = false;

/**
 * Inara's isBeingDeveloped flag, which Inara asks for while an app is developed and tested (it
 * makes global events such as community goals do nothing). Set to false on 2026-11-30, once EDJT's
 * Inara events had been checked with real commanders (docs/data-networks.md). The test copy's
 * stand-in still gets it set.
 */
export const INARA_IS_BEING_DEVELOPED = false;

/**
 * Whether EDSM gets reports from the executables and from source. Until EDJT's EDSM messages had
 * been checked (docs/data-networks.md), only the test copy's stand-ins got them; elsewhere EDSM
 * could be set up but showed as not sending yet. Checked in the test copy on 2026-11-30.
 */
export const EDSM_SENDS_LIVE = true;

export const MOCK_REPORTING_PORT = 4268;

/** The stand-ins' addresses on a port (tests start their own on a free one). */
export function mockEndpoints(port = MOCK_REPORTING_PORT) {
  const base = `http://127.0.0.1:${port}`;
  return Object.freeze({
    eddn: `${base}/eddn/upload/`,
    inara: `${base}/inara/inapi/v1/`,
    edsm: `${base}/edsm/api-journal-v1`,
    edsmDiscard: `${base}/edsm/api-journal-v1/discard`,
  });
}

/**
 * @param {{ useMocks: boolean }} options  useMocks: --mock-reporting
 * @returns {{ eddn: string, inara: string, edsm: string, edsmDiscard: string, eddnTestSchemas: boolean, inaraIsBeingDeveloped: boolean, edsmSendsLive: boolean, isMock: boolean }}
 */
export function reportingEndpoints({ useMocks }) {
  if (useMocks) return { ...mockEndpoints(), eddnTestSchemas: true, inaraIsBeingDeveloped: true, edsmSendsLive: true, isMock: true };
  return { ...LIVE_ENDPOINTS, eddnTestSchemas: EDDN_USES_TEST_SCHEMAS, inaraIsBeingDeveloped: INARA_IS_BEING_DEVELOPED, edsmSendsLive: EDSM_SENDS_LIVE, isMock: false };
}
