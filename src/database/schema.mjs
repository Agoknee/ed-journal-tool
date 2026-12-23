/**
 * The journal_files table, under the given name (the migration builds it under another name first).
 * A journal is identified by its folder and file name, so several journal folders can be read.
 */
export function journalFilesTableSql(tableName = 'journal_files') {
  return `
  CREATE TABLE IF NOT EXISTS ${tableName} (
    id                  INTEGER PRIMARY KEY,
    directory           TEXT NOT NULL DEFAULT '',  -- the journal folder it's in; '' for one read before folders were recorded, until it's found
    file_name           TEXT NOT NULL,
    sort_key            TEXT NOT NULL,          -- chronological key derived from the file name
    commander_id        INTEGER REFERENCES commanders(id),
    status              TEXT NOT NULL DEFAULT 'pending',  -- ok | pending | corrupt | duplicate (a copy of another journal)
    status_reason       TEXT,
    file_size           INTEGER NOT NULL DEFAULT 0,
    modified_ms         INTEGER NOT NULL DEFAULT 0,
    bytes_read          INTEGER NOT NULL DEFAULT 0,
    line_count          INTEGER NOT NULL DEFAULT 0,
    entry_count         INTEGER NOT NULL DEFAULT 0,
    skipped_line_count  INTEGER NOT NULL DEFAULT 0,
    first_timestamp     TEXT,
    last_timestamp      TEXT,
    game_version        TEXT,
    game_build          TEXT,
    file_part           INTEGER,
    is_odyssey          INTEGER,
    is_legacy           INTEGER NOT NULL DEFAULT 0,  -- written by the Legacy (3.x) game client
    is_closed           INTEGER NOT NULL DEFAULT 0,  -- ended with Shutdown/Continued
    is_active           INTEGER NOT NULL DEFAULT 0,
    is_missing          INTEGER NOT NULL DEFAULT 0,  -- no longer in its journal folder (entries are kept)
    header_hash         TEXT,                        -- fingerprint of the first entry, which identifies the journal
    created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (directory, file_name)
  );`;
}

/** The journal_files indexes (recreated after the table is rebuilt by a migration). */
export const journalFilesIndexesSql = `
  CREATE INDEX IF NOT EXISTS idx_journal_files_commander ON journal_files(commander_id);
  CREATE INDEX IF NOT EXISTS idx_journal_files_sort ON journal_files(sort_key);
  CREATE INDEX IF NOT EXISTS idx_journal_files_name ON journal_files(file_name);
  CREATE INDEX IF NOT EXISTS idx_journal_files_header ON journal_files(header_hash);
`;

/**
 * Core tables: commanders -> journal files -> journal entries.
 * Stat modules create their own tables (see src/stats).
 */
