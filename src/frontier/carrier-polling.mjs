import { getEntryCodec } from '../database/entry-compression.mjs';
import { readLatestFrontierCopyTimes, recordFrontierSnapshot, recordFrontierSquadron } from '../journals/carrier-snapshots.mjs';
import { toJournalTimestamp } from '../journals/journal-timestamp.mjs';
import { logger } from '../logger.mjs';
import { FrontierError } from './frontier-auth.mjs';

/**
 * Keeps carrier snapshots (journals/carrier-snapshots.mjs) up to date from Frontier's API, for the
 * commanders it's on for. Every answer to /market, /fleetcarrier or /squadron is saved, the
 * explorer's too; this also asks for them:
 *
 * - /fleetcarrier, for each fleet carrier a commander owns, every 2 hours from its last copy.
 *   Frontier makes a copy when asked after the last one ran out and serves it unchanged for an hour
 *   (asking again doesn't extend it, and nothing done in the game renews it; tested 2026-12-21), so
 *   asking within the hour only gets the same copy back. Every 2 hours rather than every hour leaves
 *   half the time free for Refresh (refreshCarrier) to get a new copy straight away: asking hourly
 *   would keep a copy in use nearly all the time. A refresh's copy counts as the last one. Asked
 *   whether or not the commander is playing: other players trade on a carrier's orders while its
 *   owner is away.
 * - /squadron, for each commander in a squadron (by the journal, or linked to its carrier), every
 *   2 hours from when Frontier last described it or its carrier: the squadron (the Commanders
 *   page), and its carrier's orders, hold, and details, as /fleetcarrier's. It's live (each ask is
 *   a new copy), so Refresh can ask any time. One ask covers every member: a squadron asked for
 *   through one commander isn't asked again through another.
 * - /market, which answers live (tested 2026-12-21/22, logged in or out) for the station the
 *   commander last docked at: when they dock at a carrier, and when they set an order or trade
 *   while their last docking was at a carrier. Only docking is needed, not opening the market.
 *
 * Frontier asks for about one request a minute: FrontierApi refuses an endpoint asked again within
 * a minute for the same commander, and a refused /market is tried again once it may be asked.
 */
/** How long Frontier serves a /fleetcarrier copy (measured 59:02-59:29, 2026-12-21). */
export const FLEET_CARRIER_COPY_MS = 60 * 60 * 1000;
/** How often /fleetcarrier is asked for, from the last copy. */
const FLEET_CARRIER_POLL_MS = 2 * 60 * 60 * 1000;
/** Asked a little after the copy runs out, so the next one is new. */
const COPY_MARGIN_MS = 30 * 1000;
/** After an answer that didn't give a new copy (an error, or no carrier), before asking again. */
const RETRY_AFTER_FAILURE_MS = 15 * 60 * 1000;
const CHECK_INTERVAL_MS = 60 * 1000;
const CARRIER_STATION_TYPES = new Set(['FleetCarrier', 'SquadronCarrier']);
/** The stat modules whose answers read carrier snapshots, refreshed on the dashboard when one is saved. */
const SNAPSHOT_READERS = ['carriers', 'hauling'];
/** The answers saved as carrier snapshots (carrier-snapshots.mjs recordFrontierSnapshot). */
const SNAPSHOT_PATHS = new Set(['/market', '/fleetcarrier', '/squadron']);

export class FrontierCarrierPolling {
  /**
   * @param {object} options
   * @param {import('node:sqlite').DatabaseSync} options.database
   * @param {import('./frontier-api.mjs').FrontierApi} options.frontierApi
   * @param {import('../events/event-hub.mjs').EventHub} [options.eventHub]
   * @param {() => number} [options.now]  (for tests)
   */
  constructor({ database, frontierApi, eventHub = null, now = Date.now }) {
    this.database = database;
    this.frontierApi = frontierApi;
    this.eventHub = eventHub;
    this.now = now;
    this.isRunning = false;
    this.timer = null;
    /** The newest journal entry looked at for dockings and orders. */
    this.lastEntryId = 0;
    /** When /fleetcarrier was last asked for each carrier (ms). */
    this.lastCarrierAsk = new Map();
    /** When /squadron was last asked for each commander (ms). */
    this.lastSquadronAsk = new Map();
    /** /market asks waiting for the minute between requests to pass, by commander id. */
    this.marketRetries = new Map();
    this.checking = null;
    this.stopListening = frontierApi.addAnswerListener((commander, record) => this.saveAnswer(record, commander));
    this.onUpdate = ({ topic }) => {
      if (topic === 'journals') this.readNewEntries();
    };
  }

