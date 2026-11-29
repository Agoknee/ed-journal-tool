import { useApi } from './use-api.js';

/**
 * Reporting to EDDN, Inara and EDSM (GET /api/reporting: services, and each commander's settings,
 * pauses and counts), refreshed on "reporting" updates.
 */
export function useReporting() {
  return useApi('/api/reporting', {}, ['reporting']);
}
