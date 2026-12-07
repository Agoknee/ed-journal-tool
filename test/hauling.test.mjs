import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { createHaulingProjectRoutes } from '../src/server/routes/hauling-project-routes.mjs';
import { cleanStationName } from '../src/stats/hauling-projects.mjs';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

/** Minutes after the start of 2026-01-01 (or a later day), as a journal timestamp. */
const at = (minutes, day = 1) => new Date(Date.UTC(2026, 0, day, 0, minutes)).toISOString().replace(/\.\d{3}Z$/, 'Z');

const DEPOT = { MarketID: 3951005186, StationName: 'Orbital Construction Site: Burbank Landing', StationType: 'SpaceConstructionDepot', StarSystem: 'Ceti Sector DL-Y d62' };
const SUPPLY_CARRIER = { MarketID: 3706598912, StationName: 'W5V-50W', StationType: 'FleetCarrier', StarSystem: 'Ceti Sector DL-Y d62' };
const CHADWICK = { MarketID: 3230817536, StationName: 'Chadwick Dock', StationType: 'Coriolis', StarSystem: 'Gali' };
const RACKHAMS = { MarketID: 128968675, StationName: 'Rackham\'s Peak', StationType: 'Outpost', StarSystem: 'HIP 58832' };
const ptnCarrier = (index, system) => ({ MarketID: 3700000000 + index, StationName: `PT${index}-00A`, StationType: 'FleetCarrier', StarSystem: system });

const dock = (station, minute, day) => [event('Docked', station, at(minute, day)), event('Market', station, at(minute, day))];
const undock = (station, minute, day) => event('Undocked', { MarketID: station.MarketID, StationName: station.StationName }, at(minute, day));
const buy = (station, type, count, minute, day) => event('MarketBuy', { MarketID: station.MarketID, Type: type, Count: count, BuyPrice: 100, TotalCost: count * 100 }, at(minute, day));
const sell = (station, type, count, minute, day) => event('MarketSell', { MarketID: station.MarketID, Type: type, Count: count, SellPrice: 150, TotalSale: count * 150, AvgPricePaid: 100 }, at(minute, day));

/** Buys at one place and sells or delivers at another, each trip ten minutes after the last. */
function trips({ from, to, type, count, tripCount, startMinute = 10, day = 1, deliver = false }) {
  const events = [];
  for (let index = 0; index < tripCount; index += 1) {
    const minute = startMinute + index * 10;
    const destination = typeof to === 'function' ? to(index) : to;
    events.push(...dock(from, minute, day), buy(from, type, count, minute + 1, day), undock(from, minute + 2, day));
    events.push(...dock(destination, minute + 5, day));
    events.push(deliver
      ? event('ColonisationContribution', { MarketID: destination.MarketID, Contributions: [{ Name: `$${type}_name;`, Name_Localised: type, Amount: count }] }, at(minute + 6, day))
      : sell(destination, type, count, minute + 6, day));
    events.push(undock(destination, minute + 7, day));
  }
  return events;
}

/** marketJson: Market.json as the game left it (for the journal's last Market entry). */
async function withJournal(events, check, { marketJson } = {}) {
  const fixture = await createFixture();
  try {
    fixture.writeJournal([...sessionStart(), ...events]);
    if (marketJson) writeFileSync(path.join(fixture.journalDirectory, 'Market.json'), JSON.stringify(marketJson));
    await fixture.build();
    const getProjects = async (query = '') => (await fixture.get(`/api/stats/hauling/projects${query}`)).body.projects;
    await check(getProjects, fixture);
  } finally {
    await fixture.close();
  }
}

