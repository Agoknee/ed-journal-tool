import { useApi } from './use-api.js';

/**
 * Which commanders are in a system now, from their current locations, so a list can highlight
 * rows for somewhere one of them is (`is-commander-present`).
 * @param {string} commanderFilter  the page's commander choice ('all' or a commander id)
 * @returns {{ commandersIn: (starSystem: string | null | undefined) => string[] | null, describePresent: (commanderNames: string[]) => string }}
 */
export function useCommandersPresent(commanderFilter) {
  const locationsRequest = useApi('/api/stats/travel/locations', { commander: commanderFilter });

  // Keyed by the lower-cased system name: the journal's capitalisation of a system can vary.
  const commandersBySystem = new Map();
  for (const location of locationsRequest.data?.locations ?? []) {
    if (!location.star_system) continue;
    const systemKey = location.star_system.toLowerCase();
    commandersBySystem.set(systemKey, [...(commandersBySystem.get(systemKey) ?? []), location.commander_name]);
  }

  return {
    commandersIn: (starSystem) => (starSystem && commandersBySystem.get(starSystem.toLowerCase())) || null,
    describePresent: (commanderNames) => `${commanderNames.map((name) => `CMDR ${name}`).join(', ')} ${commanderNames.length === 1 ? 'is' : 'are'} in this system now`,
  };
}
