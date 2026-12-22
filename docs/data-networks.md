# Sending journal data to EDDN, EDSM, Inara and others: research notes

Research from 2026-11-25 (last updated 2026-11-29) into what EDJT would need in order to send journal data to the Elite Dangerous data networks. It covers each network's rules, how to avoid overloading their servers, and how existing tools let users hold data back. What's been built so far is in [Plan for EDJT](#plan-for-edjt).

How much to trust each part:
- **EDDN and Inara:** read from their own documentation. EDDN's signing comes from its live server, the status page and other apps' source code, because the public repository doesn't show it. Inara ignoring EDDN data from unapproved apps comes from its operator's forum posts.
- **EDSM:** read from EDSM's own API pages, saved by hand because Cloudflare blocks automated browsers. Rate-limit handling and batching habits come from EDMC's and EDDiscovery's source code.
- **Tool behaviour** (EDMC, EDDiscovery and the others): read from their source code.

## The networks

- **EDDN** (Elite Dangerous Data Network, run by EDCD) is a relay. Uploads need no account. Listeners subscribe over ZeroMQ at `tcp://eddn.edcd.io:9500`. Spansh, EliteBGS, Ardent, the EDCD tick detector and DCoH (Thargoid war tracking) only listen; they have no upload API of their own.
- **EDSM** and **Inara** take uploads directly, using an API key each commander creates on that site.
- **EDAstro** takes batches of raw journal events, no key needed.
- **Canonn** (science research group) takes raw events through its own API, no key needed.
- **IGAU** used to take codex entries; uploads were removed in 2023 because EDDN, EDSM and Spansh now carry that data.
- **BGS-Tally**, **Raven Colonial** and **FCMS** (Fleet Carrier Management System, run by the Fuel Rats) have their own APIs, each with its own key.

Rules every network shares:
1. Never send beta data as live data.
2. Never send Legacy data (game version below 4.0, the Horizons 3.8 client) to Inara or EDSM.
3. Never send personal data to EDDN.

## Comparison

| | EDDN | EDSM | Inara |
|---|---|---|---|
| Endpoint | `POST https://eddn.edcd.io:4430/upload/`. JSON. HTTP/1.1 only. Trailing `/` required | `POST https://www.edsm.net/api-journal-v1`, JSON body or form fields | `POST https://inara.cz/inapi/v1/`, JSON, not compressed |
| Sign-up | None needed today. Some apps now sign uploads with a key EDDN issues; see [Signing](#signing). Use `/test` schemas while developing. Questions go to the `#eddn` channel on the EDCD Discord | No app registration. Each commander needs an EDSM name and API key | The app name must be approved by Inara's owner first. **`ED Journal Tool` was approved by 2026-11-28.** Each commander needs a personal key. Inara also ignores EDDN data from apps it hasn't approved |
| Batching | One message per request | A JSON array of events. EDDiscovery sends up to 200 | One request holds many events |
| Pacing | No stated limit. Wait **at least 1 minute** before any retry | Follow the `X-Rate-Limit-Remaining` and `X-Rate-Limit-Reset` headers | "be polite". EDMC sends at most once every 35 s |
| Old data | Each listener decides what's too old; senders have no limit | Backfilling is accepted | **Event timestamps must be no older than 30 days** |
| Beta | Send to the `/test` schemas | Never | Never |
| Legacy | Accepted. Listeners filter on `gameversion` | Never | Never |
| Multicrew (crew on someone else's ship) | EDMC sends nothing while crewing | Never | Never |

## Where each site gets its data

Checked 2026-11-25. In short, galaxy data (systems, bodies, stations, markets, factions) reaches all three sites through EDDN. Commander data never goes through EDDN: each site that has it takes it through its own API or Frontier's.

### EDSM
- **From EDDN**, per its published listener, [EDSM-NET/EDDN-Events](https://github.com/EDSM-NET/EDDN-Events) `EDDN.php`. The live site may have moved on from this code. It reads only these schemas, and ignores `/test`:
  - `journal/1` `FSDJump` and `Location`: system coordinates, system information and factions; Powerplay too on `FSDJump`.
  - `journal/1` `Docked`: the station, its information and services.
  - `journal/1` `Scan`: body data, with no commander attached.
  - `commodity/3`, `shipyard/2`, `outfitting/2`: markets, ships and modules for sale. `blackmarket/1` is accepted but not handled.
  - Every other journal event on `journal/1` is logged as unknown, and none of the newer per-event schemas are read. That covers `fssdiscoveryscan`, `fssallbodiesfound`, `fssbodysignals`, `fsssignaldiscovered`, `codexentry`, `approachsettlement`, `navbeaconscan`, `navroute` and `scanbarycentre`.
  - Messages from blacklisted software are dropped.
- **From its journal API**, which needs the commander's EDSM key: everything tied to a commander. That's the flight log, credits, ships, ranks and missions, but also the commander's side of the galaxy: who discovered and mapped a body first, body counts, codex entries (see the EDSM section below).
- **So:** EDDN alone keeps EDSM's systems, factions, stations and markets current. Discoveries credited to a commander, and every commander page, need the journal API. EDSM's `Alias` repository says it talks to "Frontier cApi and Journal", but what EDSM pulls from Frontier wasn't found.

### Inara
Inara's owner, in the [Inara API thread](https://inara.cz/elite/board-thread/7049/?page=36) (2022):
- **Galaxy data:** "The settlements, stations, star systems, etc. aren't updated via API. It gets updated via EDDN ... and on direct journal imports via 'Import game data' on your CMDR page."
- **Markets:** "From the EDDN network". Tools send them when the in-game market screen opens.
- **Commander data:** two ways. One is the Inara API, "almost real-time", from EDMC, EDDiscovery, EDDI and the like. The other is Inara pulling the commander's journals from Frontier's servers, after the commander links a Frontier account: "auto-updates once a day", or by hand with a button. Those imported journals also update the galaxy.
- Which EDDN schemas Inara reads isn't published. System pages show stations, bodies (with no discoverer shown), factions with influence, and Powerplay. "Traffic" counts Inara commanders, so it comes from commander data.

### Spansh
- **Galaxy data from EDDN**, in its developer's words: "My site doesn't need EDSM, just the EDDN part" ([forum, 2023-12-28](https://forums.frontier.co.uk/threads/elite-dangerous-index-spansh-co-uk-neutron-highway-and-galaxy-search.308674/page-57)). For hotspots to show up, EDMC's "Send system and scan data" has to be on, so Spansh reads exploration events beyond jumps and docking. Exactly which schemas isn't published.
- **Timing** ([same thread, 2024-02-29](https://forums.frontier.co.uk/threads/elite-dangerous-index-spansh-co-uk-neutron-highway-and-galaxy-search.308674/page-57)): station pages update "nearly instantly". Search runs on an index rebuilt each day from the previous night's galaxy dump, so a change can take up to about 48 h to become searchable. The dumps are at https://spansh.co.uk/dumps; `galaxy_stations` is rebuilt at least hourly.
- **Commander data from Frontier:** "Login through Frontier" signs in to Frontier's API (CAPI) and downloads commander data, and probably some journal data. This comes from a user's own use of the site, not from Spansh's docs. Spansh takes no uploads from other tools.

### What a user has to send, and where

| To update... | ...on EDSM | ...on Inara | ...on Spansh |
|---|---|---|---|
| Systems, coordinates, factions, influence and states | EDDN (or the EDSM journal API) | EDDN (or Inara's Frontier import) | EDDN |
| Bodies and scan data | EDDN `Scan` only; the newer exploration schemas need the EDSM journal API | EDDN (or Frontier import) | EDDN |
| Who discovered or mapped a body first | EDSM journal API only | Not shown | Not shown |
| Stations and markets (commodities, outfitting, shipyard) | EDDN | EDDN (or Frontier import) | EDDN |
| Commander profile, ships, credits, ranks, logs | EDSM journal API | Inara API, or Inara's daily Frontier import | The user's own "Login through Frontier"; no third-party tool can send it |

**For EDJT:** one well-formed EDDN upload updates the galaxy on all three sites, and on EliteBGS, Ardent and the rest. Commander data and credited discoveries need EDSM and Inara uploads, each with the commander's own key. Spansh's commander data, and Inara's when the user has linked a Frontier account, come straight from Frontier, and EDJT has no part in them. EDDN hides `uploaderID`, so nothing sent through it can ever be credited to the commander.

## EDDN

Sources: [Developers.md](https://github.com/EDCD/EDDN/blob/live/docs/Developers.md), [journal README](https://github.com/EDCD/EDDN/blob/live/schemas/journal-README.md), [README-EDDN-schemas.md](https://github.com/EDCD/EDDN/blob/live/schemas/README-EDDN-schemas.md), [schemas](https://github.com/EDCD/EDDN/tree/live/schemas).

**Branches.** Developers.md says to use the `live` branch, but in `#eddn` on 2026-07-28 an EDDN developer pointed people to the schema READMEs on [`master`](https://github.com/EDCD/EDDN/tree/master/schemas): "just follow the dos and don'ts in the schema readmes". Neither branch matches what the gateway accepts. On 2026-11-25, `master` was 24 commits ahead of `live` and 7 behind:
- `outfitting-v3.0.json` (the "Operations" outfitting) is only on `master`, but the live gateway accepts `outfitting/3`. In `#eddn` on 2026-11-24: "EDDN does accept `outfitting/3` messages as `EDDI` and `EDO Materials Helper` do already send them." The status page showed 587 that day.
- These differ between the branches: approachsettlement, commodity, dockingdenied, dockinggranted, fsssignaldiscovered, the outfitting README, and the relay code and settings.
- ScanOrganic is on a third branch, [`develop`](https://github.com/EDCD/EDDN/tree/develop/schemas): `scanorganic-v1.0.json` and `scanorganic-README.md`, from [PR #230](https://github.com/EDCD/EDDN/pull/230), merged into `develop` on 2026-06-17. The live gateway takes `scanorganic/1` messages (553 that day). `develop` doesn't have outfitting v3, so no single branch holds every schema the gateway accepts.

So read the READMEs on `master`, look on `develop` for any schema that isn't there, and check the status page for which schemas the gateway really takes.

### Will anyone use EDJT's EDDN data?
From `#eddn`: "just because you send to EDDN does not mean anyone will use your EDDN messages. You need provenance and mass to get people to accept them." Listeners' code and their operators' posts bear that out (checked 2026-11-25).

**How listeners decide.** No listener scores senders or builds reputation automatically. Each does one or more of these:
- An **allow-list** of `softwareName`, often with minimum versions. This became common after the Odyssey alpha in 2021. EliteBGS's commit message reads: "Added software whitelisting to EDDN in light of ED Alpha."
- A **block-list** by name, or by name and version, so a buggy release gets cut off rather than the whole app.
- A **Live check** on `gameversion`: major version 4 or higher, or `CAPI-Live-*`.
- **Quirk rules** for one bad version or game build.

Nobody filters on `uploaderID`, and none of them document how a new app gets added. EDDN's own example listener ships with an allow-list, so new listeners tend to copy that pattern.

| Listener | Rule | New unknown app |
|---|---|---|
| **Inara** (closed source) | Allow-list. Artie, 2026-05-15: "only data from well established and tested apps are being accepted - there were too many problems with bugged apps sending incomplete or bugged data in the past". Asked "How does a new app get tested?", no reply by 2026-11-25. In 2016 the operator asked a new app "how many users will be using it?" On 2025-05-07 Inara stopped all data from one unnamed app after a fake station appeared | **Ignored** |
| **EliteBGS** | New listener ([`eddn-software-guards.json`](https://github.com/elite-kode/elitebgs-next/blob/main/eddn-worker/eddn-software-guards.json)) allows only EDMC 4.0.0 and up, EDDiscovery 12 and up, and one test app. Not even EDDI | **Ignored** |
| **TradeDangerous listener** | Allow-list: EDMC 6.0.0 and up, EDDiscovery, EDDLite. Commodities only | **Ignored** |
| **EDDataCollector.net** (PowerPlay Assistant) | "Known well-behaved senders": EDDiscovery, EDMC Windows and Linux, EDO Materials Helper, EDDLite, EDDI. Game version 4.3.3.0 or later. Drops messages more than 5 minutes old | **Ignored**; held data is dropped too |
| **EDSM** | [Block-list](https://github.com/EDSM-NET/Alias/blob/master/BlacklistSoftware.php) by name and version, e.g. EDDI 3.0.1 release candidates and about 30 EliteLogAgent versions | Accepted |
| **Ardent** | Live check only | Accepted |
| **DCoH** (Thargoid war tracking) | Live check, blocked game builds, and quirk rules (e.g. EDDiscovery 15.1.0.0's FSSSignalDiscovered) | Accepted |
| **EDCD Tick Detector** | Live check, and blocks EDDiscovery entirely "due to bad data issues" (2021) | Accepted |
| **Spansh** (closed source) | No public statement found | Unknown |

The apps that keep turning up on allow-lists: EDMC, EDDiscovery, EDDLite, EDO Materials Helper, EDDI.

**What counts as provenance.** Nothing written down. What the evidence points to:
- **Users and history.** Inara asks about user numbers. Allow-lists hold only long-established, widely used apps.
- **Clean data over time.** Inara's 2016 reasoning: "Program itself may be perfect, but the 'weak chain link' is always user in these cases". Bans follow bad releases, and an app can lose trust: Tick Detector's EDDiscovery ban, and Inara's 2025 cut-off.
- **Signing**, from late 2026: only EDDiscovery and EDO Materials Helper so far, with keys issued privately by EDDN. It shows a message came from an app's official build, not a fork. It doesn't build trust for a new app.
- **Being findable.** A stable `softwareName`, `softwareVersion` raised with every change, and the source published, so listeners can see what changed.

**What new apps do.** Recent apps start cautiously and hold their EDDN sending at `/test`:
- **SrvSurvey** (EDDN support in PR #1026, opened 2026-07-28 and still open) makes EDDN opt-in and always uses `/test` schemas, "intentionally not a user setting". It names EDMC as its reference.
- **Directive 47** (issue #1383, 2026-10-20) is off by default, sends `/test` from debug builds, never replays history, and skips events more than 5 minutes old.

**A tool that grades senders.** [eddn-validator](https://github.com/weslocke/eddn-validator) (https://eddnvalid.weslocke.com/, 2026-10) grades any sender's messages against "reference apps": EDMC, EDDiscovery, EDDLite and EDO Materials Helper, each at its last 3 releases. It isn't a gate, but it's a way to check EDJT's messages match theirs before asking anyone for trust.

**What this means for EDJT.**
- Most users who'd want EDJT to send data probably run EDMC or EDDiscovery already, and those already send to EDDN with trust EDJT can't match for years. A second sender adds duplicates, not coverage.
- EDJT's EDDN data would reach EDSM, Ardent, DCoH and the small listeners, but not Inara, EliteBGS or the other allow-lists. Data held back for weeks, like exploration data until it's sold, would also be dropped by listeners that skip old messages.
- **Inara's and EDSM's own APIs are a different matter.** Inara approves API apps within days, and EDSM accepts any app by default. What gets sent there is the commander's own profile: flight log, ships, materials, ranks. That's also where holding data back and "never send" rules matter most.
- So if EDJT sends anything, start with the Inara and EDSM APIs. Leave EDDN for later, or offer it only with a warning that its data may be ignored. If EDDN is added anyway:
  - Use `/test` for a long time.
  - Check its messages with eddn-validator and on EDDN's status page.
  - Ask in `#eddn` about signing.
  - Let users turn it off for any commander whose data EDMC or EDDiscovery already sends.

### Naming: `softwareName` and Inara's `appName`
The `softwareName` values on EDDN's status page on 2026-11-25 (about 100 apps) are mostly full names:
- **Full names:** E:D Market Connector, EDO Materials Helper, Elite Warboard, Elite Nexus, ED Outrider, Field Atlas, Journal Limpet, ED Squadron Manager, ED Live Dashboard, ED Ring Colony Uploader, ED Engineering Companion, Elite Dangerous Data Reporter.
- **Short names**, mostly where the short form is the app's actual name: EDDiscovery, EDDI, EDDLite, EDCAS, EDSMT, EDHUD, EDCH, EDJM.
- EDMC adds the platform: `E:D Market Connector [Windows]`, `[Linux]`, `[Darwin]`.

For Inara's `appName`: EDMC sends `E:D Market Connector`, EDDI sends `EDDI`, and EDDiscovery sends `EDDiscovery`. In each case the name is the one the app is known by.

No app on the page is called EDJT. EDJM and "ED Journal Monitor Decky" are already there.

For EDJT: use **`ED Journal Tool`** for both. It's what the README calls the app, it reads clearly in Inara's app list and on the status page, and "EDJT" sits close to EDJM. Using the same name in both places makes it clear to Inara that they're the same app when asking it to accept EDJT's EDDN data. Pick it once and never change it: listeners and Inara's approval list go by that exact name. A different name for development builds, like "EDJM-Test" next to "EDJM", keeps test traffic apart, though `/test` schemas do that job too.

### Connections
From the EDDN operator in `#eddn`, 2025-03-29:
- Each IP can have at most **50 concurrent connections** to the EDDN server, because "there were constant problems with some senders using a shit ton of concurrent connections".
- "Please ensure that your tool is re-using the established connection properly and is not using an excessive amount of concurrent connections (async requests)."
- An upload refused for this reason looks like a sudden rejection.

For EDJT: send one message at a time over a single kept-alive connection (one HTTP agent with `keepAlive`), never one request per event in parallel. One computer may run several tools at once (EDJT, EDMC, EDDiscovery), and they all count against the same 50.

### Listener examples
[`examples/`](https://github.com/EDCD/EDDN/tree/live/examples) on the `live` branch has reference listeners in C, C#, Go, Java, **NodeJS**, PHP, Perl, Python, Ruby and others. A listener on `tcp://eddn.edcd.io:9500` can watch EDJT's own `/test` messages come back through the relay, which shows what other listeners will receive.

### Testing, and what new senders can expect
From an EDDN developer in `#eddn`, 2026-07-28:
- "As long as you're not sure your app does everything correctly append /test to the schemeref so listeners know it's unreliable."
- "Best thing is to send it to your localhost and record it to find bugs anyways."
- "Keep in mind that it's highly unlikely that major listeners will ever whitelist new unknown senders (until they got a very good reputation.)"

**There's no test gateway.** In `#eddn` on 2026-11-24: "There's no test gateway (well there is, but it hasn't been active in ages). /test is just a flag for the live gateway." Also: "Adding /test when you test something is a must though."
- So testing, and beta game data, go to the live gateway with `/test` on the `$schemaRef`. Developers.md's "beta and dev endpoints exist from time to time" isn't something to count on.
- EDDiscovery still sends beta data to `https://beta.eddn.edcd.io:4431/upload/`. Don't copy that.

What that means for EDJT:
1. **Start with a local capture.** Point uploads at a server on localhost that records each request, and check the messages against the schemas and the fields to remove. This fits the test fixtures: tests can drive the ingester and assert on the captured messages.
2. **Then send to `/test` schemas** on the real gateway for as long as there's any doubt.
3. **Then live schemas.**
4. **Expect the big listeners to ignore EDJT's data for a long time** (Inara certainly; see [EDDN data on Inara](#eddn-data-on-inara)), even once it's on live schemas. Sending still helps listeners that don't filter, such as Ardent. The only way in is a long record of clean data, and EDDN has no feedback after a 200, so EDJT has to check its own messages.

### Request
- **Body:** a UTF-8 JSON object, sent as `Content-Type: application/json`. Form-encoded bodies have been refused since 2022-06-16.
- **Compression:** gzip is optional. If you use it, send `Content-Encoding: gzip`. The 1 MiB size limit applies to the compressed body.
- **Envelope:** `$schemaRef`, `header` and `message`.
  - `$schemaRef` example: `https://eddn.edcd.io/schemas/journal/1`. Add `/test` for testing and for beta data.

### Header
- `uploaderID`: the commander name. EDDN hides it before passing the message on.
- `softwareName`: unique and always the same for this app.
- `softwareVersion`: semver. You **must** raise it whenever the content of the messages you send changes.
- `gameversion` and `gamebuild`:
  - Take both from `Fileheader`. `LoadGame` is allowed, but `Fileheader` is preferred.
  - **Don't strip whitespace** from `gamebuild`. It can end in a space, e.g. `"r289563/r0 "`.
  - If either is unknown, send `""`; never leave it out.
  - Data from Frontier's own API (CAPI) uses `CAPI-Live-<endpoint>` or `CAPI-Legacy-<endpoint>` instead.
- `gatewayTimestamp`: never set it. EDDN adds it.

### Message
- **Required:** `timestamp`, and `event` for journal-based schemas.
- **Odyssey and Horizons flags:** add `horizons` and `odyssey` from `LoadGame`, not `Fileheader`. Never send null. If you can't tell, **leave the key out** rather than sending `false`.

**Rule:** "Uploading applications MUST ensure that messages do not contain any Cmdr-specific data (other than "uploaderID", the "horizons" flag, and the "odyssey" flag)."

### Fields to remove
- Every key ending in `_Localised`, at any depth.
- **Docked:** `Wanted`, `ActiveFine`, `CockpitBreach`.
- **FSDJump:** `Wanted`, `BoostUsed`, `FuelLevel`, `FuelUsed`, `JumpDist`.
- **Location:** `Wanted`, `Latitude`, `Longitude`.
- **Each entry in `Factions[]`:** `HappiestSystem`, `HomeSystem`, `MyReputation`, `SquadronFaction`.
- **Refused by the journal schema itself:** `IsNewEntry`, `NewTraitsDiscovered`, `Traits`, `VoucherAmount`.
- **CodexEntry:** `IsNewEntry`, `NewTraitsDiscovered`.
- **FSSDiscoveryScan:** `Progress`.
- **FSSSignalDiscovered:**
  - Drop mission-target signals (`$USS_Type_MissionTarget`) entirely.
  - Remove `event`, `horizons`, `odyssey`, `TimeRemaining` and `SystemAddress` from each signal.
  - Send them in batches; EDDN issue #152 made this a MUST.

Removing by **allow-list** is safer than by deny-list: a new personal field Frontier adds later is dropped by default. EDDiscovery and the Data Reporter keep only the fields each schema allows.

### Adding location fields
- Add `StarSystem`, `StarPos` and `SystemAddress` when they're missing, taken from the last `Location`, `FSDJump` or `CarrierJump`.
- **MUST:** first check that the event's `SystemAddress` matches that tracked system. If it doesn't, drop the message. Scan events can arrive after the jump (EDMC issue #961).
- EDMC drops `ApproachSettlement` events that have no latitude and longitude.
- EDMC adds `Body` and `BodyType` to `Docked` at planetary ports.
- EDMC adds `BodyName` to `CodexEntry` from Status.json, and `BodyID` only if the names match.

### Schemas
- **`journal/1`:** `Docked`, `FSDJump`, `Scan`, `Location`, `SAASignalsFound`, `CarrierJump`. `CodexEntry` is still in this schema's list, but has its own schema now.
  - Required fields: `timestamp`, `event`, `StarSystem`, `StarPos`, `SystemAddress`.
  - EDDN plans to retire this schema, so prefer an event's own schema where one exists.
- **One schema per event type:**
  - approachsettlement
  - codexentry
  - dockingdenied, dockinggranted
  - fcmaterials_journal
  - fssallbodiesfound, fssbodysignals, fssdiscoveryscan, fsssignaldiscovered
  - navbeaconscan
  - navroute
  - scanbarycentre
- **Station data:** `commodity/3`, `outfitting/2`, `shipyard/2`, and blackmarket.
  - Built from the `Market.json`, `Outfitting.json` and `Shipyard.json` files the game writes next to the journals.
  - Only send when the content has changed for that MarketID.
  - **Commodities:** drop non-marketable items. Do send an empty list, because a carrier clearing its orders matters.
  - **Outfitting and shipyard:** don't send an empty list.
  - Commit history mentions an outfitting v3 schema for "Operations" data.
- Each schema has its own `<schema>-README.md` with its own fields to remove and add. **Read the README for each schema EDJT sends, on `master`.** These notes only cover the journal one in detail.

### Responses and retries
| Code | Meaning | What to do |
|---|---|---|
| 200 | Body is `OK` | Done. Later rejection by listeners is never reported back |
| 400 | `FAIL: JSON parsing`, `Schema Validation`, `Malformed Upload` or `zlib.error`, or plain HTTP was used | **Never retry** unless the message has been fixed |
| 408 | Request timed out | Retry later |
| 413 | Too large | May retry, "but not too quickly or in perpetuity" |
| 426 | `FAIL: Oudated Schema` (sic) | **Never retry.** The app needs an update |
| 503 | Gateway down | Retry later |

- Wait at least 1 minute before retrying anything.
- Don't let one bad message block the queue.
- "No data is better than bad data." "*Delayed* good data is better than degrading the EDDN service for others."

### Signing
EDDN's live gateway runs code that isn't in its public repository, and it now accepts signed uploads. As of 2026-11-25, signing is optional.

**What the live server shows** (checked 2026-11-25, without uploading anything):
- `OPTIONS https://eddn.edcd.io:4430/upload/` allows an `X-Signature` header. The public code's list stops at `X-CSRF-Token`.
- The status page at https://eddn.edcd.io/ has a "Signed today" column: "the message was signed and accepted".
- The public code's `/health_check/` and `/stats/` pages return 404 on the live server.

**Who signs:**

| App | Signs? | Since |
|---|---|---|
| EDDiscovery | Yes, all messages, from 20.0.1 onward | Commit a4619b7c64, 2026-09-13. The message says only "Minor UI fixes" |
| EDO Materials Helper | Yes, all messages | Unknown |
| EDDI | Has the code. Only a test build named "signed-gateway-validation" has signed; release 5.0.5 doesn't | Commit 1348a38837, 2026-09-17 |
| EDMC | No. It sends only `User-Agent` and `Content-Encoding`, and doesn't handle 403 | — |

**How EDDI does it:**
- The signature is HMAC-SHA256 over the exact UTF-8 JSON body, with no timestamp or nonce, sent as `X-Signature` in 64 lowercase hex characters.
- When a 413 makes it retry gzipped, it keeps the signature of the uncompressed body.
- The key is "the original key supplied by EDDN", one per app. It sits in a private, gitignored file. At build time it's turned into XOR-masked code, which hides it only lightly.
- A 403 reply is logged as "EDDN rejected {signed|unsigned} upload (HTTP 403). Check app signing configuration."
- Builds without a key send unsigned.

**How EDDiscovery does it:** `EDDNClass.cs` gets its headers from `VR.VRK.H(text)`. That code is copied in at build time from a private file outside the repository, one per app (EDDiscovery, EDDLite). Without the file it sends no extra headers. The header names aren't public, but `X-Signature` is the only extra one the gateway allows.

**Unsigned uploads are still accepted.**
- About 70 apps appear on the status page. Many small unsigned ones are counted as valid with recent traffic, such as Starlane, "ED Live Dashboard", "elite-web-eddn" and EDAstro.
- In one snapshot, 225,451 messages were valid and 84 failed, so unsigned or unknown senders aren't being rejected in general.

**No public word on what comes next.**
- There's no announcement, documentation or sign-up process. `Developers.md` still asks only for a unique `softwareName`.
- EDDN issue [#210](https://github.com/EDCD/EDDN/issues/210) proposed marking "verified senders" for listeners. It was closed on 2025-03-03: "No interest in doing this."
- Rate limiting by IP (issue #180) was closed the same day: "No interest in a rearchitect."
- Whether the relay tells listeners a message was signed wasn't checked.

**What it's for**, from an EDDN developer in `#eddn`, 2026-11-25: "It's a thing to verify that those messages are from the official apps and not some self compiled forks." Nobody else in the channel had heard of it.

So signing isn't a way for a new app to earn trust. It protects apps that already have it, by letting listeners tell an app's official builds apart from forks built from its public source. It isn't required, and it looks like something offered to established apps.

**Guesses:**
- clonedArtie now commits to and merges in the EDDN repository and may be Inara's operator, Artie. That could explain the server code not being published.
- Listeners that allow-list an app might later accept only its signed messages, so forks using the same `softwareName` are ignored.

**For an open-source app.** EDJT's builds come from a public repository through GitHub Actions. A signing key could only be kept in a CI secret, and it would be readable inside the released program, as EDDI's is. Anyone running EDJT from source, or a fork, would send unsigned. That's what signing is for: telling official builds apart from forks, so it would work as intended.

### Questions for `#eddn`
Something like this, posted in the `#eddn` channel on the EDCD Discord:

> Hi, I'm working on ED Journal Tool (https://github.com/…), an open-source journal reader that may add EDDN uploads. It would let players hold some messages back, e.g. exploration data until it's sold, which could be days or weeks after the event. Is sending messages that late OK, or would listeners treat it as bad data? Should held messages be dropped after some age instead?

The other questions have been answered:
- **Signing:** optional, "to verify that those messages are from the official apps and not some self compiled forks" (2026-11-25). See [Signing](#signing).
- **Beta gateway:** there isn't an active one; `/test` on the live gateway is the way (2026-11-24). See [Testing](#testing-and-what-new-senders-can-expect).
- **Rate limits:** at most 50 concurrent connections per IP (2025-03-29). See [Connections](#connections).
- **`softwareName` and `softwareVersion`:** Developers.md covers them: a unique, unchanging name, and a version raised on every change. See [Naming](#naming-softwarename-and-inaras-appname).
- **Schemas the gateway takes that aren't on `live` or `master`:** `scanorganic/1` is on `develop`.

## EDSM

Source: [API Journal v1](https://www.edsm.net/en/api-journal-v1) (last revised 2022-11-30), read from a PDF of the full page, with every section expanded, saved by hand on 2026-11-25. Cloudflare blocks automated browsers on edsm.net, so updates have to be checked the same way.

- **Request:** `POST https://www.edsm.net/api-journal-v1`, as a raw JSON body or as form/multipart fields. GET is refused.
  - All required: `commanderName` (as registered on EDSM), `apiKey` (from EDSM settings → My API Key), `fromSoftware`, `fromSoftwareVersion`, `fromGameVersion`, `fromGameBuild`, and `message`.
  - `message` is a journal line "without any modification", or a list of them for a batch. Unlike EDDN, nothing is stripped.
  - `fromGameVersion` and `fromGameBuild` have been required since 2022-11-29 so EDSM can tell Live from Legacy. "ONLY THE LIVE VERSION IS ACCEPTED." Since Update 14 EDSM has no Legacy or console support at all.
  - EDMC uses a 20 s timeout and form fields.
- **Discard list:** `GET https://www.edsm.net/api-journal-v1/discard` returns the events EDSM throws away. There's no need to send them. EDSM says the list changes and should be re-read "ideally on software reboot".
  - EDMC sends every event not on the list, so EDSM decides what it gets. EDMC removes `Docked` from the list on purpose; the 2026 page's list doesn't include `Docked` anyway.
  - EDDiscovery re-reads the list every 2 h and keeps a copy built in for until then.
  - The page's copy has about 140 events. Besides those named before (Market, Shipyard, Outfitting, ModuleInfo, Status, Music, docking requests, SendText, ReceiveText, PVPKill, carrier and squadron events, Fileheader, Commander, SupercruiseEntry/Exit, NavRoute, FSSSignalDiscovered, ScanBaryCentre, FSSBodySignals, SAASignalsFound, ScanOrganic), it also covers:
    - Combat and damage: Bounty, FactionKillBond, CapShipBond, UnderAttack, HullDamage, ShieldState, CockpitBreached, HeatWarning, ShipTargeted, Scanned.
    - Surface and vehicle events: Touchdown, Liftoff, ApproachBody, LeaveBody, Embark, Disembark, LaunchSRV, DockSRV, VehicleSwitch.
    - NavBeaconScan, DiscoveryScan, DatalinkScan, MaterialDiscovered, ProspectedAsteroid, AsteroidCracked.
    - Suit loadouts (SuitLoadout, CreateSuitLoadout, SwitchSuitLoadout), Powerplay merits, votes and vouchers, and Colonisation events.
    - EDDiscovery's own synthetic events (EDDCommodityPrices, EDDItemSet, EDShipyard), so clients evidently do send their own made-up events.
  - Fetch it at runtime rather than copying it, because it changes.
- **Transient states:** the page gives the exact JavaScript EDSM expects clients to run, adding these fields to every event: `_systemAddress`, `_systemName`, `_systemCoordinates`, `_marketId`, `_stationName`, `_shipId`. (The earlier notes said `_stationMarketId`; the page says `_marketId`.)
  - `LoadGame` clears system, coordinates and station.
  - `Location`, `FSDJump` and `Docked` set the system, address, coordinates, market ID and station name when present. A change of system clears coordinates, since `Docked` has none. `ProvingGround` and `CQC` clear the system.
  - `Undocked` clears the station.
  - Ship ID comes from `SetUserShipName`, `ShipyardSwap` and `Loadout`; `ShipyardBuy` clears it.
  - `JoinACrew` with someone else as `Captain` stops sending until `QuitACrew`. Both clear the location.
  - When a batch is sent without these fields, EDSM tries to work them out itself; clients that track state should add them.
  - EDMC also sends a `Materials` event built from `LoadGame`, and replaces `BackPack` with the contents of BackPack.json.
- **Batches:** one commander per batch, and one game version and build per batch. EDDiscovery also never mixes data from the journal with data from Frontier's API.
- **Replies:** a top-level `msgnum`, and one per event. The groups are EDSM's own; what to do with each is EDJT's call.

  | Code | Meaning | What to do |
  |---|---|---|
  | 100 | OK | Done |
  | 101 | Already stored | Done; don't resend |
  | 102 | EDSM has a newer version of this message | Done; don't resend |
  | 103 | Duplicate: every event is cached for about 300 s so several tools can't send the same one | Done; don't resend |
  | 104 | Crew session, not the captain; nothing is logged | Done; stop sending until `QuitACrew` |
  | 201, 202, 203 | Commander name or API key missing, or not found | Stop for this commander and tell the user. Retrying won't help |
  | 204 | Software name or version missing | EDJT bug; never retry |
  | 205 | **Software blacklisted** | Stop sending to EDSM altogether. The user needs a newer EDJT |
  | 206 | Request JSON couldn't be decoded | EDJT bug; never retry |
  | 207, 208 | Game version or build missing; 208 means Legacy, which EDSM doesn't support | Never retry. 208 should never happen, because Legacy is gated out first |
  | 301, 302, 303 | Message missing, not valid JSON, or without `timestamp` or `event` | Drop that event |
  | 304 | Event is on the discard list | Drop it, and re-read the discard list |
  | 401, 402 | Category or item unknown. For 402 EDSM says "Try again later" | 401: drop. 402: may retry much later, or drop |
  | 451 | System probably doesn't exist, or was moved | Drop |
  | 452, 453 | Same system already logged just before or just after this visit. A jump A→A is refused; it must be A→B→A. Can come from clocks that don't match between tools | Drop. Don't treat as an error |
  | 500 | Unexpected exception on EDSM's side | Retry later with backoff |
  | 501 | Debug message, normally never seen | Log it |

  - The earlier notes said 5xx means EDSM saved the events to handle later. The page only says 500 is an "unexpected exception", so treat it as a failure.
  - `systemCreated` on a jump means EDSM hadn't seen that system before (from clients' source code).
- **What EDSM does with each event** (the page's "Events" table, about 100 events). It's mostly a record of the commander:
  - **Credits:** most buy, sell, pay, reward and repair events add or subtract credits. `LoadGame` sets credits to the true value.
  - **Cargo, materials and the Odyssey backpack:** kept from `Cargo`, `Materials`, `ShipLocker`, `BackPack` and the events that change them.
  - **Ships and modules:** `Loadout` adds a ship EDSM doesn't know, and sets its value, rebuy and modules. Ship purchases only change credits; "Ship creation is done in the `Loadout` event."
  - **Ranks, reputation, Powerplay, engineers, missions, community goals and statistics.**
  - **Flight log:** `FSDJump` and `CarrierJump`. A `Location` that doesn't match the last known system adds an `FSDJump` for it.
  - **Exploration:** `FSSDiscoveryScan` and `FSSAllBodiesFound` set the body count. `SAAScanComplete` records mapping, `CodexEntry` the codex. `Scan` records first discovery, but EDSM itself only adds the body to its map when the user's "Delay scanned celestial bodies until docked?" setting is off, or the scan is over a month old. So EDSM already holds discoveries back for users who ask, after it has received them.
  - **Crime and death:** `CommitCrime`, `Died`, `SelfDestruct`, interdictions and `USSDrop` are linked to the current system.
  - **`FSDTarget`** fills in a system's ID64 if EDSM didn't have it.
  - **`Friends`** updates friend status on EDSM.
  - **`StartUp`** isn't a journal event; it returns the current system "for ED Market Connector".
  - A few entries are unfinished: `Missions` ("still looking of what to do"), and `RefuelAll` and `RefuelPartial` (fuel level is a TODO).
- **Read-only lookups:** [API Systems v1](https://www.edsm.net/en/api-v1) (last revised 2020-10-06) has nothing about uploads. EDJT could use it to fill in coordinates or permits:
  - `GET https://www.edsm.net/api-v1/system?systemName=…`, with flags `showId`, `showCoordinates`, `showPermit`, `showInformation`, `showPrimaryStar` and `includeHidden`. Hidden systems are typos or renamed systems; `mergedTo` gives the system they became.
  - `GET /api-v1/systems`: several names, or a name prefix. `startDateTime` and `endDateTime` (UTC) can cover at most 3 days.
  - `GET /api-v1/sphere-systems` (radius up to 100 ly) and `GET /api-v1/cube-systems` (size up to 200 ly), centred on a system name or x/y/z.
- **Rate limit:** EDMC sleeps until `X-Rate-Limit-Reset` when `X-Rate-Limit-Remaining` hits 0. EDDiscovery's upload code doesn't check these headers; only its log downloader does.
- **Gating:** nothing in beta, multicrew or the Legacy galaxy. An unknown game version counts as not live.
- **EDSM's own privacy settings** (from forum posts): "Share logbook / flight log / flight log map" and "Delay scanned celestial bodies until docked?".
- **Not on the page:**
  - No app registration step: `fromSoftware` is just a name.
  - No rule against uploading old journals.
  - No stated rate limit. Follow the headers, as EDMC does.
  - No batch size limit. EDDiscovery's 200 is a reasonable cap.

## Inara

Sources: [developer guide](https://inara.cz/elite/inara-api-devguide/), [overview](https://inara.cz/elite/inara-api/), [event docs](https://inara.cz/elite/inara-api-docs/).

### Request
```json
{
  "header": {
    "appName": "...",
    "appVersion": "1.2.3",
    "isBeingDeveloped": true,
    "APIkey": "...",
    "commanderName": "...",
    "commanderFrontierID": "F123456"
  },
  "events": [
    { "eventName": "...", "eventTimestamp": "2017-05-02T17:30:49Z", "eventCustomID": 1, "eventData": {} }
  ]
}
```

- `appName` must be exactly the name approved by Inara.
- `isBeingDeveloped`:
  - Set it to `true` while developing or testing. (An earlier note said new apps start out flagged on Inara's side; Inara's pages don't say that.)
  - It makes `setCommunityGoal` do nothing.
- `APIkey`: the commander's personal key, or the app's generic key for read-only events.
- `commanderName`: always send it with a personal key. Combat events fail without it.
- `commanderFrontierID`: leave it out if unknown.
- `eventCustomID`: optional, and returned in the reply.
- `eventTimestamp`: take it from the journal. **It "shouldn't be older than 30 days."**
- Inara suggests a second Inara account for testing.

### Getting approved
**Done:** Inara approved `ED Journal Tool` as an API app name by 2026-11-28. That doesn't cover EDJT's EDDN data (see [EDDN data on Inara](#eddn-data-on-inara)): on 2026-11-29 EDJT's first live market message (Veach Hub in Atins, 15:30:18 UTC) reached Ardent, which doesn't filter, but Inara's market for that station didn't update. The EDDN whitelist has to be asked for separately.

The developer guide says "please, let me know your app name/identifier you will be using, as it needs to be white-listed first". Its "let me know" link goes to the profile of CMDR Artie, who runs Inara: https://inara.cz/elite/cmdr/1/. **Signed in to Inara, use the button on that page to send Artie a private message.** The button doesn't show to automated fetches, which aren't signed in.

Other ways to reach Inara:
- The **Contact** link in every page's footer, https://inara.cz/elite/policies/#contact, which names an email address "for any inquiries regarding … the Service".
- The forum's [discussion thread](https://inara.cz/elite/board/1/), for general support, bug reports and suggestions. It's public, so it suits a question better than the approval request.

Send this:
1. "Your application name, exactly as it will be send in the requests."
2. "What your application generally does/will do, what you are trying to achieve with it (purely for my information)."
3. "Short application description (will be used in the list for Inara users)."
4. "URL address/homepage of your application where it can be downloaded (if any)."

In the same message, also ask Inara to approve EDJT's EDDN `softwareName` (see [EDDN data on Inara](#eddn-data-on-inara)).

The guide also says:
- "Before sending the application, ensure that Inara's API provides the data you need!" It has no markets, minor faction influence, star systems or stations.
- An app "evidently based on some AI chatbot summary" will be "simply ignored". The requests have to be built from Inara's real API docs.
- "Before you provide your app to users, please be sure everything is working correctly, without any errors" and that no beta data is sent: "it is your own responsibility".
- "Feel free to create an additional account on Inara for development and testing purposes."
- The approval list exists "to identify possible problems and also to provide users a list of applications they may use", not to keep anyone out.

Not on the pages:
- How long approval takes.
- What Inara replies to an app it hasn't approved.
- How to get the app's generic key, which works for the read-only events.

Access can be cut off for apps that "constantly shows high number of errors", that break the rules, or that misuse the API, "like mass data scraping of commanders information, attempts to "spy" on others". Too many requests "may lead to the API key invalidation".

The overview lists E:D Market Connector, EDDI, EDDiscovery and EDDLite as apps using the API.

### EDDN data on Inara
Separately from its own API, Inara ignores EDDN data from apps it hasn't approved:
- Inara's operator, quoted on Inara's forum on 2016-01-17: "Inara has on blacklist all program data coming from EDDN except those using Companion API and are specifically whitelisted. So if any new program appear, it's needs to be added to the whitelist first, as it is on blacklist by default." ([thread](https://inara.cz/elite/board-thread/1/131?page=126))
- 2018-07-12: "I am white-listing apps for EDDN data by default, as there were cases that some apps sent wrong data in the past." ([thread](https://inara.cz/elite/board-thread/1/207784?page=469))
- The Elite Dangerous Data Reporter's README, 2026-10-14: "Inara has not whitelisted this EDDN source yet, so data reported won't show up there for the time being".

No statement was found from Spansh or EDSM about filtering EDDN data by software name. Ardent's collector doesn't filter.

### Rules (quoted)
- "be polite!"
- "Send events in a batch with a reasonable request rate, for example on session start/end and Docked and/or FSDJump events in the journal. Usually it is not needed to do updates more often than that."
- "Do NOT spam the server with events sent one by one in individual requests."
- "Do NOT send the same events and things over and over, send just the actual/new events."
- "excessive amount of requests in a short time may lead to the API key invalidation"
- Apps that "constantly shows high number of errors" can be cut off.
- Send only Live data, never beta or Horizons 3.8.
- "please set reasonable timeouts and retry rates, there is no point to spam retry requests each second"
- Credits: "do not send each minor credits change". Send them at session start and end, on big changes, or hourly.
- Don't send `addCommanderTravelDock` at session start, right after `Location`.

### Replies
- Each event gets its own `eventStatus`, in the order sent:
  - 200: OK.
  - 202: warning.
  - 204: nothing found.
  - 400: error. A failed login cancels the whole batch.
- An empty reply means try again later.

### Events
It isn't a journal API: you turn journal events into Inara's own calls. This is the full list from the event docs page, checked 2026-11-25. EDMC sends most of the "set" and "add" ones; the per-item inventory calls and the two read-only calls are extra.
- **Travel:** `addCommanderTravelDock`, `addCommanderTravelFSDJump`, `addCommanderTravelCarrierJump`, `addCommanderTravelLand`, `setCommanderTravelLocation`.
  - `addCommanderTravelLand` maps to `Touchdown`, `DropShipDeploy` and similar.
  - `addCommanderTravelCarrierJump`: don't set `jumpDistance`, because the journal doesn't give it.
  - Travel events take `isTaxiShuttle` and `isTaxiDropship` for Apex and Frontline Solutions trips.
  - Fields that locate a station take a `marketID`, but `starsystemName` and `stationName` should still be sent in case Inara doesn't know the ID.
- **Ranks and reputation:** `setCommanderRankPilot`, `setCommanderRankEngineer`, `setCommanderRankPower`, `setCommanderReputationMajorFaction`, `setCommanderReputationMinorFaction`.
  - Each takes an array to set many at once. An update older than the stored value is ignored.
  - Minor faction reputation comes from `MyReputation` in `FSDJump` and `Location`. That's one of the fields EDDN messages must drop, so build the two messages from separate copies.
- **Ships and modules:** `addCommanderShip`, `delCommanderShip`, `setCommanderShip`, `setCommanderShipLoadout`, `setCommanderShipTransfer`, `setCommanderStorageModules`.
  - `addCommanderShip` doesn't handle selling or storing the old ship, or credits; send those separately.
  - `setCommanderStorageModules` replaces the whole list; an empty list empties storage.
- **Inventory, whole lists:** `setCommanderInventory`, `resetCommanderInventory`, `setCommanderInventoryCargo`, `setCommanderInventoryMaterials`.
  - Each replaces the whole inventory of that type. Call `resetCommanderInventory` before `setCommanderInventory` for events like `ShipLockerMaterials` that may list nothing.
- **Inventory, single items:** `addCommanderInventoryItem`, `delCommanderInventoryItem`, `setCommanderInventoryItem`, `addCommanderInventoryCargoItem`, `delCommanderInventoryCargoItem`, `setCommanderInventoryCargoItem`, `addCommanderInventoryMaterialsItem`, `delCommanderInventoryMaterialsItem`, `setCommanderInventoryMaterialsItem`.
  - Cargo and materials also change on `MiningRefined`, `ScientificResearch`, `SearchAndRescue`, `Synthesis`, `EngineerCraft`, `EngineerContribution` and others.
- **Credits and statistics:** `setCommanderCredits`, `setCommanderGameStatistics`.
  - Credits: "Do NOT set credits/assets unless you are absolutely sure they are correct". The journal has no crew wage cuts.
  - Statistics replace the whole set, so a partial update erases the rest. The journal's `Statistics` event can be passed as it is.
- **Missions and permits:** `addCommanderMission`, `setCommanderMissionCompleted`, `setCommanderMissionFailed`, `setCommanderMissionAbandoned`, `addCommanderPermit`.
  - Mission events don't change cargo, credits or permits; send those separately.
  - The mission's origin system and station come from the last known location (e.g. `Docked`).
  - Permits from rank promotions are added by Inara itself. The permit list isn't shown on Inara yet.
- **Combat:** `addCommanderCombatDeath`, `addCommanderCombatInterdicted`, `addCommanderCombatInterdiction`, `addCommanderCombatInterdictionEscape`, `addCommanderCombatKill`.
  - Combat events need `commanderName`. Only PvP kills go in `addCommanderCombatKill`.
  - A death with no killer names (a collision) is accepted but not recorded.
- **Suit loadouts:** `setCommanderSuitLoadout`, `updateCommanderSuitLoadout`, `delCommanderSuitLoadout`.
- **Community goals:** `setCommunityGoal`, `setCommanderCommunityGoalProgress`. A journal `CommunityGoal` event can hold several goals; send each one separately, `setCommunityGoal` first.
- **Friends:** `addCommanderFriend`, `delCommanderFriend`.
- **Read-only** (work with the app's generic key): `getCommanderProfile`, `getCommunityGoalsRecent`.

**Collapse repeats** before sending:
- Keep only the newest `setCommanderShipLoadout` per ship.
- Replace queued `setCommanderShip` and `setCommanderStorageModules` events with newer ones.
- Send cargo and materials only when they've changed.

Event names were checked against the docs page. Field names for each event are on that page, along with input examples and "Journal to JSON" examples.

## EDAstro and Canonn

**EDAstro**
- `GET https://edastro.com/api/accepting` returns the event names it wants.
- `POST https://edastro.com/api/journal` takes a JSON array: first `{appName, appVersion, odyssey}`, then the raw events. No key.
- EDDiscovery sends batches of up to 200, 10 s apart.
- EDMC's built-in plugin sends only CarrierStats, CarrierJumpRequest and ScanOrganic, with an allow-list of fields, and is on by default.
  - CarrierJumpRequest reveals where a carrier is going before it jumps.
  - The older standalone plugin made carrier events opt-in "since not everyone may want to submit this data".

**Canonn**
- POSTs `{cmdrName, gameState, rawEvent}` to `https://us-central1-canonn-api-236217.cloudfunctions.net/postEvent`.
  - `gameState` holds the system, coordinates, body, latitude and longitude, beta flag and Odyssey flag.
- The events it collects are partly fixed in the code (exploration, codex, organics, hyperdictions) and partly from a list the server sends (`/whitelist`).

## How existing tools handle it

### EDMarketConnector (EDMC)
Python. Source: [EDMarketConnector](https://github.com/EDCD/EDMarketConnector), in `plugins/eddn.py`, `plugins/edsm.py`, `plugins/inara.py` and `killswitch.py`.

**Never sends history.** At startup it reads the newest journal only to rebuild its state, and doesn't hand those lines to plugins. Only lines written while EDMC is running get sent.

**EDDN**
- **Settings:**
  - "Send station data". Station data is never delayed.
  - "Send system and scan data".
  - "Delay sending until docked".
  - Settings are checked when a message is built, so a queued message is sent even if the setting changes later.
- **Queue:**
  - Every message goes into a SQLite queue, `eddn_queue-v1.db`, before it's sent.
  - Delayed messages stay queued until `Docked`.
  - Retries run 10 s after startup, every 300 s, and 400 ms after `Docked`, at about 2 messages a second.
  - It has no exponential backoff and no maximum age.
- **Sending:**
  - Always gzipped, with a 10 s timeout.
  - 400, 413 and "unknown schema" replies are dropped. Everything else is kept and retried.
- **Bug:** its 426 check tests `429`, so it never tells users their version is too old.
- **Gating:**
  - Nothing is sent while crewing for another commander.
  - Beta data goes to the `/test` schemas. Beta means the game version contains "alpha" or "beta".
  - Legacy data is still sent.

**EDSM**
- Each commander needs a name and key.
- Events are sent on most events. Some are held to go with the next one: module and ship purchases, community goals, and the Scan events following a NavBeaconScan.
- Waiting events are thrown away on a new journal file or a game version change.
- The queue is memory only, with 3 immediate tries and then an error.

**Inara**
- One queue per set of credentials.
- Sends everything waiting at most once every 35 s.
- Removes repeats (see the Inara section above).
- Memory only. Events are lost if a send fails.

**Kill switches**
- At startup EDMC fetches `https://raw.githubusercontent.com/EDCD/EDMarketConnector/releases/killswitches_v2.json`.
- Each entry has a semver range and switch ids, e.g.:
  - `plugins.eddn.send`
  - `plugins.<plugin>.journal.event.<Event>`
  - `plugins.<plugin>.worker.<Event>`
- A switch can stop processing, or set, redact or delete fields by dotted path.
- If the fetch fails, nothing is blocked.
- This lets the developers stop a buggy release from spamming a service or leaking fields without waiting for users to update. The live file's list is empty at present.

### EDDiscovery
C#. Sources: [EDDiscovery](https://github.com/EDDiscovery/EDDiscovery), [EliteDangerousCore](https://github.com/EDDiscovery/EliteDangerousCore).

**Settings**
- Each commander has a switch per network.
- **EDDN is on by default**: "to try and make them send it". EDSM, Inara and EDAstro are off by default.
- Legacy and console commanders can't use EDSM or Inara: "inara/edsm don't want legacy data".
- There's no setting to delay sending, exclude events or protect first discoveries.

**EDDN**
- Live events only, under 24 h old.
- An in-memory queue, one message per request, with a 500 ms gap between sends.
- **No retry.**
- Beta goes to `https://beta.eddn.edcd.io:4431/upload/`, which "hasn't been active in ages" according to `#eddn`, so that data is likely lost.

**EDSM**
- **Backfills.** Each entry has a "sent to EDSM" flag.
- When 500 or more entries are waiting, it asks: send all, the last 24 h, from a date, or nothing.
- Batches of up to 200, at least 100 ms apart.
- Startup events such as Cargo, Loadout, Materials and Rank are held for up to 20 s so they go together.
- 5 tries with backoff from 30 s, doubling each time.
- Never sends beta.

**Inara**
- Live events.
- At refresh, sends the current ship, credits and location if the last entry is under 30 days old.
- A manual "send historic data" sends ships, loadouts and stored modules, at most once an hour. It sets the timestamps to now so Inara doesn't treat them as duplicates.
- Waits 10 s, sends up to 50 events, then waits 30 s.

**EDAstro:** live events only; see the EDAstro section above.

### Elite Dangerous Data Reporter
Python. Source: [Elite-Dangerous-Data-Reporter](https://github.com/YuiYukihira/Elite-Dangerous-Data-Reporter). A young project, last pushed 2026-10-31.

- **What it sends:** EDDN only. `FSDJump` and `Docked` go to `journal/1`, and `Market.json` goes to `commodity/3`.
- **Fields:** kept by allow-list.
- **Silent Mode:** a per-commander switch that stops all sending.
- **History:** a first pass over existing journals sends nothing.
- **Sending:** an in-memory queue, no gzip, no retry.
- **Inara:** its README says Inara hasn't approved it as an EDDN source, so its data doesn't show up there.
- **Gaps:**
  - Always sends `odyssey:false`.
  - Doesn't detect beta.
  - Doesn't skip multicrew.

### Others
- **EDDI** ([EDDI](https://github.com/EDCD/EDDI)) has senders for EDDN, EDSM and Inara.
  - **EDDN:** skips exact duplicates seen in the last 10 minutes, and retries once after 60 s (120 s after a 503).
  - **Inara:** syncs every 5 minutes, or 60 minutes when sending is set to wait, and re-queues on failure.
  - **EDSM:** re-reads the discard list and waits 15 s to gather events.
- **BGS-Tally** ([BGS-Tally](https://github.com/aussig/BGS-Tally)) shares nothing until the user sets it up.
  - Its API needs an `apikey` and the user's approval of the server.
  - It sends batches of at most 10 events, every 5 s at least. The server can make that slower or the batches bigger.
  - The server sends a list of allowed events, with field filters.
- **EDO Materials Helper** asks on first run before sending to EDDN.
- **FCMS** takes carrier jump and market events, checked against the user's email, commander name and key.

## Frontier

**IDs and names: [EDCD/FDevIDs](https://github.com/EDCD/FDevIDs).** The community's lists of Frontier's IDs and internal names, in CSV, last updated 2026-10-30:
- `commodity.csv` and `rare_commodity.csv`, `outfitting.csv`, `shipyard.csv`: needed to turn journal and `Market.json` names into what the commodity, outfitting and shipyard schemas expect.
- `material.csv`, `microresources.csv` (Odyssey items), `engineers.csv`, the rank files, `economy.csv`, `government.csv`, `security.csv`, `factionstate.csv`, `happiness.csv`, `systemallegiance.csv`, `crimes.csv`, `dockingdeniedreasons.csv`, `rings.csv`, `terraformingstate.csv` and others.
- A `Frontier API` folder with the CAPI notes cited below.

The stats modules could use these too, for display names.

**How data flows** (diagram by Chalkie and Athanasius of EDCD, v1.1, 2017-10-07, https://ed.miggy.org/misc/EDDN_Dataflow.png):
- The game writes the journal on the player's PC. Tools such as EDMC, EDDiscovery and EDDI read it, plus CAPI for the profile, and market and shipyard when docked.
- Tools send to EDDN, which "Redistributes all received data to all listeners. Doesn't store data." EDSM and Inara are among those listeners.
- Some tools also use EDSM's API directly, and some EDMC plugins send straight to sites such as Inara.
- Out of date: EDDB closed in 2022. TCE-Relay (Trade Computer Extension) wasn't checked. Today's listeners include Spansh, Inara, EDSM, Ardent and EliteBGS.

**Their own API (CAPI)**
- Register at https://user.frontierstore.net/; approval is manual.
- Sign-in uses OAuth2 with PKCE, so no client secret.
- Query about once a minute. Frontier has said it may start limiting above 2 requests a second.
- Live data is on `companion.orerve.net`; Legacy data is on `legacy-companion.orerve.net`.
- EDDN says CAPI is "*not* recommended" as a source. Before sending CAPI market or shipyard data you must check you're still docked at the same station.

**Live and Legacy.** Since Update 14 (2022-11-29), game version 4.x is Live and the 3.8 Horizons client is Legacy. Inara and EDSM take Live data only.

**Third-party tools.** No formal terms found. Frontier publishes the journal manual for tools to use. A forum quote (unverified) draws the line at tools "which scrape the data directly from the game or through its communications".

## What users want to hold back

- **Explorers:** first discoveries, until they sell the data at Universal Cartographics.
  - The first-discovery tag goes to whoever sells first, and people fear "sniping". Cases are rare but do happen.
  - The usual answer is EDMC's "Delay sending until docked" and EDSM's body delay.
  - Forum threads: [avoid posting discoveries](https://forums.frontier.co.uk/threads/avoid-posting-discoveries-while-exploring.545143/latest), [to EDSM or not](https://forums.frontier.co.uk/threads/to-edsm-or-not-to-edsm.517870).
- **Players worried about gankers, and streamers:** where they are right now.
  - EDMC removed its "/ Solo" indicator after complaints (issue #319).
  - EDMC issue #1106, still open, asks for a time-based delay for users who "only want to hide that there's an active user in those systems at the time they're there".
  - Inara reportedly lets users set what's visible per field: yes, no, or squadron only.
- **Carrier owners:** where a carrier is going. CarrierJumpRequest reveals it before the jump.
- **BGS and squadron work:** kept private by tools that share nothing unless asked. No evidence found of squadrons telling members to turn EDDN off.
- **New personal fields:** EDMC added per-field kill switches so that new sensitive keys can be blocked (issue #1187).

## Plan for EDJT

Agreed 2026-11-28. EDJT already keeps every entry with its commander, `game_version` and `is_odyssey`, which is more history than any of these tools has to work from. When each part is built, its decisions move to `docs/decisions.md` and what users need to know goes in the README.

### Decided
- **Services:** EDDN first, then Inara, then EDSM. Not EDAstro or Canonn. All reporting is off by default, for every commander and service.
- **Names:** `ED Journal Tool` as EDDN's `softwareName` and Inara's `appName`. Inara approved it by 2026-11-28. That approval turned out not to cover EDJT's EDDN data (2026-11-29, see [Getting approved](#getting-approved)), so Inara has to whitelist it for EDDN too.
- **What gets sent:**
  - Each service and commander gets a starting point when reporting is turned on. Nothing before it is ever sent.
  - Entries from while EDJT was closed (timestamped before EDJT started) wait until the user chooses **send** or **discard**, for all of it or by service and category (exploration, everything else). The prompt shows how old the oldest one is.
  - Market data is never sent in a catch-up, and nothing over 30 days old goes to Inara.
  - Newer events keep going while a catch-up waits, for every service (until 2026-12-22, Inara and EDSM held them back too, which stopped reporting until the user acted). A catch-up's Inara update is skipped when a newer one for the same thing (materials, cargo, loadout, stored modules, a ship, the location, ...) went first, because sent late it would undo the newer one. Ranks, reputation and log events go as they are: Inara ignores an older rank update and keeps log events by their time.
  - EDSM backfill ("send from a date") is left for later.
- **Pausing:**
  - Per commander, kept across restarts, until unpaused.
  - Three choices: **exploration**, **market**, or **everything**. "Everything" also covers location, the flight log and the commander profile.
    - Exploration: Scan, FSS events, SAASignalsFound, CodexEntry, ScanBaryCentre, NavBeaconScan and ScanOrganic.
    - Market: commodity, outfitting, shipyard and fleet carrier materials.
  - While paused, market data is thrown away, not held. Other data is held, and on unpausing the user chooses **send** or **discard**. Inara's 30-day limit still applies.
  - Holding exploration data until it's sold isn't in the first version. The held state carries a reason, so "until sold" can be added later as another reason.
- **Where it shows:**
  - A small reporting icon in each commander card's header: green when sending, amber when paused, red on an error. Clicking it opens a menu with the pause choices and how much is waiting.
  - A dashboard banner while anything is paused, waiting on a catch-up decision, or failing.
- **Settings page:**
  - A Reporting section, set per commander. Commander names only are shown; settings are stored under each commander's Frontier ID.
  - A switch per service. Inara needs an API key. EDSM needs the commander's EDSM name and an API key.
  - Keys and service settings can only be changed on the computer running EDJT, or over HTTPS through a trusted reverse proxy (`--trust-proxy`). Pausing works from any device.
  - A saved key is never shown again: only "set", with "replace" and "remove".
  - A note not to turn on a service that another tool, such as EDMC, already sends to for that commander, so events aren't sent twice.
- **Storing keys** (documented in the README):
  - **Windows:** encrypted with Windows' protected storage (DPAPI) through PowerShell. There are no prompts, and only the same Windows user on the same computer can decrypt them.
  - **Linux:** encrypted with a key file outside the data folder (`$XDG_CONFIG_HOME/edjt/`, usually `~/.config/edjt/`), readable only by the user. No keyring.
  - Copying `settings.json` and the database to another computer keeps everything working except reporting, which asks for the keys again.
  - For comparison: EDMC, EDDiscovery and EDDI all store keys unencrypted.
- **Fixed checks**, before any user setting:
  - Beta data goes to EDDN's `/test` schemas only, never to Inara or EDSM.
  - Legacy data never goes to Inara or EDSM.
  - Nothing goes to Inara or EDSM while crewing on someone else's ship.
  - Location fields are only added after the `SystemAddress` check.
  - EDDN fields are kept by allow-list.
  - `softwareVersion` follows EDJT's version, which is raised for every release anyway.
- **Pacing:**
  - **EDDN:** one message at a time over one kept-alive connection. Retries wait at least 60 s; 400 and 426 are never retried.
  - **Inara:** at most one request every 35 s, with repeats collapsed.
  - **EDSM:** batches of up to 200, following its rate-limit headers and discard list. Stop for a commander on 201–203, and for everyone on 205.
  - Every request has a User-Agent naming EDJT and its version.
- **Testing without real services:**
  - Tests and development builds (`npm start`) send to local mock servers for Inara and EDSM, which record what they receive.
  - EDDN gets a local capture server in tests. Development builds may use the real gateway, always on `/test`.
  - Release builds use the real addresses. There's no user setting for addresses, or to force `/test`.
- **Off-switch:**
  - A `killswitches.json` file on its own protected branch of the repository, read from `raw.githubusercontent.com`. Its ruleset blocks deleting the branch and force-pushing. It's kept beside `main.json` in `.github/rulesets/` and listed in the README's setup steps.
  - Entries cover version ranges, and can turn off a service, an event or a field.
  - EDJT re-reads the file every hour. If it can't be read, nothing is blocked.
- **Update check (separate task, done first):**
  - Hourly, through GitHub's "latest release" API, which ignores draft releases.
  - A setting turns it off.
  - It shares its "check GitHub hourly" code with the off-switch.
  - Both outside calls are documented in the README.

### Build order
1. **Update check**, with the shared hourly GitHub module.
2. **Reporting foundations:**
   - The outbox table: one row per message, with service, commander, category, event time, the built message, state (`pending`, `held` with a reason, `sent`, `skipped` with a reason, `failed` with the HTTP status), attempts and next try. Messages never contain keys; those are added when sending.
   - Starting points and catch-up.
   - Pausing.
   - Key storage.
   - Settings page section, commander-card icon and banner.
   - The off-switch and its ruleset.
   - Mock servers.
3. **EDDN**, validated in stages (below). Built 2026-11-29 (`src/reporting/eddn.mjs`): every live schema except ScanOrganic (not on EDDN's live branch yet). Stage 0 done: tests check every message against the schemas, and a run over all 3,926 of the user's journals (2023-08 to 2026-11, 1.79 million entries, about 138,000 messages, nothing sent) found no schema errors.
   Stage 1 done 2026-11-29: a session with EDJT's test copy and EDMC 6.1.2 (`--eddn-url` to the test copy's stand-in) sending side by side; 38 messages from EDMC, 39 from EDJT. Every message EDMC sent, EDJT sent too, with the same content, apart from these:
   - EDJT's use the test schemas, as planned.
   - The commodity list was in a different order (now sorted as EDMC does).
   - EDJT also sent a shipyard message, which EDMC's journal shipyard export never does (it reads `Pricelist` for `PriceList`).
   - EDMC's outfitting message listed 21 modules twice, which outfitting/2 refuses (`uniqueItems`); EDJT's had the same 712 once each.

   Not exercised in that session: codexentry, approachsettlement, navbeaconscan, fcmaterials_journal, CarrierJump.

   Stage 2 done 2026-11-29, in one day of play with two commanders rather than two weeks: a checklist of actions covering every schema, checked afterwards against EDJT's own records. 211 messages on 16 schemas (every schema EDJT sends; journal/1 with FSDJump, Location, Scan, Docked, SAASignalsFound and CarrierJump), all accepted by EDDN on the first attempt (HTTP 200), none failed or retried, and every stored message valid against the schemas again.
   - Every journal event that should produce a message did. The exceptions are expected: FSSSignalDiscovered is batched (112 events, 21 messages); a market opened again unchanged wasn't sent; and play from before EDDN was turned on wasn't sent (nothing is backfilled).
   - Pausing with Resume & Send, and a catch-up with Send, both worked. Resume & Discard (and market data dropped while paused) wasn't tried on the real gateway; the tests cover it, and it sends nothing.
   - A docking refusal for being too far away isn't always journaled: one in-game refusal left no `DockingDenied`, later ones did.
4. **Inara**, against the mock server, then the test Inara account (created 2026-11-28), then real commanders. Built 2026-11-29 (`src/reporting/inara.mjs`), from Inara's API docs (read in full that day) with EDMC's `plugins/inara.py` for journal mappings the docs don't give. Community goals were left until `isBeingDeveloped` was off, since Inara ignores `setCommunityGoal` until then and it changes the goal for everyone; built 2026-11-30. Friends and Odyssey suit loadouts added the same day: a friend coming online is added once a session (the journal never lists friends; Inara keeps a friendship sent again), and each suit loadout is kept in the cursor state and sent whole when it changes; over the user's journals that built about 8,500 friend additions, 2 removals, 251 loadout updates and 3 deletions, with no errors. Stage 0 done: tests against the stand-in (the session batch, header, collapsing, beta and crew, a refused key, bad events, empty answers), and a run over all 1.79 million of the user's journal entries (nothing sent) built about 150,000 Inara events of 30 kinds with no errors.
   - Inara's docs don't list request-level error codes (a wrong key, an app it doesn't know). Any request status that isn't 2xx stops that commander's Inara reporting until the key is entered again, with Inara's text shown.
   - Next: the test Inara account, on the dev server with `isBeingDeveloped` set, then the user's commanders; then `INARA_IS_BEING_DEVELOPED` goes to false.
   - First session with the test account, 2026-11-29 (AGOKNEE, about 8 minutes: session start, three jumps, a dock, the shipyard): 48 events in 8 requests, at least 35 s apart, all accepted, none failed or retried. Inara's other answers:
     - 202 "This ship was not found but was added automatically" for each ship (the first time on that account).
     - 202 "the near-neutral status just wasn't stored" for minor faction reputations of about 0. EDMC doesn't show that one either.
     - 204 "Some errors in the loadout appeared (unknown modules, wrong or incomplete properties, etc.)" for a Caspian Explorer with new modules (`int_hyperdrive_overcharge_size8_class5_overchargebooster_mkii`, `int_engine_size7_class5_gravityoptimised_mkii`) and cosmetic slots. EDMC sends every module the same way.
     - The 8 ShipLocker events in the session became one locker update.
   - Later the same day (83 events in 18 requests, all accepted): a mission taken and handed in (with its donation and faction effects), a landing, cargo bought and sold, and a ship swap (the old ship stored at the station, the new one current).
   - Found: materials picked up during the session were never sent. LoadGame reset the session's materials, and the game writes Materials before LoadGame. Fixed (a session now starts at Commander), with counts capped at each grade's limit.
   - Not seen in these sessions: combat (deaths, interdictions, commander kills), carrier jumps, buying or selling a ship, rank promotions.
   - 2026-11-30, AGONEYES (combat and a promotion, after 0.6.0): 92 events, all accepted (the only notes the near-neutral 202s), among them a Federation promotion (rank 7) and 21 missions taken. The combat was bounty hunting: 171 bounties, which Inara has no call for (EDMC sends none either); no deaths, interdictions or commander kills happened, so those are only covered by the tests. Mission redirections aren't sent (no Inara call); the missions go when handed in.
   - `INARA_IS_BEING_DEVELOPED` set to false on 2026-11-30, and community goals built: `setCommunityGoal` then `setCommanderCommunityGoalProgress` for each goal in a `CommunityGoal` entry, mapped as EDMC does (tiers from "Tier X"). EDMC sends every entry; the game writes one about every 3.5 minutes during a goal (23,203 in the user's journals, for 51 goals), with new totals nearly every time. EDJT sends the commander's progress when it changes, and the goal when anything but its totals changes or with new totals at most once an hour: 3,103 goal and 415 progress updates over the user's journals instead of 26,887 of each. Next: a community goal on a real commander (none was on in game on 2026-12-01).
   - 2026-12-01: AGOKNEE undocked, bought, swapped and sold a ship, and died; AGONEYES shared and handed in missions. All 174 events accepted (the near-neutral 202s again). The 20 missions handed in went as `setCommanderMissionCompleted`; sharing a mission writes only wing events, which Inara has no call for. The death had no killer in the journal (`Died` with nothing else), so nothing was sent: Inara's docs say such a death "is accepted but not added (it is not part of the combat)".
5. **EDSM**, against the mock server only, until that's fully validated. Built 2026-11-29 (`src/reporting/edsm.mjs`), from the page saved on 2026-11-25 and EDMC's `plugins/edsm.py`. Until `EDSM_SENDS_LIVE` (endpoints.mjs) is true, only the test copy's stand-in gets EDSM reports; elsewhere it's shown as not sending yet. Stage 0 done: tests against the stand-in (the request's fields, transient state, the discard list, companion files, one game version a request, beta and crew, the reply codes), and a run over all 1.79 million of the user's journal entries (nothing sent) with no errors.
   - Differences from EDMC: the discard list is read again every 2 h and after a 304 (EDMC reads it once); a request never mixes game versions but nothing waiting is thrown away when the version changes; 201–203 stop the commander and 205 stops EDSM (EDMC keeps resending); `_systemAddress` and `_marketId` are sent, which the page asks for and EDMC doesn't; no synthetic `Materials` from `LoadGame` (the game writes its own).
   - Test-copy session (2026-11-29, 20:51–00:18 UTC, 74 jumps): 343 requests, 1,124 events, all of the journal's lines past the stand-in's discard list except the one entry that was newest when EDSM was turned on (by design). In order, none twice, each line unchanged apart from the added fields, one game version and build, sent within 15 s. The system fields were right from the first jump on. Found: turned on mid-session, EDSM knew nothing of the session so far, so `_shipId` was null all session (the `Loadout` was two hours earlier) and the system was null until the first jump. Fixed: a service turned on reads the session so far into its state first (decisions.md).
   - Checked after the fix (2026-11-30, EDSM turned off and on mid-session, two jumps): `_shipId` and the system were filled in from the first event, and all 31 lines were sent as written.
   - `EDSM_SENDS_LIVE` set to true on 2026-11-30, with the user's EDSM account on their own EDJT. First live session (2026-11-30, 01:25–01:30 UTC, 4 jumps with scans): 41 events, all accepted, with the ship and system from the first; 37 answered 100, and each FSDJump 101 ("Message already stored"), so EDSM already had the jumps from elsewhere (another tool of the user's still reporting to EDSM). With that turned off, two more jumps: every event 100, the jumps included.
   - 2026-11-30, after 0.6.0 (AGOKNEE: a login, jumps, a dock on a fleet carrier, a ship swap, a carrier jump, exploration data sold): every event answered 100. `_stationName` and `_marketId` set from the dock and kept through the carrier jump, `_shipId` changing with the swap, and EDSM's own discard list read (StartJump, FuelScoop, FSSSignalDiscovered, docking requests and the like built no messages). Not seen: undocking, buying or selling a ship, crewing.
   - 2026-12-01 (AGOKNEE: undocking, a ship bought, swapped and sold, a death and rebuy): every event accepted. `_stationName` and `_marketId` cleared at each undock; `ShipyardBuy` cleared `_shipId` and the new ship's `Loadout` set it (45), the swap back set 19; `Died` and `Resurrect` sent. Three identical `FSSAllBodiesFound` from the game got 103 ("Duplicate event request") for the repeats. Found: one `CarrierLocation` wasn't sent, built while EDSM's list hadn't been read yet since a restart: the built-in copy listed it, EDSM's live list (141 events) doesn't. Removed from the built-in copy. Crewing still not seen.

### Moving EDDN from `/test` to live
- **Stage 0: automated, no network.**
  - Tests drive the real ingester with journal fixtures and send to a local capture server.
  - Each captured message is checked against EDDN's JSON schemas (`live`, `master`, and `develop` for ScanOrganic), copied into the test fixtures, using a development-only validator.
  - Tests cover:
    - Only allowed fields are kept, and no personal fields leak.
    - A message is dropped when its `SystemAddress` doesn't match the tracked system.
    - Beta data goes to `/test`, and nothing is sent in multicrew.
    - `odyssey` and `horizons` are only included when known.
    - One connection is reused.
    - Retry rules.
    - Pausing and catch-up.
  - **Exit:** all green in CI.
- **Stage 1: compare with EDMC.**
  - Point EDMC's EDDN address at EDJT's capture server during normal play, so EDJT records EDMC's messages alongside its own.
  - A script compares the two for the same events. Every difference is explained, or fixed in EDJT.
  - **Exit:** no unexplained differences.
- **Stage 2: `/test` on the real gateway.**
  - A couple of weeks of normal play, covering every event type EDJT sends.
  - `ED Journal Tool` shows on EDDN's status page under the `/test` schemas, with no failures or warnings.
  - A development script listening on EDDN (based on EDDN's NodeJS example) shows what listeners receive.
  - Optionally, messages go through eddn-validator.
  - **Exit:** every event type seen, zero failures.
- **Stage 3: live.**
  - `EDDN_USES_TEST_SCHEMAS` set to false: live schemas for the executables and for EDJT run from source (the user plays with the dev server, so keeping it on `/test` would leave the check below undone). The test copy's stand-ins and beta data stay on `/test`.
  - Check Inara's market data updates.

Asking in `#eddn` isn't required at any stage. Developers.md only points there for questions.
