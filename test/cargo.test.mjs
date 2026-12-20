import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

const T = (minute) => `2026-01-01T00:${String(minute).padStart(2, '0')}:00Z`;

/** The ship's cargo as the inventory API shows it, as { key: tonnes }. */
async function getCargo(fixture) {
  const { cargo } = (await fixture.get(`/api/stats/inventory?commander=${fixture.commanderId()}`)).body;
  return { ...cargo, tonnes: Object.fromEntries(cargo.inventory.map((item) => [item.key, item.count])) };
}

test('cargo: kept current between full lists, and checked against the game\'s totals', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([
      ...sessionStart(),
      event('Cargo', { Vessel: 'Ship', Count: 10, Inventory: [{ Name: 'drones', Name_Localised: 'Limpet', Count: 10, Stolen: 0 }] }, T(1)),
      event('MarketBuy', { MarketID: 1, Type: 'gold', Count: 5, BuyPrice: 9000, TotalCost: 45000 }, T(2)),
      event('Cargo', { Vessel: 'Ship', Count: 15 }, T(2)),
      event('LaunchDrone', { Type: 'Prospector' }, T(3)),
      event('MiningRefined', { Type: '$platinum_name;', Type_Localised: 'Platinum' }, T(4)),
      event('MiningRefined', { Type: '$platinum_name;', Type_Localised: 'Platinum' }, T(4)),
      event('Cargo', { Vessel: 'Ship', Count: 16 }, T(4)),
      event('CollectCargo', { Type: 'occupiedcryopod', Type_Localised: 'Occupied Escape Pod', Stolen: false }, T(5)),
      event('MarketSell', { MarketID: 1, Type: 'gold', Count: 2, SellPrice: 9500, TotalSale: 19000, AvgPricePaid: 9000 }, T(6)),
      event('Cargo', { Vessel: 'Ship', Count: 15 }, T(6)),
      event('Shutdown', {}, T(7)),
    ]);
    await fixture.build();
    let cargo = await getCargo(fixture);
    assert.deepEqual(cargo.tonnes, { drones: 9, gold: 3, platinum: 2, occupiedcryopod: 1 });
    assert.equal(cargo.count, 15);
    assert.equal(cargo.isExact, true, 'the tally adds up to every Cargo total');
    assert.equal(cargo.inventory.find((item) => item.key === 'platinum').name, 'Platinum');
    assert.equal(cargo.inventory.find((item) => item.key === 'gold').name, 'Gold', 'commodities without a localised name are capitalised');

    // Something the journal doesn't say: the totals stop adding up, so the list is approximate.
    fixture.writeJournal([
      ...sessionStart({ at: T(10) }),
      event('Cargo', { Vessel: 'Ship', Count: 20 }, T(11)),
      event('Shutdown', {}, T(12)),
    ]);
    await fixture.build();
    cargo = await getCargo(fixture);
    assert.equal(cargo.isExact, false);
    assert.equal(cargo.count, 20, 'the total is the game\'s');

    // The game's own list puts it right.
    fixture.writeJournal([
      ...sessionStart({ at: T(20) }),
      event('Cargo', { Vessel: 'Ship', Count: 20, Inventory: [{ Name: 'gold', Count: 20, Stolen: 0 }] }, T(21)),
      event('Shutdown', {}, T(22)),
    ]);
    await fixture.build();
    cargo = await getCargo(fixture);
    assert.equal(cargo.isExact, true);
    assert.deepEqual(cargo.tonnes, { gold: 20 });

    // A Cargo that comes before the change it follows is only approximate until the next one.
    fixture.writeJournal([
      ...sessionStart({ at: T(30) }),
      event('Cargo', { Vessel: 'Ship', Count: 20 }, T(31)),
      event('MarketBuy', { MarketID: 1, Type: 'gold', Count: 1, BuyPrice: 9000, TotalCost: 9000 }, T(31)),
      event('MarketBuy', { MarketID: 1, Type: 'gold', Count: 1, BuyPrice: 9000, TotalCost: 9000 }, T(32)),
      event('Cargo', { Vessel: 'Ship', Count: 21 }, T(32)),
      event('Cargo', { Vessel: 'Ship', Count: 22 }, T(33)),
      event('Shutdown', {}, T(34)),
    ]);
    await fixture.build();
    cargo = await getCargo(fixture);
    assert.equal(cargo.isExact, true);
    assert.deepEqual(cargo.tonnes, { gold: 22 });

    const summary = (await fixture.get(`/api/stats/commanders?commander=${fixture.commanderId()}`)).body.commanders[0].summary;
    assert.equal(summary.cargoCount, 22);
  } finally {
    await fixture.close();
  }
});

