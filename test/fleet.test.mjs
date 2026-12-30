import assert from 'node:assert/strict';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createModuleDescriber, tidySlot } from '../src/game-data/modules.mjs';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

const T = (minute) => `2026-01-01T00:${String(minute).padStart(2, '0')}:00Z`;

const LOADOUT = event('Loadout', {
  Ship: 'sidewinder', ShipID: 1, ShipName: 'Little One', ShipIdent: 'AB-01', HullValue: 4000, ModulesValue: 6000, HullHealth: 0.9,
  Rebuy: 500, MaxJumpRange: 9.5, CargoCapacity: 4, FuelCapacity: { Main: 2, Reserve: 0.3 }, UnladenMass: 30,
  Modules: [
    { Slot: 'SmallHardpoint1', Item: 'hpt_pulselaser_gimbal_small', On: true, Priority: 0, Health: 1, Value: 6600 },
    // Came with the ship, so no names logged: a mount bought before names this one, and the rest
    // are built in.
    { Slot: 'SmallHardpoint2', Item: 'hpt_multicannon_turret_small', On: true, Priority: 0, Health: 1 },
    { Slot: 'MediumHardpoint1', Item: 'hpt_pulselaserburst_turret_medium', On: true, Priority: 0, Health: 1 },
    { Slot: 'TinyHardpoint1', Item: 'hpt_electroniccountermeasure_tiny', On: true, Priority: 0, Health: 1 },
    { Slot: 'Hologram', Item: 'explorer_nx_holograma_01', On: true, Priority: 1, Health: 1 },
    { Slot: 'Armour', Item: 'sidewinder_armour_grade3', On: true, Priority: 1, Health: 1 },
    {
      Slot: 'FrameShiftDrive', Item: 'int_hyperdrive_size2_class5', On: true, Priority: 0, Health: 0.95, Value: 160000,
      Engineering: { Engineer: 'Felicity Farseer', EngineerID: 300100, BlueprintName: 'FSD_LongRange', Level: 5, Quality: 1, ExperimentalEffect_Localised: 'Mass Manager', Modifiers: [{ Label: 'FSDOptimalMass', Value: 90, OriginalValue: 50, LessIsGood: 0 }] },
    },
    // Bought pre-engineered: the game logs EngineerID 399999 and no engineer.
    {
      Slot: 'Slot01_Size4', Item: 'int_cargorack_size4_class1', On: true, Priority: 1, Health: 1,
      Engineering: { EngineerID: 399999, BlueprintID: 129036395, BlueprintName: 'CargoRack_IncreasedCapacity', Level: 5, Quality: 1, Modifiers: [] },
    },
    { Slot: 'PaintJob', Item: 'paintjob_sidewinder_default_01', On: true, Priority: 1, Health: 1 },
  ],
}, T(1));

