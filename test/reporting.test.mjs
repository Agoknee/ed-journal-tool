import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import express from 'express';
import { EventHub } from '../src/events/event-hub.mjs';
import { KillSwitchMonitor, removeMessageFields, versionMatches } from '../src/github/kill-switches.mjs';
import { startMockReportingServers } from '../src/reporting/mock-servers.mjs';
import { Reporter } from '../src/reporting/reporter.mjs';
import { ReportingSettings } from '../src/reporting/reporting-settings.mjs';
import { categoryOfEvent } from '../src/reporting/services.mjs';
import { createReportingRoutes } from '../src/server/routes/reporting-routes.mjs';
import { SecretStore } from '../src/settings/secret-store.mjs';
import { SettingsStore } from '../src/settings/settings-store.mjs';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

// Nothing here reaches a real service: a fake one stands in, or the local mock servers.

const STARTED_AT = Date.parse('2026-01-01T00:30:00Z');
const NO_SWITCHES = { check: () => ({ isOff: false, reason: null, removeFields: [] }) };

/** A service that makes a message from Music, Scan and Market entries, and records what it's sent. */
function createFakeService(overrides = {}) {
  const sent = [];
  const service = {
    name: 'fake',
    title: 'Fake',
    description: '',
    needsApiKey: false,
    serviceNameLabel: null,
    maxMessageAgeMs: null,
    batchSize: 10,
    minSendIntervalMs: 0,
    isSending: true,
    sent,
    answer: (message) => ({ id: message.id, outcome: 'sent' }),
    buildMessages(entry, context) {
      context.state.seen = (context.state.seen ?? 0) + 1;
      if (!['Music', 'Scan', 'Market'].includes(entry.event)) return [];
      return [{ category: categoryOfEvent(entry.event), event: entry.event, timestamp: entry.timestamp, message: { event: entry.event, at: entry.timestamp, seen: context.state.seen } }];
    },
    async send({ messages, credentials }) {
      sent.push(...messages.map((message) => ({ ...message, credentials })));
      const results = messages.map((message) => service.answer(message));
      return { results, stop: service.stop };
    },
    ...overrides,
  };
  return service;
}

async function createReportingFixture({ services = [createFakeService()], killSwitches = NO_SWITCHES } = {}) {
  const fixture = await createFixture();
  const settingsDirectory = mkdtempSync(path.join(os.tmpdir(), 'edjt-reporting-'));
  const settings = new SettingsStore({ filePath: path.join(settingsDirectory, 'settings.json') });
  const reportingSettings = new ReportingSettings({ settings, secrets: new SecretStore({ method: 'keyfile', keyDirectory: settingsDirectory }) });
  const clock = { now: Date.parse('2026-01-01T01:01:00Z') };
  const eventHub = new EventHub();
  const reporter = new Reporter({ database: fixture.database, eventHub, reportingSettings, killSwitches, endpoints: {}, services, now: () => clock.now, startedAt: STARTED_AT });
  return {
    fixture,
    reporter,
    reportingSettings,
    clock,
    services,
    commander: () => reporter.findCommander(fixture.commanderId()),
    outbox: () => fixture.database.prepare('SELECT event, category, state, reason, attempts FROM report_outbox ORDER BY id').all().map((row) => ({ ...row })),
    async close() {
      await reporter.stop();
      await fixture.close();
      rmSync(settingsDirectory, { recursive: true, force: true });
    },
  };
}

/** Writes a journal (a session's start, then the events) and reads it. */
async function playLive(setup, events) {
  // Its own start time: a journal starting exactly like another counts as a copy of it.
  setup.fixture.writeJournal([...sessionStart({ at: events[0].timestamp }), ...events]);
  await setup.fixture.build();
  await setup.reporter.processNewEntries();
}

