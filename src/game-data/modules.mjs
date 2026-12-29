import { tidyBlueprint, tidyName } from './names.mjs';

/**
 * Ship modules: display names, ratings and slot names for what the journal's Loadout logs.
 */
const CLASS_LETTERS = ['', 'E', 'D', 'C', 'B', 'A'];
// Modules whose rating isn't the usual letter for their class number, by base item and class (from
// EDCD's FDevIDs, outfitting.csv).
const RATING_EXCEPTIONS = {
  int_fighterbay: { 1: 'D' }, int_fighterbaymk2: { 1: 'D' },
  int_buggybay: { 1: 'H', 2: 'G' }, int_largebuggybay: { 3: 'F' }, int_mkiilargebuggybay: { 3: 'F' },
  int_largecargorack: { 1: 'D' }, int_corrosionproofcargorack: { 2: 'F' },
  int_mkii_passengercabin: { 1: 'D', 2: 'C' },
  int_expmodulestabiliser: { 3: 'F' }, int_silentrunning_mkii: { 3: 'F' },
};
// Guardian modules have a size but no class in their item name ("int_guardianpowerplant_size5").
const CLASSLESS_RATINGS = { int_guardianpowerplant: 'A', int_guardianpowerdistributor: 'A', int_guardianfsdbooster: 'H' };
// Modules with neither in their item name, which come in one size and rating (outfitting.csv again).
const UNSIZED_RATINGS = {
  int_supercruiseassist: '1E', int_dockingcomputer_standard: '1E', int_dockingcomputer_advanced: '1E', int_detailedsurfacescanner_tiny: '1I',
  hpt_chafflauncher_tiny: '0I', hpt_heatsinklauncher_turret_tiny: '0I', hpt_causticsinklauncher_turret_tiny: '0I', hpt_plasmapointdefence_turret_tiny: '0I',
  hpt_electroniccountermeasure_tiny: '0F', hpt_antiunknownshutdown_tiny: '0F', hpt_antiunknownshutdown_tiny_v2: '0E',
  hpt_xenoscanner_basic_tiny: '0E', hpt_xenoscannermk2_basic_tiny: '0C', hpt_xenoscanner_advanced_tiny: '0C',
  hpt_scanjammer: '0F', hpt_manifestscanneutraliser: '0E',
};
const ARMOUR_NAMES = { grade1: 'Lightweight Alloy', grade2: 'Reinforced Alloy', grade3: 'Military Grade Composite', mirrored: 'Mirrored Surface Composite', reactive: 'Reactive Surface Composite' };
const HARDPOINT_SIZES = ['small', 'medium', 'large', 'huge'];
const HARDPOINT_MOUNTS = { fixed: 'Fixed', gimbal: 'Gimballed', turret: 'Turreted' };
// Names for modules seen without a localised name: ones that came with a ship and were never
// bought, sold or stored, so no event logged their name. Keyed by getNameKey (any size or mount).
// Only add one when it's been seen showing a tidied name; otherwise the logged names cover it.
const ITEM_NAMES = {
  // The game logs the Mk II's untranslated key ("$Int_FighterBayMk2_Size6_Class1_Name; (Free)").
  int_fighterbay: 'Vessel Hangar', int_fighterbaymk2: 'Mk II Vessel Hangar', int_buggybay: 'Planetary Vehicle Hangar',
  int_planetapproachsuite: 'Planetary Approach Suite', int_planetapproachsuite_advanced: 'Advanced Planetary Approach Suite',
  // The Type-10 Defender's and Panther Mk II's stock weapons and utility.
  hpt_pulselaserburst: 'Burst Laser', hpt_electroniccountermeasure: 'Electronic Countermeasure',
  // Easily taken for another variant (or left as "Largebuggybay"), so these don't wait to be seen.
  int_largebuggybay: 'Large Planetary Vehicle Hangar', hpt_atmulticannon: 'AX Multi-Cannon', hpt_atmulticannon_v2: 'Enhanced AX Multi-Cannon',
  int_shieldgenerator_fast: 'Bi-Weave Shield Generator', int_shieldgenerator_strong: 'Prismatic Shield Generator',
};
// Variants the journal logs under the plain module's name ("Thrusters", "FSD (SCO)"), as the game
// shows them, but with its usual short "FSD". Each checked in the game.
const VARIANT_NAMES = {
  int_engine_size2_class5_fast: 'Enhanced Performance Thrusters', int_engine_size3_class5_fast: 'Enhanced Performance Thrusters',
  int_engine_size7_class5_gravityoptimised_mkii: 'Mk II Gravity Optimised Thrusters',
  int_mkiiagileboost_engine_size5_class5: 'Mk II Agile Boost Thrusters',
  int_hyperdrive_overcharge_size8_class5_overchargebooster_mkii: 'Mk II Supercharge Optimised FSD (SCO)',
};
// Hangars that cost no credits, such as ones bought with ARX, are named so by the game ("Mk II Large Planetary Vehicle Hangar (Free)").
const FREE_HANGAR_PATTERN = /^int_\w*bay\w*_free$/;
const FREE_SUFFIX = ' (Free)';
// Logged names the game shows differently: one it has since changed (the logged name is the one from
// when the module was last bought, sold or stored), and ones the journal shortens.
const RENAMED_MODULES = {
  'Fighter Hangar': 'Vessel Hangar',
  'Bi-Weave Shield': 'Bi-Weave Shield Generator', 'Prismatic Shield': 'Prismatic Shield Generator',
  'Guardian Power Plant': 'Guardian Hybrid Power Plant', 'Guardian Power Distributor': 'Guardian Hybrid Power Distributor',
};
// Cosmetic slots, left out of loadouts. Hologram is the Caspian Explorer's.
const COSMETIC_SLOT_PATTERN = /^(PaintJob|Decal\d|ShipName\d|ShipID\d|Bobble\d+|VesselVoice|WeaponColour|EngineColour|ShipKit|StringLights|ShipCockpit|CargoHatch$|Hologram$)/i;
const SIZED_ITEM_PATTERN = /_size(\d+)_class(\d+)/;