test('fleet: ships, loadouts, sales, suits, weapons, vehicles and export', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([
      ...sessionStart(),
      event('ModuleBuy', { Slot: 'FrameShiftDrive', BuyItem: '$int_hyperdrive_size2_class5_name;', BuyItem_Localised: 'Frame Shift Drive', BuyPrice: 1, Ship: 'sidewinder', ShipID: 1 }, T(1)),
      event('ModuleBuy', { Slot: 'SmallHardpoint2', BuyItem: '$hpt_multicannon_gimbal_medium_name;', BuyItem_Localised: 'Multi-Cannon', BuyPrice: 1, Ship: 'sidewinder', ShipID: 1 }, T(1)),
      LOADOUT,
      event('Docked', { StationName: 'Home', StationType: 'Coriolis', StarSystem: 'Sol', MarketID: 10 }, T(2)),
      event('StoredShips', {
        StationName: 'Home', MarketID: 10, StarSystem: 'Sol',
        // Hot from before 4.5, which isn't kept (docs/decisions.md "Hot ships aren't tracked").
        ShipsHere: [{ ShipID: 2, ShipType: 'cobramkiii', ShipType_Localised: 'Cobra Mk III', Name: 'Snake', Value: 300000, Hot: true }],
        ShipsRemote: [
          { ShipID: 3, ShipType: 'python', StarSystem: 'Lave', Value: 50000000, Hot: false },
          { ShipID: 4, ShipType: 'hauler', StarSystem: 'Lave', Value: 50000, InTransit: true, Hot: false },
        ],
      }, T(3)),
      event('ShipyardSell', { ShipType: 'python', SellShipID: 3, ShipPrice: 45000000, MarketID: 10 }, T(4)),
      event('StoredShips', { StationName: 'Home', MarketID: 10, StarSystem: 'Sol', ShipsHere: [{ ShipID: 2, ShipType: 'cobramkiii', Value: 300000, Hot: false }], ShipsRemote: [] }, T(5)),
      event('StoredModules', { MarketID: 10, StationName: 'Home', StarSystem: 'Sol', Items: [
        { Name: '$int_cargorack_size4_class1_name;', Name_Localised: 'Cargo Rack', StorageSlot: 1, StarSystem: 'Sol', MarketID: 10, BuyPrice: 34000, Hot: true, EngineerModifications: 'CargoRack_IncreasedCapacity', Level: 5, Quality: 1 },
        { Name: '$int_shieldgenerator_size3_class5_name;', StorageSlot: 2, InTransit: true, BuyPrice: 500000, Hot: false },
        // The one name 4.5 logs without capitals.
        { Name: '$hpt_fsddestabiliserminelauncher_fixed_large_name;', Name_Localised: 'FSD destabiliser', StorageSlot: 3, StarSystem: 'Sol', MarketID: 10, BuyPrice: 6099736 },
      ] }, T(5)),
      event('BuySuit', { Name: 'UtilitySuit_Class1', Name_Localised: 'Maverick Suit', Price: 150000, SuitID: 77, SuitMods: [] }, T(6)),
      event('BuySuit', { Name: 'TacticalSuit_Class1', Price: 150000, SuitID: 78, SuitMods: [] }, T(6)),
      event('SellSuit', { SuitID: 78, Name: 'tacticalsuit_class1', Price: 90000 }, T(7)),
      event('BuyWeapon', { Name: 'Wpn_M_AssaultRifle_Kinetic_FAuto', Name_Localised: 'Karma AR-50', Class: 1, Price: 50000, SuitModuleID: 501, WeaponMods: ['weapon_range'] }, T(7)),
      event('SuitLoadout', { SuitID: 77, SuitName: 'utilitysuit_class2', SuitMods: ['suit_nightvision'], LoadoutID: 9, LoadoutName: 'Work', Modules: [{ SlotName: 'PrimaryWeapon1', SuitModuleID: 501, ModuleName: 'wpn_m_assaultrifle_kinetic_fauto', ModuleName_Localised: 'Karma AR-50', Class: 2, WeaponMods: ['weapon_range'] }] }, T(8)),
      event('LaunchFighter', { '': 'independent_fighter', _Localised: 'Taipan', Loadout: 'one', ID: 13, PlayerControlled: false }, T(9)),
      event('LaunchSRV', { SRVType: 'testbuggy', SRVType_Localised: 'SRV Scarab', Loadout: 'starter', ID: 10, PlayerControlled: true }, T(10)),
      event('Statistics', { Bank_Account: { Owned_Ship_Count: 2, Suits_Owned: 1, Weapons_Owned: 1, Current_Wealth: 1 } }, T(11)),
      event('Shutdown', {}, T(12)),
    ]);
    await fixture.build();
    const commanderId = fixture.commanderId();
    const fleet = (await fixture.get(`/api/stats/fleet?commander=${commanderId}`)).body;

    const ship = (shipId) => fleet.ships.find((candidate) => candidate.shipId === shipId);
    assert.deepEqual(fleet.ships.filter((candidate) => !candidate.isSold).map((candidate) => candidate.shipId).sort(), [1, 2]);
    assert.ok(ship(3).isSold, 'the sold ship is marked');
    assert.ok(ship(4).isSold, 'a ship missing from StoredShips is gone');
    assert.equal(ship(1).isCurrent, true);
    assert.equal(ship(1).name, 'Little One');
    assert.equal(ship(2).shipTypeName, 'Cobra Mk III');
    assert.equal(ship(2).location.starSystem, 'Sol');
    assert.equal('isHot' in ship(2), false, 'hot isn’t tracked');
    assert.equal(fleet.storedModules.items.some((storedModule) => 'isHot' in storedModule), false, 'nor for stored modules');

    assert.equal(ship(1).modules, undefined, 'the ship list leaves loadouts out');
    assert.equal(ship(1).hasLoadout, true);
    assert.equal(ship(2).hasLoadout, false);
    const loadout = (await fixture.get(`/api/stats/fleet/ship?commander=${commanderId}&ship=1`)).body;
    assert.equal(loadout.shipId, 1);
    assert.equal((await fixture.get(`/api/stats/fleet/ship?commander=${commanderId}&ship=99`)).status, 404);
    assert.equal((await fixture.get(`/api/stats/fleet/ship?commander=${commanderId}&ship=2`)).body.modules, null, 'an unflown ship has no loadout');
    const modules = Object.fromEntries(loadout.modules.map((module) => [module.slotKey, module]));
    assert.equal(modules.PaintJob, undefined, 'cosmetic slots are left out');
    assert.equal(modules.Hologram, undefined, 'the Caspian Explorer’s hologram is cosmetic');
    assert.equal(modules.SmallHardpoint2.name, 'Multi-Cannon', 'named by another mount and size');
    assert.equal(modules.SmallHardpoint2.mount, 'Turreted');
    assert.equal(modules.MediumHardpoint1.name, 'Burst Laser');
    assert.equal(modules.TinyHardpoint1.name, 'Electronic Countermeasure');
    assert.equal(modules.Armour.name, 'Military Grade Composite');
    assert.equal(modules.SmallHardpoint1.mount, 'Gimballed');
    assert.equal(modules.SmallHardpoint1.hardpointSize, 1);
    assert.equal(modules.FrameShiftDrive.name, 'Frame Shift Drive');
    assert.equal(modules.FrameShiftDrive.rating, '2A');
    assert.equal(modules.FrameShiftDrive.engineering.blueprintName, 'Long Range');
    assert.equal(modules.FrameShiftDrive.engineering.modifiers[0].name, 'FSD optimal mass');
    assert.equal(modules.FrameShiftDrive.engineering.isPreEngineered, false);
    assert.equal(modules.Slot01_Size4.engineering.isPreEngineered, true);
    assert.equal(modules.Slot01_Size4.engineering.engineer, null);
    assert.equal(ship(1).engineeredCount, 2);

    assert.deepEqual(fleet.suits.filter((suit) => !suit.isSold).map((suit) => [suit.name, suit.class]), [['Maverick Suit', 2]]);
    assert.deepEqual(fleet.weapons.map((weapon) => [weapon.name, weapon.class, weapon.mods]), [['Karma AR-50', 2, ['Greater Range']]]);
    assert.equal(fleet.suitLoadouts[0].weapons[0].weapon.name, 'Karma AR-50');
    assert.deepEqual(fleet.vehicles.map((vehicle) => `${vehicle.kind}:${vehicle.name}`).sort(), ['fighter:Taipan', 'srv:SRV Scarab']);
    const taipan = fleet.vehicles.find((vehicle) => vehicle.name === 'Taipan');
    assert.deepEqual([taipan.useCount, taipan.crewUseCount], [0, 1], 'a fighter launched for crew counts as theirs');
    assert.equal(fleet.ownedCounts.ships, 2);

    // The export links carry the Loadout event exactly as logged (sorted keys, gzipped, base64url).
    const exported = (await fixture.get(`/api/stats/fleet/export?commander=${commanderId}&ship=1`)).body;
    assert.ok(exported.edsyUrl.startsWith('https://edsy.org/#/I='));
    assert.ok(exported.coriolisUrl.startsWith('https://coriolis.io/import?data='));
    const encoded = exported.edsyUrl.split('#/I=')[1].replace(/%3D/g, '=');
    const decoded = JSON.parse(gunzipSync(Buffer.from(encoded, 'base64url')).toString());
    assert.deepEqual(decoded, LOADOUT);
    assert.deepEqual(exported.slef[0].data, LOADOUT);
    assert.equal(exported.slef[0].header.appName, 'ED Journal Tool');
    assert.equal((await fixture.get(`/api/stats/fleet/export?commander=${commanderId}&ship=2`)).status, 404, 'no loadout for an unflown ship');

    assert.equal(fleet.storedModules.updatedAt, T(5));
    assert.deepEqual(fleet.storedModules.items.map((item) => [item.name, item.rating, item.engineering?.blueprintName ?? null, item.inTransit]),
      [['Cargo Rack', '4E', 'Increased Capacity', false], ['Shieldgenerator', '3A', null, true], ['FSD Destabiliser', null, null, false]]);

    // The current ship's value is its loadout's (flown after it was last listed at a shipyard).
    assert.equal(ship(1).value, 10000);
    assert.equal(ship(2).value, 300000);

    // The commander overview agrees with the fleet.
    const { commanders, combined } = (await fixture.get(`/api/stats/commanders?commander=${commanderId}`)).body;
    assert.deepEqual(
      { shipCount: commanders[0].summary.shipCount, fleetValue: commanders[0].summary.fleetValue, storedModuleCount: commanders[0].summary.storedModuleCount },
      { shipCount: 2, fleetValue: 310000, storedModuleCount: 3 },
    );
    assert.deepEqual(commanders[0].summary.currentShip, { shipId: 1, shipTypeName: 'Sidewinder', name: 'Little One', ident: 'AB-01', cargoCapacity: 4, loadoutAt: T(1) });
    assert.equal(combined.shipCount, 2);
  } finally {
    await fixture.close();
  }
});

