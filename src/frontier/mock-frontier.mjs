import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

/**
 * A stand-in for Frontier's login server and API, served by the reporting stand-ins' server
 * (reporting/mock-servers.mjs) under /frontier, so the development server and the tests never
 * touch a real Frontier account.
 *
 * - GET  /frontier/auth-server/auth: a login page in place of Frontier's. It offers the account
 *   EDJT asks for (EDJT adds mock_customer_id when talking to the stand-in), the platform, and how
 *   long the access token and the login last, so expiry and logging in again can be tried in
 *   minutes rather than hours and days. Approving sends the browser back with a code, as Frontier
 *   does; cancelling sends error=access_denied.
 * - POST /frontier/auth-server/token: codes (with the PKCE verifier checked) and refresh tokens for
 *   tokens. Each refresh gives a new refresh token and the old one stops working.
 * - GET  /frontier/auth-server/decode: whose token it is, with made-up personal details (EDJT must
 *   drop them).
 * - GET  /frontier/auth-server/control: ends every login (as revoking EDJT at Frontier would), and
 *   makes the API answer as if under maintenance (418), broken (500), or refusing the account (400,
 *   as an Epic login once got for every endpoint while its login still refreshed).
 * - GET  /frontier/companion/<endpoint> (and legacy-companion): made-up answers, 401 without a
 *   working access token.
 * - GET  /frontier/forwarding/frontier-callback.html: the forwarding page from pages/, the stand-in's
 *   redirect address, in place of the one on GitHub Pages.
 */

const DEFAULT_ACCESS_SECONDS = 4 * 60 * 60;
const DEFAULT_LOGIN_SECONDS = 25 * 24 * 60 * 60;
const ACCESS_CHOICES = [[DEFAULT_ACCESS_SECONDS, '4 hours (Frontier\'s)'], [120, '2 minutes'], [30, '30 seconds']];
const LOGIN_CHOICES = [[DEFAULT_LOGIN_SECONDS, '25 days (Frontier\'s)'], [600, '10 minutes'], [120, '2 minutes']];
const PLATFORMS = ['frontier', 'steam', 'epic'];

function base64Url(bytes) {
  return Buffer.from(bytes).toString('base64url');
}

/**
 * The page on GitHub Pages that Frontier sends logins to, read from the repository so the
 * development server and the tests go through the very page that's published. Only there when
 * running from the source.
 */
