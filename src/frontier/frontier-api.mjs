import { logger } from '../logger.mjs';
import { buildAuthorizeUrl, createLoginSecrets, decodeToken, exchangeCode, FrontierError, frontierFetch, refreshTokens } from './frontier-auth.mjs';

/**
 * Frontier's API (CAPI) for each commander: logging in (frontier-auth.mjs), keeping the login
 * going, and asking it things. Its answers can be looked at from Settings (the API explorer), and
 * carrier answers (/market at a carrier, /fleetcarrier) are saved as carrier snapshots by whoever
 * listens (carrier-polling.mjs), which also asks for them. No stat module reads it. It's entirely
 * optional: with it off, or the login gone, EDJT is as it was without it.
 *
 * - A login belongs to a commander with a Frontier ID (the journal's FID): the account logged in
 *   must be that commander's ("F" + Frontier's customer_id), or it isn't kept.
 * - Logging in starts here (startLogin) and finishes when Frontier sends the browser back to this
 *   EDJT's /frontier/callback, or when the address it landed on is pasted in (from another device,
 *   whose browser can't reach this computer's localhost). A login not finished in 10 minutes is
 *   dropped.
 * - The access token is kept in memory only and refreshed when it's within 5 minutes of running
 *   out, or when Frontier refuses it. A refused refresh means the login is over (25 days, revoked,
 *   or replaced by a login from another copy of EDJT): the commander is marked "login needed" and
 *   nothing more is asked until they log in again.
 * - Frontier asks for no more than about one request a minute: each endpoint can be asked once a
 *   minute per commander.
 * - The answers are kept in memory (the last 30 per commander) for the explorer.
 *
 * Changes are published as "frontier" updates, so the dashboard follows them.
 */

const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
/** Frontier ends a login 25 days after it was made (EDCD's notes; Frontier's choice). */
export const LOGIN_LIFETIME_MS = 25 * 24 * 60 * 60 * 1000;
/** An access token this close to running out is refreshed before use. */
const ACCESS_TOKEN_MARGIN_MS = 5 * 60 * 1000;
/** When Frontier doesn't say how long an access token lasts: its usual 4 hours. */
const DEFAULT_ACCESS_TOKEN_SECONDS = 4 * 60 * 60;
export const QUERY_COOLDOWN_MS = 60 * 1000;
const KEPT_RESPONSES_PER_COMMANDER = 30;
const DEFAULT_QUERY_TIMEOUT_MS = 30 * 1000;
/** A carrier's answer lists its cargo an entry per transaction, and can take a while. */
const FLEET_CARRIER_TIMEOUT_MS = 90 * 1000;
/** Answers longer than this are cut short (the explorer says so). */
const MAX_KEPT_BODY_LENGTH = 5 * 1024 * 1024;
/**
 * Bodies kept for the explorer, all commanders together: past this, the oldest bodies go (their
 * headers and the rest stay). Polling fills the kept answers too, and a carrier's can be megabytes.
 */
export const MAX_KEPT_BODIES_LENGTH = 20 * 1024 * 1024;

/** What can be asked from the explorer. /visitedstars (a zip file) is left out. */
export const FRONTIER_QUERY_PATHS = [
  { path: '/profile', description: 'Commander, current ship, every ship and where it is, last station and system.' },
  { path: '/market', description: 'The commodity market of the station last docked at.' },
  { path: '/shipyard', description: 'The shipyard and outfitting of the station last docked at.' },
  { path: '/fleetcarrier', description: 'Your fleet carrier: cargo, orders, finances, capacity, itinerary. 204 when you have none.' },
  { path: '/squadron', description: 'Your squadron, and its carrier if it has one.' },
  { path: '/communitygoals', description: 'Current community goals and your part in them.' },
  { path: '/journal', description: 'Today\'s journal, or a day\'s with /YYYY/MM/DD. 206 means only part of it came; 204 that nothing was played.', takesDate: true },
  // From the login server, not the API: to see what Frontier says about a login (which platform an
  // Epic or Steam login reports, say). Only fields known to be safe keep their values.
  { path: '/decode', description: 'Frontier\'s login server: what it says about this login (account number, platform, scope, expiry). Only fields known to be safe are shown; the rest (name, email address, the store\'s own login) say removed.', isLoginServer: true },
];

