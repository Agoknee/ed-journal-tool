/**
 * Registry of stat modules. To add a stat, create a module with defineStatModule() and add it here;
 * it will build itself from the stored journal entries on next launch. To remove one, delete it from
 * this list and its tables are dropped on next launch.
 *
 * Modules run in this order, so list dependencies (e.g. "markets") first.
 */
import bgsModule from './modules/bgs.mjs';
import carriersModule from './modules/carriers.mjs';
import chatModule from './modules/chat.mjs';
import combatHistoryModule from './modules/combat-history.mjs';
import combatModule from './modules/combat.mjs';
import commandersModule from './modules/commanders.mjs';
import commoditiesModule from './modules/commodities.mjs';
import creditsModule from './modules/credits.mjs';
import engineersModule from './modules/engineers.mjs';
import fleetModule from './modules/fleet.mjs';
import fuelDepositsModule from './modules/fuel-deposits.mjs';
import haulingModule from './modules/hauling.mjs';
import inventoryModule from './modules/inventory.mjs';
import marketsModule from './modules/markets.mjs';
import miningModule from './modules/mining.mjs';
import missionsModule from './modules/missions.mjs';
import reputationModule from './modules/reputation.mjs';
import travelModule from './modules/travel.mjs';

export const statModules = [
  marketsModule,
  travelModule,
  carriersModule,
  commoditiesModule,
  fuelDepositsModule,
  haulingModule,
  chatModule,
  bgsModule,
  missionsModule,
  combatModule,
  combatHistoryModule,
  fleetModule,
  inventoryModule,
  miningModule,
  engineersModule,
  reputationModule,
  creditsModule,
  commandersModule,
];