test('reporting: turning a service on starts from the newest entry; later entries are sent', async () => {
  const setup = await createReportingFixture();
  try {
    setup.fixture.writeJournal([...sessionStart(), event('Music', {}, '2026-01-01T00:01:00Z')]);
    await setup.fixture.build();
    setup.reporter.start();
    setup.reporter.setServiceEnabled(setup.commander(), 'fake', true);
    await setup.reporter.processNewEntries();
    assert.deepEqual(setup.outbox(), [], 'history is never sent');

    await playLive(setup, [event('Music', {}, '2026-01-01T01:00:00Z'), event('Scan', {}, '2026-01-01T01:00:10Z')]);
    assert.deepEqual(setup.outbox().map((row) => row.state), ['pending', 'pending']);

    await setup.reporter.sendDue();
    assert.deepEqual(setup.outbox().map((row) => row.state), ['sent', 'sent']);
    assert.deepEqual(setup.services[0].sent.map((message) => message.message.event), ['Music', 'Scan']);
    const [music, scan] = setup.services[0].sent.map((message) => message.message.seen);
    assert.equal(scan, music + 1, 'the service’s state carries between entries');

    const summary = setup.reporter.getSummary().commanders[0].services.fake;
    assert.equal(summary.enabled, true);
    assert.equal(summary.sentTodayCount, 2);
  } finally {
    await setup.close();
  }
});

test('reporting: entries from before EDJT started wait for a send-or-discard; newer ones go meanwhile; market data is dropped', async () => {
  const setup = await createReportingFixture();
  try {
    setup.fixture.writeJournal(sessionStart());
    await setup.fixture.build();
    setup.reporter.start();
    setup.reporter.setServiceEnabled(setup.commander(), 'fake', true);

    // Written while EDJT was closed (before it started), then read.
    await playLive(setup, [event('Music', {}, '2026-01-01T00:10:00Z'), event('Market', {}, '2026-01-01T00:11:00Z')]);
    assert.deepEqual(setup.outbox().map((row) => [row.event, row.state, row.reason]), [['Music', 'held', 'catch-up'], ['Market', 'skipped', 'catch-up']]);
    const { catchUp } = setup.reporter.getSummary().commanders[0];
    assert.equal(catchUp.count, 1);
    assert.deepEqual(catchUp.byService.fake, { exploration: 0, other: 1 });

    await playLive(setup, [event('Scan', {}, '2026-01-01T01:00:00Z')]);
    await setup.reporter.sendDue();
    assert.deepEqual(setup.services[0].sent.map((message) => message.message.event), ['Scan'], 'newer messages don\'t wait for the catch-up');

    setup.reporter.resolveCatchUp(setup.commander(), 'send');
    await setup.reporter.sendDue();
    assert.deepEqual(setup.services[0].sent.map((message) => message.message.event), ['Scan', 'Music']);
  } finally {
    await setup.close();
  }
});

test('reporting: a catch-up can be sent in part, by service and category; the rest is discarded', async () => {
  const setup = await createReportingFixture({ services: [createFakeService(), createFakeService({ name: 'other', title: 'Other' })] });
  try {
    setup.fixture.writeJournal(sessionStart());
    await setup.fixture.build();
    setup.reporter.start();
    setup.reporter.setServiceEnabled(setup.commander(), 'fake', true);
    setup.reporter.setServiceEnabled(setup.commander(), 'other', true);
    await playLive(setup, [event('Music', {}, '2026-01-01T00:10:00Z'), event('Scan', {}, '2026-01-01T00:11:00Z')]);
    const outboxByService = () => setup.fixture.database.prepare('SELECT service, event, state, reason FROM report_outbox ORDER BY service, id').all().map((row) => [row.service, row.event, row.state, row.reason]);
    assert.deepEqual(setup.reporter.getSummary().commanders[0].catchUp.byService, { fake: { exploration: 1, other: 1 }, other: { exploration: 1, other: 1 } });

    setup.reporter.resolveCatchUp(setup.commander(), 'send', [{ service: 'fake', category: 'exploration' }, { service: 'other', category: 'other' }]);
    assert.deepEqual(outboxByService(), [
      ['fake', 'Music', 'skipped', 'discarded'],
      ['fake', 'Scan', 'pending', null],
      ['other', 'Music', 'pending', null],
      ['other', 'Scan', 'skipped', 'discarded'],
    ]);
    assert.equal(setup.reporter.getSummary().commanders[0].catchUp.count, 0);
  } finally {
    await setup.close();
  }
});