/**
 * The /decode fields whose values are shown, by path. Everything else is replaced, however deep:
 * besides the name and email address, an Epic login's answer carries the Epic login itself
 * (usr.thirdPartyResponse: live access and refresh tokens), and Frontier may add more. So it's a
 * list of what's safe, not of what isn't.
 */
const SAFE_DECODE_FIELDS = new Set([
  'iss', 'iat', 'exp', 'scope', '2fa', 'crossplay',
  'usr.customer_id', 'usr.platform', 'usr.thirdPartyPlatform', 'usr.developer', 'usr.roles', 'usr.allowedDownloads', 'usr.parent_id',
]);
const REMOVED = '(removed by EDJT)';

/**
 * A /decode answer with only SAFE_DECODE_FIELDS' values: every other field is still listed, so what
 * Frontier sends can be seen, but its value is replaced (an object's fields are listed the same way,
 * an array's items aren't). One that isn't JSON isn't kept at all, as it can't be checked.
 */
export function withoutPersonalDetails(bodyText) {
  let body;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return bodyText ? '(not JSON, so not kept: it might hold personal details)' : bodyText;
  }
  const keepSafe = (value, path) => {
    if (SAFE_DECODE_FIELDS.has(path)) return value;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, keepSafe(field, path ? `${path}.${key}` : key)]));
    }
    return REMOVED;
  };
  return JSON.stringify(keepSafe(body, ''), null, 2);
}

const JOURNAL_DATE_PATTERN = /^\/journal(\/\d{4}\/\d{2}\/\d{2})?$/;

/**
 * The query path asked for, checked against the list, or null. /journal can have a date.
 * @returns {{ path: string, base: string } | null}
 */
export function normalizeQueryPath(path) {
  const trimmed = String(path ?? '').trim().replace(/\/+$/, '');
  if (JOURNAL_DATE_PATTERN.test(trimmed)) return { path: trimmed, base: '/journal', isLoginServer: false };
  const known = FRONTIER_QUERY_PATHS.find((entry) => entry.path === trimmed);
  return known ? { path: known.path, base: known.path, isLoginServer: known.isLoginServer === true } : null;
}

/**
 * The code and state from the address Frontier sent the browser back to (pasted in), or from the
 * query of /frontier/callback. Frontier sends error (and error_description) when the player
 * cancels instead.
 */
export function readCallbackParameters(addressOrParameters) {
  let parameters = addressOrParameters;
  if (typeof addressOrParameters === 'string') {
    const text = addressOrParameters.trim();
    try {
      parameters = Object.fromEntries(new URL(text).searchParams);
    } catch {
      // Not a whole address: perhaps only its query.
      parameters = Object.fromEntries(new URLSearchParams(text.replace(/^[^?]*\?/, '')));
    }
  }
  const pick = (key) => (typeof parameters?.[key] === 'string' && parameters[key] ? parameters[key] : null);
  return { code: pick('code'), state: pick('state'), error: pick('error'), errorDescription: pick('error_description') };
}

