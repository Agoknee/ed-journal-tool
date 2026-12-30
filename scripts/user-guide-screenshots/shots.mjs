/**
 * The user guide's screenshots: which page, and what to scroll to or open first. A shot's name is its
 * file name (docs/user-guide/images/<name>.png). Nothing here changes data: shots only open panels and
 * dialogs (never saving them) and run a read-only SQL query.
 */
export const viewport = { width: 1600, height: 1000 };
const PHONE_VIEWPORT = { width: 390, height: 844 };

/** Scrolls the page so the element is offsetPx below the top of the window (its function runs in the browser). */
async function scrollLocatorToTop(locator, offsetPx) {
  await locator.waitFor({ timeout: 10000 });
  await locator.evaluate((element, offset) => {
    globalThis.scrollTo(0, element.getBoundingClientRect().top + globalThis.scrollY - offset);
  }, offsetPx);
}

/** A sub-section (the ids the sidebar's sub-links use) at the top of the window. */
const scrollToSection = (targetId, offsetPx = 8) => (page) => scrollLocatorToTop(page.locator(`#${targetId}`), offsetPx);
const scrollToSelector = (selector, offsetPx) => (page) => scrollLocatorToTop(page.locator(selector).first(), offsetPx);
const scrollToText = (text, offsetPx) => (page) => scrollLocatorToTop(page.getByText(text, { exact: true }).first(), offsetPx);

/** BGS activity for the last 30 days: the current tick is often empty. */
const showLastThirtyDaysOfBgs = (page) => page.getByLabel('Time period').selectOption({ label: 'Last 30 Days' });

/**
 * The carrier whose trade orders are shown: the simulated session's (simulated-session.mjs), which has
 * orders in every state whatever the database holds: sold out but still open, partly filled, and set
 * since the last market visit.
 */
const TRADE_ORDERS_CARRIER = 'BENDING BARGAINS';

/** The galaxy map shot's commander (as the screenshots name them), and how many steps closer it flies. */
const GALAXY_MAP_COMMANDER = 'CMDR FRY III';
const GALAXY_MAP_ZOOM_STEPS = 3;

/** The simulated session's commander with reporting on (simulated-session.mjs), not its miner. */
const SIMULATED_COMMANDER = 'BENDER';

/** The hauling project whose card is shown: a colonisation build, with several carriers and materials. */
const HAULING_PROJECT = 'Rabinowitz Works';

/**
 * Every shot's API answers, before names are replaced: the Frontier API logins as they usually look,
 * whatever the logins in the copy of your data are doing (a copy's logins end once you log in again
 * with your own EDJT, and every page would show their banners). Logged-in commanders show connected,
 * an Epic one waiting for the game, one with polling off; commanders not logged in stay so.
 */
export function rewriteApiJson(url, value) {
  if (!new URL(url).pathname.endsWith('/api/frontier')) return value;
  const minutesAgoIso = (minutes) => new Date(Date.now() - minutes * 60 * 1000).toISOString();
  const loggedIn = value.commanders.filter((commander) => commander.login);
  const commanders = value.commanders.map((commander) => {
    const index = loggedIn.indexOf(commander);
    if (index === -1) return commander;
    const query = (path, minutes) => ({ action: 'query', path, ok: true, at: minutesAgoIso(minutes), httpStatus: 200, kind: null, message: null });
    const base = {
      ...commander, enabled: true, status: 'connected', loginNeeded: null, isWaitingForGame: false,
      login: { ...commander.login, endsAt: new Date(Date.now() + (24 - index * 3) * 24 * 60 * 60 * 1000).toISOString() },
      lastActivity: query(index % 2 ? '/squadron' : '/fleetcarrier', 12 + index * 7),
    };
    if (commander.login.platform === 'epic') {
      return { ...base, status: 'problem', isWaitingForGame: true, lastActivity: { ...base.lastActivity, ok: false, httpStatus: 422, kind: 'refused', message: 'Frontier API refused the request.' } };
    }
    if (index === loggedIn.length - 1) return { ...base, enabled: false };
    return base;
  });
  return { ...value, commanders };
}

