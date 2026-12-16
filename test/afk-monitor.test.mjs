import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import express from 'express';
import { AfkMonitorAutoStop } from '../src/afk-monitor/afk-monitor-auto-stop.mjs';
import { AfkMonitorLauncher } from '../src/afk-monitor/afk-monitor-launcher.mjs';
import { findJournalFileArgument, findManagedArgument, hasTestArgument, splitCommand, windowCommandLine } from '../src/afk-monitor/command-line.mjs';
import { listFolder } from '../src/afk-monitor/folder-listing.mjs';
import { createAfkMonitorRoutes } from '../src/server/routes/afk-monitor-routes.mjs';
import { SettingsStore } from '../src/settings/settings-store.mjs';
import { createFixture, event, sessionStart } from './helpers/journal-fixture.mjs';

test('afk monitor: commands are split into words, with quotes keeping spaces', () => {
  assert.deepEqual(splitCommand('afk_monitor.exe -p Combat'), ['afk_monitor.exe', '-p', 'Combat']);
  assert.deepEqual(splitCommand('"C:\\Program Files\\AFK\\afk_monitor.exe"  -t '), ['C:\\Program Files\\AFK\\afk_monitor.exe', '-t']);
  assert.deepEqual(splitCommand('py afk_monitor.py -p "My Profile" ""'), ['py', 'afk_monitor.py', '-p', 'My Profile', '']);
  assert.deepEqual(splitCommand('   '), []);
});

test('afk monitor: the journal arguments EDJT passes itself are refused in the command', () => {
  assert.equal(findManagedArgument(['afk_monitor.exe', '-p', 'x']), null);
  assert.equal(findManagedArgument(['afk_monitor.exe', '-s', 'Journal.x.log']), '-s');
  assert.equal(findManagedArgument(['afk_monitor.exe', '--Journal=C:\\x']), '--Journal=C:\\x');
  assert.equal(findManagedArgument(['afk_monitor.exe', '-f']), '-f');
});

test('afk monitor: a running monitor’s journal is read from its command line, however it was quoted', () => {
  const file = 'Journal.2026-12-11T141508.01.log';
  assert.equal(findJournalFileArgument(`C:\\AFK\\afk_monitor.exe -t -j C:\\J -s ${file}`), file);
  assert.equal(findJournalFileArgument(`"C:\\AFK\\afk_monitor.exe"  "-t" "-j" "C:\\J" "-s" "${file}"`), file);
  assert.equal(findJournalFileArgument(`python3 afk_monitor.py --setfile=${file}`), file);
  assert.equal(findJournalFileArgument(`C:\\Windows\\System32\\conhost.exe --headless -- afk_monitor.exe -s ${file}`), file);
  assert.equal(findJournalFileArgument(`notepad.exe C:\\J\\${file}`), null, 'a journal opened in something else isn’t a monitor');
  assert.equal(findJournalFileArgument('afk_monitor.exe -s Journal.250325205917.01.log'), null, 'old journal names aren’t taken by -s');
});

test('afk monitor: a window is opened through cmd’s start, every word quoted, refusing " and %', () => {
  assert.equal(
    windowCommandLine('AFK Monitor: CMDR A&B', ['C:\\AFK\\afk_monitor.exe', '-j', 'C:\\Journals\\', '-s', 'Journal.2026-12-11T141508.01.log']),
    '/d /s /c "start "AFK Monitor: CMDR A&B" "C:\\AFK\\afk_monitor.exe" "-j" "C:\\Journals\\\\" "-s" "Journal.2026-12-11T141508.01.log""',
  );
  assert.throws(() => windowCommandLine('t', ['afk.exe', '-p', '%PATH%']), /%/);
});

