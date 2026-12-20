import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { describeOlderCopy, findRunningCopy, isOlderCopy } from '../src/running-copy.mjs';

/** A stand-in for whatever answers on the port, returning `body` from /api/status. */
async function withServer(body, run) {
  const server = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(request.url === '/api/status' ? body : {}));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await run(server.address().port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('running copy: an EDJT on the port is found with its version; anything else is not', async () => {
  await withServer({ version: '0.9.1', journalDirectories: [] }, async (port) => {
    assert.deepEqual(await findRunningCopy(port, '0.0.0.0'), { version: '0.9.1' });
  });
  await withServer({ journalDirectories: ['C:/journals'] }, async (port) => {
    assert.deepEqual(await findRunningCopy(port, '127.0.0.1'), { version: null });
  });
  await withServer({ version: '1.0.0' }, async (port) => {
    assert.equal(await findRunningCopy(port, '0.0.0.0'), null);
  });

  // Nothing listening there now.
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const freedPort = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  assert.equal(await findRunningCopy(freedPort, '0.0.0.0'), null);
});

test('running copy: only an older version is told to be quit first', () => {
  assert.equal(isOlderCopy({ version: '0.9.1' }, '0.9.2'), true);
  assert.equal(isOlderCopy({ version: '0.9.2' }, '0.9.2'), false);
  assert.equal(isOlderCopy({ version: '0.10.0' }, '0.9.2'), false);
  assert.equal(isOlderCopy({ version: '0.9.2-beta.1' }, '0.9.2'), true);
  assert.equal(isOlderCopy({ version: null }, '0.9.2'), true);

  assert.equal(
    describeOlderCopy({ runningCopy: { version: '0.9.1' }, appName: 'ED Journal Tool', howToQuit: 'from its tray icon', ownVersion: '0.9.2' }),
    'ED Journal Tool 0.9.1 is already running. To use this version (0.9.2), quit it from its tray icon, then start this one again.',
  );
  assert.match(describeOlderCopy({ runningCopy: { version: null }, appName: 'ED Journal Tool', howToQuit: 'x', ownVersion: '0.9.2' }), /^An older ED Journal Tool is already running/);
});