test('reporting: a catch-up\'s message is skipped when a newer one sent since set the same thing', async () => {
  // Inara-like: a message sets what its event is (services.mjs stateKeys).
  const service = createFakeService({ stateKeys: (message) => [message.event] });
  const setup = await createReportingFixture({ services: [service] });
  try {
    setup.fixture.writeJournal(sessionStart());
    await setup.fixture.build();
    setup.reporter.start();
    setup.reporter.setServiceEnabled(setup.commander(), 'fake', true);
    await playLive(setup, [event('Music', {}, '2026-01-01T00:10:00Z'), event('Scan', {}, '2026-01-01T00:11:00Z')]);
    await playLive(setup, [event('Music', {}, '2026-01-01T01:00:00Z')]);
    await setup.reporter.sendDue();
    assert.deepEqual(service.sent.map((message) => message.message.at), ['2026-01-01T01:00:00Z']);

    // A week on, the sent message is still kept to compare with.
    setup.clock.now += 8 * 24 * 60 * 60 * 1000;
    setup.reporter.prune();
    setup.reporter.resolveCatchUp(setup.commander(), 'send');
    assert.deepEqual(setup.outbox().map((row) => [row.event, row.state, row.reason]), [
      ['Music', 'skipped', 'replaced by a newer update'],
      ['Scan', 'pending', null],
      ['Music', 'sent', null],
    ]);
  } finally {
    await setup.close();
  }
});

test('reporting: while a catch-up waits, only what it could be compared with is kept; held messages too old to send are skipped', async () => {
  const comparing = createFakeService({ name: 'comparing', title: 'Comparing', stateKeys: (message) => [message.event], maxMessageAgeMs: 30 * 24 * 60 * 60 * 1000 });
  const plain = createFakeService({ name: 'plain', title: 'Plain' });
  const setup = await createReportingFixture({ services: [comparing, plain] });
  try {
    setup.fixture.writeJournal(sessionStart());
    await setup.fixture.build();
    const commanderId = setup.fixture.commanderId();
    const insert = setup.fixture.database.prepare(`
      INSERT INTO report_outbox (service, commander_id, event, category, event_timestamp, message, state, reason, created_at, updated_at)
      VALUES (?, ?, ?, 'other', ?, '{}', ?, ?, ?, ?)
    `);
    const add = (service, event, at, state, reason = null) => insert.run(service, commanderId, event, at, state, reason, at, at);
    add('comparing', 'sent before the catch-up', '2026-01-05T00:00:00Z', 'sent');
    add('comparing', 'held', '2026-02-10T00:00:00Z', 'held', 'catch-up');
    add('comparing', 'sent after the catch-up', '2026-02-11T00:00:00Z', 'sent');
    add('comparing', 'held too long', '2026-01-20T00:00:00Z', 'held', 'paused');
    add('plain', 'held', '2026-01-01T00:00:00Z', 'held', 'catch-up');
    add('plain', 'sent', '2026-02-11T00:00:00Z', 'sent');
    setup.clock.now = Date.parse('2026-03-01T00:00:00Z');

    setup.reporter.prune();
    const outbox = setup.fixture.database.prepare('SELECT service, event, state, reason FROM report_outbox ORDER BY id').all().map((row) => [row.service, row.event, row.state, row.reason]);
    assert.deepEqual(outbox, [
      // Older than any held message: never compared with, so it goes.
      ['comparing', 'held', 'held', 'catch-up'],
      ['comparing', 'sent after the catch-up', 'sent', null],
      // Over the service's 30 days: sending would skip it.
      ['comparing', 'held too long', 'skipped', 'too old for the service'],
      // No age limit: it waits. The service compares nothing, so what it sent goes.
      ['plain', 'held', 'held', 'catch-up'],
    ]);
  } finally {
    await setup.close();
  }
});

test('reporting: a journal read long after it was written counts as a catch-up too', async () => {
  const setup = await createReportingFixture();
  try {
    setup.fixture.writeJournal(sessionStart());
    await setup.fixture.build();
    setup.reporter.start();
    setup.reporter.setServiceEnabled(setup.commander(), 'fake', true);
    // After EDJT started, but read an hour later (a journal synced from another computer).
    setup.clock.now = Date.parse('2026-01-01T02:00:00Z');
    await playLive(setup, [event('Music', {}, '2026-01-01T01:00:00Z')]);
    assert.deepEqual(setup.outbox().map((row) => [row.state, row.reason]), [['held', 'catch-up']]);
    setup.reporter.resolveCatchUp(setup.commander(), 'discard');
    assert.deepEqual(setup.outbox().map((row) => [row.state, row.reason]), [['skipped', 'discarded']]);
  } finally {
    await setup.close();
  }
});