test('afk monitor: the folder picker lists folders first, and files when asked', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'edjt-afk-folders-'));
  try {
    mkdirSync(path.join(directory, 'b-folder'));
    mkdirSync(path.join(directory, 'A-folder'));
    writeFileSync(path.join(directory, 'afk_monitor.exe'), '');
    const foldersOnly = await listFolder(directory);
    assert.deepEqual(foldersOnly.entries.map((entry) => entry.name), ['A-folder', 'b-folder']);
    assert.equal(foldersOnly.parent, path.dirname(directory));
    const withFiles = await listFolder(directory, { includeFiles: true });
    assert.deepEqual(withFiles.entries.map((entry) => [entry.name, entry.isDirectory]), [['A-folder', true], ['b-folder', true], ['afk_monitor.exe', false]]);
    assert.equal(withFiles.entries[2].path, path.join(directory, 'afk_monitor.exe'));
    if (process.platform === 'win32') {
      const drives = await listFolder('');
      assert.ok(drives.entries.some((entry) => /^[A-Z]:\\$/.test(entry.name)), 'an empty path lists the drives');
      assert.equal((await listFolder(path.parse(directory).root)).parent, '', 'above a drive come the drives');
    }
    await assert.rejects(listFolder(path.join(directory, 'missing')), { code: 'ENOENT' });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

/** A stand-in child process: what's written to stdout is its console output. */
function fakeChild(pid) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  return child;
}

/**
 * A fixture with one commander playing now (their journal is active), a folder with a stand-in
 * afk_monitor.exe, and a launcher whose processes are stand-ins.
 */
async function withLauncher(run, { platform = 'win32', isTestMode = false, journalEvents = [event('Music', { MusicTrack: 'Combat' }, '2026-06-01T00:00:01Z')] } = {}) {
  const fixture = await createFixture();
  const programDirectory = path.join(path.dirname(fixture.journalDirectory), 'afk');
  mkdirSync(programDirectory);
  writeFileSync(path.join(programDirectory, 'afk_monitor.exe'), '');
  // Written as the game would be writing it now, so it's active; read, with the stats built.
  const writeActiveJournal = async (events, fileName) => {
    const name = fixture.writeJournal(events, { fileName });
    const now = new Date();
    utimesSync(path.join(fixture.journalDirectory, name), now, now);
    await fixture.build();
    fixture.ingester.refreshActiveFiles();
    return name;
  };
  let journalEntries = [...sessionStart({ commander: 'PILOT', at: '2026-06-01T00:00:00Z' }), ...journalEvents];
  const journalFile = await writeActiveJournal(journalEntries);

  const settings = new SettingsStore({ filePath: path.join(path.dirname(fixture.journalDirectory), 'settings.json'), definitions: {} });
  const published = [];
  const spawned = [];
  const stopped = [];
  let runningProcesses = [];
  let nextPid = 100;
  const launcher = new AfkMonitorLauncher({
    settings,
    database: fixture.database,
    eventHub: { publish: (topic, payload) => published.push({ topic, payload }) },
    isTestMode,
    platform,
    listProcesses: async () => runningProcesses,
    stopProcess: async (pid) => {
      stopped.push(pid);
      spawned.find((call) => call.child.pid === pid)?.child.emit('exit', null);
    },
    spawnProcess: (command, args, options) => {
      const child = fakeChild(nextPid += 1);
      spawned.push({ command, args, options, child });
      // cmd's start returns at once, the monitor having gone off into its window.
      if (options.windowsVerbatimArguments) setImmediate(() => child.emit('exit', 0));
      return child;
    },
  });
  try {
    await run({
      fixture,
      launcher,
      settings,
      programDirectory,
      journalFile,
      commanderId: fixture.commanderId('PILOT'),
      published,
      spawned,
      stopped,
      setRunningProcesses: (processes) => { runningProcesses = processes; },
      /** Adds entries to the commander's journal, as the game writing more of it. */
      addToJournal: async (events) => {
        journalEntries = [...journalEntries, ...events];
        await writeActiveJournal(journalEntries, journalFile);
      },
      /** Starts another journal (the commander logging in again) and returns its name; or, given its name, writes it again. */
      writeNextJournal: (events, fileName) => writeActiveJournal(events, fileName),
    });
  } finally {
    await fixture.close();
  }
}

