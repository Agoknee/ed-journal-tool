# ED Journal Tool: User Guide

ED Journal Tool (EDJT) reads the journal files Elite Dangerous writes while you play, keeps everything in its own database, and turns it into a dashboard: your commanders, ships, carriers, travels, trading, BGS work, missions, combat and chat, for every commander in your journals. It runs in the background on your PC, and you open the dashboard in a web browser, on the PC itself or on any phone or computer on your network.

EDJT only ever *reads* your journal files. It never changes them.

> **About the screenshots:** they show real game data, but every commander, ship, carrier, squadron and player name in them has been swapped for a made-up one (mostly from Futurama), along with FIDs and carrier callsigns. Systems, stations and factions are real. The live combat panel and the mining and delivery missions only show while someone is playing, so those two come from a simulated session (CMDR BENDER, with made-up systems and factions).

## Contents

- [Getting started](#getting-started)
- [Finding your way around](#finding-your-way-around)
- [Commanders](#commanders): overview, fleet and loadouts, route planning, inventory, ranks, credits, engineers
- [Carriers](#carriers)
- [Travel](#travel), including the 3D galaxy map
- [Trade](#trade)
- [Depots](#depots)
- [BGS](#bgs): activity, Discord reports, tick history, manual adjustments
- [Missions](#missions): massacre stacks, the live combat panel, mining and cargo
- [Combat](#combat)
- [Chat](#chat)
- [Settings](#settings): password, updates, reporting to EDDN/Inara/EDSM, database, SQL, stat modules
- [Journals](#journals)
- [Using EDJT from your phone or another computer](#using-edjt-from-your-phone-or-another-computer)
- [Where your data is kept](#where-your-data-is-kept)

---

## Getting started

1. Download EDJT from the [Releases page](https://github.com/Agoknee/ed-journal-tool/releases):
   - **Windows:** the `.exe`. It's a single file and can run from any folder. Windows may warn about it the first time, because it isn't code-signed yet. The main [README](../../README.md#windows-smart-app-control-smartscreen-and-antivirus) explains the warnings and what to do about them.
   - **Linux:** the `-install.sh` installer. It installs EDJT for your user and adds it to the app menu. Run it with `--service` to keep EDJT running in the background (useful on a Steam Deck).
2. Start it. On Windows it sits in the system tray: right-click the icon to open the dashboard, see the log, or quit.
3. Open the dashboard at **http://localhost:4267** (the tray icon's *Open Dashboard* does this for you).

EDJT finds your journals by itself: the usual Windows folder, or on Linux the Steam/Proton, Heroic, Lutris, Bottles and Wine folders. If it can't find them yet, it keeps looking. The first start reads every journal you have, which can take a few minutes if you have years of them. After that it only reads what's new, and the dashboard updates live while you play.

Your journals can be deleted once EDJT has read them: it keeps every entry in its own database.

---

## Finding your way around

![The dashboard: Commanders overview](images/dashboard.png)

- **The sidebar** lists the pages. The page you're on shows its sections underneath; click one to jump to it.
- **The commander picker** (top right) shows one commander or **All Commanders**. Your choice is remembered from page to page.
- **Click to copy.** Most names, systems, IDs and timers copy to the clipboard when clicked: a system name to paste into the galaxy map, a carrier ID for a friend.
- **Live updates.** Pages refresh by themselves as new journal entries come in. There's no need to reload.
- **Bottom of the sidebar:** the time of the last BGS tick, and how many journals the game is writing right now. Click that line to open the [Journals](#journals) page.
- **Banners** across the top tell you when something needs attention: a new EDJT release, your PC's clock being off from the game server's (which throws carrier jump and cooldown timers off), or reports waiting to be sent or discarded (see [Reporting](#reporting)).

### Tables

Every table can be sorted by clicking a column heading, and paged at the bottom. The ⚙ button at the top right of a table opens its settings: choose and reorder the columns, the sort order and rows per page. Each table remembers its own settings.

![Table settings](images/table-settings.png)

---

## Commanders

### Overview and commander details

The top of the page sums up all your commanders: credits, total wealth, ships and fleet value, materials and cargo. Below it, each commander has a card showing:

- where they are and what they're docked at
- their current ship, credits and fleet
- their squadron
- time played
- their pilot ranks

Click the ship or credits to jump to their details further down.

The two orange icons on a card plan a route for that commander's current ship (see [Route planning](#route-planning)). A commander with [reporting](#reporting) turned on shows a **Reporting** badge. Click it to see what was sent in the last day, and to pause or resume exploration data, market data, everything else, or everything at once.

![Reporting controls on a commander card](images/commander-reporting.png)

### Fleet

Every ship you own, with its name and ident, where it is, its value and rebuy, jump range and cargo capacity. Tick **Show sold and lost ships** to include ships you no longer have. The tiles at the top count engineered modules, stored modules and vehicle hangars.

![Fleet](images/fleet.png)

Click a ship to see its loadout, as of the last time it was flown: every module with its class and rating, power priority, engineering (blueprint, grade and experimental effect) and the engineer who did it. Click a module to see what its engineering changed, stat by stat.

From the loadout you can open the ship in **EDSY** or **Coriolis**, or copy it as **SLEF** to paste into other tools.

![Ship loadout with engineering details](images/ship-loadout.png)

### Route planning

Each ship row and commander card has two route buttons:

- **Plot a route on Spansh**: opens Spansh's Galaxy Plotter with the ship's build and its current system filled in.
- **Plan a multi-waypoint route**: opens the Wanderer's Toolbox Multi Waypoint Planner at its import dialog, starting from the ship's system. Paste in a list of systems and it optimizes the route straight away. Systems you've copied from its list are marked *Copied*, and a **Clear Copied** button removes them, leaving what's still to visit.

Carrier cards have a third: Spansh's **Fleet Carrier Router**, with the carrier's system, type and used capacity filled in.

These websites can't be filled in from a link alone, so EDJT uses a small userscript to do it. The first time you click a route button, EDJT explains how to install it, with a link. Until it's installed, the button opens the site and copies what to paste.

![Plot a route on Spansh](images/route-dialog.png)

### Inventory

Engineering materials (raw, manufactured and encoded, by grade, with how close each is to its storage cap), your ship locker and backpack of on-foot items, cargo, and suits and weapons. Search across all materials from the box on the right.

![Inventory](images/inventory.png)

### Ranks & Reputation

Pilot ranks with progress to the next one, superpower reputation, Powerplay (your power, rank, merits and time pledged), and your standing with every minor faction you've met. Search the faction list by faction or system.

![Ranks and reputation](images/ranks.png)

### Credits

Your balance over time, income and spending per month, where the money came from and where it went. **Exclude carrier trades** leaves out trading through your carrier's market.

![Credits](images/credits.png)

### Engineers

Every ship and on-foot engineer: whether they're unlocked, your grade with them, what they offer, how many blueprints you've crafted, and the modules on your ships that they engineered. (Pinned blueprints aren't written to the journal, so they can't be shown.)

![Engineers](images/engineers.png)

---

## Carriers

Your fleet carriers and squadron carriers. The overview lists each commander's carrier with its squadron, ID, location and jump destination. Tick **Show Commanders With No Carrier** to see everyone.

**Notes:** double-click a carrier's note in the overview to write your own, such as what it's loaded with or which run it's on. Commanders have notes too.

![Carriers overview](images/carriers.png)

Each carrier card shows:

- where it is and since when
- docking access
- jump range
- its balance, reserve and tax rates
- fuel (tritium in the depot)
- space used
- active services
- its open buy and sell orders (expand **Trade Orders**)

**Show Unowned Carriers** also lists carriers you've only docked at, and the menu next to it changes the order.

![Carrier cards](images/carrier-cards.png)

**Jump History** lists every jump requested, made or cancelled, with the departure time. **Bank History** lists every deposit and withdrawal between you and the carrier.

![Carrier jump history](images/carrier-jumps.png)

![Carrier bank history](images/carrier-bank.png)

---

## Travel

Every jump you've made: normal, supercharged (neutron star or white dwarf), FSD-synthesis boosted, taxi and carrier jumps. Filter by time, jump type, ship, star class, allegiance, economy, government and security, or only first visits. The tiles and the per-commander table follow your filters.

![Travel](images/travel.png)

**Jump History** lists each jump with where it went from and to, the star, ship, security, distance and fuel used. A green **new** marks a commander's first visit to a system.

![Jump history](images/travel-history.png)

### The galaxy map

**Show Galaxy Map** draws every jump in your current filters as glowing trails over a 3D Milky Way, with stars coloured by class.

- **Play** replays your travels as a time-lapse: step by jump or by the clock, at different speeds, with full or fading trails.
- **Colour by** jump type, or by commander to tell your commanders apart.
- **Follow** keeps the camera on a commander as they travel; **Fit travels** frames everything you've flown; **Galaxy** shows the whole galaxy; **Full screen** fills the screen.
- Drag to turn, scroll to zoom, double-click a star to fly to it, and hold Alt and right-drag to move above or below the galactic plane.

![The galaxy map](images/galaxy-map.png)

---

## Trade

Every commodity bought and sold, on stations and carriers: purchases, sales, spending, earnings and profit (sale price minus the average you paid). Search by carrier, station or commodity, and filter by time, purchases or sales, commodity, or carriers only.

![Trade](images/trade.png)

Totals are broken down by commodity and by market or carrier, and every trade is listed in **History**.

![Trade by commodity and by market](images/trade-markets.png)

---

## Depots

Tritium you've donated to fleet carrier fuel depots, such as for carrier-building or fuel-rescue operations: how much, how many deposits, how many carriers you've fuelled, and the totals by carrier and by commander. **Exclude Owned Carriers** leaves out fuelling your own.

![Depots](images/depots.png)

---

## BGS

Your contributions to the background simulation, system by system and faction by faction, like BGS-Tally:

- influence from missions
- bounties and combat bonds
- trade (purchases, profit, black market)
- exploration and exobiology data sold
- murders, failed missions
- conflict zones, and search and rescue

EDJT reads the journals themselves, so it doesn't matter which game was running, in what order, or whether EDJT was open at the time.

Pick a period at the top: the current tick, any earlier tick, the last few ticks, or a time range. Search by system or faction, and turn activity types on or off with the buttons.

![BGS activity](images/bgs.png)

**Copy** on a system, or **Copy All for Discord**, copies a Discord-ready report in BGS-Tally's colour format, for one commander or all of them combined. Untick **Include in Copy All** to leave a system out.

![BGS activity by system](images/bgs-system.png)

### Correcting activity by hand

Some activity never reaches the journal, so EDJT can't see it. You can add it by hand, either with **Add Activity** or with the ✎ button on a faction (within one tick). Enter the totals as they should be; EDJT saves the difference from what it tracked as a manual adjustment. **Reset to Tracked** removes your adjustment again.

![Editing activity](images/bgs-edit-activity.png)

### Tick history and manual adjustments

**Tick History** lists every BGS tick seen while EDJT was running, and how long each lasted. Click a tick time to copy it as a Discord timestamp, or **Show Activity** to see that tick's activity. **Manual Adjustments** lists everything you've added by hand.

![Tick history and manual adjustments](images/bgs-adjustments.png)

---

## Missions

Your open missions (how many, what they're worth, the next to expire), and how the missions you accepted in the chosen period turned out, by type.

![Missions](images/missions.png)

### Massacre stacks

Open massacre missions grouped by target faction. One kill counts for one mission from *every* issuing faction at once, so a stack needs as many kills as its largest faction asks for. For each stack you can see:

- kills made and still needed
- progress for each issuing faction
- the reward, per kill and per mission
- the stack ratio
- the next mission to expire

Wing missions are marked.

![Massacre stacks](images/massacre.png)

### The live combat panel

While you're fighting, such as during an AFK massacre session, a combat panel appears on this page. It shows:

- kills, kill rate and time since the last kill
- the time left to finish the stack
- warnings when your fighter is destroyed, rebuilt or not deployed
- warnings for shields, hull, hardpoints and fuel, including whether your fuel will last until the stack is done

Keep it open on your phone while the game runs on the PC. When something needs you, the panel turns amber or red and adds a line saying what's wrong. This happens when:

- your shields are down
- your hardpoints are retracted
- the fighter is lost or not deployed
- the ship's or fighter's hull is low

The figures themselves turn amber when there's been no kill for 20 minutes, when fuel is low, or when fuel will run out before the stack is done.

![The live combat panel on a massacre stack](images/combat-panel.png)

### Mining & Cargo

Open missions that need a commodity, by commodity and mission. For each one you can see how much has been delivered, what's in your hold now, and how much more you still need to get. Tick **Include Delivery and Source Missions** for those too.

![Mining and delivery missions](images/cargo-missions.png)

### Mission History

Every mission you've accepted, with your success rate, best payout, best day, top faction and influence earned. Search by mission, faction or system, and filter by time, outcome and type.

![Mission history](images/missions-history.png)

---

## Combat

Kills, combat sessions, deaths and interdictions from every journal. A session runs from dropping into a combat zone, ring or extraction site (or the first kill) until you leave it. The tiles sum up:

- kills, credits earned and time in combat
- your kill rate
- deaths, and the vouchers lost to them
- interdictions you escaped or submitted to

![Combat](images/combat.png)

**Kills Over Time** charts kills and credits per month. **When You Fight** shows your kills by weekday and hour, in your time zone.

![When you fight and sessions](images/combat-heatmap.png)

**Sessions** plots each session's length against its kill rate, coloured by ship, and lists every session: where, which ship, length, kills, kill rate, earnings, shields lost, lowest hull and fighters lost.

![Sessions](images/combat-sessions.png)

**Deaths** lists every death with its cause and killer, the killer's ship, your ship and the system. **Victims** breaks down your bounty kills by ship, pilot rank and faction.

![Deaths](images/combat-deaths.png)

---

## Chat

Every chat message you've received or sent, on every channel. The buttons at the top show or hide players, your own messages, NPCs and system messages. Search messages and names, and filter by time and channel. Click a sender's name to see only their messages.

![Chat](images/chat.png)

---

## Settings

### Password and updates

**Password:** other devices on your network need this password to use the dashboard. On the PC running EDJT it's never asked. Until you set one, other devices can't use EDJT at all. It can only be set or changed on the PC running EDJT, or over HTTPS (see [below](#using-edjt-from-your-phone-or-another-computer)); other devices only get **Log Out** here.

**Updates:** EDJT checks GitHub once an hour for a new release and shows a banner when there is one. It never installs anything itself. Untick **Check for updates** to turn this off.

![Settings](images/settings.png)

### Reporting

EDJT can send what you do in the game to the community's data networks, so you don't need another tool running for them:

- **EDDN** (the Elite Dangerous Data Network): systems, bodies, stations and markets, shared with Spansh, Inara, EDSM and other sites. Nothing about you is sent besides your commander name, which EDDN hides.
- **Inara**: your Inara commander profile, including travel log, ships, materials, ranks, missions, community goals and more. Needs your Inara API key (Inara → Settings → API key).
- **EDSM**: your EDSM flight log and commander profile, and the discoveries credited to you. Needs your EDSM commander name and API key (EDSM → My API Key).

Each service is off for every commander until you turn it on here, and nothing from before then is sent. Turning services on and entering API keys only works on the PC running EDJT, or over HTTPS; pausing works from any device.

**Don't turn a service on here if another tool (EDMC, EDDiscovery, EDDI) already sends to it for that commander.** Otherwise everything is sent twice.

API keys are stored encrypted and are never shown again after you save them.

- **Pausing:** use the **Reporting** badge on a commander's card (see [Commanders](#overview-and-commander-details)). Paused exploration data and everything else is held until you resume, when you choose to send or discard it. Paused market data is dropped, since it would be stale.
- **Catching up:** journal entries from while EDJT wasn't running aren't sent straight away. A banner asks whether to **Send** or **Discard** them.

![Reporting](images/settings-reporting.png)

The main [README](../../README.md#how-it-works) lists exactly what's sent to each service.

### Database

How big EDJT's database is, what's in it, and where it's kept. **Journal Details** opens the [Journals](#journals) page.

**Reset Database…** deletes everything EDJT has stored and reads your journals again. Your notes and manual BGS adjustments go with it, and anything waiting to be sent is dropped. Settings and the password are kept. EDJT can keep a copy of the old database beside the new one first; delete the copies once you no longer need them (they're counted here). Resetting only works on the PC running EDJT, or over HTTPS.

![Database](images/settings-database.png)

### SQL Query

For the curious: run your own read-only SQL queries on everything EDJT has stored, journal entries included. **Example Queries…** has some to start from, and **Show Schema** lists every table and column. Results are limited to 1,000 rows, and a query can't change anything.

![SQL query](images/settings-sql.png)

### Stat modules

Each page's figures come from a *stat module* that reads certain journal events. This lists them, with the events each one reads. **Rebuild** recalculates a module from all stored entries (**Rebuild All** does every module), in case something looks wrong after an update.

![Stat modules](images/settings-stat-modules.png)

---

## Journals

Open this page from the journal count at the bottom of the sidebar, or with **Journal Details** under Settings → Database. It shows:

- how many journal files there are and how many are being written right now
- how many were read, and how many couldn't be (flagged or corrupt)
- the most common events

![Journals](images/journals.png)

**Journal Files** lists every file with its status (and the reason when a file couldn't be read), commander, entries, size and game version.

![Journal files](images/journal-files.png)

Click a file to see its raw journal lines. Filter them by event name.

![Raw journal lines](images/journal-raw-lines.png)

---

## Using EDJT from your phone or another computer

The dashboard is a web page, so any device on your network can open it at `http://<your PC's address>:4267`. Watching an AFK session from your phone is the main reason this exists.

1. On the PC running EDJT, set a password under [Settings → Password](#password-and-updates).
2. On the other device, open the address above and log in. A login lasts 30 days. Changing the password logs every device out.

![Logging in from another device](images/login.png)

On a phone, the sidebar becomes a menu behind the ☰ button, and the pages rearrange to fit.

<p>
  <img src="images/mobile-menu.png" alt="The menu on a phone" width="300">
  <img src="images/mobile-missions.png" alt="Missions on a phone" width="300">
</p>

EDJT serves the dashboard over plain HTTP, so the password is sent unencrypted on your network. That's why, from other devices, the password, reporting services and API keys can't be changed and the database can't be reset: do those on the PC running EDJT. To use EDJT over HTTPS (from outside your network, say), put a reverse proxy in front of it; over HTTPS through it, other devices can do those too. The main README explains [how to set one up](../../README.md#using-it-through-a-reverse-proxy-https).

---

## Where your data is kept

- **Database and settings:** `%LOCALAPPDATA%\edjt` on Windows (`~/.local/share/edjt` on Linux). This holds `journals.db` (everything read from your journals, plus your notes and adjustments) and `settings.json` (settings, the password's hash, and encrypted API keys).
- **Your journals** are only ever read, never changed. Once read, they can be deleted.
- **What EDJT connects to:**
  - Frontier's server clock, to check your PC's time
  - GitHub, to check for new releases (unless turned off)
  - Inara, once, for the rank and engineer pictures
  - the reporting services you've turned on

  Nothing about you is sent, except to the reporting services you choose.

Command-line options (a different port, journal folder or database, and more) are listed in the main [README](../../README.md#options).