test('reporting: entries from a long wait in the main menu go by the login, so they stay live', async () => {
  const setup = await createReportingFixture();
  try {
    setup.fixture.writeJournal(sessionStart());
    await setup.fixture.build();
    setup.reporter.start();
    setup.reporter.setServiceEnabled(setup.commander(), 'fake', true);

    // The game sits in the menu for 20 minutes before loading in. Nothing in the file is stored until
    // its Commander event, so the menu entries are read 20 minutes old.
    const menuSession = (menuAt, loginAt, playAt) => [
      event('Fileheader', { part: 1, Odyssey: true, gameversion: '4.2.0.0', build: 'r1' }, menuAt),
      event('Music', {}, menuAt),
      event('Commander', { FID: 'F1', Name: 'TESTER' }, loginAt),
      event('LoadGame', { FID: 'F1', Commander: 'TESTER', Ship: 'sidewinder', ShipID: 1, Credits: 1000, GameMode: 'Solo' }, loginAt),
      event('Scan', {}, playAt),
    ];
    setup.fixture.writeJournal(menuSession('2026-01-01T00:40:00Z', '2026-01-01T01:00:00Z', '2026-01-01T01:00:30Z'));
    await setup.fixture.build();
    await setup.reporter.processNewEntries();
    assert.deepEqual(setup.outbox().map((row) => [row.event, row.state, row.reason]), [['Music', 'pending', null], ['Scan', 'pending', null]]);
    await setup.reporter.sendDue();
    assert.deepEqual(setup.services[0].sent.map((message) => message.message.event), ['Music', 'Scan']);

    // The same, synced from another computer an hour later: the login is old too, so it all waits.
    setup.clock.now = Date.parse('2026-01-01T03:00:00Z');
    setup.fixture.writeJournal(menuSession('2026-01-01T01:40:00Z', '2026-01-01T02:00:00Z', '2026-01-01T02:00:30Z'));
    await setup.fixture.build();
    await setup.reporter.processNewEntries();
    assert.deepEqual(setup.outbox().slice(2).map((row) => [row.event, row.state, row.reason]), [['Music', 'held', 'catch-up'], ['Scan', 'held', 'catch-up']]);
  } finally {
    await setup.close();
  }
});

test('reporting: pausing holds exploration (and other) data, drops market data, and resuming sends or discards', async () => {
  const setup = await createReportingFixture();
  try {
    setup.fixture.writeJournal(sessionStart());
    await setup.fixture.build();
    setup.reporter.start();
    setup.reporter.setServiceEnabled(setup.commander(), 'fake', true);
    await playLive(setup, [event('Scan', {}, '2026-01-01T01:00:00Z')]);

    setup.reporter.pause(setup.commander(), ['exploration', 'market']);
    assert.deepEqual(setup.outbox().map((row) => [row.state, row.reason]), [['held', 'paused']], 'what was waiting is held');
    await playLive(setup, [event('Scan', {}, '2026-01-01T01:00:10Z'), event('Market', {}, '2026-01-01T01:00:20Z'), event('Music', {}, '2026-01-01T01:00:30Z')]);
    assert.deepEqual(setup.outbox().map((row) => [row.event, row.state, row.reason]), [
      ['Scan', 'held', 'paused'], ['Scan', 'held', 'paused'], ['Market', 'skipped', 'paused'], ['Music', 'pending', null],
    ]);
    assert.deepEqual(setup.reporter.getSummary().commanders[0].heldWhilePaused, { exploration: 2, market: 0, other: 0 });
    assert.deepEqual(setup.reporter.getSummary().commanders[0].paused, ['exploration', 'market']);

    setup.reporter.resume(setup.commander(), ['exploration'], 'discard');
    assert.deepEqual(setup.outbox().slice(0, 2).map((row) => [row.state, row.reason]), [['skipped', 'discarded'], ['skipped', 'discarded']]);
    assert.deepEqual(setup.reporter.getSummary().commanders[0].paused, ['market']);

    setup.reporter.pause(setup.commander(), ['exploration']);
    await playLive(setup, [event('Scan', {}, '2026-01-01T01:00:40Z')]);
    setup.reporter.resume(setup.commander(), ['exploration'], 'send');
    await setup.reporter.sendDue();
    assert.deepEqual(setup.services[0].sent.map((message) => message.message.at), ['2026-01-01T01:00:30Z', '2026-01-01T01:00:40Z']);
  } finally {
    await setup.close();
  }
});