test('afk monitor: settings are checked before they’re kept', () => withLauncher(async ({ launcher, settings, programDirectory }) => {
  assert.equal(launcher.isConfigured, false);
  assert.deepEqual(launcher.saveSettings({ runIn: path.join(programDirectory, 'missing'), command: 'afk_monitor.exe' }).errors, { runIn: 'There’s no such folder.' });
  assert.match(launcher.saveSettings({ runIn: programDirectory, command: 'afk_monitor.exe -s Journal.x.log' }).errors.command, /Leave out -s/);
  assert.match(launcher.saveSettings({ runIn: programDirectory, command: '.\\other.exe' }).errors.command, /no \.\\other\.exe in that folder/);
  assert.match(launcher.saveSettings({ runIn: '', command: 'afk_monitor.exe' }).errors.runIn, /Choose the folder/);
  assert.equal(launcher.saveSettings({ showWindow: 'yes' }).errors.showWindow, 'Must be true or false.');
  assert.equal(settings.getAfkMonitor().command, undefined, 'nothing is kept while anything is wrong');

  // A bare name ("py") is left for the PATH; a program in the folder is found there.
  assert.deepEqual(launcher.saveSettings({ runIn: programDirectory, command: ' py afk_monitor.py ' }).settings, { runIn: programDirectory, command: 'py afk_monitor.py', showWindow: false });
  assert.equal(launcher.saveSettings({ runIn: programDirectory, command: 'afk_monitor.exe -p Combat', showWindow: true }).errors, undefined);
  assert.equal(launcher.isConfigured, true);
  assert.equal(launcher.resolveProgram('afk_monitor.exe', programDirectory), path.join(programDirectory, 'afk_monitor.exe'));
  assert.equal(launcher.resolveProgram('py', programDirectory), 'py');
}));

test('afk monitor: a window of its own is only offered on Windows', () => withLauncher(async ({ launcher, programDirectory }) => {
  assert.equal(launcher.canShowWindow, false);
  assert.equal(launcher.saveSettings({ runIn: programDirectory, command: 'afk_monitor.exe', showWindow: true }).errors.showWindow, 'A window of its own is only for Windows.');
}, { platform: 'linux' }));

test('afk monitor: started hidden for the commander’s journal, its console followed, and stopped', () => withLauncher(async ({ fixture, launcher, programDirectory, journalFile, commanderId, published, spawned, stopped }) => {
  await assert.rejects(launcher.launch(commanderId), { status: 409, message: /Set up AFK Monitor/ });
  launcher.saveSettings({ runIn: programDirectory, command: 'afk_monitor.exe -p Combat' });

  let status = await launcher.getStatus();
  assert.deepEqual(status.monitors.map((monitor) => [monitor.commanderId, monitor.journalFile, monitor.isRunning]), [[commanderId, journalFile, false]]);

  await launcher.launch(commanderId);
  assert.equal(spawned.length, 1);
  const { command, args, options, child } = spawned[0];
  assert.match(command, /conhost\.exe$/i);
  assert.deepEqual(args, [
    '--headless', '--width', '110', '--height', '32', '--',
    path.join(programDirectory, 'afk_monitor.exe'), '-p', 'Combat', '-j', fixture.journalDirectory, '-s', journalFile,
  ]);
  assert.equal(options.cwd, programDirectory);
  assert.equal(options.windowsHide, true);
  assert.ok(published.some((update) => update.topic === 'afkMonitor'));

  child.stdout.write('ED AFK Monitor\r\n');
  const seen = [];
  let hasEnded = false;
  const stopFollowing = launcher.followConsole(commanderId, { onOutput: (text) => seen.push(text), onExit: () => { hasEnded = true; } });
  assert.ok(stopFollowing);
  await new Promise(setImmediate);
  child.stdout.write('Kill 1\r\n');
  await new Promise(setImmediate);
  assert.deepEqual(seen, ['ED AFK Monitor\r\n', 'Kill 1\r\n'], 'what was written before, then each new piece');

  status = await launcher.getStatus();
  assert.equal(status.monitors[0].isRunning, true);
  assert.equal(status.monitors[0].isHidden, true);
  await assert.rejects(launcher.launch(commanderId), { status: 409, message: /already watching/ });

  await launcher.stop(commanderId);
  assert.deepEqual(stopped, [child.pid]);
  assert.equal(hasEnded, true);
  assert.match(seen.at(-1), /\[Stopped\]/);
  stopFollowing();
  status = await launcher.getStatus();
  assert.equal(status.monitors[0].isRunning, false);
  assert.equal(status.monitors[0].hasConsole, true, 'its last output can still be read');
  await assert.rejects(launcher.stop(commanderId), { status: 409, message: /No AFK Monitor/ });
}));