export function isCosmeticSlot(slot) {
  return COSMETIC_SLOT_PATTERN.test(slot ?? '');
}

/**
 * "Slot04_Size6" -> "Optional 4 (size 6)"; "TinyHardpoint3" -> "Utility 3"; "MediumMiningHardpoint1"
 * -> "Medium mining hardpoint 1"; "PrimaryWeapon1" -> "Primary 1"; "LimpetController01" -> "Limpet Controller 1".
 */
export function tidySlot(slot) {
  if (!slot) return null;
  const optional = /^Slot(\d+)_Size(\d+)$/.exec(slot);
  if (optional) return `Optional ${Number(optional[1])} (size ${optional[2]})`;
  const hardpoint = /^(Tiny|Small|Medium|Large|Huge)(Mining)?Hardpoint(\d+)$/.exec(slot);
  if (hardpoint) return hardpoint[1] === 'Tiny' ? `Utility ${hardpoint[3]}` : `${hardpoint[1]} ${hardpoint[2] ? 'mining ' : ''}hardpoint ${hardpoint[3]}`;
  const weapon = /^(Primary|Secondary)Weapon(\d*)$/.exec(slot);
  if (weapon) return `${weapon[1]}${weapon[2] ? ` ${weapon[2]}` : ''}`;
  return slot.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([a-z])0*(\d+)$/, '$1 $2');
}