test('cargo: Cargo.json gives the exact list when it belongs to the latest Cargo event', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([
      ...sessionStart(),
      event('Cargo', { Vessel: 'Ship', Count: 0, Inventory: [] }, T(1)),
      // A purchase the journal left out, then a sale of something else.
      event('Cargo', { Vessel: 'Ship', Count: 30 }, T(2)),
      event('Shutdown', {}, T(3)),
    ]);
    const writeCargoFile = (fields) => writeFileSync(path.join(fixture.journalDirectory, 'Cargo.json'), JSON.stringify({ event: 'Cargo', ...fields }));
    writeCargoFile({ timestamp: T(2), Vessel: 'Ship', Count: 30, Inventory: [{ Name: 'tritium', Name_Localised: 'Tritium', Count: 30, Stolen: 0 }] });
    await fixture.build();
    let cargo = await getCargo(fixture);
    assert.equal(cargo.isExact, true);
    assert.deepEqual(cargo.tonnes, { tritium: 30 });

    // Not this event's (written for another commander, say): the tally is shown, as approximate.
    writeCargoFile({ timestamp: T(9), Vessel: 'Ship', Count: 4, Inventory: [{ Name: 'gold', Count: 4, Stolen: 0 }] });
    cargo = await getCargo(fixture);
    assert.equal(cargo.isExact, false);
    assert.deepEqual(cargo.tonnes, {});

    const missions = (await fixture.get('/api/stats/missions/cargo?commander=all')).body;
    assert.deepEqual(missions.commodities, []);
  } finally {
    await fixture.close();
  }
});

test('cargo: limpets synthesised go in the hold', async () => {
  const fixture = await createFixture();
  try {
    // As played: the last limpet launched, four synthesised, then launched again before the game's
    // next Cargo (so the tally is what's shown, not Cargo.json).
    fixture.writeJournal([
      ...sessionStart(),
      event('Cargo', { Vessel: 'Ship', Count: 1, Inventory: [{ Name: 'drones', Name_Localised: 'Limpet', Count: 1, Stolen: 0 }] }, T(1)),
      event('LaunchDrone', { Type: 'Prospector' }, T(2)),
      event('Cargo', { Vessel: 'Ship', Count: 0 }, T(2)),
      event('Synthesis', { Name: 'Limpet Basic', Materials: [{ Name: 'iron', Count: 10 }, { Name: 'nickel', Count: 10 }] }, T(3)),
      event('Cargo', { Vessel: 'Ship', Count: 4 }, T(3)),
      // Other syntheses don't touch the hold.
      event('Synthesis', { Name: 'Ammo Basic', Materials: [{ Name: 'sulphur', Count: 2 }] }, T(4)),
      event('LaunchDrone', { Type: 'Collection' }, T(5)),
      event('Shutdown', {}, T(6)),
    ]);
    await fixture.build();
    const cargo = await getCargo(fixture);
    assert.deepEqual(cargo.tonnes, { drones: 3 });
    assert.equal(cargo.isExact, true, 'the tally added up to the Cargo total after the synthesis');
  } finally {
    await fixture.close();
  }
});

