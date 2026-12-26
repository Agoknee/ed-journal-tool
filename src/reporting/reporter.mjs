import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import { runInTransaction } from '../database/database.mjs';
import { getEntryCodec } from '../database/entry-compression.mjs';
import { removeMessageFields } from '../github/kill-switches.mjs';
import { COMMANDER_IDENTITY_EVENTS } from '../journals/journal-ingester.mjs';
import { parseJournalJson } from '../journals/journal-json.mjs';
import { toJournalTimestamp } from '../journals/journal-timestamp.mjs';
import { logger } from '../logger.mjs';
import { DROPPED_WHEN_PAUSED, REPORTING_SERVICES } from './services.mjs';

/**
 * Reports journal data to EDDN, Inara and EDSM (services.mjs), for the commanders and services
 * turned on in Settings. The plan it follows is in docs/data-networks.md.
 *
 * How entries become messages: like the stats engine, each service keeps a cursor per commander
 * (report_cursors), the last entry it has looked at. A commander and service without one start
 * from the newest entry, so turning a service on, or a database reset, never sends history.
 * New entries (the monitor's "journals" updates) are turned into messages in report_outbox:
 * - "pending": to be sent;
 * - "held" for a catch-up: entries from before EDJT started, or older than LIVE_MAX_AGE_MS when
 *   read (a journal synced from another computer later, say). The user sends or discards them, all
 *   or by service and category; newer messages go meanwhile. Sent late, a message whose service
 *   keeps only the newest of the thing it sets (Inara's ships, location, ...) is skipped when a
 *   newer one went (skipReplaced).
 *   Entries before a file's first Commander event (the game's main menu: Friends, mostly) are only
 *   stored once it comes (journal-ingester.mjs), so they go by that event's time: a long wait in
 *   the menu is still live, and a journal synced late still a catch-up;
 * - "held" while paused: the category (exploration, market, everything else) is paused for that
 *   commander. Market data is dropped instead ("skipped"), as it goes stale, also in a catch-up.
 *
 * Sending: every few seconds, each service sends a batch of a commander's pending messages, oldest
 * first, no more often than its minSendIntervalMs. A failed send is tried again after a minute, doubling up to an hour, at most MAX_ATTEMPTS times;
 * what the service says not to retry isn't. Messages older than a service accepts are skipped.
 * Switched off remotely (github/kill-switches.mjs): nothing goes, or an event is skipped.
 */
const LIVE_MAX_AGE_MS = 10 * 60 * 1000;
const SEND_TICK_MS = 5 * 1000;
const SEND_TIMEOUT_MS = 60 * 1000;
const FIRST_RETRY_MS = 60 * 1000;
const MAX_RETRY_MS = 60 * 60 * 1000;
const MAX_ATTEMPTS = 10;
const ENTRY_CHUNK_SIZE = 5000;
const PRUNE_INTERVAL_MS = 60 * 60 * 1000;
const KEEP_FINISHED_MS = 7 * 24 * 60 * 60 * 1000;
const KEEP_FAILED_MS = 30 * 24 * 60 * 60 * 1000;

export class Reporter {
  /**
   * @param {object} options
   * @param {import('node:sqlite').DatabaseSync} options.database
   * @param {import('../events/event-hub.mjs').EventHub} options.eventHub
   * @param {import('./reporting-settings.mjs').ReportingSettings} options.reportingSettings
   * @param {import('../github/kill-switches.mjs').KillSwitchMonitor} options.killSwitches
   * @param {object} options.endpoints  (endpoints.mjs)
   * @param {import('./services.mjs').ReportingService[]} [options.services]
   * @param {() => number} [options.now]  (for tests)
   * @param {number} [options.startedAt]  when EDJT started: entries from before it are a catch-up
   */
  constructor({ database, eventHub, reportingSettings, killSwitches, endpoints, services = REPORTING_SERVICES, now = Date.now, startedAt = Date.now() }) {
    this.database = database;
    this.eventHub = eventHub;
    this.reportingSettings = reportingSettings;
    this.killSwitches = killSwitches;
    this.endpoints = endpoints;
    this.services = services;
    this.now = now;
    this.startedAt = startedAt;
    this.isRunning = false;
    this.runningUpdate = null;
    this.hasQueuedUpdate = false;
    this.isSending = false;
    this.timers = [];
    /** When each service last sent for each commander ("<service>/<commander id>"). */
    this.lastSendTimes = new Map();
    /** Services stopped until EDJT restarts (EDJT's version refused, say), with why. */
    this.stoppedServices = new Map();
    this.onUpdate = ({ topic }) => {
      if (topic === 'journals') this.processNewEntries().catch((error) => logger.error('Reporting: reading new journal entries failed:', error));
    };
  }