/** "MaxFuelPerJump" -> "Max fuel per jump"; acronyms stay ("FSDOptimalMass" -> "FSD optimal mass"). */
export function tidyStatLabel(label) {
  const words = String(label).replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(/\s+/);
  const sentence = words.map((word, index) => (/^[A-Z]{2,}$/.test(word) || index === 0 ? word : word.toLowerCase())).join(' ');
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

/**
 * The module without its size, class or mount: "int_cargorack_size4_class1" -> "int_cargorack",
 * "hpt_multicannon_turret_medium" -> "hpt_multicannon". Variants named after the size stay apart
 * ("hpt_multicannon_fixed_medium_advanced" is a different weapon).
 */
function getBaseItem(item) {
  return item.replace(/_size\d+_class\d+.*$/, '').replace(/^(hpt_.+?)_(?:(?:fixed|gimbal|turret)_)?(?:tiny|small|medium|large|huge)$/, '$1');
}

/**
 * What modules sharing a name have in common: the base item and the variant, if any
 * ("int_shieldgenerator_size4_class3_fast", a bi-weave, -> "int_shieldgenerator_fast";
 * "hpt_atmulticannon_fixed_medium_v2" -> "hpt_atmulticannon_v2").
 */
function getNameKey(item) {
  // A cabin's class is in its name (Economy, Business, First, Luxury).
  if (/passengercabin/.test(item)) return item.replace(/_size\d+/, '');
  // Only the enhanced AX multi-cannon comes gimballed, and its item name doesn't say it's enhanced.
  if (item.startsWith('hpt_atmulticannon_gimbal_')) return 'hpt_atmulticannon_v2';
  return item.replace(/_free$/, '').replace(/_size\d+(?:_class\d+)?/, '')
    .replace(/^(hpt_.+?)_(?:(?:fixed|gimbal|turret)_)?(?:tiny|small|medium|large|huge)(?=_|$)/, '$1');
}

function tidyModuleName(item) {
  if (!item) return '—';
  return tidyName(getBaseItem(item).replace(/^(hpt|int|ext)_/, '').replace(/_(fixed|gimbal|turret)?_?(tiny|small|medium|large|huge)$/, ''));
}

/** A module's name as the game shows it now, given the one it logged (if any). */
export function getCurrentModuleName(item, loggedName) {
  return VARIANT_NAMES[item] ?? RENAMED_MODULES[loggedName] ?? loggedName;
}

/** "int_hyperdrive_size5_class5" -> "5A"; null for weapons, armour, and others without a known rating. */
function getRating(item) {
  if (UNSIZED_RATINGS[item]) return UNSIZED_RATINGS[item];
  const sized = SIZED_ITEM_PATTERN.exec(item);
  if (sized) return `${sized[1]}${RATING_EXCEPTIONS[getBaseItem(item)]?.[sized[2]] ?? CLASS_LETTERS[Number(sized[2])] ?? ''}`;
  const classless = /^(.+)_size(\d+)$/.exec(item);
  const letter = classless && CLASSLESS_RATINGS[classless[1]];
  return letter ? `${classless[2]}${letter}` : null;
}

/**
 * A describer for modules, given the localised names the game has logged (item -> name). A
 * localised name for one size or mount of a module names the others too ("Cargo Rack" for every
 * rack, "Multi-Cannon" for turreted ones when only gimballed ones were bought), but not its other
 * variants (a bi-weave shield isn't a "Shield Generator").
 * @param {Map<string, string>} localisedNames
 */
export function createModuleDescriber(localisedNames) {
  const namesByKey = new Map();
  for (const [item, name] of localisedNames) {
    // The first name logged for any size or mount of the module, as the names come in.
    const nameKey = getNameKey(item);
    if (nameKey !== item && !namesByKey.has(nameKey)) namesByKey.set(nameKey, RENAMED_MODULES[name] ?? name.replace(FREE_SUFFIX, ''));
  }
  const getSharedName = (item) => {
    const nameKey = getNameKey(item);
    const name = ITEM_NAMES[nameKey] ?? namesByKey.get(nameKey);
    return name && FREE_HANGAR_PATTERN.test(item) ? name + FREE_SUFFIX : name;
  };

  /**
   * A module (from the stored loadout summary) with a display name ("Cargo Rack") and rating: "6E"
   * for core and optional modules; weapons get their mount and hardpoint size instead. Slot and
   * blueprint names are tidied too.
   */
  return function describeModule(module) {
    const item = module.item ?? '';
    const armourMatch = /_armour_(\w+)$/.exec(item);
    const hardpointMatch = /^hpt_.*?_(fixed|gimbal|turret)_(small|medium|large|huge)/.exec(item);
    const logged = getCurrentModuleName(item, localisedNames.get(item));
    const localised = logged ?? getSharedName(item);
    return {
      ...module,
      mount: hardpointMatch ? HARDPOINT_MOUNTS[hardpointMatch[1]] : null,
      hardpointSize: hardpointMatch ? HARDPOINT_SIZES.indexOf(hardpointMatch[2]) + 1 : null,
      slot: tidySlot(module.slot),
      slotKey: module.slot,
      // Some ships have armour of their own ("Mk II Ablative Lightweight Alloys", the Caspian Explorer's).
      name: armourMatch ? logged ?? ARMOUR_NAMES[armourMatch[1]] ?? tidyName(armourMatch[1]) : localised ?? tidyModuleName(item),
      rating: getRating(item),
      engineering: module.engineering ? {
        ...module.engineering,
        blueprintName: tidyBlueprint(module.engineering.blueprint),
        modifiers: (module.engineering.modifiers ?? []).map((modifier) => ({ ...modifier, name: tidyStatLabel(modifier.label) })),
      } : null,
    };
  };
}