test('hauling: loads delivered to a construction depot are a colonisation build, with its progress', async () => {
  await withJournal([
    ...trips({ from: SUPPLY_CARRIER, to: DEPOT, type: 'steel', count: 700, tripCount: 4, deliver: true }),
    event('ColonisationConstructionDepot', {
      MarketID: DEPOT.MarketID, ConstructionProgress: 0.5, ConstructionComplete: false, ConstructionFailed: false,
      ResourcesRequired: [{ Name: '$steel_name;', Name_Localised: 'Steel', RequiredAmount: 5600, ProvidedAmount: 2800, Payment: 1000 }],
    }, at(100)),
  ], async (getProjects, fixture) => {
    const projects = await getProjects();
    assert.equal(projects.length, 1);
    const [build] = projects;
    assert.equal(build.kind, 'colonisation');
    assert.equal(build.title, 'Colonization Build Burbank Landing - Ceti Sector DL-Y d62');
    assert.deepEqual([build.totals.trips, build.totals.tonnes, build.totals.spent], [4, 2800, 280_000]);
    assert.deepEqual([build.depot.progress, build.depot.remaining], [0.5, 2800]);
    assert.deepEqual(build.places.map((place) => [place.name, place.trips, place.tonnes]).sort(), [['Burbank Landing', 4, 2800], ['W5V-50W', 4, 2800]],
      'each place with the tonnes picked up or dropped off there');
    assert.deepEqual(build.places.map((place) => place.commodities.map((commodity) => [commodity.name, commodity.tonnes])), [[['Steel', 2800]], [['Steel', 2800]]],
      'and what they were');
    assert.deepEqual(build.commanderIds, [fixture.commanderId()]);

    const detail = (await fixture.get(`/api/stats/hauling/projects/${encodeURIComponent(build.key)}`)).body.project;
    assert.equal(detail.trips.length, 4);
    assert.equal(detail.trips[0].source.name, 'W5V-50W');
    assert.equal(detail.trips[0].destination.name, 'Burbank Landing');
  });
});

test('hauling: in the 2025 colonisation beta, the hold emptying at a construction site is a delivery', async () => {
  const betaSite = { MarketID: 4208712195, StationName: 'Planetary Construction Site: Chacornac Gateway', StationType: 'PlanetaryConstructionDepot', StarSystem: 'HIP 89752' };
  const carrier = { ...SUPPLY_CARRIER, StarSystem: 'HIP 89752' };
  const betaTrip = (index) => {
    const minute = 10 + index * 10;
    return [
      ...dock(carrier, minute),
      event('CargoTransfer', { Transfers: [{ Type: 'steel', Count: 788, Direction: 'toship' }] }, at(minute + 1)),
      event('Cargo', { Vessel: 'Ship', Count: 788 }, at(minute + 1)),
      undock(carrier, minute + 2),
      ...dock(betaSite, minute + 5),
      // No event says what was delivered: the hold just empties.
      event('Cargo', { Vessel: 'Ship', Count: 0 }, at(minute + 6)),
      undock(betaSite, minute + 7),
    ];
  };
  await withJournal([0, 1, 2].flatMap(betaTrip), async (getProjects) => {
    const [build] = await getProjects();
    assert.equal(build.title, 'Colonization Build Chacornac Gateway - HIP 89752');
    assert.deepEqual([build.totals.trips, build.totals.tonnes, build.commodities.map((commodity) => commodity.name)], [3, 2364, ['Steel']],
      'what was delivered is what was loaded');
  });
});

test('hauling: loads never delivered anywhere are no trips', async () => {
  // An alt taking tritium from its carrier, topping up the tank, and keeping the rest in the hold.
  await withJournal([0, 1, 2, 3].flatMap((index) => [
    ...dock(SUPPLY_CARRIER, 10 + index * 60),
    event('CargoTransfer', { Transfers: [{ Type: 'tritium', Count: 784, Direction: 'toship' }] }, at(11 + index * 60)),
    event('CarrierDepositFuel', { CarrierID: SUPPLY_CARRIER.MarketID, Amount: 179, Total: 1000 }, at(12 + index * 60)),
    undock(SUPPLY_CARRIER, 13 + index * 60),
  ]), async (getProjects) => {
    assert.deepEqual(await getProjects(), []);
  });
});