export class FrontierApi {
  /**
   * @param {object} options
   * @param {import('node:sqlite').DatabaseSync} options.database
   * @param {import('./frontier-settings.mjs').FrontierSettings} options.frontierSettings
   * @param {{ authServer: string, liveCompanion: string, legacyCompanion: string, redirectUri: string, isMock: boolean }} options.endpoints
   * @param {import('../events/event-hub.mjs').EventHub} [options.eventHub]
   * @param {{ check: (service: string, event?: string | null) => { isOff: boolean, reason: string | null } }} [options.killSwitches]
   * @param {typeof fetch} [options.fetchFunction]  (for tests)
   * @param {() => number} [options.now]  (for tests)
   */
  constructor({ database, frontierSettings, endpoints, eventHub = null, killSwitches = null, fetchFunction = fetch, now = Date.now }) {
    this.database = database;
    this.frontierSettings = frontierSettings;
    this.endpoints = endpoints;
    this.eventHub = eventHub;
    this.killSwitches = killSwitches;
    this.fetchFunction = fetchFunction;
    this.now = now;
    /** Logins under way, by state: { commanderId, verifier, returnAddress, startedAt }. */
    this.pendingLogins = new Map();
    /** Access tokens by commander key: { accessToken, tokenType, expiresAt (ms) }. */
    this.accessTokens = new Map();
    /** Refreshes under way by commander key, so two requests share one. */
    this.refreshes = new Map();
    /** The last thing that happened with each commander's login or requests, by commander key. */
    this.lastActivity = new Map();
    /** Kept answers by commander key, newest first. */
    this.responses = new Map();
    this.nextResponseId = 1;
    /** When each "<commander key> <endpoint>" was last asked (ms). */
    this.lastQueryAt = new Map();
    /** Called with (commander, record) for every answer Frontier's API gives (addAnswerListener). */
    this.answerListeners = new Set();
  }

  /**
   * Hears every answer from Frontier's API, the explorer's included, as (commander, record): the
   * carrier snapshots are saved this way, so asking from the explorer counts too.
   * @returns {() => void} stops hearing them
   */
  addAnswerListener(listener) {
    this.answerListeners.add(listener);
    return () => this.answerListeners.delete(listener);
  }

  /** Whether EDJT may ask Frontier's API for this commander now: turned on, logged in, the login not over. */
  canAsk(commander) {
    const stored = this.frontierSettings.getCommander(commander.key);
    const killSwitch = this.killSwitches?.check('frontier') ?? { isOff: false };
    return Boolean(stored.enabled && stored.login && !stored.loginNeeded && !killSwitch.isOff && !this.isWaitingForGame(commander));
  }

  /**
   * Whether an Epic login was refused and its commander hasn't played since. Frontier only answers
   * for an Epic account while the game is running on it and for about an hour after; otherwise every
   * endpoint answers 400 "Visit the store to purchase Elite: Dangerous", even just after logging in
   * (watched 2026-12-22: answered until about an hour after a short session, then refused from then
   * on, through a token refresh). Asking then only gets refused, so EDJT waits for a journal entry
   * newer than the refusal: the game running again. The explorer can still ask. Other platforms
   * aren't held back: a refusal there isn't known to pass by itself.
   *
   * The newest entry is the commander's last_seen, which the ingester keeps as it reads (every line
   * read counts, stored or not). It's asked often (each poll, each journal update, each summary),
   * and journal_entries has no index by commander: a MAX over it read the whole table each time.
   */
  isWaitingForGame(commander) {
    const stored = this.frontierSettings.getCommander(commander.key);
    const activity = this.lastActivity.get(commander.key);
    if (stored.login?.platform !== 'epic' || activity?.kind !== 'refused' || activity.action !== 'query') return false;
    const last = this.database.prepare('SELECT last_seen FROM commanders WHERE id = ?').get(commander.id)?.last_seen;
    return !(last && Date.parse(last) > Date.parse(activity.at));
  }

  /** Checks the logins of commanders who have it on, so their status is known from the start. */
  async start() {
    for (const commander of this.listCommanders()) {
      const stored = this.frontierSettings.getCommander(commander.key);
      if (!stored.enabled || !stored.login || stored.loginNeeded) continue;
      try {
        await this.getAccessToken(commander);
      } catch (error) {
        logger.warn(`Frontier API: couldn't check CMDR ${commander.name}'s login: ${error.message}`);
      }
    }
  }