  /** Starts after the startup scan, so dockings read in it (from before EDJT started) aren't acted on. */
  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    this.lastEntryId = this.database.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM journal_entries').get().id;
    this.eventHub?.on('update', this.onUpdate);
    // A commander whose last docking was at a carrier gets that carrier's market now, as if they'd docked.
    for (const commander of this.listAskable()) {
      const docked = this.readLastDocking(commander.id);
      if (docked && CARRIER_STATION_TYPES.has(docked.StationType)) this.askMarket(commander);
    }
    this.timer = setInterval(() => this.checkCarriers(), CHECK_INTERVAL_MS);
    this.timer.unref?.();
    this.checkCarriers();
  }

  /** Stops asking (on quitting, or before a database reset), and waits for what's under way. */
  async stop() {
    this.isRunning = false;
    this.eventHub?.off('update', this.onUpdate);
    clearInterval(this.timer);
    for (const timer of this.marketRetries.values()) clearTimeout(timer);
    this.marketRetries.clear();
    await this.checking;
  }

  /** Commanders EDJT may ask Frontier's API for now. */
  listAskable() {
    return this.frontierApi.listCommanders().filter((commander) => this.frontierApi.canAsk(commander));
  }

  /** The fleet carriers a commander owns and hasn't decommissioned, by carrier id. */
  listOwnedCarriers(commanderId) {
    return this.database.prepare(`
      SELECT links.carrier_id FROM carrier_commanders AS links JOIN carriers ON carriers.carrier_id = links.carrier_id
      WHERE links.commander_id = ? AND links.relationship = 'owner' AND carriers.carrier_type = 'FleetCarrier'
        AND (carriers.pending_decommission IS NOT 1 OR carriers.decommission_time IS NULL OR carriers.decommission_time > ?)
    `).all(commanderId, new Date(this.now()).toISOString()).map((row) => row.carrier_id);
  }

  /**
   * The squadron carrier a commander is linked to (their squadron's, from the journal: one at most,
   * as the carriers module keeps only the latest), unless it's decommissioned.
   */
  listSquadronCarriers(commanderId) {
    return this.database.prepare(`
      SELECT links.carrier_id FROM carrier_commanders AS links JOIN carriers ON carriers.carrier_id = links.carrier_id
      WHERE links.commander_id = ? AND links.relationship = 'squadron' AND carriers.carrier_type = 'SquadronCarrier'
        AND (carriers.pending_decommission IS NOT 1 OR carriers.decommission_time IS NULL OR carriers.decommission_time > ?)
    `).all(commanderId, new Date(this.now()).toISOString()).map((row) => row.carrier_id);
  }

  /** The squadron the journal says the commander is in (the commanders module's profile), or null. */
  readSquadronName(commanderId) {
    try {
      return this.database.prepare('SELECT squadron_name FROM commander_profiles WHERE commander_id = ?').get(commanderId)?.squadron_name ?? null;
    } catch {
      // Before the stats have been built.
      return null;
    }
  }

  /** When Frontier last described the squadron with this name (the journal's name for it), or null. */
  readSquadronTakenAt(squadronName) {
    if (!squadronName) return null;
    const rows = this.database.prepare('SELECT taken_at, details FROM frontier_squadrons').all();
    return rows.find((row) => String(JSON.parse(row.details).name ?? '').toUpperCase() === squadronName.toUpperCase())?.taken_at ?? null;
  }

  /**
   * Asks /fleetcarrier for each owned fleet carrier whose last copy is 2 hours old (or that has
   * none), and /squadron for each commander in a squadron (by the journal) whose squadron, or its
   * carrier, Frontier last described 2 hours ago.
   */
  checkCarriers() {
    if (!this.isRunning || this.checking) return this.checking;
    this.checking = (async () => {
      const copyTimes = readLatestFrontierCopyTimes(this.database);
      for (const commander of this.listAskable()) {
        for (const carrierId of this.listOwnedCarriers(commander.id)) {
          if (!this.isRunning) return;
          const copyTime = copyTimes.get(carrierId);
          const dueAt = copyTime ? Date.parse(copyTime) + FLEET_CARRIER_POLL_MS : -Infinity;
          const lastAsk = this.lastCarrierAsk.get(carrierId) ?? -Infinity;
          if (this.now() < dueAt || this.now() - lastAsk < RETRY_AFTER_FAILURE_MS) continue;
          this.lastCarrierAsk.set(carrierId, this.now());
          await this.ask(commander, '/fleetcarrier');
        }
      }
      // Read again for each commander: a member asked for just now covers the others' too.
      for (const commander of this.listAskable()) {
        if (!this.isRunning) return;
        const carrierIds = this.listSquadronCarriers(commander.id);
        const squadronName = this.readSquadronName(commander.id);
        if (carrierIds.length === 0 && !squadronName) continue;
        const squadronCopyTimes = readLatestFrontierCopyTimes(this.database, 'capi-squadron');
        const newestCopyMs = Math.max(
          -Infinity,
          ...carrierIds.map((carrierId) => Date.parse(squadronCopyTimes.get(carrierId) ?? '') || -Infinity),
          Date.parse(this.readSquadronTakenAt(squadronName) ?? '') || -Infinity,
        );
        // An answer about no squadron (they've left it) is asked again with the next poll, not sooner.
        const lastAsk = this.lastSquadronAsk.get(commander.id) ?? -Infinity;
        if (this.now() < Math.max(newestCopyMs, lastAsk) + FLEET_CARRIER_POLL_MS) continue;
        this.lastSquadronAsk.set(commander.id, this.now());
        await this.ask(commander, '/squadron');
      }
    })().catch((error) => logger.error('Frontier API: checking carriers failed:', error)).finally(() => {
      this.checking = null;
    });
    return this.checking;
  }

  /**
   * Asks for a new copy of a carrier now (the Refresh button), through a logged-in commander who
   * owns it (/fleetcarrier) or is in its squadron (/squadron). /squadron is live, so it's always
   * asked. While a /fleetcarrier copy is still being served (an hour from when it was made) nothing
   * is asked, since the answer would be that same copy. If the commander's last docking was at this
   * carrier, /market is asked too, which is live.
   * Returns { isRefreshed, takenAt, freshFrom }: takenAt is the newest copy's time, and freshFrom
   * when a new one can be had (null when it can now). Throws a FrontierError: 'no-login' when no
   * such commander is logged in, 'waiting-for-game' when only an Epic one waiting for the game is,
   * 'cooldown' when it was asked within the minute.
   */
  async refreshCarrier(carrierId) {
    const isSquadronCarrier = (commander) => this.listSquadronCarriers(commander.id).includes(carrierId);
    const isOwner = (commander) => this.listOwnedCarriers(commander.id).includes(carrierId);
    const askable = this.listAskable();
    const owner = askable.find(isOwner);
    const member = owner ? null : askable.find(isSquadronCarrier);
    const asker = owner ?? member;
    const waiting = !asker && this.frontierApi.listCommanders()
      .find((commander) => this.frontierApi.isWaitingForGame?.(commander) && (isOwner(commander) || isSquadronCarrier(commander)));
    if (waiting) {
      throw Object.assign(new FrontierError(`Frontier only answers for an Epic account while the game is running on it, and for about an hour after: play CMDR ${waiting.name} to refresh this carrier.`, { kind: 'refused' }), { code: 'waiting-for-game' });
    }
    if (!asker) throw Object.assign(new FrontierError('No commander who owns this carrier, or is in its squadron, is logged in to Frontier API.', { kind: 'login-needed' }), { code: 'no-login' });
    if (member) return this.refreshSquadronCarrier(carrierId, member);
    const freshFrom = (copyTime) => {
      const at = copyTime ? Date.parse(copyTime) + FLEET_CARRIER_COPY_MS + COPY_MARGIN_MS : -Infinity;
      // In the journal's form, as takenAt is.
      return at > this.now() ? toJournalTimestamp(at) : null;
    };
    const copyBefore = readLatestFrontierCopyTimes(this.database).get(carrierId) ?? null;
    if (freshFrom(copyBefore)) return { isRefreshed: false, takenAt: copyBefore, freshFrom: freshFrom(copyBefore) };
    this.lastCarrierAsk.set(carrierId, this.now());
    // Asked directly rather than through ask(), so a cooldown or a refusal reaches the button.
    await this.frontierApi.query(owner.id, '/fleetcarrier');
    const docked = this.readLastDocking(owner.id);
    if (docked && CARRIER_STATION_TYPES.has(docked.StationType) && docked.MarketID === carrierId) await this.ask(owner, '/market');
    const copyAfter = readLatestFrontierCopyTimes(this.database).get(carrierId) ?? null;
    return { isRefreshed: copyAfter !== null && copyAfter !== copyBefore, takenAt: copyAfter, freshFrom: freshFrom(copyAfter) };
  }

  /** refreshCarrier for a squadron carrier, through a member: /squadron, and /market if docked there. */
  async refreshSquadronCarrier(carrierId, member) {
    const copyBefore = readLatestFrontierCopyTimes(this.database, 'capi-squadron').get(carrierId) ?? null;
    this.lastSquadronAsk.set(member.id, this.now());
    await this.frontierApi.query(member.id, '/squadron');
    const docked = this.readLastDocking(member.id);
    if (docked && CARRIER_STATION_TYPES.has(docked.StationType) && docked.MarketID === carrierId) await this.ask(member, '/market');
    const copyAfter = readLatestFrontierCopyTimes(this.database, 'capi-squadron').get(carrierId) ?? null;
    return { isRefreshed: copyAfter !== null && copyAfter !== copyBefore, takenAt: copyAfter, freshFrom: null };
  }

  /** Looks through new journal entries for dockings at carriers and orders set. */
  readNewEntries() {
    if (!this.isRunning) return;
    const askable = new Map(this.listAskable().map((commander) => [commander.id, commander]));
    const newestId = this.database.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM journal_entries').get().id;
    const rows = this.database.prepare(`
      SELECT id, commander_id, event, data FROM journal_entries
      WHERE id > ? AND id <= ? AND event IN ('Docked', 'CarrierTradeOrder', 'MarketBuy', 'MarketSell') ORDER BY id
    `).all(this.lastEntryId, newestId);
    this.lastEntryId = Math.max(this.lastEntryId, newestId);
    const toAsk = new Set();
    const codec = getEntryCodec(this.database);
    for (const row of rows) {
      if (!askable.has(row.commander_id)) continue;
      if (row.event === 'Docked') {
        const entry = JSON.parse(codec.decode(row.data));
        if (CARRIER_STATION_TYPES.has(entry.StationType)) toAsk.add(row.commander_id);
      } else {
        // An order set (from carrier management too), or a trade on the market, changes what's left
        // on a carrier's orders, which /market shows if the commander's last docking was at a carrier.
        const docked = this.readLastDocking(row.commander_id);
        if (docked && CARRIER_STATION_TYPES.has(docked.StationType)) toAsk.add(row.commander_id);
      }
    }
    for (const commanderId of toAsk) this.askMarket(askable.get(commanderId));
  }

  /** The commander's last Docked entry, parsed, or null. */
  readLastDocking(commanderId) {
    const row = this.database.prepare("SELECT data FROM journal_entries WHERE commander_id = ? AND event = 'Docked' ORDER BY id DESC LIMIT 1").get(commanderId);
    return row ? JSON.parse(getEntryCodec(this.database).decode(row.data)) : null;
  }

  /** Asks /market for the commander, now or once the minute since the last ask has passed. */
  async askMarket(commander) {
    if (!this.isRunning || this.marketRetries.has(commander.id)) return;
    const retryAfterSeconds = await this.ask(commander, '/market');
    if (retryAfterSeconds && this.isRunning) {
      const timer = setTimeout(() => {
        this.marketRetries.delete(commander.id);
        this.askMarket(commander);
      }, (retryAfterSeconds + 1) * 1000);
      timer.unref?.();
      this.marketRetries.set(commander.id, timer);
    }
  }

  /**
   * Asks Frontier's API; the answer is saved by saveAnswer, which hears every answer. Returns how
   * many seconds to wait when it was asked too soon, otherwise null.
   */
  async ask(commander, path) {
    try {
      await this.frontierApi.query(commander.id, path);
      return null;
    } catch (error) {
      if (error.code === 'cooldown') return error.retryAfterSeconds;
      // FrontierApi records what went wrong for Settings to show; a login over stops the asking there.
      logger.debug(`Frontier API: asking ${path} for CMDR ${commander.name} failed: ${error.message}`);
      return null;
    }
  }

  /** Saves a carrier answer as a snapshot, and has the dashboard refresh what reads them. */
  saveAnswer(record, commander = null) {
    if (!SNAPSHOT_PATHS.has(record.path) || record.httpStatus !== 200 || record.isCut || !record.body) return;
    let body;
    try {
      body = JSON.parse(record.body);
    } catch {
      return;
    }
    const askedAtMs = Date.parse(record.requestedAt);
    const saved = recordFrontierSnapshot(this.database, record.path, body, askedAtMs, { commanderId: commander?.id ?? null });
    if (saved) this.eventHub?.publish('stats', { modules: SNAPSHOT_READERS });
    // The squadron itself, for the Commanders page (GET /api/frontier/squadrons, refreshed on "frontier").
    if (record.path === '/squadron' && commander && recordFrontierSquadron(this.database, body, askedAtMs, commander.id)) this.eventHub?.publish('frontier', {});
  }

  /**
   * The squadrons Frontier has described, each with the commanders in it: those /squadron last
   * said are, and those the journal says are (by the squadron's name), for commanders not asked
   * themselves. Each commander's rank is the journal's: SquadronStartup gives the squadron's own name
   * for it, where Frontier's member list only has a number (and other players' details, not kept).
   * Squadrons none of the commanders are in any more are left out.
   * @returns {{ squadronId: number, takenAt: string, details: object, commanders: { id: number, name: string, rank: string | null }[] }[]}
   */
  listSquadrons() {
    const squadrons = this.database.prepare('SELECT squadron_id, taken_at, details FROM frontier_squadrons ORDER BY squadron_id').all()
      .map((row) => ({ squadronId: row.squadron_id, takenAt: row.taken_at, details: JSON.parse(row.details), commanders: [] }));
    const memberships = new Map(this.database.prepare('SELECT commander_id, squadron_id FROM frontier_squadron_members').all()
      .map((row) => [row.commander_id, row.squadron_id]));
    let profiles = new Map();
    try {
      profiles = new Map(this.database.prepare('SELECT commander_id, squadron_name, squadron_rank FROM commander_profiles').all()
        .map((row) => [row.commander_id, row]));
    } catch {
      // Before the stats have been built.
    }
    for (const commander of this.frontierApi.listCommanders()) {
      const profile = profiles.get(commander.id);
      const journalName = profile?.squadron_name?.toUpperCase() ?? null;
      const squadron = memberships.has(commander.id)
        ? squadrons.find((entry) => entry.squadronId === memberships.get(commander.id))
        : squadrons.find((entry) => journalName && String(entry.details.name ?? '').toUpperCase() === journalName);
      if (!squadron) continue;
      const hasJournalRank = journalName && String(squadron.details.name ?? '').toUpperCase() === journalName;
      squadron.commanders.push({ id: commander.id, name: commander.name, rank: hasJournalRank ? profile.squadron_rank ?? null : null });
    }
    return squadrons.filter((squadron) => squadron.commanders.length > 0);
  }

  /** Stops hearing answers (tests that make more than one). */
  close() {
    this.stopListening();
  }
}