test('hauling: a build loaded for in stretches days apart links to each of them', async () => {
  const stations = [CHADWICK, RACKHAMS];
  await withJournal([
    // The carrier filled twice, five days apart (two projects), then the build hauled from it.
    ...trips({ from: stations[0], to: SUPPLY_CARRIER, type: 'steel', count: 700, tripCount: 3, day: 1 }),
    ...trips({ from: stations[1], to: SUPPLY_CARRIER, type: 'steel', count: 700, tripCount: 3, day: 6 }),
    ...trips({ from: SUPPLY_CARRIER, to: DEPOT, type: 'steel', count: 700, tripCount: 6, day: 8, deliver: true }),
  ], async (getProjects) => {
    const projects = await getProjects();
    const build = projects.find((project) => project.kind === 'colonisation');
    const loading = projects.filter((project) => project.kind === 'colonisation_loading');
    assert.equal(loading.length, 2);
    assert.deepEqual(build.related.map((other) => other.key).sort(), loading.map((project) => project.key).sort());
    assert.equal(loading.every((project) => project.related[0].key === build.key), true);
  });
});

test('hauling: Booze Cruise prep is named for the cruise it came before, and linked to it', async () => {
  const gali = (index) => ptnCarrier(index % 3, 'Gali');
  const atRackhams = (index) => ptnCarrier(10 + (index % 3), 'HIP 58832');
  await withJournal([
    // Wine bought at a station and sold to carriers: the prep.
    ...trips({ from: CHADWICK, to: gali, type: 'wine', count: 700, tripCount: 4, day: 28 }),
    // Wine bought from carriers and sold at Rackham's Peak, days later in the next month: the cruise.
    ...[0, 1, 2, 3].flatMap((index) => trips({ from: atRackhams(index), to: RACKHAMS, type: 'wine', count: 400, tripCount: 1, startMinute: 10 + index * 10, day: 33 })),
  ], async (getProjects) => {
    const projects = await getProjects();
    const cruise = projects.find((project) => project.kind === 'booze_cruise');
    const prep = projects.find((project) => project.kind === 'booze_cruise_prep');
    assert.equal(cruise.title, 'Booze Cruise - Feb 2026');
    assert.equal(prep.title, 'Booze Cruise Prep - Feb 2026', 'named for the cruise, not the month it started');
    assert.equal(prep.hub.name, 'Chadwick Dock');
    assert.deepEqual([prep.related.map((other) => other.key), cruise.related.map((other) => other.key)], [[cruise.key], [prep.key]]);
    assert.equal(projects.length, 2, 'the carriers sold to make no projects of their own');
  });
});

test('hauling: riding a carrier into N0-N2 is the cruise, even once; the commanders\' own carriers need several', async () => {
  const fleet = (index) => ptnCarrier(index % 3, 'Gali');
  const ownCarrier = { ...ptnCarrier(30, 'Gali'), StationName: 'OWN-001' };
  const carrierStats = event('CarrierStats', { CarrierID: ownCarrier.MarketID, CarrierType: 'FleetCarrier', Callsign: 'OWN-001', Name: 'Own Carrier' }, at(0, 1));
  const arriveAboard = (carrier, day) => event('CarrierJump', {
    Docked: true, StationName: carrier.StationName, StationType: 'FleetCarrier', MarketID: carrier.MarketID, StarSystem: 'HIP 58832',
  }, at(0, day));
  // Wine loaded onto the fleet in January, and a commander arriving in N0 on 2 February.
  const prepAndArrival = (carrier) => [carrierStats, ...trips({ from: CHADWICK, to: fleet, type: 'wine', count: 700, tripCount: 4, day: 28 }), arriveAboard(carrier, 33)];

  await withJournal(prepAndArrival(ptnCarrier(10, 'Gali')), async (getProjects) => {
    const [prep] = await getProjects();
    assert.deepEqual([prep.title, prep.cruiseAt], ['Booze Cruise Prep - Feb 2026', at(0, 33)], 'one ride on someone else\'s carrier is the cruise');
  });
  await withJournal(prepAndArrival(ownCarrier), async (getProjects) => {
    const [prep] = await getProjects();
    assert.deepEqual([prep.title, prep.cruiseAt], ['Booze Cruise Prep - Jan 2026', null], 'one of their own carriers moved there isn\'t');
  });
});

