import { appVersion } from '../cli.mjs';
import { MOCK_REPORTING_PORT } from '../reporting/endpoints.mjs';

/**
 * Where Frontier's API (CAPI) and its login server are. Like reporting (reporting/endpoints.mjs),
 * the development server (--mock-reporting) uses a local stand-in (mock-servers.mjs) instead: its
 * settings are a copy of the real ones, and logging in to the real Frontier from it would end the
 * installed EDJT's login (Frontier keeps one login per account for each application).
 */

/**
 * EDJT's application ID with Frontier. It's not a secret: EDJT logs in with PKCE, which needs no
 * client secret, so none is ever built in (a downloadable app can't keep one).
 */
export const FRONTIER_CLIENT_ID = 'd1a7387a-437c-4552-8572-cffbc0755f39';

/**
 * The name the application was registered under ("ED Journal Tool"), without its spaces: Frontier
 * asks every program to send a User-Agent of the form EDCD-<name>-<version>, where the name is
 * letters only and the version digits and dots.
 */
const FRONTIER_APPLICATION_NAME = 'EDJournalTool';

export const LIVE_FRONTIER_ENDPOINTS = Object.freeze({
  authServer: 'https://auth.frontierstore.net',
  // Since Odyssey Update 14, each galaxy has its own host.
  liveCompanion: 'https://companion.orerve.net',
  legacyCompanion: 'https://legacy-companion.orerve.net',
});

/**
 * Where Frontier sends the browser after logging in: the address registered for EDJT. Frontier
 * only accepts HTTPS addresses, and EDJT runs on the player's computer, so it's a page on GitHub
 * Pages (pages/frontier-callback.html) that passes the login on to the EDJT named in its state
 * (frontier-auth.mjs createLoginSecrets).
 */
export const FRONTIER_REDIRECT_URI = 'https://agoknee.github.io/ed-journal-tool/frontier-callback.html';

/**
 * The stand-ins' addresses, on the reporting stand-ins' server. Its redirect address is the same
 * forwarding page, served by the stand-in from pages/.
 */
export function mockFrontierEndpoints(port = MOCK_REPORTING_PORT) {
  const base = `http://127.0.0.1:${port}/frontier`;
  return Object.freeze({
    authServer: `${base}/auth-server`,
    liveCompanion: `${base}/companion`,
    legacyCompanion: `${base}/legacy-companion`,
    redirectUri: `${base}/forwarding/frontier-callback.html`,
  });
}

/**
 * @param {{ useMocks: boolean, mockPort?: number }} options
 * @returns {{ authServer: string, liveCompanion: string, legacyCompanion: string, redirectUri: string, isMock: boolean }}
 */
export function frontierEndpoints({ useMocks, mockPort }) {
  if (useMocks) return { ...mockFrontierEndpoints(mockPort), isMock: true };
  return { ...LIVE_FRONTIER_ENDPOINTS, redirectUri: FRONTIER_REDIRECT_URI, isMock: false };
}

/** EDCD-EDJT-0.10.0: the version's digits and dots only (Frontier's pattern allows nothing else). */
export const FRONTIER_USER_AGENT = `EDCD-${FRONTIER_APPLICATION_NAME}-${String(appVersion).match(/^[.0-9]+/)?.[0] ?? '0'}`;

/**
 * Where the forwarding page sends a login back to: this EDJT's /frontier/callback. On the computer
 * running EDJT that's always localhost (the forwarding page only passes logins on to localhost by
 * itself); over HTTPS through a proxy it's the address the browser used.
 * @param {{ isLocal: boolean, port: number, origin?: string }} where  origin: e.g. https://edjt.example.com
 */
export function frontierReturnAddress({ isLocal, port, origin }) {
  return isLocal ? `http://localhost:${port}/frontier/callback` : `${origin}/frontier/callback`;
}