test('fleet: module names and ratings as the game shows them now', async () => {
  const fixture = await createFixture();
  try {
    const items = [
      'int_fighterbaymk2_size6_class1_free', 'int_fighterbay_size5_class1', 'int_fighterbay_size7_class1',
      'int_buggybay_size2_class1', 'int_buggybay_size4_class2', 'int_mkiilargebuggybay_size4_class3_free',
      'int_guardianpowerplant_size5', 'int_guardianfsdbooster_size4', 'int_cargorack_size6_class1',
      'int_mkiilargebuggybay_size2_class3', 'int_engine_size7_class5_gravityoptimised_mkii',
    ];
    fixture.writeJournal([
      ...sessionStart({ ship: 'explorer_nx' }),
      // Logged under its old name, and never since.
      event('ModuleBuy', { Slot: 'Slot02_Size5', BuyItem: '$int_fighterbay_size5_class1_name;', BuyItem_Localised: 'Fighter Hangar', BuyPrice: 1, Ship: 'explorer_nx', ShipID: 1 }, T(1)),
      event('ModuleBuy', { Slot: 'Slot01_Size6', BuyItem: '$int_fighterbaymk2_size6_class1_free_name;', BuyItem_Localised: '$Int_FighterBayMk2_Size6_Class1_Name; (Free)', BuyPrice: 0, Ship: 'explorer_nx', ShipID: 1 }, T(2)),
      event('ModuleBuy', { Slot: 'Slot06_Size4', BuyItem: '$int_mkiilargebuggybay_size4_class3_free_name;', BuyItem_Localised: 'Mk II Large Planetary Vehicle Hangar (Free)', BuyPrice: 0, Ship: 'explorer_nx', ShipID: 1 }, T(3)),
      // A variant logged under the plain module's name.
      event('ModuleBuy', { Slot: 'MainEngines', BuyItem: '$int_engine_size7_class5_gravityoptimised_mkii_name;', BuyItem_Localised: 'Thrusters', BuyPrice: 1, Ship: 'explorer_nx', ShipID: 1 }, T(3)),
      event('ModuleBuy', { Slot: 'Armour', BuyItem: '$explorer_nx_armour_grade1_name;', BuyItem_Localised: 'Mk II Ablative Lightweight Alloys', BuyPrice: 0, Ship: 'explorer_nx', ShipID: 1 }, T(3)),
      event('Loadout', {
        Ship: 'explorer_nx', ShipID: 1, Modules: [
          { Slot: 'Armour', Item: 'explorer_nx_armour_grade1', On: true, Priority: 1, Health: 1 },
          ...items.map((item, index) => ({ Slot: `Slot${String(index + 1).padStart(2, '0')}_Size7`, Item: item, On: true, Priority: 1, Health: 1 })),
        ],
      }, T(4)),
      event('StoredModules', { MarketID: 10, StationName: 'Home', StarSystem: 'Sol', Items: [
        { Name: '$int_fighterbay_size6_class1_name;', Name_Localised: 'Fighter Hangar', StorageSlot: 1, StarSystem: 'Sol', MarketID: 10, BuyPrice: 1, Hot: false },
        { Name: '$int_mkiiagileboost_engine_size5_class5_name;', Name_Localised: 'Thrusters', StorageSlot: 2, StarSystem: 'Sol', MarketID: 10, BuyPrice: 1, Hot: false },
      ] }, T(5)),
    ]);
    await fixture.build();
    const commander = fixture.commanderId();
    const { modules } = (await fixture.get(`/api/stats/fleet/ship?commander=${commander}&ship=1`)).body;
    assert.equal(modules.find((module) => module.slotKey === 'Armour').name, 'Mk II Ablative Lightweight Alloys');
    const byItem = new Map(modules.map((module) => [module.item, module]));
    assert.deepEqual(items.map((item) => byItem.get(item).rating), ['6D', '5D', '7D', '2H', '4G', '4F', '5A', '4H', '6E', '2F', '7A']);
    assert.deepEqual(items.slice(0, 4).map((item) => byItem.get(item).name), ['Mk II Vessel Hangar (Free)', 'Vessel Hangar', 'Vessel Hangar', 'Planetary Vehicle Hangar']);
    assert.equal(byItem.get('int_mkiilargebuggybay_size4_class3_free').name, 'Mk II Large Planetary Vehicle Hangar (Free)');
    assert.equal(byItem.get('int_mkiilargebuggybay_size2_class3').name, 'Mk II Large Planetary Vehicle Hangar', 'a bought one isn\'t named after a free one');
    assert.equal(byItem.get('int_engine_size7_class5_gravityoptimised_mkii').name, 'Mk II Gravity Optimised Thrusters');
    const { storedModules } = (await fixture.get(`/api/stats/fleet?commander=${commander}`)).body;
    assert.deepEqual(storedModules.items.map((module) => [module.name, module.rating]), [['Vessel Hangar', '6D'], ['Mk II Agile Boost Thrusters', '5A']]);
  } finally {
    await fixture.close();
  }
});

test('fleet: a module never named by the game is named after its own variant, not another', () => {
  const describe = createModuleDescriber(new Map([
    ['int_shieldgenerator_size5_class5', 'Shield Generator'], ['int_shieldgenerator_size6_class3_fast', 'Bi-Weave Shield'],
    ['hpt_atmulticannon_gimbal_large', 'Enhanced AX Multi-Cannon'], ['int_passengercabin_size5_class1', 'EC Passenger Cabin'],
    ['int_passengercabin_size3_class2', 'BC Passenger Cabin'], ['int_engine_size3_class5_fast', 'Thrusters'],
    ['int_guardianpowerplant_size4', 'Guardian Power Plant'],
  ]));
  const names = {
    int_shieldgenerator_size4_class3: 'Shield Generator', int_shieldgenerator_size4_class3_fast: 'Bi-Weave Shield Generator', int_shieldgenerator_size4_class5_strong: 'Prismatic Shield Generator',
    int_shieldgenerator_size6_class3_fast: 'Bi-Weave Shield Generator',
    hpt_atmulticannon_fixed_medium: 'AX Multi-Cannon', hpt_atmulticannon_turret_large_v2: 'Enhanced AX Multi-Cannon', hpt_atmulticannon_gimbal_medium: 'Enhanced AX Multi-Cannon',
    int_passengercabin_size4_class2: 'BC Passenger Cabin', int_passengercabin_size6_class1: 'EC Passenger Cabin',
    int_engine_size3_class5_fast: 'Enhanced Performance Thrusters', int_guardianpowerplant_size5: 'Guardian Hybrid Power Plant', int_guardianpowerplant_size4: 'Guardian Hybrid Power Plant',
    int_largebuggybay_size4_class3: 'Large Planetary Vehicle Hangar', int_largebuggybay_size4_class3_free: 'Large Planetary Vehicle Hangar (Free)',
  };
  assert.deepEqual(Object.fromEntries(Object.keys(names).map((item) => [item, describe({ item }).name])), names);
});

test('fleet: ratings of modules whose item name has no size or class', () => {
  const describe = createModuleDescriber(new Map());
  const ratings = {
    int_supercruiseassist: '1E', int_dockingcomputer_advanced: '1E', int_detailedsurfacescanner_tiny: '1I',
    hpt_plasmapointdefence_turret_tiny: '0I', hpt_scanjammer: '0F', hpt_shieldbooster_size0_class5: '0A',
    int_largecargorack_size7_class1: '7D', int_mkii_passengercabin_size6_class1: '6D', int_expmodulestabiliser_size3_class3: '3F',
    hpt_multicannon_gimbal_small: null, python_armour_grade3: null,
  };
  assert.deepEqual(Object.fromEntries(Object.keys(ratings).map((item) => [item, describe({ item }).rating])), ratings);
});

test('fleet: slot names, the ones only some ships have included', () => {
  const slots = {
    Slot04_Size6: 'Optional 4 (size 6)', TinyHardpoint3: 'Utility 3', LargeHardpoint1: 'Large hardpoint 1',
    MediumMiningHardpoint2: 'Medium mining hardpoint 2', LimpetController01: 'Limpet Controller 1', FighterBay01: 'Fighter Bay 1',
    Passenger03: 'Passenger 3', Cargo02: 'Cargo 2', Military01: 'Military 1', PrimaryWeapon1: 'Primary 1', PowerPlant: 'Power Plant',
  };
  assert.deepEqual(Object.fromEntries(Object.keys(slots).map((slot) => [slot, tidySlot(slot)])), slots);
});