test('hauling: a cruise is its carriers arriving in N0-N2, and tritium to carriers where the fleet loads is its prep', async () => {
  const loadingSystem = 'Col 285 Sector YF-D c13-18';
  const kawasaki = { MarketID: 3900000001, StationName: 'Kawasaki Horizons', StationType: 'Dodec', StarSystem: loadingSystem };
  const pirateSteves = { MarketID: 3900000002, StationName: 'Pirate Steve\'s Stash', StationType: 'Dodec', StarSystem: loadingSystem };
  // Carriers without a PTN tag: the cruise's fleet isn't only PTN's.
  const fleet = (index) => ({ ...ptnCarrier(20 + index, loadingSystem), StationName: `NC${index}-00B` });
  const carrierJump = (minute, day) => event('CarrierJump', { Docked: true, StationName: 'NC0-00B', StationType: 'FleetCarrier', MarketID: fleet(0).MarketID, StarSystem: 'HIP 58832' }, at(minute, day));
  // The commander's own carrier, in the loading system: part of prep while the fleet is loaded too,
  // not when only it is.
  const ownCarrier = { ...ptnCarrier(30, loadingSystem), StationName: 'OWN-001' };
  const carrierStats = event('CarrierStats', { CarrierID: ownCarrier.MarketID, CarrierType: 'FleetCarrier', Callsign: 'OWN-001', Name: 'Own Carrier' }, at(0, 1));
  // A PTN carrier's depot filled somewhere else: not prep.
  const elsewhere = { ...ptnCarrier(40, 'LHS 2441'), StationName: 'BHT-G5Q' };
  const homeStation = { MarketID: 3900000003, StationName: 'Home Port', StationType: 'Coriolis', StarSystem: 'Talta' };
  await withJournal([
    // Wine loaded onto the fleet makes Col 285 Sector YF-D c13-18 a loading system.
    ...trips({ from: pirateSteves, to: fleet, type: 'wine', count: 700, tripCount: 3, day: 2 }),
    ...trips({ from: kawasaki, to: fleet, type: 'tritium', count: 700, tripCount: 4, day: 3 }),
    ...trips({ from: homeStation, to: elsewhere, type: 'tritium', count: 700, tripCount: 3, day: 4 }),
    carrierStats,
    ...trips({ from: { ...homeStation, MarketID: 3900000004, StationName: 'Second Port' }, to: ownCarrier, type: 'tritium', count: 700, tripCount: 3, day: 5 }),
    // Weeks after the cruise, only the commander's own carrier.
    ...trips({ from: { ...homeStation, MarketID: 3900000005, StationName: 'Third Port' }, to: ownCarrier, type: 'tritium', count: 700, tripCount: 3, day: 40 }),
    // The cruise: carriers arrive on the 10th and 11th; a few more arrivals a week later are carriers moving about.
    ...[0, 30, 60].map((minute) => carrierJump(minute, 10)),
    ...[0, 30].map((minute) => carrierJump(minute, 11)),
    ...[0, 10, 20, 30, 40].map((minute) => carrierJump(minute, 18)),
  ], async (getProjects) => {
    const projects = await getProjects();
    const preps = projects.filter((project) => project.kind === 'booze_cruise_prep');
    assert.equal(preps.length, 1, 'the wine and the tritium are one prep');
    const [prep] = preps;
    assert.equal(prep.totals.trips, 10, 'wine, tritium to the fleet, and the own carrier filled meanwhile');
    assert.equal(prep.cruiseAt, at(0, 10));
    const others = projects.filter((project) => project.kind !== 'booze_cruise_prep').map((project) => project.title).sort();
    assert.deepEqual(others, ['Trade Orders: Tritium to BHT-G5Q', 'Trade Orders: Tritium to Own Carrier (OWN-001)'], 'a PTN carrier filled elsewhere, and their own carrier on its own, aren’t prep');
    assert.deepEqual(prep.related, [], 'no wine was unloaded, so the cruise has no project');
  });
});

