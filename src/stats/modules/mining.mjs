import { Router } from 'express';
import { normalizeItem } from '../../game-data/names.mjs';
import { VEHICLE_NAMES, getShipTypeName, isOwnShip } from '../../game-data/ships.mjs';
import { toJournalTimestamp } from '../../journals/journal-timestamp.mjs';
import { getCommodityDisplayName, getCommodityKey } from '../commodity-names.mjs';
import { defineStatModule } from '../define-stat-module.mjs';
import {
  SqlFilter, addStandardFilters, getCommanderIdFilter, getOrderByClause, getPagination, getTimeRangeFilter, runPaginatedQuery,
} from '../query-helpers.mjs';
import { getShownCargoByCommander } from './inventory.mjs';

/**
 * Mining: every session in a ring or in the Rhino SRV, every asteroid core cracked, each refined
 * tonne and how it was mined, mined cargo lost, and the game's own mining statistics.
 *
 * How it's mined (no event says; it's worked out from what happens around the tonne):
 * - Surface: refined while driving the Rhino (mev_rhino), the only SRV that mines.
 * - Core: refined from a cracked rock (AsteroidCracked). The rock's material is the motherlode of the
 *   last prospector report before the crack (MotherlodeMaterial); for a rock that wasn't prospected,
 *   whatever has been refined most since the crack. Its window, while its fragments count as core,
 *   lasts until the next crack, leaving the ring, or other mining: refining something its prospector
 *   report didn't list, prospecting once its material has stopped for PROSPECT_PAUSE_S (looking for
 *   the next rock), or anything but its material coming in after ROCK_PAUSE_S. There's no time limit
 *   otherwise: a late fragment with nothing in between is real (collectors can take a while, or the
 *   commander goes back for one).
 *   Other materials the rock listed count as core too ("other tonnes").
 * - Laser: any other asteroid tonne. Mining lasers, the Type-11's repeater and subsurface deposits
 *   all look the same in the journal.
 *
 * Sessions:
 * - A ring session starts on dropping into a ring (SupercruiseExit at a PlanetaryRing), logging in at
 *   one, or the first mining activity (a prospector or collector launched, a prospect, a crack or a
 *   refined tonne) outside a session. It ends on supercruise, a jump, docking, death or quitting.
 *   Dropping back into the same ring within RESUME_WINDOW_S carries the session on (moving to
 *   another spot in the ring).
 * - A surface session runs from launching the Rhino (or logging in in it) until it docks or is lost.
 *   Launching it again on the same body within RESUME_WINDOW_S of docking it carries the session on
 *   (unloading into the ship). Two Rhinos can be out at once, the commander walking between them:
 *   it's one session for the body, kept open until the last of them docks. Getting into one on foot
 *   (Embark) is driving it, but Embark doesn't say what kind of SRV it is, so each launch's ID and
 *   type are kept until it docks (or a relog removes it); an SRV of unknown kind (launched in a
 *   journal EDJT doesn't have, say) becomes a Rhino when something's refined in it, as only the
 *   Rhino mines. Either kind of session carries
 *   on after a relog too: logging back in, in the same
 *   ring or the Rhino on the same body, within RESUME_WINDOW_S of quitting (or of the last activity
 *   before the game closed without saying so).
 * - Sessions without mining activity aren't kept: rings are visited for other reasons. A ring
 *   session only shows (live or listed) from its first mining activity; a Rhino drive from its
 *   launch, as only the Rhino mines, but it's still dropped at its end if nothing was refined.
 * - A quiet gap (no mining activity) counts as session time up to IDLE_GAP_S; only the rest of it
 *   is away, left out of the session's active time (its rates). The journal can't tell searching,
 *   placing rigs or driving with a full hold from being away from the keyboard, so a long gap keeps
 *   what real play rarely goes past, and there's no cliff (a slightly longer gap never counts less).
 *   A core cycle with a gap past IDLE_GAP_S isn't counted, but what the session did before and after
 *   counts. A session cut short by the game closing without a Shutdown ends at its last activity.
 *
 * The core cycle of a rock: from the end of the previous rock (its last core tonne) or dropping into
 * the ring, until the crack. "Finding" is up to the prospector report that found the motherlode,
 * "cracking" from there to the crack. A rock without a known start (the session began on logging
 * in, or at the first activity) or with an idle gap in its cycle has no cycle.
 *
 * Lost cargo: mined cargo destroyed with the ship (Died) or the SRV (SRVDestroyed), ejected
 * (EjectCargo, which is also how a pirate's demand is met), or left behind in a Rhino the game
 * removed (sent back to the ship at a relog, or left out on leaving the body): seen when its bay
 * next launches, as a launch always starts empty.
 * The mined tonnes aboard are tallied (refined, less what's sold, delivered, moved to a carrier or
 * ejected, and never more than a full cargo list says is there), and only those count, so bought
 * cargo of the same kind doesn't. A loss belongs to the session it happened in, or the last one
 * with tonnes.
 *
 * Profits: the game's Mining_Profits statistic, from the Statistics event at each login. Individual
 * sales don't say whether cargo was mined. For a period, it's the rise between the last snapshot
 * before the period and the last one in it.
 */
// Searching for a core by eye can go 20 minutes or more without a prospector, and placing the
// Rhino's rigs took 13-29; of the user's quiet gaps past 30 minutes, most ran to an hour or more.
export const IDLE_GAP_S = 30 * 60;
/** The part of a quiet gap that counts as away. */
const awaySeconds = (gapSeconds) => Math.max(0, Math.round(gapSeconds - IDLE_GAP_S));
export const RESUME_WINDOW_S = 10 * 60;
// Session ends that can carry on within RESUME_WINDOW_S (a relog is a quit or a crash, then a login).
const RESUMABLE_END_REASONS = new Set(['supercruise', 'srv_docked', 'quit', 'crash']);
export const ROCK_PAUSE_S = 5 * 60;
// A rock's fragments refine about every 10 seconds while they're coming in (95% within 34 s).
export const PROSPECT_PAUSE_S = 2 * 60;
const RHINO = 'mev_rhino';
// The Rhino's hold (tonnes) and fuel tank (tonnes): no journal event or Status.json gives either,
// and every Rhino is the same. The game lists the tank as 0.8 t, but a full one reads about 0.6 t
// in Status.json (0.597 t just after a synthesis refuel, shown as 98% aboard the ship).
const RHINO_CARGO_CAPACITY = 72;
const RHINO_FUEL_CAPACITY = 0.6;
const SESSION_STATE_KEY = 'session';
const LAST_PLACE_STATE_KEY = 'lastPlace';
const SHIP_STATE_KEY = 'ship';
const PLACE_STATE_KEY = 'place';
const IN_RHINO_STATE_KEY = 'inRhino';
// The SRVs out now, by ID ({ type, body, hull }), and the one being driven (its ID, or null).
const SRVS_STATE_KEY = 'srvs';
const DRIVEN_SRV_STATE_KEY = 'drivenSrv';
const LAST_SRV_STATE_KEY = 'lastSrv';
// The Rhinos out as last written to mining_status (JSON), to skip writes that change nothing.
const PUBLISHED_SRVS_STATE_KEY = 'publishedSrvs';
// When the Rhino being driven was destroyed; a Died this soon after is the same death.
const SRV_LOST_AT_STATE_KEY = 'srvLostAt';
const SRV_DEATH_WINDOW_S = 5;
const MINED_STATE_KEY = 'mined';
const LAST_SESSION_STATE_KEY = 'lastSessionId';
const SESSION_END_REASONS = {
  SupercruiseEntry: 'supercruise', FSDJump: 'jump', CarrierJump: 'jump', Docked: 'docked', Died: 'died', Shutdown: 'quit',
};
const METHODS = ['core', 'laser', 'surface'];

const secondsBetween = (earlier, later) => (Date.parse(later) - Date.parse(earlier)) / 1000;