test('fleet: when each ship was last flown', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([
      ...sessionStart({ shipId: 1 }),
      event('Docked', { StationName: 'Home', StationType: 'Coriolis', StarSystem: 'Sol', MarketID: 10 }, T(5)),
      // Swapping to ship 2 leaves ship 1 flown until the swap.
      event('ShipyardSwap', { ShipType: 'cobramkiii', ShipID: 2, StoreOldShip: 'sidewinder', StoreShipID: 1, MarketID: 10 }, T(10)),
      event('StoredShips', {
        StationName: 'Home', MarketID: 10, StarSystem: 'Sol',
        ShipsHere: [{ ShipID: 1, ShipType: 'sidewinder', Value: 1000, Hot: false }],
        ShipsRemote: [{ ShipID: 3, ShipType: 'python', StarSystem: 'Lave', Value: 50000000, Hot: false }],
      }, T(11)),
      // The ship being flown counts as used up to the commander's latest entry.
      event('Music', { MusicTrack: 'Exploration' }, T(40)),
    ]);
    await fixture.build();
    const fleet = (await fixture.get(`/api/stats/fleet?commander=${fixture.commanderId()}`)).body;
    const lastFlown = Object.fromEntries(fleet.ships.map((ship) => [ship.shipId, ship.lastFlownAt]));
    assert.deepEqual(lastFlown, { 1: T(10), 2: T(40), 3: null }, 'a ship never flown since the journals began has no time');
  } finally {
    await fixture.close();
  }
});

test('fleet: pre-engineered modules stay marked in storage, and the counts say how many there are', async () => {
  const fixture = await createFixture();
  try {
    const storedListing = (items, minute) => event('StoredModules', {
      MarketID: 10, StationName: 'Home', StarSystem: 'Sol',
      Items: items.map(([name, blueprint], index) => ({
        Name: `$${name}_name;`, StorageSlot: index + 1, StarSystem: 'Sol', MarketID: 10, TransferCost: 0, TransferTime: 0, BuyPrice: 1000, Hot: false,
        EngineerModifications: blueprint, Level: 5, Quality: 1,
      })),
    }, T(minute));
    fixture.writeJournal([
      ...sessionStart(),
      LOADOUT,
      // The pre-engineered cargo rack and the engineer-made FSD both go into storage.
      event('ModuleStore', { MarketID: 10, Slot: 'Slot01_Size4', StoredItem: '$int_cargorack_size4_class1_name;', Ship: 'sidewinder', ShipID: 1, Hot: false, EngineerModifications: 'CargoRack_IncreasedCapacity', Level: 5, Quality: 1 }, T(2)),
      event('ModuleStore', { MarketID: 10, Slot: 'FrameShiftDrive', StoredItem: '$int_hyperdrive_size2_class5_name;', Ship: 'sidewinder', ShipID: 1, Hot: false, EngineerModifications: 'FSD_LongRange', Level: 5, Quality: 1 }, T(3)),
      // A second rack with the same blueprint, never seen on a ship (bought straight into storage, say): unknown, so not marked.
      storedListing([['int_cargorack_size4_class1', 'CargoRack_IncreasedCapacity'], ['int_hyperdrive_size2_class5', 'FSD_LongRange'], ['int_cargorack_size4_class1', 'CargoRack_IncreasedCapacity']], 4),
    ]);
    await fixture.build();
    const commanderId = fixture.commanderId();
    const fleet = (await fixture.get(`/api/stats/fleet?commander=${commanderId}`)).body;
    assert.deepEqual(fleet.storedModules.items.map((item) => item.engineering.isPreEngineered), [true, false, false]);
    const ship = fleet.ships.find((candidate) => candidate.shipId === 1);
    assert.equal(ship.engineeredCount, 2);
    assert.equal(ship.preEngineeredCount, 1);
    const engineers = (await fixture.get(`/api/stats/engineers?commander=${commanderId}`)).body;
    assert.equal(engineers.preEngineeredModuleCount, 1);
  } finally {
    await fixture.close();
  }
});

test('fleet: a pre-engineered module taken back out of storage is no longer marked there', async () => {
  const fixture = await createFixture();
  try {
    const rackListing = (count, minute) => event('StoredModules', {
      MarketID: 10, StationName: 'Home', StarSystem: 'Sol',
      Items: Array.from({ length: count }, (unused, index) => ({
        Name: '$int_cargorack_size4_class1_name;', StorageSlot: index + 1, StarSystem: 'Sol', MarketID: 10, BuyPrice: 1000, Hot: false,
        EngineerModifications: 'CargoRack_IncreasedCapacity', Level: 5, Quality: 1,
      })),
    }, T(minute));
    fixture.writeJournal([
      ...sessionStart(),
      LOADOUT,
      event('ModuleStore', { MarketID: 10, Slot: 'Slot01_Size4', StoredItem: '$int_cargorack_size4_class1_name;', Ship: 'sidewinder', ShipID: 1, Hot: false, EngineerModifications: 'CargoRack_IncreasedCapacity', Level: 5, Quality: 1 }, T(2)),
      rackListing(1, 3),
      event('ModuleRetrieve', { MarketID: 10, Slot: 'Slot01_Size4', RetrievedItem: '$int_cargorack_size4_class1_name;', Ship: 'sidewinder', ShipID: 1, Hot: false, EngineerModifications: 'CargoRack_IncreasedCapacity', Level: 5, Quality: 1 }, T(4)),
      // Another rack with the same blueprint turns up in storage: it isn't the one taken out.
      rackListing(1, 5),
    ]);
    await fixture.build();
    const fleet = (await fixture.get(`/api/stats/fleet?commander=${fixture.commanderId()}`)).body;
    assert.deepEqual(fleet.storedModules.items.map((item) => item.engineering.isPreEngineered), [false]);
  } finally {
    await fixture.close();
  }
});

test('fleet: logging in on foot, in an SRV or on a transport doesn\'t add a ship or change the current one', async () => {
  const fixture = await createFixture();
  try {
    const login = (ship, shipId, localised, minute) => event('LoadGame', { FID: 'F1', Commander: 'TESTER', Ship: ship, Ship_Localised: localised, ShipID: shipId, Credits: 1000, GameMode: 'Solo' }, T(minute));
    fixture.writeJournal([
      ...sessionStart(),
      LOADOUT,
      login('TestBuggy', 4, 'SRV Scarab', 2),
      login('UtilitySuit_Class1', 4293000001, 'Maverick Suit', 3),
      login('FlightSuit', 4293000000, 'Flight Suit', 4),
      login('Lander01', 36, 'Nomad', 5),
      login('MEV_Rhino', 43, 'SRV Rhino', 5),
      login('Combat_Multicrew_SRV_01', 44, 'SRV Scorpion', 5),
      // A shipyard listing later: the vehicles aren't in it, which mustn't make them "sold or lost" ships.
      event('Docked', { StationName: 'Home', StationType: 'Coriolis', StarSystem: 'Sol', MarketID: 10 }, T(6)),
      event('StoredShips', { StationName: 'Home', MarketID: 10, StarSystem: 'Sol', ShipsHere: [], ShipsRemote: [] }, T(7)),
    ]);
    await fixture.build();
    const fleet = (await fixture.get(`/api/stats/fleet?commander=${fixture.commanderId()}`)).body;
    assert.deepEqual(fleet.ships.map((ship) => [ship.shipId, ship.shipTypeName, ship.isCurrent, ship.isSold]), [[1, 'Sidewinder', true, false]]);
  } finally {
    await fixture.close();
  }
});

