import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { EventHub } from '../src/events/event-hub.mjs';
import { parseCommandLineOptions, parseFrontierCallbackHost } from '../src/cli.mjs';
import { FrontierApi, normalizeQueryPath, readCallbackParameters } from '../src/frontier/frontier-api.mjs';
import { mockFrontierEndpoints } from '../src/frontier/frontier-endpoints.mjs';
import { FrontierSettings, withoutFrontierLogins } from '../src/frontier/frontier-settings.mjs';
import { startMockReportingServers } from '../src/reporting/mock-servers.mjs';
import { createFrontierCallback, createFrontierRoutes } from '../src/server/routes/frontier-routes.mjs';
import { SecretStore } from '../src/settings/secret-store.mjs';
import { SettingsStore } from '../src/settings/settings-store.mjs';
import { createFixture, sessionStart } from './helpers/journal-fixture.mjs';

// Nothing here reaches Frontier: the stand-in (frontier/mock-frontier.mjs) answers everything.

const REDIRECT_URI = 'http://localhost:4269/frontier/callback';

async function createFrontierFixture({ proxyCallbackHost = null } = {}) {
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
    redirectUri: REDIRECT_URI,
    proxyCallbackHost,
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
  const { authorizeUrl } = setup.frontierApi.startLogin(setup.commanderId());
  return setup.frontierApi.completeLogin(readCallbackParameters(await approveInBrowser(authorizeUrl, options)));
}

