import { getShipTypeName, VEHICLE_NAMES } from './ships.mjs';
import { normalizeItem } from './names.mjs';

/** Thargoid ship types as the journal logs them (Died KillerShip, Bounty Target). */
const THARGOID_NAMES = {
  thargon: 'Thargon', thargonswarm: 'Thargon swarm',
  // Four Scout ids, but which variant (Marauder, Berserker, Regenerator, Inciter) each one is isn't
  // documented, so they're kept apart by id rather than guessed.
  scout: 'Thargoid Scout', scout_q: 'Thargoid Scout (scout_q)', scout_nq: 'Thargoid Scout (scout_nq)', scout_hq: 'Thargoid Scout (scout_hq)',
  glaive: 'Glaive Hunter', scythe: 'Scythe Hunter',
  cyclops: 'Cyclops Interceptor', basilisk: 'Basilisk Interceptor', medusa: 'Medusa Interceptor', hydra: 'Hydra Interceptor',
  orthrus: 'Orthrus', revenant: 'Revenant', banshee: 'Banshee',
  // A Thargoid kill bond whose reward matches no known variant.
  thargoid: 'Thargoid (unidentified)',
};

/**
 * Thargoid variants by their Pilots' Federation kill bond. FactionKillBond doesn't name the ship,
 * but each variant pays a fixed amount. Only amounts known to belong to one variant are listed:
 * Update 18.06 (2024) set the Cyclops, Basilisk and Medusa at 8M, 24M and 40M (from 6.5M, 20M and
 * 34M), and real AX conflict zone journals show only 80k and 60M besides, for Scouts and Hydras. The Orthrus
 * was lowered in the same update to an amount not found, so any other amount is "unidentified".
 */
const THARGOID_BONDS = new Map([
  [80_000, 'scout'],
  [6_500_000, 'cyclops'], [8_000_000, 'cyclops'],
  [20_000_000, 'basilisk'], [24_000_000, 'basilisk'],
  [34_000_000, 'medusa'], [40_000_000, 'medusa'],
  [60_000_000, 'hydra'],
]);

/** Whether a bond's victim faction ("$faction_Thargoid;" or "Thargoids") is the Thargoids. */
export function isThargoidFaction(faction) {
  return /^(\$faction_)?thargoids?;?$/i.test(String(faction ?? '').trim());
}

/** The Thargoid variant a kill bond's reward was for ("cyclops"), or "thargoid" when it's not known. */
export function getThargoidFromBond(reward) {
  return THARGOID_BONDS.get(reward) ?? 'thargoid';
}

/** Stations, carriers and other structures whose defences can kill a ship. */
const STRUCTURE_PATTERNS = [
  [/^outpost/, 'Outpost defences'],
  [/^(coriolis|orbis|ocellus|bernal|dodec|asteroidbase|station)/, 'Station defences'],
  [/^megaship/, 'Megaship defences'],
  [/^carrierdock/, 'Fleet carrier defences'],
  [/^(planetaryport|surfacestation|installation|settlement)/, 'Settlement defences'],
];

const ON_FOOT_PATTERN = /suitai_/;

/** What kind of combatant a ship type is: ship | thargoid | structure | on_foot. */
export function getCombatantKind(shipType) {
  const key = normalizeItem(shipType);
  if (!key) return null;
  if (THARGOID_NAMES[key]) return 'thargoid';
  if (STRUCTURE_PATTERNS.some(([pattern]) => pattern.test(key))) return 'structure';
  if (ON_FOOT_PATTERN.test(key)) return 'on_foot';
  return 'ship';
}

/** The display name of a ship type a commander fought ("empire_eagle" -> "Imperial Eagle", "thargonswarm" -> "Thargon swarm"). */
export function getCombatantName(shipType) {
  const key = normalizeItem(shipType);
  if (!key) return null;
  if (THARGOID_NAMES[key]) return THARGOID_NAMES[key];
  const structure = STRUCTURE_PATTERNS.find(([pattern]) => pattern.test(key));
  if (structure) return structure[1];
  if (ON_FOOT_PATTERN.test(key)) return 'NPC soldier';
  if (VEHICLE_NAMES[key]) return VEHICLE_NAMES[key];
  return getShipTypeName(key);
}

/** Pilot combat ranks from lowest to highest, as ShipTargeted logs them. */
export const PILOT_RANKS = ['Harmless', 'Mostly Harmless', 'Novice', 'Competent', 'Expert', 'Master', 'Dangerous', 'Deadly', 'Elite'];
