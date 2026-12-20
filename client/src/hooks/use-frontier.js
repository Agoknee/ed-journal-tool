import { useApi } from './use-api.js';

/** Where the Frontier API settings are (Settings → Frontier API). */
export const FRONTIER_SETTINGS_HREF = '#/settings/frontier';
export const FRONTIER_SETTINGS_ELEMENT_ID = 'settings-frontier';

/** A login this close to its end (Frontier ends them after 25 days) is flagged as ending soon. */
export const LOGIN_ENDING_SOON_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * Frontier's API (GET /api/frontier: each commander's login and status, and what can be asked),
 * refreshed on "frontier" updates.
 */
export function useFrontier() {
  return useApi('/api/frontier', {}, ['frontier']);
}

/** Whether a commander's login ends within LOGIN_ENDING_SOON_MS (and hasn't already). */
export function isLoginEndingSoon(commander, now = Date.now()) {
  const endsAt = Date.parse(commander.login?.endsAt ?? '');
  return commander.status !== 'login-needed' && Number.isFinite(endsAt) && endsAt - now < LOGIN_ENDING_SOON_MS;
}

/** The platform Frontier says the login was made with, for showing. */
export function formatPlatform(platform) {
  const names = { frontier: 'Frontier', steam: 'Steam', epic: 'Epic', xbox: 'Xbox', psn: 'PlayStation' };
  return names[platform] ?? platform ?? 'Unknown';
}