test('cargo: the SRV has a hold of its own, emptied into the ship when it docks', async () => {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([
      ...sessionStart(),
      event('Cargo', { Vessel: 'Ship', Count: 4, Inventory: [{ Name: 'gold', Count: 4, Stolen: 0 }] }, T(1)),
      event('Touchdown', { PlayerControlled: true }, T(2)),
      event('LaunchSRV', { SRVType: 'testbuggy', SRVType_Localised: 'SRV Scarab', ID: 4, PlayerControlled: true }, T(3)),
      event('CollectCargo', { Type: 'platinum', Stolen: false }, T(4)),
      event('Cargo', { Vessel: 'SRV', Count: 1 }, T(4)),
      event('CollectCargo', { Type: 'occupiedcryopod', Type_Localised: 'Occupied Escape Pod', Stolen: true }, T(5)),
      event('Cargo', { Vessel: 'SRV', Count: 2 }, T(5)),
      event('DockSRV', { SRVType: 'testbuggy', ID: 4 }, T(6)),
      event('Cargo', { Vessel: 'Ship', Count: 6 }, T(6)),
      // Moved to the SRV from the ship's SRV bay, and back (not docked, so not a carrier).
      event('CargoTransfer', { Transfers: [{ Type: 'gold', Count: 2, Direction: 'tosrv' }] }, T(7)),
      event('Cargo', { Vessel: 'Ship', Count: 4 }, T(7)),
      event('CargoTransfer', { Transfers: [{ Type: 'gold', Count: 1, Direction: 'toship' }] }, T(8)),
      event('Cargo', { Vessel: 'Ship', Count: 5 }, T(8)),
      event('Shutdown', {}, T(9)),
    ]);
    await fixture.build();
    const cargo = await getCargo(fixture);
    assert.equal(cargo.isExact, true);
    assert.deepEqual(cargo.tonnes, { gold: 3, platinum: 1, occupiedcryopod: 1 });
    assert.equal(cargo.inventory.find((item) => item.key === 'occupiedcryopod').stolen, 1);
  } finally {
    await fixture.close();
  }
});

test('cargo: fleet carriers, depots and missions', async () => {
  const fixture = await createFixture();
  try {
    const carrier = { StationName: 'X1X-11X', StationType: 'FleetCarrier', MarketID: 9, StarSystem: 'Sol', SystemAddress: 1 };
    fixture.writeJournal([
      ...sessionStart(),
      event('Cargo', { Vessel: 'Ship', Count: 0, Inventory: [] }, T(1)),
      event('Docked', carrier, T(2)),
      event('MissionAccepted', { Faction: 'Miners', Name: 'Mission_Mining', LocalisedName: 'Mine Indite', MissionID: 1, Commodity: '$Indite_Name;', Commodity_Localised: 'Indite', Count: 20, Reward: 1000000, Expiry: '2099-01-01T00:00:00Z' }, T(2)),
      event('MissionAccepted', { Faction: 'Haulers', Name: 'Mission_Delivery', LocalisedName: 'Deliver Silver', MissionID: 2, Commodity: '$Silver_Name;', Commodity_Localised: 'Silver', Count: 10, Reward: 50000, Expiry: '2099-01-01T00:00:00Z' }, T(2)),
      // A delivery mission's cargo is collected at a depot, not loaded when it's accepted.
      event('CargoDepot', { MissionID: 2, UpdateType: 'Collect', CargoType: 'Silver', Count: 10, ItemsCollected: 10, ItemsDelivered: 0, TotalItemsToDeliver: 10 }, T(3)),
      event('CargoTransfer', { Transfers: [{ Type: 'indite', Count: 12, Direction: 'toship' }, { Type: 'tritium', Count: 100, Direction: 'toship' }] }, T(4)),
      event('CarrierDepositFuel', { CarrierID: 9, Amount: 40, Total: 1000 }, T(5)),
      event('CargoTransfer', { Transfers: [{ Type: 'tritium', Count: 50, Direction: 'tocarrier' }] }, T(6)),
      event('Cargo', { Vessel: 'Ship', Count: 32 }, T(6)),
      event('Shutdown', {}, T(7)),
    ]);
    await fixture.build();
    let cargo = await getCargo(fixture);
    assert.equal(cargo.isExact, true);
    assert.deepEqual(cargo.tonnes, { silver: 10, indite: 12, tritium: 10 });
    assert.equal(cargo.inventory.find((item) => item.key === 'silver').missionId, 2);

    const missionCargo = (await fixture.get('/api/stats/missions/cargo?commander=all')).body;
    const indite = missionCargo.commodities.find((commodity) => commodity.commodity === 'indite');
    assert.equal(indite.inCargo, 12, 'In Hold follows the cargo between full lists');
    assert.equal(indite.isInCargoExact, true);
    assert.equal(indite.stillToFind, 8);

    fixture.writeJournal([
      ...sessionStart({ at: T(10) }),
      event('Docked', carrier, T(11)),
      event('CargoTransfer', { Transfers: [{ Type: 'indite', Count: 8, Direction: 'toship' }] }, T(11)),
      // Handed in: the mining mission takes its commodity; the depot delivery already counted.
      event('MissionCompleted', { Faction: 'Miners', Name: 'Mission_Mining_name', MissionID: 1, Commodity: '$Indite_Name;', Commodity_Localised: 'Indite', Count: 20, Reward: 1000000, CommodityReward: [{ Name: 'Gold', Name_Localised: 'Gold', Count: 3 }] }, T(12)),
      event('CargoDepot', { MissionID: 2, UpdateType: 'Deliver', CargoType: 'Silver', Count: 10, ItemsCollected: 10, ItemsDelivered: 10, TotalItemsToDeliver: 10 }, T(13)),
      event('MissionCompleted', { Faction: 'Haulers', Name: 'Mission_Delivery_name', MissionID: 2, Commodity: '$Silver_Name;', Commodity_Localised: 'Silver', Count: 10, Reward: 50000 }, T(13)),
      event('Cargo', { Vessel: 'Ship', Count: 13 }, T(13)),
      event('Shutdown', {}, T(14)),
    ]);
    await fixture.build();
    cargo = await getCargo(fixture);
    assert.equal(cargo.isExact, true);
    assert.deepEqual(cargo.tonnes, { tritium: 10, gold: 3 });
  } finally {
    await fixture.close();
  }
});