export const coreSchemaSql = `
  CREATE TABLE IF NOT EXISTS commanders (
    id              INTEGER PRIMARY KEY,
    commander_key   TEXT NOT NULL UNIQUE,  -- FID when available, otherwise "name:<Name>"
    fid             TEXT,
    name            TEXT NOT NULL,
    first_seen      TEXT,
    last_seen       TEXT
  );

  ${journalFilesTableSql()}
  ${journalFilesIndexesSql}

  CREATE TABLE IF NOT EXISTS journal_entries (
    id               INTEGER PRIMARY KEY,
    journal_file_id  INTEGER NOT NULL REFERENCES journal_files(id) ON DELETE CASCADE,
    commander_id     INTEGER NOT NULL REFERENCES commanders(id),
    line_number      INTEGER NOT NULL,
    timestamp        TEXT,
    event            TEXT NOT NULL,
    data             BLOB NOT NULL,  -- the raw journal line, compressed (see database/entry-compression.mjs)
    UNIQUE (journal_file_id, line_number)
  );
  CREATE INDEX IF NOT EXISTS idx_journal_entries_event ON journal_entries(event, id);

  -- Dictionaries journal entries are compressed against. Never changed or deleted once stored.
  CREATE TABLE IF NOT EXISTS entry_dictionaries (
    id          INTEGER PRIMARY KEY,
    dictionary  BLOB NOT NULL,
    created_at  TEXT NOT NULL,
    event       TEXT              -- the event type it's for; NULL for the one shared by every other
  );

  -- How many entries of each event type each journal file has (for the Journals page summary).
  CREATE TABLE IF NOT EXISTS journal_file_events (
    journal_file_id  INTEGER NOT NULL REFERENCES journal_files(id) ON DELETE CASCADE,
    event            TEXT NOT NULL,
    entry_count      INTEGER NOT NULL,
    PRIMARY KEY (journal_file_id, event)
  ) WITHOUT ROWID;

  -- Small key/value store for database housekeeping (such as how far entry compression has got).
  CREATE TABLE IF NOT EXISTS storage_state (
    key    TEXT PRIMARY KEY,
    value  TEXT
  );

  -- Progress tracking for stat modules (one cursor per module).
  CREATE TABLE IF NOT EXISTS stat_modules (
    name            TEXT PRIMARY KEY,
    version         INTEGER NOT NULL,
    last_entry_id   INTEGER NOT NULL DEFAULT 0,
    owned_objects   TEXT NOT NULL DEFAULT '[]',  -- JSON list of tables/views to drop if the module is removed
    updated_at      TEXT
  );

  -- Notes the user writes about carriers. User data, not stats: never cleared by stat rebuilds.
  CREATE TABLE IF NOT EXISTS carrier_notes (
    carrier_id   INTEGER PRIMARY KEY,   -- the carrier's market id
    note         TEXT NOT NULL,
    updated_at   TEXT NOT NULL
  );

  -- Notes the user writes about commanders (shown for commanders without a carrier).
  CREATE TABLE IF NOT EXISTS commander_notes (
    commander_id  INTEGER PRIMARY KEY REFERENCES commanders(id),
    note          TEXT NOT NULL,
    updated_at    TEXT NOT NULL
  );

  -- BGS ticks seen by the tick monitor. Not derivable from journals, so never cleared by stat rebuilds.
  CREATE TABLE IF NOT EXISTS bgs_ticks (
    tick_time      TEXT PRIMARY KEY,   -- journal-style UTC timestamp, e.g. 2026-11-20T16:52:46Z
    first_seen_at  TEXT NOT NULL
  );

  -- Manual BGS activity corrections, added on top of the tracked activity for one tick. User data,
  -- not stats: never cleared by stat rebuilds. Each row is a signed amount for one commander, tick,
  -- system, faction and activity type (the same types as bgs_activity), stamped with the tick's time
  -- so it falls inside that tick's period. system_address is null for systems the app hasn't seen.
  CREATE TABLE IF NOT EXISTS bgs_adjustments (
    id              INTEGER PRIMARY KEY,
    commander_id    INTEGER NOT NULL REFERENCES commanders(id),
    timestamp       TEXT NOT NULL,       -- the tick the adjustment belongs to
    system_address  INTEGER,
    star_system     TEXT NOT NULL,
    faction         TEXT NOT NULL,
    activity_type   TEXT NOT NULL,
    detail          TEXT NOT NULL DEFAULT '',
    value           REAL NOT NULL,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_bgs_adjustments_time ON bgs_adjustments(timestamp);

  -- Hauling projects the user made (src/stats/hauling-projects.mjs): everything one commander (or,
  -- with commander_id null, every commander) hauled between two times. User data, not stats: never
  -- cleared by stat rebuilds. end_at null means it's still going.
  CREATE TABLE IF NOT EXISTS hauling_projects (
    id            INTEGER PRIMARY KEY,
    title         TEXT NOT NULL,
    commander_id  INTEGER REFERENCES commanders(id),
    start_at      TEXT NOT NULL,   -- journal-style UTC timestamps
    end_at        TEXT,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
  );

  -- What the user changed about a hauling project EDJT found itself: its title, hiding it (not a
  -- project), or marking it finished. Keyed by the found project's key (hub market, direction and
  -- first trip), so it holds through rebuilds; trip_ids are the project's trips when it was saved,
  -- to find it again when more hauling changes its key. User data, never cleared by stat rebuilds.
  CREATE TABLE IF NOT EXISTS hauling_project_overrides (
    project_key  TEXT PRIMARY KEY,
    title        TEXT,
    is_hidden    INTEGER NOT NULL DEFAULT 0,
    is_ended     INTEGER NOT NULL DEFAULT 0,
    trip_ids     TEXT,              -- JSON array of trip ids (hauling-projects.mjs getTripId)
    updated_at   TEXT NOT NULL
  );

  -- Reporting to EDDN, Inara and EDSM (src/reporting): how far each service has looked through a
  -- commander's entries, and what it remembers between them (the system the commander is in, say).
  -- A commander and service without a row start from the newest entry, so a database reset (which
  -- empties this) never sends anything read again.
  CREATE TABLE IF NOT EXISTS report_cursors (
    service        TEXT NOT NULL,
    commander_id   INTEGER NOT NULL REFERENCES commanders(id),
    last_entry_id  INTEGER NOT NULL,
    state          TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (service, commander_id)
  );

  -- Messages for EDDN, Inara and EDSM, built from journal entries and sent from here. They never
  -- hold API keys (added when sending). Sent and skipped ones are kept for a while, for the dashboard.
  CREATE TABLE IF NOT EXISTS report_outbox (
    id               INTEGER PRIMARY KEY,
    service          TEXT NOT NULL,
    commander_id     INTEGER NOT NULL REFERENCES commanders(id),
    entry_id         INTEGER,             -- the journal entry it was built from, if one
    event            TEXT NOT NULL,       -- the journal event (or file) it came from
    category         TEXT NOT NULL,       -- exploration | market | other (what pausing goes by)
    event_timestamp  TEXT NOT NULL,
    message          TEXT NOT NULL,       -- JSON, as the service will be sent it
    state            TEXT NOT NULL,       -- pending | held | sent | skipped | failed
    reason           TEXT,                -- held: paused | catch-up; skipped and failed: why
    attempts         INTEGER NOT NULL DEFAULT 0,
    next_attempt_at  TEXT,                -- a failed send is tried again from then
    http_status      INTEGER,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_report_outbox_queue ON report_outbox(service, commander_id, state, id);
  CREATE INDEX IF NOT EXISTS idx_report_outbox_updated ON report_outbox(state, updated_at);

  -- What a carrier's market or hold held at a moment (src/journals/carrier-snapshots.mjs). Saved as
  -- the game writes them, since it overwrites Market.json with the next market opened: they can't be
  -- read from the journals again, so they're kept outside the stat modules' tables, through rebuilds.
  -- Frontier's copies (every source but "market") are thinned to one a day after 30 days, keeping
  -- those hauling projects use (pruneCarrierSnapshots).
  CREATE TABLE IF NOT EXISTS carrier_snapshots (
    id                INTEGER PRIMARY KEY,
    carrier_id        INTEGER NOT NULL,      -- the carrier's market id
    source            TEXT NOT NULL,         -- market: Market.json, docked at the carrier | capi-market: Frontier's /market, docked at it | capi-carrier: Frontier's /fleetcarrier | capi-squadron: Frontier's /squadron
    taken_at          TEXT NOT NULL,         -- capi-carrier: when Frontier made the copy (it serves one for an hour), not when it was asked
    covers_all_cargo  INTEGER NOT NULL DEFAULT 0,  -- 0: only the commodities listed (a market lists those with orders) | 1: the whole hold (capi-carrier, capi-squadron)
    commodities       TEXT NOT NULL,         -- JSON: [{ commodity, name, stock, demand, buyPrice, sellPrice, cargo (tonnes in the hold, covers_all_cargo only) }]
    entry_id          INTEGER,               -- the journal entry it came with
    details           TEXT,                  -- capi-carrier, capi-squadron: JSON of the carrier's other details then (frontierCarrierDetails in carrier-snapshots.mjs)
    UNIQUE (carrier_id, source, taken_at)
  );

  -- Squadrons as Frontier's /squadron last described them, for the commanders in them who have the
  -- Frontier API on. Only the squadron's own details and its open applications (names, as the user
  -- asked) are kept: never the rest of its members.
  CREATE TABLE IF NOT EXISTS frontier_squadrons (
    squadron_id  INTEGER PRIMARY KEY,
    taken_at     TEXT NOT NULL,
    details      TEXT NOT NULL            -- JSON (frontierSquadronDetails in carrier-snapshots.mjs)
  );
  -- Which squadron /squadron last said each commander is in (none: no row).
  CREATE TABLE IF NOT EXISTS frontier_squadron_members (
    commander_id  INTEGER PRIMARY KEY,
    squadron_id   INTEGER NOT NULL,
    seen_at       TEXT NOT NULL
  );

  -- Journal integers too big for a JavaScript number, in fields EDJT doesn't expect them in
  -- (src/journals/large-integers.mjs), for the Journals page. Found again if emptied by a reset.
  CREATE TABLE IF NOT EXISTS journal_large_integers (
    event          TEXT NOT NULL,
    field          TEXT NOT NULL,   -- its path in the entry, e.g. Jurisdictions[].FactionID
    example_value  TEXT NOT NULL,   -- the first value seen, as written
    first_seen     TEXT,            -- journal timestamps
    last_seen      TEXT,
    entry_count    INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (event, field)
  );

  -- Small key/value store for stat modules that need to remember state between entries.
  CREATE TABLE IF NOT EXISTS stat_state (
    module_name    TEXT NOT NULL,
    commander_id   INTEGER NOT NULL,
    state_key      TEXT NOT NULL,
    state_value    TEXT,
    PRIMARY KEY (module_name, commander_id, state_key)
  );
`;