  /** Starts once the journals have been read at startup (and again after a database reset). */
  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    this.eventHub.on('update', this.onUpdate);
    this.processNewEntries().catch((error) => logger.error('Reporting: reading new journal entries failed:', error));
    this.timers = [
      setInterval(() => this.sendDue().catch((error) => logger.error('Reporting: sending failed:', error)), SEND_TICK_MS),
      setInterval(() => this.prune(), PRUNE_INTERVAL_MS),
    ];
    for (const timer of this.timers) timer.unref();
  }

  /** Stops reading and sending, and waits for what's under way (before a database reset, or on quitting). */
  async stop() {
    this.isRunning = false;
    this.eventHub.off('update', this.onUpdate);
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    await this.runningUpdate;
    while (this.isSending) await new Promise((resolve) => setTimeout(resolve, 50));
  }

  /**
   * Whether a service builds and sends here: written, and not held back for where reports go (EDSM
   * only goes to the stand-ins until it's been checked; services.mjs isReady). A service that
   * doesn't still keeps its place in the journals, so nothing from before is sent once it does.
   */
  canSend(service) {
    return Boolean(service.buildMessages && service.send) && (service.isReady?.(this.endpoints) ?? true);
  }

  /** Every commander: { id, key, fid, name }. */
  listCommanders() {
    return this.database.prepare('SELECT id, commander_key AS key, fid, name FROM commanders ORDER BY name').all();
  }

  findCommander(commanderId) {
    return this.database.prepare('SELECT id, commander_key AS key, fid, name FROM commanders WHERE id = ?').get(commanderId) ?? null;
  }

  // Turning entries into messages ----------------------------------------------------------------

  /** Reads entries added since each enabled service's cursor. Overlapping calls are merged. */
  async processNewEntries() {
    if (!this.isRunning) return;
    if (this.runningUpdate) {
      this.hasQueuedUpdate = true;
      return this.runningUpdate;
    }
    this.runningUpdate = (async () => {
      let createdCount = 0;
      do {
        this.hasQueuedUpdate = false;
        for (const commander of this.listCommanders()) {
          for (const service of this.services) {
            if (!this.isRunning) return;
            if (this.reportingSettings.isEnabled(commander.key, service.name)) createdCount += await this.processCommanderEntries(service, commander);
          }
        }
      } while (this.hasQueuedUpdate && this.isRunning);
      if (createdCount > 0) this.publish();
    })();
    try {
      await this.runningUpdate;
    } finally {
      this.runningUpdate = null;
    }
  }

  /** @returns {Promise<number>} how many messages were added */
  async processCommanderEntries(service, commander) {
    const cursor = this.database.prepare('SELECT last_entry_id AS lastEntryId, state FROM report_cursors WHERE service = ? AND commander_id = ?').get(service.name, commander.id);
    if (!cursor) {
      this.startCursor(service.name, commander.id);
      return 0;
    }
    const selectEntries = this.database.prepare(`
      SELECT entry.id, entry.journal_file_id AS journalFileId, entry.commander_id AS commanderId, entry.timestamp, entry.event, entry.data,
        file.game_version AS gameVersion, file.game_build AS gameBuild, file.is_odyssey AS isOdyssey, file.is_legacy AS isLegacy, file.directory
      FROM journal_entries entry JOIN journal_files file ON file.id = entry.journal_file_id
      WHERE entry.commander_id = ? AND entry.id > ?
      ORDER BY entry.id
      LIMIT ${ENTRY_CHUNK_SIZE}
    `);
    const entryCodec = getEntryCodec(this.database);
    const state = parseJournalJson(cursor.state);
    const paused = new Set(this.reportingSettings.getPaused(commander.key));
    const findLiveTimestamp = this.createLiveTimestampFinder();
    let lastEntryId = cursor.lastEntryId;
    let createdCount = 0;
    for (;;) {
      const rows = selectEntries.all(commander.id, lastEntryId);
      if (rows.length === 0) break;
      runInTransaction(this.database, () => {
        for (const row of rows) {
          if (this.canSend(service)) {
            // Exact numbers (journal-json.mjs): entries are passed on, some whole (EDSM).
            const entry = { id: row.id, journalFileId: row.journalFileId, commanderId: row.commanderId, timestamp: row.timestamp, event: row.event, data: parseJournalJson(entryCodec.decode(row.data)) };
            const journalFile = { gameVersion: row.gameVersion, gameBuild: row.gameBuild, isOdyssey: row.isOdyssey === null ? null : row.isOdyssey === 1, isLegacy: row.isLegacy === 1, directory: row.directory || null };
            let messages = [];
            try {
              messages = service.buildMessages(entry, { journalFile, commander, state, endpoints: this.endpoints });
            } catch (error) {
              logger.warn(`Reporting: ${service.title} couldn't build a message from entry ${row.id} (${row.event}):`, error.message);
            }
            const liveTimestamp = messages.length ? findLiveTimestamp(row) : null;
            for (const message of messages) {
              this.addMessage(service.name, commander.id, row.id, message, paused, liveTimestamp);
              createdCount++;
            }
          }
          lastEntryId = row.id;
        }
        this.database.prepare('UPDATE report_cursors SET last_entry_id = ?, state = ? WHERE service = ? AND commander_id = ?')
          .run(lastEntryId, JSON.stringify(state), service.name, commander.id);
      });
      await yieldToEventLoop();
    }
    return createdCount;
  }

  /**
   * A service turned on for a commander starts from the newest entry: nothing before it is sent.
   * A service that keeps track of where the commander is (services.mjs primeState) first reads the
   * session so far, since turning it on mid-session is usual (adding a first key does).
   */
  startCursor(serviceName, commanderId) {
    if (this.database.prepare('SELECT 1 FROM report_cursors WHERE service = ? AND commander_id = ?').get(serviceName, commanderId)) return;
    const { maxEntryId } = this.database.prepare('SELECT COALESCE(MAX(id), 0) AS maxEntryId FROM journal_entries').get();
    const service = this.services.find((candidate) => candidate.name === serviceName);
    const state = service?.primeState ? this.primeState(service, commanderId, maxEntryId) : {};
    this.database.prepare('INSERT OR IGNORE INTO report_cursors (service, commander_id, last_entry_id, state) VALUES (?, ?, ?, ?)')
      .run(serviceName, commanderId, maxEntryId, JSON.stringify(state));
  }

  /** The state a service would have after the commander's newest journal file up to maxEntryId (one game session). */
  primeState(service, commanderId, maxEntryId) {
    const state = {};
    const newest = this.database.prepare('SELECT journal_file_id AS journalFileId FROM journal_entries WHERE commander_id = ? AND id <= ? ORDER BY id DESC LIMIT 1').get(commanderId, maxEntryId);
    if (!newest) return state;
    const entryCodec = getEntryCodec(this.database);
    const rows = this.database.prepare(`
      SELECT entry.id, entry.journal_file_id AS journalFileId, entry.commander_id AS commanderId, entry.timestamp, entry.event, entry.data,
        file.game_version AS gameVersion, file.game_build AS gameBuild, file.is_legacy AS isLegacy
      FROM journal_entries entry JOIN journal_files file ON file.id = entry.journal_file_id
      WHERE entry.journal_file_id = ? AND entry.id <= ? AND (entry.commander_id = ? OR entry.commander_id IS NULL)
      ORDER BY entry.id
    `).all(newest.journalFileId, maxEntryId, commanderId);
    for (const row of rows) {
      const entry = { id: row.id, journalFileId: row.journalFileId, commanderId: row.commanderId, timestamp: row.timestamp, event: row.event, data: parseJournalJson(entryCodec.decode(row.data)) };
      try {
        service.primeState(entry, { journalFile: { gameVersion: row.gameVersion, gameBuild: row.gameBuild, isLegacy: row.isLegacy === 1 }, state });
      } catch (error) {
        logger.warn(`Reporting: ${service.title} couldn't read entry ${row.id} (${row.event}) for where the commander is:`, error.message);
      }
    }
    return state;
  }

  /**
   * For an entry from before its file's first Commander event, that event's time (see the class
   * comment); otherwise null. One lookup per file.
   * @returns {(row: { id: number, journalFileId: number }) => string | null}
   */
  createLiveTimestampFinder() {
    const identityEvents = [...COMMANDER_IDENTITY_EVENTS];
    const selectFirstIdentity = this.database.prepare(`
      SELECT id, timestamp FROM journal_entries
      WHERE journal_file_id = ? AND event IN (${identityEvents.map(() => '?').join(', ')})
      ORDER BY id LIMIT 1
    `);
    const firstIdentityByFile = new Map();
    return (row) => {
      if (!firstIdentityByFile.has(row.journalFileId)) firstIdentityByFile.set(row.journalFileId, selectFirstIdentity.get(row.journalFileId, ...identityEvents) ?? null);
      const firstIdentity = firstIdentityByFile.get(row.journalFileId);
      return firstIdentity && row.id < firstIdentity.id ? firstIdentity.timestamp : null;
    };
  }

  addMessage(serviceName, commanderId, entryId, { category, event, timestamp, message }, paused, liveTimestamp = null) {
    const { state, reason } = this.initialState(category, liveTimestamp ?? timestamp, paused);
    const now = new Date(this.now()).toISOString();
    this.database.prepare(`
      INSERT INTO report_outbox (service, commander_id, entry_id, event, category, event_timestamp, message, state, reason, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(serviceName, commanderId, entryId, event, category, timestamp, JSON.stringify(message), state, reason, now, now);
  }

  /** Where a new message starts: see the class comment. */
  initialState(category, timestamp, paused) {
    const time = Date.parse(timestamp);
    const isCatchUp = !(time >= this.startedAt) || this.now() - time > LIVE_MAX_AGE_MS;
    if (isCatchUp) return DROPPED_WHEN_PAUSED.has(category) ? { state: 'skipped', reason: 'catch-up' } : { state: 'held', reason: 'catch-up' };
    if (paused.has(category)) return DROPPED_WHEN_PAUSED.has(category) ? { state: 'skipped', reason: 'paused' } : { state: 'held', reason: 'paused' };
    return { state: 'pending', reason: null };
  }

  // What the dashboard changes ---------------------------------------------------------------------

  /**
   * Turns a service on or off for a commander. Off, its cursor is forgotten and what's waiting is
   * dropped, so turning it on again starts from then.
   */
  setServiceEnabled(commander, serviceName, isEnabled) {
    this.reportingSettings.setEnabled(commander.key, serviceName, isEnabled);
    if (!isEnabled) {
      runInTransaction(this.database, () => {
        this.database.prepare('DELETE FROM report_cursors WHERE service = ? AND commander_id = ?').run(serviceName, commander.id);
        this.finishWaiting({ commanderId: commander.id, serviceName }, 'skipped', 'turned off');
      });
    } else if (this.isRunning) {
      this.startCursor(serviceName, commander.id);
    }
    this.publish();
  }

  /** Pauses categories for a commander: what's waiting in them is held (market data dropped). */
  pause(commander, categories) {
    this.reportingSettings.setPaused(commander.key, categories, true);
    const now = new Date(this.now()).toISOString();
    runInTransaction(this.database, () => {
      for (const category of categories) {
        const [state, reason] = DROPPED_WHEN_PAUSED.has(category) ? ['skipped', 'paused'] : ['held', 'paused'];
        this.database.prepare("UPDATE report_outbox SET state = ?, reason = ?, updated_at = ? WHERE commander_id = ? AND category = ? AND state = 'pending'")
          .run(state, reason, now, commander.id, category);
      }
    });
    this.publish();
  }

  /** Resumes categories for a commander; what was held while paused is sent or discarded. */
  resume(commander, categories, heldAction) {
    this.reportingSettings.setPaused(commander.key, categories, false);
    runInTransaction(this.database, () => {
      for (const category of categories) this.releaseHeld({ commanderId: commander.id, category, reason: 'paused' }, heldAction);
    });
    this.publish();
  }

  /**
   * Sends or discards what was held as a catch-up for a commander. With a selection ([{ service,
   * category }]), sending sends only those and discards the rest.
   */
  resolveCatchUp(commander, action, selection = null) {
    runInTransaction(this.database, () => {
      if (action === 'send' && selection) {
        for (const { service, category } of selection) this.releaseHeld({ commanderId: commander.id, serviceName: service, category, reason: 'catch-up' }, 'send');
        this.releaseHeld({ commanderId: commander.id, reason: 'catch-up' }, 'discard');
      } else {
        this.releaseHeld({ commanderId: commander.id, reason: 'catch-up' }, action);
      }
    });
    this.publish();
  }

  releaseHeld({ commanderId, serviceName = null, category = null, reason }, action) {
    const now = new Date(this.now()).toISOString();
    if (action === 'send') this.skipReplaced({ commanderId, serviceName, category, reason }, now);
    const [state, newReason] = action === 'send' ? ['pending', null] : ['skipped', 'discarded'];
    this.database.prepare(`
      UPDATE report_outbox SET state = ?, reason = ?, updated_at = ?
      WHERE commander_id = ? AND state = 'held' AND reason = ? AND (? IS NULL OR service = ?) AND (? IS NULL OR category = ?)
    `).run(state, newReason, now, commanderId, reason, serviceName, serviceName, category, category);
  }

  /**
   * Held messages are sent after newer ones went. For a service that keeps only the newest of some
   * things (services.mjs stateKeys: Inara's ships, location, cargo, ...), a held message is skipped
   * when a newer one, sent or waiting, set the same thing: sending it would put the old back.
   */
  skipReplaced({ commanderId, serviceName, category, reason }, now) {
    for (const service of this.services) {
      if (!service.stateKeys || (serviceName !== null && service.name !== serviceName)) continue;
      const held = this.database.prepare(`
        SELECT id, event_timestamp AS timestamp, message FROM report_outbox
        WHERE service = ? AND commander_id = ? AND state = 'held' AND reason = ? AND (? IS NULL OR category = ?)
      `).all(service.name, commanderId, reason, category, category);
      if (held.length === 0) continue;
      const newestByKey = new Map();
      const others = this.database.prepare("SELECT event_timestamp AS timestamp, message FROM report_outbox WHERE service = ? AND commander_id = ? AND state IN ('pending', 'sent')")
        .all(service.name, commanderId);
      for (const row of others) {
        for (const key of service.stateKeys(parseJournalJson(row.message))) {
          if (!(newestByKey.get(key) >= row.timestamp)) newestByKey.set(key, row.timestamp);
        }
      }
      const skip = this.database.prepare("UPDATE report_outbox SET state = 'skipped', reason = 'replaced by a newer update', updated_at = ? WHERE id = ?");
      for (const row of held) {
        if (service.stateKeys(parseJournalJson(row.message)).some((key) => newestByKey.get(key) > row.timestamp)) skip.run(now, row.id);
      }
    }
  }

  /** Ends every pending or held message of a commander's service with the given state and reason. */
  finishWaiting({ commanderId, serviceName }, state, reason) {
    this.database.prepare(`
      UPDATE report_outbox SET state = ?, reason = ?, updated_at = ?
      WHERE commander_id = ? AND service = ? AND state IN ('pending', 'held')
    `).run(state, reason, new Date(this.now()).toISOString(), commanderId, serviceName);
  }

  // Sending ----------------------------------------------------------------------------------------

  /** Sends what's due for every service and commander. Never overlaps itself. */
  async sendDue() {
    if (!this.isRunning || this.isSending) return;
    this.isSending = true;
    let hasChanged = false;
    try {
      for (const service of this.services) {
        if (!this.canSend(service) || this.stoppedServices.has(service.name) || this.killSwitches.check(service.name).isOff) continue;
        for (const commander of this.listCommanders()) {
          if (!this.isRunning) return;
          if (!this.reportingSettings.isEnabled(commander.key, service.name) || this.reportingSettings.getError(commander.key, service.name)) continue;
          hasChanged = (await this.sendBatch(service, commander)) || hasChanged;
        }
      }
    } finally {
      this.isSending = false;
      if (hasChanged) this.publish();
    }
  }

  /** @returns {Promise<boolean>} whether anything changed */
  async sendBatch(service, commander) {
    const sendKey = `${service.name}/${commander.id}`;
    if (this.now() - (this.lastSendTimes.get(sendKey) ?? 0) < service.minSendIntervalMs) return false;

    const nowIso = new Date(this.now()).toISOString();
    const rows = this.database.prepare(`
      SELECT id, event, category, event_timestamp AS timestamp, message, attempts FROM report_outbox
      WHERE service = ? AND commander_id = ? AND state = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
      ORDER BY id LIMIT ?
    `).all(service.name, commander.id, nowIso, service.batchSize);
    if (rows.length === 0) return false;

    const credentials = await this.getCredentials(service, commander);
    if (!credentials) return true;

    // Messages too old for the service, or of an event switched off remotely, are skipped.
    const batch = [];
    for (const row of rows) {
      const killSwitch = this.killSwitches.check(service.name, row.event);
      if (service.maxMessageAgeMs !== null && this.now() - Date.parse(row.timestamp) > service.maxMessageAgeMs) {
        this.finishMessage(row.id, 'skipped', 'too old for the service');
      } else if (killSwitch.isOff) {
        this.finishMessage(row.id, 'skipped', `switched off remotely: ${killSwitch.reason}`);
      } else {
        batch.push({ id: row.id, event: row.event, category: row.category, timestamp: row.timestamp, attempts: row.attempts, message: removeMessageFields(parseJournalJson(row.message), killSwitch.removeFields) });
      }
    }
    if (batch.length === 0) return true;

    this.lastSendTimes.set(sendKey, this.now());
    let response;
    try {
      response = await service.send({ messages: batch, commander, credentials, endpoints: this.endpoints, signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
    } catch (error) {
      logger.warn(`Reporting: sending to ${service.title} failed: ${error.message}`);
      response = { results: batch.map((message) => ({ id: message.id, outcome: 'retry', reason: error.message })) };
    }
    const resultsById = new Map((response.results ?? []).map((result) => [result.id, result]));
    runInTransaction(this.database, () => {
      for (const message of batch) {
        const result = resultsById.get(message.id) ?? { outcome: 'retry', reason: 'no answer for this message' };
        this.applyResult(message, result);
      }
    });
    if (response.stop) this.applyStop(service, commander, response.stop);
    return true;
  }

  /** What a send needs besides the messages, or null (with the commander's error set) when something's missing. */
  async getCredentials(service, commander) {
    const credentials = { commanderName: commander.name, fid: commander.fid, apiKey: null, serviceName: null };
    if (service.needsApiKey) {
      credentials.apiKey = await this.reportingSettings.getApiKey(commander.key, service.name);
      if (!credentials.apiKey) {
        const message = this.reportingSettings.hasApiKey(commander.key, service.name)
          ? `The ${service.title} API key can't be read on this computer (saved on another one?). Enter it again.`
          : `No ${service.title} API key is set.`;
        this.reportingSettings.setError(commander.key, service.name, message);
        return null;
      }
    }
    if (service.serviceNameLabel) {
      credentials.serviceName = this.reportingSettings.getServiceName(commander.key, service.name);
      if (!credentials.serviceName) {
        this.reportingSettings.setError(commander.key, service.name, `No ${service.serviceNameLabel} is set.`);
        return null;
      }
    }
    return credentials;
  }

  applyResult(message, { outcome, reason = null, httpStatus = null }) {
    // Not tried this time (the service stopped part-way through the batch): left as it was.
    if (outcome === 'later') return;
    if (outcome === 'retry') {
      const attempts = message.attempts + 1;
      if (attempts >= MAX_ATTEMPTS) {
        this.finishMessage(message.id, 'failed', `gave up after ${attempts} tries: ${reason ?? 'no reason given'}`, httpStatus, attempts);
        return;
      }
      const delay = Math.min(FIRST_RETRY_MS * 2 ** (attempts - 1), MAX_RETRY_MS);
      this.database.prepare('UPDATE report_outbox SET attempts = ?, next_attempt_at = ?, reason = ?, http_status = ?, updated_at = ? WHERE id = ?')
        .run(attempts, new Date(this.now() + delay).toISOString(), reason, httpStatus, new Date(this.now()).toISOString(), message.id);
      return;
    }
    const state = ['sent', 'skipped', 'failed'].includes(outcome) ? outcome : 'failed';
    this.finishMessage(message.id, state, reason, httpStatus, message.attempts + 1);
  }

  finishMessage(id, state, reason, httpStatus = null, attempts = null) {
    this.database.prepare('UPDATE report_outbox SET state = ?, reason = ?, http_status = COALESCE(?, http_status), attempts = COALESCE(?, attempts), next_attempt_at = NULL, updated_at = ? WHERE id = ?')
      .run(state, reason, httpStatus, attempts, new Date(this.now()).toISOString(), id);
  }

  applyStop(service, commander, { scope, reason }) {
    if (scope === 'service') {
      logger.warn(`Reporting: stopped sending to ${service.title} until EDJT restarts: ${reason}`);
      this.stoppedServices.set(service.name, reason);
    } else {
      logger.warn(`Reporting: stopped sending to ${service.title} for CMDR ${commander.name}: ${reason}`);
      this.reportingSettings.setError(commander.key, service.name, reason);
    }
  }

  /**
   * Forgets finished messages after a while (failed ones are kept longer, to look into).
   *
   * While a catch-up waits, sending it compares each held message with what was sent for that
   * service and commander after it (skipReplaced): so for a service that does that (stateKeys),
   * sent messages newer than its oldest held one are kept. Nothing older is ever compared, and
   * other services compare nothing, so the rest is forgotten as usual. Held messages too old for
   * their service are skipped here, as sending would skip them, so they keep nothing either.
   */
  prune() {
    const now = this.now();
    let skippedHeldCount = 0;
    for (const service of this.services) {
      if (service.maxMessageAgeMs === null) continue;
      skippedHeldCount += this.database.prepare(`
        UPDATE report_outbox SET state = 'skipped', reason = 'too old for the service', updated_at = ?
        WHERE service = ? AND state = 'held' AND event_timestamp < ?
      `).run(new Date(now).toISOString(), service.name, toJournalTimestamp(now - service.maxMessageAgeMs)).changes;
    }
    // The catch-up banner counts held messages.
    if (skippedHeldCount > 0) this.publish();
    const comparingServices = JSON.stringify(this.services.filter((service) => service.stateKeys).map((service) => service.name));
    this.database.prepare(`
      DELETE FROM report_outbox WHERE state IN ('sent', 'skipped') AND updated_at < ?
        AND (service NOT IN (SELECT value FROM json_each(?)) OR NOT EXISTS (
          SELECT 1 FROM report_outbox held WHERE held.service = report_outbox.service AND held.commander_id = report_outbox.commander_id
            AND held.state = 'held' AND held.reason = 'catch-up' AND held.event_timestamp <= report_outbox.event_timestamp
        ))
    `).run(new Date(now - KEEP_FINISHED_MS).toISOString(), comparingServices);
    this.database.prepare("DELETE FROM report_outbox WHERE state = 'failed' AND updated_at < ?").run(new Date(now - KEEP_FAILED_MS).toISOString());
  }

  // For the dashboard ------------------------------------------------------------------------------

  /**
   * Every commander's reporting: services and their settings (never the keys themselves), what's
   * paused, and counts of what's waiting, held and failed.
   */
  getSummary() {
    const counts = this.database.prepare(`
      SELECT commander_id AS commanderId, service, state, reason, category, COUNT(*) AS count, MIN(event_timestamp) AS oldest
      FROM report_outbox WHERE state IN ('pending', 'held', 'failed') GROUP BY commander_id, service, state, reason, category
    `).all();
    const sentToday = this.database.prepare("SELECT commander_id AS commanderId, service, COUNT(*) AS count, MAX(updated_at) AS lastSentAt FROM report_outbox WHERE state = 'sent' AND updated_at >= ? GROUP BY commander_id, service")
      .all(new Date(this.now() - 24 * 60 * 60 * 1000).toISOString());
    return {
      // A test copy (--mock-reporting): nothing reaches the real services.
      isMock: this.endpoints.isMock === true,
      services: this.services.map((service) => ({
        name: service.name,
        title: service.title,
        description: service.description,
        needsApiKey: service.needsApiKey,
        serviceNameLabel: service.serviceNameLabel,
        isSending: this.canSend(service),
        stoppedReason: this.stoppedServices.get(service.name) ?? (this.killSwitches.check(service.name).isOff ? `Switched off remotely: ${this.killSwitches.check(service.name).reason}` : null),
      })),
      commanders: this.listCommanders().map((commander) => {
        const settings = this.reportingSettings.getCommander(commander.key);
        const commanderCounts = counts.filter((row) => row.commanderId === commander.id);
        const sum = (predicate) => commanderCounts.filter(predicate).reduce((total, row) => total + row.count, 0);
        const oldest = (predicate) => commanderCounts.filter(predicate).map((row) => row.oldest).sort()[0] ?? null;
        const isCatchUp = (row) => row.state === 'held' && row.reason === 'catch-up';
        return {
          id: commander.id,
          name: commander.name,
          paused: settings.paused,
          services: Object.fromEntries(this.services.map((service) => {
            const serviceSettings = settings.services[service.name] ?? {};
            const isThisService = (row) => row.service === service.name;
            const sent = sentToday.find((row) => row.commanderId === commander.id && row.service === service.name);
            return [service.name, {
              enabled: serviceSettings.enabled === true,
              hasApiKey: Boolean(serviceSettings.apiKey),
              serviceName: serviceSettings.serviceName ?? null,
              error: settings.errors[service.name] ?? null,
              pendingCount: sum((row) => isThisService(row) && row.state === 'pending'),
              failedCount: sum((row) => isThisService(row) && row.state === 'failed'),
              sentTodayCount: sent?.count ?? 0,
              lastSentAt: sent?.lastSentAt ?? null,
            }];
          })),
          // By service and category (market data never waits), for choosing what to send.
          catchUp: {
            count: sum(isCatchUp),
            oldest: oldest(isCatchUp),
            byService: Object.fromEntries(this.services.map((service) => [service.name, {
              exploration: sum((row) => isCatchUp(row) && row.service === service.name && row.category === 'exploration'),
              other: sum((row) => isCatchUp(row) && row.service === service.name && row.category !== 'exploration'),
            }])),
          },
          heldWhilePaused: Object.fromEntries(['exploration', 'market', 'other'].map((category) => [category, sum((row) => row.state === 'held' && row.reason === 'paused' && row.category === category)])),
        };
      }),
    };
  }

  publish() {
    this.eventHub.publish('reporting', {});
  }
}