test('hauling: a Trade Orders project shows what was left on the carrier’s order at the last market visit', async () => {
  const carrier = { ...ptnCarrier(60, 'Talta'), StationName: 'TRD-001' };
  // Three loads sold to the carrier's buy order; its market was opened on each visit, the last at 00:35.
  const events = trips({ from: CHADWICK, to: carrier, type: 'tritium', count: 700, tripCount: 3 });
  const marketJson = (items) => ({
    timestamp: at(35), event: 'Market', MarketID: carrier.MarketID, StationName: carrier.StationName, StationType: 'FleetCarrier', StarSystem: 'Talta',
    Items: items.map(([name, demand]) => ({ Name: `$${name}_name;`, Name_Localised: name[0].toUpperCase() + name.slice(1), BuyPrice: 0, SellPrice: 52_000, Stock: 0, Demand: demand })),
  });

  await withJournal(events, async (getProjects) => {
    const [project] = await getProjects();
    assert.equal(project.title, 'Trade Orders: Tritium to TRD-001');
    assert.deepEqual(project.tradeOrders, {
      orderType: 'buy', asOf: at(35), orders: [{ commodity: 'tritium', name: 'Tritium', left: 4_300, price: 52_000, isGone: false }],
    }, 'what the market wanted, less the load sold after opening it');
  }, { marketJson: marketJson([['tritium', 5_000]]) });

  await withJournal(events, async (getProjects) => {
    const [project] = await getProjects();
    assert.deepEqual(project.tradeOrders.orders.map((order) => [order.name, order.left, order.isGone]), [['Tritium', 0, true]], 'no longer listed: filled or closed');
  }, { marketJson: marketJson([['wine', 1_000]]) });
});

test('hauling: two days without a trip ends a project, and tank fills and missions are never one', async () => {
  const carrier = (index) => ptnCarrier(50 + index, 'Talta');
  const fuelRun = (index, day) => [
    ...dock(CHADWICK, 10 + index * 10, day), buy(CHADWICK, 'tritium', 700, 11 + index * 10, day), undock(CHADWICK, 12 + index * 10, day),
    ...dock(carrier(index), 15 + index * 10, day),
    event('CarrierDepositFuel', { CarrierID: carrier(index).MarketID, Amount: 700, Total: 1000 }, at(16 + index * 10, day)),
    undock(carrier(index), 17 + index * 10, day),
  ];
  await withJournal([
    // Gold to Rackham's Peak on the 1st and 2nd (one project), and again on the 6th (another).
    ...trips({ from: CHADWICK, to: RACKHAMS, type: 'gold', count: 500, tripCount: 2, day: 1 }),
    ...trips({ from: CHADWICK, to: RACKHAMS, type: 'gold', count: 500, tripCount: 2, day: 2 }),
    ...trips({ from: CHADWICK, to: RACKHAMS, type: 'gold', count: 500, tripCount: 3, day: 6 }),
    // Tritium bought and put straight into four carriers' tanks.
    ...[0, 1, 2, 3].flatMap((index) => fuelRun(index, 10)),
    // Gallite bought from a carrier, four times, for a mining mission handed in at a station.
    ...[0, 1, 2, 3].flatMap((index) => [
      ...dock(carrier(9), 10 + index * 10, 12), buy(carrier(9), 'gallite', 700, 11 + index * 10, 12), undock(carrier(9), 12 + index * 10, 12),
      ...dock(RACKHAMS, 15 + index * 10, 12),
      event('CargoDepot', { MissionID: 1, UpdateType: 'Deliver', CargoType: 'Gallite', Count: 700, EndMarketID: RACKHAMS.MarketID, ItemsDelivered: 700 * (index + 1), TotalItemsToDeliver: 2800 }, at(16 + index * 10, 12)),
      undock(RACKHAMS, 17 + index * 10, 12),
    ]),
  ], async (getProjects) => {
    const projects = await getProjects();
    assert.deepEqual(projects.map((project) => project.totals.trips).sort(), [3, 4]);
    assert.equal(projects.every((project) => project.commodities[0].commodity === 'gold'), true, 'the fuel runs and the mission cargo are no project');
  });
});

