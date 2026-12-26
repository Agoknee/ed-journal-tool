import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import express from 'express';
import { parseCommandLineOptions } from '../src/cli.mjs';
import { EventHub } from '../src/events/event-hub.mjs';
import { FrontierApi, normalizeQueryPath, readCallbackParameters, withoutPersonalDetails } from '../src/frontier/frontier-api.mjs';
import { FRONTIER_REDIRECT_URI, frontierEndpoints, LIVE_FRONTIER_ENDPOINTS, mockFrontierEndpoints } from '../src/frontier/frontier-endpoints.mjs';
import { FrontierSettings, withoutFrontierLogins } from '../src/frontier/frontier-settings.mjs';
import { startMockReportingServers } from '../src/reporting/mock-servers.mjs';
import { createFrontierCallback, createFrontierRoutes } from '../src/server/routes/frontier-routes.mjs';
import { SecretStore } from '../src/settings/secret-store.mjs';
import { SettingsStore } from '../src/settings/settings-store.mjs';
import { createFixture, sessionStart } from './helpers/journal-fixture.mjs';

// Nothing here reaches Frontier: the stand-in (frontier/mock-frontier.mjs) answers everything.

// Where a login started on this computer comes back to (frontier-endpoints.mjs frontierReturnAddress).
const RETURN_ADDRESS = 'http://localhost:4269/frontier/callback';

async function createFrontierFixture() {
  const fixture = await createFixture();
  fixture.writeJournal(sessionStart({ commander: 'TESTER', fid: 'F1234567' }));
  await fixture.build();
  const settingsDirectory = mkdtempSync(path.join(os.tmpdir(), 'edjt-frontier-'));
  const settingsPath = path.join(settingsDirectory, 'settings.json');
  const secrets = new SecretStore({ method: 'keyfile', keyDirectory: settingsDirectory });
  const settings = new SettingsStore({ filePath: settingsPath });
  const mockServers = await startMockReportingServers({ port: 0 });
  const endpoints = { ...mockFrontierEndpoints(mockServers.port), isMock: true };
  const clock = { now: Date.now() };
  const createApi = (settingsStore = settings) => new FrontierApi({
    database: fixture.database,
    frontierSettings: new FrontierSettings({ settings: settingsStore, secrets }),
    endpoints,
    eventHub: new EventHub(),
    // The real clock moves on too, so a later query isn't refused for coming too soon.
    now: () => clock.now,
  });
  const frontierApi = createApi();
  return {
    fixture,
    frontierApi,
    createApi,
    settings,
    settingsPath,
    settingsDirectory,
    endpoints,
    mockServers,
    clock,
    commanderId: () => fixture.commanderId(),
    summary: () => frontierApi.getSummary().commanders[0],
    /** Ends logins or changes how the API answers, through the stand-in's controls. */
    async control(action) {
      await fetch(`${endpoints.authServer}/control`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ action }) });
    },
    async close() {
      await mockServers.close();
      await fixture.close();
      rmSync(settingsDirectory, { recursive: true, force: true });
    },
  };
}

/**
 * What the player does in the browser: opens Frontier's login page and approves (or cancels), as
 * the given account. Returns the address Frontier sends the browser back to.
 */
async function approveInBrowser(authorizeUrl, { customerId = '1234567', platform = 'steam', decision = 'approve' } = {}) {
  const page = await fetch(authorizeUrl);
  assert.equal(page.status, 200);
  const query = new URL(authorizeUrl).searchParams;
  const form = new URLSearchParams({
    redirect_uri: query.get('redirect_uri'),
    state: query.get('state'),
    code_challenge: query.get('code_challenge'),
    code_challenge_method: query.get('code_challenge_method'),
    client_id: query.get('client_id'),
    customer_id: customerId,
    platform,
    access_seconds: '14400',
    login_seconds: '2160000',
    decision,
  });
  const approved = await fetch(new URL('approve', authorizeUrl), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form, redirect: 'manual' });
  assert.equal(approved.status, 302);
  return approved.headers.get('location');
}

async function logIn(setup, options) {
  const { authorizeUrl } = setup.frontierApi.startLogin(setup.commanderId(), { returnAddress: RETURN_ADDRESS });
  return setup.frontierApi.completeLogin(readCallbackParameters(await approveInBrowser(authorizeUrl, options)));
}

