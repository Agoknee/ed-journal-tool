/**
 * Takes the user guide's screenshots (docs/user-guide) from a running EDJT, normally the development
 * server on port 4269 (npm start, a copy of your data), with every player-identifying name replaced (anonymizer.mjs).
 *
 *   npm run screenshots                         every shot, into docs/user-guide/images
 *   npm run screenshots -- galaxy-map chat      only these shots
 *   npm run screenshots -- --base http://localhost:4269 --output some/folder
 *
 * Needs names.local.mjs (copy names.example.mjs) and Edge (Windows) or Chrome installed: playwright-core
 * drives the browser that's already there rather than downloading one. Nothing it does changes data;
 * the shots only open panels and dialogs, and run a read-only SQL query.
 * After each shot the page's text is checked for the real names; hits are listed at the end (and in
 * %TEMP%\edjt-screenshot-leaks.json). Some hits are ordinary words that are also someone's name: look at
 * those screenshots before publishing them.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright-core';
import { buildAnonymizer } from './anonymizer.mjs';
import { rewriteApiJson, shots, viewport } from './shots.mjs';
import { startSimulatedEdjt } from './simulated-session.mjs';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, '../..');
const { values: options, positionals: onlyShotNames } = parseArgs({
  allowPositionals: true,
  options: {
    base: { type: 'string', default: 'http://localhost:4269' },
    output: { type: 'string', default: path.join(repositoryRoot, 'docs/user-guide/images') },
    browser: { type: 'string', default: process.platform === 'win32' ? 'msedge' : 'chrome' },
  },
});

const namesPath = path.join(scriptDirectory, 'names.local.mjs');
if (!existsSync(namesPath)) {
  console.error(`No ${namesPath}: copy names.example.mjs to it and fill in your own names first.`);
  process.exit(1);
}
const names = await import(pathToFileURL(namesPath).href);

async function runQuery(query) {
  const response = await fetch(`${options.base}/api/sql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query }),
  });
  const result = await response.json();
  if (result.error) throw new Error(`${query}: ${result.error}`);
  return result.rows;
}

/** This computer's LAN address, for the login page: EDJT only asks for the password from other addresses. */
function findLanOrigin() {
  const address = Object.values(os.networkInterfaces()).flat().find((entry) => entry.family === 'IPv4' && !entry.internal)?.address;
  return address ? `http://${address}:${new URL(options.base).port}` : null;
}

const { rewriteValue, restoreRealIds, leakChecks } = await buildAnonymizer(runQuery, names);
const lowerCaseLeakChecks = leakChecks.map((check) => [check, String(check).toLowerCase()]);
mkdirSync(options.output, { recursive: true });

const browser = await chromium.launch({ channel: options.browser, headless: true });
const context = await browser.newContext({ viewport, deviceScaleFactor: 1, colorScheme: 'dark' });
await context.route('**/api/**', async (route) => {
  const url = restoreRealIds(route.request().url());
  // The live-update stream is left alone: it only says what changed, and never finishes.
  if (url.includes('/api/events')) return route.continue({ url });
  // A kept-alive connection the server has closed fails with ECONNRESET: asked once more. Uncaught, a
  // failure here would end the whole run, not just this shot.
  const response = await route.fetch({ url }).catch(() => route.fetch({ url })).catch(() => null);
  if (!response) return route.abort().catch(() => {});
  if (!(response.headers()['content-type'] ?? '').includes('json')) return route.fulfill({ response });
  // Pages shown as they usually are, where the copy of your data isn't (shots.mjs rewriteApiJson).
  const body = JSON.stringify(rewriteValue(rewriteApiJson(url, await response.json())));
  return route.fulfill({ response, body, headers: { ...response.headers(), 'content-length': String(Buffer.byteLength(body)) } });
});

const selectedShots = shots.filter((shot) => onlyShotNames.length === 0 || onlyShotNames.includes(shot.name));
// What only shows while playing comes from a simulated session (simulated-session.mjs), started only when needed.
let simulation = null;
if (selectedShots.some((shot) => shot.isSimulated)) {
  console.log('Starting the simulated session...');
  simulation = await startSimulatedEdjt();
  // Stopped however this run ends, or it would keep running in the background.
  process.on('exit', () => simulation.stop());
}

const leaks = {};
let failureCount = 0;
for (const shot of selectedShots) {
  const page = await context.newPage();
  try {
    if (shot.viewport) await page.setViewportSize(shot.viewport);
    // Something written into the simulated session first (shots.mjs: the catch-up).
    if (shot.prepare) await shot.prepare(simulation);
    const origin = shot.isSimulated ? simulation.origin : shot.isFromAnotherDevice ? findLanOrigin() : options.base;
    if (!origin) throw new Error('no LAN address found');
    await page.goto(`${origin}/#/${shot.page}`);
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.waitForTimeout(shot.wait ?? 3500);
    if (shot.action) await shot.action(page);
    await page.waitForTimeout(shot.settle ?? 800);
    await page.screenshot({ path: path.join(options.output, `${shot.name}.png`) });

    // Runs in the browser, hence globalThis.document.
    const pageText = (await page.evaluate(() => [
      globalThis.document.body.innerText,
      ...[...globalThis.document.querySelectorAll('[title], input, textarea')].map((element) => `${element.title ?? ''} ${element.value ?? ''}`),
    ].join(' '))).toLowerCase();
    const found = lowerCaseLeakChecks.filter(([, lowerCase]) => pageText.includes(lowerCase)).map(([check]) => check);
    if (found.length > 0) leaks[shot.name] = found;
    console.log(`${shot.name}${found.length > 0 ? `  check: ${found.join(', ')}` : ''}`);
  } catch (error) {
    failureCount += 1;
    console.log(`${shot.name}  FAILED: ${error.message.split('\n')[0]}`);
  }
  await page.close();
}
await browser.close();
simulation?.stop();

const leaksPath = path.join(os.tmpdir(), 'edjt-screenshot-leaks.json');
writeFileSync(leaksPath, JSON.stringify(leaks, null, 2));
console.log(`\nScreenshots in ${options.output}. ${Object.keys(leaks).length} to check by eye (${leaksPath}).`);
if (failureCount > 0) process.exitCode = 1;