test('fleet: 4.5’s Copperhead is named, from its internal type alone', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([
      ...sessionStart(),
      LOADOUT,
      event('Docked', { StationName: 'Home', StationType: 'Coriolis', StarSystem: 'Sol', MarketID: 10 }, T(2)),
      event('ShipyardBuy', { ShipType: 'mediumsmuggler01', ShipPrice: 1000, StoreOldShip: 'sidewinder', StoreShipID: 1, MarketID: 10 }, T(3)),
      event('ShipyardNew', { ShipType: 'mediumsmuggler01', NewShipID: 2 }, T(3)),
      event('Loadout', { Ship: 'mediumsmuggler01', ShipID: 2, ShipName: 'Snake', Modules: [] }, T(4)),
    ]);
    await fixture.build();
    const fleet = (await fixture.get(`/api/stats/fleet?commander=${fixture.commanderId()}`)).body;
    assert.equal(fleet.ships.find((ship) => ship.shipId === 2).shipTypeName, 'Copperhead');
  } finally {
    await fixture.close();
  }
});

test('fleet: a sold ship stays listed when the game gives its ID to the next ship bought', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([
      ...sessionStart(),
      LOADOUT,
      event('Docked', { StationName: 'Home', StationType: 'Coriolis', StarSystem: 'Sol', MarketID: 10 }, T(2)),
      event('ShipyardBuy', { ShipType: 'anaconda', ShipPrice: 1000, StoreOldShip: 'sidewinder', StoreShipID: 1, MarketID: 10 }, T(3)),
      event('ShipyardNew', { ShipType: 'anaconda', NewShipID: 2 }, T(3)),
      event('ShipyardSell', { ShipType: 'anaconda', SellShipID: 2, ShipPrice: 900, MarketID: 10 }, T(4)),
      event('ShipyardSwap', { ShipType: 'sidewinder', ShipID: 1, StoreOldShip: 'anaconda', StoreShipID: 2, MarketID: 10 }, T(4)),
      // The next ship bought gets ID 2 again.
      event('ShipyardBuy', { ShipType: 'python', ShipPrice: 1000, StoreOldShip: 'sidewinder', StoreShipID: 1, MarketID: 10 }, T(5)),
      event('ShipyardNew', { ShipType: 'python', NewShipID: 2 }, T(5)),
      event('Loadout', { Ship: 'python', ShipID: 2, ShipName: 'New Snake', Modules: [] }, T(6)),
    ]);
    await fixture.build();
    const fleet = (await fixture.get(`/api/stats/fleet?commander=${fixture.commanderId()}`)).body;
    const ships = fleet.ships.map((ship) => [ship.shipId, ship.shipTypeName, ship.isCurrent, ship.isSold]);
    assert.deepEqual(ships, [[2, 'Python', true, false], [1, 'Sidewinder', false, false], [-1, 'Anaconda', false, true]]);
    assert.equal(fleet.ships.find((ship) => ship.shipId === -1).soldAt, T(4), 'sold when it was sold, not when its ID was reused');
  } finally {
    await fixture.close();
  }
});

test('fleet: a ship’s purchase date is when it was bought; for ships bought before the journals, its ID narrows it down', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([
      ...sessionStart(),
      LOADOUT,
      event('Docked', { StationName: 'Home', StationType: 'Coriolis', StarSystem: 'Sol', MarketID: 10 }, T(2)),
      event('ShipyardBuy', { ShipType: 'anaconda', ShipPrice: 1000, StoreOldShip: 'sidewinder', StoreShipID: 1, MarketID: 10 }, T(3)),
      event('ShipyardNew', { ShipType: 'anaconda', NewShipID: 2 }, T(3)),
      event('ShipyardSell', { ShipType: 'anaconda', SellShipID: 2, ShipPrice: 900, MarketID: 10 }, T(4)),
      event('ShipyardSwap', { ShipType: 'sidewinder', ShipID: 1, StoreOldShip: 'anaconda', StoreShipID: 2, MarketID: 10 }, T(4)),
      // The next ship bought gets ID 2 again; the sold Anaconda keeps its own date.
      event('ShipyardBuy', { ShipType: 'python', ShipPrice: 1000, StoreOldShip: 'sidewinder', StoreShipID: 1, MarketID: 10 }, T(5)),
      event('ShipyardNew', { ShipType: 'python', NewShipID: 2 }, T(5)),
      event('Loadout', { Ship: 'python', ShipID: 2, ShipName: 'New Snake', Modules: [] }, T(6)),
      // A ship that wasn't bought in these journals turns up, numbered between two that were.
      event('StoredShips', {
        StationName: 'Home', MarketID: 10, StarSystem: 'Sol',
        ShipsHere: [{ ShipID: 1, ShipType: 'sidewinder', Value: 1 }, { ShipID: 3, ShipType: 'cobramkiii', Value: 1 }], ShipsRemote: [],
      }, T(7)),
      event('ShipyardBuy', { ShipType: 'eagle', ShipPrice: 1000, StoreOldShip: 'python', StoreShipID: 2, MarketID: 10 }, T(8)),
      event('ShipyardNew', { ShipType: 'eagle', NewShipID: 4 }, T(8)),
    ]);
    await fixture.build();
    const fleet = (await fixture.get(`/api/stats/fleet?commander=${fixture.commanderId()}`)).body;
    const purchases = Object.fromEntries(fleet.ships.map((ship) => [ship.shipTypeName, [ship.purchasedAt, ship.purchasedAfter ?? null, ship.purchasedBefore ?? null]]));
    assert.deepEqual(purchases, {
      Eagle: [T(8), null, null],
      Python: [T(5), null, null],
      // Bought after the Python (a lower ID) and before it was first seen.
      'Cobra Mk III': [null, T(5), T(7)],
      // Owned when the journals began: only known to be before then.
      Sidewinder: [null, null, T(0)],
      // Sold: a later ship could have a lower ID, so it says nothing either way.
      Anaconda: [T(3), null, null],
    });
    const purchaseOrder = fleet.ships.toSorted((first, second) => first.purchaseSortKey.localeCompare(second.purchaseSortKey)).map((ship) => ship.shipTypeName);
    assert.deepEqual(purchaseOrder, ['Sidewinder', 'Anaconda', 'Python', 'Cobra Mk III', 'Eagle']);
  } finally {
    await fixture.close();
  }
});