test('frontier: logging in keeps the refresh token encrypted and none of the account\'s personal details', async () => {
  const setup = await createFrontierFixture();
  try {
    assert.equal(setup.summary().status, 'logged-out');
    assert.equal(setup.summary().canLogIn, true);
    const { authorizeUrl } = setup.frontierApi.startLogin(setup.commanderId(), { returnAddress: RETURN_ADDRESS });
    const query = new URL(authorizeUrl).searchParams;
    assert.equal(query.get('scope'), 'auth capi');
    assert.equal(query.get('code_challenge_method'), 'S256');
    // To the forwarding page, with where it's to send the browser on at the end of the state.
    assert.equal(query.get('redirect_uri'), setup.endpoints.redirectUri);
    assert.equal(Buffer.from(query.get('state').split('.')[1], 'base64url').toString(), RETURN_ADDRESS);
    assert.equal(query.has('audience'), false, 'every way to log in is offered');
    assert.equal(setup.summary().isLoggingIn, true);

    const commander = await setup.frontierApi.completeLogin(readCallbackParameters(await approveInBrowser(authorizeUrl)));
    assert.equal(commander.name, 'TESTER');
    const summary = setup.summary();
    assert.equal(summary.status, 'connected');
    assert.equal(summary.enabled, true);
    assert.equal(summary.login.platform, 'steam');
    assert.equal(Date.parse(summary.login.endsAt) - Date.parse(summary.login.loggedInAt), 25 * 24 * 60 * 60 * 1000);

    const settingsText = readFileSync(setup.settingsPath, 'utf8');
    const summaryText = JSON.stringify(setup.frontierApi.getSummary());
    for (const text of [settingsText, summaryText]) {
      assert.equal(text.includes('mock-refresh-'), false, 'no readable refresh token');
      assert.equal(text.includes('mock-access-'), false, 'no access token');
      assert.equal(text.includes('mock.pilot@example.invalid'), false, 'no email address');
      assert.equal(text.includes('Pilot'), false, 'no name');
    }
    assert.equal(JSON.parse(settingsText).frontierApi.commanders.F1234567.login.customerId, '1234567');
  } finally {
    await setup.close();
  }
});