test('hauling: cargo taken to a community goal’s station while it runs is the goal’s project', async () => {
  const goalReport = (at_, contribution) => event('CommunityGoal', {
    CurrentGoals: [
      { CGID: 861, Title: 'Brewer Corporation Jump Satellite Initiative', SystemName: 'HIP 58832', MarketName: 'Rackham\'s Peak', Expiry: at(0, 20),
        IsComplete: false, PlayerContribution: contribution, PlayerPercentileBand: 25, TierReached: 'Tier 3', TopTier: { Name: 'Tier 5' } },
      // A combat goal at the same station: it counts credits, not tonnes.
      { CGID: 862, Title: 'Defend the Station', SystemName: 'HIP 58832', MarketName: 'Rackham\'s Peak', Expiry: at(0, 20),
        IsComplete: false, PlayerContribution: 5_000_000, PlayerPercentileBand: 50 },
    ],
  }, at_);
  await withJournal([
    goalReport(at(0, 3), 0),
    // Two trips, then four days later two more: one project for the goal, though apart.
    ...trips({ from: CHADWICK, to: RACKHAMS, type: 'superconductors', count: 500, tripCount: 2, day: 3 }),
    ...trips({ from: CHADWICK, to: RACKHAMS, type: 'superconductors', count: 500, tripCount: 2, day: 7 }),
    goalReport(at(0, 8), 2000),
    // After the goal ended: not for it.
    ...trips({ from: CHADWICK, to: RACKHAMS, type: 'superconductors', count: 500, tripCount: 3, day: 25 }),
  ], async (getProjects) => {
    const projects = await getProjects();
    const goalProject = projects.find((project) => project.kind === 'community_goal');
    assert.equal(goalProject.title, 'Community Goal: Brewer Corporation Jump Satellite Initiative');
    assert.equal(goalProject.totals.trips, 4);
    assert.deepEqual([goalProject.communityGoal.tierReached, goalProject.communityGoal.commanders[0].contribution], ['Tier 3', 2000]);
    assert.deepEqual([goalProject.isComplete, goalProject.isCurrent], [true, false], 'the goal is over: complete, not current');
    assert.equal(projects.filter((project) => project.kind !== 'community_goal').length, 1, 'the trips after it are a project of their own');
  });
});

test('hauling: small top-ups, too few trips, limpets and refuelling a carrier make no project', async () => {
  await withJournal([
    // Two loads only.
    ...trips({ from: CHADWICK, to: RACKHAMS, type: 'gold', count: 500, tripCount: 2 }),
    // Below a load (16 t).
    ...trips({ from: CHADWICK, to: RACKHAMS, type: 'gold', count: 4, tripCount: 5, startMinute: 100 }),
    // Limpets: the ship's own kit, never hauling.
    ...trips({ from: CHADWICK, to: RACKHAMS, type: 'drones', count: 200, tripCount: 4, startMinute: 200 }),
    // Tritium from a carrier's hold into its own tank, again and again.
    ...[0, 1, 2, 3].flatMap((index) => [
      ...dock(SUPPLY_CARRIER, 300 + index * 10),
      event('CargoTransfer', { Transfers: [{ Type: 'tritium', Count: 500, Direction: 'toship' }] }, at(301 + index * 10)),
      event('CarrierDepositFuel', { CarrierID: SUPPLY_CARRIER.MarketID, Amount: 500, Total: 1000 }, at(302 + index * 10)),
      undock(SUPPLY_CARRIER, 303 + index * 10),
    ]),
  ], async (getProjects) => {
    assert.deepEqual(await getProjects(), []);
  });
});