function forwardingPage() {
  try {
    const page = readFileSync(new URL('../../pages/frontier-callback.html', import.meta.url), 'utf8');
    return { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' }, body: page };
  } catch {
    return { status: 404, body: 'The forwarding page (pages/frontier-callback.html) is only served when running from the source.' };
  }
}

function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

export function createMockFrontier({ now = Date.now } = {}) {
  /** Codes waiting to be traded: { challenge, redirectUri, customerId, platform, accessSeconds, loginSeconds }. */
  const codes = new Map();
  /** Refresh tokens: { customerId, platform, accessSeconds, loginEndsAt }. */
  const refreshTokens = new Map();
  /** Access tokens: { customerId, platform, expiresAt }. */
  const accessTokens = new Map();
  /** How the API answers: normal, maintenance (418), broken (500) or refusing (400). */
  let apiMode = 'normal';

  function issueTokens(login) {
    const accessToken = `mock-access-${base64Url(randomBytes(12))}`;
    const refreshToken = `mock-refresh-${base64Url(randomBytes(12))}`;
    accessTokens.set(accessToken, { customerId: login.customerId, platform: login.platform, expiresAt: now() + login.accessSeconds * 1000 });
    refreshTokens.set(refreshToken, login);
    return { status: 200, body: { access_token: accessToken, refresh_token: refreshToken, token_type: 'Bearer', expires_in: login.accessSeconds } };
  }

  function findAccessToken(record) {
    const token = String(record.headers.authorization ?? '').replace(/^Bearer /, '');
    const access = accessTokens.get(token);
    return access && access.expiresAt > now() ? access : null;
  }

  function loginPage(query) {
    const field = (name) => `<input type="hidden" name="${name}" value="${escapeHtml(query.get(name))}">`;
    const options = (choices) => choices.map(([value, label]) => `<option value="${value}">${escapeHtml(label)}</option>`).join('');
    return `<!doctype html><html><head><meta charset="utf-8"><title>Frontier login (stand-in)</title>
<style>body{font:15px system-ui;background:#111;color:#ddd;max-width:34rem;margin:3rem auto;padding:0 1rem}
label{display:block;margin:.8rem 0}input,select{display:block;box-sizing:border-box;margin-top:.3rem;padding:.3rem;width:100%}
button{margin:1rem .5rem 0 0;padding:.5rem 1rem}.note{color:#e9a23b}</style></head><body>
<h1>Frontier login</h1><p class="note">A stand-in for Frontier's login page (EDJT's test copy). No real account is used.</p>
<form method="post" action="approve">
${['redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'client_id'].map(field).join('\n')}
<label>Account number (Frontier customer_id; the journal's FID without the F)
<input name="customer_id" value="${escapeHtml(query.get('mock_customer_id') ?? '1234567')}"></label>
<label>Logged in with<select name="platform">${PLATFORMS.map((platform) => `<option>${platform}</option>`).join('')}</select></label>
<label>Access token lasts<select name="access_seconds">${options(ACCESS_CHOICES)}</select></label>
<label>Login lasts (refreshing stops working after)<select name="login_seconds">${options(LOGIN_CHOICES)}</select></label>
<button name="decision" value="approve">Approve</button><button name="decision" value="cancel">Cancel</button>
</form><p><a href="control" style="color:#8ab">Stand-in controls</a></p></body></html>`;
  }

  function controlPage(message = '') {
    return `<!doctype html><html><head><meta charset="utf-8"><title>Frontier stand-in controls</title>
<style>body{font:15px system-ui;background:#111;color:#ddd;max-width:34rem;margin:3rem auto;padding:0 1rem}button{margin:.3rem .5rem .3rem 0;padding:.5rem 1rem}</style></head><body>
<h1>Frontier stand-in</h1>${message ? `<p><strong>${escapeHtml(message)}</strong></p>` : ''}
<p>Logins: ${refreshTokens.size} refresh token(s), ${accessTokens.size} access token(s). The API answers: <strong>${apiMode}</strong>.</p>
<form method="post" action="control">
<button name="action" value="revoke">End every login</button>
<button name="action" value="expire-access">Expire access tokens</button><br>
<button name="action" value="normal">API normal</button>
<button name="action" value="maintenance">API under maintenance (418)</button>
<button name="action" value="broken">API broken (500)</button>
<button name="action" value="refusing">API refuses the account (400)</button>
</form></body></html>`;
  }

  function handleAuthServer(record, pathName, query) {
    if (record.method === 'GET' && pathName === '/auth') return { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' }, body: loginPage(query) };
    if (record.method === 'POST' && pathName === '/approve') {
      const form = record.body ?? {};
      const target = new URL(form.redirect_uri);
      if (form.decision !== 'approve') {
        target.search = new URLSearchParams({ error: 'access_denied', error_description: 'The user cancelled', state: form.state ?? '' }).toString();
      } else {
        const code = `mock-code-${base64Url(randomBytes(12))}`;
        codes.set(code, {
          challenge: form.code_challenge,
          redirectUri: form.redirect_uri,
          customerId: String(form.customer_id ?? '').trim(),
          platform: PLATFORMS.includes(form.platform) ? form.platform : 'frontier',
          accessSeconds: Number(form.access_seconds) || DEFAULT_ACCESS_SECONDS,
          loginSeconds: Number(form.login_seconds) || DEFAULT_LOGIN_SECONDS,
        });
        target.search = new URLSearchParams({ code, state: form.state ?? '' }).toString();
      }
      return { status: 302, headers: { Location: target.toString(), 'Content-Type': 'text/plain' }, body: 'Redirecting' };
    }
    if (record.method === 'POST' && pathName === '/token') {
      const form = record.body ?? {};
      if (form.grant_type === 'authorization_code') {
        const pending = codes.get(form.code);
        codes.delete(form.code);
        const challenge = form.code_verifier ? base64Url(createHash('sha256').update(form.code_verifier).digest()) : null;
        if (!pending || pending.challenge !== challenge || pending.redirectUri !== form.redirect_uri) {
          return { status: 401, body: { message: 'An error occured.', logref: 'mock' } };
        }
        return issueTokens({ ...pending, loginEndsAt: now() + pending.loginSeconds * 1000 });
      }
      if (form.grant_type === 'refresh_token') {
        const login = refreshTokens.get(form.refresh_token);
        // The old refresh token stops working either way.
        refreshTokens.delete(form.refresh_token);
        if (!login || login.loginEndsAt <= now()) return { status: 401, body: { message: 'Refresh token expired' } };
        return issueTokens(login);
      }
      return { status: 400, body: { message: 'Unknown grant_type' } };
    }
    if (record.method === 'GET' && pathName === '/decode') {
      const access = findAccessToken(record);
      if (!access) return { status: 401, body: { message: 'Invalid token' } };
      return {
        status: 200,
        body: {
          iss: 'https://auth.frontierstore.net',
          // As Frontier answers: a Steam or Epic login is a linked Frontier account, the store in thirdPartyPlatform.
          usr: {
            customer_id: access.customerId,
            firstname: 'Mock',
            lastname: 'Pilot',
            email: 'mock.pilot@example.invalid',
            platform: 'frontier',
            // An Epic login's answer carries the Epic login itself, tokens included: EDJT must never keep them.
            ...(access.platform !== 'frontier' && {
              thirdPartyResponse: { token_type: 'bearer', access_token: 'mock-store-access-token', refresh_token: 'mock-store-refresh-token', account_id: 'mock-store-user-0001' },
              thirdPartyUserId: 'mock-store-user-0001',
              thirdPartyPlatform: access.platform,
            }),
            mfa: { email_enabled: 'mock.pilot@example.invalid', totp_enabled: false },
          },
          iat: Math.floor((access.expiresAt - DEFAULT_ACCESS_SECONDS * 1000) / 1000),
          exp: Math.floor(access.expiresAt / 1000),
          scope: 'auth capi',
        },
      };
    }
    if (pathName === '/control') {
      if (record.method === 'POST') {
        const action = record.body?.action;
        if (action === 'revoke') refreshTokens.clear();
        if (action === 'revoke' || action === 'expire-access') accessTokens.clear();
        if (['normal', 'maintenance', 'broken', 'refusing'].includes(action)) apiMode = action;
        return { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' }, body: controlPage(`Done: ${action}.`) };
      }
      return { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' }, body: controlPage() };
    }
    return { status: 404, body: 'Not found' };
  }

  function handleCompanion(record, pathName) {
    const access = findAccessToken(record);
    if (!access) return { status: 401, body: { message: 'Unauthorized' } };
    if (apiMode === 'maintenance') return { status: 418, body: { message: 'Down for maintenance' } };
    if (apiMode === 'broken') return { status: 500, body: { message: 'Internal Server Error' } };
    // What the real one sent, HTML and all.
    if (apiMode === 'refusing') return { status: 400, headers: { 'Content-Type': 'text/html;charset=UTF-8' }, body: 'Please <a class="alert-link" href="https://frontierstore.net/">Visit the store</a> to purchase Elite: Dangerous.' };
    const headers = { 'Cache-Control': 'no-cache, private' };
    const journalMatch = pathName.match(/^\/journal(?:\/(\d{4})\/(\d{2})\/(\d{2}))?$/);
    if (journalMatch) {
      const day = journalMatch[1] ? `${journalMatch[1]}-${journalMatch[2]}-${journalMatch[3]}` : new Date(now()).toISOString().slice(0, 10);
      // Played on even days only, so 204 can be seen too.
      if (Number(day.slice(-2)) % 2 === 1) return { status: 204, headers, body: '' };
      const lines = [
        { timestamp: `${day}T18:00:00Z`, event: 'Fileheader', part: 1, language: 'English/UK', Odyssey: true, gameversion: '4.3.0.0', build: 'r321000/r0 ' },
        { timestamp: `${day}T18:00:05Z`, event: 'Commander', FID: `F${access.customerId}`, Name: 'MOCK COMMANDER' },
        { timestamp: `${day}T18:00:06Z`, event: 'LoadGame', FID: `F${access.customerId}`, Commander: 'MOCK COMMANDER', Ship: 'python', Credits: 123456789 },
        { timestamp: `${day}T18:01:00Z`, event: 'Location', StarSystem: 'Shinrarta Dezhra', SystemAddress: 3932277478106, Docked: true },
      ];
      return { status: 200, headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' }, body: lines.map((line) => JSON.stringify(line)).join('\n') };
    }
    const answers = {
      '/profile': () => ({
        commander: { id: Number(access.customerId), name: 'MOCK COMMANDER', credits: 123456789, debt: 0, docked: true, alive: true, currentShipId: 1, rank: { combat: 8, trade: 8, explore: 8 } },
        lastSystem: { id: 3932277478106, name: 'Shinrarta Dezhra', faction: 'independent' },
        lastStarport: { id: 128666762, name: 'Jameson Memorial', faction: 'Pilots Federation Local Branch', services: { commodities: 'ok', shipyard: 'ok', outfitting: 'ok' } },
        ship: { id: 1, name: 'Python', shipName: 'Mock Hauler', shipID: 'MOCK-1', value: { hull: 55000000, modules: 40000000, cargo: 0, total: 95000000, unloaned: 0 }, starsystem: { name: 'Shinrarta Dezhra' }, station: { name: 'Jameson Memorial' } },
        ships: {
          1: { id: 1, name: 'Python', shipName: 'Mock Hauler', value: { hull: 55000000, modules: 40000000, total: 95000000 }, starsystem: { name: 'Shinrarta Dezhra' }, station: { name: 'Jameson Memorial' } },
          2: { id: 2, name: 'Type9', shipName: 'Mock Heavy', value: { hull: 72000000, modules: 30000000, total: 102000000 }, starsystem: { name: 'Sol' }, station: { name: 'Abraham Lincoln' } },
        },
      }),
      '/market': () => ({ id: 128666762, name: 'Jameson Memorial', commodities: [{ name: 'Tritium', buyPrice: 51000, sellPrice: 50000, stock: 1200, demand: 0 }] }),
      '/shipyard': () => ({ id: 128666762, name: 'Jameson Memorial', ships: { shipyard_list: { Python: { name: 'Python', basevalue: 56978179 } } }, modules: {} }),
      // Shaped like the real one (2026-12-21): Frontier serves a copy for an hour, and says when it
      // was made only in the crew wages' "until"; the stand-in makes a new one each time.
      '/fleetcarrier': () => {
        const copyTime = new Date(now()).toISOString().slice(0, 19).replace('T', ' ');
        return {
          name: { callsign: 'MCK-01Z', vanityName: '4D4F434B2043415252494552', filteredVanityName: '4D4F434B2043415252494552' },
          currentStarSystem: 'Shinrarta Dezhra',
          balance: 2500000000,
          fuel: 812,
          state: 'normalOperation',
          dockingAccess: 'squadronfriends',
          notoriousAccess: false,
          capacity: { shipPacks: 0, modulePacks: 0, cargoForSale: 728, cargoNotForSale: 13450, cargoSpaceReserved: 500, crew: 1530, freeSpace: 8792 },
          finance: { bankBalance: 2500000000, bankReservedBalance: 300000000, taxation: 0, numJumps: 4, jumpsCost: 400000, maintenance: 16500000, coreCost: 5000000, servicesCost: 11500000 },
          servicesCrew: {
            refuel: { crewMember: { name: 'Mock Crew', enabled: 'YES' }, invoicesWeekToDate: [{ wage: 10000, from: '2026-12-17 07:00:00', until: copyTime, type: 'current' }] },
          },
          // One entry per transaction, not per commodity: the same commodity comes more than once.
          cargo: [
            { commodity: 'Tritium', originSystem: null, qty: 728, value: 36400000, stolen: false, mission: false, locName: 'Tritium' },
            { commodity: 'Tritium', originSystem: null, qty: 728, value: 36400000, stolen: false, mission: false, locName: 'Tritium' },
            { commodity: 'Steel', originSystem: null, qty: 12000, value: 3600000, stolen: false, mission: false, locName: 'Steel' },
            { commodity: 'Gold', originSystem: null, qty: 1, value: 45000, stolen: true, mission: false, locName: 'Gold' },
          ],
          orders: {
            commodities: {
              // A sell order's numbers come as strings.
              sales: [{ name: 'tritium', stock: '728', price: '50000', blackmarket: false }],
              purchases: [{ name: 'steel', total: 1000, outstanding: 500, price: 4000, blackmarket: false }],
            },
            onfootmicroresources: { sales: [], purchases: [] },
          },
          market: { id: 3700000001, name: 'MCK-01Z', outpostType: 'fleetcarrier', services: { commodities: 'ok' } },
          commodities: {
            commodities: [
              { id: 128049256, categoryname: 'Chemicals', name: 'Tritium', stock: 728, buyPrice: 50000, sellPrice: 0, demand: 0, locName: 'Tritium' },
              { id: 128049176, categoryname: 'Metals', name: 'Steel', stock: 0, buyPrice: 0, sellPrice: 4000, demand: 500, locName: 'Steel' },
            ],
          },
          itinerary: { completed: [{ departureTime: null, arrivalTime: '2026-12-19 20:15:00', state: 'success', visitDurationSeconds: 3600, starsystem: 'Shinrarta Dezhra' }], totalDistanceJumpedLY: 1234, currentJump: null },
        };
      },
      '/squadron': () => ({ id: 1, name: 'Mock Squadron', tag: 'MOCK', memberCount: 3, squadronCarrier: null }),
      '/communitygoals': () => ({ activeCommunityGoals: [] }),
    };
    const answer = answers[pathName];
    return answer ? { status: 200, headers, body: answer() } : { status: 404, body: { message: 'Not found' } };
  }

  return {
    /**
     * Answers a request recorded by the stand-ins' server, its URL starting /frontier.
     * @returns {{ status: number, headers?: Record<string, string>, body: unknown }}
     */
    handle(record) {
      const url = new URL(record.url, 'http://stand-in');
      const [, , area, ...rest] = url.pathname.split('/');
      const pathName = `/${rest.join('/')}`;
      if (area === 'auth-server') return handleAuthServer(record, pathName, url.searchParams);
      if (area === 'companion' || area === 'legacy-companion') return handleCompanion(record, pathName);
      if (area === 'forwarding' && pathName === '/frontier-callback.html') return forwardingPage();
      return { status: 404, body: 'Not found' };
    },
  };
}