test('frontier: a login with another account, a cancelled one, and an unknown or reused one aren\'t kept', async () => {
  const setup = await createFrontierFixture();
  try {
    await assert.rejects(logIn(setup, { customerId: '999' }), /That Frontier account is another commander's, not CMDR TESTER's/);
    assert.equal(setup.summary().status, 'logged-out');

    await assert.rejects(logIn(setup, { decision: 'cancel' }), /cancelled at Frontier/);

    const { authorizeUrl } = setup.frontierApi.startLogin(setup.commanderId(), { returnAddress: RETURN_ADDRESS });
    const address = await approveInBrowser(authorizeUrl);
    await setup.frontierApi.completeLogin(readCallbackParameters(address));
    await assert.rejects(setup.frontierApi.completeLogin(readCallbackParameters(address)), /isn't one EDJT is waiting for/, 'a code works once');
    await assert.rejects(setup.frontierApi.completeLogin({ code: 'x', state: 'made-up' }), /isn't one EDJT is waiting for/);

    // Logins not finished in 10 minutes are dropped.
    const { authorizeUrl: lateUrl } = setup.frontierApi.startLogin(setup.commanderId(), { returnAddress: RETURN_ADDRESS });
    const lateAddress = await approveInBrowser(lateUrl);
    setup.clock.now += 11 * 60 * 1000;
    await assert.rejects(setup.frontierApi.completeLogin(readCallbackParameters(lateAddress)), /isn't one EDJT is waiting for/);
  } finally {
    await setup.close();
  }
});

test('frontier: queries refresh the access token, are kept, and can\'t come more than once a minute', async () => {
  const setup = await createFrontierFixture();
  try {
    await logIn(setup);
    assert.equal(setup.summary().enabled, true, 'logging in turns it on');
    setup.frontierApi.setEnabled(setup.commanderId(), false);
    await assert.rejects(setup.frontierApi.query(setup.commanderId(), '/profile'), /off for CMDR TESTER/);
    setup.frontierApi.setEnabled(setup.commanderId(), true);

    const profile = await setup.frontierApi.query(setup.commanderId(), '/profile');
    assert.equal(profile.httpStatus, 200);
    assert.equal(JSON.parse(profile.body).commander.name, 'MOCK COMMANDER');
    assert.equal(profile.headers['cache-control'], 'no-cache, private');
    const request = setup.mockServers.requests.find((record) => record.url.endsWith('/companion/profile'));
    assert.match(request.headers['user-agent'], /^EDCD-EDJournalTool-[.0-9]+$/);

    await assert.rejects(setup.frontierApi.query(setup.commanderId(), '/profile'), (error) => error.code === 'cooldown' && error.retryAfterSeconds === 60);
    await assert.rejects(setup.frontierApi.query(setup.commanderId(), '/visitedstars'), /isn't one of the endpoints/);

    // The access token stops working: a new one is fetched (and a new refresh token kept).
    const refreshTokenBefore = await setup.frontierApi.frontierSettings.getRefreshToken('F1234567');
    await setup.control('expire-access');
    setup.clock.now += 61 * 1000;
    const again = await setup.frontierApi.query(setup.commanderId(), '/profile');
    assert.equal(again.httpStatus, 200);
    const refreshTokenAfter = await setup.frontierApi.frontierSettings.getRefreshToken('F1234567');
    assert.notEqual(refreshTokenAfter, refreshTokenBefore);
    // EDJT started again: the saved (new) refresh token still works.
    const restarted = setup.createApi(new SettingsStore({ filePath: setup.settingsPath }));
    await restarted.start();
    assert.equal(restarted.getSummary().commanders[0].status, 'connected');

    const journal = await setup.frontierApi.query(setup.commanderId(), '/journal/2026/12/19');
    assert.equal(journal.httpStatus, 204, 'nothing played that day');
    assert.deepEqual(setup.frontierApi.listResponses(setup.commanderId()).map((response) => response.path), ['/journal/2026/12/19', '/profile', '/profile']);
    assert.equal(setup.frontierApi.getResponse(journal.id).path, '/journal/2026/12/19');

    // The login server's /decode, without the name and email address it sends.
    const decoded = await setup.frontierApi.query(setup.commanderId(), '/decode');
    assert.equal(decoded.httpStatus, 200);
    assert.ok(setup.mockServers.requests.some((record) => record.url.endsWith('/auth-server/decode') && record.headers.authorization), 'asked of the login server');
    const kept = JSON.parse(setup.frontierApi.getResponse(decoded.id).body);
    // A Steam login, as Frontier tells it: a Frontier account, from Steam. Its summary says Steam.
    assert.deepEqual([kept.usr.customer_id, kept.usr.platform, kept.usr.thirdPartyPlatform], ['1234567', 'frontier', 'steam']);
    assert.equal(setup.summary().login.platform, 'steam');
    assert.deepEqual([kept.usr.firstname, kept.usr.lastname, kept.usr.email, kept.usr.thirdPartyUserId], Array(4).fill('(removed by EDJT)'));
    // Fields not known to be safe are still listed, but say removed: the store's own login above all.
    assert.equal(kept.usr.thirdPartyResponse.refresh_token, '(removed by EDJT)');
    assert.equal(kept.usr.mfa.totp_enabled, '(removed by EDJT)');
    assert.deepEqual([kept.iss, kept.scope], ['https://auth.frontierstore.net', 'auth capi']);
    for (const personal of ['Mock', 'Pilot', 'mock.pilot@example.invalid', 'mock-store-user-0001', 'mock-store-access-token', 'mock-store-refresh-token']) {
      assert.equal(JSON.stringify(setup.frontierApi.listResponses(setup.commanderId())).includes(personal), false, personal);
      assert.equal(JSON.stringify(setup.frontierApi.getResponse(decoded.id)).includes(personal), false, personal);
    }
    assert.equal(withoutPersonalDetails('<html>someone@example.com</html>').includes('someone'), false, 'not JSON: not kept');
  } finally {
    await setup.close();
  }
});

test('frontier: kept answers keep the newest bodies, up to a total; older ones keep their headers', async () => {
  const setup = await createFrontierFixture();
  try {
    const api = setup.frontierApi;
    const answer = (sizeBytes) => ({
      response: new Response(null, { status: 200, headers: { 'content-type': 'application/json', age: '12' } }),
      bodyText: 'x'.repeat(sizeBytes),
      startedAt: setup.clock.now,
      durationMs: 1,
    });
    const megabytes = 1024 * 1024;
    const first = { id: 1, key: 'F1' };
    const second = { id: 2, key: 'F2' };
    // 4 MB each, the two commanders taking turns: the sixth goes past 20 MB in all.
    const records = [];
    for (let index = 0; index < 6; index += 1) records.push(await api.keepResponse(index % 2 ? second : first, '/fleetcarrier', answer(4 * megabytes)));
    assert.deepEqual(records.map((record) => Boolean(record.isBodyDropped)), [true, false, false, false, false, false], 'the oldest, whoever\'s it was');
    assert.equal(api.getResponse(records[0].id).body, null);
    assert.equal(api.getResponse(records[0].id).headers.age, '12', 'its headers are still there');
    assert.equal(api.getResponse(records[5].id).body.length, 4 * megabytes);

    // The newest is always kept whole, even when it alone is near the limit.
    const big = await api.keepResponse(first, '/fleetcarrier', answer(5 * megabytes));
    assert.equal(big.body.length, 5 * megabytes);
    const keptLength = [...api.responses.values()].flat().reduce((total, record) => total + (record.body?.length ?? 0), 0);
    assert.ok(keptLength <= 20 * megabytes, `${keptLength / megabytes} MB kept`);
  } finally {
    await setup.close();
  }
});

test('frontier: a refused Epic login isn\'t asked again until its commander plays', async () => {
  const setup = await createFrontierFixture();
  try {
    await logIn(setup, { platform: 'epic' });
    const commander = setup.frontierApi.findCommander(setup.commanderId());
    assert.equal(setup.frontierApi.canAsk(commander), true);

    // Frontier refuses an Epic account while its game isn't running.
    await setup.control('refusing');
    assert.equal((await setup.frontierApi.query(setup.commanderId(), '/fleetcarrier')).httpStatus, 400);
    assert.equal(setup.summary().isWaitingForGame, true);
    assert.equal(setup.frontierApi.canAsk(commander), false, 'polling stops asking');
    // The explorer can still ask.
    assert.equal((await setup.frontierApi.query(setup.commanderId(), '/profile')).httpStatus, 400);

    // The game runs again: a journal entry newer than the refusal.
    setup.fixture.writeJournal(sessionStart({ commander: 'TESTER', fid: 'F1234567', at: new Date(setup.clock.now + 60 * 1000).toISOString() }));
    await setup.fixture.build();
    assert.equal(setup.summary().isWaitingForGame, false);
    assert.equal(setup.frontierApi.canAsk(commander), true);
  } finally {
    await setup.close();
  }
});

test('frontier: an ended login asks for a new one; maintenance is a problem, not a lost login', async () => {
  const setup = await createFrontierFixture();
  try {
    await logIn(setup);
    setup.frontierApi.setEnabled(setup.commanderId(), true);

    await setup.control('maintenance');
    const answer = await setup.frontierApi.query(setup.commanderId(), '/fleetcarrier');
    assert.equal(answer.httpStatus, 418);
    assert.equal(setup.summary().status, 'problem');
    assert.equal(setup.summary().lastActivity.kind, 'maintenance');
    // Refused with the login still working (an Epic login, the morning after): a problem saying
    // what Frontier said, without its HTML, and not a lost login.
    await setup.control('refusing');
    assert.equal((await setup.frontierApi.query(setup.commanderId(), '/profile')).httpStatus, 400);
    assert.deepEqual([setup.summary().status, setup.summary().lastActivity.kind], ['problem', 'refused']);
    assert.equal(setup.summary().lastActivity.message, 'Frontier API refused /profile (400): "Please Visit the store to purchase Elite: Dangerous."');
    // Not an Epic login: still asked (a refusal there isn't known to pass by itself).
    assert.equal(setup.summary().isWaitingForGame, false);
    assert.equal(setup.frontierApi.canAsk(setup.frontierApi.findCommander(setup.commanderId())), true);
    await setup.control('normal');
    await setup.frontierApi.query(setup.commanderId(), '/market');
    assert.equal(setup.summary().status, 'connected');

    // Revoked at Frontier (or 25 days up, or a login elsewhere).
    await setup.control('revoke');
    await assert.rejects(setup.frontierApi.query(setup.commanderId(), '/shipyard'), (error) => error.kind === 'login-needed');
    const summary = setup.summary();
    assert.equal(summary.status, 'login-needed');
    assert.match(summary.loginNeeded.reason, /Frontier API token expired/);
    setup.clock.now += 61 * 1000;
    await assert.rejects(setup.frontierApi.query(setup.commanderId(), '/shipyard'), (error) => error.kind === 'login-needed');
    assert.equal(setup.mockServers.requests.filter((record) => record.url.endsWith('/token')).length, 2, 'no refresh tried once the login is known to be over');

    await logIn(setup);
    assert.equal(setup.summary().status, 'connected');
    assert.equal(setup.summary().loginNeeded, null);

    setup.frontierApi.logout(setup.commanderId());
    assert.equal(setup.summary().status, 'logged-out');
    assert.equal(JSON.parse(readFileSync(setup.settingsPath, 'utf8')).frontierApi.commanders.F1234567.login, null);
  } finally {
    await setup.close();
  }
});

test('frontier: logging in and turning it on need a secure connection; the callback finishes logins on this computer', async () => {
  const setup = await createFrontierFixture();
  let server;
  try {
    const requestOrigin = { isLocal: false };
    const isLocal = () => requestOrigin.isLocal;
    const app = express();
    app.set('trust proxy', ['loopback']);
    app.use(express.json());
    app.use('/api/frontier', createFrontierRoutes({ frontierApi: setup.frontierApi, isLocal }));
    app.get('/frontier/callback', createFrontierCallback({ frontierApi: setup.frontierApi, isLocal }));
    await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, apiPath, body, headers = {}) => {
      const response = await fetch(`${base}/api/frontier${apiPath}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    };
    const commanderPath = `/commanders/${setup.commanderId()}`;

    assert.equal((await call('POST', `${commanderPath}/login`)).status, 403);
    assert.equal((await call('PUT', commanderPath, { enabled: true })).status, 403);
    assert.equal((await call('PUT', commanderPath, { enabled: false })).status, 403, 'off needs a secure connection too');

    // Another device over HTTPS through the proxy: it comes back to the proxy's address, or is pasted.
    const https = { 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'edjt.example.com' };
    const started = await call('POST', `${commanderPath}/login`, undefined, https);
    assert.equal(started.status, 200);
    assert.equal(started.body.returnAddress, 'https://edjt.example.com/frontier/callback');
    const address = await approveInBrowser(started.body.authorizeUrl);
    assert.equal((await call('POST', '/login/complete', { address })).status, 403, 'pasting needs a secure connection too');
    const completed = await call('POST', '/login/complete', { address }, https);
    assert.equal(completed.status, 200);
    assert.equal(completed.body.commander.name, 'TESTER');
    assert.equal((await call('PUT', commanderPath, { enabled: true }, https)).body.commanders[0].status, 'connected');

    // A query from any logged-in device; too soon again is a 429 with when to try.
    assert.equal((await call('POST', `${commanderPath}/query`, { path: '/profile' })).status, 200);
    const tooSoon = await call('POST', `${commanderPath}/query`, { path: '/profile' });
    assert.equal(tooSoon.status, 429);
    assert.equal(tooSoon.body.retryAfterSeconds, 60);
    assert.equal((await call('GET', `${commanderPath}/responses`)).body.responses.length, 1);

    // Through the proxy, the forwarding page passes it on to the proxy's /frontier/callback.
    const proxied = await call('POST', `${commanderPath}/login`, undefined, https);
    const proxiedAddress = new URL(await approveInBrowser(proxied.body.authorizeUrl));
    const proxiedCallback = await fetch(`${base}/frontier/callback${proxiedAddress.search}`, { headers: https, redirect: 'manual' });
    assert.equal(proxiedCallback.headers.get('location'), `/?frontier=logged-in&commander=${setup.commanderId()}#/settings/frontier`);

    // On this computer, the forwarding page sends the browser back to localhost (whatever address
    // the dashboard was opened at), on EDJT's own port.
    requestOrigin.isLocal = true;
    const local = await call('POST', `${commanderPath}/login`);
    assert.equal(local.body.returnAddress, `http://localhost:${server.address().port}/frontier/callback`);
    const callbackAddress = new URL(await approveInBrowser(local.body.authorizeUrl));
    const callback = await fetch(`${base}/frontier/callback${callbackAddress.search}`, { redirect: 'manual' });
    assert.equal(callback.status, 303);
    assert.equal(callback.headers.get('location'), `/?frontier=logged-in&commander=${setup.commanderId()}#/settings/frontier`);

    const failed = await fetch(`${base}/frontier/callback?code=x&state=unknown`, { redirect: 'manual' });
    assert.match(new URL(failed.headers.get('location'), base).searchParams.get('message'), /isn't one EDJT is waiting for/);
    requestOrigin.isLocal = false;
    const remote = await fetch(`${base}/frontier/callback?code=x&state=y`, { redirect: 'manual' });
    assert.match(new URL(remote.headers.get('location'), base).searchParams.get('message'), /isn't encrypted/);

    assert.equal(JSON.stringify((await call('GET', '')).body).includes('mock-'), false, 'no tokens in the summary');
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await setup.close();
  }
});

test('frontier: the test copy\'s settings keep whether it\'s on, but not the logins', () => {
  const settings = {
    settings: { recordChat: true },
    frontierApi: { commanders: { F1: { enabled: true, login: { refreshToken: { method: 'dpapi', value: 'secret' }, customerId: '1' }, loginNeeded: null } } },
  };
  assert.deepEqual(withoutFrontierLogins(settings), {
    settings: { recordChat: true },
    frontierApi: { commanders: { F1: { enabled: true, login: null, loginNeeded: null } } },
  });
  assert.deepEqual(withoutFrontierLogins({ settings: {} }), { settings: {} });
});

test('frontier: query paths and pasted addresses are read strictly', () => {
  assert.deepEqual(normalizeQueryPath('/journal/2026/12/01'), { path: '/journal/2026/12/01', base: '/journal', isLoginServer: false });
  assert.deepEqual(normalizeQueryPath('/fleetcarrier/'), { path: '/fleetcarrier', base: '/fleetcarrier', isLoginServer: false });
  assert.deepEqual(normalizeQueryPath('/decode'), { path: '/decode', base: '/decode', isLoginServer: true });
  assert.equal(normalizeQueryPath('/journal/2026/12'), null);
  assert.equal(normalizeQueryPath('/profile?x=1'), null);
  assert.equal(normalizeQueryPath('https://example.com/profile'), null);

  assert.deepEqual(readCallbackParameters('http://localhost:4267/frontier/callback?code=abc&state=xyz'), { code: 'abc', state: 'xyz', error: null, errorDescription: null });
  assert.deepEqual(readCallbackParameters('  code=abc&state=xyz '), { code: 'abc', state: 'xyz', error: null, errorDescription: null });
  assert.equal(readCallbackParameters('http://localhost:4267/frontier/callback?error=access_denied&state=s').error, 'access_denied');
});

/**
 * Runs the forwarding page's script (pages/frontier-callback.html, as published on GitHub Pages)
 * for a query, with stand-ins for the browser's location and document. Returns what it did: where
 * it went, or which part of the page it showed and the confirm link's address.
 */
function runForwardingPage(query) {
  const html = readFileSync(new URL('../pages/frontier-callback.html', import.meta.url), 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const elements = new Map();
  const document = { getElementById: (id) => elements.get(id) ?? elements.set(id, { id, hidden: true, textContent: '', href: '' }).get(id) };
  const result = { replacedWith: null };
  const location = { search: `?${new URLSearchParams(query)}`, replace: (address) => { result.replacedWith = address; } };
  vm.runInNewContext(script, { document, location, URL, URLSearchParams, atob });
  result.shown = ['forwarding', 'confirming', 'unknown'].find((id) => elements.get(id)?.hidden === false) ?? null;
  result.confirmHref = elements.get('confirming-link')?.href || null;
  return result;
}

const stateFor = (address) => `secret.${Buffer.from(address).toString('base64url')}`;

test('frontier: the forwarding page sends logins on to this computer, asks before an HTTPS address, and refuses others', () => {
  // This computer: straight there, with everything Frontier sent.
  const local = runForwardingPage({ code: 'abc', state: stateFor('http://localhost:4267/frontier/callback') });
  assert.equal(local.shown, 'forwarding');
  const forwarded = new URL(local.replacedWith);
  assert.equal(`${forwarded.origin}${forwarded.pathname}`, 'http://localhost:4267/frontier/callback');
  assert.deepEqual(readCallbackParameters(local.replacedWith), { code: 'abc', state: stateFor('http://localhost:4267/frontier/callback'), error: null, errorDescription: null });
  assert.equal(runForwardingPage({ error: 'access_denied', state: stateFor('http://127.0.0.1:4269/frontier/callback') }).shown, 'forwarding', 'a cancel goes back too');

  // EDJT through an HTTPS proxy: only once the player says it's theirs.
  const proxied = runForwardingPage({ code: 'abc', state: stateFor('https://edjt.example.com/frontier/callback') });
  assert.equal(proxied.shown, 'confirming');
  assert.equal(proxied.replacedWith, null);
  assert.match(proxied.confirmHref, /^https:\/\/edjt\.example\.com\/frontier\/callback\?code=abc&state=/);

  // Anything else, or no address at all: not sent anywhere; the address can be pasted instead.
  for (const state of [
    stateFor('http://192.168.1.20:4267/frontier/callback'),
    stateFor('https://evil.example.com/steal'),
    stateFor('https://user:pass@edjt.example.com/frontier/callback'),
    stateFor('javascript:alert(1)//frontier/callback'),
    'secret.not base64!',
    'no-address',
  ]) {
    const refused = runForwardingPage({ code: 'abc', state });
    assert.deepEqual([refused.shown, refused.replacedWith, refused.confirmHref], ['unknown', null, null], state);
  }
  assert.equal(runForwardingPage({ code: 'abc' }).shown, 'unknown');
});

test('frontier: --real-frontier is a hidden option for the development server', () => {
  const argv = (...options) => ['node', 'edjt', ...options];
  const options = parseCommandLineOptions(argv('--mock-reporting', '--real-frontier'));
  assert.deepEqual([options.mockReporting, options.realFrontier], [true, true]);
  assert.equal(parseCommandLineOptions(argv()).realFrontier, false);
  const help = execFileSync(process.execPath, [fileURLToPath(new URL('../src/index.mjs', import.meta.url)), '--help'], { encoding: 'utf8' });
  assert.match(help, /--mock-reporting/);
  assert.equal(help.includes('real-frontier'), false, 'not in --help');
  // What it switches to: the real Frontier, coming back through the GitHub Pages page.
  assert.deepEqual(frontierEndpoints({ useMocks: false }), { ...LIVE_FRONTIER_ENDPOINTS, redirectUri: FRONTIER_REDIRECT_URI, isMock: false });
});

test('frontier: the stand-in serves the forwarding page as its redirect address', async () => {
  const setup = await createFrontierFixture();
  try {
    const page = await fetch(setup.endpoints.redirectUri);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /function readForwarding/);
    assert.equal(frontierEndpoints({ useMocks: false }).redirectUri, FRONTIER_REDIRECT_URI);
    assert.match(FRONTIER_REDIRECT_URI, /^https:\/\//, 'Frontier only accepts HTTPS');
  } finally {
    await setup.close();
  }
});

test('frontier: commanders are listed oldest account first, whoever played last or is logged in', async () => {
  const setup = await createFrontierFixture();
  try {
    // TESTER (the fixture's, from 2026-01-01) is the older account; NEWER started later but played last.
    setup.fixture.writeJournal(sessionStart({ commander: 'NEWER', fid: 'F7654321', at: '2026-03-01T00:00:00Z' }));
    setup.fixture.writeJournal(sessionStart({ commander: 'NEWER', fid: 'F7654321', at: '2026-06-01T00:00:00Z' }));
    await setup.fixture.build();
    const names = () => setup.frontierApi.getSummary().commanders.map((commander) => commander.name);
    assert.deepEqual(names(), ['TESTER', 'NEWER']);
    // Logging one in doesn't move it either.
    const newer = setup.frontierApi.getSummary().commanders.find((commander) => commander.name === 'NEWER');
    const { authorizeUrl } = setup.frontierApi.startLogin(newer.id, { returnAddress: RETURN_ADDRESS });
    await setup.frontierApi.completeLogin(readCallbackParameters(await approveInBrowser(authorizeUrl, { customerId: '7654321' })));
    assert.equal(setup.frontierApi.getSummary().commanders[1].status, 'connected');
    assert.deepEqual(names(), ['TESTER', 'NEWER']);
  } finally {
    await setup.close();
  }
});