test('afk monitor: one started elsewhere counts as running, and can be stopped', () => withLauncher(async ({ launcher, programDirectory, journalFile, commanderId, spawned, stopped, setRunningProcesses }) => {
  launcher.saveSettings({ runIn: programDirectory, command: 'afk_monitor.exe' });
  setRunningProcesses([{ pid: 4242, parentPid: 1, name: 'afk_monitor.exe', commandLine: `afk_monitor.exe -s ${journalFile.toLowerCase()}`, journalFile: journalFile.toLowerCase() }]);
  const [monitor] = (await launcher.getStatus()).monitors;
  assert.equal(monitor.isRunning, true);
  assert.equal(monitor.hasConsole, false, 'EDJT can’t show the console of one it didn’t start');
  await assert.rejects(launcher.launch(commanderId), { status: 409 });
  assert.equal(spawned.length, 0);
  await launcher.stop(commanderId);
  assert.deepEqual(stopped, [4242]);
}));

test('afk monitor: in a window through cmd’s start, counted as running until it shows up', () => withLauncher(async ({ fixture, launcher, programDirectory, journalFile, commanderId, spawned }) => {
  launcher.saveSettings({ runIn: programDirectory, command: 'afk_monitor.exe', showWindow: true });
  await launcher.launch(commanderId);
  const { command, args, options } = spawned[0];
  assert.match(command, /cmd\.exe$/i);
  assert.equal(options.windowsVerbatimArguments, true);
  assert.equal(args[0], `/d /s /c "start "AFK Monitor: CMDR PILOT" "${path.join(programDirectory, 'afk_monitor.exe')}" "-j" "${fixture.journalDirectory}" "-s" "${journalFile}" "-t""`);
  const [monitor] = (await launcher.getStatus()).monitors;
  assert.equal(monitor.isRunning, true, 'not yet in the process list, but just started');
  assert.equal(monitor.isStarting, true);
  await assert.rejects(launcher.launch(commanderId), { status: 409 });
}, { isTestMode: true }));

test('afk monitor: the development server’s monitors are told apart by -t', () => {
  assert.equal(hasTestArgument('C:\\AFK\\afk_monitor.exe -p Combat -j C:\\J -s Journal.2026-12-11T141508.01.log -t'), true);
  assert.equal(hasTestArgument('"afk_monitor.exe" "-t" "-s" "Journal.2026-12-11T141508.01.log"'), true);
  assert.equal(hasTestArgument('python3 afk_monitor.py --test --setfile=Journal.2026-12-11T141508.01.log'), true);
  assert.equal(hasTestArgument('afk_monitor.exe -p test-profile -s Journal.2026-12-11T141508.01.log'), false);
  assert.equal(hasTestArgument('C:\\tools-t\\afk_monitor.exe -T'), false);
});