test('cargo: what the Rhino refines goes in its own hold, also after logging back in while driving it', async () => {
  const fixture = await createFixture();
  try {
    const refine = (minute) => event('MiningRefined', { Type: '$tritium_name;', Type_Localised: 'Tritium' }, T(minute));
    fixture.writeJournal([
      ...sessionStart(),
      event('Cargo', { Vessel: 'Ship', Count: 4, Inventory: [{ Name: 'drones', Name_Localised: 'Limpet', Count: 4, Stolen: 0 }] }, T(1)),
      event('LaunchSRV', { SRVType: 'mev_rhino', SRVType_Localised: 'SRV Rhino', ID: 1, PlayerControlled: true }, T(2)),
      refine(3),
      refine(4),
      event('Cargo', { Vessel: 'SRV', Count: 2 }, T(4)),
      event('Shutdown', {}, T(5)),
      ...sessionStart({ ship: 'mev_rhino', shipId: 1, at: T(10) }),
      refine(11),
      event('Cargo', { Vessel: 'SRV', Count: 3 }, T(11)),
    ]);
    await fixture.build();
    let cargo = await getCargo(fixture);
    assert.deepEqual(cargo.tonnes, { drones: 4 }, 'the ship’s hold has none of it');
    assert.deepEqual([cargo.srv.count, cargo.srv.isExact], [3, true]);

    // Docking the Rhino moves its hold into the ship's.
    fixture.writeJournal([
      ...sessionStart({ ship: 'mev_rhino', shipId: 1, at: T(20) }),
      event('DockSRV', { SRVType: 'mev_rhino', ID: 1 }, T(21)),
    ]);
    await fixture.build();
    cargo = await getCargo(fixture);
    assert.deepEqual(cargo.tonnes, { drones: 4, tritium: 3 });
    assert.equal(cargo.srv.count, 0);
  } finally {
    await fixture.close();
  }
});
