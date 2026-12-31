# ED Journal Tool: User Guide

ED Journal Tool (EDJT) reads the journal files that Elite Dangerous writes while you play. It keeps every entry in its own database and turns them into a dashboard that covers your commanders, ships, carriers, travels, trading, BGS work, missions, combat, mining, and chat, for every commander in your journals. EDJT runs in the background on the computer you play on, and you open the dashboard in a web browser, either on that computer or on any phone or computer on the same network.

EDJT only ever *reads* your journal files. It never changes them.

## Contents

- [Getting Started](#getting-started): Windows, Linux, Steam Deck, journal folders, and getting accurate starting points
- [Finding Your Way Around](#finding-your-way-around): the sidebar, the commander picker, banners, and tables
- [Commanders](#commanders): overview, fleet and loadouts, route planning, inventory, ranks, credits, engineers, and squadron
- [Carriers](#carriers): overview, carrier details, notes, trade orders and cargo, and jump and bank history
- [Travel](#travel): jump history, the 3D galaxy map, and docking
- [Trade](#trade)
- [Depots](#depots)
- [BGS](#bgs): activity, Discord reports, manual adjustments, and tick history
- [Missions](#missions): massacre stacks, the live combat panel, mining and cargo, and mission history
- [Hauling](#hauling): colonisation builds, Booze Cruises, trade orders, and projects of your own
- [Combat](#combat)
- [Mining](#mining): the live mining panel, sessions, cores and the core cycle, and commodities
- [Chat](#chat)
- [Settings](#settings): password, updates, reporting to EDDN, Inara, and EDSM, Frontier API, AFK Monitor, database, SQL, and stat modules
- [Journals](#journals)
- [Using EDJT from Your Phone or Another Computer](#using-edjt-from-your-phone-or-another-computer)
- [Where Your Data Is Kept](#where-your-data-is-kept)

---

## Getting Started

Download EDJT from the [Releases page](https://github.com/Agoknee/ed-journal-tool/releases). There are two downloads:

- **Windows:** `ed-journal-tool-<version>.exe`
- **Linux (including Steam Deck):** `ed-journal-tool-<version>-linux-x64-install.sh`, an installer for 64-bit (x86-64) Linux

### Windows

1. **Put the `.exe` anywhere you like.** It's a single file with nothing to install, so it can run from your Downloads folder, your desktop, or a folder of its own.
2. **Double-click it.** EDJT starts in the background with no window. An icon appears in the system tray (the notification area at the right of the taskbar), and a notification says "Running in the background. The dashboard is at http://localhost:4267." If you don't see the icon, look under the **^** arrow beside the tray.
   - **Left-click the icon** to open the dashboard in your browser.
   - **Right-click the icon** for a menu with **Open Dashboard**, **Show Log** (opens a PowerShell window that follows EDJT's log as it's written), and **Quit**.
   - **While EDJT is getting ready,** hover over the icon to see what it's doing: **Starting**, or **Shrinking the database file** (see [Database](#database)). On a large database, the first start after an update can take a minute. Opening the dashboard meanwhile opens it once EDJT is ready.
   - If EDJT is already running, starting the `.exe` again doesn't start a second copy. It opens the dashboard instead. If the copy running is an older version, a window says so instead: quit that one from its tray icon, then start the new one again.
3. **Open the dashboard** at **http://localhost:4267** (the tray icon does this for you).

Windows may warn about the `.exe` the first time you run it, because it isn't code-signed yet. SmartScreen's "Windows protected your PC" message has a *More info* → *Run anyway* link. Smart App Control (on some Windows 11 PCs) and antivirus programs can also get in the way. The main [README](../../README.md#windows-smart-app-control-smartscreen-and-antivirus) explains each warning and what to do about it.

**To start EDJT with Windows,** put a shortcut to the `.exe` in your Startup folder. Press Win+R, type `shell:startup`, press Enter, and drag a shortcut into the folder that opens.

**To update,** quit EDJT from the tray icon, then run the new `.exe`. Your data stays where it is (see [Where Your Data Is Kept](#where-your-data-is-kept)), so the new version carries on where the old one left off. You can delete the old `.exe`.

### Linux

The installer is a shell script that installs EDJT for your own user. It doesn't need root (sudo). It puts:

- the program in `~/.local/bin/ed-journal-tool`
- an icon and an **ED Journal Tool** entry in your applications menu (under Games and Utilities)

Run it from a terminal:

```sh
sh ed-journal-tool-<version>-linux-x64-install.sh
```

There are two ways to run EDJT on Linux, and the installer sets up whichever you choose:

- **From the menu (the default).** The menu entry starts EDJT in a terminal window. EDJT runs as long as that window is open, and closing the window stops it. Open the dashboard yourself at **http://localhost:4267**.
- **In the background, as a service.** Install with `--service` and EDJT runs as a systemd user service. It starts by itself whenever you log in and keeps running whatever is on screen, and it's restarted if it ever crashes. The menu entry then just opens the dashboard in your browser.

  ```sh
  sh ed-journal-tool-<version>-linux-x64-install.sh --service
  ```

  A user service normally stops when you log out. To keep EDJT running while you're logged out, and through a Steam Deck's switch between Desktop Mode and Game Mode, turn on "lingering" for your user once. The installer reminds you if it's off.

  ```sh
  loginctl enable-linger
  ```

  If that asks for a password it can't take, use `sudo loginctl enable-linger $(id -un)` instead. The service's log is shown by `journalctl --user -u ed-journal-tool`.

All of the installer's options:

| Option | What it does |
| --- | --- |
| (none) | Installs EDJT, or updates it to this version. An update keeps the options you chose before. |
| `--service` | Also runs EDJT in the background from login, as described above. |
| `--no-service` | Stops running EDJT in the background and goes back to starting it from the menu. |
| `-j DIR`, `--journaldir DIR` | Reads journals from `DIR`, for when EDJT can't find them by itself. An empty value (`--journaldir ""`) goes back to finding them automatically. See [Journal Folders](#journal-folders). |
| `--uninstall` | Removes the program, icon, menu entry, and service. Your data (the database and settings) is kept in `~/.local/share/edjt`; delete that folder to remove it too. |
| `-h`, `--help` | Shows these options. |

**To update,** run the new version's installer. It replaces the program and keeps your options. If EDJT runs as a service, the installer restarts it on the new version. If you start EDJT from the menu, close its terminal window and start it again (the installer reminds you when it sees EDJT running).

### Steam Deck

EDJT runs on the Steam Deck as it does on any Linux computer, but the Deck has two modes, and they make a difference:

- **Desktop Mode** is the Deck's full Linux desktop (KDE Plasma), with a taskbar, a file manager, a terminal (Konsole), and a web browser. Switch to it from the Steam button menu: **Power** → **Switch to Desktop**.
- **Game Mode** is the Steam interface the Deck starts in, where you play. Desktop programs don't show here, and programs you started in Desktop Mode are stopped when you switch back to Game Mode.

So on a Deck, install EDJT as a service, which keeps it running in both modes:

1. Switch to Desktop Mode, and download the Linux installer from the [Releases page](https://github.com/Agoknee/ed-journal-tool/releases).
2. Open Konsole, go to the folder you downloaded it to (usually `cd ~/Downloads`), and run:

   ```sh
   sh ed-journal-tool-<version>-linux-x64-install.sh --service
   loginctl enable-linger
   ```

3. Still in Desktop Mode, open **ED Journal Tool** from the applications menu. It opens the dashboard in the browser. Go to **Settings → Password** and set a password (see [Password](#password)). The password can only be set on the computer running EDJT, which here is the Deck itself, so do this before you rely on your phone.
4. Switch back to Game Mode and play. EDJT keeps reading your journals in the background.
5. Watch the dashboard from your phone or another computer at `http://<your Deck's address>:4267` (see [Using EDJT from Your Phone or Another Computer](#using-edjt-from-your-phone-or-another-computer)). Your Deck's IP address is shown in its network settings.

EDJT finds the game's journals on the Deck by itself, including when the game is installed on a microSD card. EDJT should work in Game Mode as well as Desktop Mode this way, but it hasn't been tried on a Steam Deck yet. If you try it, please report how it went.

### Journal Folders

EDJT finds your journal folder by itself:

- **On Windows,** it reads `Saved Games\Frontier Developments\Elite Dangerous` in your user folder.
- **On Linux,** the game runs under Proton or Wine, which keep the journals inside a "prefix" folder. EDJT searches the usual places for them:
  - **Steam (Proton):** every Steam library, including ones on other drives or microSD cards, and Flatpak and Snap installs of Steam
  - **Heroic, Lutris, Bottles, and plain Wine:** for the Epic and Frontier versions of the game

  If it finds journals in more than one place, it reads all of them.

If no journal folder is found yet (the game isn't installed, or hasn't been run yet), a banner says so. EDJT looks again every minute and starts reading as soon as the folder appears.

**Choosing the folder yourself.** If your journals are somewhere else, start EDJT with `--journaldir` (or `-j`) and the folder. You can also give **more than one folder**, and EDJT reads them all at once, such as your own folder and one synced from another computer. Either repeat the option (`-j "C:\Journals A" -j "D:\Journals B"`) or separate the folders with `;` (on Linux, `;` or `:`). Giving `--journaldir` replaces the automatic search, so include your usual folder too if you still want it read. If the same journal turns up in two folders, EDJT notices and reads it only once (the copy is listed as a *copy* on the [Journals](#journals) page).

How to give EDJT the option:

- **Windows:** make a shortcut to the `.exe` (right-click it → *Show more options* → *Create shortcut*), open the shortcut's *Properties*, and add the option to the end of *Target*, after the closing quote:

  ```text
  "C:\Tools\ed-journal-tool-<version>.exe" --journaldir "D:\Elite Journals"
  ```

  Then start EDJT from that shortcut. If EDJT is already running, quit it from the tray icon first, because starting it again only opens the dashboard.
- **Linux:** run the installer again with `--journaldir DIR`. It remembers the folder and uses it for the menu entry and the service, and later updates keep it. For several folders, separate them with `:` in one value (`--journaldir "/path/one:/path/two"`).

Every other command-line option (a different port, a different database, and more) is listed in the main [README](../../README.md#options).

### The First Start

The first time EDJT starts, it reads every journal you have. With years of journals this can take a few minutes, and banners at the top of the dashboard show how far along it is:

1. **Scanning journals:** how many files have been read, and how many new entries were found.
2. **Building stats:** each page's figures being worked out from the entries.
3. **Compressing stored journal entries:** done once, to save disk space. The dashboard works meanwhile, if a little slower.

After that, EDJT only reads what's new, and the dashboard updates live while you play. EDJT keeps every journal entry in its own database, so you can delete your old journal files once EDJT has read them.

Journals written by the game's Legacy client (the older version of the game, which runs on its own servers) are read, but they're left out of every page's figures.

### Getting Accurate Starting Points

Some things are only written down in full when you open a particular screen in the game. In between, EDJT keeps them up to date from what you do. If your journals don't go back far, or a commander hasn't opened one of these screens in a while, open them once with each commander to give EDJT a fresh starting point:

| Open | Where | What it gives EDJT |
| --- | --- | --- |
| **Outfitting** | any station or carrier | every module you have in storage, wherever it's stored ([Stored Modules](#vehicles-and-stored-modules)) |
| **Shipyard** | any station or carrier | every ship you own besides the one you're flying: where it is and what it's worth. A ship missing from the list is marked as sold or lost ([Fleet](#fleet)). |
| **Commodity market** | your own carrier, while docked there | what's left on its trade orders ([Trade Orders](#trade-orders)). With the [Frontier API](#frontier-api) on, docking is enough. |
| **Each ship** | fly it, even just log in with it | its full loadout and engineering ([Ship Loadouts](#ship-loadouts)) |

A carrier's commodity market writes nothing at all when it has nothing to list (no trade orders and no cargo for sale), so there's nothing to record until it has an order again. A sold-out sell order the game hasn't cleared still counts as something to list.

If a page still shows the older date after you've opened a screen, open that session's journal on the [Journals](#journals) page and type `Market`, `StoredModules`, or `StoredShips` to look for the entry ([Reading a Journal](#reading-a-journal)).

---

## Finding Your Way Around

![The dashboard: Commanders overview](images/dashboard.png)

### The Sidebar

The sidebar on the left lists the dashboard's pages: Commanders, Carriers, Travel, Trade, Depots, BGS, Missions, Hauling, Combat, Mining, Chat, and Settings. Under the page you're on, it lists that page's sections. Click a section to scroll to it. As you scroll, the section you're reading is highlighted.

Each page has its own address (such as `http://localhost:4267/#/missions`), so you can bookmark a page. Pages always open at the top.

At the bottom of the sidebar:

- **Last Tick** shows when the last BGS tick happened, in your local time, and how long ago that was. Click it to copy the tick's time as a Discord timestamp, which Discord shows in each reader's own time zone. See [BGS](#bgs) for what ticks are.
- **The connection status** shows whether the dashboard is connected to EDJT and whether the game is running:
  - **Active Journals: 2** (green): connected, and the game is writing to two journals right now (one for each commander playing)
  - **No Active Journals** (amber): connected, but the game isn't running
  - **Connecting…** or **Reconnecting…** (amber): the dashboard is connecting to EDJT, or EDJT is restarting
  - **Can't Reach EDJT** (red): EDJT has stopped, or this device can't reach it

  Under the status, **Last Update** is the time of the newest journal entry (or its date, once it's more than a day old). Hover over it to see the full date and time. Click the status to open the [Journals](#journals) page.

### The Commander Picker

The **Commander** menu at the top right of every page chooses whose data the page shows: **All Commanders** combined, or one commander. Your choice applies to every page, and it's remembered in this browser, so each device you use can show a different commander.

When **All Commanders** is chosen, many tables gain a **Commander** column, and some pages add a table that breaks the totals down by commander.

Some sections can only show one commander at a time, so they have **their own commander picker** at the top right of the section. On the Commanders page, the **Fleet**, **Inventory**, **Ranks & Reputation**, **Credits**, and **Engineers** sections each show one commander's details:

- With **All Commanders** chosen at the top, each of those sections has its own picker. They share one choice (picking a commander in one changes them all), and that choice is remembered in this browser too.
- With one commander chosen at the top, those sections show that commander, and their pickers are hidden.
- With only one commander in your journals, there's nothing to pick, so the pickers never appear.

### Copying with a Click

Most names and numbers copy to the clipboard when you click them: commander names, Frontier IDs (FIDs), carrier names and IDs, system names, market names in Trade History, squadron IDs, and carrier jump timers. The text briefly changes to "Copied" to show it worked. Hover over something before clicking to see exactly what will be copied.

System names copy almost everywhere they appear: travel, trade, missions, combat, engineers, stored modules, carriers, and more. Where a body or station is shown instead of the system (such as a combat zone's planet), clicking it still copies the system's full name. The exceptions are rows you click to open something, such as the Fleet table's ships, and the Depots table, where clicking a system searches for it.

For example, click a system name, and then paste it into the in-game galaxy map's search to plot a route there. Or click your carrier's ID, and then paste it into a message to a friend so they can find the carrier.

Some copies are made for Discord. Copying a carrier's jump timer gives a Discord timestamp that counts down for everyone who reads it. Copying a BGS tick time gives a Discord timestamp shown in each reader's own time zone.

### Hovering for More

Many values show more when you hover over them (or long-press them on a touch screen). Credits are shortened to fit (such as `1.31M cr`), and hovering shows the exact amount. Times shown as "3 hours ago" show the full date and time. Badges and warning icons explain themselves.

### Live Updates

Pages refresh by themselves as new journal entries come in, so there's no need to reload them. If EDJT stops or restarts, the dashboard keeps showing what it had, and catches up by itself as soon as EDJT is back.

If the page does reload, it scrolls back to where you were once its sections have filled in. Phones do this on their own: Safari on an iPhone, for one, reloads a tab you return to after a while in another app. Scrolling or tapping while it loads leaves you where you are.

### Banners

Banners across the top of the page tell you when something is happening or needs your attention:

| Banner | When it shows |
| --- | --- |
| **Can't reach EDJT** | The dashboard has lost its connection to EDJT for more than a few seconds. What's on screen is from before then. It catches up by itself once EDJT is back. |
| **No Elite Dangerous journal folder found yet** | EDJT can't find your journals (see [Journal Folders](#journal-folders)). |
| **Scanning journals**, **Building stats**, **Compressing stored journal entries** | EDJT is reading journals and working out figures, usually after the first start or an update (see [The First Start](#the-first-start)). |
| **This computer's clock is about 4.2s ahead of the game server** | Your computer's clock is off from Frontier's server clock, which throws carrier jump and cooldown timers off by the same amount. On Windows, the banner links to *Date & Time* settings, where **Sync now** fixes it. The banner goes away within about a minute of the clock being set. |
| **ED Journal Tool 0.7.0 is available** | A new release is out, with a link to download it. **Hide** hides the banner in this browser until the next release. |
| **Reporting for CMDR … : messages from while EDJT wasn't running wait to be sent or discarded** | Journal entries were written while EDJT wasn't running, and you choose whether to **Send** or **Discard** them. See [Reporting](#reporting). |
| **Reporting for CMDR … is paused** | Some or all reporting is paused for a commander, with a link to where you can resume it. |
| **Reporting to … has stopped** | A reporting service has stopped for a commander, usually because it refused the API key, with the reason. |
| **CMDR …'s Frontier API login has expired** | A commander's [Frontier API](#frontier-api) login has ended, with a link to log in again. Hover over the link to see why it ended. |
| **CMDR …'s Frontier login ends in 2 days** | A commander's Frontier API login ends within 3 days, with a link to log in again before it does. **Dismiss** hides it until the next login. |

### Tables

All of the dashboard's tables work the same way:

- **Sorting:** click a column heading to sort by that column. Text sorts A to Z first, while numbers and dates sort largest or newest first. Click the same heading again to reverse the order. An arrow (▲ or ▼) marks the column that's sorted.
- **Paging:** long tables are split into pages. The bottom of the table shows how many rows there are, with buttons for the first («), previous (‹), next (›), and last (») pages.
- **Table settings:** the ⚙ button at the top right of a table opens its settings:
  - **Columns:** tick or untick columns to show or hide them, and move them up or down (▲ ▼) to reorder them. At least one column has to stay.
  - **Sort:** the column to sort by, and ascending or descending. Some tables also offer **Default Order**.
  - **Rows Per Page:** 10, 25, 50, or 100.
  - **Reset to Defaults** puts the table back the way it started.

  Changes apply straight away. Each table remembers its own settings in this browser.

![Table settings](images/table-settings.png)

Many pages also have a **filter bar** above their tables:

- **Search** narrows the list to rows containing the text you type. The placeholder text says what's searched, such as "Search carrier, station or commodity…". The **×** button clears it.
- **The period menu** limits the list to **All Time**, the **Last 24 Hours**, **Last 7 Days**, **Last 30 Days**, **Last 90 Days**, or **Last Year**, or a **Custom Range…** between two dates (both included).

Pages may add their own filters beside these. The tiles above a table follow the same filters, so the totals always match what's listed.

Filters with long lists, such as systems, killers, victims, factions, and commodities, are boxes you type into instead of menus. Click one to see the list, with how many of each there are, or type part of a name to narrow it down. Then click a name, or use the arrow keys and Enter. The **×** button, or Escape, goes back to all of them.

---

## Commanders

### Overview

The top of the page sums up every commander shown (all of them, or the one chosen in the commander picker) in four cards:

- **Commanders:** how many there are, how many are **Online** (playing right now), and their total **Time played**. With more than one commander, hover over the time played to see who has played the most.
- **Credits:** every commander's last known balance added together, and their **Total wealth** (credits plus assets, from the game's own statistics).
- **Fleet:** how many ships they own, the **Fleet value**, and how many **Stored modules** they have.
- **Inventory:** how many engineering materials they hold, their **Cargo** in tonnes, and the items in their **Ship locker** (on-foot goods, assets, and data).

### Commander Details

Below the overview, each commander has a card. Commanders playing right now come first, then everyone else in alphabetical order. Each card shows:

- the commander's name, Frontier ID (FID), and when they were last seen (click the name or FID to copy it)
- an **Online** badge while they're playing (or, with [reporting](#reporting) turned on, the **Reporting** button instead, whose tooltip says they're online)
- **Location:** the system they're in, and either the station they're **Docked At** (with its type) or the body they're **Near**. **Star** means the system's only star, or that they're in open space with nothing closer, as the game names the star then too. A fleet carrier shows its name and callsign, such as *N.A.C. Slurm Factory (1R9-9JP)*, once EDJT has learned its name from the carrier's own stats or from its signal in a system. Until then, it shows only the callsign.
- **Ship:** the ship they're flying. Click it to jump to that ship's loadout in [Fleet](#fleet).
- **Credits:** their balance. Click it to jump to their [Credits](#credits).
- **Merc Coin,** once they have some or have ever earned some: how much they have, from the game's own statistics. The game only writes those when you log in, so it's as of the last login; hover over it to see when, and how much they've earned and spent in all (on Merc gear and on engineering). Accounts without Odyssey don't have Merc Coin.
- **Fleet:** how many ships they own, and what the ships are worth
- **Game Mode,** while they're online: Open, Solo, or Private Group (hover over it to see the group's name)
- **Squadron:** their squadron and their rank in it. Click it to jump to their [Squadron](#squadron) section.
- **Time Played,** from the game's own statistics
- their ranks, with insignia: Combat, Trade, and Exploration; Exobiology and Mercenary; and Federal Navy and Imperial Navy. Hover over a rank to see when it was reached, or click it to jump to [Ranks & Reputation](#ranks--reputation), which shows the progress to the next rank.

The two orange route buttons in a card's header plan a route for the commander's current ship (see [Route Planning](#route-planning)).

Tick **Show As Table** at the top right to show the commanders as a table instead, one row each, which is easier for comparing them. Your browser remembers the choice. In the table:

- Related values share a column: the FID is under the commander's name, the station or body under the system, the ship's type under its name, the fleet's value under the number of ships, and the squadron rank under the squadron.
- **Credits** also shows the balance of the commander's own fleet carrier (**FC**), if they have one. A squadron's carrier isn't counted.
- **Status** shows whether they're online, with the game mode underneath, or when they were last seen.
- Click a column's heading to sort by it. Ranks sort by how high they are, and **Status** by when each commander was last seen.
- The ranks are hidden until you turn them on, each in its own column, with the gear at the right. The gear also hides other columns and changes their order. If the columns don't all fit, the table scrolls sideways.

![Commander Details as a table](images/commanders-table.png)

A commander with [reporting](#reporting) turned on has a **Reporting** button with a coloured dot: green while sending, amber while something is paused or waiting for your decision, and red when a service has stopped. The button shows while the commander is playing. While they're offline, it only shows when it's amber or red, so a green dot never suggests the game is running. Pausing and resuming are always in [Settings](#reporting) too. Click the button to open the reporting panel:

- each service turned on for the commander (EDDN, Inara, or EDSM), with how many messages are waiting, how many were sent in the last day, and how many failed
- **Pause** (or **Resume**) for each kind of data: **Exploration data** (scans, discoveries, and codex entries), **Market data** (commodities, outfitting, and shipyard), and **Everything else** (location, flight log, ships, ranks, and the rest of your profile)
- **Pause Everything** and **Resume Everything**
- a catch-up's **Send All**, **Choose…**, and **Discard** buttons, when there's one waiting

While data is paused, the panel shows how much is being held. When you resume, you choose whether to send what was held (**Resume & Send**) or throw it away (**Resume & Discard**). Paused market data isn't held at all, because it would be out of date by the time it was sent. Pausing and resuming work from any device. See [Reporting](#reporting) for more.

![Reporting controls on a commander card](images/commander-reporting.png)

### Fleet

Every ship the commander owns, its loadout and engineering, their stored modules, and the vehicles they've used. Like the other detail sections below it, Fleet shows [one commander at a time](#the-commander-picker).

The tiles at the top count:

- **Ships** owned, and how many have been sold or lost. If the game's own count differs from the ships EDJT knows about, the tile says so.
- **Fleet value:** what the owned ships are worth, hulls and modules included
- **Engineered modules** on the ships you own, including how many were bought pre-engineered
- **Stored modules,** and what they're worth
- **Vehicle hangars** fitted to your ships

The **Ships** table lists each ship with:

- its type, with badges for **Current** (the ship being flown) and **Sold or lost**. A ship's notoriety (hot, before game version 4.5) isn't shown: the game doesn't write it to the journal.
- its name and ident
- where it is: **With you** for the current ship, the system where it's stored, **In transit to** a system while being transferred, or when it was sold or lost. Hover over the system to see the station or carrier, such as *At N.A.C. Slurm Factory (1R9-9JP)*. A ship stored on a carrier is shown where the carrier is now.
- its value and rebuy cost
- its jump range and cargo capacity
- when it was last flown
- **Purchased** (hidden until you turn it on in the table's settings): when it was bought. That's only logged at the time, so for a ship bought before your journals began it shows a range instead, such as *Before 24 Dec 2024*. The game numbers ships in the order they're bought, which narrows it down between the purchases your journals do have. Sorting by this column puts the ships in the order they were bought.
- its two route buttons (see [Route Planning](#route-planning))

The table is sorted by when each ship was last flown, newest first. Tick **Show sold and lost ships** to include ships you no longer have.

When the game wipes a fleet and gives the ships back under new numbers (upgrading to Odyssey did this to some commanders), each ship keeps its history, purchase date included.

![Fleet](images/fleet.png)

#### Ship Loadouts

Below the table is the picked ship: the current ship until you click another. Its loadout starts folded away under the ship's name; **Show Loadout** opens it, and **Hide Loadout** folds it again. Once open, it stays open whichever ship you pick, until you leave the page or reload it, and clicking the ship on a [commander card](#commander-details) opens it. A loadout is as of the last time the ship was flown, and a ship that hasn't been flown since your journals began has no known loadout.

Under the ship's name are tiles for its figures, shown even while the loadout is folded away:

- **Hull + modules:** the ship's total value, and the hull's value on its own
- **Rebuy:** the insurance cost
- **Hull health,** as of the last loadout (amber when damaged, or red below 50%)
- **Jump range:** the game's own figure, unladen and with just enough fuel for one jump
- **Cargo capacity,** and the fuel tank's size
- **Owned since:** when it was bought, or the range the Purchased column shows
- **Jumps** made in it, and how far they took you
- **Time flown:** time you were logged in with it as your ship (its SRVs included), not on foot, in a taxi, or crewing for someone else

Jumps and time flown come from your journals, so anything before they begin isn't counted. They add up to the jumps in [Travel](#travel) made in your own ships.

Below the tiles, every module is listed in groups: **Core internals**, **Optional internals**, **Military**, **Hardpoints**, and **Utility**. Built-in equipment is listed underneath them. Each row shows:

- the slot, in short form: `PP` for the power plant, `FSD` for the frame shift drive, `L1` for large hardpoint 1, `U2` for utility mount 2, `6` for a size 6 optional slot, and so on. Hover over the row to see the slot's full name.
- the module's class and rating (such as `5A`), and its name and mount (fixed, gimballed, or turreted)
- its engineering: the blueprint, its grade as five pips, the experimental effect, and `PE` for a module bought pre-engineered
- its health, when it's damaged (amber, or red below 50%)
- **off** for a module that's switched off
- its power priority (1 to 5)

**Click a module** to see its details beside the list:

- its value, power state and priority, health, and ammunition (in the clip and in reserve)
- its blueprint, grade, and quality (how far through the grade's roll it is)
- its experimental effect
- the engineer who made it, or a note that it was bought pre-engineered
- a table of every stat the engineering changed, with its base value, its value now, and the change as a percentage: green where the change is an improvement, red where it's worse

Beside the ship's name, open or folded, you can also:

- **Open in EDSY:** opens the ship in EDSY, a ship builder that shows full stats
- **Open in Coriolis:** opens the ship in Coriolis, another ship builder
- **Export SLEF:** copies the loadout in the Ship Loadout Exchange Format, which Inara and other tools can import

![Ship loadout with engineering details](images/ship-loadout.png)

#### Vehicles and Stored Modules

Further down, Fleet lists:

- **Vehicle hangars:** the planetary vehicle (SRV) and vessel (fighter) hangars fitted to your ships
- **Vehicles used:** every SRV and fighter you've launched, with its loadouts, how many times you launched it, how many times your crew did, and when it was last used
- **Stored modules:** every module in storage, with its engineering, where it's stored, and its value. **Location** shows the station or carrier, with its system underneath (click the system to copy it). A module stored on a carrier is shown where the carrier is now. A module being transferred shows **In transit, arrives in** the time left, and where it's going. The search box at the right of the heading finds modules by name, rating, engineering, station, or system; each word you type has to match, so *5a fsd kedonen* finds 5A frame shift drives stored in Kedonen.

  The game only lists stored modules when you visit outfitting. EDJT keeps that list up to date from what you do afterwards: modules you store, take out, sell from storage, or send for. The line above the table says when storage was last listed, and when it was last changed since. Your next visit to outfitting replaces it with the game's own list again.

### Route Planning

Each ship row and each commander card has two route buttons:

- **Plot a route on Spansh** (the first button) opens Spansh's Galaxy Plotter in a new tab, with the ship's build and its current system filled in. You only need to enter where you're going. The button is greyed out for a ship that's been sold, or one that hasn't been flown since your journals began, since its build isn't known.
- **Plan a multi-waypoint route** (the second button) opens the Wanderer's Toolbox Multi Waypoint Planner, starting from the system the ship is in, with its **Add Multiple Systems** box open. Paste in a list of systems (one per line), and the planner works out the shortest order to visit them in. Systems you copy from the planner's list are marked *Copied*, and a **Clear Copied** button removes them from the list, which leaves only the systems you still have to visit. The button is greyed out when the ship's location isn't known.

Each carrier card on the [Carriers](#carriers) page has a route button too. It opens Spansh's **Fleet Carrier Router** with the carrier's current system, its type (fleet carrier or squadron carrier), and its used capacity filled in.

These websites can't be filled in from a link alone, so EDJT uses a small userscript to fill them in. The script does nothing else. The first time you click a route button, EDJT explains how to set it up:

1. Install a userscript extension in your browser, such as [Violentmonkey](https://violentmonkey.github.io/get-it/) or [Tampermonkey](https://www.tampermonkey.net/). Chrome and Edge also need the extension's "Allow user scripts" setting (or developer mode) turned on.
2. Click **Install the ED Journal Tool userscript** in EDJT's dialog. The extension opens the script and asks you to confirm.
3. Reload the dashboard. From then on, the route buttons go straight to the website with everything filled in.

Until the script is installed, the dialog can still open the website for you, with what it needs copied to the clipboard:

- **Galaxy Plotter:** **Open Spansh and copy build** copies the ship's build. Paste it into *Ship Build*, and type in the starting system.
- **Multi Waypoint Planner:** **Open the planner and copy the start** copies the starting system. Paste it into *System name*, press *Add System*, tick it as the *Start System*, and then use *Add Multiple Systems* for your list.
- **Fleet Carrier Router:** **Open the router and copy the system** copies the carrier's system. Paste it as the *Source System*, choose *Player Carrier* or *Squadron Carrier*, and enter the used capacity the dialog shows.

The dashboard notices the script when it's opened as `localhost` or by the computer's network address (such as `192.168.1.20`). If you open it by another name, such as the computer's name, auto-fill still works, but the dialog appears each time, and you continue from its button. If the installed script is too old to fill in a page, the dialog says so and asks you to install it again.

![Plot a route on Spansh](images/route-dialog.png)

### Inventory

The commander's engineering materials, on-foot items, cargo, suits, and weapons. The tiles at the top count materials (and how many kinds), ship locker items, cargo (and the current ship's capacity), suits, and weapons. Below them are five tabs:

- **Materials:** raw, manufactured, and encoded materials, each in its own tab with the total count. Materials are grouped by family, and listed from grade 1 to grade 5. Each one shows its count, its storage cap, and a bar showing how full it is; a full bar means you can't collect more. The caps by grade are 300, 250, 200, 150, and 100. The line above the list says how many kinds of material are at their cap. The search box searches all three categories at once, by material or family name. The game lists all your materials when you log in, and EDJT keeps the list up to date as you collect and spend them.
- **Ship Locker:** your on-foot goods, assets, data, and consumables, with a search box.
- **Backpack:** what you're carrying on foot.
- **Cargo:** what's in your ship's hold, in tonnes, with how much of each is stolen and whether it's mission cargo. The game doesn't always write the full contents of the hold to the journal, so between those times EDJT works the cargo out from what you buy, sell, collect, and deliver. When it does, the list is marked as approximate, and it's exact again the next time the game writes the full list (at the latest, at your next login).
- **Suits & Weapons:** your suit loadouts (each with its suit and the weapon in each slot), and your suits and weapons with their grade (`G1` to `G5`), modifications, and what you paid. The journal has no full list of suits and weapons, so this shows the ones bought, sold, or used in a loadout since your journals began. If the game says you own more than that, the tab says so.

![Inventory](images/inventory.png)

### Ranks & Reputation

- **Pilot ranks:** Combat, Trade, Exploration, Exobiology, Mercenary, and CQC, plus Federal Navy and Imperial Navy, each with its insignia, the rank's name, and a progress bar to the next rank (or "Top rank"). Hover over an insignia to see when the rank was reached.
- **Superpower reputation:** your standing with the Federation, the Empire, the Alliance, and Independent systems, from −100% to +100%. Each has a bar, and a standing badge: **Allied** (90% and over), **Friendly** (35% and over), **Cordial** (over 4%), **Neutral**, **Unfriendly** (under −35%), or **Hostile** (−90% and under).
- **Powerplay:** the power you're pledged to, with its portrait, your Powerplay rank, your merits (and how many you earned in the last 7 days), and how many days you've been pledged. "Not pledged to a power" shows if you aren't.
- **Minor factions:** your reputation with every minor faction you've met, with how many you're allied with, friendly with, and so on. The table shows each faction's standing, reputation, allegiance, and government, the system you saw it in, and when. The game logs your reputation with the factions in a system when you arrive there, so each faction's value is as of your last visit. Search by faction or system name.

![Ranks and reputation](images/ranks.png)

### Credits

Where the commander's money came from and where it went. The game only writes your exact balance to the journal when you log in and when you move credits to or from your carrier. Between those times, EDJT follows the transactions the journal records.

The tiles at the top show:

- **Balance:** the commander's last known balance, and their fleet carrier's balance. Hover over it to see when the balance was last read.
- **All commanders:** every commander's balance added together, and their carriers' balances. This tile always covers every commander.
- **Total wealth:** credits and assets, from the game's own statistics
- **Income**, **Spending**, and **Net** for the period chosen under *By category*, and the net for this month

Below the tiles:

- **Balance:** a chart of the commander's balance over time, from one reading a day (at login). Hover over the line to see the balance on any day.
- **Income and spending by month:** a chart of the last 24 months. Moving credits to or from your carrier isn't counted, since it only moves credits from one place to another.
- **By category:** income and spending broken down by category (such as bounties, trade, missions, ships, and repairs), with each category's amount, share, and number of transactions. The tabs choose **All time**, the last **Year**, **90 days**, or **30 days**.
- **Largest transactions:** the biggest single amounts earned or spent, with when, the category, and details.
- **Lifetime totals:** the game's own statistics for the commander's whole career, including what was earned from trading, mining, smuggling, bounty hunting, combat bonds, assassinations, exploration, exobiology, search and rescue, multicrew, and carrier services, and what was spent on ships, outfitting, insurance (rebuys), repairs, fuel, ammunition, suits, weapons, and fines.

Tick **Exclude carrier trades** to leave out commodities bought and sold at fleet carrier markets, such as when you're filling your own carrier. The balance chart is unaffected. The choice is remembered in this browser.

![Credits](images/credits.png)

### Engineers

Every engineer the commander knows of. The tiles at the top count:

- **Unlocked:** engineers you've unlocked, out of those you know of
- **At grade 5:** unlocked engineers you've reached grade 5 with
- **Blueprints crafted:** every blueprint you've had made, including those applied remotely (without visiting the engineer)
- **Engineered modules** on the ships you own, plus how many were bought pre-engineered

The tabs show **Ship Engineers**, **On-Foot Engineers**, or **All**. Each engineer's card shows:

- their portrait and name: click either to open the engineer's page on Inara in a new tab
- the system their workshop is in (click it to copy it)
- your standing with them: **Unlocked**, **Acquainted**, **Invited**, **Known**, or **Barred**
- the modifications they offer, and the highest grade of each
- your grade with them (once unlocked), as five pips, and your progress to the next grade
- how many blueprints you've crafted with them, how many of their modules are fitted to your ships, and when you last crafted with them
- **Blueprints crafted:** expand it to see each blueprint and grade they've made, how many times, and how many with an experimental effect. Where a blueprint name covers more than one kind of module, such as *Heavy Duty* for armour and for hull reinforcement, each row says which kind it's for.
- **Modules on your ships:** expand it to see each module they engineered, and which ship and slot it's on

Unlocked engineers come first, then the others by standing. Pinned blueprints aren't written to the journal, so they can't be shown.

![Engineers](images/engineers.png)

### Squadron

The commander's squadron, from the [Frontier API](#frontier-api): the journal only gives its name and your rank, so without the API on for the commander, this says how to turn it on. EDJT asks Frontier about it every 2 hours, once for all your commanders in the same squadron. It shows:

- the squadron's name and tag, whether it's accepting new members, its motto and description, and how long ago Frontier described it
- **Members**, and how many were active in the last 7 and 30 days
- your **Rank**, and your other commanders in the squadron (**Also Yours**) with theirs
- its **Allegiance**, **Power**, **Faction** (with its home system), **Perks**, **Carrier**, and when it was **Founded**
- its bank: credits in each section, and commodities and materials
- **Open Applications:** the commanders who've applied to join, and when

Of the squadron's members, EDJT keeps only those with an open application, and only their names: Frontier lists everyone in the squadron, but other players' details aren't EDJT's to keep.

![Squadron](images/squadron.png)

---

## Carriers

Your fleet carriers and squadron carriers.

### Overview

The tiles at the top count your **Fleet carriers** and **Squadron carriers**, their **Combined balance**, and how many of your commanders have a carrier.

The overview table has a row for each carrier your commanders own, oldest first, with:

- **Commander:** the owner
- **Squadron:** the commander's squadron ID (such as `ABCD`). Hover over it to see the squadron's full name.
- **Carrier Name** and **ID** (the carrier's callsign, such as `ABC-123`)
- **Current System/Body:** where the carrier is, and the body it's near
- **Destination System/Body:** where a jump is headed, with **Jump Locked** in the last 10 minutes before departure (when the jump can no longer be cancelled) and **Pad Locked** in the last 3 minutes and 20 seconds (when ships can no longer land). It shows **Cooldown** after a jump while the carrier can't jump again.
- **Jump Timer:** a countdown to the jump's departure, or to the end of the cooldown (4 minutes 50 seconds after a jump departs, or 1 minute after one is cancelled). Click it to copy a Discord timestamp that counts down for everyone who reads it.
- **Fuel:** tritium in the carrier's fuel depot, in tonnes
- **Free Space:** the carrier's free cargo space, in tonnes
- **Balance** and **Funded** (hidden until you turn them on in the table's settings): the carrier's bank balance, and how long it lasts, such as *2.2 years*, worked out as in the **Upkeep** tooltip on the [carrier's card](#carrier-details). Hover over the balance for the full amount, or the time for the date it runs out and the jumps it allows for.
- **Notes:** your own note for the carrier

Click a commander, squadron, carrier name, ID, system, or jump timer to copy it. Tick **Show Commanders With No Carrier** to add a row for each commander without a carrier.

**Notes:** double-click a note (or select it and press Enter) to write your own, such as what the carrier is loaded with or which run it's on. Press Enter or click away to save it, or press Escape to cancel. Saving an empty note removes it. Notes can be up to 200 characters long. A commander without a carrier has a note of their own in their row, which appears when **Show Commanders With No Carrier** is ticked. Notes are kept in EDJT's database, and every device sees the same notes.

![Carriers overview](images/carriers.png)

### Carrier Details

Each carrier has a card showing:

- its name, ID, and type (**Fleet Carrier** or **Squadron Carrier**), and the commanders it's linked to (its owner, or the squadron members who use it)
- **Location**, and how long it's been there. After a jump that EDJT hasn't seen it arrive from, the location reads **(Jumped, Unconfirmed)**. With the [Frontier API](#frontier-api) on, a jump made while none of your commanders were playing shows once Frontier says where the carrier is.
- **Pending Jump:** where it's headed, and when it departs
- **Docking:** who can dock (**All**, **None**, **Friends**, **Squadron**, or **Squadron & Friends**), and whether notorious commanders are allowed
- **Jumps:** how many jumps it's made, as listed in [Carrier History](#carrier-history). Hover over it for the past week's: Frontier's count and what they cost when its copy of the carrier is newer, otherwise the jumps in the journals over the past 7 days. A jump that only another squadron member plotted isn't in your journals.
- **Stats updated** (under its name): when the game last reported the carrier's details. When Frontier's copy of the carrier is newer (see [Trade Orders & Cargo](#trade-orders--cargo)), its docking, fuel, space, and balances are shown instead, marked **· Frontier** here and by **Location Since** when the location came from it too.
- **Balance** and the **Reserve** (with its percentage)
- **Upkeep:** what the carrier costs each week, its core cost plus each installed service (less while one's suspended). It doesn't include what the carrier's jumps cost that week. The game doesn't write the upkeep in its journals, so EDJT adds it up from Frontier's published costs and the services the game last reported. When Frontier's copy of the carrier is newer, Frontier's own figure is shown, marked **· Frontier**. Hover over it for **Funded Until**: when the balance runs out, counted from when the balance was last reported. Each week costs the upkeep plus the carrier's usual jumps: how often it's jumped over the last 8 weeks of [Carrier History](#carrier-history), at an estimated 100,000 cr a jump, or at Frontier's own cost per jump once its copy of the carrier shows jumps.
- **Tax Rates** for each service that charges one (none shown when they're all 0%)
- when it was **Purchased** and for how much, or when EDJT **First Seen** it when the purchase isn't in your journals
- **Decommissioning** (with when it will happen) or **Decommissioned** badges
- **Fuel:** a bar showing the tritium in its depot, out of 1,000 tonnes. Hover over the figure for the carrier's jump range, which drops below 500 ly only when it's nearly out of fuel.
- **Space:** a bar showing how much of its capacity is used, with its free space and its cargo
- its installed services (such as Refuel, Repair, Shipyard, Outfitting, and Bartender). A service that's suspended has a pause symbol.
- how many **Trade Orders** it has (and how many are done), and with the [Frontier API](#frontier-api) on, how much **Cargo** is aboard. Click that line to see them in [Trade Orders & Cargo](#trade-orders--cargo), below the cards.

The orange route button in the card's header opens Spansh's Fleet Carrier Router for the carrier (see [Route Planning](#route-planning)).

**Show Unowned Carriers** also lists carriers your commanders don't own: squadron carriers they're linked to, and carriers that have been decommissioned. These are listed after your own carriers. The **Sort** menu orders the cards by **Age (Oldest First)**, **Name**, or **Activity (Most Recent First)**. Both choices are remembered in this browser.

![Carrier cards](images/carrier-cards.png)

### Trade Orders & Cargo

Below the carrier cards, two tables show your carriers' trade orders and cargo: every carrier's together, or the one chosen in the menu at the top right (clicking a card's trade orders line chooses its carrier). With every carrier shown, each row says whose it is. Click a column heading to sort by it.

#### Trade Orders

**Trade Orders** lists each buy and sell order, newest first, with its commodity, the quantity it was set to, what's **Left** on it, its price, and when it was set.

The journal never records other players buying from or selling to your carrier, so **Left** comes from the carrier's commodity market instead. Every time you open that market while docked at the carrier, EDJT saves what it shows, and **Left** is as of then. The line under the **Trade Orders** heading says how long ago that was, and where it came from (with every carrier shown, hover over a figure to see). An order set since then shows **—** until you next open the market. Managing the carrier's orders from elsewhere doesn't update **Left**: the game only writes down what the market shows when someone opens it.

With the [Frontier API](#frontier-api) on for a commander, **Left** stays more up to date:

- **Docking is enough.** When the commander docks at a carrier, EDJT asks Frontier for its market, so you don't need to open it. Setting an order or trading there afterwards asks again. Frontier answers for the last place the commander docked, even after they log out, so this only works for a carrier while that's where they last docked.
- **Your own carrier, from anywhere.** Every 2 hours, EDJT asks Frontier for each fleet carrier the commander owns, whether you're playing or not. Frontier makes a copy of the carrier when asked and sends that same copy for the next hour, so **Left** from it is as of the copy. **Refresh** (see [Cargo](#cargo)) asks for a new one sooner.
- **Your squadron's carrier, from anywhere.** Every 2 hours, EDJT asks Frontier about the squadron of each commander who's in one, which includes its carrier's orders and cargo. That answer is always current. Squadron carriers are listed with **Show Unowned Carriers** on.

Whichever is newest is shown, including a market you opened in the game.

On a squadron carrier, orders other members set aren't in your journals. Frontier lists them, so they're shown too, with **—** for the quantity and **Not by you** for when they were set, as only what's left on them and their price are known.

The game keeps a sell order open after it has sold out, until you cancel it. Those show as **Sold out**, greyed out and listed last, and the carrier card counts them ("6 Trade Orders (3 done)"). A buy order that's filled is removed by the game without a journal entry, so once the market no longer lists it, it's no longer shown here. A market with nothing left to list writes nothing at all, though, so when the last buy order is filled, carrier management tells EDJT instead: once opening it shows no cargo space reserved for buy orders, every buy order set before then is no longer shown. [Carrier History](#carrier-history) still has them.

![A carrier's trade orders, with sold-out sell orders still open](images/carrier-trade-orders.png)

#### Cargo

The journal can't say what other players bought from or sold to your carrier, so its cargo by commodity only comes from the [Frontier API](#frontier-api). With it on for the carrier's owner, or for a member of a squadron carrier's squadron, **Cargo** lists each commodity aboard and its tonnes, most first, and the carrier card shows the total. Without it, **Cargo** says how to turn it on.

EDJT asks Frontier for a new copy of the carrier every 2 hours. In between, EDJT adds what your own commanders move: transfers between ship and carrier, and buying from or selling to its market. Other players' trades on your orders show up in Frontier's next copy. With one carrier chosen, the line under the heading gives its total, how old Frontier's copy is (hover over it for the time), and how many of your own moves have been added since; with every carrier shown, **As Of** gives each copy's age.

**Refresh** (with one carrier chosen) asks Frontier for a new copy now, using a logged-in commander who owns the carrier, or for a squadron carrier, one in its squadron. For your own carrier, Frontier sends the same copy for an hour after making it, so Refresh waits until then, and the button says how long that is. A squadron carrier's can be refreshed any time (Frontier allows one request a minute).

![A carrier's cargo by commodity, from the Frontier API](images/carrier-cargo.png)

**Group by Commodity** (with every carrier shown, once more than one carrier's cargo is known) lists each commodity once instead: its total **Tonnes** across your carriers, which **Carrier** holds it (or how many), **As Of** (the oldest of their copies, since the total is only as current as that), and **Open Orders** on it ("Sell ×2 · Buy"). Click a commodity held by more than one carrier, or its **▸**, to open it to each carrier's tonnes, copy age, and orders (with what's left on them). EDJT remembers whether it's on.

![Every carrier's cargo grouped by commodity, one opened](images/carrier-cargo-grouped.png)

### Carrier History

The search box and period menu at the top of *Carrier History* filter all three of its tables. The search matches the carrier (name or callsign) and the commander in each, plus a jump's system, a bank transfer's type (deposit or withdraw), and a trade order's commodity.

**Jumps** lists every jump requested, cancelled, or completed (*arrived*), with the time, the carrier, the system and body, the departure time, and the commander who scheduled it.

**Bank transfers** lists every deposit to and withdrawal from a carrier's bank, with the amount, the carrier's balance afterwards, and the commander who made it.

**Trade orders** lists every order set, changed, or cancelled, with the time, the carrier, buy or sell, the commodity (marked when it's a black market order), the quantity and price, and the commander who did it. A change shows what it replaced, such as "23,309 → 21,276". A cancelled order shows the order as it was when it was cancelled.

![Carrier jump history](images/carrier-jumps.png)

![Carrier bank history](images/carrier-bank.png)

![Carrier trade order history](images/carrier-orders.png)

---

## Travel

Every jump your commanders have made, with filters, totals, and a 3D map, and everywhere they've docked.

### Filters

The filters at the top choose which jumps are counted, listed, and drawn on the map:

- **Search:** jumps to or from a system whose name contains the text
- **Period:** see [Tables](#tables)
- **Jump type:**
  - **All Jumps**
  - **Non-Carrier Jumps** (the default): everything except carrier jumps
  - **Own Ship Jumps:** jumps in your own ship, leaving out taxis and multicrew
  - **Normal FSD Jumps**
  - **Supercharged Jumps:** jumps boosted by a neutron star or white dwarf
  - **Synthesis-Boosted Jumps:** jumps boosted with FSD injection
  - **Taxi Jumps**
  - **Multicrew Jumps:** jumps made as crew in another commander's ship
  - **Carrier Jumps:** jumps made on a fleet carrier
- **Ship, star class, allegiance, economy, government, and security:** each menu lists only the values found in the chosen period, with how many jumps have each one

**Clear filters** resets the menus.

### Totals

The tiles show the number of jumps (of the type chosen) and the distance travelled, then normal jumps (and how many were by taxi), supercharged jumps (and their share of FSD jumps), synthesis-boosted jumps, carrier jumps (and the distance), unique systems (and the longest jump), and repeat visits: jumps back into a system already jumped to, and how many systems they were to. The unique systems and the repeat visits add up to the number of jumps.

With **All Commanders** chosen, a table breaks the same figures down by commander, with each commander's last jump.

![Travel](images/travel.png)

### Jump History

**Jump history** lists each jump with:

- the time, and the commander (with All Commanders chosen)
- the type: **Normal**, **Supercharged**, **Synthesis**, **Taxi**, **Multicrew**, or **Carrier**
- where it went **From** and **To**. A green **● new** marks a commander's first jump into a system. Click a system to copy its full name.
- the star's class, with a dot in the star's colour. Hover over it to see whether a fuel scoop works there.
- the ship, with its name
- the system's security
- the jump's distance, and the fuel it used

Tick **First visits only** to see only each commander's first jump into a system, by ship or carrier. It changes the list and the galaxy map, not the totals above.

Some systems are shown with a short designation in front of their name, such as `N0 (HIP 58832)`. Searches match the designation too.

![Jump history](images/travel-history.png)

### The Galaxy Map

**Show Galaxy Map** opens a 3D map of the Milky Way above the jump history. It draws every jump in your current filters as a glowing trail, with each star coloured by its class. Change the filters, and the map redraws to match. Whether the map is open is remembered in this browser.

- **Play** (or the space bar) replays your travels as a time-lapse. While it plays, the top left shows the date (in the game's calendar, 1,286 years ahead, and in ours) and counts the jumps, the distance travelled, the systems visited, and the first visits so far.
- **The timeline** under the map shows when you travelled, as bars, and lets you drag to any point in the replay.
- **The speed menu** runs the replay from ¼× to 16×. At 1×, the whole replay takes about a minute.
- **Steady pace** gives every jump the same time. **Real time** follows the clock instead, with the gaps between play sessions shortened.
- **Full trails** keep every trail drawn. **Comet trails** fade behind each jump, which makes the current journey easier to follow.
- **The Galaxy slider** sets how bright the Milky Way is behind the trails. Turn it to 0 to hide it.
- **Colour by jump type, or by commander** (with more than one commander shown) tells your commanders apart. The legend on the map says what each colour means.
- **Fit travels** frames every system you've visited. **Galaxy** shows the whole Milky Way. **Follow** keeps the camera on the commander as they travel. **Full screen** fills the screen with the map.
- **Moving around:** drag to turn, scroll to zoom, and hold Alt and right-drag to move above or below the galactic plane. Double-click a star to fly to it.
- **Hover over a star** to see its name, its star class, how many times you arrived there, and its coordinates.

The map draws up to the latest 250,000 jumps in your filters. If there are more, it says so, and you can narrow the filters to see older ones. The map needs WebGL 2, which all current browsers support.

![The galaxy map](images/galaxy-map.png)

### Docking

Every time a commander docked at a station or carrier, in the period chosen at the top of the page (the other filters are for jumps). Two tabs show it:

- **Each Dock:** every dock with its time, the commander (with All Commanders chosen), where they **Docked at**, its system, the station's faction, how far it is from the star, and the ship (or **Taxi** or **Multicrew**)
- **By Place:** one row per station or carrier, with how many times you docked there, how many commanders did (with All Commanders chosen), and when you first and last docked. A carrier's system is where you last docked at it.

Carriers are marked **Carrier**, and stations show their type, such as Coriolis, Surface port, Settlement, or Construction site. The menu chooses **Stations and Carriers**, **Stations Only**, or **Carriers Only**, and the search box finds a name, system, or faction. Click a system to copy its name.

A **highlighted** row is in a system one of your commanders is in now. Hover over its system to see who.

![Docking](images/travel-docks.png)

---

## Trade

Every commodity bought and sold, at stations and on carriers.

The filters at the top choose:

- **Search:** by carrier, station, or commodity
- **Period**
- **Purchases & Sales**, **Purchases Only**, or **Sales Only**
- one commodity, or **All Commodities**. Type part of its name to find it. The list shows how many trades each one has.
- **Carriers Only:** only trades at fleet carrier markets
- **Smuggled Only:** only smuggled sales: sales to a black market, or of illegal or stolen goods

The **Totals** tiles show the number of purchases (and tonnes bought), what was spent, the number of sales (and tonnes sold), what was earned, and the profit. Profit is each sale's price minus the average price you paid for that commodity. With **All Commanders** chosen, a table breaks the totals down by commander.

When the trades shown include smuggled sales, two more tiles appear: **Smuggled sales** (with tonnes sold, and how many of them were illegal or stolen) and **Smuggling profit** (with what they earned). The game only marks a trade as smuggled when you sell, so purchases of illegal goods count as ordinary purchases.

![Trade](images/trade.png)

The totals are also broken down:

- **By Commodity:** tonnes bought, spent, tonnes sold, earned, and profit for each commodity
- **By Market / Carrier:** the same for each station or carrier market (marked **Carrier**), for the top 100 markets by volume

**Trade History** lists every trade with its time, commander, type (buy or sell, with **Black market**, **Illegal**, or **Stolen** on smuggled sales), commodity, quantity, unit price, total, profit, market (with **FC** for a fleet carrier), and system. Click a market or system to copy its name.

![Trade by commodity and by market](images/trade-markets.png)

---

## Depots

Tritium your commanders have donated to fleet carrier fuel depots, such as during carrier-building or fuel-rescue operations.

The filter bar searches by carrier name, callsign, or system, and chooses the period. Tick **Exclude Owned Carriers** to leave out donations to your own carriers. That choice is remembered in this browser.

The tiles show how much tritium was donated, how many donations were made, how many carriers you've fuelled, the average donation, and the last donation. Below them:

- **By Carrier:** donations and tritium for each carrier, and when you last donated to it
- **By Commander** (with All Commanders chosen): the same for each commander
- **Deposits:** every donation with its time, commander, carrier, system, amount, and the depot's total afterwards. Click a carrier or system to search for it. A **highlighted** row is in a system one of your commanders is in now (hover over its carrier or system to see who), which is handy for finding a carrier near you that you've fuelled before. An **orange** row is a carrier one of your commanders is targeting in the game now, whose depot was full at that stop in the last 24 hours, so there's probably no need to go back. (Possibly full stops turn orange too, while they're shown.)

If you offer a depot more tritium than it has room for, the game can log a deposit that never left your hold, followed by the one that fitted. The false one is left out when the journal shows it can't have gone in.

Tick **Show Possibly Full** at the top right of **Deposits** to also list carriers whose depot was probably full already when you stopped there. The game doesn't log finding a depot full, so this is a guess. A stop is listed when all of these are true:

- you docked at a carrier your commanders don't own, with tritium aboard
- you left within a minute, without buying, selling, transferring, or depositing anything
- you deposited tritium at another carrier within half an hour before or after

These rows show **Possibly Full** in place of the depot's total, and never count in the tiles, **By Carrier**, or **By Commander**. The choice is remembered in this browser.

![Depots](images/depots.png)

---

## BGS

Your contributions to the background simulation (BGS), system by system and faction by faction, in the style of the BGS-Tally plugin for EDMC.

The BGS **tick** is when the game applies everyone's activity to the factions, roughly once a day. The journals don't record ticks, so EDJT checks a community tick tracker ([tick.infomancer.uk](http://tick.infomancer.uk/), the one BGS-Tally uses) every 5 minutes while it's running, and saves each tick it sees. EDJT can only split activity by tick from the first tick it saw.

EDJT reads the BGS activity from the journals themselves. It doesn't matter which game was running, in what order you played your commanders, or whether EDJT was running at the time.

### Activity

The **period menu** at the top chooses what activity is shown:

- **Ticks:** the **Current Tick** (everything since the latest tick), each earlier tick on its own, and everything **Before** the first tick EDJT saw
- **Multiple Ticks:** everything since the last 2, 3, or 7 ticks
- **Time Ranges:** the last 24 hours, 48 hours, 7 days, 30 days, or 90 days, **All Time**, or a **Custom Range…** of dates

Narrow what's shown with:

- **Search:** systems or factions whose name contains the text. A matching system keeps all its factions.
- **The activity buttons:** click one or more activity types (INF, Bounties, Combat Bonds, Trade Buy, Trade Profit, Black Market Profit, Exploration, Exobiology, Murders, Ground Murders, Scenarios, Failed Missions, Space CZs, Ground CZs, and Search & Rescue) to show only those. **Show All Types** clears them.
- **Include Secondary INF:** influence from missions counts for the mission's faction (primary INF), and some missions also affect other factions (secondary INF). Untick it to count primary INF only. This choice is remembered in this browser.
- **Show Detailed INF:** shows primary (🅟) and secondary (🅢) INF separately in the tables, and how many mission rewards of each level made them up, in the tables and in copied reports (see [Copying a Report for Discord](#copying-a-report-for-discord)). It's off by default, and remembered in this browser.

The tiles count the systems and factions shown, and total their influence, bounties, trade profit, and exploration data.

![BGS activity](images/bgs.png)

Each system then has its own table, with a row for each faction and a column for each kind of activity that happened there:

- **INF:** influence from missions. Hover over it to see the primary and secondary INF separately, or tick **Show Detailed INF** to always show them, with the reward levels.
- **Bounties** and **Combat Bonds** handed in, in credits
- **Trade Buy**, **Trade Profit**, and **Black Market Profit**, in credits
- **Exploration** and **Exobiology** data sold, in credits
- **Murders** and **Ground Murders**
- **Scenarios** completed
- **Failed Missions**
- **Space CZs** and **Ground CZs:** conflict zones won, by size (`L`, `M`, and `H` for low, medium, and high). Space conflict zone objectives are shown with symbols: 👑 capital ship, 🔠 spec ops, 👨‍✈️ captain, and ✒️ propagandist. Hover over a symbol to see its name.
- **Search & Rescue** handed in

A faction in a **War**, **Civil War**, or **Election** has a badge beside its name. A value with a **●** includes a manual adjustment; hover over it to see the tracked and manual amounts. The ✎ button at the end of a row edits that faction's activity (see [Correcting Activity by Hand](#correcting-activity-by-hand)).

### Copying a Report for Discord

**Copy** on a system copies that system's report, and **Copy All for Discord** copies every system shown. The report uses BGS-Tally's format, so it reads the same in squadron channels that already use BGS-Tally:

- each system is a coloured `ansi` code block, with the system's name, and a line for each faction with its activity (such as `INF 🅟+12 🅢+3 BVs 1.2M TrdProfit 450K`)
- 🅟 is primary INF and 🅢 is secondary INF. With **Include Secondary INF** unticked, the report has only primary INF, without the symbols (`INF +12`).
- with **Show Detailed INF** ticked, INF is followed by how many mission rewards of each level made it up: `INF 🅟+12 (2⃣ x 1 5⃣ x 2)` is one mission with 2 pluses and two with 5. A negative effect takes one away from its level's count. Manual adjustments have no levels, so they're only in the total.
- large numbers are shortened the way BGS-Tally does (`1.23K`, `1.3M`, `450K`)
- a faction in a war or election has its influence labelled `WarINF` or `ElectionINF`
- for a tick period, the report starts with a heading such as `BGS Activity after Tick: 2026-11-30 16:52:46`

The report covers the commander chosen in the commander picker, or all your commanders combined. Untick **Include in Copy All** on a system to leave it out of **Copy All** while you're on the page. The button shows how many systems it will copy, such as "Copy All for Discord (5 of 6 systems)".

![BGS activity by system](images/bgs-system.png)

With **Show Detailed INF** ticked, the tables show the same figures as the report:

![BGS activity with detailed INF](images/bgs-detailed-inf.png)

### Correcting Activity by Hand

Some activity never reaches the journal, so EDJT can't see it. You can add it by hand. Manual adjustments belong to one tick, so you can only make them while the **Current Tick** or a single earlier tick is chosen in the period menu.

- **The ✎ button** on a faction's row opens **Edit Activity** for that system and faction.
- **Add Activity** opens the same dialog for any system and faction, including ones EDJT didn't see you work for. Type the system (EDJT suggests systems it knows as you type) and the faction (it suggests the factions it saw in that system).

With **All Commanders** chosen, the dialog also asks which commander the activity was for.

The dialog lists every kind of activity in groups (Influence, Combat, Trade, Data, Missions & Rescue, Space Conflict Zones, and Ground Conflict Zones). Each field shows what EDJT tracked, and any manual adjustment already made. **Enter the totals as they should be**, not the difference. EDJT saves the difference from what it tracked as a manual adjustment. Credit amounts can be typed as `1.2M` or `450K`. Influence and profits can be negative; the rest can't. **Reset to Tracked** puts every field back to what EDJT tracked, which removes your adjustments once you save.

![Editing activity](images/bgs-edit-activity.png)

### Tick History and Manual Adjustments

**Tick History** lists every BGS tick EDJT has seen, newest first, in your local time, with how long ago it was and how long that tick lasted (the current tick is **In Progress**). Click a tick's time to copy it as a Discord timestamp (date and time), or click **Show Activity** to show that tick's activity at the top of the page.

**Manual Adjustments** lists every adjustment you've made, with its tick, commander (with All Commanders chosen), system, faction, type, and amount, and when it was last changed. The ✎ button opens the faction's totals for that tick again, and the ✕ button deletes the adjustment (after asking).

![Tick history and manual adjustments](images/bgs-adjustments.png)

---

## Missions

### Overview

The overview shows the missions open right now, and how the missions accepted in a period turned out. The period menu chooses **All Time**, the **Last 24 Hours**, **7 Days**, **30 Days** (the default), **90 Days**, or the **Last Year**.

The tiles show:

- **Open missions,** and how many are ready to turn in (marked **Filled**)
- **Open value:** what the open missions pay, and how much of that comes from wing missions, which can be shared with your wing
- **Next expiry:** when the next open mission expires, such as "in 1h 25m" or "in 3d 6h"
- **Earned:** what completed missions paid in the period, and how many were completed
- **Accepted:** missions accepted in the period, and the success rate
- **Failed / Abandoned:** how many were failed or abandoned, and how many expired

The table below breaks the period's missions down by type (such as Massacre, Mining, Courier, Delivery, Source, Donation, Passenger, Assassination, Salvage & Rescue, Smuggling, and On Foot), with how many were accepted, completed, failed, abandoned, and expired, what they earned, and what was donated.

![Missions](images/missions.png)

### Massacre Stacks

Open massacre missions are grouped into **stacks** by the faction they target. One kill counts for one mission from *every* issuing faction at once, so a stack needs as many kills as its largest faction asks for.

Each stack's card shows:

- the target faction, its type (such as Pirates), the system it's in (click it to copy it), and the commander (with All Commanders chosen)
- the kills made, out of those needed, with a progress bar and how many remain
- **Reward:** what the whole stack pays. With wing missions in the stack, the tile also shows how much can be shared with your wing; click it to copy that amount and how many stations the wing missions came from, such as "286.17M cr (2 stations)", to post for your wing.
- **Per kill** and **Per mission:** the average reward
- **Missions:** how many, how many are complete (ready to hand in at the issuing station), and how many stations they came from. Hover over the station count to see their names.
- **Stack ratio:** total kills asked for across all missions, divided by the kills the stack needs. A higher ratio means each kill pays out more.
- **Next expiry:** when the next mission in the stack expires, such as "in 1h 25m"

The table under the tiles has a row for each issuing faction, with:

- its number of missions (and how many are done)
- its kills, out of those it needs, with a progress bar
- the kills it still needs
- **Difference:** how many fewer kills it needs than the largest faction. That's room to take more missions from that faction without needing more kills.
- its reward, and the stations its missions came from

**Highlighted** factions are present in the system you're in now, which is handy for finding more missions to stack. **Show missions** expands a list of every mission in the stack, with its faction (a wing icon marks a wing mission), station, kills, reward, status, expiry, and when it was accepted. An expiry less than a day away is highlighted.

Not every kill is written to your journal, so the tracked count can lag behind the game until the game marks a mission complete.

**A complete mission stays open past its expiry.** Once the game sends you back to the mission giver, the game keeps the mission for a while after its expiry, for a time it doesn't say. So EDJT keeps it in the stack until you hand it in, or until the game fails it or leaves it out of its mission list when you log in. Its expiry then shows **Expired** (hover over it for the time). The **Next expiry** tiles count only expiries still ahead. The same goes for a filled [cargo mission](#mining--cargo).

**A mission the journal missed** is added from the list of missions the game writes when you log in. Sometimes the game doesn't write that you accepted a mission (a wing massacre taken just before logging out, say), so a stack would come up a mission short. EDJT adds it from that list, and works out its target from a mission taken from the same mission board, until the game says more about it.

![Massacre stacks](images/massacre.png)

### The Live Combat Panel

While you're fighting for a stack, such as during an AFK massacre session, a combat panel appears inside that stack's card. (For any other fight, the [Combat](#combat) page has one.) It's meant to be kept open on your phone while the game runs on your PC. The panel shows when:

- the commander's game is running (their journal is active)
- they're in the stack's target system
- their latest combat session was in that system

While a session is under way, the panel says **In combat**, with where (such as "Resource Extraction Site [High]") and how long the session has run. When you leave the combat zone, it says **Last session** and how long ago it ended.

The badges at the top right show the state of your shields (**Shields up** or **Shields down**), your hardpoints (**Hardpoints deployed** or **Hardpoints retracted**), and your fighter (**Fighter deployed**, **Fighter destroyed**, **Fighter not deployed**, or **No fighter bay**). Hover over a badge to see when it last changed.

The figures underneath are:

- **Kills / hour:** this session's kill rate, counting every kill, as ED AFK Monitor does. When some were of other factions, the note says how many were for the stack, as in "120 kills (118 for the stack)". Hover over it to see the rate for the stack's target faction alone.
- **Scans / hour:** how often pirates scan your cargo. Repeat scans by the same pirate count once.
- **Since last kill:** the time since your last kill of any faction (or since the session started, before the first kill). Hover over it to see the time since your last kill of the stack's target faction.
- **Time to finish:** how long the stack's remaining kills will take at this session's kill rate for the target faction, and the time it'll be done. Kills made by your wingmates aren't in your journal, so the stack may finish sooner. It shows **Done** once every kill is made.
- **Fuel:** your fuel level, in percent and tonnes, and how long it'll last. EDJT works out how fast you're burning fuel from the fuel transfers between your tanks during the session. On the computer running the game, the level comes from the game's live status file, so it's up to the second. Otherwise, the journal reports fuel every few minutes.
- **Hull:** your ship's hull, and your fighter's hull while it's deployed. The game only writes hull damage to the journal as it falls past 80%, 60%, 40%, and 20%, so this is the last level it reported. After repair limpets fix your hull, the hull is unknown until it takes damage again, since limpets don't report how much they repaired.

When something needs your attention, the panel turns amber (a warning) or red (urgent), and adds a line saying what's wrong:

- **Your shields are down** (red)
- **Your hardpoints are retracted, so your ship won't fire back** (amber)
- **Your fighter was destroyed** (red), **has been rebuilt but isn't deployed**, **is docked**, or **No fighter is deployed** (amber)
- **Your ship's hull is down to** or **Your fighter's hull is down to** a level under 40% (amber), or under 20% (red)

The figures themselves turn amber or red when:

- **Since last kill:** there's been no kill for 20 minutes (amber)
- **Fuel:** the tank is under 20% (amber) or under 10% (red)
- **Time to finish:** your fuel will run out before the stack is done (amber, with "fuel runs out first")
- **Hull:** under 40% (amber) or under 20% (red)

The warning levels follow [Pab's AFK Monitor](https://github.com/PsiPab/ED-AFK-Monitor).

#### Starting AFK Monitor

Once AFK Monitor is set up under [Settings → AFK Monitor](#afk-monitor), the **AFK Monitor** button after the badges starts it for that commander's journal. (Until then, it says **Set up…** and links there.) EDJT tells AFK Monitor which journal to watch, so with two game clients running, each commander's monitor watches the right one. The button's light and the word after its name show the state:

- **Start** (light off): none is watching this journal. Click to start one.
- **Starting…** (amber light, blinking): it's just been started.
- **On** (green light): one is watching it, whether EDJT started it or you did yourself (as long as it was given the journal with `-s`). Click for **Stop** and, if EDJT runs it hidden, **Show Console**, which shows its screen as it would appear in a terminal. **Open in New Window** there moves the console to a window of its own (a tab on a phone), to keep beside the game; it carries on with the next one if AFK Monitor is started again.
- **Ended** (amber light): the one EDJT ran hidden stopped by itself. Click for **Show Console** (it may say why) and **Start Again**.

EDJT won't start a second monitor for a journal that already has one.

AFK Monitor stops by itself when the combat panel goes: when you jump out of the stack's system, log in again (the game starts a new journal), or the game closes. This happens whether or not the dashboard is open, and it stops every monitor watching that journal, including one in a window or one you started yourself. If EDJT was killed or crashed while running AFK Monitor hidden, the next time EDJT starts it stops that monitor too, unless its panel is still showing, in which case the button can stop it.

![The live combat panel on a massacre stack](images/combat-panel.png)

### Mining & Cargo

Open mining missions, with what's been delivered and what's in your hold now. Tick **Include Delivery and Source Missions** to include missions that ask you to deliver or find other commodities too.

A mission is **Filled** once everything it asks for has been delivered. The game doesn't send you back to the mission giver as it does for a massacre stack, so the mission just waits until you hand it in at the station you took it from. Until then, EDJT marks it **Filled**, in green, as it does a massacre mission whose kills are done.

The tiles at the top sum up the missions shown, like a [massacre stack's](#massacre-stacks):

- **Reward:** what they all pay. With wing missions among them, the tile also shows how much can be shared with your wing; click it to copy that amount and how many stations the wing missions came from, such as "165.5M cr (2 stations)", to post for your wing.
- **Missions:** how many, how many are filled, and how many stations they came from. Hover over the station count to see their names.
- **Ready to Hand In:** what the filled missions pay
- **Delivered:** the tonnes delivered, with a progress bar, out of the tonnes needed. Hover over it to see how much is still to mine: what's left to deliver, minus what's in your hold.
- **Per Tonne:** the reward for each tonne needed, for comparing stacks
- **Trips Left:** about how many deliveries are left in the ship you're flying, from what's left to deliver and the ship's cargo capacity. With **All Commanders** chosen and missions from more than one commander shown, it asks you to choose a commander.
- **Next Expiry:** when the next mission expires, such as "in 1h 25m"

![Mining and delivery missions](images/cargo-missions.png)

The first table has a row for each commodity (and commander), with:

- how many missions need it, and how many of them are filled, such as "3 (1 filled)"
- how much has been **Delivered**, out of what's needed, with a progress bar
- how much **Remains** to be delivered
- how much is **In Hold** right now
- how much is **Still Needed**: what remains, minus what's in your hold. It shows **In Hold** when your hold already has everything that's left, and **Filled** once every mission for the commodity is filled.
- where to **Deliver To**: each station that still needs the commodity, with the tonnes left to deliver there, soonest expiring first. A station leaves the list once its missions are filled. Your hold is counted toward the stations from the top down, so a station it already covers is faded and ticked (✓): just fly it there. Hover over a station to see its system and how much of it comes from your hold. That's EDJT's guess, since cargo isn't tied to a mission until you deliver it.
- what the missions pay

Commodities with every mission filled go to the bottom of the table, faded. When your cargo had to be worked out from journal events (see [Inventory](#inventory)), the hold and still-needed amounts are marked with ≈.

Under it, click **Show *n* missions** for the **Missions** table (it stays open until you close it). It lists each mission with its type, commodity, progress, faction (a wing icon marks a wing mission), where to deliver it, reward, status, and expiry. Tick **Hide Filled Missions** to list only the ones with more to deliver. The status is **Active** (blue) while there's more to deliver, then **Filled** (green) until it's handed in, whether everything's been delivered or the game has sent you back to the mission giver. As in a massacre stack, an expiry less than a day away is highlighted, and a filled mission stays open past its expiry (shown as **Expired**) until you hand it in or the game drops it.

### Mission History

Every mission your commanders have accepted, newest first. Filter by:

- **Search:** mission, faction, or system
- **Period**
- **Outcome:** **Open**, **Completed**, **Failed**, **Abandoned**, or **Expired**
- **Type:** Massacre, Mining, Courier, and so on

The tiles sum up the missions that match:

- **Missions:** how many, how many were completed, and how many are still open
- **Total earned,** and what was donated
- **Average payout,** and how long missions took to complete on average
- **Success rate:** completed missions, out of those that have ended
- **Best payout:** the single best-paying mission
- **Best day:** the day you earned the most from missions
- **Top faction:** the faction you completed the most missions for
- **Influence earned,** how many factions it went to, and the kills, cargo, and passengers the missions involved

The table lists each mission with when it was accepted, its type, its title (a wing icon marks a wing mission; hover over the title to see the game's internal name for the mission), faction, where it was from and to, its objective (such as "Kill 24 Pirates of Robot Mafia" or "300 t Gold"), the influence it gave, its reward (or the amount donated), its outcome, and when it ended or expires.

![Mission history](images/missions-history.png)

---

## Hauling

The Hauling page tracks hauling projects: loads carried again and again to or from one place, such as a colonisation build, a Booze Cruise, a community goal, or filling a carrier's trade orders. EDJT finds most projects by itself, from your journals, while you're still hauling. You can also make your own from a start and end time, and fix any EDJT got wrong. A project can run across several days and logins.

### How Projects Are Found

Every time cargo goes onto or off your ship at a market, EDJT records it. That covers buying and selling, delivering to a construction site, and moving cargo between your ship and a carrier. Then:

- **A load** is what you picked up or dropped off at one docking: at least a quarter of your ship's cargo space, and at least 16 t. Smaller trades (gifts, top-ups) don't count.
- **A trip** joins a load you picked up to where you dropped it off, within a few hours. A drop-off with no pickup EDJT saw (cargo you mined, or bought long before) is still a trip. A pickup that's never dropped off anywhere isn't.
- **A project** is three or more trips with one end in common: wine bought at one station and sold to many carriers, or a construction site filled from several carriers. Each trip belongs to one project only. When a trip could belong to either end, it goes to the end with more trips around then (a construction site always wins).
- **A project ends** once nothing has happened at its place for 2 days, so it carries on across sessions on the next day or the one after. There are three exceptions, grouped by what they're for instead: Booze Cruise prep (by the cruise), community goals (by the goal), and your own projects (by their times).

These are never hauling, so they're never part of a project:

- **Limpets.**
- **Tritium put in a carrier's fuel tank.** The [Depots](#depots) page has it.
- **Cargo handed in for a mission,** such as mining or delivery missions. The [Missions](#missions) page has it.
- **Cargo given to an engineer** to unlock them.
- **Cargo taken off a carrier and put back on the same carrier.**
- **Cargo picked up and never delivered,** such as tritium kept in the hold to top up a carrier's tank later.

In the 2025 colonisation beta, the journal didn't record deliveries to construction sites. For those, the hold emptying while docked at the site counts as the delivery, of whatever was loaded for it.

### Kinds of Projects

Projects are named by what they are:

- **Colonization Build *Station* - *System*:** deliveries to a construction site, with how far along the build is and the materials still needed (as of the last time a commander docked there). In the 2025 beta, the colonisation ship had no station name, so those builds are called "System Colonisation Ship"; rename them with **Edit** if you like.
- **Colonization Build *Station* - *System* (Loading):** a carrier filled shortly before it supplied a build. Filled in stretches days apart, it's a project for each stretch; the build links to each of them (**Show Carrier Loading**), and each to the build (**Show Build**).
- **Booze Cruise - *Month Year*:** wine bought from carriers and sold at a station (Rackham's Peak). If you rode a cruise without unloading wine, there's no project for it, but EDJT still knows when it was: a commander arriving in N0, N1, or N2 aboard a carrier. Riding someone else's carrier there counts even once, so you don't need a carrier of your own. Your own carriers count when several arrive within a few days (the fleet arriving), since carriers are also moved there between cruises.
- **Booze Cruise Prep - *Month Year*:** wine bought at a station and sold to carriers, and wine or tritium carried to or from carriers in a system where the fleet is loaded with wine (Gali, or Col 285 Sector YF-D c13-18 since 2026). Your own carriers are part of the prep when at least two other carriers are being loaded before the same cruise; filling only your own carriers isn't prep, and neither is tritium taken to a carrier anywhere else. All the prep before one cruise is one project, however many stations and carriers it used and however long it paused, named for that cruise (or for one it was hauled during). Its card says when that cruise began, and it links to the cruise's project (**Show Cruise**), if there is one. Prep with no cruise after it yet is named for the month it started, and ends after a 2-day pause like any project.
- **Community Goal: *Title*:** cargo taken to a community goal's station while the goal ran, however spread out, if one of your commanders contributed to it. Even one trip makes a project, since the journal names the goal. That includes extra cargo sold there while the goal was on (for its better prices), so the tonnes hauled can be far more than the goal credits you with. Its card shows the goal's own figures beside what was hauled: the tier reached, when the goal ends, and each commander's contribution and top percentage (as of the journal's last report). It's current until the goal ends.
- **Trade Orders: *Cargo* to *Carrier*** (selling to a carrier's buy orders), **Loading: *Cargo* to *Carrier*** (moving cargo onto a carrier), and **Buying** or **Unloading *Cargo* from *Carrier***.
- ***Cargo* from** or **to *Station* - *System*** for everything else.

### Several Commanders

Projects are grouped by place, not by commander:

- **Commanders hauling to or from the same place at the same time share one project,** with each commander's trips and tonnes in its **Commanders** table. A project carries on while any of them keeps hauling there.
- **Commanders hauling for different places are separate projects,** shown side by side under Current Projects.
- **Booze Cruise prep and community goals** take every commander's hauling for that cruise or goal.
- **The commander picker** at the top of the page shows the projects that commander took part in, with the whole project's totals.

Your own projects work differently: see [Your Own Projects](#your-own-projects).

### While a Project Is Going On

EDJT works projects out from what the journals say so far, so a project shows up under Current Projects once it has three trips, and keeps growing as you haul. Along the way:

- **EDJT's title can change.** A prep starts out named for what's carried and where ("Tritium from Kawasaki Horizons"), and becomes "Booze Cruise Prep" once several carriers have been loaded. A carrier's loading becomes "Colonization Build … (Loading)" once the build starts. The end the trips have in common can also turn out to be the other one ("Trade Orders: Tritium to *Carrier*" becoming "Tritium from *Station*").
- **Your changes stay with it.** A title you gave a project is never changed by EDJT, and neither is marking it finished or hidden. They stay with the project even when more hauling changes how EDJT sees it: EDJT finds it again by the trips it had when you made the change. If it splits in two, your change goes with the part that has most of those trips.
- **Finished and complete aren't the same.** *Complete* is the game's: a build that's done, or a community goal that's over. A complete project leaves Current Projects by itself. *Finished* is yours: **Mark Finished** takes a project off Current Projects when you're done with it, whatever the game says.
- **Only you hide projects.** EDJT never hides one by itself; it just doesn't list what it doesn't think is a project. (Changing a found project's times hides it, as your own project replaces it.)

### Current Projects

Projects going on now, each as a card:

- **Title,** its kind, where it's picked up or dropped off, the commanders, and when it started and last had a trip, with links to related projects (a build and its loading, a cruise and its prep)
- **Build progress** for a colonisation build: how complete it is and the tonnes still needed, with the materials (open while the build is current)
- **The goal** for a community goal: the tier reached, when it ends, and each commander's contribution
- **What's left on the orders** for trade orders (selling to a carrier's buy orders, or buying from its sell orders): how much the carrier still wanted (or had for sale), at what price, and a bar for how much of it you hauled. It's as of the last time one of your commanders opened the carrier's market, so it works for anyone's carrier; what other players hauled since isn't known until a market is opened there again. An order the market no longer lists shows as filled or closed.
- **Trips,** **Hauled** (tonnes, and per trip), **Time Hauling** (trips less than an hour apart count as one stretch), and **Rate** (tonnes per hour)
- **Spent,** **Earned,** and **Profit,** where cargo was bought or sold
- **Carried** (by commodity), **Places** (every station and carrier picked up from or dropped off at, with what was picked up or dropped off there, its trips and tonnes, and how many stations and carriers there were; hover over the commodities to see each one's tonnes), and **Commanders**
- **Show trips:** every trip, with when it was picked up, from where, to where, and what was carried

A project EDJT found stays here while it could still go on: until two days after its last trip (a community goal until it ends), unless it's complete or you mark it finished. Your own projects stay here until their end time.

Each card has buttons:

- **Edit:** give the project your own title (leave it empty to go back to EDJT's), or change its times (see [Your Own Projects](#your-own-projects)).
- **Mark Finished** (on a current project): takes it off Current Projects. **Reopen** puts it back.
- **Hide:** for something that isn't a project. **Show Hidden** in History shows hidden projects again, with **Unhide**.

![A colonisation build under Current Projects](images/hauling.png)

### Your Own Projects

**New Project** makes a project of your own. Give it a title, a commander (or **All Commanders**), a start, and an end (leave the end empty while it's still going). Everything that commander hauled in that time, wherever it went, belongs to your project, and isn't part of any project EDJT finds by itself. Your projects have **Edit** and **Delete** buttons; deleting one gives its hauling back to the projects EDJT finds.

**Editing a found project's start, end, or commander** makes it one of your own, with everything hauled in those times, and hides the one EDJT found. That's how to fix one EDJT got wrong:

- **Split it:** shorten it to the first part. EDJT finds the rest as a project of its own, if it has three trips or more; or make it a New Project.
- **Join two:** stretch one to cover both.
- **Split a shared project by commander:** change its commander to one of them. The others' trips then make a project of their own, if there are three or more.

Editing starts from the project's first trip to just after its last, and from the commander who hauled it (or All Commanders, when several did).

A few things to know:

- **Your projects come first.** Hauling in their time isn't part of any project EDJT finds, including Booze Cruise prep and community goals.
- **All Commanders takes everything.** A project for All Commanders takes every commander's hauling in its time, even hauling one of them did for something else at the same time. When your commanders were on different projects, make one project per commander instead.
- **Overlapping projects of your own:** where two of them cover the same commander and time, the hauling goes to the one you made first.

### History

Every project, newest first, with its kind, commanders, when it started, its last trip, trips, tonnes hauled, and profit. Click a project to show its card below the list. Click it again to close it.

Narrow the list with:

- **Search:** the project's title (yours or EDJT's), the stations and carriers in it, their systems, what was carried, or its community goal
- **Period:** projects hauled in at any point during it
- **Kind:** Colonization, Booze Cruise, Community Goal, and so on

![Hauling history](images/hauling-history.png)

![A project opened from History](images/hauling-project.png)

Your projects, titles, and finished and hidden projects are kept when stats are rebuilt. A database reset deletes them.

---

## Combat

Kills, combat sessions, deaths, and interdictions from every journal.

A **session** starts when you drop into a combat zone, a resource extraction site, a nav beacon, or a ring (or when you make your first kill elsewhere), and ends when you leave it: by entering supercruise, jumping, docking, dying, quitting, or the game closing.

- **Going back to a zone:** the game often doesn't log a drop when you return to a zone, for example by dropping out at the planet it's at. So EDJT remembers where each zone was until you leave the system. Leave for supercruise and come back within 10 minutes, and it's the same session. Come back later, or after repairing at your carrier or dying, or log in there, and a new session starts in the zone.
- **Only fights are kept:** a session needs a kill, a death, an attack on your ship, hull damage, or a Thargoid shutdown. A visit where nothing happened isn't listed.

### The Current Fight

While you're fighting, with or without a mission, the page starts with the session under way, in the same style as the [live combat panel](#the-live-combat-panel) on a massacre stack, with the same badges, figures, and warnings. The differences are:

- **Earned** takes the place of **Time to finish**: the bounties and combat bonds from this session's kills, at face value, and how much that is an hour. Hover over it to see the two apart.
- Hovering over **Kills / hour** lists your kills by faction.
- There's no **AFK Monitor** button, as that goes with a massacre stack.

In a conflict zone, a resource extraction site, or a compromised nav beacon, it appears as soon as you arrive. Anywhere else, such as a nav beacon or a ring, it appears at your first kill, since you may only be there to scan or mine. It goes when you leave.

Unlike the sessions listed below it, the panel starts from zero whenever you drop in again, even if you were only gone for a few minutes. If you return to a zone and the game doesn't log the drop, the panel appears at your next kill.

![The live combat panel on the Combat page](images/combat-current.png)

### Combat History

The filter bar searches sessions, kills, and deaths, and chooses the period for the whole page. The tiles sum up:

- **Kills:** how many, split into bounty kills and combat bond kills
- **Earned:** the face value of the bounties and bonds. Handing them in often pays a bonus on top.
- **Time in combat,** and the number of sessions
- **Kills per hour** across every session, and your best session (from sessions of 15 minutes or more)
- **Deaths,** and kills per death
- **Vouchers lost:** bounties and combat bonds you hadn't handed in when you died. Thargoid bonds aren't lost on death, so they aren't counted.
- **Interdicted:** how many times you were interdicted, and how many times you escaped or submitted. Hover over it to see how many times you lost the fight to escape, and how many interdictions were by other commanders.

![Combat](images/combat.png)

**Kills Over Time** charts kills, and the credits earned from them, split into bounties and combat bonds. Each bar is a day, a week, or a month, depending on how long the chosen period is (up to 92 days by day, up to 2 years by week, and longer by month). Hover over a bar to see its figures. Click a bar to see only its time on the whole page: a month or a week opens out into its days, and the filter bar shows the bar's time in place of the period. Its **×** goes back to the period you had chosen.

**When You Fight** is a grid of your kills by day of the week and hour of the day, in your time zone. The stronger a square's colour, the more kills it had. Hover over a square to see its kills and their share of the total.

![When you fight and sessions](images/combat-heatmap.png)

**Sessions** plots each session's length against its kill rate, one dot per session of 5 minutes or more with at least one kill. The dots are coloured by ship, for your three most-used ships (the rest are "Other ships"). Hover over a dot to see the session.

Below the chart, filter the sessions by place (**AX Conflict Zones**, **Conflict Zones**, **Power Conflict Zones**, **Resource Extraction Sites**, **Nav Beacons**, **Compromised Nav Beacons**, or **Planetary Rings**), by system, and by ship. The table lists each session with:

- when it started, and the commander (with All Commanders chosen)
- where it was: the kind of zone and its intensity, and the planet or other body it was at
- the ship, how long the session lasted, its kills, its kills per hour (for sessions of 5 minutes or more), and what it earned
- how many times your shields went down, the lowest your hull got, and how many fighters you lost
- **Shutdowns:** how many times a Thargoid shut your ship down
- **Wing:** how many commanders were in your wing. Hover over it to see their names.
- how it ended (**Under way** for the session in progress)

![Sessions](images/combat-sessions.png)

Click a session's start time to see only that session on the whole page: the tiles, charts, kills, and deaths are all narrowed to its commander and its exact time. The filter bar shows which session it is. Click its **×** to go back to the period you had chosen.

![One session](images/combat-session.png)

**Kills** lists every kill with its time, commander, kind (**Bounty**, **Combat Bond**, or **Capital Ship** bond), the victim, its faction, the reward, your ship, and where it was. The victim is the ship you destroyed, with the pilot's name and rank underneath when you'd scanned them. Filter the kills by kind, victim, faction, and your ship.

Thargoid kills are named by variant, such as **Cyclops Interceptor** or **Hydra Interceptor**. The journal logs a Thargoid bond without the ship, but each variant pays a fixed amount, so EDJT works it out from the reward. A reward that doesn't match a known variant shows as **Thargoid (unidentified)**.

Filter the kills by kind, victim, faction, and your ship.

![Kills](images/combat-kills.png)

**Deaths** starts with a button for each cause of death, with how many deaths and the vouchers lost to them. Click a cause to list only those deaths, and click it again to list them all. The causes are:

- **Commander:** killed by another player
- **Thargoid**
- **Station defences:** shot down by a station, carrier, megaship, or settlement
- **NPC ship**
- **On foot:** killed by an NPC soldier
- **Self-destruct:** you self-destructed. The game also logs other commanders self-destructing nearby, but only yours ends in your death about 30 seconds later, so only that one counts.
- **Overheated:** heat damage just before the death
- **No killer logged:** a crash, the environment, or something else the journal doesn't name

Filter the deaths by cause, killer, system, and your ship. The table lists each death with its time, commander, cause, killer (with their rank, and how many others took part), the killer's ship, your ship, the system, and the vouchers lost.

![Deaths](images/combat-deaths.png)

**Victims** breaks your kills down three ways, with the kills and credits for each:

- **Victim:** what you destroyed, ships from bounties and Thargoids from their bonds together
- **Pilot rank:** bounty kills by the pilot's rank, known only when you'd fully scanned the pilot first
- **Faction:** every kill, by the victim's faction

The menus beside **Victim** and **Faction** narrow each of those tables to **Bounties** or **Combat bonds**. Click a victim or faction to list its kills in **Kills** above. Hover over a bar to see its share of the kills.

![Victims](images/combat-victims.png)

---

## Mining

Everything you've refined from asteroids and planet surfaces, from every journal. The journal doesn't say how a tonne was mined, so EDJT works it out from what happens around it:

- **Core:** fragments of a rock you cracked. A rock's material is the motherlode your prospector found before you cracked it. If you didn't prospect it, it's whatever you refined most after the crack. Its fragments count as core until you crack the next rock, leave the ring, or mine something else. Mining something else means refining a material the rock didn't have, prospecting another rock once its fragments have stopped for 2 minutes, or refining anything else after 5 minutes without its material. A late fragment with nothing in between still counts. Other materials the rock had count as core too.
- **Laser:** every other tonne from asteroids. Mining lasers, the Type-11 Prospector's repeater, and subsurface deposits all look the same in the journal.
- **Surface:** tonnes refined while driving the Rhino SRV.

A **session** starts when you drop into a ring (or log in at one, or start mining elsewhere) and ends when you leave: by entering supercruise, jumping, docking, dying, quitting, or the game closing. Driving the Rhino is a session of its own, from launching it until it docks or is lost.

- **Moving within a ring:** drop back into the same ring within 10 minutes and it's the same session.
- **Unloading the Rhino:** launch it again on the same body within 10 minutes of docking it and it's the same session.
- **Two Rhinos:** with more than one out on the same body, walking between them, it's one session until the last of them docks. They're numbered in launch order (the game doesn't name them): the cargo tile is for the one you're driving, or drove last, as Rhino #1 or #2, with the other's cargo on a line below, and the hull, fuel, and full-hold warnings name it too. A Rhino keeps its number while it's out; a launch takes the lowest number free. A relog with two out sometimes sends one back to the ship, its cargo lost, and the journal doesn't say, so after a relog the other Rhino shows with a "?" until you get into it again. One that went (or that you left out when you flew off) counts its cargo as lost (left behind) the next time it launches, as it comes out of the ship empty.
- **Relogging:** log back in, in the same ring or the Rhino (or on foot by it, then get back in), within 10 minutes of quitting (or of your last mining before the game closed) and it's the same session. The time you were out counts like any other quiet stretch (see Time away).
- **Only mining is kept:** a ring visit without prospecting, cracking, or refining isn't listed, and isn't shown as the current session while you're there. The Rhino only mines, so its session shows from the moment you launch it (its fuel and hull matter while you place rigs), but a drive where nothing is refined isn't listed once it's over.
- **Time away:** a quiet stretch without mining activity (prospecting, cracking, refining, or launching a prospector or collector) counts as session time for up to 30 minutes. Anything beyond that counts as away: it's left out of the session's time and rates, and the core cycle it falls in isn't counted. So a 2-hour break adds 30 minutes, not 2 hours, and the panel's clock stops after 30 quiet minutes. What you mined before and after still counts. The journal can't tell searching for a core by eye, placing rigs, or driving with a full hold from being away from the keyboard, so 30 minutes covers real play without counting long breaks.

Only what you refine yourself counts. Cargo bought (from a carrier, say) and handed in for a mining mission isn't mining; the missions themselves are under [Missions → Mining & Cargo](#mining--cargo).

### Current Session

While you're mining (or from launching the Rhino), the page starts with the session under way, in the same style as the [live combat panel](#the-live-combat-panel). When you leave the ring, dock the Rhino, or quit to the menu, the panel shows the session as **Paused** for the 10 minutes in which it can still carry on, with how long is left. Once it's over, the panel goes and the session is the first row of [Sessions](#sessions). The panel shows:

- **Tonnes / hour,** with the session's tonnes split into core and laser
- **Cores:** how many you've cracked, their average yield, and how often you crack one
- **This rock:** the tonnes of the rock you're collecting so far, and how long since you cracked it
- **Core cycle:** this session's median against your usual (see [Cores](#cores))
- **Cargo hold:** how full it is, and how long until it's full at this session's rate
- **Limpets:** how many are left, and how long they last at this session's use

Without a cracked core, the core figures are replaced by how many rocks you've prospected, your top material, and collectors launched. In the Rhino, the panel shows your top material, how long you've been driving, the Rhino's own cargo (out of its 72 t), and its fuel (out of about 0.6 t, what a full tank reads, though the game lists 0.8 t). The fuel comes live from the game's Status.json, so it only shows while EDJT is running; the journal doesn't record it. After a couple of minutes of driving, it also says roughly how long the fuel lasts at how fast you've used it over the last 5 minutes: it drops while you drive and climbs while you're parked placing rigs, and starts over when you refuel. After 10 minutes without mining activity, a badge says how long it's been ("Quiet 14m"), turning orange with a countdown 5 minutes before the 30-minute limit ("Quiet 27m · away in 3m") and then saying how long you've been away (not counted in the session's time); it goes as soon as you mine again. The other badges show the core you're collecting, from the crack until its fragments stop counting, and your last prospector report (hover over it to see every material and its share). While you collect a core, the report that found it moves into the core badge (hover over it for its content and materials), and the next report shows as you look for another rock.

The panel warns you, in orange or red, when your cargo hold or the Rhino's is full (nothing more will refine), you're running out of limpets, or the Rhino is low on fuel or its hull is below 20%. The game only logs the Rhino's hull in steps of about 20% as it drops, not as it changes, so it's a warning rather than a figure.

![The live mining panel while collecting a core](images/mining-panel.png)

### Overview

The filter bar searches sessions and cores, and chooses the period for the whole page. The tiles sum up:

- **Tonnes Mined,** split into core, laser, and surface. Hover over each to see what counts.
- **Mining Profits:** the game's own Mining_Profits statistic. Individual sales don't say whether cargo was mined, so this is the only reliable figure. The game writes its statistics when you log in, so for a period it's what was added between the last login before the period and the last one in it.
- **Cores Cracked,** and how many you prospected first
- **Average Core:** the tonnes of each core's own material, and how long its fragments take to come in
- **Best Core:** your biggest yield, its material, and when
- **Sessions,** and your time mining
- **Median Core Cycle:** the median time from one core to the next (see [Cores](#cores))
- **Lost:** mined cargo you never sold: destroyed with your ship or SRV, ejected (including cargo dropped for a pirate), or left behind in a Rhino that never docked (counted when it next launches, empty). Only the mined tonnes aboard count, not cargo of the same kind you bought. Each Rhino's hold counts on its own, and being killed in the Rhino loses only its hold: you rejoin at your ship with the ship's cargo still aboard. Hover over it to see the latest losses.

**Tonnes Over Time** charts the tonnes refined, by method. Each bar is a day, a week, or a month, depending on how long the chosen period is. Click a bar to see only its time on the whole page; the filter bar shows it in place of the period, and its **×** goes back to the period you chose.

![Mining overview and tonnes over time](images/mining.png)

### Sessions

Filter the sessions by system, ring, ship, method, and material. The table lists each session with:

- when it started, and the commander (with All Commanders chosen)
- where it was: the ring, or the body you drove the Rhino on. Click it to copy the system's name.
- the ship, how long the session lasted (leaving out time away), its tonnes (hover over them for the top material), and tonnes per hour (for sessions of 5 minutes or more). A **Lost** badge marks a session whose cargo was lost.
- **Cores,** and the session's median **Core cycle**
- **Method:** a badge for each way you mined (hover over one for its tonnes)
- **Mined:** the top three commodities, most first (hover over the rest for every one)
- **Limpets:** prospectors and collectors launched
- how it ended (**Under way** for the session in progress)

Click a core mining session's start time to see its details in [Cores](#cores). Its **×** goes back to every core.

![Mining sessions](images/mining-sessions.png)

### Cores

Every rock you cracked. Filter them by material and ring. The **Core Cycle** cards are about finding and cracking cores:

- **Median Cycle:** from the last rock's last fragment (or dropping into the ring) until the next crack. Beside it is the time the slowest quarter took longer than. Medians are used so a few long searches (or a break) don't stretch the figures.
- **Finding:** from the start of the cycle until a prospector found the motherlode
- **Cracking:** from that prospector report to the crack, which is placing the charges and detonating them
- **Prospectors:** prospector reports per core. Rocks you rule out by eye or with the pulse wave analyser aren't in the journal.
- **First in a Ring:** the first core after dropping into a ring, which includes finding a good spot, against later ones

A core cracked first after logging in inside the ring has no known start, so it isn't counted in these.

The **Core Yield** cards show the average and best yield, how long the fragments take to come in, collectors per core, and the other materials the rocks gave. **Yield by Core Material** charts the average and best yield of each material; hover over one to see how many cores it covers.

The table lists each core with when you cracked it, its ring, its material and content level, its yield and other materials, its core cycle (hover over it to see finding and cracking), how long collecting took, and the collectors launched.

![Cores](images/mining-cores.png)

### Commodities

Tonnes of each commodity, by method: a chart of the twelve you mined most, and a table of them all with the sessions you mined each in and when you last did. Choose a method to see only that.

![Commodities](images/mining-commodities.png)

## Chat

Every chat message your commanders have received or sent, on every channel. Chat recording can be turned off under [Settings → Database](#database); the Chat page then leaves the sidebar.

The buttons at the top show or hide each kind of message, with how many there are of each:

- **Players:** messages from other commanders
- **Sent:** your own messages, shown as "You → recipient"
- **NPCs:** messages from NPC ships and stations. These are hidden until you turn them on.
- **System:** messages from the game itself

The filter bar searches messages and sender names, chooses the period, and chooses a channel (such as Local, System, Wing, Squadron, Squad Leaders, Direct, or NPC), with how many messages each has. Click a sender's name to show only their messages. The **From** label above the table shows who you're filtering by, and its **×** clears it.

![Chat](images/chat.png)

---

## Settings

### Password

Other devices (a phone, or another computer) need this password to use the dashboard. On the computer running EDJT, it's never asked. **Until you set a password, other devices can't use EDJT at all.** The badge at the top right of the section says **Password Set** or **Password Not Set**.

- **Set Password** or **Change Password:** the password needs at least 8 characters. Changing it logs every other device out.
- **Remove Password:** turns off access from other devices again (after asking).
- **Log Out** (on other devices): ends this device's login.

The password can only be set, changed, or removed on the computer running EDJT, or over HTTPS (see [Using EDJT from Your Phone or Another Computer](#using-edjt-from-your-phone-or-another-computer)). On another device over plain HTTP, this section only offers **Log Out**. Over HTTPS from another device, changing or removing the password also asks for the current one.

### Updates

EDJT checks GitHub once an hour for a new release. When there's one, a banner appears at the top of every page, and this section shows a **Download** button and an **Update Available** badge. The section lists:

- **This Version:** the version you're running
- **Latest Release:** the newest release on GitHub, and whether you're up to date
- **Last Checked:** when EDJT last asked GitHub

**Check Now** asks GitHub straight away, instead of waiting for the next hourly check. If GitHub can't be reached, it says why. EDJT never downloads or installs anything itself; see [Getting Started](#getting-started) for how to update.

Untick **Automatically Check For Updates** to stop the hourly checks. **Check Now** still works then, since you've asked for it. Nothing is sent to GitHub besides the request itself.

![Settings](images/settings.png)

### Reporting

EDJT can send what you do in the game to the community's data networks, so you don't need another tool, such as EDMC, running for them:

- **EDDN** (the Elite Dangerous Data Network) shares systems, bodies, stations, and markets with Spansh, Inara, EDSM, and other sites. Nothing about you is sent besides your commander name, which EDDN hides.
- **Inara** keeps your Inara commander profile up to date: your travel log, ships, materials, ranks, missions, community goals, and more. It needs your Inara API key (on Inara: *Settings* → *API key*).
- **EDSM** keeps your EDSM flight log and commander profile up to date, and credits your discoveries to you. It needs your EDSM commander name and API key (on EDSM: *My API Key*).

**Don't turn a service on here if another tool (EDMC, EDDiscovery, or EDDI) already sends to it for that commander.** Otherwise everything is sent twice.

The table has a row for each commander and a column for each service:

- **The On/Off box** turns the service on or off for that commander. Every service starts off, and nothing from before you turn it on is ever sent.
- **Add Key** (or **Add Name** for EDSM's commander name) opens the fields the service needs. You have to add them before you can turn the service on. Once added, the link reads **Key Set**. Click it to replace the key, change the name, or **Remove Key**.
- **Stopped** shows when a service has stopped sending, such as when it refused the API key. Hover over it to see why. Entering the key again starts it again.
- **Paused** shows what's paused for the commander. Click it to open the same pause and resume controls as the commander's card (see [Commander Details](#commander-details)).

Turning services on and entering API keys only works on the computer running EDJT, or over HTTPS. Pausing works from any device. API keys are stored encrypted, and they're never shown again after you save them.

How sending works:

- **Pausing:** use the **Reporting** button on a commander's card (while they're playing), or the **Paused** column here (any time). You can pause exploration data, market data, everything else, or everything at once. Paused exploration data and everything else is held until you resume, and then you choose whether to send it or discard it. Paused market data is dropped, since it would be stale.
- **Catching up:** journal entries written while EDJT wasn't running (or read more than 10 minutes after they were written) aren't sent straight away. Waiting on the main menu doesn't count: EDJT only reads a journal once you load in, so its menu entries count from then. A banner asks whether to **Send All** or **Discard** them, or **Choose…** what to send: a grid of the commander's services by exploration data and everything else, all ticked to start with. **Send Selected** sends the ticked ones and discards the rest. New events keep being sent meanwhile. Market data from then is always dropped, and Inara leaves out older updates that newer data has already replaced (materials, cargo, ships, location, and so on).
- **What's never sent:** nothing from the game's beta or the Legacy client is sent, and nothing is sent while you're crewing on another commander's ship.

![Reporting](images/settings-reporting.png)

![A catch-up waiting, with Choose… open](images/reporting-catch-up.png)

The main [README](../../README.md#how-it-works) lists exactly what's sent to each service.

### Frontier API

Frontier's Companion API (CAPI) has information the journal doesn't, such as exactly what's in a fleet carrier's cargo hold. EDJT can log in to it for each commander. It's off until you log in. So far, the [Carriers](#carriers) page uses it: what's left on [Trade Orders](#trade-orders), and your own carrier's [Cargo](#cargo). Nothing else on the dashboard changes with it on or off, and the **API Explorer** at the bottom of the section shows what it gives.

The table has a row for each commander:

- **Status:**
  - **Not Logged In**
  - **Logged In:** not yet checked with Frontier since EDJT started.
  - **Connected:** with what EDJT last asked and when.
  - **Off:** logged in, but polling is turned off.
  - **Login Needed:** the login has ended. The reason is shown underneath.
  - **Frontier API Not Answering** or **Frontier API Under Maintenance**
  - **Frontier API Refused:** Frontier turned the request away with the login still working. **Log In Again** shows, as a new login may fix it.
  - **Waiting for the Game:** an Epic account. Frontier only answers for one while the game is running on it, and for about an hour after, so EDJT stops asking until that commander plays again. Logging in again doesn't help.
- **Login:** the kind of account (Frontier, Steam, Epic, Xbox, or PlayStation), and when the login expires.
- **Polling:** whether EDJT uses Frontier API for the commander. Logging in turns it on.
- **Log In**, **Log In Again** (once the login has ended, within 3 days of it ending, or when Frontier refused it), and **Log Out**.

![Frontier API](images/settings-frontier-api.png)

To log in:

1. Click **Log In**. Frontier's login page opens in a new tab.
2. Log in with that commander's Frontier account, and approve ED Journal Tool.
3. Frontier sends the tab to ED Journal Tool's login page on GitHub (`agoknee.github.io`), which passes it straight back to EDJT, and the login finishes by itself. You can close that tab. From another device over HTTPS, the page first asks you to confirm the address it's sending you to is your own EDJT: only continue if it is.
4. If the tab doesn't come back to EDJT, copy the whole address it ends on from the address bar, paste it into **Address After Approving**, and click **Finish Login**.

Finish logging in within 10 minutes. A login only counts for the commander whose account it is. EDJT checks it against the Frontier ID in the commander's journals, so a commander whose journals don't have one says **No Frontier ID in the journals** instead of offering **Log In**.

Frontier ends a login after 25 days, or when you log in with EDJT somewhere else (on another computer, say). A banner reminds you 3 days before it ends, and another says when it has expired (see [Banners](#banners)). **Log Out** makes EDJT forget the login. Frontier still lists ED Journal Tool as approved for your account until you remove it on Frontier's site.

EDJT keeps only your Frontier account number and the kind of account, never your name or email address. The login itself is stored encrypted, like the reporting services' API keys.

Logging in, logging out, and turning polling on or off only work on the computer running EDJT, or over HTTPS. The API Explorer works from any device.

**API Explorer** (click it to expand it) sends a request to Frontier API and shows exactly what comes back, headers included:

- Pick a commander and an endpoint: `/profile`, `/market`, `/shipyard`, `/fleetcarrier`, `/squadron`, `/communitygoals`, `/journal`, or `/decode`. For `/journal`, pick a **Day**, or leave it empty for today. `/decode` shows what Frontier's login server says about the login, showing values only for fields known to be safe. Everything else, such as your name, email address, and your Steam or Epic login, says *removed by EDJT*.
- Each endpoint can be asked once a minute for each commander, as Frontier asks. The button counts down until it can be asked again.
- The responses (the last 30 for each commander) are listed below, until EDJT restarts. Click one to show it. Bodies are kept for the newest responses, up to 20 MB in all; an older one still shows its status and headers, and says its body is no longer kept. The copy button (two squares) at the top right of the response copies what came back.

### AFK Monitor

Sets up the button on the [live combat panel](#starting-afk-monitor) that starts [Pab's AFK Monitor](https://github.com/PsiPab/ED-AFK-Monitor) for a commander's journal. AFK Monitor itself is a separate download (its standalone EXE, or its Python version).

- **Run In:** the folder AFK Monitor is in. **Browse…** opens a picker for the folders on the computer running EDJT, or type or paste the path.
- **Command:** the program, such as `afk_monitor.exe` (or `py afk_monitor.py` for the Python version), and any options of your own after it, such as `-p` and a profile name. **Browse…** picks the program, and fills in **Run In** too if it's empty. Leave out `-j`, `-s`, and `-f`: EDJT adds the journal itself (`-j` with its folder and `-s` with the file). Clear the command to stop offering AFK Monitor.
- **Window Mode** (Windows only): on, AFK Monitor opens in a terminal window of its own on the PC running EDJT, just as if you'd started it, and it keeps running if EDJT stops. Off (the default), it runs hidden, and the combat panel's **Show Console** shows its screen on any device. A hidden monitor stops when EDJT does. Either way, it stops when its [combat panel](#starting-afk-monitor) goes.

This section only works on the computer running EDJT, or over HTTPS, since it names a program for EDJT to run. From another device it also asks for the password. Starting and stopping AFK Monitor from the combat panel works from any device that's logged in.

![AFK Monitor](images/settings-afk-monitor.png)

### Database

The **Database** section shows:

- **Size on Disk:** the database's size, including free space inside it and its write-ahead log
- **Journal Entries:** how many entries are stored, from when to when
- **Journal Files:** how many journal files have been read, how many are no longer on disk, and how many couldn't be read
- **Commanders**
- **Your Additions:** your notes, manual BGS adjustments, and hauling projects you made, renamed, finished, or hid
- **Disk Free:** the free space on the database's disk (amber when there's less free than the database's size)
- **Copies Kept on Reset:** copies of the database kept by earlier resets, and how much space they take

Below them is the database's location (click it to copy it), and **Journal Details**, which opens the [Journals](#journals) page.

![Database](images/settings-database.png)

**Record chat messages** chooses whether chat is kept for the [Chat](#chat) page. After long combat sessions, NPC chatter can be most of the database. Turning it off asks first, because it removes all the chat stored so far (pirate cargo scans are kept, for the combat figures), and the Chat page leaves the sidebar. Turned back on, chat is recorded from then on. What was removed only comes back by resetting the database, and only from journals still in your journal folder.

**Shrink Database File** rewrites the database file without the space left unused inside it. The database never gets smaller by itself otherwise, but that's usually only a few percent. After chat is removed or stored entries are compressed again, EDJT does it by itself the next time it starts, and this section says it's due. EDJT does nothing else while it shrinks the file, which can take a minute or two for a large database.

**Reset Database…** deletes everything EDJT has stored and reads your journals again from scratch. Use it if something has gone badly wrong; [rebuilding the stat modules](#stat-modules) is usually enough to fix wrong figures. A reset deletes:

- every stored journal entry. Journals that are no longer in your journal folder (deleted, or from another computer) can't be read again, and the reset says how many of those there are.
- your notes, manual BGS adjustments, and the hauling projects you made, renamed, finished, or hid
- the BGS tick history, which can't be read from journals
- what was left on your carriers' trade orders at each market visit, which can't be read from journals either
- anything waiting to be sent to the reporting services

Settings (such as the password and the reporting services) are kept. Reading the journals again can take several minutes, and the banners at the top show how far along it is.

To reset, you tick that you understand, and type `RESET` to confirm (and from another device, enter the password). **Keep a copy of the database first** is ticked by default: EDJT saves a copy beside the database before resetting, and tells you where it is. To go back to that copy later, quit EDJT, delete the database file and any files beside it ending in `-wal` or `-shm`, and then rename the copy to the database's name. Delete the copies once you no longer need them.

Resetting only works on the computer running EDJT, or over HTTPS.

### SQL Query

For the curious: run your own SQL queries on everything EDJT has stored, journal entries included.

- **Example Queries…** has some to start from: events by count, the latest 50 entries, bounties by commander, corrupt journal files, and known carriers. Others show what no page does: docking denied, exobiology species, fuel scooped by month, codex discoveries, first discoveries by type, mapping efficiency, and FSD supercharges.
- **Show Schema** lists every table and view, and their columns. Click a table to expand it.
- **Run Query** (or Ctrl+Enter) runs the query, and shows how many rows came back and how long it took.

Journal entries are stored as JSON in the `data` column of `journal_entries`. Read a field with `json_extract(data, '$.FieldName')`. Queries run on a read-only connection, so they can't change anything. A query still running after 60 seconds is stopped, and one runs at a time. While you're using the tool, a second EDJT process runs the queries, so a slow one doesn't hold up the rest of EDJT; it closes after 5 minutes without a query. Results are limited to 1,000 rows, and the results table has the same sorting and [table settings](#tables) as the others.

![SQL query](images/settings-sql.png)

### Stat Modules

Each page's figures come from a *stat module* that reads certain journal events into tables of its own. This section lists every module, with what it covers, the events it reads, how far it has got (the last entry it processed), and when it last updated.

**Rebuild** works a module's figures out again from every stored entry, and **Rebuild All** does every module. Use it if something looks wrong after an update. While a module rebuilds, a banner shows its progress, and the dashboard updates when it's done.

![Stat modules](images/settings-stat-modules.png)

---

## Journals

Every journal file EDJT has read, and what's in them. Open this page by clicking the connection status at the bottom of the sidebar, or with **Journal Details** under [Settings → Database](#database). Like the other pages, it follows the commander picker.

### Overview

The tiles show:

- **Journal folders,** when EDJT reads more than one: how many journals are in each folder (**Folder 1**, **Folder 2**, and so on; hover over a folder to see its path)
- **Journal files:** how many, and their total size
- **Active:** journals the game is writing to right now
- **Parsed:** journals read successfully, and how many are no longer in the journal folder (their entries are kept)
- **Flagged / corrupt:** journals that couldn't be read
- **Pending:** journals waiting for the game to say whose they are
- **Copies:** copies of journals already read (from a second folder, say), which are skipped
- **Entries:** how many journal entries are stored, and how many unreadable lines were skipped
- **Date range:** from the first entry to the latest

**Active Journals** lists the journals the game is writing to now, with their commander, entries, and when the last entry was written. **Most Common Events** lists the events your journals contain the most of.

![Journals](images/journals.png)

### Journal Files

**Journal Files** lists every file, with its folder (with more than one folder), status, commander, entries, size, game version, and last entry. The statuses are:

- **parsed:** read, with its entries stored
- **pending:** the game hasn't yet written whose journal it is
- **corrupt:** the file has no single commander (it names none, or more than one), so its entries aren't stored. Hover over the status, or look in the Commander column, for the reason.
- **copy:** the same journal as one already read; skipped

Badges mark files that are **Active** (being written now), **Removed** (no longer in the journal folder, though their entries are kept), and **Legacy** (written by the Legacy game client, and left out of every page's figures).

Filter the list by file name, commander, or reason, by period, by status (including **No Longer in Folder**), by folder, and with **Active Only**.

![Journal files](images/journal-files.png)

### Reading a Journal

Click a file to open it below the list. **Close** closes it.

- **A parsed file** shows its entries, newest first, with each one's line number, time, event, and data. Type an exact event name (such as `FSDJump`) to show only that event. Click an entry to expand its data as formatted JSON.
- **A file that wasn't parsed** (corrupt, pending, or a copy) is read straight from the journal folder instead. The top says when the file was read, how many lines and bytes it has, when it last changed, and how many lines aren't readable journal entries. It also lists every commander the file names, and on which lines. Show **All Lines**, only **Unreadable Lines**, or only **Lines Naming a Commander**, or search the lines' text. Unreadable lines are highlighted; click one to see why it can't be read. **Read Again** reads the file afresh.

![Journal entries](images/journal-raw-lines.png)

---

## Using EDJT from Your Phone or Another Computer

The dashboard is a web page, so any phone, tablet, or computer on the same network can open it at `http://<address>:4267`, where `<address>` is the address of the computer running EDJT, such as `http://192.168.1.20:4267`. Watching an AFK session from your phone is the main reason this exists.

To find the address on Windows, open a Command Prompt or PowerShell window and run `ipconfig`. The address is the **IPv4 Address** of your network adapter. On Linux, `hostname -I` shows it.

1. **On the computer running EDJT,** set a password under [Settings → Password](#password). Other devices can't use EDJT until one is set.
2. **On the other device,** open the address in a browser and log in with the password. A login lasts 30 days. Changing the password logs every device out.

After 5 wrong passwords, logins from that device are refused for a minute. If the other device can't connect at all, check that both devices are on the same network, and that your firewall lets other devices on your network reach EDJT.

![Logging in from another device](images/login.png)

On a phone, the sidebar becomes a menu behind the ☰ button at the top left. The bar at the top also shows the last tick (tap it to copy a Discord timestamp) and a dot showing the connection status (tap it to open the Journals page). The pages rearrange to fit the narrower screen.

<p>
  <img src="images/mobile-menu.png" alt="The menu on a phone" width="300">
  <img src="images/mobile-missions.png" alt="Missions on a phone" width="300">
</p>

### Security

EDJT serves the dashboard over plain HTTP, so the password and everything else travel unencrypted on your network. That's why other devices can't do the following things, which you have to do on the computer running EDJT instead:

- set, change, or remove the password
- turn reporting services on or off, or enter API keys
- log in to or out of the [Frontier API](#frontier-api), or turn its polling on or off
- set up AFK Monitor
- reset the database

Use EDJT from other devices only on networks you trust.

To use EDJT over HTTPS, such as from outside your home network, put a reverse proxy (such as nginx) in front of it. Over HTTPS through the proxy, other devices can do all of the above too. The main README explains [how to set one up](../../README.md#using-it-through-a-reverse-proxy-https).

---

## Where Your Data Is Kept

- **Database and settings:** `%LOCALAPPDATA%\edjt` on Windows (usually `C:\Users\<you>\AppData\Local\edjt`), or `~/.local/share/edjt` on Linux. This folder holds:
  - `journals.db`: everything read from your journals, plus your notes, BGS adjustments, and hauling projects, and the BGS tick history
  - `settings.json`: your settings, the password's hash (never the password itself), and your encrypted API keys and Frontier logins
  - on Windows, `edjt.log` (EDJT's log, which the tray icon's **Show Log** opens) and the tray icon's small helper program
  - the rank, Powerplay, and engineer images downloaded from Inara
- **The key for your API keys,** on Linux: `~/.config/edjt/secret.key`, readable only by you. On Windows, API keys are encrypted with Windows' own protected storage, which only your Windows account on that computer can decrypt. The same goes for Frontier logins. If you copy your data folder to another computer, everything works as before, except that you have to enter your API keys and log in to Frontier again.
- **Your journals** are only ever read, never changed. Once EDJT has read them, they can be deleted.

To move or back up your data, quit EDJT and copy the data folder. To start completely afresh, quit EDJT and delete the folder.

### What EDJT Connects To

Nothing about you or your journals is sent anywhere, except to the reporting services you turn on.

- **Frontier's server clock,** when EDJT starts, hourly, and when your computer's clock is set, to check your computer's clock
- **GitHub,** hourly, to check for a new release (unless turned off under [Updates](#updates)), whenever you click **Check Now** there, and to check whether a reporting feature of this version has been switched off because of a problem
- **The BGS tick tracker** ([tick.infomancer.uk](http://tick.infomancer.uk/)), every 5 minutes
- **Inara,** to download the rank, Powerplay, and engineer pictures, the first time EDJT runs and whenever some are missing
- **EDDN, Inara, and EDSM,** only for the commanders and services you've turned on (EDSM's list of events it doesn't want is also checked every 2 hours)
- **Frontier's login server and Companion API,** only for commanders you've logged in: to check each login when EDJT starts, to keep it going, for carriers (every 2 hours for each fleet carrier the commander owns and for their squadron's carrier, when you click Refresh, and when they dock at a carrier), and for what you ask in the API Explorer. Logging in also passes through ED Journal Tool's page on GitHub, in your browser.

Websites you open from the dashboard (such as Spansh, EDSY, Coriolis, and the Wanderer's Toolbox) are opened by your browser, not by EDJT.

Command-line options (a different port, journal folder, or database, and more) are listed in the main [README](../../README.md#options).
