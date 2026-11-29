import { useEffect, useState } from 'react';
import { useApi } from './use-api.js';

/** How long a change is shown as under way at most, waiting for the refreshed summary. */
const PENDING_TIMEOUT_MS = 10 * 1000;

/**
 * Reporting to EDDN, Inara and EDSM (GET /api/reporting: services, and each commander's settings,
 * pauses and counts), refreshed on "reporting" updates.
 */
export function useReporting() {
  return useApi('/api/reporting', {}, ['reporting']);
}

/** Whether a commander has any service turned on (so their card shows the Reporting button). */
export function hasReportingTurnedOn(reporting, commanderId) {
  const commander = reporting?.commanders.find((candidate) => candidate.id === commanderId);
  return Boolean(commander && Object.values(commander.services).some((service) => service.enabled));
}

/**
 * Keeps controls busy after a change until the summary shows it. The summary comes back through
 * live updates, which are throttled, so it lags the request finishing; without this, buttons come
 * back for a moment still showing the old state. `snapshot` is a string of the part of the summary
 * the change affects. Gives up after a while, in case the refresh never comes.
 * @param {string} snapshot
 * @returns {{ isPending: boolean, run: (request: () => Promise<unknown>) => Promise<string | null> }}
 *   run makes the request and resolves with an error message, or null
 */
export function usePendingChange(snapshot) {
  // The snapshot when the change was made, in an object so each change is its own.
  const [pending, setPending] = useState(null);

  useEffect(() => {
    if (!pending) return undefined;
    const timer = setTimeout(() => setPending(null), PENDING_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [pending]);

  async function run(request) {
    setPending({ snapshot });
    try {
      await request();
      return null;
    } catch (error) {
      setPending(null);
      return error.message;
    }
  }

  // Over as soon as the summary differs from when the change was made.
  return { isPending: pending !== null && pending.snapshot === snapshot, run };
}