  // Oldest account first (by its first journal entry), so the Settings table keeps one order
  // instead of moving whenever another commander plays or logs in.
  listCommanders() {
    return this.database.prepare('SELECT id, commander_key AS key, fid, name FROM commanders ORDER BY first_seen IS NULL, first_seen, id').all();
  }

  findCommander(commanderId) {
    return this.database.prepare('SELECT id, commander_key AS key, fid, name FROM commanders WHERE id = ?').get(commanderId) ?? null;
  }

  /** What the dashboard shows: each commander's state, and nothing secret. */
  getSummary() {
    const killSwitch = this.killSwitches?.check('frontier') ?? { isOff: false, reason: null };
    return {
      isMock: this.endpoints.isMock === true,
      stoppedReason: killSwitch.isOff ? killSwitch.reason : null,
      queryPaths: FRONTIER_QUERY_PATHS,
      queryCooldownSeconds: QUERY_COOLDOWN_MS / 1000,
      commanders: this.listCommanders().map((commander) => this.describeCommander(commander)),
    };
  }

  describeCommander(commander) {
    const stored = this.frontierSettings.getCommander(commander.key);
    const activity = this.lastActivity.get(commander.key) ?? null;
    const loggedInAt = stored.login?.loggedInAt ?? null;
    let status;
    if (!stored.login) status = 'logged-out';
    else if (stored.loginNeeded) status = 'login-needed';
    else if (activity && !activity.ok) status = 'problem';
    else if (activity?.ok) status = 'connected';
    else status = 'unchecked';
    const lastQueries = Object.fromEntries([...this.lastQueryAt]
      .filter(([key]) => key.startsWith(`${commander.key} `))
      .map(([key, at]) => [key.slice(commander.key.length + 1), new Date(at).toISOString()]));
    return {
      id: commander.id,
      name: commander.name,
      // A login is matched to the commander by their FID, so one without can't have one.
      canLogIn: Boolean(commander.fid),
      enabled: stored.enabled,
      status,
      login: stored.login ? {
        platform: stored.login.platform ?? null,
        loggedInAt,
        refreshedAt: stored.login.refreshedAt ?? null,
        endsAt: loggedInAt ? new Date(Date.parse(loggedInAt) + LOGIN_LIFETIME_MS).toISOString() : null,
      } : null,
      loginNeeded: stored.loginNeeded,
      isWaitingForGame: this.isWaitingForGame(commander),
      isLoggingIn: [...this.pendingLogins.values()].some((pending) => pending.commanderId === commander.id && !this.isExpired(pending)),
      lastActivity: activity,
      lastQueries,
    };
  }

  // Logging in --------------------------------------------------------------------------------------

  /**
   * Starts a login for a commander: the address of Frontier's login page to open. Frontier sends
   * the browser to the forwarding page (endpoints.redirectUri), which passes it on to returnAddress.
   * @param {number} commanderId
   * @param {{ returnAddress: string }} options  this EDJT's /frontier/callback, as the browser
   *   reaches it (frontier-endpoints.mjs frontierReturnAddress)
   * @returns {{ authorizeUrl: string, returnAddress: string }}
   */
  startLogin(commanderId, { returnAddress }) {
    const commander = this.requireCommander(commanderId);
    if (!commander.fid) throw new FrontierError(`CMDR ${commander.name}'s journals don't give a Frontier ID, so a login can't be matched to them.`, { kind: 'refused' });
    this.dropExpiredLogins();
    // One login at a time per commander: starting again replaces the last.
    for (const [state, pending] of this.pendingLogins) if (pending.commanderId === commanderId) this.pendingLogins.delete(state);
    const secrets = createLoginSecrets(returnAddress);
    this.pendingLogins.set(secrets.state, { commanderId, verifier: secrets.verifier, returnAddress, startedAt: this.now() });
    const authorizeUrl = buildAuthorizeUrl({
      authServer: this.endpoints.authServer,
      redirectUri: this.endpoints.redirectUri,
      challenge: secrets.challenge,
      state: secrets.state,
      // The stand-in's login page offers the commander's own account first.
      extraParameters: this.endpoints.isMock ? { mock_customer_id: commander.fid.replace(/^F/, '') } : {},
    });
    this.publish();
    return { authorizeUrl, returnAddress };
  }

