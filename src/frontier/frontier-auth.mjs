import { createHash, randomBytes } from 'node:crypto';
import { FRONTIER_CLIENT_ID, FRONTIER_USER_AGENT } from './frontier-endpoints.mjs';

/**
 * Logging in to Frontier (OAuth 2 with PKCE), as Frontier's developer docs and EDCD's notes
 * (github.com/EDCD/FDevIDs, "Frontier API") describe it:
 *
 * 1. The browser goes to <auth server>/auth with EDJT's client ID, the scopes "auth capi", a
 *    random state, and a challenge: the SHA-256 of a random verifier EDJT keeps.
 * 2. The player logs in and approves; Frontier sends the browser back to the redirect address with
 *    a code and the state.
 * 3. EDJT trades the code and the verifier for an access token (4 hours) and a refresh token at
 *    <auth server>/token. Without the verifier the code is useless, which is why a code pasted in
 *    from another device is safe to accept.
 * 4. <auth server>/decode says whose account it is (customer_id, which the journal's FID is
 *    "F" + customer_id) and when the access token runs out.
 *
 * Each refresh gives a new refresh token, and refresh tokens stop working 25 days after the
 * login: the player then logs in again. No audience is sent, so Frontier offers every way it has
 * to log in (Frontier, Steam, Epic, consoles).
 */

const REQUEST_TIMEOUT_MS = 30 * 1000;

/**
 * Why a Frontier request didn't work, sorted by what to do about it:
 * - login-needed: the login has ended (expired, revoked, replaced by a login elsewhere); the
 *   player logs in again.
 * - unreachable: no answer (offline, Frontier down, a firewall); try again later.
 * - maintenance: Frontier says it's down for maintenance (418).
 * - refused: Frontier answered, but not with what was asked for.
 */
export class FrontierError extends Error {
  /**
   * @param {string} message
   * @param {{ kind: 'login-needed' | 'unreachable' | 'maintenance' | 'refused', httpStatus?: number | null }} details
   */
  constructor(message, { kind, httpStatus = null }) {
    super(message);
    this.name = 'FrontierError';
    this.kind = kind;
    this.httpStatus = httpStatus;
  }
}

/** Base64url without padding (RFC 7636). */
function base64Url(bytes) {
  return Buffer.from(bytes).toString('base64url');
}

/**
 * A new login's secrets: the verifier (kept by EDJT), its challenge (sent to Frontier) and the
 * state that comes back with the code. The state ends with the address to come back to
 * (<random>.<address, base64url>), which the forwarding page Frontier sends the browser to reads
 * (pages/frontier-callback.html). Only the random part is secret; the address is no secret.
 * @param {string} returnAddress  this EDJT's /frontier/callback (frontier-endpoints.mjs frontierReturnAddress)
 */
export function createLoginSecrets(returnAddress) {
  const verifier = base64Url(randomBytes(32));
  return {
    verifier,
    challenge: base64Url(createHash('sha256').update(verifier).digest()),
    state: `${base64Url(randomBytes(32))}.${base64Url(Buffer.from(returnAddress))}`,
  };
}

/** The address of Frontier's login page for a new login. */
export function buildAuthorizeUrl({ authServer, redirectUri, challenge, state, clientId = FRONTIER_CLIENT_ID, extraParameters = {} }) {
  const parameters = new URLSearchParams({
    response_type: 'code',
    scope: 'auth capi',
    client_id: clientId,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    redirect_uri: redirectUri,
    ...extraParameters,
  });
  return `${authServer}/auth?${parameters}`;
}

/**
 * A request to Frontier with EDJT's User-Agent and a timeout. A request that gets no answer
 * throws an unreachable FrontierError.
 */
export async function frontierFetch(url, { fetchFunction = fetch, ...options } = {}) {
  try {
    return await fetchFunction(url, {
      ...options,
      headers: { 'User-Agent': FRONTIER_USER_AGENT, ...options.headers },
      signal: options.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    const reason = error.name === 'TimeoutError' ? 'didn\'t answer in time' : 'couldn\'t be reached';
    throw new FrontierError(`Frontier's login server ${reason}.`, { kind: 'unreachable' });
  }
}

/** POSTs a form to <auth server>/token and returns the tokens. */
async function requestTokens(authServer, form, { fetchFunction, isRefresh }) {
  const response = await frontierFetch(`${authServer}/token`, {
    fetchFunction,
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(form).toString(),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || typeof body?.access_token !== 'string') {
    // A refused refresh means the login is over: Frontier gives 401 (or 400 for an unknown token).
    if (isRefresh && response.status >= 400 && response.status < 500) {
      throw new FrontierError('Frontier API token expired.', { kind: 'login-needed', httpStatus: response.status });
    }
    if (response.status >= 500) throw new FrontierError(`Frontier's login server had a problem (${response.status}).`, { kind: 'unreachable', httpStatus: response.status });
    throw new FrontierError(`Frontier API refused the login (${response.status}${body?.message ? `: ${body.message}` : ''}).`, { kind: 'refused', httpStatus: response.status });
  }
  return {
    accessToken: body.access_token,
    refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : null,
    tokenType: typeof body.token_type === 'string' ? body.token_type : 'Bearer',
    expiresInSeconds: Number.isFinite(body.expires_in) ? body.expires_in : null,
  };
}

/** Trades the code from the redirect, and the login's verifier, for tokens. */
export function exchangeCode({ authServer, code, verifier, redirectUri, clientId = FRONTIER_CLIENT_ID, fetchFunction }) {
  return requestTokens(authServer, {
    grant_type: 'authorization_code',
    client_id: clientId,
    code_verifier: verifier,
    code,
    redirect_uri: redirectUri,
  }, { fetchFunction, isRefresh: false });
}

/** A new access token (and refresh token) from a refresh token. */
export function refreshTokens({ authServer, refreshToken, clientId = FRONTIER_CLIENT_ID, fetchFunction }) {
  return requestTokens(authServer, { grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken }, { fetchFunction, isRefresh: true });
}

/**
 * Whose account an access token is for, and when it runs out. /decode also gives the account's
 * name and email address: those are dropped here and never kept.
 * @returns {Promise<{ customerId: string, platform: string | null, expiresAt: string | null }>}
 */
export async function decodeToken({ authServer, accessToken, tokenType = 'Bearer', fetchFunction }) {
  const response = await frontierFetch(`${authServer}/decode`, {
    fetchFunction,
    headers: { Authorization: `${tokenType} ${accessToken}`, Accept: 'application/json' },
  });
  const body = await response.json().catch(() => null);
  const customerId = body?.usr?.customer_id;
  if (!response.ok || (typeof customerId !== 'string' && typeof customerId !== 'number')) {
    throw new FrontierError(`Frontier didn't say whose account this is (${response.status}).`, { kind: response.status === 401 ? 'login-needed' : 'refused', httpStatus: response.status });
  }
  // An Epic (or Steam) login is a Frontier account linked to the store's: usr.platform says
  // "frontier", and thirdPartyPlatform says which store it came through ("epic"). The store's own
  // user ID (thirdPartyUserId) isn't kept.
  const thirdPartyPlatform = typeof body.usr.thirdPartyPlatform === 'string' && body.usr.thirdPartyPlatform ? body.usr.thirdPartyPlatform : null;
  return {
    customerId: String(customerId),
    platform: thirdPartyPlatform ?? (typeof body.usr.platform === 'string' ? body.usr.platform : null),
    expiresAt: Number.isFinite(body.exp) ? new Date(body.exp * 1000).toISOString() : null,
  };
}