test('fleet: a ship listed under another ship’s ID is another ship, without that ship’s purchase date', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([
      ...sessionStart(),
      LOADOUT,
      event('Docked', { StationName: 'Home', StationType: 'Coriolis', StarSystem: 'Sol', MarketID: 10 }, T(2)),
      event('ShipyardBuy', { ShipType: 'python', ShipPrice: 1000, StoreOldShip: 'sidewinder', StoreShipID: 1, MarketID: 10 }, T(3)),
      event('ShipyardNew', { ShipType: 'python', NewShipID: 2 }, T(3)),
      // The fleet comes back renumbered (as when Frontier restores one): a Cobra now has the Python's ID.
      event('LoadGame', { FID: 'F1', Commander: 'TESTER', Ship: 'sidewinder', ShipID: 1, Credits: 1000, GameMode: 'Solo' }, T(4)),
      event('StoredShips', {
        StationName: 'Home', MarketID: 10, StarSystem: 'Sol',
        ShipsHere: [{ ShipID: 2, ShipType: 'cobramkiii', Value: 1 }, { ShipID: 3, ShipType: 'python', Value: 1 }], ShipsRemote: [],
      }, T(5)),
    ]);
    await fixture.build();
    const fleet = (await fixture.get(`/api/stats/fleet?commander=${fixture.commanderId()}`)).body;
    const ships = fleet.ships.map((ship) => [ship.shipId, ship.shipTypeName, ship.isSold, ship.purchasedAt]);
    assert.deepEqual(ships, [[1, 'Sidewinder', false, null], [2, 'Cobra Mk III', false, null], [3, 'Python', false, null], [-1, 'Python', true, T(3)]]);
    // Renumbered out of purchase order, so its ID says nothing: only when it took the ID over.
    const cobra = fleet.ships.find((ship) => ship.shipId === 2);
    assert.deepEqual([cobra.purchasedAfter, cobra.purchasedBefore], [T(5), T(5)]);
  } finally {
    await fixture.close();
  }
});

test('fleet: a fleet wiped and given back under new IDs keeps each ship’s record', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([
      ...sessionStart(),
      LOADOUT,
      event('Docked', { StationName: 'Home', StationType: 'Coriolis', StarSystem: 'Sol', MarketID: 10 }, T(2)),
      event('ShipyardBuy', { ShipType: 'type9', ShipPrice: 1000, StoreOldShip: 'sidewinder', StoreShipID: 1, MarketID: 10 }, T(3)),
      event('ShipyardNew', { ShipType: 'type9', NewShipID: 2 }, T(3)),
      event('ShipyardBuy', { ShipType: 'python', ShipPrice: 1000, StoreOldShip: 'type9', StoreShipID: 2, MarketID: 10 }, T(5)),
      event('ShipyardNew', { ShipType: 'python', NewShipID: 3 }, T(5)),
      event('StoredShips', {
        StationName: 'Home', MarketID: 10, StarSystem: 'Sol',
        ShipsHere: [{ ShipID: 1, ShipType: 'sidewinder', Name: 'Sidey', Value: 4408 }, { ShipID: 2, ShipType: 'type9', Value: 100 }], ShipsRemote: [],
      }, T(6)),
      // The wipe (as on the first Odyssey login): in a free Sidewinder under ID 1, and nothing stored.
      event('LoadGame', { FID: 'F1', Commander: 'TESTER', Ship: 'sidewinder', ShipID: 1, Credits: 1000, GameMode: 'Solo' }, T(10)),
      event('StoredShips', { StationName: 'Home', MarketID: 10, StarSystem: 'Sol', ShipsHere: [], ShipsRemote: [] }, T(11)),
      // Given back: the old Sidewinder where the Python was, the others on new IDs.
      event('StoredShips', {
        StationName: 'Home', MarketID: 10, StarSystem: 'Sol',
        ShipsHere: [
          { ShipID: 3, ShipType: 'sidewinder', Name: 'Sidey', Value: 4408 }, { ShipID: 4, ShipType: 'python', Value: 200 },
          { ShipID: 5, ShipType: 'type9', Value: 100 },
        ],
        ShipsRemote: [],
      }, T(20)),
    ]);
    await fixture.build();
    const fleet = (await fixture.get(`/api/stats/fleet?commander=${fixture.commanderId()}`)).body;
    const ships = fleet.ships
      .toSorted((first, second) => first.purchaseSortKey.localeCompare(second.purchaseSortKey))
      .map((ship) => [ship.shipId, ship.shipTypeName, ship.name, ship.isSold, ship.purchasedAt, ship.purchasedAfter ?? null, ship.purchasedBefore ?? null]);
    assert.deepEqual(ships, [
      // Owned before the journals; given back under ID 3, so its ID says nothing.
      [3, 'Sidewinder', 'Sidey', false, null, null, T(0)],
      [5, 'Type-9 Heavy', null, false, T(3), null, null],
      [4, 'Python', null, false, T(5), null, null],
      // The free one from the wipe.
      [1, 'Sidewinder', null, false, null, T(10), T(10)],
    ]);
  } finally {
    await fixture.close();
  }
});

test('fleet: a ship bought between a fleet wipe and its return is its own ship', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([
      ...sessionStart(),
      LOADOUT,
      event('Docked', { StationName: 'Home', StationType: 'Coriolis', StarSystem: 'Sol', MarketID: 10 }, T(2)),
      event('ShipyardBuy', { ShipType: 'type9', ShipPrice: 1000, StoreOldShip: 'sidewinder', StoreShipID: 1, MarketID: 10 }, T(3)),
      event('ShipyardNew', { ShipType: 'type9', NewShipID: 2 }, T(3)),
      event('ShipyardBuy', { ShipType: 'python', ShipPrice: 1000, StoreOldShip: 'type9', StoreShipID: 2, MarketID: 10 }, T(5)),
      event('ShipyardNew', { ShipType: 'python', NewShipID: 3 }, T(5)),
      event('StoredShips', {
        StationName: 'Home', MarketID: 10, StarSystem: 'Sol',
        ShipsHere: [{ ShipID: 1, ShipType: 'sidewinder', Name: 'Sidey', Value: 4408 }, { ShipID: 2, ShipType: 'type9', Value: 100 }], ShipsRemote: [],
      }, T(6)),
      event('LoadGame', { FID: 'F1', Commander: 'TESTER', Ship: 'sidewinder', ShipID: 1, Credits: 1000, GameMode: 'Solo' }, T(10)),
      event('StoredShips', { StationName: 'Home', MarketID: 10, StarSystem: 'Sol', ShipsHere: [], ShipsRemote: [] }, T(11)),
      // Before the fleet comes back: another Python, under the lost Type-9's ID.
      event('ShipyardBuy', { ShipType: 'python', ShipPrice: 1000, StoreOldShip: 'sidewinder', StoreShipID: 1, MarketID: 10 }, T(12)),
      event('ShipyardNew', { ShipType: 'python', NewShipID: 2 }, T(12)),
      event('StoredShips', {
        StationName: 'Home', MarketID: 10, StarSystem: 'Sol',
        ShipsHere: [
          { ShipID: 1, ShipType: 'sidewinder', Value: 4000 }, { ShipID: 3, ShipType: 'sidewinder', Name: 'Sidey', Value: 4408 },
          { ShipID: 4, ShipType: 'python', Value: 200 }, { ShipID: 5, ShipType: 'type9', Value: 100 },
        ],
        ShipsRemote: [],
      }, T(20)),
    ]);
    await fixture.build();
    const fleet = (await fixture.get(`/api/stats/fleet?commander=${fixture.commanderId()}`)).body;
    const ships = fleet.ships
      .toSorted((first, second) => first.purchaseSortKey.localeCompare(second.purchaseSortKey))
      .map((ship) => [ship.shipId, ship.shipTypeName, ship.name, ship.isSold, ship.purchasedAt, ship.purchasedAfter ?? null, ship.purchasedBefore ?? null]);
    assert.deepEqual(ships, [
      [3, 'Sidewinder', 'Sidey', false, null, null, T(0)],
      // Set aside when the new Python took its ID, and still given back.
      [5, 'Type-9 Heavy', null, false, T(3), null, null],
      // Not mixed up with the new Python: that one was bought, so it isn't a lost ship turning up.
      [4, 'Python', null, false, T(5), null, null],
      [1, 'Sidewinder', null, false, null, T(10), T(10)],
      [2, 'Python', null, false, T(12), null, null],
    ]);
  } finally {
    await fixture.close();
  }
});