// A massacre stack in Anana, and a combat session there: the stack's combat panel shows.
const IN_STACK_SYSTEM = [
  event('Location', { StarSystem: 'Anana' }, '2026-06-01T00:00:02Z'),
  event('MissionAccepted', {
    Name: 'Mission_MassacreWing', LocalisedName: 'Kill Anana Brotherhood pirates', MissionID: 1, Faction: 'Earls of Anana',
    TargetFaction: 'Anana Brotherhood', KillCount: 20, DestinationSystem: 'Anana', Reward: 10_000_000, Wing: true, Expiry: '2099-01-01T00:00:00Z',
  }, '2026-06-01T00:00:03Z'),
  event('SupercruiseDestinationDrop', { Type: '$MULTIPLAYER_SCENARIO79_TITLE;', Type_Localised: 'Resource Extraction Site [High]', Threat: 0 }, '2026-06-01T00:00:04Z'),
];

/** The launcher set up, and an auto-stop for it, not yet looked with. */
function startAutoStop({ launcher, fixture, programDirectory }) {
  launcher.saveSettings({ runIn: programDirectory, command: 'afk_monitor.exe' });
  return new AfkMonitorAutoStop({ launcher, database: fixture.database, eventHub: new EventEmitter() });
}

test('afk monitor: stopped by itself once the commander leaves the stack’s system, with any other monitor of the journal', () => withLauncher(async (context) => {
  const { launcher, journalFile, commanderId, spawned, stopped, setRunningProcesses, addToJournal } = context;
  const autoStop = startAutoStop(context);
  await autoStop.check();
  assert.deepEqual([...autoStop.shownJournals.values()], [journalFile], 'the panel shows');

  await launcher.launch(commanderId);
  const hiddenPid = spawned[0].child.pid;
  assert.deepEqual(launcher.settings.getInternal('afkMonitorsRunningHidden'), [{ pid: hiddenPid, journalFile }], 'noted, in case EDJT is killed');
  // One started by hand for the same journal, and one the development server started (-t).
  setRunningProcesses([
    { pid: 4242, parentPid: 1, name: 'afk_monitor.exe', commandLine: `afk_monitor.exe -s ${journalFile}`, journalFile },
    { pid: 4343, parentPid: 1, name: 'afk_monitor.exe', commandLine: `afk_monitor.exe -s ${journalFile} -t`, journalFile },
  ]);
  await addToJournal([event('SupercruiseEntry', { StarSystem: 'Anana' }, '2026-06-01T01:00:00Z')]);
  await autoStop.check();
  assert.deepEqual(stopped, [], 'supercruise in the same system leaves the panel (as the last session)');

  await addToJournal([event('FSDJump', { StarSystem: 'Elsewhere' }, '2026-06-01T01:01:00Z')]);
  await autoStop.check();
  assert.deepEqual(stopped, [hiddenPid, 4242], 'the hidden one and the one started by hand, not the other copy’s');
  assert.equal(launcher.settings.getInternal('afkMonitorsRunningHidden'), undefined);
  assert.equal(autoStop.shownJournals.size, 0);
}, { journalEvents: IN_STACK_SYSTEM }));

test('afk monitor: stopped by itself when the commander logs in again (a new journal) or the game closes', () => withLauncher(async (context) => {
  const { launcher, journalFile, commanderId, spawned, stopped, writeNextJournal } = context;
  const autoStop = startAutoStop(context);
  await autoStop.check();
  await launcher.launch(commanderId);

  const nextEntries = [...sessionStart({ commander: 'PILOT', at: '2026-06-01T02:00:00Z' }), event('Location', { StarSystem: 'Anana' }, '2026-06-01T02:00:01Z')];
  const nextJournal = await writeNextJournal(nextEntries);
  await autoStop.check();
  assert.deepEqual(stopped, [spawned[0].child.pid], 'the old journal’s monitor');
  assert.deepEqual([...autoStop.shownJournals.values()], [nextJournal], 'the new journal shows the panel (the last session)');

  await launcher.launch(commanderId);
  assert.ok(spawned[1].args.includes(nextJournal));
  await writeNextJournal([...nextEntries, event('Shutdown', {}, '2026-06-01T03:00:01Z')], nextJournal);
  await autoStop.check();
  assert.deepEqual(stopped, [spawned[0].child.pid, spawned[1].child.pid], 'with no journal active, the panel is gone');
  assert.notEqual(journalFile, nextJournal);
}, { journalEvents: IN_STACK_SYSTEM }));