test('reporting: a failed send is retried later with growing waits; a stop ends sending for the commander', async () => {
  const service = createFakeService();
  const setup = await createReportingFixture({ services: [service] });
  try {
    setup.fixture.writeJournal(sessionStart());
    await setup.fixture.build();
    setup.reporter.start();
    setup.reporter.setServiceEnabled(setup.commander(), 'fake', true);
    await playLive(setup, [event('Music', {}, '2026-01-01T01:00:00Z')]);

    service.answer = (message) => ({ id: message.id, outcome: 'retry', reason: 'gateway down', httpStatus: 503 });
    await setup.reporter.sendDue();
    assert.deepEqual(setup.outbox().map((row) => [row.state, row.attempts]), [['pending', 1]]);
    await setup.reporter.sendDue();
    assert.equal(service.sent.length, 1, 'not tried again before its wait is up');
    setup.clock.now += 61 * 1000;
    await setup.reporter.sendDue();
    assert.equal(service.sent.length, 2);
    setup.clock.now += 61 * 1000;
    await setup.reporter.sendDue();
    assert.equal(service.sent.length, 2, 'the second wait is two minutes');

    service.answer = (message) => ({ id: message.id, outcome: 'failed', reason: 'refused', httpStatus: 400 });
    service.stop = { scope: 'commander', reason: 'The API key was refused.' };
    setup.clock.now += 5 * 60 * 1000;
    await setup.reporter.sendDue();
    assert.deepEqual(setup.outbox().map((row) => row.state), ['failed']);
    assert.equal(setup.reportingSettings.getError(setup.commander().key, 'fake'), 'The API key was refused.');

    service.stop = undefined;
    service.answer = (message) => ({ id: message.id, outcome: 'sent' });
    await playLive(setup, [event('Music', {}, '2026-01-01T01:10:00Z')]);
    setup.clock.now = Date.parse('2026-01-01T01:10:30Z');
    await setup.reporter.sendDue();
    assert.equal(service.sent.length, 3, 'nothing more is sent until the user changes something');
    setup.reporter.setServiceEnabled(setup.commander(), 'fake', true);
    await setup.reporter.sendDue();
    assert.equal(service.sent.length, 4);
  } finally {
    await setup.close();
  }
});

test('reporting: too-old messages and events switched off remotely are skipped; fields can be removed', async () => {
  const service = createFakeService({ maxMessageAgeMs: 60 * 60 * 1000 });
  const killSwitches = {
    check: (serviceName, event) => (event === 'Scan'
      ? { isOff: true, reason: 'bad Scan messages', removeFields: [] }
      : { isOff: false, reason: null, removeFields: event === 'Music' ? ['seen'] : [] }),
  };
  const setup = await createReportingFixture({ services: [service], killSwitches });
  try {
    setup.fixture.writeJournal(sessionStart());
    await setup.fixture.build();
    setup.reporter.start();
    setup.reporter.setServiceEnabled(setup.commander(), 'fake', true);
    await playLive(setup, [event('Music', {}, '2026-01-01T01:00:00Z'), event('Scan', {}, '2026-01-01T01:00:10Z')]);
    await setup.reporter.sendDue();
    assert.deepEqual(setup.outbox().map((row) => [row.event, row.state, row.reason]), [['Music', 'sent', null], ['Scan', 'skipped', 'switched off remotely: bad Scan messages']]);
    assert.equal(service.sent[0].message.seen, undefined, 'the switched-off field was taken out');

    await playLive(setup, [event('Music', {}, '2026-01-01T01:00:20Z')]);
    setup.clock.now = Date.parse('2026-01-01T03:00:00Z');
    await setup.reporter.sendDue();
    assert.deepEqual(setup.outbox().at(-1), { event: 'Music', category: 'other', state: 'skipped', reason: 'too old for the service', attempts: 0 });
  } finally {
    await setup.close();
  }
});