const section = (name, page, targetId, extra = {}) => ({ name, page, action: targetId ? scrollToSection(targetId) : undefined, ...extra });

export const shots = [
  section('dashboard', 'commanders'),
  // From the simulated session: the button only shows for a commander who's playing (or whose
  // reporting needs attention), and the simulation's commander has every service on and sending.
  { name: 'commander-reporting', page: 'commanders', isSimulated: true, action: async (page) => {
    // His card: the simulated miner is playing too, with reporting off.
    await page.locator('.commander-card', { hasText: SIMULATED_COMMANDER }).locator('.reporting-status-button').first().click();
  } },
  section('fleet', 'commanders', 'commanders-fleet'),
  { name: 'ship-loadout', page: 'commanders', action: async (page) => {
    // The loadout starts folded away.
    await page.getByRole('button', { name: 'Show Loadout' }).first().click();
    await page.waitForTimeout(800);
    await scrollToText('Open in EDSY', 140)(page);
    await page.getByText('Power Plant', { exact: true }).first().click();
  } },
  { name: 'route-dialog', page: 'commanders', action: async (page) => {
    await scrollToSection('commanders-fleet')(page);
    await page.locator('[aria-label^="Plot a route for"]').first().click();
  } },
  section('inventory', 'commanders', 'commanders-inventory'),
  section('ranks', 'commanders', 'commanders-ranks'),
  section('credits', 'commanders', 'commanders-credits'),
  section('engineers', 'commanders', 'commanders-engineers'),
  // From the copy of your data: the simulated session has no Frontier API, so no squadron details.
  section('squadron', 'commanders', 'commanders-squadron'),
  // After the other Commanders shots: the choice is remembered for the rest of the run (the browser's storage).
  { name: 'commanders-table', page: 'commanders', action: async (page) => {
    await page.getByLabel('Show As Table').check();
    // Off the checkbox, or it's shown as hovered over.
    await page.mouse.move(5, 5);
  } },

  section('carriers', 'carriers'),
  section('carrier-cards', 'carriers', 'carrier-details'),
  { name: 'carrier-trade-orders', page: 'carriers', isSimulated: true, action: async (page) => {
    // The card's summary line chooses its carrier in Trade Orders & Cargo.
    const card = page.locator('.carrier-card', { has: page.locator('h3', { hasText: TRADE_ORDERS_CARRIER }) }).first();
    await card.locator('.carrier-cargo-summary').click();
    await page.waitForTimeout(800);
    await scrollToSection('carrier-cargo')(page);
  } },
  // From the copy of your data: the simulated session has no Frontier API, so no cargo by commodity.
  { name: 'carrier-cargo', page: 'carriers', action: async (page) => {
    await page.locator('.carrier-cargo-summary', { hasText: 'Cargo' }).first().click();
    await page.waitForTimeout(800);
    await scrollToSection('carrier-cargo-hold', 60)(page);
  } },
  // After carrier-cargo: the switch is remembered for the rest of the run (the browser's storage).
  { name: 'carrier-cargo-grouped', page: 'carriers', action: async (page) => {
    await page.getByLabel('Group by Commodity').check();
    await page.waitForTimeout(500);
    await page.locator('#carrier-cargo .row-toggle').first().click();
    await scrollToSection('carrier-cargo-hold', 60)(page);
  } },
  section('carrier-jumps', 'carriers', 'carrier-jump-history'),
  section('carrier-bank', 'carriers', 'carrier-bank-history'),
  section('carrier-orders', 'carriers', 'carrier-order-history'),

  section('travel', 'travel'),
  section('travel-history', 'travel', 'travel-history'),
  section('travel-docks', 'travel', 'travel-docks'),
  // Before the galaxy map: the dashboard remembers the map being open.
  { name: 'table-settings', page: 'travel', action: async (page) => {
    await scrollToSection('travel-history')(page);
    await page.locator('#travel-history').locator('xpath=following::button[@aria-label="Table settings"][1]').click();
  } },
  // Zoomed in on a commander, close enough to see trails but with other commanders still in view:
  // double-clicking a commander's label flies the camera a step closer to them.
  { name: 'galaxy-map', page: 'travel', settle: 6000, action: async (page) => {
    await page.getByRole('button', { name: 'Show Galaxy Map' }).click();
    await page.waitForTimeout(500);
    await scrollToSelector('.galaxy-map', 60)(page);
    await page.waitForTimeout(6000);
    for (let step = 0; step < GALAXY_MAP_ZOOM_STEPS; step += 1) {
      const label = page.locator('.galaxy-label-commander', { hasText: GALAXY_MAP_COMMANDER });
      const bounds = await label.boundingBox();
      if (!bounds) throw new Error(`no map label for ${GALAXY_MAP_COMMANDER}`);
      await page.mouse.dblclick(bounds.x + 4, bounds.y + bounds.height / 2);
      await page.waitForTimeout(2500);
    }
    // Off the map, or the star under the pointer shows its tooltip.
    await page.mouse.move(5, 5);
  } },

  section('trade', 'trade'),
  section('trade-markets', 'trade', 'trade-markets'),

  section('depots', 'depots'),

  { name: 'bgs', page: 'bgs', settle: 2500, action: showLastThirtyDaysOfBgs },
  { name: 'bgs-system', page: 'bgs', settle: 2500, action: async (page) => {
    await showLastThirtyDaysOfBgs(page);
    await page.waitForTimeout(2000);
    await page.mouse.wheel(0, 420);
  } },
  // A faction row's edit button opens the Add Activity dialog filled in, with its tracked totals. It
  // only works within one tick, so the last finished tick is picked (its Show Activity button).
  { name: 'bgs-edit-activity', page: 'bgs', action: async (page) => {
    await page.getByRole('button', { name: 'Show Activity' }).first().click();
    await page.waitForTimeout(2000);
    await page.locator('button.icon-button[aria-label$=" activity"]:not([disabled])').first().click();
  } },
  // Scrolled to the bottom, so the tick history above shows too.
  section('bgs-adjustments', 'bgs', 'bgs-adjustments'),
  // After the other BGS shots: the choice is remembered. At a system where a faction got both primary
  // and secondary INF, which is rare enough to need all of the activity.
  { name: 'bgs-detailed-inf', page: 'bgs', settle: 1500, action: async (page) => {
    await page.getByLabel('Time period').selectOption({ label: 'All Time' });
    await page.getByLabel('Show Detailed INF').check();
    await page.waitForTimeout(2000);
    await scrollLocatorToTop(page.locator('section.section', { has: page.locator('.bgs-influence', { hasText: /🅟.*🅢/s }) }).first(), 8);
  } },

  section('missions', 'missions'),
  section('massacre', 'missions', 'missions-massacre'),
  section('missions-history', 'missions', 'missions-history'),
  // From the simulated session (simulated-session.mjs): only shown while someone is playing.
  section('combat-panel', 'missions', 'missions-massacre', { isSimulated: true, settle: 4000 }),
  { name: 'cargo-missions', page: 'missions', isSimulated: true, action: async (page) => {
    await scrollToSection('missions-cargo')(page);
    await page.getByText('Include Delivery and Source Missions').click();
    // The Missions table starts closed; the guide shows it too.
    await page.locator('#missions-cargo .mission-list-toolbar summary').click();
  } },

  // Current Projects from the simulated session (a colonisation build hauled a few hours ago): a
  // project is only current within two days of its last trip.
  section('hauling', 'hauling', null, { isSimulated: true }),
  section('hauling-history', 'hauling', 'hauling-history'),
  // A colonisation build's card, opened from the list: progress, places with what went where.
  { name: 'hauling-project', page: 'hauling', settle: 1500, action: async (page) => {
    await scrollToSection('hauling-history')(page);
    await page.locator('#hauling-history tr').filter({ hasText: HAULING_PROJECT }).first().click();
    await page.waitForTimeout(1500);
    await scrollToSelector('#hauling-selected', 8)(page);
  } },

  // From the simulated session: the panel only shows while someone is fighting.
  section('combat-current', 'combat', null, { isSimulated: true, settle: 4000 }),
  section('combat', 'combat'),
  section('combat-heatmap', 'combat', 'combat-heatmap'),
  section('combat-sessions', 'combat', 'combat-sessions'),
  // One AX conflict zone session chosen: the whole page narrowed to it.
  { name: 'combat-session', page: 'combat', settle: 2500, action: async (page) => {
    await scrollToSection('combat-sessions')(page);
    await page.getByLabel('All Places').selectOption('ax_conflict_zone');
    await page.waitForTimeout(1500);
    await page.getByTitle('Show only this session on the whole page').first().click();
    await page.waitForTimeout(1500);
    await page.evaluate(() => globalThis.scrollTo(0, 0));
    // Off the charts, or the one under the pointer shows its tooltip.
    await page.mouse.move(5, 5);
  } },
  section('combat-kills', 'combat', 'combat-kills'),
  section('combat-deaths', 'combat', 'combat-deaths'),
  section('combat-victims', 'combat', 'combat-victims'),

  // From the simulated session: its miner collecting a core in a ring (only shown while mining).
  section('mining-panel', 'mining', null, { isSimulated: true, settle: 2000 }),
  // With Tonnes Over Time below it.
  section('mining', 'mining', 'mining-overview'),
  section('mining-sessions', 'mining', 'mining-sessions'),
  section('mining-cores', 'mining', 'mining-cores'),
  section('mining-commodities', 'mining', 'mining-commodities'),

  section('chat', 'chat'),

  section('settings', 'settings'),
  section('settings-reporting', 'settings', 'settings-reporting'),
  // From the copy of your data (the simulated session has no Frontier logins), shown as usual (rewriteApiJson).
  section('settings-frontier-api', 'settings', 'settings-frontier'),
  section('settings-afk-monitor', 'settings', 'settings-afk-monitor'),
  section('settings-database', 'settings', 'settings-database'),
  { name: 'settings-sql', page: 'settings', settle: 2500, action: async (page) => {
    await scrollToSection('settings-sql')(page);
    await page.locator('#settings-sql').locator('xpath=ancestor-or-self::*[.//textarea][1]').locator('textarea').first()
      .fill('SELECT star_class, COUNT(*) AS jumps\nFROM travel_jumps\nGROUP BY star_class\nORDER BY jumps DESC\nLIMIT 8');
    await page.getByRole('button', { name: 'Run Query' }).click();
    await page.waitForTimeout(1500);
    await scrollToSection('settings-sql')(page);
  } },
  section('settings-stat-modules', 'settings', 'settings-stat-modules'),

  section('journals', 'journals'),
  { name: 'journal-files', page: 'journals', action: scrollToText('Journal Files', 20) },
  { name: 'journal-raw-lines', page: 'journals', settle: 2000, action: async (page) => {
    await scrollToText('Journal Files', 20)(page);
    // The newest journal that was read (its status badge says "parsed"): one that wasn't, such as a
    // game started to the menu and closed, opens as raw lines without the event filter.
    await page.locator('tr', { hasText: '.log' }).filter({ hasText: 'parsed' }).first().click();
    await page.waitForTimeout(1500);
    await scrollToSelector('input[placeholder^="Filter by exact event"]', 110)(page);
  } },

  { name: 'login', page: 'commanders', isFromAnotherDevice: true, wait: 2500, viewport: { width: 1000, height: 640 } },
  { name: 'mobile-menu', page: 'combat', viewport: PHONE_VIEWPORT, action: async (page) => {
    await page.locator('button[aria-label*="menu" i]').first().click();
  } },
  { name: 'mobile-missions', page: 'missions', viewport: PHONE_VIEWPORT },

  // Last: a catch-up written into the simulated session (simulated-session.mjs writeCatchUp) stays
  // waiting, so every simulated page after it would show its banner. Choose… opened on it.
  { name: 'reporting-catch-up', page: 'commanders', isSimulated: true, prepare: (simulation) => simulation.writeCatchUp(), action: async (page) => {
    const notice = page.locator('.notice', { hasText: 'wait to be sent or discarded' }).first();
    await notice.getByRole('button', { name: 'Choose…' }).click();
    await notice.locator('.catch-up-grid').waitFor();
  } },
];