test('hauling: the user’s own projects take their time span, and found ones can be renamed, finished or hidden', async () => {
  await withJournal([
    ...trips({ from: SUPPLY_CARRIER, to: DEPOT, type: 'steel', count: 700, tripCount: 4, deliver: true }),
    ...trips({ from: CHADWICK, to: RACKHAMS, type: 'gold', count: 500, tripCount: 3, day: 5 }),
  ], async (getProjects, fixture) => {
    const now = new Date().toISOString();
    fixture.database.prepare('INSERT INTO hauling_projects (title, commander_id, start_at, end_at, created_at, updated_at) VALUES (?, NULL, ?, ?, ?, ?)')
      .run('Gold Run', at(0, 5), at(0, 6), now, now);
    let projects = await getProjects();
    const own = projects.find((project) => project.isManual);
    assert.equal(own.title, 'Gold Run');
    assert.equal(own.totals.trips, 3);
    assert.equal(projects.filter((project) => !project.isManual).length, 1, 'its trips aren’t found as a project too');

    const build = projects.find((project) => project.kind === 'colonisation');
    fixture.database.prepare('INSERT INTO hauling_project_overrides (project_key, title, is_hidden, is_ended, updated_at) VALUES (?, ?, 0, 1, ?)')
      .run(build.key, 'Steel for Burbank', now);
    projects = await getProjects();
    const renamed = projects.find((project) => project.key === build.key);
    assert.deepEqual([renamed.title, renamed.autoTitle, renamed.isEnded, renamed.isCurrent], ['Steel for Burbank', build.autoTitle, true, false]);

    fixture.database.prepare('UPDATE hauling_project_overrides SET is_hidden = 1, updated_at = ? WHERE project_key = ?').run(new Date(Date.now() + 1000).toISOString(), build.key);
    assert.equal((await getProjects()).some((project) => project.key === build.key), false);
    assert.equal((await getProjects('?hidden=true')).some((project) => project.key === build.key), true);

    // A rebuild keeps them: they're user data, and the found project's key stays the same.
    fixture.statsEngine.resetAllModules();
    await fixture.statsEngine.processNewEntries();
    assert.equal((await getProjects('?hidden=true')).find((project) => project.key === build.key).title, 'Steel for Burbank');
  });
});