test('fleet: each ship counts its own jumps, distance and time flown, matching Travel', async () => {
  const fixture = await createFixture();
  try {
    const jump = (distance, minute, fields = {}) => event('FSDJump', { StarSystem: `System ${minute}`, SystemAddress: minute, StarPos: [minute, 0, 0], JumpDist: distance, ...fields }, T(minute));
    fixture.writeJournal([
      ...sessionStart(),
      jump(10, 2),
      // A taxi ride: neither the jump nor the time is the Sidewinder's.
      event('Disembark', { SRV: false, Taxi: false, Multicrew: false, OnStation: true }, T(3)),
      event('Embark', { SRV: false, Taxi: true, Multicrew: false }, T(3)),
      jump(5, 4, { Taxi: true }),
      event('Disembark', { SRV: false, Taxi: true, Multicrew: false, OnStation: true }, T(5)),
      event('Embark', { SRV: false, Taxi: false, Multicrew: false }, T(6)),
      jump(20, 7),
      event('Shutdown', {}, T(8)),
    ]);
    fixture.writeJournal([
      ...sessionStart({ at: T(30) }),
      event('Docked', { StationName: 'Home', StationType: 'Coriolis', StarSystem: 'System 7', MarketID: 10 }, T(31)),
      event('ShipyardBuy', { ShipType: 'python', ShipPrice: 1000, StoreOldShip: 'sidewinder', StoreShipID: 1, MarketID: 10 }, T(32)),
      event('ShipyardNew', { ShipType: 'python', NewShipID: 2 }, T(32)),
      event('Undocked', { StationName: 'Home', MarketID: 10 }, T(33)),
      // Crewing in someone else's ship: their jump, and not the Python's time.
      event('JoinACrew', { Captain: 'Friend' }, T(34)),
      jump(40, 35, { Multicrew: true }),
      event('QuitACrew', { Captain: 'Friend' }, T(36)),
      jump(30, 37),
      // The game closes without a Shutdown: the time after the last event is lost.
    ]);
    fixture.writeJournal([
      ...sessionStart({ ship: 'python', shipId: 2, at: T(50) }),
      jump(7, 52),
      event('Shutdown', {}, T(53)),
    ]);
    await fixture.build();
    const fleet = (await fixture.get(`/api/stats/fleet?commander=${fixture.commanderId()}`)).body;
    const ships = Object.fromEntries(fleet.ships.map((ship) => [ship.shipTypeName, [ship.jumpCount, ship.jumpDistance, ship.secondsFlown / 60]]));
    assert.deepEqual(ships, {
      // 0–3 and 6–8, then 30–32 until the Python was bought.
      Sidewinder: [2, 30, 7],
      // 32–34 and 36–37, then 50–53.
      Python: [2, 37, 6],
    });
    const travel = fixture.database.prepare(`
      SELECT COUNT(*) AS jumpCount, SUM(jump_distance) AS jumpDistance FROM travel_jumps
      WHERE jump_type = 'fsd' AND is_taxi = 0 AND is_multicrew = 0 AND ship_type IS NOT NULL
    `).get();
    assert.deepEqual({ ...travel }, { jumpCount: 4, jumpDistance: 67 });
  } finally {
    await fixture.close();
  }
});

test('fleet: fighter launches that don\'t name the fighter are matched to it by loadout', async () => {
  const fixture = await createFixture();
  try {
    const launch = (loadout, isPlayer, minute, fields = {}) => event('LaunchFighter', { Loadout: loadout, ID: 16, PlayerControlled: isPlayer, ...fields }, T(minute));
    const restock = (type, loadout, minute) => event('RestockVehicle', { Type: type, Loadout: loadout, Cost: 1030, Count: 1 }, T(minute));
    fixture.writeJournal([
      ...sessionStart(),
      LOADOUT,
      // Before any restock: matched when the list is shown, as only the Taipan uses "four".
      launch('four', false, 2),
      restock('independent_fighter', 'four', 3),
      launch('four', true, 4),
      launch('four', false, 5),
      // Two fighters with a loadout called "one" on this ship: which one flew can't be told.
      restock('independent_fighter', 'one', 6),
      restock('empire_fighter', 'one', 6),
      launch('one', true, 7),
      // Nothing says what this one is.
      launch('mystery', true, 8, { ID: 50 }),
      // The Nomad is launched with LaunchFighter too: known by its ID once restocked, and the
      // launch before that is put right when it docks.
      launch('galactic', true, 10, { ID: 36 }),
      event('DockSRV', { SRVType: 'lander01', SRVType_Localised: 'Nomad', ID: 36 }, T(11)),
      event('RestockVehicle', { Type: 'lander01', Type_Localised: 'Nomad', Loadout: 'galactic', ID: 36, Cost: 0, Count: 1 }, T(12)),
      launch('galactic', true, 13, { ID: 36 }),
    ]);
    await fixture.build();
    const { vehicles } = (await fixture.get(`/api/stats/fleet?commander=${fixture.commanderId()}`)).body;
    const summary = Object.fromEntries(vehicles.map((vehicle) => [vehicle.name, [vehicle.loadouts.join(','), vehicle.useCount, vehicle.crewUseCount]]));
    assert.deepEqual(summary, {
      Taipan: ['four,one', 1, 2],
      'GU-97': ['one', 0, 0],
      Fighter: ['mystery,one', 2, 0],
      Nomad: ['galactic', 2, 0],
    });
    assert.equal(vehicles.find((vehicle) => vehicle.name === 'Nomad').kind, 'srv');
  } finally {
    await fixture.close();
  }
});

const CARRIER_ID = 3_700_000_001;
const storageListing = (items, minute) => event('StoredModules', {
  MarketID: 10, StationName: 'Home', StarSystem: 'Sol',
  Items: items.map(([name, localisedName, storageSlot, where, extra = {}]) => ({
    Name: `$${name}_name;`, Name_Localised: localisedName, StorageSlot: storageSlot, BuyPrice: 1000, Hot: false,
    ...(where ? { StarSystem: where[1], MarketID: where[0], TransferCost: 100, TransferTime: 600 } : { InTransit: true }),
    ...extra,
  })),
}, T(minute));
const dockedAtCarrier = (minute) => event('Docked', { StationName: 'ABC-123', StationType: 'FleetCarrier', StarSystem: 'New System', MarketID: CARRIER_ID }, T(minute));

