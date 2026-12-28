import { useApi } from './use-api.js';

const DEPOT_CAPACITY_TONNES = 1000;
/** A depot full longer ago than this may well have been used since. */
const RECENTLY_FULL_MS = 24 * 60 * 60 * 1000;

/**
 * Which commanders are targeting a deposit's carrier now though its depot was full lately, so the
 * list can warn of a wasted stop (`is-targeted-full`). Only fetched when a targeted carrier
 * changes, and never makes the deposits refetch.
 * @param {string} commanderFilter  the page's commander choice ('all' or a commander id)
 * @returns {{ targetedFullBy: (deposit: object) => string[] | null, describeTargeted: (commanderNames: string[]) => string }}
 */
export function useTargetedFullDepots(commanderFilter) {
  const shipStatusRequest = useApi('/api/ship-status', {}, ['carrierTarget']);

  const commandersByCallsign = new Map();
  for (const { commanderId, commanderName, targetedCarrier } of shipStatusRequest.data?.commanders ?? []) {
    if (!targetedCarrier || (commanderFilter !== 'all' && String(commanderId) !== String(commanderFilter))) continue;
    commandersByCallsign.set(targetedCarrier, [...(commandersByCallsign.get(targetedCarrier) ?? []), commanderName]);
  }

  return {
    targetedFullBy: (deposit) => {
      const commanderNames = commandersByCallsign.get(deposit.callsign);
      if (!commanderNames) return null;
      const wasFull = deposit.is_possibly_full || deposit.carrier_fuel_total >= DEPOT_CAPACITY_TONNES;
      return wasFull && Date.now() - Date.parse(deposit.timestamp) <= RECENTLY_FULL_MS ? commanderNames : null;
    },
    describeTargeted: (commanderNames) => `${commanderNames.map((name) => `CMDR ${name}`).join(', ')} ${commanderNames.length === 1 ? 'is' : 'are'} targeting this carrier, which was full in the last 24 hours`,
  };
}