test('afk monitor: a hidden one started for a journal without a combat panel is stopped, as nothing would show it', () => withLauncher(async (context) => {
  const { launcher, commanderId, spawned, stopped } = context;
  const autoStop = startAutoStop(context);
  await autoStop.check();
  assert.equal(autoStop.shownJournals.size, 0);
  await launcher.launch(commanderId);
  await autoStop.check();
  assert.deepEqual(stopped, [spawned[0].child.pid]);
}));

test('afk monitor: hidden ones left running when EDJT was killed are stopped on the next start, unless their panel shows', async () => {
  const orphansOf = (journalFile) => [
    // The console host ended with EDJT; AFK Monitor carried on (its parent ID is still the host's).
    { pid: 600, parentPid: 500, name: 'afk_monitor.exe', commandLine: `afk_monitor.exe -s ${journalFile}`, journalFile },
    // Started by hand for the same journal: not EDJT's.
    { pid: 700, parentPid: 1, name: 'afk_monitor.exe', commandLine: `afk_monitor.exe -s ${journalFile}`, journalFile },
  ];
  await withLauncher(async (context) => {
    const { launcher, journalFile, stopped, setRunningProcesses } = context;
    launcher.settings.setInternal({ afkMonitorsRunningHidden: [{ pid: 500, journalFile }, { pid: 501, journalFile: 'Journal.2026-05-01T000000.01.log' }] });
    setRunningProcesses(orphansOf(journalFile));
    await startAutoStop(context).check();
    assert.deepEqual(stopped, [600]);
    assert.equal(launcher.settings.getInternal('afkMonitorsRunningHidden'), undefined, 'nothing is left noted');
  });

  await withLauncher(async (context) => {
    const { launcher, journalFile, stopped, setRunningProcesses, addToJournal } = context;
    launcher.settings.setInternal({ afkMonitorsRunningHidden: [{ pid: 500, journalFile }] });
    setRunningProcesses(orphansOf(journalFile));
    const autoStop = startAutoStop(context);
    await autoStop.check();
    assert.deepEqual(stopped, [], 'its panel shows, and the panel’s button can stop it');
    assert.deepEqual(launcher.settings.getInternal('afkMonitorsRunningHidden'), [{ pid: 500, journalFile }], 'still noted');
    await addToJournal([event('FSDJump', { StarSystem: 'Elsewhere' }, '2026-06-01T01:01:00Z')]);
    await autoStop.check();
    assert.deepEqual(stopped, [600, 700], 'once the panel goes, as any monitor of the journal is');
    assert.equal(launcher.settings.getInternal('afkMonitorsRunningHidden'), undefined);
  }, { journalEvents: IN_STACK_SYSTEM });
});