test('fleet: stored modules are named by station or carrier, and storage changes since the listing are applied', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([
      ...sessionStart(),
      LOADOUT,
      event('Docked', { StationName: 'Home', StationType: 'Coriolis', StarSystem: 'Sol', MarketID: 10 }, T(2)),
      event('CarrierStats', { CarrierID: CARRIER_ID, CarrierType: 'FleetCarrier', Callsign: 'ABC-123', Name: 'Test Carrier' }, T(2)),
      event('CarrierLocation', { CarrierID: CARRIER_ID, CarrierType: 'FleetCarrier', StarSystem: 'Old System', SystemAddress: 1, BodyID: 0 }, T(2)),
      storageListing([
        ['int_cargorack_size4_class1', 'Cargo Rack', 1, [10, 'Sol'], { EngineerModifications: 'CargoRack_IncreasedCapacity', Level: 5, Quality: 1 }],
        ['int_hyperdrive_size2_class5', 'Frame Shift Drive', 2, [CARRIER_ID, 'Old System']],
        ['int_shieldgenerator_size3_class5', 'Shield Generator', 3, [20, 'Lave']],
        ['hpt_heatsinklauncher_turret_tiny', 'Heatsink', 4, [10, 'Sol']],
        ['hpt_pulselaser_fixed_small', 'Pulse Laser', 5, [10, 'Sol']],
        ['int_dockingcomputer_standard_size1_class1', 'Standard Docking Computer', 6, [20, 'Lave']],
      ], 3),
      event('StoredShips', {
        StationName: 'Home', MarketID: 10, StarSystem: 'Sol',
        ShipsHere: [{ ShipID: 2, ShipType: 'cobramkiii', Value: 300000, Hot: false }],
        ShipsRemote: [{ ShipID: 3, ShipType: 'python', StarSystem: 'Old System', ShipMarketID: CARRIER_ID, TransferPrice: 1000, TransferTime: 600, Value: 50000000, Hot: false }],
      }, T(3)),
      // The carrier jumps after the listing: the module on it goes with it.
      event('CarrierLocation', { CarrierID: CARRIER_ID, CarrierType: 'FleetCarrier', StarSystem: 'New System', SystemAddress: 2, BodyID: 0 }, T(4)),
      // The ship's pre-engineered rack goes into storage here, then is taken back out (rather than
      // the listed rack that looks the same but for being pre-engineered).
      event('ModuleStore', { MarketID: 10, Slot: 'Slot01_Size4', StoredItem: '$int_cargorack_size4_class1_name;', StoredItem_Localised: 'Cargo Rack', Ship: 'sidewinder', ShipID: 1, Hot: false, EngineerModifications: 'CargoRack_IncreasedCapacity', Level: 5, Quality: 1 }, T(5)),
      event('ModuleSellRemote', { StorageSlot: 3, SellItem: '$int_shieldgenerator_size3_class5_name;', ServerId: 1, SellPrice: 500, Ship: 'sidewinder', ShipID: 1 }, T(6)),
      event('ModuleRetrieve', { MarketID: 10, Slot: 'Slot01_Size4', RetrievedItem: '$int_cargorack_size4_class1_name;', Ship: 'sidewinder', ShipID: 1, Hot: false, EngineerModifications: 'CargoRack_IncreasedCapacity', Level: 5, Quality: 1, SwapOutItem: '$int_cargorack_size2_class1_name;', SwapOutItem_Localised: 'Small Rack' }, T(7)),
      event('ModuleBuyAndStore', { BuyItem: '$hpt_multicannon_fixed_small_name;', BuyItem_Localised: 'Multi-Cannon', MarketID: 10, BuyPrice: 9500, Ship: 'sidewinder', ShipID: 1 }, T(8)),
      event('Undocked', { StationName: 'Home', MarketID: 10 }, T(8)),
      dockedAtCarrier(9),
      // Sent for to the carrier: one has had its time, the other (a long way off) hasn't.
      event('FetchRemoteModule', { StorageSlot: 4, StoredItem: '$hpt_heatsinklauncher_turret_tiny_name;', ServerId: 1, TransferCost: 100, TransferTime: 600, Ship: 'sidewinder', ShipID: 1 }, T(9)),
      event('FetchRemoteModule', { StorageSlot: 5, StoredItem: '$hpt_pulselaser_fixed_small_name;', ServerId: 1, TransferCost: 100, TransferTime: 315_360_000, Ship: 'sidewinder', ShipID: 1 }, T(9)),
    ]);
    await fixture.build();
    const { storedModules, ships } = (await fixture.get(`/api/stats/fleet?commander=${fixture.commanderId()}`)).body;
    // Ships are named by station or carrier the same way, and go with a carrier when it jumps.
    const shipLocations = Object.fromEntries(ships.map((ship) => [ship.shipId, [ship.location.stationName, ship.location.starSystem]]));
    assert.deepEqual([shipLocations[2], shipLocations[3]], [['Home', 'Sol'], ['Test Carrier (ABC-123)', 'New System']]);
    assert.equal(storedModules.updatedAt, T(3));
    assert.equal(storedModules.changedAt, T(9));
    assert.deepEqual(storedModules.items.map((item) => [item.name, item.stationName, item.starSystem, item.inTransit, item.engineering?.isPreEngineered ?? null]), [
      ['Cargo Rack', 'Home', 'Sol', false, false],
      ['Frame Shift Drive', 'Test Carrier (ABC-123)', 'New System', false, null],
      ['Heatsink', 'Test Carrier (ABC-123)', 'New System', false, null],
      ['Pulse Laser', 'Test Carrier (ABC-123)', 'New System', true, null],
      ['Standard Docking Computer', null, 'Lave', false, null],
      ['Small Rack', 'Home', 'Sol', false, null],
      ['Multi-Cannon', 'Home', 'Sol', false, null],
    ]);
    const byName = Object.fromEntries(storedModules.items.map((item) => [item.name, item]));
    assert.equal(byName.Heatsink.arrivesAt, '2026-01-01T00:19:00.000Z');
    assert.equal(byName['Multi-Cannon'].value, 9500);
  } finally {
    await fixture.close();
  }
});

test('fleet: a module still in transit at the next listing keeps where it’s going and when it arrives', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([
      ...sessionStart(),
      event('CarrierStats', { CarrierID: CARRIER_ID, CarrierType: 'FleetCarrier', Callsign: 'ABC-123', Name: 'Test Carrier' }, T(1)),
      dockedAtCarrier(2),
      storageListing([['hpt_pulselaser_fixed_small', 'Pulse Laser', 5, [10, 'Sol']]], 3),
      event('FetchRemoteModule', { StorageSlot: 5, StoredItem: '$hpt_pulselaser_fixed_small_name;', ServerId: 1, TransferCost: 100, TransferTime: 315_360_000, Ship: 'sidewinder', ShipID: 1 }, T(4)),
      // The listing says only that it's in transit.
      storageListing([['hpt_pulselaser_fixed_small', 'Pulse Laser', 5, null]], 5),
    ]);
    await fixture.build();
    const { storedModules } = (await fixture.get(`/api/stats/fleet?commander=${fixture.commanderId()}`)).body;
    assert.equal(storedModules.changedAt, null, 'a new listing replaces the changes');
    const [laser] = storedModules.items;
    assert.deepEqual([laser.inTransit, laser.stationName, laser.starSystem], [true, 'Test Carrier (ABC-123)', 'New System']);
    assert.equal(laser.arrivesAt, new Date(Date.parse(T(4)) + 315_360_000_000).toISOString());
  } finally {
    await fixture.close();
  }
});