  /** Stops a login under way (the dialog closed). */
  cancelLogin(commanderId) {
    for (const [state, pending] of this.pendingLogins) if (pending.commanderId === commanderId) this.pendingLogins.delete(state);
    this.publish();
  }

  /**
   * Finishes a login with what Frontier sent the browser back with.
   * @param {{ code: string | null, state: string | null, error?: string | null, errorDescription?: string | null }} parameters
   * @returns {Promise<{ id: number, name: string }>} the commander logged in
   */
  async completeLogin({ code, state, error = null, errorDescription = null }) {
    this.dropExpiredLogins();
    const pending = state ? this.pendingLogins.get(state) : null;
    if (!pending) throw new FrontierError('This login isn\'t one EDJT is waiting for: it was finished already, took longer than 10 minutes, or was started again. Start a new one.', { kind: 'refused' });
    // A code works once, so the login is over whatever happens next.
    this.pendingLogins.delete(state);
    const commander = this.requireCommander(pending.commanderId);
    try {
      if (error) {
        throw new FrontierError(error === 'access_denied' ? 'The login was cancelled at Frontier.' : `Frontier didn't log in: ${errorDescription ?? error}.`, { kind: 'refused' });
      }
      if (!code) throw new FrontierError('That address has no login code in it. Paste the whole address the browser went to after approving.', { kind: 'refused' });
      const tokens = await exchangeCode({ authServer: this.endpoints.authServer, code, verifier: pending.verifier, redirectUri: this.endpoints.redirectUri, fetchFunction: this.fetchFunction });
      const account = await decodeToken({ authServer: this.endpoints.authServer, accessToken: tokens.accessToken, tokenType: tokens.tokenType, fetchFunction: this.fetchFunction });
      if (`F${account.customerId}` !== commander.fid) {
        const other = this.database.prepare('SELECT name FROM commanders WHERE fid = ?').get(`F${account.customerId}`);
        throw new FrontierError(`That Frontier account is ${other ? `CMDR ${other.name}'s` : 'another commander\'s'}, not CMDR ${commander.name}'s. Log in with CMDR ${commander.name}'s account.`, { kind: 'refused' });
      }
      if (!tokens.refreshToken) throw new FrontierError('Frontier didn\'t give a refresh token, so the login couldn\'t be kept.', { kind: 'refused' });
      const loggedInAt = new Date(this.now()).toISOString();
      await this.frontierSettings.saveLogin(commander.key, { refreshToken: tokens.refreshToken, customerId: account.customerId, platform: account.platform, loggedInAt });
      // Logging in is asking for it, so it's turned on (as a first API key turns reporting on).
      this.frontierSettings.setEnabled(commander.key, true);
      this.rememberAccessToken(commander.key, tokens, account.expiresAt);
      this.recordActivity(commander.key, { action: 'login', ok: true });
      logger.info(`Frontier API: CMDR ${commander.name} logged in (${account.platform ?? 'unknown platform'}).`);
      return { id: commander.id, name: commander.name };
    } catch (loginError) {
      this.recordActivity(commander.key, { action: 'login', ok: false, error: loginError });
      throw loginError;
    } finally {
      this.publish();
    }
  }

  /** Forgets a commander's login. Frontier itself keeps the approval until it's removed there. */
  logout(commanderId) {
    const commander = this.requireCommander(commanderId);
    this.frontierSettings.removeLogin(commander.key);
    this.accessTokens.delete(commander.key);
    this.lastActivity.delete(commander.key);
    this.responses.delete(commander.key);
    this.publish();
  }

  setEnabled(commanderId, isEnabled) {
    const commander = this.requireCommander(commanderId);
    this.frontierSettings.setEnabled(commander.key, isEnabled);
    this.publish();
  }

  // Tokens ------------------------------------------------------------------------------------------

  /**
   * A working access token for the commander, refreshed when it's close to running out.
   * @returns {Promise<{ accessToken: string, tokenType: string }>}
   */
  async getAccessToken(commander, { forceRefresh = false } = {}) {
    const current = this.accessTokens.get(commander.key);
    if (!forceRefresh && current && current.expiresAt - ACCESS_TOKEN_MARGIN_MS > this.now()) return current;
    if (this.refreshes.has(commander.key)) return this.refreshes.get(commander.key);
    const refresh = this.refresh(commander).finally(() => this.refreshes.delete(commander.key));
    this.refreshes.set(commander.key, refresh);
    return refresh;
  }

  async refresh(commander) {
    const stored = this.frontierSettings.getCommander(commander.key);
    if (!stored.login) throw new FrontierError(`CMDR ${commander.name} isn't logged in to Frontier.`, { kind: 'login-needed' });
    if (stored.loginNeeded) throw new FrontierError(stored.loginNeeded.reason, { kind: 'login-needed' });
    const refreshToken = await this.frontierSettings.getRefreshToken(commander.key);
    if (!refreshToken) {
      return this.endLogin(commander, new FrontierError('The saved login can\'t be read on this computer (settings copied from another one?).', { kind: 'login-needed' }));
    }
    try {
      const tokens = await refreshTokens({ authServer: this.endpoints.authServer, refreshToken, fetchFunction: this.fetchFunction });
      const refreshedAt = new Date(this.now()).toISOString();
      if (tokens.refreshToken) await this.frontierSettings.saveRefreshToken(commander.key, tokens.refreshToken, refreshedAt);
      const token = this.rememberAccessToken(commander.key, tokens, null);
      this.recordActivity(commander.key, { action: 'refresh', ok: true });
      return token;
    } catch (error) {
      if (error.kind === 'login-needed') return this.endLogin(commander, error);
      this.recordActivity(commander.key, { action: 'refresh', ok: false, error });
      throw error;
    } finally {
      this.publish();
    }
  }

  /** Marks the commander's login as over, and throws the reason. */
  endLogin(commander, error) {
    this.accessTokens.delete(commander.key);
    this.frontierSettings.setLoginNeeded(commander.key, error.message, new Date(this.now()).toISOString());
    this.recordActivity(commander.key, { action: 'refresh', ok: false, error });
    logger.warn(`Frontier API: CMDR ${commander.name} needs to log in again: ${error.message}`);
    this.publish();
    throw error;
  }

  rememberAccessToken(commanderKey, tokens, expiresAt) {
    const expiresAtMs = expiresAt ? Date.parse(expiresAt) : this.now() + (tokens.expiresInSeconds ?? DEFAULT_ACCESS_TOKEN_SECONDS) * 1000;
    const token = { accessToken: tokens.accessToken, tokenType: tokens.tokenType ?? 'Bearer', expiresAt: expiresAtMs };
    this.accessTokens.set(commanderKey, token);
    return token;
  }

  // Asking ------------------------------------------------------------------------------------------

  /**
   * Asks Frontier's API one of FRONTIER_QUERY_PATHS for a commander, and keeps the answer.
   * Throws a FrontierError when it can't (with code 'cooldown' and retryAfterSeconds when asked
   * again too soon).
   */
  async query(commanderId, requestedPath) {
    const commander = this.requireCommander(commanderId);
    const target = normalizeQueryPath(requestedPath);
    if (!target) throw new FrontierError('That isn\'t one of the endpoints EDJT polls.', { kind: 'refused' });
    const stored = this.frontierSettings.getCommander(commander.key);
    if (!stored.enabled) throw new FrontierError(`The Frontier API is off for CMDR ${commander.name}.`, { kind: 'refused' });
    const killSwitch = this.killSwitches?.check('frontier', target.base) ?? { isOff: false };
    if (killSwitch.isOff) throw new FrontierError(`Polling Frontier API is switched off: ${killSwitch.reason}`, { kind: 'refused' });
    const cooldownKey = `${commander.key} ${target.base}`;
    const sinceLast = this.now() - (this.lastQueryAt.get(cooldownKey) ?? -Infinity);
    if (sinceLast < QUERY_COOLDOWN_MS) {
      const retryAfterSeconds = Math.ceil((QUERY_COOLDOWN_MS - sinceLast) / 1000);
      throw Object.assign(new FrontierError(`Frontier asks for no more than one request a minute: ${target.base} can be asked again in ${retryAfterSeconds} s.`, { kind: 'refused' }), { code: 'cooldown', retryAfterSeconds });
    }
    this.lastQueryAt.set(cooldownKey, this.now());

    const host = target.isLoginServer ? this.endpoints.authServer
      : this.isLegacy(commander) ? this.endpoints.legacyCompanion : this.endpoints.liveCompanion;
    const timeoutMs = target.base === '/fleetcarrier' ? FLEET_CARRIER_TIMEOUT_MS : DEFAULT_QUERY_TIMEOUT_MS;
    try {
      let token = await this.getAccessToken(commander);
      let result = await this.request(host, target.path, token, timeoutMs);
      // 401 (or 422 from older servers): the access token wasn't taken. One new one, then give up.
      if (result.response.status === 401 || result.response.status === 422) {
        token = await this.getAccessToken(commander, { forceRefresh: true });
        result = await this.request(host, target.path, token, timeoutMs);
        if (result.response.status === 401 || result.response.status === 422) {
          this.endLogin(commander, new FrontierError('Frontier API refused the login even after refreshing it.', { kind: 'login-needed', httpStatus: result.response.status }));
        }
      }
      // Before it's kept or shown anywhere.
      if (target.isLoginServer) result.bodyText = withoutPersonalDetails(result.bodyText);
      const record = await this.keepResponse(commander, target.path, result);
      const status = result.response.status;
      if (status === 418) {
        this.recordActivity(commander.key, { action: 'query', path: target.path, ok: false, httpStatus: status, error: new FrontierError('Frontier API is down for maintenance.', { kind: 'maintenance', httpStatus: status }) });
      } else if (status >= 500) {
        this.recordActivity(commander.key, { action: 'query', path: target.path, ok: false, httpStatus: status, error: new FrontierError(`Frontier API had a problem (${status}).`, { kind: 'unreachable', httpStatus: status }) });
      } else if (status >= 400 && status !== 404) {
        // Refused, with the login working: an Epic account once got 400 "Please visit the store to
        // purchase Elite: Dangerous" (HTML) for every endpoint, the morning after it worked.
        const said = result.bodyText.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, 200);
        this.recordActivity(commander.key, { action: 'query', path: target.path, ok: false, httpStatus: status, error: new FrontierError(`Frontier API refused ${target.path} (${status})${said ? `: "${said}"` : '.'}`, { kind: 'refused', httpStatus: status }) });
      } else {
        // Anything else is Frontier answering: the login works, whatever the answer says.
        this.recordActivity(commander.key, { action: 'query', path: target.path, ok: true, httpStatus: status });
      }
      for (const listener of this.answerListeners) {
        try {
          listener(commander, record);
        } catch (listenerError) {
          logger.error(`Frontier API: handling the answer to ${target.path} failed:`, listenerError);
        }
      }
      return record;
    } catch (error) {
      if (error instanceof FrontierError && error.kind !== 'login-needed') this.recordActivity(commander.key, { action: 'query', path: target.path, ok: false, error });
      throw error;
    } finally {
      this.publish();
    }
  }

  async request(host, path, token, timeoutMs) {
    const startedAt = this.now();
    let response;
    try {
      response = await frontierFetch(`${host}${path}`, {
        fetchFunction: this.fetchFunction,
        headers: { Authorization: `${token.tokenType} ${token.accessToken}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new FrontierError(error.message.replace('login server', 'API'), { kind: 'unreachable' });
    }
    const bodyText = await response.text().catch(() => '');
    return { response, bodyText, startedAt, durationMs: this.now() - startedAt };
  }

  async keepResponse(commander, path, { response, bodyText, startedAt, durationMs }) {
    const record = {
      id: this.nextResponseId++,
      commanderId: commander.id,
      path,
      requestedAt: new Date(startedAt).toISOString(),
      durationMs,
      httpStatus: response.status,
      statusText: response.statusText,
      // Every header, for working out how Frontier caches what it sends (Date, Age, Cache-Control...).
      headers: Object.fromEntries(response.headers),
      contentType: response.headers.get('content-type'),
      size: bodyText.length,
      isCut: bodyText.length > MAX_KEPT_BODY_LENGTH,
      body: bodyText.length > MAX_KEPT_BODY_LENGTH ? bodyText.slice(0, MAX_KEPT_BODY_LENGTH) : bodyText,
    };
    const kept = [record, ...(this.responses.get(commander.key) ?? [])].slice(0, KEPT_RESPONSES_PER_COMMANDER);
    this.responses.set(commander.key, kept);
    this.forgetOldBodies();
    return record;
  }

  /**
   * Keeps the newest bodies, of every commander, up to MAX_KEPT_BODIES_LENGTH; older ones are
   * dropped (isBodyDropped). Only the explorer reads kept bodies: polling has its answer already.
   */
  forgetOldBodies() {
    const withBodies = [...this.responses.values()].flat().filter((record) => record.body).sort((a, b) => b.id - a.id);
    let keptLength = 0;
    for (const record of withBodies) {
      keptLength += record.body.length;
      // The newest is always kept whole (it's at most MAX_KEPT_BODY_LENGTH).
      if (keptLength > MAX_KEPT_BODIES_LENGTH && record !== withBodies[0]) {
        record.body = null;
        record.isBodyDropped = true;
      }
    }
  }

  /** The kept answers for a commander, newest first, without their bodies. */
  listResponses(commanderId) {
    const commander = this.requireCommander(commanderId);
    return (this.responses.get(commander.key) ?? []).map(({ body: _body, headers: _headers, ...summary }) => summary);
  }

  getResponse(responseId) {
    for (const kept of this.responses.values()) {
      const record = kept.find((candidate) => candidate.id === responseId);
      if (record) return record;
    }
    return null;
  }

  /** Whether the commander last played in the Legacy galaxy, which has its own API host. */
  isLegacy(commander) {
    const row = this.database.prepare('SELECT is_legacy FROM journal_files WHERE commander_id = ? AND last_timestamp IS NOT NULL ORDER BY last_timestamp DESC LIMIT 1').get(commander.id);
    return row?.is_legacy === 1;
  }

  // Helpers -----------------------------------------------------------------------------------------

  requireCommander(commanderId) {
    const commander = this.findCommander(commanderId);
    if (!commander) throw Object.assign(new FrontierError('There is no such commander.', { kind: 'refused' }), { code: 'not-found' });
    return commander;
  }

  isExpired(pending) {
    return this.now() - pending.startedAt > LOGIN_TIMEOUT_MS;
  }

  dropExpiredLogins() {
    for (const [state, pending] of this.pendingLogins) if (this.isExpired(pending)) this.pendingLogins.delete(state);
  }

  recordActivity(commanderKey, { action, path = null, ok, httpStatus = null, error = null }) {
    this.lastActivity.set(commanderKey, {
      action,
      path,
      ok,
      at: new Date(this.now()).toISOString(),
      httpStatus: httpStatus ?? error?.httpStatus ?? null,
      kind: error?.kind ?? null,
      message: error?.message ?? null,
    });
  }

  publish() {
    this.eventHub?.publish('frontier', {});
  }
}
