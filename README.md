# <img align="left" height="45" width="45" src="packaging/ed-journal-tool.png"> ED Journal Tool

Watches Elite Dangerous journal files, stores every entry in SQLite, parses stats into their own tables, and serves a REST API plus a React dashboard.

Journal files are only ever opened read-only.

## Important: Please Read!

This tool is 100% vibe-coded by Claude. It's something I've been wanting to build for months, but never found the time for. It's built using the technology I wanted and in the structure I had always envisioned, but the code is almost entirely written by Claude. The people that deserve all credit for this are the authors of existing Elite Dangerous tools. These developers have spent countless hours reverse-engineering the Elite Dangerous journal file format and figuring out various tricks to parse out the desired data. This tool (and the many other AI-generated journal tools being built) would not be possible without the hard work of those developers. Please check out and support their projects! Some specific call-outs:
- [Elite Dangerous Carrier Manager (EDCM)](https://www.edcm.app/) -- If you have a fleet carrier, you want this tool. It is incredibly useful with many excellent features and runs well along-side EDJT. This code was analyzed to help determine carrier tracking and game-server clock synchronization.
- [Pab's AFK Monitor](https://github.com/PsiPab/ED-AFK-Monitor) -- If you run AFK stacks (or other Wing Massacre Missions), this tool is very helpful. This code was analyzed to help with the combat panel, shown while an AFK stack is active. EDJT's Missions section includes a button to automatically launch AFK Monitor against the matching journal file for an active commander.
- [BGS-Tally](https://github.com/v-tolagh/BGS-Tally) -- The code from this EDMC plugin was used to build the BGS Reporting functionality.
- [Spansh](https://www.spansh.co.uk/) -- Spansh contains invaluable Elite Dangerous data, including many powerful route plotting tools. EDJT integrates with these plotters.
- [Wanderer's Toolbox](https://wanderer-toolbox.com/useful-tools/multi-waypoint/) -- The Wanderer's Toolbox contains several well-written guides and some useful tools. EDJT integrates with the multi-waypoint tool.
- [Inara](https://inara.cz/elite/) -- Elite Dangerous would simply be unplayable without the incredible Inara website/database. Some rank, powerplay, and material icons shown in EDJT come from Inara.

## Features

The [User Guide](docs/user-guide/README.md) walks through every page of the dashboard, with screenshots.

- **Stats, stats, and more stats (with more to come).** Commanders (fleet, inventory, ranks and reputation, credits, engineers), fleet carriers (details, jump history, bank history), travel (jumps, and every station and carrier docked at), trade and markets, carrier depots, BGS activity, missions, mining, combat and chat, across every commander in your journals.
- **Massacre stacks.** Tracks AFK massacre stacks like OD Elite Tracker or EDMT: missions grouped by target, the kills the stack needs (as many as its largest faction asks for), progress for each faction, and the rewards. Wing mining missions (WMM) are tracked under Missions → Mining & Cargo too, but haven't been tested yet.
- **Hauling projects.** Colonisation builds (and loading their carriers), PTN Booze Cruises and their prep, community goals, carrier trade orders, and other runs of loads to or from one place are found by themselves from the journals while you haul, across days and logins and shared by commanders hauling together, with what was carried, where, how fast, and for how much, a build's progress, and a goal's tier and contributions. Current projects have their own cards; projects can be searched, renamed, marked finished, or hidden, and your own made (or a found one fixed) from a start and end time.
- **A live combat panel** for AFK sessions: kills and kill rate, time since the last kill, the time left to finish the stack, and warnings for your fighter (destroyed, rebuilt, or not deployed), shields, hull, hardpoints and fuel (including whether it lasts until the stack is done). Its button starts [Pab's AFK Monitor](https://github.com/PsiPab/ED-AFK-Monitor) for that commander's journal (set up under Settings), and shows whether one is already watching it: in a window of its own, or out of sight with its console shown in the dashboard, on any device.
- **A live panel for any other fight** at the top of the Combat page, such as bounty hunting or a conflict zone without a mission: the same figures and warnings, with what the session has earned in place of the time to finish.
- **Combat history:** every session, kill, death and interdiction, with kills over time, when you fight, and who you fought: sessions by kind (AX and other conflict zones, extraction sites, beacons, rings) with Thargoid shutdowns and your wing, Thargoid kills by variant, and the whole page narrowed to one session, or one month, week, or day of the chart, with a click.
- **Mining:** every session in a ring or in the Rhino SRV, split into core, laser, and surface mining, with a live panel while you mine (rates, the rock being collected, the core cycle, hold and limpets, and in the Rhino its own cargo and its fuel from Status.json, with warnings for a full hold, running out of limpets, and the Rhino low on fuel). Leaving the ring or docking the Rhino pauses the session for 10 minutes, in which coming back carries it on; quiet stretches count for up to 30 minutes, and only time beyond that is left out as away. Every cracked core with its material, yield, and core cycle (finding and cracking it), yield by core material, tonnes over time and by commodity, mined cargo lost (destroyed or ejected), and the game's own mining profits.
- **A 3D galaxy map of your travels,** with a time-lapse replay. Every jump in the jump history's filters (time period, jump type, ship, star class, allegiance, economy, government, security, first visits only) is drawn as a glowing trail over the Milky Way, with stars coloured by class; play it back by jump or by the clock, follow a commander, or fly to a system.
- **BGS reports like BGS-Tally.** Activity per system and faction, with a button that copies a Discord-ready message in BGS-Tally's ANSI format, for one commander or all of them combined. It reads the journals themselves, so nothing is missed: it doesn't matter which games were launched in which order, or whether EDJT was running at the time. Activity the journals don't record can be added as manual adjustments.
- **BGS tick tracking,** with a tick history, and a warning when your PC's clock is off from the game server's (which throws off carrier jump and cooldown timers).
- **One-click route planning.** Opens Spansh's Galaxy Plotter with a ship's build (SLEF) and its current system filled in; the Fleet Carrier Router with your carrier's system, type and used capacity; or the Wanderer's Toolbox Multi Waypoint Planner at its import dialog, which optimizes the route as soon as you paste a list of systems. On that planner, copied systems are marked "Copied" and a Clear Copied button removes them, leaving what's still to visit. (These need a userscript, which the dashboard offers to install.)
- **Ship builds** exported as EDSY and Coriolis links, or SLEF to copy.
- **Notes** on any carrier or commander.
- **Finds your journals by itself:** the usual Windows folder, or on Linux Steam/Proton, Heroic, Lutris, Bottles and Wine folders. It can read several journal folders at once (one synced from another PC, say), and if none is found yet it keeps looking.
- **Keeps every journal entry** in its database (compressed), so the original journal files can be deleted once they've been read. Chat can be left out (Settings → Database, or `--no-chat`): after long AFK combat sessions, NPC chatter can be most of the database.
- **Use it from any device on your network,** phones included: the dashboard is a web page served on port 4267 (monitoring AFK sessions from your phone is amazing). Other devices log in with a password you set under Settings; on the PC running EDJT it's never asked. It can also be put behind a reverse proxy, for HTTPS ([how](#using-it-through-a-reverse-proxy-https)).
- **Frontier's API (CAPI), optional and early.** Log in to Frontier for a commander under Settings → Frontier API to let EDJT ask Frontier for what the journal doesn't say. So far: what's left on a carrier's trade orders (as soon as you dock there, without opening its market, and every 2 hours, or on Refresh, for your own carrier and your squadron's wherever you are), and those carriers' cargo by commodity; the orders other squadron members set; a carrier's location, fuel, space, and balances when Frontier's are newer than the journal's; and your squadron (members and activity, perks, bank, and open applications) on the Commanders page. No stat is worked out from it, so the rest of the dashboard is the same with it on or off. Its API Explorer (folded away in that section) shows what Frontier sends. A banner says when a login has ended (Frontier ends them after 25 days) or ends within 3 days.
- **Says when there's a new release.** It checks GitHub once an hour and shows a banner when a newer version is out; it never installs anything itself. It can be turned off under Settings.
- **The Windows tray icon** opens the dashboard, shows the log, or quits. It appears as soon as EDJT starts, and while EDJT is starting or shrinking its database it says so (hover over it), opening the dashboard once that's done. The Windows EXE runs in the background with no console window.
- **Windows and Linux.** The Linux installer adds a menu entry, and can run EDJT as a service so it keeps running in the background. That should let it work on a Steam Deck in Game Mode as well as Desktop Mode, but it hasn't been tried on one yet.
- **Journal details and raw SQL.** Click "X active journals" at the bottom left for every journal file and its status (including corrupt or unreadable ones) and the raw lines of any journal. Settings has the stat modules (with rebuilding them) and a tool for running read-only SQL queries on all the stored data.

## Installation

Downloads are on the [Releases](https://github.com/Agoknee/ed-journal-tool/releases) page.

The Windows `.exe` is standalone and can run from any directory. When launched, it will minimize to the system tray (unless disabled via CLI parameters). Started while it's already running, it opens the dashboard; if the running one is an older version, it says so instead: quit that one from its tray icon, then start the new one again.

#### Windows: Smart App Control, SmartScreen and antivirus

The `.exe` isn't code-signed yet, and that affects Windows in three ways:

- **Smart App Control** (Windows 11, on some PCs that started from a clean install) blocks it, and there's no "run anyway" and no way to allow one app. You can check under Windows Security → App & browser control → Smart App Control. If it's **On**, EDJT won't start unless you turn Smart App Control off. On older Windows 11 builds you can't turn it back on without reinstalling Windows. Running from source (`npm start`) works, because Node.js is signed, but the tray icon may still be blocked. When that happens the dashboard opens in the browser instead. If Smart App Control is in **Evaluation** mode, it may switch itself on or off based on the apps you run.
- **SmartScreen** may say "Windows protected your PC" the first time you run a downloaded copy. Click *More info* → *Run anyway*.
- **Antivirus** programs sometimes report it, usually with a generic or "machine learning" result. A few antivirus engines often flag any executable made with [pkg](https://github.com/yao-pkg/pkg), since it carries a whole Node.js inside. The tray icon is a small program EDJT builds on your PC the first time it runs (`%LOCALAPPDATA%\edjt\tray\edjt-tray.exe`, see `src/windows/tray.cs.mjs`). You can check a download against its release's checksum and [provenance attestation](#releases) to confirm it was built from this repository.

The Linux installer `.sh` is a self-extracting shell script, which will install the application for the current user and add it to the launch menu.
- If the installer is run with the `--service` parameter, the application will be installed as a user service. Running the application from the launch menu will open the web interface.
  - Running as a service is needed on Steam Deck, to allow it to continue running in both Game and Desktop modes.
- Running a new version of the installer will upgrade an existing installation. A service is restarted with the new version; a copy running in a terminal keeps the old one until it's closed and started again (the installer says so).

### Options

| Option | Default | Description |
| --- | --- | --- |
| `-p, --port` | `4267` | Web server port |
| `-b, --bind` | `0.0.0.0` | Host/IP to bind (all interfaces by default) |
| `--trust-proxy` | | A reverse proxy serving EDJT over HTTPS: an IP address, a range (`10.0.0.0/8`), or `loopback` for one on the same computer. Repeatable. See [Using it through a reverse proxy (HTTPS)](#using-it-through-a-reverse-proxy-https) |
| `-d, --debug` | `false` | Verbose logging |
| `-j, --journaldir` | Found automatically | The journal folder. Windows: `%USERPROFILE%\Saved Games\Frontier Developments\Elite Dangerous`. Linux: searched for in Steam/Proton (including Flatpak and Snap Steam), Heroic, Lutris, Bottles and Wine folders, and looked for again every minute until found. Repeat it (`-j A -j B`), or separate folders with `;` (or `:` on Linux), to read several at once |
| `--database` | `%LOCALAPPDATA%\edjt\journals.db` (`~/.local/share/edjt/journals.db` on Linux) | SQLite database path |
| `--rebuild-stats` | `false` | Clear and rebuild all stats from stored entries on launch |
| `--no-download-images` | | Don't download the rank, Powerplay and engineer images from Inara (downloaded on first run, and whenever some are missing) |
| `--no-chat` | | Turn chat recording off, and keep it off on later starts (the same as unticking Settings → Database → Record chat messages): the chat already stored is removed, except pirate cargo scans, which the combat stats use. `--chat`, or ticking it again, records chat from then on |
| `--no-tray` | | Windows: no system tray icon (shown by default) |
| `--console` | `false` | Windows executable: stay in the console window instead of running in the background with only the tray icon |
| `--log-file` | | Windows: the file this run's output is redirected to, for the tray icon's "Show Log" (the background exe uses `%LOCALAPPDATA%\edjt\edjt.log` by itself) |
| `--dev-client` | `false` | Serve the dashboard from client source with Vite (hot reload); used by `npm start` |
| `-h, --help` / `-v, --version` | | Show the options / the version |

### Using it through a reverse proxy (HTTPS)

EDJT serves plain HTTP. To reach it over HTTPS (from outside your network, say, or so the password isn't sent unencrypted), put a reverse proxy such as nginx in front of it, and tell EDJT which proxy to trust with `--trust-proxy`. Over HTTPS through that proxy, other devices can then do what's otherwise only allowed on the PC running EDJT: change the password, reset the database, and change reporting services and API keys. Without `--trust-proxy` the dashboard still works through the proxy, but every device is treated as being on plain HTTP.

1. **Set a password first**, under Settings, on the PC running EDJT (`http://localhost:4267`). Every device that comes through the proxy has to log in, and with no password set, they're refused.
2. **Configure the proxy.** For nginx (`edjt.example.com` and the certificate are yours):

   ```nginx
   server {
       listen 443 ssl;
       server_name edjt.example.com;
       # ssl_certificate and ssl_certificate_key ...

       location / {
           proxy_pass http://127.0.0.1:4267;   # or the EDJT PC's address
           proxy_http_version 1.1;

           proxy_set_header Host $http_host;
           proxy_set_header X-Forwarded-Proto $scheme;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;

           proxy_buffering off;
       }
   }
   ```

   - `Host $http_host` passes the browser's own host name (with its port). Without it, anything that changes something is refused as coming from another website.
   - `X-Forwarded-Proto` and `X-Forwarded-For` must be set by the proxy, as here, not passed on from the browser. They tell EDJT the connection was HTTPS, and which device it came from (wrong-password lockouts are per device).
   - `proxy_buffering off` keeps the dashboard's live updates (a server-sent event stream, `/api/events`) from being held back. The stream sends something every 25 seconds, so nginx's default 60-second read timeout doesn't close it.
   - It has to be served at the root of a host name (`https://edjt.example.com/`), not under a path (`https://example.com/edjt/`).
3. **Start EDJT with `--trust-proxy`**: `loopback` when the proxy runs on the same PC, otherwise the proxy's IP address. A proxy's `X-Forwarded-Proto` header could be sent by any device, so it's only believed from the addresses given here, and there's no "trust everyone".
   - **Windows `.exe`**: add the option to a shortcut's target, `"C:\path\to\ed-journal-tool-<version>.exe" --trust-proxy loopback`, or run it from a terminal the same way. If EDJT is already running, starting it again only opens the dashboard: quit it from the tray icon first.
   - **Linux, without `--service`**: start it from a terminal as `~/.local/bin/ed-journal-tool --trust-proxy loopback`. The menu entry starts it without the option, and the installer rewrites that entry each time it runs. To keep it running in the background, install with `--service` instead (below).
   - **Linux, installed with `--service`**: the installer rewrites the service each time it runs, so add the option with an override, which upgrades keep. Run `systemctl --user edit ed-journal-tool` and enter the lines below; add `--journaldir DIR` too if you installed with it. The empty `ExecStart=` clears the installer's line before replacing it. Then run `systemctl --user restart ed-journal-tool`.
     ```ini
     [Service]
     ExecStart=
     ExecStart=%h/.local/bin/ed-journal-tool --trust-proxy loopback
     ```

A request that came through a proxy (it has `X-Forwarded-For`) is never treated as the PC running EDJT, even when the proxy runs on that PC.

## Developer Setup

```sh
npm install
npm run client:install
npm run build          # builds the dashboard into client/dist
npm start              # the development server: a fresh copy of your data, the dashboard from source with Vite (hot reload)
npm run start:built    # the same with the built dashboard from client/dist (run npm run build first)
npm run debug          # same as npm start, with verbose logging (npm run debug:built for the built dashboard)
npm run restart        # restarts it (to pick up server changes), keeping its copy of your data and its options
npm run stop           # stops it
npm run dist           # builds dist/ed-journal-tool-<version> (Linux) and .exe (Windows), client included
```

Then open http://localhost:4269.

### The development server

EDJT you play with is an installed release, on port 4267; it updates only with new releases. The development server runs beside it without touching it:

- **Your live data, copied.** `npm start` copies your database (a consistent snapshot, even while the release is writing to it), `settings.json` and Inara images to a scratch folder, `%TEMP%\edjt-test\edjt` (`$TMPDIR/edjt-test/edjt` on Linux), and runs on that. It reads the same journal folders as the release (EDJT only ever reads journals), so it keeps up with the game as you play. Migrations, resets and settings changes only ever change the copy. `npm start` makes a new copy each time; `npm run restart` keeps the one it has.
- **Port 4269**, no tray icon (only the release has one), and in the background: it keeps running when the terminal closes. Its log is `%TEMP%\edjt-dev\dev-server.log` (`Get-Content $env:TEMP\edjt-dev\dev-server.log -Wait -Tail 100` follows it across restarts).
- **Nothing reported for real.** It runs with `--mock-reporting`, which sends every EDDN, Inara and EDSM report to stand-ins it runs on port 4268, logging each request to `%TEMP%\edjt-dev\mock-reporting.jsonl`. `npm run mock-reporting` runs the stand-ins on their own. The stand-ins get EDDN messages on its test schemas. An AFK Monitor started from it gets `-t`, so it writes its Discord messages to its console instead of sending them. Frontier's login server and API are stood in for on the same port: its login page lets you pick the account, the platform, and how long the access token and the login last (minutes, to see logins end), it sends logins back through `pages/frontier-callback.html` (served by the stand-in from the repository, in place of GitHub Pages), and `http://127.0.0.1:4268/frontier/auth-server/control` ends every login or puts the API under maintenance. The copy is made without your Frontier logins: refreshing one from the test copy would replace the release's refresh token and log the release out. To try the real Frontier, `npm start -- --real-frontier` (or `npm run restart -- --real-frontier`) logs in to it instead of the stand-in, with reporting still on the stand-ins. It's left out of `--help`, and only works with `--mock-reporting`. Logging in there ends the same account's login in any other EDJT, the release included.
- `npm start`, `restart` and `stop` only ever stop an EDJT from this checkout started with `--mock-reporting`, never the release (or any other EDJT).

`npm start -- <options>` and `npm run restart -- <options>` replace the options it runs with (a plain `npm run restart` then keeps them); the test copy's own (port, `--mock-reporting`, `--no-tray`, `--dev-client` unless `--no-dev-client`) are added whatever is given.

The dashboard hot-reloads; server changes need `npm run restart`. Alternatively, run `npm run start:built` and `npm run client:dev` for a standalone Vite server that proxies `/api` to port 4269 (set `API_SERVER_URL` to change that).

### User guide screenshots

`npm run screenshots` retakes the [User Guide](docs/user-guide/README.md)'s screenshots from the development server (`npm start` first), into `docs/user-guide/images`; name shots to retake only those (`npm run screenshots -- galaxy-map chat`). It drives the installed Edge (Windows) or Chrome headless with `playwright-core`, and renames every commander, carrier, ship, squadron and player in the API responses as the browser gets them, so real data can be shown without anything identifying (`scripts/user-guide-screenshots/anonymizer.mjs`). It also makes the development server look like the released app: no "test copy" notice under Reporting, and the usual data folder rather than the copy's. Your own names go in `scripts/user-guide-screenshots/names.local.mjs`, which git ignores (copy `names.example.mjs`). After each shot the page's text is checked for the real names; it lists the shots to look at, some of which are only ordinary words that are also someone's name. The shots are listed in `shots.mjs`. The live combat and mining panels, cargo missions, a commander's Reporting button, and current hauling projects only show while someone is playing (or has lately), so their shots come from a simulated session (`simulated-session.mjs`): generated journals of a made-up commander mid-way through a massacre stack, with a `Status.json`, his carrier's trade orders, and a colonisation build hauled a few hours earlier, and of a second one core mining in a ring at the same time. They're read by a separate EDJT on port 4270 with its own data folder in `%TEMP%\edjt-simulation`, started and stopped by the script, which turns on his reporting (to the local stand-ins) before writing the session under way, so it has something to send.

### Standalone executables

`npm run dist` writes to `dist/`:

- `ed-journal-tool-<version>.exe` (Windows), with the app icon and version details (from `packaging/edjt.ico` and `package.json`).
- `ed-journal-tool-<version>` (Linux), and `ed-journal-tool-<version>-linux-x64-install.sh`, which installs it for the current user with its icon and a menu entry (`sh ed-journal-tool-<version>-linux-x64-install.sh --help` for its options).

### Releases

Work happens on branches made from `develop`, and their pull requests go into `develop`. A release is a pull request from `develop` into `main`.

`main` only changes through pull requests, which have to pass two required checks:

- **Version raised** (`.github/workflows/version.yml`): the version in `package.json` is higher than the last release's (raise it with `npm version patch`, `minor` or `major`), unless the pull request is labelled `no-release`. It's the only check that runs again when labels change.
- **Checks passed** (`.github/workflows/checks.yml`): lint, the tests on Windows and Linux, and the build (`.github/workflows/build.yml`): `npm run dist`, then each executable is started and its API and dashboard checked (`scripts/smoke-test.mjs`), the Linux one also through its installer, and the Windows one on Windows. The files can be downloaded from the run's Artifacts.

Any branch can be built by hand: Actions → Build → Run workflow, choosing the branch. Its version has the commit added (`0.2.0+abc1234`, in the file names and in the app), so it can't be mistaken for a release; untick "Add the commit to the version" to build with the plain version.

Each merge into `main` not labelled `no-release` is released by `.github/workflows/release.yml`, as a **draft**: the executables, their checksums and a [provenance attestation](https://docs.github.com/actions/security-for-github-actions/using-artifact-attestations), with the commits since the last release. Publish the draft on the Releases page; that creates the `v<version>` tag. Until then, a later merge with the same version replaces the draft. A version with a suffix (`1.2.0-beta.1`) is marked as a prerelease. Anyone can check a download was built by this workflow with `gh attestation verify <file> --repo <owner>/ed-journal-tool`.

`pages/` is published to GitHub Pages by `.github/workflows/pages.yml` whenever a merge into `main` changes it (or by hand: Actions → Pages → Run workflow, on `main`). It holds the page Frontier sends logins to (`pages/frontier-callback.html`), which passes them on to the player's own EDJT, since Frontier only accepts HTTPS redirect addresses. Released versions depend on that page, so a change to it has to keep working with them.

Dependabot (`.github/dependabot.yml`) opens weekly pull requests for package and action updates, labelled `no-release`, into `develop` (the default branch); they reach `main` with the next release. "Checks passed" runs on pull requests into `develop` only when Dependabot opened them. The workflows' actions are pinned to commits, which Dependabot moves along.

Setting up the repository, once:

1. Import the branch rules, `.github/rulesets/main.json`: Settings → Rules → Rulesets → New ruleset → Import a ruleset. (It requires both "Checks passed" and "Version raised".) Import `.github/rulesets/killswitches.json` the same way: it stops the `killswitches` branch being deleted or force-pushed.
2. Create the `killswitches` branch with the reporting off-switch file, empty to start with: `git switch --orphan killswitches`, add `killswitches.json` containing `{ "version": 1, "switches": [] }`, commit and push. To stop a released version sending something, add a switch there (format in `src/github/kill-switches.mjs`) and push; EDJT reads it within the hour.
3. Create the labels: `gh label create no-release --description "Merged without a release" --color cccccc` (`dependencies` too, if it isn't there).
4. Settings → Actions → General: tick "Require actions to be pinned to a full-length commit SHA", so an unpinned action can't be added.
5. Settings → General → Default branch: `develop`, so Dependabot's pull requests go there. (Pull requests then start with `develop` as the base: pick `main` for a release. Running Release by hand needs `main` chosen too.)
6. Settings → Pages → Build and deployment → Source: "GitHub Actions". If the first run is refused for its branch, allow `main` under Settings → Environments → `github-pages` → Deployment branches (GitHub may only allow the default branch, `develop`, to start with). Frontier's developer portal lists `https://agoknee.github.io/ed-journal-tool/frontier-callback.html` as EDJT's redirect address.

## How it works

```
journal files ──▶ JournalIngester ──▶ journal_files / journal_entries / commanders
      ▲                                        │
 chokidar + polling (JournalMonitor)           ▼
                                   StatsEngine ──▶ stat module tables ──▶ /api/stats/<module>
                                                         │
                                          EventHub ──▶ /api/events (SSE) ──▶ dashboard refresh
```

- **Ingestion** (`src/journals`): each file's byte offset is stored, so only new data is read, both on launch and while running. A line without a trailing newline, or one that fails to parse, is left for a later retry because the game may still be writing it. After 5 retries, or once a file hasn't changed for 2 minutes, unparseable lines are skipped and counted.
- **Commander assignment**: a file is linked to the commander found in its `Commander`/`LoadGame` events. A file with no commander once it's finished, or with more than one commander, is flagged `corrupt`: its entries aren't stored and it shows in the Journals section with the reason. A file that's still being written and has no commander yet is `pending`.
- **Active journals**: an unclosed file (no `Shutdown`/`Continued`), modified within the last hour, that is the newest file for its commander. chokidar catches new files and changes, and active files are also polled every 2 seconds because Windows can delay change notifications for open files.
- **Stats** (`src/stats`): each module keeps a cursor (the last entry id it processed), so updates only touch new entries.
- **Chat recording** (`src/journals/chat-recording.mjs`): with the `recordChat` setting off (Settings → Database, or `--no-chat`), `ReceiveText` and `SendText` lines are read but not stored (apart from pirate cargo scans, for the combat stats), the chat module records nothing, and the chat already stored is removed in the background (with a banner; it carries on after a restart). Turned back on, chat is recorded from then on. The space freed is given back when the database file is next shrunk.
- **Compression** (`src/database/entry-compression.mjs`): each entry is stored deflated against a dictionary made from your own entries: one for each event type with at least 500 entries, and a shared one for the rest. A new database builds them from lines of journal files spread over all of yours before reading them, so they fit what the game writes now and not only its oldest journals; event types that appear later get theirs while journals are read (checked every 50,000 entries stored). An event type that has grown a lot gets a new dictionary when one built from its entries across their history stores them much smaller. Entries stored before their dictionary existed are compressed again after the startup scan, in the background with a banner.
- **Shrinking the database file**: SQLite reuses freed space but never shrinks the file by itself. After compression or removing chat frees much of it, the file is rewritten (`VACUUM`) on the next start. Nothing else runs meanwhile (a minute or two for several gigabytes), so the dashboard doesn't load until it's done; the tray icon says so, and its "Open Dashboard" opens the page once it's done. Settings → Database → Shrink Database File does it whenever you like: even with no space shown free inside, pages left part-empty usually give back a few percent.
- **Database upgrades and downgrades** (`src/database/schema-version.mjs`): migrations run on startup. The database records its schema version and the oldest version that can still use it, so an older EDJT runs on a newer database unless a migration made that impossible, in which case it refuses to start and says which version is needed. A new migration raises `SCHEMA_VERSION`, adds only nullable or defaulted columns, and raises `OLDEST_COMPATIBLE_SCHEMA_VERSION` only if older code can't use the result (see `docs/decisions.md`).
- **Other devices and the password** (`src/server/auth.mjs`): on the PC running EDJT nothing is asked; a request counts as local when it arrives over loopback *and* is addressed to `localhost`, `127.0.0.1` or `[::1]` (so a web page can't pass as local by pointing its own name at 127.0.0.1). Anywhere else, `/api` needs a session from logging in with the password set under Settings, and with no password set other devices can't use it at all. The password is stored as an scrypt hash; a login gets a 30-day cookie (HttpOnly, SameSite=Strict), and changing the password logs every device out. After 5 wrong passwords, an address's logins are refused for a minute. Requests that change something from another website are refused. EDJT serves plain HTTP, so on your network the password travels unencrypted when logging in, unless a reverse proxy serves it over HTTPS (below).
- **Local and secure connections** (`isLocalRequest` and `isSecureRequest` in `src/server/auth.mjs`; proxy setup in [Using it through a reverse proxy (HTTPS)](#using-it-through-a-reverse-proxy-https)):
  - **Local** is the PC running EDJT, as above. A request with `X-Forwarded-For` or `Forwarded` came through a proxy from another device, so it's never local, even from a proxy on the same PC.
  - **Secure** means what's sent can't be read on the way. A local connection always is. Another device's is secure only over HTTPS: through a proxy given with `--trust-proxy`, or directly. Only from those proxies does Express read `X-Forwarded-Proto` (`request.secure`, which also makes the session cookie `Secure`) and `X-Forwarded-For` (`request.ip`, which wrong-password lockouts are kept by).
  - **Changing secrets needs a secure connection**: setting, changing or removing the password, resetting the database (which asks for the password from other devices), reporting services and API keys, logging in to or out of Frontier and turning its polling on or off, and setting up AFK Monitor (the program EDJT runs; also asks for the password from other devices, and browsing this computer's folders for it is secure-only too). Otherwise they're refused (403, `code: "insecure"`), and the Settings page says why instead of offering them (`isSecure` from `GET /api/settings` and `GET /api/reporting`). Logging in works over any connection.
- **Settings** (`src/settings/settings-store.mjs`): kept in `settings.json` in the data folder (`%LOCALAPPDATA%\edjt`, or `~/.local/share/edjt`), not in the database, so the SQL tool can't read the password hash and deleting `journals.db` to start afresh keeps them. New settings are added to `SETTING_DEFINITIONS` there, with a default and a check; the dashboard reads them from `GET /api/settings`.
- **Connections EDJT makes by itself.** Nothing about you or your journals is sent in any of them:
  - **Frontier's server time** (`api.orerve.net`), at startup, hourly, and when the system clock is set, to check this computer's clock (`src/clock-check.mjs`).
  - **GitHub's latest release** (`api.github.com/repos/Agoknee/ed-journal-tool/releases/latest`), at startup and hourly unless "Automatically check for updates" is turned off under Settings, and from Settings → Updates → Check Now either way (`src/github/update-check.mjs`). Drafts and prereleases aren't counted, so a release shows once it's published.
  - **The BGS tick** (`tick.infomancer.uk`, the source BGS-Tally uses), every 5 minutes, to split BGS activity by tick (`src/bgs-ticks.mjs`).
  - **Inara's rank, Powerplay and engineer images**, on first run and whenever some are missing, unless started with `--no-download-images` (`src/assets/inara-assets.mjs`).
  - **The reporting off-switch** (`raw.githubusercontent.com/Agoknee/ed-journal-tool/killswitches/killswitches.json`), at startup and hourly: lets a released version be stopped from sending something to EDDN, Inara or EDSM. If it can't be read, nothing is blocked (`src/github/kill-switches.mjs`).
  - **EDDN, Inara and EDSM**, only for the commanders and services turned on under Settings → Reporting (see below).
  - **Frontier's login server and API** (`auth.frontierstore.net`, `companion.orerve.net`, and `legacy-companion.orerve.net` for the Legacy galaxy), only for commanders logged in under Settings → Frontier API (`src/frontier`): their login checked at startup and refreshed when it runs out (every 4 hours), and the API asked for carriers (`src/frontier/carrier-polling.mjs`: `/fleetcarrier` every 2 hours for each fleet carrier the commander owns and on Refresh, `/squadron` every 2 hours for a commander in a squadron and on Refresh (its carrier's orders, cargo, and details, and the squadron's own details and the names of those with an open application are kept, none of its other members), `/market` when they dock at a carrier or trade or set an order after docking at one) and from the API Explorer, each endpoint at most once a minute per commander. Logging in uses PKCE with EDJT's client ID, no secret. Only the account number (to match the journal's FID) and the platform are kept; the refresh token is encrypted like API keys, and the access token is only ever in memory. Frontier only sends the browser back to an HTTPS address, so it goes to a page on the project's GitHub Pages (`https://agoknee.github.io/ed-journal-tool/frontier-callback.html`, from `pages/`), which passes it on to the EDJT that started the login: straight away to `http://localhost:<port>/frontier/callback` on this computer, or, once you confirm it's yours, to the HTTPS address it was started from through a reverse proxy. If it can't, the address it lands on is pasted into Settings instead. The page runs in your browser and sends nothing anywhere else.
  - **Reporting to EDDN, Inara and EDSM** (`src/reporting`, plan and research in `docs/data-networks.md`). Off for every commander and service until turned on under Settings → Reporting, which only works on the computer running EDJT (or over HTTPS through a trusted reverse proxy). EDDN is sent on its live schemas (beta game data goes to its test schemas, which listeners ignore). Inara is sent as required. EDSM is sent to its journal API, with the transient state fields its page asks for.
  - **EDDN** (`src/reporting/eddn.mjs`): systems, bodies, signals, codex entries, settlements, docking, stations' markets, outfitting and shipyards, nav routes and carrier bartenders, under EDJT's name ("ED Journal Tool"). Each message is built from its EDDN schema's own list of fields, so nothing about you goes besides your commander name (which EDDN hides). Location is only added to a message after checking it's the system the event was in. Nothing is sent while you're crew on another commander's ship, or from the Legacy game client; beta game data only ever goes to the test schemas. Market, outfitting, shipyard, nav route and bartender data come from the files the game writes beside the journals, so they're only sent if read straight away (never in a catch-up). Not yet: ScanOrganic, whose schema isn't on EDDN's live list yet.
  - **Inara** (`src/reporting/inara.mjs`): your Inara commander profile, as "ED Journal Tool": credits and game statistics (at session start), pilot, engineer and Powerplay ranks, major and minor faction reputation, materials, cargo and Odyssey ship locker, ships, loadouts and stored modules, the flight log (jumps, docks, carrier jumps, landings) and location, missions, combat (deaths, interdictions, commander kills), friends (added when they accept or come online, once a session; removed when lost), Odyssey suit loadouts, and community goals with your progress in them (your progress when it changes; the goal when its tier or state changes, or its totals at most once an hour). Needs your Inara API key (Inara → Settings → API key). One request per commander at most every 35 seconds with everything waiting; of repeated whole-list updates (materials, cargo, a loadout, ...) only the newest is sent, and a list isn't sent again unchanged. Nothing over 30 days old, nothing from a beta or the Legacy client, nothing while crewing on someone else's ship. If Inara refuses the API key, sending stops for that commander, keeping what's waiting, until the key is entered again.
  - **EDSM** (`src/reporting/edsm.mjs`): your EDSM flight log and commander profile, and the discoveries credited to you. EDSM takes journal lines as the game wrote them, with the system, station and ship you were in added (EDSM asks for them), and decides itself what to keep; events on EDSM's discard list aren't sent (the list is read from EDSM every 2 hours). Needs your EDSM commander name and API key (EDSM → My API Key). Up to 200 events a request, at most every 10 seconds per commander, following EDSM's rate limit. Nothing from a beta, the Legacy client or an unknown game version, nothing while crewing on someone else's ship. If EDSM refuses the name or key, sending stops for that commander until they're entered again; if it refuses EDJT's version, EDSM reporting stops until EDJT is updated. To hold scans back, pause exploration data (that holds them for every service). Separately, EDSM's own account setting "Delay scanned celestial bodies until docked?" makes EDSM keep the bodies it receives off its public map until you dock; EDJT has no part in it.
  - **What's sent:** only journal entries read after a service is turned on. Entries from while EDJT wasn't running (or read more than 10 minutes after they were written; entries from the game's main menu count from when you load in) wait until you choose **Send** or **Discard** in the banner; market data from then is dropped, as it's stale.
  - **Pausing**, from the Reporting button on a commander's card (shown while the commander is in the game, or while their reporting is paused, waiting on a catch-up, or stopped) or in Settings: exploration data, market data, everything else, or everything. While paused, exploration and other data is held, and sent or discarded when you resume; market data is dropped.
  - **API keys** (Inara, EDSM) are encrypted in `settings.json`: on Windows with Windows' own protected storage (DPAPI), which only your Windows account on this computer can decrypt; on Linux with a random key in `~/.config/edjt/secret.key` (or `$XDG_CONFIG_HOME/edjt`), readable only by you and kept outside the data folder. Copied to another computer, the settings and database work as before except that the API keys have to be entered again. EDJT has to decrypt them to send while you're away, so a program running as you could too. Saved keys are never shown again.
  - **Database reset:** what was waiting to be sent is dropped, and nothing read again is sent.
  - **Testing changes to EDJT:** the development server (`npm start`) reports to stand-ins, never the real services ([The development server](#the-development-server)). EDJT run from source directly (`node src/index.mjs`, without `--mock-reporting`) reports to the real services like the executables, on EDDN's live schemas.

## Adding or removing a stat

1. Create `src/stats/modules/my-stat.mjs` with `defineStatModule({ name, version, events, schemaSql, ownedObjects, createProcessor, createRouter })`. See the existing modules; `fuel-deposits.mjs` is the smallest.
2. Add it to the list in `src/stats/index.mjs`.

On the next launch, a new module processes all stored entries. Bumping `version` rebuilds it from scratch. Removing a module from the list drops its tables. Its API is mounted at `/api/stats/<name>`.

## API overview

| Route | Description |
| --- | --- |
| `GET /api/auth/status`, `POST /api/auth/login` `{ password }`, `POST /api/auth/logout` | Whether a login is needed; logging in and out (other devices) |
| `GET /api/settings`, `PATCH /api/settings` | Settings; `PUT /api/settings/password` `{ newPassword, currentPassword? }`, `DELETE /api/settings/password` |
| `GET /api/database`, `POST /api/database/reset` `{ confirmation: "RESET", currentPassword? }`, `POST /api/database/shrink` | Size on disk and what's stored; deleting everything and reading the journals again (secure connections only; the password is needed from other devices); rewriting the file without its free space |
| `GET /api/afk-monitor`, `POST /api/afk-monitor/launch` `{ commanderId }`, `POST /api/afk-monitor/stop` `{ commanderId }`, `GET /api/afk-monitor/console?commander=` | Whether AFK Monitor is watching each playing commander's journal; starting and stopping it; a hidden one's console (server-sent events). `PUT /api/afk-monitor/settings` `{ runIn, command, showWindow, currentPassword? }` and `GET /api/afk-monitor/browse?path=&files=1` are secure connections only |
| `GET /api/status` | Scan progress, module status, whether chat is recorded |
| `GET /api/ship-status` | Each playing commander's live state from the game's Status.json: settled flags (hardpoints, shields, in the SRV and so on) and fuel, with `fuel.vessel` saying whose it is (`ship`, `srv`, or `fighter`; in the SRV the reservoir is the SRV's tank), and `srvFuelReadings`, the SRV's recent readings (`{ atMs, reservoir }`, about the last 5 minutes, started over on a refuel) for how long its fuel lasts; and `targetedCarrier`, the callsign of the carrier targeted (null for anything else; a change is announced on `carrierTarget`) |
| `GET /api/frontier`, `PUT /api/frontier/commanders/:id` `{ enabled }`, `POST`/`DELETE /api/frontier/commanders/:id/login`, `POST /api/frontier/commanders/:id/logout`, `POST /api/frontier/login/complete` `{ address }` | Frontier API logins and status per commander; turning it on or off; starting (→ `{ authorizeUrl }`) or cancelling a login; logging out; finishing a login with the address Frontier sent another device's browser to. Logging in and out, and turning it on or off, are secure connections only. `GET /frontier/callback` (outside `/api`) is where Frontier sends the browser on this computer |
| `POST /api/frontier/commanders/:id/query` `{ path }`, `GET /api/frontier/commanders/:id/responses`, `GET /api/frontier/responses/:id` | The API Explorer: asks Frontier's API (`/profile`, `/market`, `/shipyard`, `/fleetcarrier`, `/squadron`, `/communitygoals`, `/journal[/YYYY/MM/DD]`, and the login server's `/decode`, with values shown only for fields known to be safe (an Epic login's answer carries the Epic login's own tokens); 429 with `retryAfterSeconds` within a minute of the last ask), and its kept answers with headers and body (the last 30 per commander, until EDJT restarts) |
| `GET /api/frontier/squadrons` | The commanders' squadrons as Frontier's `/squadron` last described them (`frontier_squadrons`): details, bank, open applications (names and when), and the commanders in each with their rank from the journal |
| `POST /api/frontier/carriers/:carrierId/refresh` | Asks Frontier for a new copy of the carrier now (and `/market`, if the commander asked through last docked there): `/fleetcarrier` through a logged-in owner, or `/squadron` through a logged-in member of a squadron carrier's squadron. `{ isRefreshed, takenAt, freshFrom }`. For `/fleetcarrier`, nothing is asked while the last copy is under an hour old (`freshFrom` says when it can be); 400 `no-login` without such a commander, `waiting-for-game` when only an Epic one waiting for the game is, 429 within a minute of the last ask |
| `POST /api/update/check` | Check GitHub for a newer release now |
| `GET /api/commanders` | Commander list |
| `GET /api/journals`, `/api/journals/summary`, `/api/journals/last-entry`, `/api/journals/:id/entries` | Journal files, counts, active files, the newest entry's time, raw entries |
| `POST /api/sql` `{ query }` | Raw SQL on a read-only connection (max 1000 rows, stopped after 60 s, one at a time: 409 while another runs); `GET /api/sql/schema` |
| `GET /api/events` | Server-sent events: `journals`, `stats`, `scan`, `statsBuild`, `compression`, `chat`, `clock`, `notes`, `ticks`, `adjustments`, `hauling`, `shipStatus`, `carrierTarget`, `afkMonitor`, `frontier` |
| `GET /api/stats` / `POST /api/stats/rebuild` `{ module? }` | List or rebuild stat modules |
| `/api/stats/commanders` | Profiles, ranks, ship, game mode |
| `/api/stats/travel/{locations,summary,jumps,filters,map,top-systems,docks,docked-places}` | Location; normal / supercharged / synthesis / taxi / carrier jumps with ship, star class and system details; filter choices; the galaxy map's jumps (systems listed once, oldest first); docks, each or one row per station or carrier (with where a carrier is now) |
| `/api/stats/assets`, `/api/stats/assets/:commanderId` | Credits, fleet, modules, materials, locker, cargo |
| `/api/stats/carriers`, `/jumps`, `/transactions`, `/orders` | FC/SFC details and history (jumps, bank transfers, every trade order set, changed or cancelled), commander carrier status; trade orders with what was left on them at the newest carrier snapshot (`carrier_snapshots`: Market.json as it's written, or Frontier's `/market`, `/fleetcarrier`, or `/squadron`; `market_seen_at`, `market_seen_source`, and each order's `leftAt` and `leftSource`), and `hold`, the carrier's hold by commodity from Frontier's newest `/fleetcarrier` or `/squadron` copy plus the commanders' own cargo moves there since (null without one) |
| `/api/stats/commodities/{trades,totals,list}` | Commodity purchase/sale history and totals |
| `/api/stats/fuel-deposits/{deposits,totals}` | Carrier depot tritium deposits; `deposits` with `includePossiblyFull=true` also lists stops where the depot was possibly full already (`is_possibly_full`, no amount or total) |
| `/api/stats/markets` | Known stations/carriers (resolves market ids to names), with the system a carrier's market was last known in and the system it was last seen in (also counting its signal or dropping in at it) |
| `/api/stats/mining/{status,summary,timeline,filters,sessions,cores,cores/summary,commodities}` | The live mining panel's session (with the rock being collected, hold and limpets, the Rhino's hold and tank size, and `pausedUntil` while a session that left its ring or docked the Rhino can still carry on); tonnes by method, cores, losses and the game's mining profits; tonnes over time; filter choices; sessions, cracked cores (`session=` for one session's), and their summary; tonnes by commodity (`method=`) |
| `/api/stats/hauling/projects`, `/projects/:key` | Hauling projects (found and the user's own, `hidden=true` for hidden ones too), and one with its trips |
| `POST /api/hauling-projects`, `PUT`/`DELETE /api/hauling-projects/:id`, `PUT /api/hauling-project-overrides/:key` | The user's own hauling projects `{ title, commanderId, startAt, endAt, replacesKey? }` (`replacesKey`: a found project it replaces, which is hidden); renaming, finishing or hiding a found one `{ title?, isEnded?, isHidden? }` |

Most list endpoints accept `commander=<id|all>`, `search=`, `period=24h|7d|30d|90d|1y` or `from=`/`to=`, `sort=`, `order=asc|desc`, `limit=` and `offset=`.