test('reporting: turning a service off drops what was waiting; turning it on again starts afresh', async () => {
  const setup = await createReportingFixture();
  try {
    setup.fixture.writeJournal(sessionStart());
    await setup.fixture.build();
    setup.reporter.start();
    setup.reporter.setServiceEnabled(setup.commander(), 'fake', true);
    await playLive(setup, [event('Music', {}, '2026-01-01T01:00:00Z')]);
    setup.reporter.setServiceEnabled(setup.commander(), 'fake', false);
    assert.deepEqual(setup.outbox().map((row) => [row.state, row.reason]), [['skipped', 'turned off']]);

    await playLive(setup, [event('Music', {}, '2026-01-01T01:00:10Z')]);
    setup.reporter.setServiceEnabled(setup.commander(), 'fake', true);
    await setup.reporter.processNewEntries();
    assert.equal(setup.outbox().length, 1, 'nothing from while it was off');
  } finally {
    await setup.close();
  }
});

test('reporting: a service that needs an API key stops with a clear error until one is set', async () => {
  const service = createFakeService({ needsApiKey: true, serviceNameLabel: 'Fake name' });
  const setup = await createReportingFixture({ services: [service] });
  try {
    setup.fixture.writeJournal(sessionStart());
    await setup.fixture.build();
    setup.reporter.start();
    setup.reporter.setServiceEnabled(setup.commander(), 'fake', true);
    await playLive(setup, [event('Music', {}, '2026-01-01T01:00:00Z')]);
    await setup.reporter.sendDue();
    assert.equal(setup.reportingSettings.getError(setup.commander().key, 'fake'), 'No Fake API key is set.');

    await setup.reportingSettings.setApiKey(setup.commander().key, 'fake', 'secret-key');
    await setup.reporter.sendDue();
    assert.equal(setup.reportingSettings.getError(setup.commander().key, 'fake'), 'No Fake name is set.');

    setup.reportingSettings.setServiceName(setup.commander().key, 'fake', 'Fake Name');
    await setup.reporter.sendDue();
    assert.deepEqual(service.sent[0].credentials, { commanderName: 'TESTER', fid: 'F1', apiKey: 'secret-key', serviceName: 'Fake Name' });
    const summary = setup.reporter.getSummary().commanders[0].services.fake;
    assert.equal(summary.hasApiKey, true);
    assert.equal(JSON.stringify(setup.reporter.getSummary()).includes('secret-key'), false, 'the key is never in the summary');
  } finally {
    await setup.close();
  }
});

test('reporting: settings and keys can only be changed on this computer or over HTTPS; pausing works anywhere', async () => {
  const setup = await createReportingFixture();
  let server;
  try {
    setup.fixture.writeJournal(sessionStart());
    await setup.fixture.build();
    const requestOrigin = { isLocal: false };
    const app = express();
    // As server.mjs sets it with --trust-proxy loopback: X-Forwarded-Proto is believed from here.
    app.set('trust proxy', ['loopback']);
    app.use(express.json());
    app.use('/api/reporting', createReportingRoutes({ reporter: setup.reporter, isLocal: () => requestOrigin.isLocal }));
    await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
    const call = async (method, apiPath, body, headers = {}) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/reporting${apiPath}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    };
    const commanderId = setup.fixture.commanderId();

    assert.equal((await call('PUT', `/commanders/${commanderId}/services/fake`, { enabled: true })).status, 403);
    assert.equal((await call('GET', '')).body.isSecure, false);
    const https = { 'X-Forwarded-Proto': 'https' };
    assert.equal((await call('GET', '', undefined, https)).body.isSecure, true);
    const overHttps = await call('PUT', `/commanders/${commanderId}/services/fake`, { enabled: true }, https);
    assert.equal(overHttps.status, 200, 'another device, over HTTPS through the trusted proxy');
    assert.equal(overHttps.body.isLocal, false);
    assert.equal((await call('PUT', `/commanders/${commanderId}/services/fake`, { enabled: false }, https)).status, 200);
    assert.equal((await call('POST', `/commanders/${commanderId}/pause`, { categories: ['exploration'] })).status, 200);
    assert.equal((await call('POST', `/commanders/${commanderId}/pause`, { categories: ['everything'] })).status, 400);
    assert.equal((await call('POST', `/commanders/${commanderId}/resume`, { categories: ['exploration'], held: 'maybe' })).status, 400);

    requestOrigin.isLocal = true;
    const enabled = await call('PUT', `/commanders/${commanderId}/services/fake`, { enabled: true });
    assert.equal(enabled.status, 200);
    assert.equal(enabled.body.commanders[0].services.fake.enabled, true);
    assert.equal((await call('PUT', `/commanders/${commanderId}/services/fake/api-key`, { apiKey: 'x' })).status, 400, 'Fake doesn’t use a key');
    assert.equal((await call('PUT', `/commanders/999/services/fake`, { enabled: true })).status, 404);
    assert.equal((await call('GET', '')).body.isLocal, true);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await setup.close();
  }
});

