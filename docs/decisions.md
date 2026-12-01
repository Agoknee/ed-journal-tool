# Decisions

Why EDJT is built the way it is: one entry per decision that spans files, or that would otherwise be undone. Newest areas last. Each says what was decided, why, and where it lives.

## Storage

### Every journal entry is kept, compressed
The database stores every journal line, not just what the stats need, so new stats can be built from history and journal files can be deleted once read. Lines are deflated against a dictionary trained on the user's own entries (`src/database/entry-compression.mjs`); each rewritten entry is checked to decompress exactly before it's saved. A new database gets its dictionary after the first scan, once there are enough entries.

### Downgrades work unless a migration says they can't
`src/database/schema-version.mjs`, `migrateDatabase` in `src/database/database.mjs`. The database records two numbers: its schema version (raised by every migration) and the oldest schema version that can still use it (raised only by a migration older code can't cope with, such as stored data it can't read or a constraint its inserts would break). An EDJT whose schema version is below that refuses to open the database, saying which version changed it, instead of crashing or building wrong stats. Across ordinary changes, downgrading keeps working. Refusing every newer database would have blocked downgrades that are harmless. 0.5.0 and older don't check, and those from before entry compression can't read a newer database at all.

For an older EDJT to keep working on a newer database, and the newer one to tidy up after it:
- New columns are nullable or have a default, so an older EDJT's inserts still work.
- Migrations check what the database has, not its schema version, and fill in values on every start, not only when the column is added. Rows an older EDJT added during a downgrade lack them (`is_legacy` is the example).
- The schema version is kept through a database reset: the tables keep their shape.

### Settings live in `settings.json`, not the database
`src/settings/settings-store.mjs`. The dashboard's SQL tool can read every table, which would expose the password hash, and deleting `journals.db` to start afresh shouldn't lose settings. New settings are added to `SETTING_DEFINITIONS` (default + check); the app's own values (password hash, session key) are kept apart and never sent to the client.

### The data folder is created at startup
On a new system nothing else creates `%LOCALAPPDATA%\edjt` before the first write (the background exe's log came first and failed). `ensureDataDirectory()` runs before anything else; the smoke test runs each executable against a data folder that doesn't exist yet so this can't regress.

### Resetting the database is done in place
`createDatabaseReset` in `src/app.mjs`, `src/database/database-maintenance.mjs`. EDJT can't restart itself in every mode it runs in (console, background with the tray, systemd service), so a reset pauses what uses the database (the journal watcher finishes any file it's reading), empties every table and shrinks the file, forgets what was remembered of the old data (stat processors, Status.json's commanders, and every connection's compression dictionaries — the SQL tool's would otherwise decode new entries with the old one), then reads the journals again. By default a copy is kept first (`VACUUM INTO`, after checking for disk space); if it can't be made, nothing is deleted. Strong confirmation (typed `RESET`, the password from other devices); refused while scanning, building or compressing.

### The main connection reuses its prepared statements
`cacheStatements` in `src/database/database.mjs`. Routes and updates call `database.prepare()` each time they run (about 300 places). A statement keeps memory outside the JavaScript heap that's only given back when the garbage collector frees it, and the collector doesn't count it, so compiling anew each time kept memory higher than it needed to be (and compiling costs more than reusing). So `prepare()` on the connection `openDatabase` returns hands back the statement already compiled for the same SQL, keeping the 1000 used most recently. Safe because every use runs its statement to the end at once and none changes a statement's options. The raw SQL tool's read-only connection isn't cached: it changes its statements' options, and its SQL is whatever was typed.

### Large jobs work in SQLite, not on arrays of rows
Putting entries back in time order (`src/journals/entry-order.mjs`) sorts in SQL and keeps just the moved ids in a typed array: as JavaScript objects, every entry since an old journal took over a gigabyte, for the same speed. Do the same in anything else that goes through most of the entries at once. The WAL file is capped at 32 MB (`journal_size_limit`), because such jobs grow it to their size and SQLite never shrinks it otherwise.

## Access

### The password is only for other devices
`src/server/auth.mjs`. On the computer running EDJT nothing is asked; with no password set, other devices can't use it at all. "Local" means arriving over loopback *and* addressed to `localhost`/`127.0.0.1`/`[::1]`, so a web page can't pass as local by pointing a name at 127.0.0.1 (DNS rebinding). scrypt hash; 30-day HttpOnly SameSite=Strict cookie signed with a key that changes with the password (changing it logs every device out); 5 wrong passwords lock an address out for a minute; non-GET requests from other origins are refused.

### Plain HTTP, for now
The password crosses the network unencrypted, and browsers won't install a PWA or run a service worker except over HTTPS (or on localhost). Open: whether EDJT generates its own certificate authority (installed once per phone), takes a certificate the user provides (mkcert, Tailscale), or both. Plain self-signed certificates don't work: service workers refuse them even after clicking through.

### HTTPS through a reverse proxy counts only from proxies named with --trust-proxy
`src/server/auth.mjs` (`isSecureRequest`), `--trust-proxy` in `src/cli.mjs`. Changing the password, resetting the database (both send the password from another device), and changing reporting services and API keys need a secure connection: local (it never leaves the computer), or HTTPS. Over plain HTTP from another device they're refused, not just warned about; logging in isn't, or other devices on a home network couldn't get in at all. EDJT only knows a connection was HTTPS from the proxy's `X-Forwarded-Proto`, which any device could send itself, so it's believed only from addresses given with `--trust-proxy` (Express's "trust proxy"); there's no default and no "trust all". Loopback isn't trusted by default either: a proxy on the same computer that also serves plain HTTP and passes the browser's header through would let anyone claim HTTPS. Separately, a request carrying `X-Forwarded-For` or `Forwarded` is never local, so a proxy on the same computer that rewrites `Host` to `localhost` doesn't make every device behind it "this computer".

