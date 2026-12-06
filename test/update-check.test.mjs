import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { EventHub } from '../src/events/event-hub.mjs';
import { fetchLatestRelease, GITHUB_REPOSITORY, RELEASES_PAGE_URL } from '../src/github/github-requests.mjs';
import { compareVersions, UpdateMonitor } from '../src/github/update-check.mjs';
import { SettingsStore } from '../src/settings/settings-store.mjs';

// Nothing here reaches GitHub: the release is always faked.

test('update check: versions compare the semver way', () => {
  assert.ok(compareVersions('0.6.0', '0.5.0') > 0);
  assert.ok(compareVersions('0.5.0', '0.5.1') < 0);
  assert.ok(compareVersions('1.0.0', '0.99.99') > 0);
  assert.ok(compareVersions('0.10.0', '0.9.0') > 0, 'numbers, not text');
  assert.equal(compareVersions('0.5.0', '0.5.0'), 0);
  assert.equal(compareVersions('0.5.0', '0.5.0+abc1234'), 0, 'a build from a branch is that version');
  assert.ok(compareVersions('0.5.0', '0.5.0-beta.1') > 0, 'the release comes after its prerelease');
  assert.ok(compareVersions('0.5.0-beta.2', '0.5.0-beta.1') > 0);
  assert.ok(compareVersions('0.5.0-beta.10', '0.5.0-beta.9') > 0);
  assert.ok(compareVersions('0.5.0-rc.1', '0.5.0-beta.9') > 0);
  assert.ok(compareVersions('0.5.0-beta.1', '0.5.0-beta') > 0);
  assert.ok(compareVersions('nonsense', '0.0.1') < 0, 'a tag that isn’t a version never counts as newer');
});

function createTemporarySettings() {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'edjt-update-check-'));
  return { settings: new SettingsStore({ filePath: path.join(directory, 'settings.json') }), remove: () => rmSync(directory, { recursive: true, force: true }) };
}

test('update check: reports a newer release, and nothing newer otherwise', async () => {
  const { settings, remove } = createTemporarySettings();
  try {
    const eventHub = new EventHub();
    const published = [];
    eventHub.on('update', ({ topic, payload }) => published.push({ topic, payload }));
    let release = { version: '0.6.0', url: 'https://example.test/v0.6.0', publishedAt: '2026-11-28T10:00:00Z' };
    const monitor = new UpdateMonitor({ eventHub, settings, currentVersion: '0.5.0', fetchLatest: async () => release });

    assert.equal(settings.getSettings().checkForUpdates, true, 'on by default');
    await monitor.check();
    assert.equal(monitor.status.isNewer, true);
    assert.equal(monitor.status.latestVersion, '0.6.0');
    assert.equal(monitor.status.url, 'https://example.test/v0.6.0');
    assert.equal(published.at(-1).topic, 'update');

    release = { version: '0.5.0', url: 'https://example.test/v0.5.0', publishedAt: null };
    await monitor.check();
    assert.equal(monitor.status.isNewer, false);

    release = null;
    await monitor.check();
    assert.equal(monitor.status.isNewer, false, 'no release published yet');
    assert.equal(monitor.status.latestVersion, null);
  } finally {
    remove();
  }
});

test('update check: turned off in settings, GitHub isn’t asked and the result is forgotten', async () => {
  const { settings, remove } = createTemporarySettings();
  try {
    let requestCount = 0;
    const monitor = new UpdateMonitor({
      eventHub: new EventHub(),
      settings,
      currentVersion: '0.5.0',
      fetchLatest: async () => {
        requestCount++;
        return { version: '0.6.0', url: 'https://example.test', publishedAt: null };
      },
    });
    await monitor.check();
    assert.equal(requestCount, 1);

    settings.updateSettings({ checkForUpdates: false });
    await monitor.runningCheck;
    assert.equal(monitor.status, null, 'turning it off hides the update at once');
    await monitor.check();
    assert.equal(requestCount, 1, 'no request while it’s off');

    settings.updateSettings({ checkForUpdates: true });
    await monitor.runningCheck;
    assert.equal(requestCount, 2, 'turning it on checks straight away');
    assert.equal(monitor.status.isNewer, true);

    assert.deepEqual(settings.updateSettings({ checkForUpdates: 'yes' }).errors, { checkForUpdates: 'Must be true or false.' });
  } finally {
    remove();
  }
});

test('update check: Check Now asks GitHub even with the automatic checks turned off', async () => {
  const { settings, remove } = createTemporarySettings();
  try {
    settings.updateSettings({ checkForUpdates: false });
    let requestCount = 0;
    const monitor = new UpdateMonitor({
      eventHub: new EventHub(),
      settings,
      currentVersion: '0.5.0',
      fetchLatest: async () => {
        requestCount++;
        return { version: '0.6.0', url: 'https://example.test', publishedAt: null };
      },
    });
    await monitor.check();
    assert.equal(requestCount, 0, 'the automatic check asks nothing');

    assert.equal(await monitor.check({ isManual: true }), null);
    assert.equal(requestCount, 1);
    assert.equal(monitor.status.isNewer, true);

    // The next automatic (hourly) check still asks nothing, and leaves the asked-for result shown.
    await monitor.check();
    assert.equal(requestCount, 1);
    assert.equal(monitor.status.isNewer, true);
  } finally {
    remove();
  }
});

test('update check: a failed check keeps the last result', async () => {
  const { settings, remove } = createTemporarySettings();
  try {
    let isGitHubDown = false;
    const monitor = new UpdateMonitor({
      eventHub: new EventHub(),
      settings,
      currentVersion: '0.5.0',
      fetchLatest: async () => {
        if (isGitHubDown) throw new Error('GitHub answered 503');
        return { version: '0.6.0', url: 'https://example.test', publishedAt: null };
      },
    });
    assert.equal(await monitor.check(), null, 'a check that worked has no failure');
    isGitHubDown = true;
    // Settings → Updates → Check Now shows why it failed.
    assert.equal(await monitor.check(), 'GitHub answered 503');
    assert.equal(monitor.status.isNewer, true);
  } finally {
    remove();
  }
});

test('update check: reads GitHub’s latest release, and none published is no error', async () => {
  const requests = [];
  const fakeFetch = (answers) => async (url, options) => {
    requests.push({ url, options });
    const { status, body } = answers.shift();
    return { status, ok: status >= 200 && status < 300, json: async () => body };
  };

  const release = await fetchLatestRelease({
    fetch: fakeFetch([{ status: 200, body: { tag_name: 'v0.6.0', html_url: 'https://github.com/x/releases/tag/v0.6.0', published_at: '2026-11-28T10:00:00Z' } }]),
  });
  assert.deepEqual(release, { version: '0.6.0', url: 'https://github.com/x/releases/tag/v0.6.0', publishedAt: '2026-11-28T10:00:00Z' });
  assert.equal(requests[0].url, `https://api.github.com/repos/${GITHUB_REPOSITORY}/releases/latest`);
  assert.match(requests[0].options.headers['User-Agent'], /^ED Journal Tool\//);

  assert.equal(await fetchLatestRelease({ fetch: fakeFetch([{ status: 404, body: {} }]) }), null);
  await assert.rejects(fetchLatestRelease({ fetch: fakeFetch([{ status: 403, body: {} }]) }), /GitHub answered 403/);

  const withoutPage = await fetchLatestRelease({ fetch: fakeFetch([{ status: 200, body: { tag_name: '0.6.0' } }]) });
  assert.equal(withoutPage.url, RELEASES_PAGE_URL);
});