export default defineStatModule({
  name: 'mining',
  title: 'Mining',
  description: 'Mining sessions, cracked cores, tonnes by method and commodity, lost cargo and mining profits.',
  version: 15,
  dependsOn: ['inventory'],
  events: [
    'LoadGame', 'Loadout', 'Location', 'FSDJump', 'CarrierJump', 'SupercruiseEntry', 'SupercruiseExit', 'Docked', 'Died',
    'Shutdown', 'Music', 'Touchdown', 'ApproachBody', 'ProspectedAsteroid', 'AsteroidCracked', 'MiningRefined', 'LaunchDrone',
    'LaunchSRV', 'DockSRV', 'Embark', 'Disembark', 'SRVDestroyed', 'HullDamage', 'Cargo', 'MarketSell', 'EjectCargo', 'CargoTransfer', 'MissionCompleted', 'Statistics',
  ],
  ownedObjects: [
    { type: 'table', name: 'mining_sessions' },
    { type: 'table', name: 'mining_rocks' },
    { type: 'table', name: 'mining_refined' },
    { type: 'table', name: 'mining_losses' },
    { type: 'table', name: 'mining_statistics' },
    { type: 'table', name: 'mining_status' },
  ],
  schemaSql: `
    CREATE TABLE IF NOT EXISTS mining_sessions (
      id                INTEGER PRIMARY KEY,
      commander_id      INTEGER NOT NULL REFERENCES commanders(id),
      kind              TEXT NOT NULL,      -- ring | surface
      started_at        TEXT NOT NULL,
      ended_at          TEXT,               -- NULL while under way (or the journal ends mid-session)
      last_activity_at  TEXT NOT NULL,
      end_reason        TEXT,               -- supercruise | jump | docked | died | quit | crash | srv_docked | srv_lost
      idle_seconds      INTEGER NOT NULL DEFAULT 0,  -- away: each quiet gap's time past IDLE_GAP_S
      star_system       TEXT,
      body              TEXT,               -- the ring, or the body the Rhino drove on
      ship_type         TEXT,               -- mev_rhino for a surface session
      ship_name         TEXT,
      tonnes            INTEGER NOT NULL DEFAULT 0,
      core_tonnes       INTEGER NOT NULL DEFAULT 0,
      laser_tonnes      INTEGER NOT NULL DEFAULT 0,
      surface_tonnes    INTEGER NOT NULL DEFAULT 0,
      cores             INTEGER NOT NULL DEFAULT 0,
      prospects         INTEGER NOT NULL DEFAULT 0,  -- prospector reports
      prospectors       INTEGER NOT NULL DEFAULT 0,  -- limpets launched
      collectors        INTEGER NOT NULL DEFAULT 0,
      lost_tonnes       INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_mining_sessions_commander ON mining_sessions(commander_id, started_at);

    CREATE TABLE IF NOT EXISTS mining_rocks (
      id                INTEGER PRIMARY KEY,
      commander_id      INTEGER NOT NULL REFERENCES commanders(id),
      session_id        INTEGER NOT NULL,   -- mining_sessions.id
      cracked_at        TEXT NOT NULL,
      star_system       TEXT,
      ring              TEXT,
      material          TEXT,               -- commodity key; NULL until something's refined from an unprospected rock
      material_name     TEXT,
      is_prospected     INTEGER NOT NULL DEFAULT 0,
      content           TEXT,               -- High | Medium | Low, from the prospector report
      tonnes            INTEGER NOT NULL DEFAULT 0,  -- of its core material
      other_tonnes      INTEGER NOT NULL DEFAULT 0,  -- of other materials it listed
      last_core_at      TEXT,               -- its last core-material tonne
      collectors        INTEGER NOT NULL DEFAULT 0,
      is_done           INTEGER NOT NULL DEFAULT 0,  -- its fragments stopped counting (see refineFromRock): the live panel lets it go
      is_first_in_ring  INTEGER,            -- NULL when the cycle's start isn't known
      cycle_seconds     INTEGER,            -- see the module notes; NULL when unknown
      find_seconds      INTEGER,
      crack_seconds     INTEGER,
      prospects_to_find INTEGER,            -- prospector reports in its cycle, up to the one that found it
      ship_type         TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_mining_rocks_commander ON mining_rocks(commander_id, cracked_at);
    CREATE INDEX IF NOT EXISTS idx_mining_rocks_session ON mining_rocks(session_id);

    CREATE TABLE IF NOT EXISTS mining_refined (
      id            INTEGER PRIMARY KEY,
      commander_id  INTEGER NOT NULL REFERENCES commanders(id),
      session_id    INTEGER NOT NULL,
      rock_id       INTEGER,                -- the cracked rock it came from (core tonnes)
      timestamp     TEXT NOT NULL,
      commodity     TEXT NOT NULL,          -- commodity key
      name          TEXT NOT NULL,
      method        TEXT NOT NULL           -- core | laser | surface
    );
    CREATE INDEX IF NOT EXISTS idx_mining_refined_commander ON mining_refined(commander_id, timestamp);
    CREATE INDEX IF NOT EXISTS idx_mining_refined_session ON mining_refined(session_id);

    CREATE TABLE IF NOT EXISTS mining_losses (
      id            INTEGER PRIMARY KEY,
      commander_id  INTEGER NOT NULL REFERENCES commanders(id),
      session_id    INTEGER,
      timestamp     TEXT NOT NULL,
      kind          TEXT NOT NULL,          -- destroyed | ejected | left_behind (a Rhino the game removed)
      vessel        TEXT NOT NULL,          -- ship | srv
      commodity     TEXT NOT NULL,
      name          TEXT NOT NULL,
      tonnes        INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mining_losses_commander ON mining_losses(commander_id, timestamp);

    CREATE TABLE IF NOT EXISTS mining_statistics (
      commander_id         INTEGER NOT NULL REFERENCES commanders(id),
      timestamp            TEXT NOT NULL,
      profits              INTEGER,
      quantity_mined       INTEGER,
      materials_collected  INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_mining_statistics ON mining_statistics(commander_id, timestamp);

    CREATE TABLE IF NOT EXISTS mining_status (
      commander_id    INTEGER PRIMARY KEY REFERENCES commanders(id),
      cargo_capacity  INTEGER,              -- the ship's, from Loadout
      last_prospect   TEXT,                 -- JSON: the latest prospector report
      -- A session that can still carry on (left its ring, or the Rhino docked), and until when.
      paused_session_id INTEGER,
      paused_until    TEXT,
      -- The hull of the Rhino being driven as last logged since its launch (HullDamage, only at
      -- some levels), and when.
      srv_hull        REAL,
      srv_hull_at     TEXT,
      -- JSON: the Rhinos out, [{ number, cargo, isCurrent }] (see publishSrvs).
      srvs            TEXT
    );
  `,

  createProcessor(database) {
    const insertSession = database.prepare(`
      INSERT INTO mining_sessions (commander_id, kind, started_at, last_activity_at, star_system, body, ship_type, ship_name)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const updateSession = database.prepare(`
      UPDATE mining_sessions SET last_activity_at = :lastActivityAt, idle_seconds = :idleSeconds, body = COALESCE(body, :body),
        tonnes = :tonnes, core_tonnes = :core, laser_tonnes = :laser, surface_tonnes = :surface, cores = :cores,
        prospects = :prospects, prospectors = :prospectors, collectors = :collectors
      WHERE id = :id
    `);
    const closeSessionRow = database.prepare('UPDATE mining_sessions SET ended_at = ?, end_reason = ?, idle_seconds = ? WHERE id = ?');
    const reopenSessionRow = database.prepare('UPDATE mining_sessions SET ended_at = NULL, end_reason = NULL WHERE id = ?');
    const deleteSession = database.prepare('DELETE FROM mining_sessions WHERE id = ?');
    const addSessionLoss = database.prepare('UPDATE mining_sessions SET lost_tonnes = lost_tonnes + ? WHERE id = ?');
    const sessionExists = database.prepare('SELECT 1 FROM mining_sessions WHERE id = ?');
    const insertRock = database.prepare(`
      INSERT INTO mining_rocks (commander_id, session_id, cracked_at, star_system, ring, material, material_name, is_prospected, content,
        is_first_in_ring, cycle_seconds, find_seconds, crack_seconds, prospects_to_find, ship_type)
      VALUES (:commanderId, :sessionId, :crackedAt, :system, :ring, :material, :materialName, :isProspected, :content,
        :isFirstInRing, :cycleSeconds, :findSeconds, :crackSeconds, :prospectsToFind, :shipType)
    `);
    const updateRock = database.prepare(`
      UPDATE mining_rocks SET material = :material, material_name = :materialName, tonnes = :tonnes, other_tonnes = :otherTonnes,
        last_core_at = :lastCoreAt, collectors = :collectors, is_done = :isDone
      WHERE id = :id
    `);
    const insertRefined = database.prepare(`
      INSERT INTO mining_refined (commander_id, session_id, rock_id, timestamp, commodity, name, method) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const insertLoss = database.prepare(`
      INSERT INTO mining_losses (commander_id, session_id, timestamp, kind, vessel, commodity, name, tonnes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const selectLastStatistics = database.prepare('SELECT profits, quantity_mined, materials_collected FROM mining_statistics WHERE commander_id = ? ORDER BY timestamp DESC LIMIT 1');
    const insertStatistics = database.prepare('INSERT INTO mining_statistics (commander_id, timestamp, profits, quantity_mined, materials_collected) VALUES (?, ?, ?, ?, ?)');
    const upsertCapacity = database.prepare(`
      INSERT INTO mining_status (commander_id, cargo_capacity) VALUES (?, ?)
      ON CONFLICT (commander_id) DO UPDATE SET cargo_capacity = excluded.cargo_capacity
    `);
    const upsertProspect = database.prepare(`
      INSERT INTO mining_status (commander_id, last_prospect) VALUES (?, ?)
      ON CONFLICT (commander_id) DO UPDATE SET last_prospect = excluded.last_prospect
    `);
    const upsertSrvHull = database.prepare(`
      INSERT INTO mining_status (commander_id, srv_hull, srv_hull_at) VALUES (?, ?, ?)
      ON CONFLICT (commander_id) DO UPDATE SET srv_hull = excluded.srv_hull, srv_hull_at = excluded.srv_hull_at
    `);
    const upsertSrvs = database.prepare(`
      INSERT INTO mining_status (commander_id, srvs) VALUES (?, ?)
      ON CONFLICT (commander_id) DO UPDATE SET srvs = excluded.srvs
    `);
    const upsertPaused = database.prepare(`
      INSERT INTO mining_status (commander_id, paused_session_id, paused_until) VALUES (?, ?, ?)
      ON CONFLICT (commander_id) DO UPDATE SET paused_session_id = excluded.paused_session_id, paused_until = excluded.paused_until
    `);

    return ({ commanderId, event, timestamp, data }, moduleState) => {
      const ship = () => moduleState.get(SHIP_STATE_KEY) ?? {};
      const place = () => moduleState.get(PLACE_STATE_KEY) ?? {};
      const setPlace = (changes) => moduleState.set(PLACE_STATE_KEY, { ...place(), ...changes });
      const isInRhino = () => Boolean(moduleState.get(IN_RHINO_STATE_KEY));
      const getSession = () => moduleState.get(SESSION_STATE_KEY) ?? null;
      // Where a session can carry on from (see RESUME_WINDOW_S), also kept for the live panel,
      // which shows the session paused until then.
      const setLastPlace = (lastPlace) => {
        const previous = moduleState.get(LAST_PLACE_STATE_KEY);
        moduleState.set(LAST_PLACE_STATE_KEY, lastPlace);
        const sessionId = lastPlace?.session?.id ?? null;
        if (sessionId === null && !previous?.session) return;
        const until = sessionId === null ? null : toJournalTimestamp(Date.parse(lastPlace.leftAt) + RESUME_WINDOW_S * 1000);
        upsertPaused.run(commanderId, sessionId, until);
      };
      /**
       * Carries on the session left at this place within RESUME_WINDOW_S, if there is one (its row
       * reopened). The time between counts as a quiet gap, like any other, at the next activity.
       */
      const resumeSession = ({ kind, system, body }) => {
        const lastPlace = moduleState.get(LAST_PLACE_STATE_KEY);
        setLastPlace(null);
        const session = lastPlace?.session;
        if (!session || session.kind !== kind || lastPlace.system !== system || lastPlace.body !== body
          || secondsBetween(lastPlace.leftAt, timestamp) > RESUME_WINDOW_S || !sessionExists.get(session.id)) return false;
        reopenSessionRow.run(session.id);
        moduleState.set(SESSION_STATE_KEY, session);
        return true;
      };
      const saveSession = (session) => {
        moduleState.set(SESSION_STATE_KEY, session);
        if (!session || session.id === null) return;
        updateSession.run({
          id: session.id, lastActivityAt: session.lastActivityAt, idleSeconds: session.idleSeconds, body: session.body ?? null,
          tonnes: session.tonnes, core: session.core, laser: session.laser, surface: session.surface, cores: session.cores,
          prospects: session.prospects, prospectors: session.prospectors, collectors: session.collectors,
        });
      };
      const saveRock = (rock) => updateRock.run({
        id: rock.id, material: rock.material, materialName: rock.materialName, tonnes: rock.tonnes, otherTonnes: rock.otherTonnes,
        lastCoreAt: rock.lastCoreAt, collectors: rock.collectors,
        // Prospecting after its fragments stopped is looking for the next rock: done for the live
        // panel now, though refineFromRock only acts on it at the next tonne.
        isDone: rock.isDone || rock.hasProspectedAfterPause ? 1 : 0,
      });

      const beginSession = ({ kind, isStartKnown, body = null }) => {
        const shipType = kind === 'surface' ? RHINO : ship().type ?? null;
        const shipName = kind === 'surface' ? null : ship().name ?? null;
        const system = place().system ?? null;
        // No row yet (id null): dropping into a ring for something else, or logging in in the Rhino,
        // isn't a session until there's mining activity in it (see markActivity).
        const session = {
          id: null, kind, startedAt: timestamp, lastActivityAt: timestamp, idleSeconds: 0, system, body, shipType, shipName,
          tonnes: 0, core: 0, laser: 0, surface: 0, cores: 0, prospects: 0, prospectors: 0, collectors: 0,
          // The core cycle under way: where it started (null when unknown), whether it had an idle
          // gap, the prospector reports in it and the last one that found a motherlode.
          searchStartAt: isStartKnown ? timestamp : null, hasRock: false, isSearchIdle: false, searchProspects: 0, motherlode: null,
          rock: null,
        };
        moduleState.set(SESSION_STATE_KEY, session);
        return session;
      };

      /** The open session, or a new one started by mining activity outside a session. */
      const ensureSession = (body = null) => getSession() ?? beginSession({ kind: isInRhino() ? 'surface' : 'ring', isStartKnown: false, body });

      /** Mining activity now: away time since the last activity is noted. */
      const markActivity = (session) => {
        if (session.id === null) {
          const { lastInsertRowid } = insertSession.run(commanderId, session.kind, session.startedAt, session.lastActivityAt,
            session.system, session.body, session.shipType ?? null, session.shipName ?? null);
          session.id = Number(lastInsertRowid);
          // The state holds a copy: without this, a session begun and marked straight away (a Rhino
          // launch) would lose its row id, and its row would never be closed or dropped.
          moduleState.set(SESSION_STATE_KEY, session);
        }
        const gap = secondsBetween(session.lastActivityAt, timestamp);
        if (gap > IDLE_GAP_S) {
          session.idleSeconds += awaySeconds(gap);
          session.isSearchIdle = true;
        }
        if (gap > 0) session.lastActivityAt = timestamp;
      };

      const endSession = (endedAt, reason) => {
        // Ends that can carry on keep the last place (a login with no session open mustn't clear a quit's).
        if (!RESUMABLE_END_REASONS.has(reason)) setLastPlace(null);
        const session = getSession();
        if (!session) return;
        if (session.rock) saveRock(session.rock);
        moduleState.set(SESSION_STATE_KEY, null);
        const hasActivity = session.tonnes > 0 || session.cores > 0 || session.prospects > 0;
        // The game closed without saying so: the session ended at its last activity.
        const endTime = reason === 'crash' ? session.lastActivityAt : endedAt;
        // Somewhere it can carry on from: leaving a ring, docking the Rhino (to unload, say), or
        // quitting (a relog).
        if ((reason === 'supercruise' && session.kind === 'ring') || (reason === 'srv_docked' && session.kind === 'surface')
          || reason === 'quit' || reason === 'crash') {
          setLastPlace({
            system: session.system, body: session.body, leftAt: endTime,
            session: hasActivity ? { ...session, rock: null, motherlode: null } : null,
          });
        }
        if (!hasActivity) {
          // Only limpets launched, say.
          if (session.id !== null) deleteSession.run(session.id);
          return;
        }
        const trailingGap = secondsBetween(session.lastActivityAt, endTime);
        const idleSeconds = session.idleSeconds + awaySeconds(trailingGap);
        closeSessionRow.run(endTime, reason, idleSeconds, session.id);
        if (session.tonnes > 0) moduleState.set(LAST_SESSION_STATE_KEY, session.id);
      };

      // Mined cargo aboard, for telling losses from bought cargo: by commodity key, in the ship and in
      // each SRV (by ID: two Rhinos can be out at once).
      const mined = () => moduleState.get(MINED_STATE_KEY) ?? { ship: {}, srvs: {} };
      /**
       * A hold in the tally: the ship's, or an SRV's. Without an ID, the SRV driven, or else the last
       * one driven (transfers to and from it don't say which).
       */
      const holdOf = (holds, vessel, srvId = moduleState.get(LAST_SRV_STATE_KEY) ?? null) => {
        if (vessel === 'ship') return holds.ship;
        holds.srvs ??= {};
        holds.srvs[srvId] ??= {};
        return holds.srvs[srvId];
      };
      const takeMined = (hold, key, count) => {
        const taken = Math.max(0, Math.min(count, hold[key] ?? 0));
        if (taken > 0) hold[key] -= taken;
        if (!(hold[key] > 0)) delete hold[key];
        return taken;
      };
      const recordLoss = (kind, vessel, key, name, tonnes) => {
        if (!(tonnes > 0)) return;
        // The open session if it mined anything (a session begun by logging back in isn't where the
        // cargo came from), else the last one that did.
        const openSession = getSession();
        const sessionId = openSession?.tonnes > 0 ? openSession.id : moduleState.get(LAST_SESSION_STATE_KEY) ?? openSession?.id ?? null;
        const knownSessionId = sessionId && sessionExists.get(sessionId) ? sessionId : null;
        insertLoss.run(commanderId, knownSessionId, timestamp, kind, vessel, key, name, tonnes);
        if (knownSessionId) addSessionLoss.run(tonnes, knownSessionId);
      };
      /** Everything mined in these holds, destroyed. */
      const loseHolds = (holds, vessel, lostHolds) => {
        for (const hold of lostHolds) {
          for (const [key, tonnes] of Object.entries(hold)) recordLoss('destroyed', vessel, key, holds.names?.[key] ?? key, tonnes);
        }
      };

      const srvs = () => moduleState.get(SRVS_STATE_KEY) ?? {};
      /**
       * The Rhinos out, for the live panel: numbered in launch order (the game names them only by bay
       * ID), with the cargo the game last listed for each, and which one is driven or was last.
       * Written only when it changes: Cargo comes with every refined tonne.
       */
      const publishSrvs = () => {
        const lastSrvId = moduleState.get(LAST_SRV_STATE_KEY) ?? null;
        const rhinos = Object.entries(srvs())
          .filter(([, srv]) => srv.type === RHINO && srv.number)
          .map(([id, srv]) => ({ number: srv.number, cargo: srv.cargo ?? null, isCurrent: String(lastSrvId) === id, isUnconfirmed: Boolean(srv.isUnconfirmed) }))
          .sort((first, second) => first.number - second.number);
        const published = JSON.stringify(rhinos);
        if (published === moduleState.get(PUBLISHED_SRVS_STATE_KEY)) return;
        moduleState.set(PUBLISHED_SRVS_STATE_KEY, published);
        upsertSrvs.run(commanderId, published);
      };
      const saveSrvs = (value) => {
        moduleState.set(SRVS_STATE_KEY, value);
        publishSrvs();
      };
      const setSrv = (id, changes) => saveSrvs({ ...srvs(), [id]: { ...srvs()[id], ...changes } });
      const forgetSrv = (id) => {
        const { [id]: forgotten, ...others } = srvs();
        saveSrvs(others);
      };
      // A Rhino's number keeps while it's out, so labels don't swap when another docks; a launch takes
      // the lowest number free (launch order, until one docks and its number comes free).
      const nextRhinoNumber = () => {
        const taken = new Set(Object.values(srvs()).filter((srv) => srv.type === RHINO).map((srv) => srv.number));
        let number = 1;
        while (taken.has(number)) number += 1;
        return number;
      };
      /** Mined cargo in this SRV's tally that the game took away with it (it isn't out any more). */
      const loseLeftBehind = (holds, srvId) => {
        const hold = holds.srvs?.[srvId];
        if (!hold) return;
        for (const [key, tonnes] of Object.entries(hold)) recordLoss('left_behind', 'srv', key, holds.names?.[key] ?? key, tonnes);
        delete holds.srvs[srvId];
      };
      /** Out of any SRV: in the ship, on foot or in a taxi (or in this other SRV, which isn't a Rhino). */
      const leaveRhino = (drivenId = null) => {
        moduleState.set(IN_RHINO_STATE_KEY, false);
        moduleState.set(DRIVEN_SRV_STATE_KEY, drivenId);
        if (drivenId !== null) moduleState.set(LAST_SRV_STATE_KEY, drivenId);
        publishSrvs();
      };
      /**
       * Driving this Rhino now: the surface session on this body carries on (another Rhino's, or
       * this one's before it docked), or one begins. Its own hull shows.
       */
      const enterRhino = (id) => {
        moduleState.set(IN_RHINO_STATE_KEY, true);
        moduleState.set(DRIVEN_SRV_STATE_KEY, id);
        moduleState.set(LAST_SRV_STATE_KEY, id);
        publishSrvs();
        const hull = srvs()[id]?.hull ?? null;
        upsertSrvHull.run(commanderId, hull?.health ?? null, hull?.at ?? null);
        const system = place().system ?? null;
        const body = place().body ?? null;
        const session = getSession();
        if (session?.kind === 'surface' && session.system === system && session.body === body) return;
        endSession(timestamp, 'supercruise');
        // Only the Rhino mines, so driving it is mining: on the live panel from now (its fuel and
        // hull matter while placing rigs, before the first tonne). Dropped at its end if nothing was
        // refined.
        if (resumeSession({ kind: 'surface', system, body })) return;
        // A new drive: Rhinos still listed from an earlier one (never seen to dock) aren't part of
        // it, and this one is #1.
        saveSrvs({ [id]: { ...srvs()[id], number: 1 } });
        markActivity(beginSession({ kind: 'surface', isStartKnown: true, body }));
      };

      switch (event) {
        case 'LoadGame': {
          // A session still open at login was cut short by the game closing without a Shutdown.
          endSession(timestamp, 'crash');
          const shipType = normalizeItem(data.Ship);
          if (isOwnShip(data.Ship, data.ShipID)) moduleState.set(SHIP_STATE_KEY, { type: shipType, name: data.ShipName ?? null });
          // A relog with two Rhinos out sometimes sends one back to the ship, its cargo lost, and no
          // event says so (in game, 2026-12-20: a relog in one Rhino lost the other six times out of
          // six, a relog on foot kept both twice and lost one another time). So every Rhino but the
          // one logged in to is unconfirmed until it's driven again; one that went counts as left
          // behind when its bay next launches, as a launch always starts empty. Logging in in an SRV
          // gives its ID (as ShipID).
          const unconfirmed = Object.fromEntries(Object.entries(srvs()).map(([id, srv]) => [id, { ...srv, isUnconfirmed: true }]));
          if (shipType === RHINO) {
            unconfirmed[data.ShipID] = { ...unconfirmed[data.ShipID], type: RHINO, number: unconfirmed[data.ShipID]?.number ?? nextRhinoNumber(), isUnconfirmed: false };
          }
          saveSrvs(unconfirmed);
          leaveRhino();
          // In the Rhino: a relog carries the drive on; otherwise listed (and on the live panel)
          // straight away, as a launch is. In a ring, Location (next) carries it on.
          if (shipType === RHINO) enterRhino(data.ShipID);
          return;
        }

        case 'Loadout':
          if (data.Ship && isOwnShip(data.Ship, data.ShipID)) {
            moduleState.set(SHIP_STATE_KEY, { type: normalizeItem(data.Ship), name: data.ShipName ?? null });
            if (Number.isFinite(data.CargoCapacity)) upsertCapacity.run(commanderId, data.CargoCapacity);
          }
          return;

        case 'Location':
          setPlace({ system: data.StarSystem ?? place().system ?? null, body: data.Body ?? null });
          if (getSession() || isInRhino()) return;
          if (data.BodyType !== 'PlanetaryRing') {
            // Logged in somewhere else: nothing to carry on (nor to show as paused). On foot (or in
            // the ship) by the Rhino's body, getting back into it carries the drive on.
            const lastPlace = moduleState.get(LAST_PLACE_STATE_KEY);
            const isByRhinoDrive = lastPlace?.session?.kind === 'surface' && lastPlace.system === place().system && lastPlace.body === (data.Body ?? null);
            if (!isByRhinoDrive) setLastPlace(null);
          } else if (!resumeSession({ kind: 'ring', system: place().system ?? null, body: data.Body ?? null })) {
            beginSession({ kind: 'ring', isStartKnown: false, body: data.Body ?? null });
          }
          return;

        case 'Touchdown':
        case 'ApproachBody':
          if (data.Body) setPlace({ body: data.Body });
          return;

        case 'SupercruiseExit': {
          setPlace({ system: data.StarSystem ?? place().system ?? null, body: data.Body ?? null });
          endSession(timestamp, 'supercruise');
          if (data.BodyType !== 'PlanetaryRing') return;
          // Moving to another spot in the same ring: the session carries on.
          if (!resumeSession({ kind: 'ring', system: place().system ?? null, body: data.Body ?? null })) {
            beginSession({ kind: 'ring', isStartKnown: true, body: data.Body ?? null });
          }
          return;
        }

        case 'Music':
          if (data.MusicTrack === 'MainMenu') endSession(timestamp, 'quit');
          return;

        case 'LaunchSRV': {
          const type = normalizeItem(data.SRVType);
          // A new drive, its hull not logged yet: docking the Rhino repairs it (checked in game; no
          // event says so).
          // Every launch starts empty (checked in game), even of a Rhino that never docked (left behind
          // on leaving the body, say): what its tally still held went with it.
          const holds = mined();
          loseLeftBehind(holds, data.ID);
          moduleState.set(MINED_STATE_KEY, holds);
          forgetSrv(data.ID);
          setSrv(data.ID, { type, number: type === RHINO ? nextRhinoNumber() : null, cargo: null, body: place().body ?? null, hull: null });
          if (type !== RHINO) {
            leaveRhino(data.ID);
            return;
          }
          // Back out after docking the Rhino on the same body (to unload, say), or a second Rhino
          // out: the session carries on.
          enterRhino(data.ID);
          return;
        }

        case 'Embark':
        case 'Disembark': {
          // Getting into an SRV on foot: Embark says which, by ID, not what kind it is. Getting into
          // one confirms it's still out after a relog.
          if (event === 'Embark' && data.SRV && srvs()[data.ID]?.isUnconfirmed) setSrv(data.ID, { isUnconfirmed: false });
          if (event === 'Disembark' || !data.SRV) {
            leaveRhino();
          } else if (srvs()[data.ID]?.type === RHINO) {
            enterRhino(data.ID);
          } else {
            leaveRhino(data.ID ?? null);
          }
          return;
        }

        case 'DockSRV': {
          forgetSrv(data.ID);
          // The last Rhino out on this body: the drive is over (another still out is the same one).
          // One unconfirmed since a relog may be gone, so it doesn't keep the drive open: getting
          // back into it soon after carries the drive on anyway.
          const isAnotherRhinoOut = Object.values(srvs()).some((srv) => srv.type === RHINO && !srv.isUnconfirmed && srv.body === (place().body ?? null));
          if (isInRhino() && !isAnotherRhinoOut) endSession(timestamp, 'srv_docked');
          // Its cargo goes into the ship's hold.
          const holds = mined();
          const srvId = data.ID ?? moduleState.get(LAST_SRV_STATE_KEY) ?? null;
          for (const [key, tonnes] of Object.entries(holdOf(holds, 'srv', srvId))) holds.ship[key] = (holds.ship[key] ?? 0) + tonnes;
          delete holds.srvs[srvId];
          moduleState.set(MINED_STATE_KEY, holds);
          leaveRhino();
          return;
        }

        case 'HullDamage':
          // The Rhino's own hull: logged while driving it, by the player (not a fighter or the ship).
          if (isInRhino() && data.PlayerPilot !== false && !data.Fighter && Number.isFinite(data.Health)) {
            const drivenId = moduleState.get(DRIVEN_SRV_STATE_KEY);
            if (drivenId !== null && drivenId !== undefined) setSrv(drivenId, { hull: { health: data.Health, at: timestamp } });
            upsertSrvHull.run(commanderId, data.Health, timestamp);
          }
          return;

        case 'SRVDestroyed': {
          // Only its own hold: another Rhino out keeps what's in it.
          const holds = mined();
          const srvId = data.ID ?? moduleState.get(LAST_SRV_STATE_KEY) ?? null;
          loseHolds(holds, 'srv', [holdOf(holds, 'srv', srvId)]);
          delete holds.srvs[srvId];
          moduleState.set(MINED_STATE_KEY, holds);
          forgetSrv(data.ID);
          if (isInRhino()) {
            endSession(timestamp, 'srv_lost');
            moduleState.set(SRV_LOST_AT_STATE_KEY, timestamp);
          }
          leaveRhino();
          return;
        }

        case 'Died': {
          // Killed in the Rhino (SRVDestroyed, then Died): the commander rejoins at the ship, cargo
          // and all (checked in game), so only the Rhino's hold, already counted, is lost.
          const srvLostAt = moduleState.get(SRV_LOST_AT_STATE_KEY);
          if (srvLostAt && secondsBetween(srvLostAt, timestamp) <= SRV_DEATH_WINDOW_S) return;
          const holds = mined();
          loseHolds(holds, 'ship', [holds.ship]);
          loseHolds(holds, 'srv', Object.values(holds.srvs ?? {}));
          moduleState.set(MINED_STATE_KEY, { ...holds, ship: {}, srvs: {} });
          endSession(timestamp, 'died');
          saveSrvs({});
          leaveRhino();
          return;
        }

        case 'ProspectedAsteroid': {
          const session = ensureSession();
          markActivity(session);
          session.prospects += 1;
          session.searchProspects += 1;
          // Prospecting once the rock's material has stopped coming in is looking for the next rock.
          const { rock } = session;
          if (rock && !rock.isDone && !rock.hasProspectedAfterPause && secondsBetween(rock.lastCoreAt ?? rock.crackedAt, timestamp) >= PROSPECT_PAUSE_S) {
            rock.hasProspectedAfterPause = true;
            saveRock(rock);
          }
          const materials = (data.Materials ?? []).map((material) => ({
            key: getCommodityKey(material.Name),
            name: getCommodityDisplayName(material.Name_Localised, material.Name),
            proportion: material.Proportion ?? null,
          }));
          if (data.MotherlodeMaterial) {
            session.motherlode = {
              at: timestamp, key: getCommodityKey(data.MotherlodeMaterial),
              name: getCommodityDisplayName(data.MotherlodeMaterial_Localised, data.MotherlodeMaterial),
              content: data.Content_Localised?.replace(/^Material Content:\s*/i, '') ?? null,
              materials: materials.map((material) => material.key), prospects: session.searchProspects,
            };
          }
          saveSession(session);
          upsertProspect.run(commanderId, JSON.stringify({
            at: timestamp,
            motherlode: data.MotherlodeMaterial ? getCommodityDisplayName(data.MotherlodeMaterial_Localised, data.MotherlodeMaterial) : null,
            content: data.Content_Localised?.replace(/^Material Content:\s*/i, '') ?? null,
            remaining: data.Remaining ?? null,
            materials: materials.slice(0, 4),
          }));
          return;
        }

        case 'AsteroidCracked': {
          const session = ensureSession(data.Body ?? null);
          markActivity(session);
          if (session.rock) saveRock(session.rock);
          if (!session.body && data.Body) session.body = data.Body;
          const { motherlode, searchStartAt } = session;
          const hasCycle = searchStartAt !== null && !session.isSearchIdle;
          const cycleSeconds = hasCycle ? Math.max(0, Math.round(secondsBetween(searchStartAt, timestamp))) : null;
          const findSeconds = hasCycle && motherlode ? Math.max(0, Math.round(secondsBetween(searchStartAt, motherlode.at))) : null;
          const crackSeconds = hasCycle && motherlode ? Math.round(secondsBetween(motherlode.at, timestamp)) : null;
          const { lastInsertRowid } = insertRock.run({
            commanderId, sessionId: session.id, crackedAt: timestamp, system: session.system, ring: data.Body ?? session.body ?? null,
            material: motherlode?.key ?? null, materialName: motherlode?.name ?? null, isProspected: motherlode ? 1 : 0,
            content: motherlode?.content ?? null,
            isFirstInRing: searchStartAt === null ? null : session.hasRock ? 0 : 1,
            cycleSeconds, findSeconds, crackSeconds, prospectsToFind: hasCycle && motherlode ? motherlode.prospects : null,
            shipType: ship().type ?? null,
          });
          session.rock = {
            id: Number(lastInsertRowid), crackedAt: timestamp, material: motherlode?.key ?? null, materialName: motherlode?.name ?? null,
            materials: motherlode?.materials ?? null, counts: {}, names: {}, tonnes: 0, otherTonnes: 0, lastCoreAt: null, collectors: 0,
            isDone: false,
          };
          session.cores += 1;
          session.hasRock = true;
          // The next cycle starts when this rock's fragments stop coming in; until then, from the crack.
          session.searchStartAt = timestamp;
          session.isSearchIdle = false;
          session.searchProspects = 0;
          session.motherlode = null;
          saveSession(session);
          return;
        }

        case 'LaunchDrone': {
          if (data.Type !== 'Prospector' && data.Type !== 'Collection') return;
          const session = ensureSession();
          markActivity(session);
          if (data.Type === 'Prospector') session.prospectors += 1;
          else {
            session.collectors += 1;
            if (session.rock && !session.rock.isDone) {
              session.rock.collectors += 1;
              saveRock(session.rock);
            }
          }
          saveSession(session);
          return;
        }

        case 'MiningRefined': {
          const key = getCommodityKey(data.Type);
          const name = getCommodityDisplayName(data.Type_Localised, key);
          // Refining in an SRV of unknown kind (out before a relog, say): only the Rhino mines.
          const drivenId = moduleState.get(DRIVEN_SRV_STATE_KEY);
          if (!isInRhino() && drivenId !== null && drivenId !== undefined && !srvs()[drivenId]) {
            setSrv(drivenId, { type: RHINO, number: nextRhinoNumber(), body: place().body ?? null, hull: null });
            enterRhino(drivenId);
          }
          const session = ensureSession();
          markActivity(session);
          const wasRockDone = session.rock?.isDone;
          const method = isInRhino() ? 'surface' : refineFromRock(session.rock, key, name, timestamp);
          // Saved when this tonne counted for it, or closed it.
          if (method === 'core' || (session.rock && session.rock.isDone !== wasRockDone)) saveRock(session.rock);
          if (method === 'core') {
            // The next rock's cycle starts once this one's fragments stop: its last core tonne. An idle
            // gap before that isn't part of the next cycle.
            if (session.rock.lastCoreAt === timestamp) {
              session.searchStartAt = timestamp;
              session.isSearchIdle = false;
            }
          }
          insertRefined.run(commanderId, session.id, method === 'core' ? session.rock.id : null, timestamp, key, name, method);
          session.tonnes += 1;
          session[method] += 1;
          saveSession(session);
          const holds = mined();
          const hold = holdOf(holds, isInRhino() ? 'srv' : 'ship');
          // A Rhino holds 72 t whatever's refined: 15 tonnes refined after a list of 59 t, and its
          // hold then read 72.
          const srvTonnes = isInRhino() ? Object.values(hold).reduce((sum, tonnes) => sum + tonnes, 0) : 0;
          if (!isInRhino() || srvTonnes < RHINO_CARGO_CAPACITY) hold[key] = (hold[key] ?? 0) + 1;
          holds.names = { ...holds.names, [key]: name };
          moduleState.set(MINED_STATE_KEY, holds);
          return;
        }

        case 'MarketSell':
        case 'MissionCompleted': {
          // Sold, or handed in for a mission (a mining mission's delivery, say).
          const key = getCommodityKey(event === 'MarketSell' ? data.Type : data.Commodity);
          if (!key || !(data.Count > 0)) return;
          const holds = mined();
          takeMined(holds.ship, key, data.Count);
          moduleState.set(MINED_STATE_KEY, holds);
          return;
        }

        case 'CargoTransfer': {
          const holds = mined();
          const srvHold = holdOf(holds, 'srv');
          for (const transfer of data.Transfers ?? []) {
            const key = getCommodityKey(transfer.Type);
            if (transfer.Direction === 'tocarrier') takeMined(holds.ship, key, transfer.Count);
            else if (transfer.Direction === 'tosrv') srvHold[key] = (srvHold[key] ?? 0) + takeMined(holds.ship, key, transfer.Count);
            else if (transfer.Direction === 'toship') holds.ship[key] = (holds.ship[key] ?? 0) + takeMined(srvHold, key, transfer.Count);
          }
          moduleState.set(MINED_STATE_KEY, holds);
          return;
        }

        case 'EjectCargo': {
          const key = getCommodityKey(data.Type);
          if (key === 'drones') return;
          const holds = mined();
          const vessel = isInRhino() ? 'srv' : 'ship';
          const lost = takeMined(holdOf(holds, vessel), key, data.Count ?? 1);
          moduleState.set(MINED_STATE_KEY, holds);
          recordLoss('ejected', vessel, key, getCommodityDisplayName(data.Type_Localised, key), lost);
          return;
        }

        case 'Cargo': {
          // An SRV's count is the one being driven (or just left): kept for the panel's list.
          const lastSrvId = moduleState.get(LAST_SRV_STATE_KEY) ?? null;
          if (data.Vessel === 'SRV' && Number.isFinite(data.Count) && srvs()[lastSrvId]) setSrv(lastSrvId, { cargo: data.Count });
          // A full list: mined cargo can't be more than what's there (some leaves without an event).
          if (!Array.isArray(data.Inventory)) return;
          const holds = mined();
          // An SRV's list is the one being driven (or just left).
          const hold = holdOf(holds, data.Vessel === 'SRV' ? 'srv' : 'ship');
          const aboard = {};
          for (const item of data.Inventory) aboard[getCommodityKey(item.Name)] = (aboard[getCommodityKey(item.Name)] ?? 0) + (item.Count ?? 0);
          for (const key of Object.keys(hold)) {
            hold[key] = Math.min(hold[key], aboard[key] ?? 0);
            if (!(hold[key] > 0)) delete hold[key];
          }
          moduleState.set(MINED_STATE_KEY, holds);
          return;
        }

        case 'Statistics': {
          const mining = data.Mining;
          if (!mining) return;
          const last = selectLastStatistics.get(commanderId);
          const profits = mining.Mining_Profits ?? null;
          const quantity = mining.Quantity_Mined ?? null;
          const materials = mining.Materials_Collected ?? null;
          if (last && last.profits === profits && last.quantity_mined === quantity && last.materials_collected === materials) return;
          insertStatistics.run(commanderId, timestamp, profits, quantity, materials);
          return;
        }
      }

      if (SESSION_END_REASONS[event]) {
        if (data.StarSystem) setPlace({ system: data.StarSystem, body: null });
        endSession(timestamp, SESSION_END_REASONS[event]);
        // Any SRV left out on leaving the body isn't coming back (its cargo counts as left behind at
        // its bay's next launch).
        if (SESSION_END_REASONS[event] === 'jump' || SESSION_END_REASONS[event] === 'supercruise') saveSrvs({});
      }
    };
  },

  createRouter(database) {
    const router = Router();
    const activeSeconds = "MAX(0, unixepoch(COALESCE(mining_sessions.ended_at, mining_sessions.last_activity_at)) - unixepoch(mining_sessions.started_at) - mining_sessions.idle_seconds)";
    const sessionFilterFor = (query, { searchColumns = [] } = {}) => addStandardFilters(new SqlFilter(), query, {
      commanderColumn: 'mining_sessions.commander_id', timestampColumn: 'mining_sessions.started_at', searchColumns,
    });
    const rockFilterFor = (query) => {
      const sqlFilter = addStandardFilters(new SqlFilter(), query, {
        commanderColumn: 'mining_rocks.commander_id', timestampColumn: 'mining_rocks.cracked_at',
        searchColumns: ['mining_rocks.ring', 'mining_rocks.star_system', 'mining_rocks.material_name'],
      });
      if (query.session) sqlFilter.add('mining_rocks.session_id = ?', Number(query.session));
      if (query.material) sqlFilter.add('mining_rocks.material = ?', String(query.material));
      if (query.ring) sqlFilter.add('mining_rocks.ring = ?', String(query.ring));
      return sqlFilter;
    };
    const refinedFilterFor = (query) => {
      const sqlFilter = addStandardFilters(new SqlFilter(), query, { commanderColumn: 'commander_id', timestampColumn: 'timestamp' });
      if (METHODS.includes(query.method)) sqlFilter.add('method = ?', query.method);
      return sqlFilter;
    };

    // GET /api/stats/mining/summary?commander=&period=|from=&to=
    router.get('/summary', (request, response) => {
      const refinedFilter = refinedFilterFor(request.query);
      const tonnes = database.prepare(`
        SELECT COUNT(*) AS total, SUM(method = 'core') AS core, SUM(method = 'laser') AS laser, SUM(method = 'surface') AS surface
        FROM mining_refined ${refinedFilter.whereClause}
      `).get(...refinedFilter.parameters);
      const sessionFilter = sessionFilterFor(request.query);
      const sessions = database.prepare(`
        SELECT COUNT(*) AS sessions, COALESCE(SUM(${activeSeconds}), 0) AS activeSeconds FROM mining_sessions ${sessionFilter.whereClause}
      `).get(...sessionFilter.parameters);
      const rockFilter = rockFilterFor({ ...request.query, session: '', material: '', ring: '' });
      const rocks = database.prepare(`SELECT * FROM mining_rocks ${rockFilter.whereClause}`).all(...rockFilter.parameters);
      const lossFilter = addStandardFilters(new SqlFilter(), request.query, { commanderColumn: 'commander_id', timestampColumn: 'timestamp' });
      const losses = database.prepare(`
        SELECT timestamp, kind, vessel, name, tonnes FROM mining_losses ${lossFilter.whereClause} ORDER BY timestamp DESC
      `).all(...lossFilter.parameters);
      response.json({
        tonnes: { total: tonnes.total, core: tonnes.core ?? 0, laser: tonnes.laser ?? 0, surface: tonnes.surface ?? 0 },
        sessions,
        cores: describeRocks(rocks),
        losses: {
          tonnes: losses.reduce((total, loss) => total + loss.tonnes, 0),
          destroyed: losses.filter((loss) => loss.kind === 'destroyed').reduce((total, loss) => total + loss.tonnes, 0),
          ejected: losses.filter((loss) => loss.kind === 'ejected').reduce((total, loss) => total + loss.tonnes, 0),
          leftBehind: losses.filter((loss) => loss.kind === 'left_behind').reduce((total, loss) => total + loss.tonnes, 0),
          count: losses.length,
          recent: losses.slice(0, 10),
        },
        profits: getProfits(database, request.query),
      });
    });

    // GET /api/stats/mining/timeline?commander=&period=|from=&to=&utcOffset=
    // Tonnes per day, week (from Monday) or month by method, chosen from the span covered.
    router.get('/timeline', (request, response) => {
      const offsetModifier = getOffsetModifier(request.query.utcOffset);
      const refinedFilter = refinedFilterFor(request.query);
      const span = database.prepare(`SELECT MIN(timestamp) AS firstAt, MAX(timestamp) AS lastAt FROM mining_refined ${refinedFilter.whereClause}`).get(...refinedFilter.parameters);
      const { fromTimestamp } = getTimeRangeFilter(request.query);
      const spanDays = span.firstAt ? (Date.parse(span.lastAt) - Date.parse(fromTimestamp ?? span.firstAt)) / 86_400_000 : 0;
      const bucket = spanDays <= 92 ? 'day' : spanDays <= 2 * 366 ? 'week' : 'month';
      const bucketExpression = {
        day: `date(timestamp, '${offsetModifier}')`,
        week: `date(timestamp, '${offsetModifier}', '-6 days', 'weekday 1')`,
        month: `strftime('%Y-%m', timestamp, '${offsetModifier}')`,
      }[bucket];
      const rows = database.prepare(`
        SELECT ${bucketExpression} AS period, SUM(method = 'core') AS core, SUM(method = 'laser') AS laser, SUM(method = 'surface') AS surface
        FROM mining_refined ${refinedFilter.whereClause} GROUP BY period ORDER BY period
      `).all(...refinedFilter.parameters);
      response.json({ bucket, periods: fillPeriods(rows, bucket) });
    });

    // GET /api/stats/mining/filters?commander=&period=|from=&to=
    // The choices for the session and core filters, with how many of each, in the time range.
    router.get('/filters', (request, response) => {
      const sessionFilter = sessionFilterFor(request.query);
      const sessionChoices = (column) => database.prepare(`
        SELECT ${column} AS value, COUNT(*) AS count FROM mining_sessions ${sessionFilter.whereClause}
        ${sessionFilter.whereClause ? 'AND' : 'WHERE'} ${column} IS NOT NULL GROUP BY ${column}
      `).all(...sessionFilter.parameters);
      const sessionMaterials = database.prepare(`
        SELECT mining_refined.commodity AS value, MAX(mining_refined.name) AS label, COUNT(DISTINCT mining_sessions.id) AS count
        FROM mining_sessions JOIN mining_refined ON mining_refined.session_id = mining_sessions.id
        ${sessionFilter.whereClause} GROUP BY mining_refined.commodity
      `).all(...sessionFilter.parameters);
      const rockFilter = rockFilterFor({ ...request.query, material: '', ring: '', session: '' });
      const rockChoices = (column, labelColumn = column) => database.prepare(`
        SELECT ${column} AS value, MAX(${labelColumn}) AS label, COUNT(*) AS count FROM mining_rocks ${rockFilter.whereClause}
        ${rockFilter.whereClause ? 'AND' : 'WHERE'} ${column} IS NOT NULL GROUP BY ${column}
      `).all(...rockFilter.parameters);
      const byLabel = (first, second) => String(first.label).localeCompare(String(second.label));
      const methodFilter = sessionFilterFor(request.query);
      const methodCounts = database.prepare(`
        SELECT SUM(core_tonnes > 0) AS core, SUM(laser_tonnes > 0) AS laser, SUM(surface_tonnes > 0) AS surface FROM mining_sessions ${methodFilter.whereClause}
      `).get(...methodFilter.parameters);
      response.json({
        sessions: {
          systems: sessionChoices('star_system').map((choice) => ({ ...choice, label: choice.value })).sort(byLabel),
          rings: sessionChoices('body').map((choice) => ({ ...choice, label: choice.value })).sort(byLabel),
          ships: sessionChoices('ship_type').map((choice) => ({ ...choice, label: getVehicleName(choice.value) })).sort(byLabel),
          materials: sessionMaterials.sort(byLabel),
          // Labelled by the dashboard.
          methods: METHODS.filter((method) => methodCounts[method] > 0).map((method) => ({ value: method, label: method, count: methodCounts[method] })),
        },
        cores: {
          materials: rockChoices('material', 'material_name').sort(byLabel),
          rings: rockChoices('ring').sort(byLabel),
        },
      });
    });

    const sessionColumns = `
      mining_sessions.id, mining_sessions.commander_id, commanders.name AS commander_name, mining_sessions.kind, mining_sessions.started_at,
      COALESCE(mining_sessions.ended_at, mining_sessions.last_activity_at) AS ended_at, mining_sessions.ended_at IS NULL AS is_open,
      mining_sessions.last_activity_at, mining_sessions.end_reason, mining_sessions.idle_seconds, mining_sessions.star_system,
      mining_sessions.body, mining_sessions.ship_type, mining_sessions.ship_name, mining_sessions.tonnes, mining_sessions.core_tonnes,
      mining_sessions.laser_tonnes, mining_sessions.surface_tonnes, mining_sessions.cores, mining_sessions.prospects,
      mining_sessions.prospectors, mining_sessions.collectors, mining_sessions.lost_tonnes, ${activeSeconds} AS active_seconds,
      CASE WHEN ${activeSeconds} > 0 THEN tonnes * 3600.0 / (${activeSeconds}) END AS tonnes_per_hour
    `;

    // GET /api/stats/mining/sessions?commander=&period=&search=&system=&ring=&ship=&method=&material=&sort=&order=&limit=&offset=
    router.get('/sessions', (request, response) => {
      const sqlFilter = sessionFilterFor(request.query, { searchColumns: ['mining_sessions.star_system', 'mining_sessions.body', 'mining_sessions.ship_type', 'mining_sessions.ship_name'] });
      if (request.query.system) sqlFilter.add('mining_sessions.star_system = ?', String(request.query.system));
      if (request.query.ring) sqlFilter.add('mining_sessions.body = ?', String(request.query.ring));
      if (request.query.ship) sqlFilter.add('mining_sessions.ship_type = ?', String(request.query.ship));
      if (METHODS.includes(request.query.method)) sqlFilter.add(`mining_sessions.${request.query.method}_tonnes > 0`);
      if (request.query.material) {
        sqlFilter.add('EXISTS (SELECT 1 FROM mining_refined WHERE mining_refined.session_id = mining_sessions.id AND mining_refined.commodity = ?)', String(request.query.material));
      }
      const result = runPaginatedQuery(database, {
        selectSql: `SELECT ${sessionColumns} FROM mining_sessions JOIN commanders ON commanders.id = mining_sessions.commander_id`,
        sqlFilter,
        orderByClause: `${getOrderByClause(request.query, {
          started_at: 'mining_sessions.started_at', duration: 'active_seconds', tonnes: 'tonnes', tonnes_per_hour: 'tonnes_per_hour',
          cores: 'cores', lost: 'lost_tonnes', where:'mining_sessions.body IS NULL, mining_sessions.body COLLATE NOCASE',
        }, 'started_at')}, mining_sessions.started_at DESC`,
        pagination: getPagination(request.query),
        countFromSql: 'FROM mining_sessions',
      });
      response.json({ ...result, rows: describeSessions(database, result.rows) });
    });

    // GET /api/stats/mining/cores?commander=&period=&search=&session=&material=&ring=&sort=&order=&limit=&offset=
    router.get('/cores', (request, response) => {
      const sqlFilter = rockFilterFor(request.query);
      const result = runPaginatedQuery(database, {
        selectSql: `
          SELECT mining_rocks.*, commanders.name AS commander_name,
            CASE WHEN last_core_at IS NOT NULL THEN unixepoch(last_core_at) - unixepoch(cracked_at) END AS collecting_seconds
          FROM mining_rocks JOIN commanders ON commanders.id = mining_rocks.commander_id
        `,
        sqlFilter,
        orderByClause: `${getOrderByClause(request.query, {
          cracked_at: 'cracked_at', tonnes: 'tonnes', other_tonnes: 'other_tonnes', collecting: 'collecting_seconds',
          cycle: 'cycle_seconds IS NULL, cycle_seconds', collectors: 'collectors', material: 'material_name IS NULL, material_name COLLATE NOCASE',
          ring: 'ring IS NULL, ring COLLATE NOCASE',
        }, 'cracked_at')}, mining_rocks.id DESC`,
        pagination: getPagination(request.query),
        countFromSql: 'FROM mining_rocks',
      });
      response.json({ ...result, rows: result.rows.map((rock) => ({ ...rock, is_prospected: Boolean(rock.is_prospected), ship_type_name: rock.ship_type ? getShipTypeName(rock.ship_type) : null })) });
    });

    // GET /api/stats/mining/cores/summary?commander=&period=&session=&material=&ring=
    // The core cycle and yield over the cores that match, and yield by core material.
    router.get('/cores/summary', (request, response) => {
      const sqlFilter = rockFilterFor(request.query);
      response.json(describeRocks(database.prepare(`SELECT * FROM mining_rocks ${sqlFilter.whereClause}`).all(...sqlFilter.parameters)));
    });

    // GET /api/stats/mining/commodities?commander=&period=&method=
    // Tonnes of each commodity by method.
    router.get('/commodities', (request, response) => {
      const refinedFilter = refinedFilterFor(request.query);
      const rows = database.prepare(`
        SELECT commodity, MAX(name) AS name, COUNT(*) AS total,
          SUM(method = 'core') AS core, SUM(method = 'laser') AS laser, SUM(method = 'surface') AS surface,
          COUNT(DISTINCT session_id) AS sessions, MAX(timestamp) AS lastAt
        FROM mining_refined ${refinedFilter.whereClause} GROUP BY commodity ORDER BY total DESC, name
      `).all(...refinedFilter.parameters);
      response.json({ commodities: rows });
    });

    // GET /api/stats/mining/status?commander=
    // Each commander's current or latest mining session, for the live panel: its figures, the rock
    // being collected, the hold and limpets, and the latest prospector report. session.pausedUntil
    // is set while a session that left its ring, docked the Rhino or quit to the menu can still carry
    // on, and the game is running (after a Shutdown the journal isn't active, so a relog that restarts
    // the game shows nothing until the login, though it still carries the session on).
    router.get('/status', async (request, response) => {
      const commanderId = getCommanderIdFilter(request.query);
      const latestSessions = database.prepare(`
        SELECT ${sessionColumns},
          EXISTS (SELECT 1 FROM journal_files WHERE journal_files.commander_id = mining_sessions.commander_id AND journal_files.is_active = 1) AS is_journal_active,
          mining_status.cargo_capacity, mining_status.last_prospect, mining_status.paused_session_id, mining_status.paused_until,
          mining_status.srv_hull, mining_status.srv_hull_at, mining_status.srvs
        FROM mining_sessions JOIN commanders ON commanders.id = mining_sessions.commander_id
        LEFT JOIN mining_status ON mining_status.commander_id = mining_sessions.commander_id
        WHERE mining_sessions.id IN (SELECT MAX(id) FROM mining_sessions GROUP BY commander_id) AND (? IS NULL OR mining_sessions.commander_id = ?)
      `).all(commanderId, commanderId);
      const cargoByCommander = await getShownCargoByCommander(database, commanderId);
      const selectSessionRocks = database.prepare('SELECT * FROM mining_rocks WHERE session_id = ? ORDER BY cracked_at');
      const selectCycles = database.prepare('SELECT cycle_seconds FROM mining_rocks WHERE commander_id = ? AND cycle_seconds IS NOT NULL');
      const selectTop = database.prepare('SELECT MAX(name) AS name, COUNT(*) AS tonnes FROM mining_refined WHERE session_id = ? GROUP BY commodity ORDER BY tonnes DESC LIMIT 1');
      const commanders = latestSessions.map((row) => {
        const [session] = describeSessions(database, [row]);
        const rocks = selectSessionRocks.all(row.id);
        const lastRock = session.is_open ? rocks.at(-1) ?? null : null;
        // Only while its fragments still count: once it's done, you're looking for the next one.
        const openRock = lastRock && !lastRock.is_done ? lastRock : null;
        // The report that found the rock cracked since says what the rock already does: left out
        // until the next prospect.
        const lastProspect = row.last_prospect ? JSON.parse(row.last_prospect) : null;
        const isProspectOfLastRock = lastProspect && lastRock && lastProspect.at <= lastRock.cracked_at;
        const cargo = cargoByCommander.get(row.commander_id) ?? null;
        const limpets = cargo ? (cargo.inventory.find((item) => item.key === 'drones')?.count ?? 0) : null;
        const isSurface = session.kind === 'surface';
        // In the Rhino, its own hold: what's refined goes there until it docks with the ship.
        const hold = !cargo ? null
          : isSurface ? { count: cargo.srv.count, capacity: RHINO_CARGO_CAPACITY, isExact: cargo.srv.isExact }
          : { count: cargo.count, capacity: row.cargo_capacity ?? null, isExact: cargo.isExact };
        // Left its ring or docked the Rhino, and can still carry on: shown paused until then.
        const isPaused = !session.is_open && Boolean(row.is_journal_active) && row.paused_session_id === row.id
          && Date.parse(row.paused_until) > Date.now();
        return {
          commanderId: row.commander_id,
          commanderName: row.commander_name,
          session: { ...session, isActive: session.is_open && Boolean(row.is_journal_active), pausedUntil: isPaused ? row.paused_until : null },
          rock: openRock && {
            material: openRock.material_name, tonnes: openRock.tonnes, otherTonnes: openRock.other_tonnes, crackedAt: openRock.cracked_at, lastCoreAt: openRock.last_core_at,
            // The report that found it, shown with the rock in place of lastProspect.
            prospect: isProspectOfLastRock ? lastProspect : null,
          },
          cores: describeRocks(rocks),
          usualCycleSeconds: median(selectCycles.all(row.commander_id).map((rock) => rock.cycle_seconds)),
          topCommodity: selectTop.get(row.id) ?? null,
          hold,
          limpets: isSurface ? null : limpets,
          // The live fuel comes from Status.json (GET /api/ship-status); this is the tank it's out of.
          srvFuelCapacity: isSurface ? RHINO_FUEL_CAPACITY : null,
          // How much of the quiet gap under way counts, so the live clock stops there.
          idleGapSeconds: IDLE_GAP_S,
          // The Rhino's hull as last logged on this drive: the game logs it only at some levels, so
          // the panel only warns when it's low rather than showing it.
          srvHull: isSurface && row.srv_hull_at ? { health: row.srv_hull, at: row.srv_hull_at } : null,
          // The Rhinos out, numbered in launch order, each with its cargo as last listed.
          rhinos: isSurface && row.srvs ? JSON.parse(row.srvs) : [],
          lastProspect: isProspectOfLastRock ? null : lastProspect,
        };
      });
      response.json({ commanders });
    });

    return router;
  },
});

/**
 * How a refined tonne was mined, given the rock being collected (changed in place): core while the
 * rock's window is open, laser otherwise. See the module notes for when the window closes.
 */
function refineFromRock(rock, key, name, timestamp) {
  if (!rock || rock.isDone) return 'laser';
  // A late fragment of the rock's material with nothing in between still counts. Prospecting once it
  // has paused, or something else coming in after a long pause, is mining elsewhere.
  const isAfterPause = secondsBetween(rock.lastCoreAt ?? rock.crackedAt, timestamp) >= ROCK_PAUSE_S;
  if (rock.hasProspectedAfterPause || (isAfterPause && key !== rock.material)) {
    rock.isDone = true;
    return 'laser';
  }
  if (rock.materials === null) {
    // Not prospected: its material is whatever's come in most.
    rock.counts[key] = (rock.counts[key] ?? 0) + 1;
    rock.names[key] = name;
    const [leader] = Object.entries(rock.counts).sort((first, second) => second[1] - first[1]);
    rock.material = leader[0];
    rock.materialName = rock.names[leader[0]];
    rock.tonnes = leader[1];
    rock.otherTonnes = Object.values(rock.counts).reduce((total, count) => total + count, 0) - leader[1];
    if (key === rock.material) rock.lastCoreAt = timestamp;
    return 'core';
  }
  if (key === rock.material) {
    rock.tonnes += 1;
    rock.lastCoreAt = timestamp;
    return 'core';
  }
  if (rock.materials.includes(key)) {
    rock.otherTonnes += 1;
    return 'core';
  }
  // Something this rock didn't have: mining elsewhere, so the rock is done.
  rock.isDone = true;
  return 'laser';
}

/** Sessions as the API returns them, with their top commodities and median core cycle. */
function describeSessions(database, rows) {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const placeholders = ids.map(() => '?').join(', ');
  const commodities = database.prepare(`
    SELECT session_id, MAX(name) AS name, COUNT(*) AS tonnes FROM mining_refined WHERE session_id IN (${placeholders})
    GROUP BY session_id, commodity ORDER BY tonnes DESC, name
  `).all(...ids);
  const cycles = database.prepare(`SELECT session_id, cycle_seconds FROM mining_rocks WHERE session_id IN (${placeholders}) AND cycle_seconds IS NOT NULL`).all(...ids);
  return rows.map((row) => ({
    ...row,
    is_open: Boolean(row.is_open),
    ship_name: row.ship_name || null,
    ship_type_name: getVehicleName(row.ship_type),
    commodities: commodities.filter((commodity) => commodity.session_id === row.id).map(({ name, tonnes }) => ({ name, tonnes })),
    core_cycle_seconds: median(cycles.filter((cycle) => cycle.session_id === row.id).map((cycle) => cycle.cycle_seconds)),
  }));
}

/** A ship's display name, or the SRV's ("SRV Rhino"). */
function getVehicleName(shipType) {
  if (!shipType) return null;
  return VEHICLE_NAMES[normalizeItem(shipType)] ?? getShipTypeName(shipType);
}

/** The core cycle and yield figures over some cracked rocks, with yield by core material. */
function describeRocks(rocks) {
  const timed = rocks.filter((rock) => rock.cycle_seconds !== null);
  const yielding = rocks.filter((rock) => rock.tonnes > 0);
  const known = (values) => values.filter((value) => value !== null && value !== undefined);
  const prospects = known(timed.map((rock) => rock.prospects_to_find));
  const best = yielding.reduce((top, rock) => (rock.tonnes > (top?.tonnes ?? 0) ? rock : top), null);
  const byMaterial = new Map();
  for (const rock of yielding) {
    const material = byMaterial.get(rock.material) ?? { material: rock.material, name: rock.material_name, cores: 0, tonnes: 0, best: 0 };
    material.cores += 1;
    material.tonnes += rock.tonnes;
    material.best = Math.max(material.best, rock.tonnes);
    byMaterial.set(rock.material, material);
  }
  const cycles = timed.map((rock) => rock.cycle_seconds);
  return {
    count: rocks.length,
    prospected: rocks.filter((rock) => rock.is_prospected).length,
    cycle: {
      count: timed.length,
      median: median(cycles),
      slowestQuarter: timed.length >= 4 ? quantile(cycles, 0.75) : null,
      longest: cycles.length ? Math.max(...cycles) : null,
      finding: median(known(timed.map((rock) => rock.find_seconds))),
      cracking: median(known(timed.map((rock) => rock.crack_seconds))),
      prospects: median(prospects),
      averageProspects: prospects.length ? prospects.reduce((total, count) => total + count, 0) / prospects.length : null,
      firstInRing: median(timed.filter((rock) => rock.is_first_in_ring === 1).map((rock) => rock.cycle_seconds)),
      later: median(timed.filter((rock) => rock.is_first_in_ring === 0).map((rock) => rock.cycle_seconds)),
    },
    yield: {
      average: yielding.length ? yielding.reduce((total, rock) => total + rock.tonnes, 0) / yielding.length : null,
      best: best && { tonnes: best.tonnes, material: best.material_name, crackedAt: best.cracked_at },
      collectingSeconds: median(yielding.filter((rock) => rock.last_core_at).map((rock) => secondsBetween(rock.cracked_at, rock.last_core_at))),
      collectors: yielding.length ? yielding.reduce((total, rock) => total + rock.collectors, 0) / yielding.length : null,
      otherTonnes: rocks.reduce((total, rock) => total + rock.other_tonnes, 0),
    },
    byMaterial: [...byMaterial.values()]
      .map((material) => ({ ...material, average: material.tonnes / material.cores }))
      .sort((first, second) => second.cores - first.cores || String(first.name).localeCompare(String(second.name))),
  };
}

/**
 * Mining profits from the game's statistics: for each commander, the latest snapshot in the range
 * less the latest one before it (all of it without a start). Statistics come at login, so a period
 * counts profits up to the last login in it.
 */
function getProfits(database, query) {
  const { fromTimestamp, toTimestamp } = getTimeRangeFilter(query);
  const commanderId = getCommanderIdFilter(query);
  const commanderIds = database.prepare('SELECT DISTINCT commander_id FROM mining_statistics WHERE ? IS NULL OR commander_id = ?').all(commanderId, commanderId).map((row) => row.commander_id);
  const latestBefore = database.prepare('SELECT profits FROM mining_statistics WHERE commander_id = ? AND timestamp < ? ORDER BY timestamp DESC LIMIT 1');
  const latestUpTo = database.prepare('SELECT profits FROM mining_statistics WHERE commander_id = ? AND (? IS NULL OR timestamp <= ?) ORDER BY timestamp DESC LIMIT 1');
  let total = 0;
  let hasAny = false;
  for (const id of commanderIds) {
    const end = latestUpTo.get(id, toTimestamp, toTimestamp)?.profits;
    if (end === undefined || end === null) continue;
    const start = fromTimestamp ? latestBefore.get(id, fromTimestamp)?.profits ?? 0 : 0;
    total += Math.max(0, end - start);
    hasAny = true;
  }
  return hasAny ? total : null;
}

function median(values) {
  return values.length ? quantile(values, 0.5) : null;
}

function quantile(values, share) {
  const sorted = [...values].sort((first, second) => first - second);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
}

/** A whole-minute SQLite date modifier for the viewer's UTC offset (?utcOffset=<minutes east of UTC>). */
function getOffsetModifier(utcOffset) {
  const minutes = Number.parseInt(utcOffset, 10);
  const clamped = Number.isFinite(minutes) ? Math.max(-14 * 60, Math.min(14 * 60, minutes)) : 0;
  return `${clamped >= 0 ? '+' : ''}${clamped} minutes`;
}

/** The periods between the first and last with tonnes, including the empty ones, so gaps show. */
function fillPeriods(rows, bucket) {
  if (rows.length === 0) return [];
  const byPeriod = new Map(rows.map((row) => [row.period, row]));
  const periods = [];
  const cursor = new Date(`${rows[0].period}${bucket === 'month' ? '-01' : ''}T00:00:00Z`);
  const last = rows.at(-1).period;
  for (let guard = 0; guard < 5000; guard++) {
    const period = bucket === 'month' ? cursor.toISOString().slice(0, 7) : cursor.toISOString().slice(0, 10);
    if (period > last) break;
    periods.push(byPeriod.get(period) ?? { period, core: 0, laser: 0, surface: 0 });
    if (bucket === 'month') cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    else cursor.setUTCDate(cursor.getUTCDate() + (bucket === 'week' ? 7 : 1));
  }
  return periods;
}