## Running on Windows and Linux

### Journal folders are found unless given
`src/journals/journal-locations.mjs`, `watchForJournalFolders` in `src/app.mjs`. Without `-j`/`--journaldir`, the usual places are searched: one on Windows; on Linux, where the game runs under Proton or Wine in many possible places, Steam libraries from `libraryfolders.vdf`, Flatpak and Snap Steam, Heroic, Lutris, Bottles and Wine prefixes. `-j` (repeatable, which the Linux installer passes on) gives the folders instead, and nothing is searched.

When no folder is there at startup, the app starts anyway, says so on the dashboard, and checks every minute (searching again, or with `-j`, checking the given folders) until one is found; then it reads them and stops checking. Once a folder has been found, nothing more is searched: a journal folder appearing later elsewhere (another Steam library) needs a restart.

Separately, every minute for as long as the app runs, it checks that each journal folder it reads is there (`watchForReturningFolders`): a `-j` folder missing at startup while another is there, or a synced folder that was unavailable, gets the file watcher pointed at it again once it appears, and is read (the watcher doesn't notice a folder appearing where there was none). Such a folder stays in the list meanwhile, unreadable, so the journals stored from it aren't marked missing.

### The Windows exe runs in the background with a tray icon
`src/windows/background.mjs`, `tray.mjs`. Started normally it starts a hidden copy of itself (logging to the data folder) and exits once that's up, so no console window stays open; `--console` keeps it in the console. A packaged exe started from itself runs as plain node, so it's given its entry script first.

### The tray icon is a small program of its own
Windows names a tray icon after the program showing it; a hidden PowerShell would be listed as "Windows PowerShell". So a tiny C# program (`tray.cs.mjs`) is compiled once with the C# compiler every Windows 10/11 has (.NET Framework 4), into the data folder at a fixed path (Windows remembers a tray icon's settings by path). If that fails, PowerShell shows the icon instead.

### Linux: a self-extracting installer, and an optional service
`scripts/linux-installer.sh` (a real shell script with placeholders, so it isn't quoted inside JavaScript). Installs for the user (no root) with a menu entry. `--service` runs it as a systemd user service, the way to keep it running on a Steam Deck in Game Mode; the installer suggests lingering then.

## CI and releases

### Release on merge, as a draft
`.github/workflows/release.yml`. GitHub won't let you approve your own PR, so "on approval" would never fire on a one-person repo; merging is the go-ahead. The release is a draft (executables, checksums, provenance attestation, commits since the last tag); publishing it creates the tag. A later merge with the same version replaces the draft.

### `no-release` instead of always raising the version
Documentation, CI and dependency PRs needn't make a release. They're labelled `no-release` (Dependabot's are, by config): the version check passes and merging releases nothing. Note the version check compares against the highest `v*` **tag**, i.e. the last *published* release — drafts have no tag.

### The version check is its own workflow
`.github/workflows/version.yml`. A PR opened with a label started two Checks runs at once, and the cancelled one reported "Checks passed" as failed. Now only this small workflow reruns on label changes; it reads the labels when it runs (not from the event), and its runs aren't cancelled. The ruleset requires both "Checks passed" and "Version raised".

### One build workflow for checks, releases and manual builds
`.github/workflows/build.yml` is called by the PR checks and the release, and can be run by hand for any branch (then the version gets the commit added, `0.4.0+abc1234`, so it can't pass for a release). It runs `npm run dist`, then the smoke test on each executable as on a new system, the Linux one also through its installer, and the Windows one in its console and in the background.

### Dependabot's PRs go to `develop`, and only they are checked there
`.github/workflows/checks.yml`, the repository's default branch. Work flows `develop` → `main`, so `develop` is the default branch and Dependabot's PRs (which go to the default branch) reach `main` with the next release instead of landing there on their own. Checking every PR into `develop` used too much runner time, so Checks runs there only for PRs Dependabot opened: each job repeats the condition, so skipped jobs start no runner. Runs started by hand are always checked.

### Actions pinned to commits
Tags like `@v4` can be moved by whoever controls the action (as happened to tj-actions/changed-files), and the release job can write releases. Every action is pinned to a full commit SHA with the version in a comment; Dependabot moves the pins.

## Stats

### Cargo is tallied, checked against the game's totals, and Cargo.json read when it's asked for
`src/stats/cargo.mjs`, kept by the inventory module; Mining & Cargo reads it from there. The journal lists the whole hold only at login; after each change it writes a Cargo event with just the tonnes and puts the list in Cargo.json, which holds only the latest. So the events that load or unload cargo are tallied, and the cargo is exact while the tally adds up to each Cargo total, otherwise shown as approximate. That's checked at every Cargo event, not given up on until the next full list: the game sometimes writes Cargo just before the change it belongs to (two limpets launched at once, a construction depot delivery), so a one-off difference is put right by the next one. Cargo.json is read when the cargo is asked for, and used only if its timestamp, vessel and tonnes match the latest Cargo event: reading it while building stats would give a rebuild a different answer from live play, and could race the game writing it. Checked against the full journal history of eight commanders: the tally matched 90% of Cargo totals, and 98.7% of the game's full lists when it claimed to be exact; most of the rest are changes the journal never mentions (a 788 t hold filled with no purchase logged).

## Dashboard

### Progress is shown for every long step
Scanning, building stats and compressing entries each have a banner, from `scan`, `statsBuild` and `compression` updates (also in `/api/status` for a page opened midway), sent at most every second. Small stats updates while playing aren't shown, so nothing flickers.

### Requests share results and refresh by topic
`client/src/hooks/use-api.js`. Components asking for the same thing share one request for a few seconds. Each request names the live-update topics it refreshes on; the server announces changes per topic (and per stat module), so only what changed refetches. The shared result's key includes the topic **names** as well as their counts: keyed by counts alone, the clock warning (refreshing on `clock`) was handed a status the scan banner (on `scan`) had fetched before the clock was checked.

### Reconnecting refetches everything
`client/src/hooks/LiveUpdatesProvider.jsx`. Whatever the server announced while the live updates were down (a restart, typically) was missed, so a reconnect bumps a counter every request includes, and drops progress from before. The browser gives up on a stream that gets an answer other than the stream; then it's opened anew after a few seconds (and the login checked again, so a device whose session ended gets the login screen rather than endless retries).

### While EDJT can't be reached, keep what's on screen
`client/src/api.js`, `hooks/use-api.js`, `components/ui.jsx`. Once the stream has been down for 4 seconds (a restart takes about that) `isUnreachable` turns on, and the banner, the sidebar status, the sections and the tables all go by it. Requests that fail because EDJT doesn't answer throw `UnreachableError`; sections keep the data they had and the banner explains, sections without any say "Not loaded yet" (including ones waiting on another request's answer, which never start). The last response per URL is kept in memory (8 MB of JSON, least recently fetched first) so a page opened again shows its data at once. Not kept in IndexedDB: it works over plain HTTP, but with EDJT down the page itself can't load to read it — that needs a service worker, so HTTPS (see Access). Open the pages you'll want before EDJT goes away.

### The galaxy map replays on the graphics card
`client/src/pages/travel/galaxy-scene.js`, `src/stats/modules/travel.mjs` (`/map`). three.js, loaded only when the map is opened (it's about 600 KB). Each jump is one line segment whose vertices carry the timeline position they're reached at; the shaders hide what's in the future, so replaying or scrubbing moves one uniform instead of rebuilding geometry, and 250,000 jumps stay smooth. Each jump stores where it started (`from_star_pos`), so a filtered list (supercharged only, say) still draws each jump in the right place rather than joining unrelated systems. The map's response lists each system once and the jumps point at them. The galaxy is procedural (seeded, so it's the same every time) in the game's coordinates, not an image of the game's map. Trails, systems and commander markers blend by "brightest wins" rather than adding up: added, the thousands that overlap in the bubble burned Sol out to a white blob that hid the trails near it.

### The clock can't be synced from EDJT
On Windows a normal user can't start the time service, run `w32tm /resync` or the sync task; on Linux syncing needs polkit authorisation, which a service can't prompt for (and a Steam Deck has no password by default). So the clock warning links to Windows' Date & Time settings ("Sync now" needs no admin) on the Windows computer itself, and says "the EDJT computer" on other devices.

### Updates are checked against GitHub's latest release, hourly, on by default
`src/github/update-check.mjs`, `src/github/github-requests.mjs`. EDJT runs for days in the tray, so a check only at startup would miss releases; hourly is one request well inside GitHub's 60 an hour for unauthenticated clients. GitHub's "latest release" leaves out drafts and prereleases, and each merge into `main` makes a draft, so a release only shows once it's published. Versions compare the semver way, ignoring the `+commit` of a build from a branch. Turning "Check for updates" off stops the requests and hides the banner at once (`SettingsStore.onChange`); hiding the banner is remembered in the browser for that version only, so the next release shows again. EDJT only says an update exists: it never downloads or installs one. The GitHub request code is meant to be shared with the planned off-switch for reporting to EDDN, Inara and EDSM.

## Reporting to EDDN, Inara and EDSM

The research and the plan agreed for it are in `docs/data-networks.md`.

### Messages go through an outbox in the database, from per-service cursors
`src/reporting/reporter.mjs`, tables `report_cursors` and `report_outbox`. Like the stats engine, each service keeps a cursor per commander over `journal_entries`, so EDJT's own history is the queue's source and nothing is lost across restarts; EDMC's EDSM and Inara queues are in memory and lose events on errors. A commander and service without a cursor start at the newest entry, which makes "never send history" one rule: turning a service on, and a database reset (which empties both tables), both start from there. The reporter is stopped during a reset and started after the re-read. Messages are built when the entry is read, so state they depend on (the system the commander is in) is right, and stored without API keys, which are added when sending: the SQL tool can read every table.

### What wasn't seen live waits for the user
An entry from before EDJT started, or read more than 10 minutes after it was written (a journal synced later), is held as a "catch-up" until the user sends or discards it. Inara and EDSM send nothing newer for that commander meanwhile (`waitsForCatchUp`), because an older whole-list update arriving after a newer one could undo it on Inara; EDDN carries on, as its messages stand alone. Market data in a catch-up, or while paused, is dropped rather than held: it goes stale. Pauses are per commander and category (exploration, market, everything else), kept in `settings.json` so they survive a database reset; the held state carries a reason, so "hold until sold" can be added later.

### Reporting settings have their own routes, and only change on this computer
`src/server/routes/reporting-routes.mjs`, `src/reporting/reporting-settings.mjs`. Turning services on and API keys can only be changed over a secure connection (local, or HTTPS; see "HTTPS through a reverse proxy" above): EDJT serves plain HTTP, so a key typed on another device would otherwise cross the network unencrypted. Pausing and the catch-up decision work from any logged-in device. They're kept in their own part of `settings.json` (not `SETTING_DEFINITIONS`, which any logged-in device can change through `PATCH /api/settings`), under each commander's key (the Frontier ID), so a renamed commander keeps them.

### API keys are encrypted: DPAPI on Windows, a key file elsewhere
`src/settings/secret-store.mjs`. EDJT has to decrypt keys by itself to send unattended, so encryption only protects `settings.json` on its own (backed up, synced, shared). Windows' DPAPI needs no prompt and only decrypts for the same user on the same computer; it's called through PowerShell with base64 both ways, since Windows PowerShell reads standard input in the console's code page. Elsewhere, AES-256-GCM with a random key in `~/.config/edjt/secret.key`, outside the data folder so a copy of the data folder doesn't carry it. No Linux keyring: it can prompt, needs extra packages, and isn't there for a service. A key that can't be decrypted reads as not set and the user is asked again. Decrypted keys are cached for the run (DPAPI takes about half a second). For comparison, EDMC, EDDiscovery and EDDI store keys unencrypted.

### Changes are tried in a test copy that reports to stand-ins
`src/reporting/endpoints.mjs`, `src/reporting/mock-servers.mjs`, `scripts/test-copy.mjs`, `scripts/restart-dev-server.mjs`. EDJT run from source is used for playing too, so it reports to the real services like the executables; going by "packaged or not" would have stopped that. Instead, changes are tried in a second EDJT (`npm run start:test`, `restart:test`, `stop:test`): a copy of the database and settings in a scratch folder (which the rule against trying things on the real database needs anyway), on port 4269, with no tray icon, started with `--mock-reporting` so every report goes to stand-ins it runs itself (so restarting it can't leave them behind), which record what they get. It runs in the background like the dev server, through the same restart script, which tells the two apart by `--mock-reporting` and never stops the other one. The data folder is set with LOCALAPPDATA, through cmd, as WMI starts processes with the user's own environment. Tests start their own stand-ins. `--mock-reporting` is a command-line option for testing EDJT itself, not a setting: there's no user setting for addresses or for forcing EDDN's test schemas. EDDN went from test schemas to live everywhere at once (`EDDN_USES_TEST_SCHEMAS`, 2026-11-29, after stage 2 in `docs/data-networks.md`), source included, since EDJT from source is played with.

### A remote off-switch on its own branch
`src/github/kill-switches.mjs`, `.github/rulesets/killswitches.json`. A file on the `killswitches` branch can stop a released version from sending to a service, sending an event, or sending certain fields, without waiting for users to update (EDMC has the same). Its own branch because a merge into `main` makes a release; the ruleset stops it being deleted or force-pushed. Read hourly, since EDJT runs for days. If it can't be read, nothing is blocked.

### EDDN messages are built from each schema's own field list
`src/reporting/eddn.mjs`, checked against EDDN's schemas copied into `test/fixtures/eddn-schemas` (validated with ajv, a development-only dependency). Most EDDN schemas refuse any field they don't list, so a field the game adds later would make EDDN refuse the message; EDMC removes known fields instead. Only `journal/1` (which allows extra fields) is built by removing the listed personal ones. Where the sources disagree, EDJT follows EDDN's docs over EDMC: `odyssey` is left out when LoadGame doesn't say it, location is checked by name as well as address, mismatched FSS signals are dropped one by one, 426 is never retried. Other choices:
- The game version and build come from each journal's own `Fileheader` entry, untrimmed (the ingester trims the build it stores).
- `CodexEntry` gets a `BodyName` only when its own `BodyID` is the body the journal says the commander is at (ApproachBody, Location). EDMC uses Status.json, which a reporter working from stored entries can't line up with an event.
- Companion files (Market.json and the rest) are read when the entry is read, and only used if their event, timestamp and market match it; a market, outfitting, shipyard or bartender list unchanged since the last sent for that market isn't sent again.
- Not sent: anything while crewing for another commander, the Legacy client's journals, ScanOrganic (not on EDDN's live branch yet).
- Messages are stored without `/test`, which is added when sending (all of them until EDDN switches to live, then only beta game data), so switching needs no rebuild. They're sent one per request, one after another over one connection, a batch per turn; a failure that should be retried leaves the rest of the batch untried rather than counting it as a try.

### Inara gets one outbox row per Inara event, collapsed when sending
`src/reporting/inara.mjs`, `src/reporting/companion-files.mjs`. Inara's API isn't a journal API, so each journal event is turned into Inara's own calls when it's read, one outbox row each, so pausing, catch-up, retries and the 30-day limit work per event like EDDN's. Inara asks not to send the same things over and over: whole-list updates (materials, cargo, ship locker, a loadout, stored modules) are only built when the list changed since the last built (fingerprints in the cursor state, cleared at each session's `Commander` event so a session sends the profile once), and rows sharing a `collapseKey` are collapsed when sending, the older ones skipped as replaced. Materials are tracked from the session's `Materials` event and the events that change them, capped at each grade's storage limit, and sent whole. Suit loadouts are kept whole in the cursor state and sent whole on any change (equipping, removing, renaming, a weapon upgraded), as EDMC's partial updates lose renames and removed weapons. A friend coming online is added once a session, since the journal never lists friends. A session starts at `Commander`, not `LoadGame`: the game writes `Materials` between the two, so starting at `LoadGame` lost the materials and every change after them went unsent until the next login. Credits only at session start (LoadGame's, with Statistics' wealth): the journal misses crew wage cuts, and Inara says not to send credits unless sure. A request-level error stops the commander's Inara reporting and leaves the events waiting: Inara's docs only describe it for a refused login, and retrying a bad key is what gets keys invalidated. `isBeingDeveloped` (`INARA_IS_BEING_DEVELOPED` in endpoints.mjs) stayed true until checked with real commanders (off since 2026-11-30; the test copy still sets it). Community goals waited for that, since Inara ignores them while it's set and a goal sent changes it for everyone: the game writes a `CommunityGoal` entry every few minutes during a goal, with new totals nearly every time, and keeps writing a finished goal for weeks, so the commander's progress is sent when it changes and the goal when anything but its totals changes, or with new totals at most once an hour; remembered across sessions. Over the user's journals that's 3,103 goal and 415 progress updates, where sending each entry (as EDMC does) would be 26,887 of each. Where Inara's docs give no journal mapping, EDMC's plugins/inara.py is followed, without its known slips (the Thargoid check, the drop-ship flag's spelling, engineer stages).

### EDSM gets journal lines as written, and only goes to the stand-ins until checked
`src/reporting/edsm.mjs`, `src/reporting/endpoints.mjs` (`EDSM_SENDS_LIVE`), the reporter's `canSend`. EDSM's journal API takes journal lines "without any modification" plus the transient state fields its page lists, so EDJT sends each line as stored with those added, as of that line. EDSM's discard list is read from EDSM (every 2 h, and again after a 304), with a built-in copy of its frequent events until then: building skips them, and sending skips what the current list has. A request carries one game version and build (they're request fields), taken in order up to the first change, so the flight log never goes out of order. A service can say it isn't ready for where reports go (`isReady`): EDSM sends only with `--mock-reporting` until `EDSM_SENDS_LIVE`, and elsewhere keeps its place in the journals and shows as not sending yet, so nothing from before is sent when it goes live.

### A service turned on mid-session first reads the session so far
`src/reporting/reporter.mjs` `startCursor`, a service's `primeState` (services.mjs; EDSM's in edsm.mjs). Turning a service on starts after the newest entry, so nothing from before is sent; but EDSM's transient fields come from events written early in a session (the ship from `Loadout`, the system from `Location`), and turning EDSM on mid-session is the usual case (adding a first key does). The test-copy session found every event going out with `_shipId: null`. So a service with `primeState` reads the commander's newest journal file up to that entry into its cursor state, building nothing. Inara has none: its state is what was sent (fingerprints, the session's materials), and priming it would hold back the profile it should send at the next login.