test('hauling: the routes for the user’s choices check what they’re given and announce changes', async () => {
  const fixture = await createFixture();
  const published = [];
  const app = express();
  app.use(express.json());
  app.use('/api', createHaulingProjectRoutes(fixture.database, { publish: (topic) => published.push(topic) }));
  const server = await new Promise((resolve) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
  const send = async (method, apiPath, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api${apiPath}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  try {
    assert.equal((await send('POST', '/hauling-projects', { title: '', startAt: at(0) })).status, 400, 'a title is needed');
    assert.equal((await send('POST', '/hauling-projects', { title: 'Run', startAt: at(10), endAt: at(5) })).status, 400, 'the end comes after the start');
    const created = await send('POST', '/hauling-projects', { title: ' Run ', commanderId: null, startAt: '2026-01-01T00:00:00.000Z', endAt: null });
    assert.equal(created.status, 201);
    assert.deepEqual({ ...fixture.database.prepare('SELECT title, start_at, end_at FROM hauling_projects').get() }, { title: 'Run', start_at: at(0), end_at: null });
    assert.equal((await send('DELETE', `/hauling-projects/${created.body.id}`)).status, 200);

    const key = '3951005186:unload:2026-01-01T00:10:00Z';
    assert.equal((await send('PUT', '/hauling-project-overrides/not-a-key', { title: 'X' })).status, 400);
    assert.deepEqual((await send('PUT', `/hauling-project-overrides/${encodeURIComponent(key)}`, { isEnded: true })).body, { key, title: null, isHidden: false, isEnded: true });
    assert.deepEqual((await send('PUT', `/hauling-project-overrides/${encodeURIComponent(key)}`, { title: 'Steel' })).body, { key, title: 'Steel', isHidden: false, isEnded: true }, 'what isn’t sent stays');
    await send('PUT', `/hauling-project-overrides/${encodeURIComponent(key)}`, { title: '', isEnded: false });
    assert.equal(fixture.database.prepare('SELECT COUNT(*) AS n FROM hauling_project_overrides').get().n, 0, 'back to what EDJT found: no row');

    // A found project's times changed: the user's own project replaces it, and it's hidden.
    assert.equal((await send('POST', '/hauling-projects', { title: 'Steel', startAt: at(0), replacesKey: 'nope' })).status, 400);
    assert.equal((await send('POST', '/hauling-projects', { title: 'Steel', startAt: at(0), endAt: at(90), replacesKey: key })).status, 201);
    assert.deepEqual({ ...fixture.database.prepare('SELECT is_hidden, is_ended FROM hauling_project_overrides WHERE project_key = ?').get(key) }, { is_hidden: 1, is_ended: 0 });
    assert.deepEqual(new Set(published), new Set(['hauling']));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fixture.close();
  }
});

test('hauling: a rename stays with the project when more hauling changes its key', async () => {
  const fixture = await createFixture();
  const app = express();
  app.use(express.json());
  app.use('/api', createHaulingProjectRoutes(fixture.database, { publish() {} }));
  const server = await new Promise((resolve) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
  const put = async (key, body) => (await fetch(`http://127.0.0.1:${server.address().port}/api/hauling-project-overrides/${encodeURIComponent(key)}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })).json();
  const getProjects = async () => (await fixture.get('/api/stats/hauling/projects')).body.projects;
  try {
    // Three trips from one station to one carrier: the carrier is the end in common (a tie goes to the drop-off).
    const moneyPrinter = ptnCarrier(60, 'Junga');
    fixture.writeJournal([...sessionStart(), ...trips({ from: CHADWICK, to: moneyPrinter, type: 'tritium', count: 700, tripCount: 3 })]);
    await fixture.build();
    const [early] = await getProjects();
    assert.equal(early.hub.name, moneyPrinter.StationName);
    await put(early.key, { title: 'PTN tritium run' });

    // More trips from the station to other carriers: now the station is the end in common, a new key.
    fixture.writeJournal([...sessionStart({ at: at(0, 2) }), ...trips({ from: CHADWICK, to: (index) => ptnCarrier(61 + index, 'Junga'), type: 'tritium', count: 700, tripCount: 4, day: 2 })]);
    await fixture.build();
    const [later] = await getProjects();
    assert.equal(later.hub.name, 'Chadwick Dock');
    assert.notEqual(later.key, early.key);
    assert.equal(later.title, 'PTN tritium run', 'found again by its trips');

    // Changed again: saved under the new key, keeping the title, and the old row goes.
    await put(later.key, { isEnded: true });
    const [finished] = await getProjects();
    assert.deepEqual([finished.title, finished.isEnded], ['PTN tritium run', true]);
    assert.deepEqual(fixture.database.prepare('SELECT project_key FROM hauling_project_overrides').all().map((row) => row.project_key), [later.key]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fixture.close();
  }
});

test('hauling: construction depot names', () => {
  assert.equal(cleanStationName('Orbital Construction Site: Burbank Landing'), 'Burbank Landing');
  assert.equal(cleanStationName('Planetary Construction Site: Womack Reach'), 'Womack Reach');
  assert.equal(cleanStationName('$EXT_PANEL_ColonisationShip; Farrer Expedition'), 'Farrer Expedition');
  assert.equal(cleanStationName('$EXT_PANEL_ColonisationShip:#index=1;'), 'System Colonisation Ship');
});