test('reporting: a service that needs a key and name can’t be turned on without them, and is turned off when they go', async () => {
  const setup = await createReportingFixture({ services: [createFakeService({ needsApiKey: true, serviceNameLabel: 'Fake name' })] });
  let server;
  try {
    setup.fixture.writeJournal(sessionStart());
    await setup.fixture.build();
    const app = express();
    app.use(express.json());
    app.use('/api/reporting', createReportingRoutes({ reporter: setup.reporter, isLocal: () => true }));
    await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
    const servicePath = `/api/reporting/commanders/${setup.fixture.commanderId()}/services/fake`;
    const call = async (method, apiPath, body) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}${apiPath}`, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    };
    const isEnabled = () => setup.reportingSettings.isEnabled(setup.commander().key, 'fake');

    assert.deepEqual(await call('PUT', servicePath, { enabled: true }), { status: 400, body: { error: 'Add the Fake API key first.' } });
    assert.equal((await call('PUT', `${servicePath}/api-key`, { apiKey: 'abc' })).status, 200);
    assert.deepEqual(await call('PUT', servicePath, { enabled: true }), { status: 400, body: { error: 'Add the Fake name first.' } });
    assert.equal((await call('PUT', servicePath, { enabled: true, serviceName: 'Name' })).status, 200, 'the name can come with turning it on');
    assert.equal(isEnabled(), true);

    assert.equal((await call('PUT', servicePath, { serviceName: '' })).status, 200);
    assert.equal(isEnabled(), false, 'clearing the name turns it off');
    assert.equal((await call('PUT', servicePath, { enabled: true, serviceName: 'Name' })).status, 200);
    assert.equal((await call('DELETE', `${servicePath}/api-key`)).status, 200);
    assert.equal(isEnabled(), false, 'removing the key turns it off');
    assert.equal((await call('PUT', servicePath, { enabled: false })).status, 200, 'turning off always works');

    // With the name there, adding the key turns the service on; replacing the key leaves it as it is.
    assert.equal(isEnabled(), false, 'the name is set, the key isn’t');
    assert.equal((await call('PUT', `${servicePath}/api-key`, { apiKey: 'def' })).status, 200);
    assert.equal(isEnabled(), true, 'the first key turns it on');
    assert.equal((await call('PUT', servicePath, { enabled: false })).status, 200);
    assert.equal((await call('PUT', `${servicePath}/api-key`, { apiKey: 'ghi' })).status, 200);
    assert.equal(isEnabled(), false, 'a replaced key doesn’t turn it back on');
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await setup.close();
  }
});

test('reporting: API keys are encrypted at rest and unreadable without the key file', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'edjt-secrets-'));
  try {
    const store = new SecretStore({ method: 'keyfile', keyDirectory: directory });
    const secret = await store.encrypt('inara-key-ä');
    assert.equal(secret.method, 'keyfile');
    assert.equal(secret.value.includes('inara-key'), false);
    assert.equal(await store.decrypt(secret), 'inara-key-ä');
    assert.equal(await store.decrypt({ ...secret, value: `${secret.value.slice(0, 30)}${secret.value[30] === 'A' ? 'B' : 'A'}${secret.value.slice(31)}` }), null, 'changed values are refused');

    const elsewhere = new SecretStore({ method: 'keyfile', keyDirectory: path.join(directory, 'another-computer') });
    assert.equal(await elsewhere.decrypt(secret), null, 'without the key file it reads as not set');
    writeFileSync(path.join(directory, 'secret.key'), 'damaged\n');
    assert.equal(await store.decrypt(secret), null);
    assert.equal(await store.decrypt({ method: 'dpapi', value: 'AAAA' }), null, 'a Windows-encrypted key can’t be read with a key file');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('reporting: API keys round-trip through Windows protected storage', { skip: process.platform !== 'win32' }, async () => {
  const store = new SecretStore({ method: 'dpapi' });
  const secret = await store.encrypt('edsm-key-€');
  assert.equal(secret.method, 'dpapi');
  assert.equal(await store.decrypt(secret), 'edsm-key-€');
});

test('reporting: remote switches apply to matching versions only, and fail open', async () => {
  assert.equal(versionMatches('0.6.1', '>=0.6.0 <0.6.2'), true);
  assert.equal(versionMatches('0.6.2', '>=0.6.0 <0.6.2'), false);
  assert.equal(versionMatches('0.6.2+abc', '=0.6.2'), true);
  assert.equal(versionMatches('1.0.0', undefined), true);
  assert.deepEqual(removeMessageFields({ message: { a: 1, b: { c: 2, d: 3 } } }, ['message.a', 'message.b.c', 'message.missing.x']), { message: { b: { d: 3 } } });

  const monitor = new KillSwitchMonitor({
    currentVersion: '0.6.1',
    fetchSwitches: async () => ({
      version: 1,
      switches: [
        { appVersions: '<0.6.0', service: 'inara', reason: 'old' },
        { appVersions: '>=0.6.0 <0.6.2', service: 'eddn', event: 'Scan', reason: 'bad scans' },
        { service: 'eddn', event: 'FSDJump', removeFields: ['message.Foo'] },
        { service: '*', event: 'Docked', reason: 'everything off for Docked' },
      ],
    }),
  });
  await monitor.refresh();
  assert.equal(monitor.check('inara').isOff, false, 'not for this version');
  assert.equal(monitor.check('eddn').isOff, false, 'one event doesn’t stop the service');
  assert.deepEqual(monitor.check('eddn', 'Scan'), { isOff: true, reason: 'bad scans', removeFields: [] });
  assert.deepEqual(monitor.check('eddn', 'FSDJump'), { isOff: false, reason: null, removeFields: ['message.Foo'] });
  assert.equal(monitor.check('edsm', 'Docked').isOff, true);

  const failing = new KillSwitchMonitor({ fetchSwitches: async () => { throw new Error('offline'); } });
  await failing.refresh();
  assert.equal(failing.check('eddn', 'Scan').isOff, false);
  const missing = new KillSwitchMonitor({ fetchSwitches: async () => null });
  await missing.refresh();
  assert.deepEqual(missing.switches, []);
});

test('reporting: the mock servers answer like EDDN, Inara and EDSM, and record each request', async () => {
  const servers = await startMockReportingServers();
  try {
    const base = `http://127.0.0.1:${servers.port}`;
    const eddn = await fetch(`${base}/eddn/upload/`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }, body: gzipSync(JSON.stringify({ $schemaRef: 'x/test' })) });
    assert.equal(await eddn.text(), 'OK');
    assert.equal(servers.requests[0].body.$schemaRef, 'x/test', 'gzipped bodies are recorded unzipped');

    const inara = await (await fetch(`${base}/inara/inapi/v1/`, { method: 'POST', body: JSON.stringify({ header: {}, events: [{ eventName: 'a', eventCustomID: 7 }, { eventName: 'b' }] }) })).json();
    assert.deepEqual(inara, { header: { eventStatus: 200 }, events: [{ eventStatus: 200, eventCustomID: 7 }, { eventStatus: 200 }] });

    const edsmBody = new URLSearchParams({ commanderName: 'TESTER', apiKey: 'k', message: JSON.stringify([{ event: 'FSDJump' }, { event: 'Docked' }]) });
    const edsm = await (await fetch(`${base}/edsm/api-journal-v1`, { method: 'POST', body: edsmBody })).json();
    assert.equal(edsm.msgnum, 100);
    assert.equal(edsm.events.length, 2);
    assert.ok((await (await fetch(`${base}/edsm/api-journal-v1/discard`)).json()).includes('Music'));

    servers.respondWith('inara', () => ({ status: 200, body: { header: { eventStatus: 400, eventStatusText: 'Invalid API key' } } }));
    assert.equal((await (await fetch(`${base}/inara/inapi/v1/`, { method: 'POST', body: '{}' })).json()).header.eventStatus, 400);
    assert.equal(servers.requests.length, 5);
  } finally {
    await servers.close();
  }
});