test('frontier: logging in keeps the refresh token encrypted and none of the account’s personal details', async () => {
  const setup = await createFrontierFixture();
  try {
    assert.equal(setup.summary().status, 'logged-out');
    assert.equal(setup.summary().canLogIn, true);
    const { authorizeUrl } = setup.frontierApi.startLogin(setup.commanderId());
    const query = new URL(authorizeUrl).searchParams;
    assert.equal(query.get('scope'), 'auth capi');
    assert.equal(query.get('code_challenge_method'), 'S256');
    assert.equal(query.get('redirect_uri'), REDIRECT_URI);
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

test('frontier: a login with another account, a cancelled one, and an unknown or reused one aren’t kept', async () => {
  const setup = await createFrontierFixture();
  try {
    await assert.rejects(logIn(setup, { customerId: '999' }), /That Frontier account is another commander's, not CMDR TESTER's/);
    assert.equal(setup.summary().status, 'logged-out');

    await assert.rejects(logIn(setup, { decision: 'cancel' }), /cancelled at Frontier/);

    const { authorizeUrl } = setup.frontierApi.startLogin(setup.commanderId());
    const address = await approveInBrowser(authorizeUrl);
    await setup.frontierApi.completeLogin(readCallbackParameters(address));
    await assert.rejects(setup.frontierApi.completeLogin(readCallbackParameters(address)), /isn't one EDJT is waiting for/, 'a code works once');
    await assert.rejects(setup.frontierApi.completeLogin({ code: 'x', state: 'made-up' }), /isn't one EDJT is waiting for/);

    // Logins not finished in 10 minutes are dropped.
    const { authorizeUrl: lateUrl } = setup.frontierApi.startLogin(setup.commanderId());
    const lateAddress = await approveInBrowser(lateUrl);
    setup.clock.now += 11 * 60 * 1000;
    await assert.rejects(setup.frontierApi.completeLogin(readCallbackParameters(lateAddress)), /isn't one EDJT is waiting for/);
  } finally {
    await setup.close();
  }
});

test('frontier: queries refresh the access token, are kept, and can’t come more than once a minute', async () => {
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
    assert.equal((await call('PUT', commanderPath, { enabled: false })).status, 200, 'off works anywhere');

    // Another device over HTTPS: the browser can't come back to this computer, so the address is pasted.
    const https = { 'X-Forwarded-Proto': 'https' };
    const started = await call('POST', `${commanderPath}/login`, undefined, https);
    assert.equal(started.status, 200);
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

    // On this computer, Frontier sends the browser straight back to EDJT.
    requestOrigin.isLocal = true;
    const local = await call('POST', `${commanderPath}/login`);
    const callbackAddress = new URL(await approveInBrowser(local.body.authorizeUrl));
    const callback = await fetch(`${base}/frontier/callback${callbackAddress.search}`, { redirect: 'manual' });
    assert.equal(callback.status, 303);
    assert.equal(callback.headers.get('location'), `/?frontier=logged-in&commander=${setup.commanderId()}#/settings/frontier`);

    const failed = await fetch(`${base}/frontier/callback?code=x&state=unknown`, { redirect: 'manual' });
    assert.match(new URL(failed.headers.get('location'), base).searchParams.get('message'), /isn't one EDJT is waiting for/);
    requestOrigin.isLocal = false;
    const remote = await fetch(`${base}/frontier/callback?code=x&state=y`, { redirect: 'manual' });
    assert.match(new URL(remote.headers.get('location'), base).searchParams.get('message'), /Paste the address/);

    assert.equal(JSON.stringify((await call('GET', '')).body).includes('mock-'), false, 'no tokens in the summary');
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await setup.close();
  }
});

test('frontier: the test copy’s settings keep whether it’s on, but not the logins', () => {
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
  assert.deepEqual(normalizeQueryPath('/journal/2026/12/01'), { path: '/journal/2026/12/01', base: '/journal' });
  assert.deepEqual(normalizeQueryPath('/fleetcarrier/'), { path: '/fleetcarrier', base: '/fleetcarrier' });
  assert.equal(normalizeQueryPath('/journal/2026/12'), null);
  assert.equal(normalizeQueryPath('/profile?x=1'), null);
  assert.equal(normalizeQueryPath('https://example.com/profile'), null);

  assert.deepEqual(readCallbackParameters('http://localhost:4267/frontier/callback?code=abc&state=xyz'), { code: 'abc', state: 'xyz', error: null, errorDescription: null });
  assert.deepEqual(readCallbackParameters('  code=abc&state=xyz '), { code: 'abc', state: 'xyz', error: null, errorDescription: null });
  assert.equal(readCallbackParameters('http://localhost:4267/frontier/callback?error=access_denied&state=s').error, 'access_denied');
});

test('frontier: with --frontier-callback-host, a login started through that HTTPS host comes back through it', async () => {
  const setup = await createFrontierFixture({ proxyCallbackHost: 'edjt.example.com' });
  let server;
  try {
    const app = express();
    app.set('trust proxy', ['loopback']);
    app.use(express.json());
    // Every request here comes through the proxy, so none is local.
    app.use('/api/frontier', createFrontierRoutes({ frontierApi: setup.frontierApi, isLocal: () => false }));
    app.get('/frontier/callback', createFrontierCallback({ frontierApi: setup.frontierApi, isLocal: () => false }));
    await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const throughProxy = (host) => ({ 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': host });
    const startLogin = async (host) => (await fetch(`${base}/api/frontier/commanders/${setup.commanderId()}/login`, { method: 'POST', headers: throughProxy(host) })).json();

    // Through another host (or HTTPS elsewhere): back to this computer's localhost, as usual.
    assert.equal((await startLogin('other.example.com')).redirectUri, REDIRECT_URI);
    const started = await startLogin('edjt.example.com');
    assert.equal(started.redirectUri, 'https://edjt.example.com/frontier/callback');
    assert.equal(new URL(started.authorizeUrl).searchParams.get('redirect_uri'), 'https://edjt.example.com/frontier/callback');

    const address = new URL(await approveInBrowser(started.authorizeUrl));
    assert.equal(address.origin, 'https://edjt.example.com');
    const wrongHost = await fetch(`${base}/frontier/callback${address.search}`, { headers: throughProxy('other.example.com'), redirect: 'manual' });
    assert.match(new URL(wrongHost.headers.get('location'), base).searchParams.get('message'), /Paste the address/);
    const callback = await fetch(`${base}/frontier/callback${address.search}`, { headers: throughProxy('edjt.example.com'), redirect: 'manual' });
    assert.equal(callback.headers.get('location'), `/?frontier=logged-in&commander=${setup.commanderId()}#/settings/frontier`);
    assert.equal(setup.summary().status, 'connected');
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await setup.close();
  }
});

test('frontier: --frontier-callback-host takes a bare host name', () => {
  assert.equal(parseFrontierCallbackHost('EDJT.Example.com'), 'edjt.example.com');
  for (const value of ['https://edjt.example.com', 'edjt.example.com/frontier', 'edjt.example.com:443', '']) {
    assert.throws(() => parseFrontierCallbackHost(value), /--frontier-callback-host/, value);
  }
  const argv = (...options) => ['node', 'edjt', ...options];
  assert.equal(parseCommandLineOptions(argv('--trust-proxy', 'loopback', '--frontier-callback-host', 'edjt.example.com')).frontierCallbackHost, 'edjt.example.com');
});