test('afk monitor: setting up needs a secure connection, starting it only a login', async () => {
  await withLauncher(async ({ launcher, programDirectory, commanderId }) => {
    const passwordChecks = [];
    const app = express();
    app.use(express.json());
    const isLocal = (request) => request.headers['x-test-remote'] !== '1';
    const isSecure = (request) => isLocal(request) || request.headers['x-test-https'] === '1';
    app.use('/api/afk-monitor', createAfkMonitorRoutes({
      launcher,
      isLocal,
      isSecure,
      // As auth.mjs: refused unless secure, and from another device the password is needed.
      checkCurrentPassword: async (request, response) => {
        passwordChecks.push(request.body?.currentPassword);
        if (!isSecure(request)) {
          response.status(403).json({ code: 'insecure' });
          return false;
        }
        return true;
      },
    }));
    const server = await new Promise((resolve) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
    const call = async (apiPath, { method = 'GET', body, headers = {} } = {}) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}${apiPath}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
      return { status: response.status, body: await response.json() };
    };
    const remote = { 'X-Test-Remote': '1' };
    try {
      const plain = await call('/api/afk-monitor', { headers: remote });
      assert.equal(plain.body.isSecure, false);
      assert.equal(plain.body.settings, undefined, 'the command isn’t shown over plain HTTP');
      assert.equal((await call('/api/afk-monitor/settings', { method: 'PUT', headers: remote, body: { runIn: programDirectory, command: 'afk_monitor.exe', showWindow: false } })).status, 403);
      assert.equal((await call(`/api/afk-monitor/browse?path=${encodeURIComponent(programDirectory)}`, { headers: remote })).status, 403);

      const saved = await call('/api/afk-monitor/settings', { method: 'PUT', body: { runIn: programDirectory, command: 'afk_monitor.exe', showWindow: false } });
      assert.equal(saved.status, 200);
      assert.equal((await call('/api/afk-monitor')).body.settings.command, 'afk_monitor.exe');
      const invalid = await call('/api/afk-monitor/settings', { method: 'PUT', body: { runIn: programDirectory, command: 'afk_monitor.exe -f', showWindow: false } });
      assert.equal(invalid.status, 400);
      assert.match(invalid.body.errors.command, /-f/);
      assert.equal((await call(`/api/afk-monitor/browse?path=${encodeURIComponent(programDirectory)}&files=1`)).body.entries[0].name, 'afk_monitor.exe');

      const launched = await call('/api/afk-monitor/launch', { method: 'POST', headers: remote, body: { commanderId } });
      assert.equal(launched.status, 200, 'any logged-in device can start it');
      assert.equal(launched.body.monitors[0].isRunning, true);
      assert.equal((await call('/api/afk-monitor/launch', { method: 'POST', body: { commanderId } })).status, 409);
      assert.equal((await call('/api/afk-monitor/launch', { method: 'POST', body: { commanderId: 'x' } })).status, 400);
      assert.equal((await call('/api/afk-monitor/stop', { method: 'POST', headers: remote, body: { commanderId } })).status, 200);
      assert.equal((await call('/api/afk-monitor/console?commander=999')).status, 404);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

test('afk monitor: a real hidden console’s output reaches the dashboard', { skip: !['win32', 'linux'].includes(process.platform) }, async () => {
  const fixture = await createFixture();
  try {
    const journalFile = fixture.writeJournal([...sessionStart({ at: '2026-06-01T00:00:00Z' })]);
    const now = new Date();
    utimesSync(path.join(fixture.journalDirectory, journalFile), now, now);
    await fixture.build();
    fixture.ingester.refreshActiveFiles();
    // A stand-in for AFK Monitor: prints the journal it was given, then waits to be stopped.
    const programDirectory = path.dirname(fixture.journalDirectory);
    writeFileSync(path.join(programDirectory, 'fake-monitor.mjs'), 'console.log(`watching ${process.argv.at(-1)}`); setInterval(() => {}, 1000);\n');
    const settings = new SettingsStore({ filePath: path.join(programDirectory, 'settings.json'), definitions: {} });
    const launcher = new AfkMonitorLauncher({ settings, database: fixture.database, eventHub: { publish() {} }, listProcesses: async () => [] });
    assert.equal(launcher.saveSettings({ runIn: programDirectory, command: `"${process.execPath}" fake-monitor.mjs` }).errors, undefined);
    const commanderId = fixture.commanderId();
    await launcher.launch(commanderId);
    let output = '';
    let stopping = null;
    const hasEnded = new Promise((resolve) => {
      launcher.followConsole(commanderId, {
        onOutput: (text) => {
          output += text;
          if (output.includes(`watching ${journalFile}`)) stopping ??= launcher.stop(commanderId);
        },
        onExit: resolve,
      });
    });
    await hasEnded;
    await stopping;
    assert.match(output, new RegExp(`watching ${journalFile.replace(/\./g, '\\.')}`));
  } finally {
    await fixture.close();
  }
});
