/**
 * Example queries for the SQL tool. The first few show how the tables work; the rest read
 * journal events no stat module keeps, so their data isn't shown anywhere else.
 */
export const EXAMPLE_QUERIES = [
  { label: 'Events by Count', query: 'SELECT event, COUNT(*) AS count\nFROM journal_entries\nGROUP BY event\nORDER BY count DESC\nLIMIT 50;' },
  { label: 'Latest 50 Entries', query: 'SELECT id, timestamp, event, data\nFROM journal_entries\nORDER BY id DESC\nLIMIT 50;' },
  { label: 'Bounties by Commander', query: "SELECT commanders.name, COUNT(*) AS bounties,\n  SUM(json_extract(data, '$.TotalReward')) AS total_reward\nFROM journal_entries\nJOIN commanders ON commanders.id = journal_entries.commander_id\nWHERE event = 'Bounty'\nGROUP BY commanders.name;" },
  { label: 'Corrupt Journal Files', query: "SELECT file_name, status_reason, file_size, line_count\nFROM journal_files\nWHERE status = 'corrupt'\nORDER BY sort_key DESC;" },
  { label: 'Known Carriers', query: 'SELECT * FROM market_directory\nWHERE is_carrier = 1\nORDER BY last_seen DESC;' },
  {
    label: 'Docking Denied',
    query: `-- Why stations and carriers refused docking, most often first.
SELECT COALESCE(directory.display_name, json_extract(data, '$.StationName')) AS station,
  json_extract(data, '$.StationType') AS station_type,
  json_extract(data, '$.Reason') AS reason,
  COUNT(*) AS times,
  MAX(timestamp) AS last_time
FROM journal_entries
LEFT JOIN market_directory AS directory ON directory.market_id = json_extract(data, '$.MarketID')
WHERE event = 'DockingDenied'
GROUP BY station, reason
ORDER BY times DESC
LIMIT 200;`,
  },
  {
    label: 'Exobiology Species',
    query: `-- Each species fully analysed: how many times, and the first time and system (the system's
-- name comes from the Travel jumps, so it's empty when the journals never showed a jump into it).
SELECT species, genus, analysed, first_analysed,
  (SELECT star_system FROM travel_jumps WHERE system_address = species_first.system_address LIMIT 1) AS first_system
FROM (
  SELECT json_extract(data, '$.Species_Localised') AS species,
    json_extract(data, '$.Genus_Localised') AS genus,
    COUNT(*) AS analysed,
    MIN(timestamp) AS first_analysed,
    -- With one MIN(), these come from the row it picked: the first analysis.
    json_extract(data, '$.SystemAddress') AS system_address
  FROM journal_entries
  WHERE event = 'ScanOrganic' AND json_extract(data, '$.ScanType') = 'Analyse'
  GROUP BY species
) AS species_first
ORDER BY analysed DESC;`,
  },
  {
    label: 'Fuel Scooped by Month',
    query: `SELECT commanders.name AS commander,
  substr(timestamp, 1, 7) AS month,
  ROUND(SUM(json_extract(data, '$.Scooped')), 1) AS tonnes,
  COUNT(*) AS scoops
FROM journal_entries
JOIN commanders ON commanders.id = journal_entries.commander_id
WHERE event = 'FuelScoop'
GROUP BY commander, month
ORDER BY month DESC, tonnes DESC;`,
  },
  {
    label: 'Codex Discoveries',
    query: `-- Codex entries that were new to the commander, newest first.
SELECT timestamp, commanders.name AS commander,
  json_extract(data, '$.Name_Localised') AS entry,
  json_extract(data, '$.SubCategory_Localised') AS subcategory,
  json_extract(data, '$.Category_Localised') AS category,
  json_extract(data, '$.Region_Localised') AS region,
  json_extract(data, '$.System') AS system
FROM journal_entries
JOIN commanders ON commanders.id = journal_entries.commander_id
WHERE event = 'CodexEntry' AND json_extract(data, '$.IsNewEntry') = 1
ORDER BY timestamp DESC;`,
  },
  {
    label: 'First Discoveries by Type',
    query: `-- Bodies nobody had discovered when they were scanned (each body once), by type.
SELECT kind, COUNT(*) AS bodies,
  SUM(is_terraformable) AS terraformable,
  MIN(first_scanned) AS first_found,
  MAX(first_scanned) AS last_found
FROM (
  SELECT COALESCE(json_extract(data, '$.PlanetClass'), 'Star: ' || json_extract(data, '$.StarType')) AS kind,
    COALESCE(MAX(json_extract(data, '$.TerraformState') = 'Terraformable'), 0) AS is_terraformable,
    MIN(timestamp) AS first_scanned
  FROM journal_entries
  WHERE event = 'Scan' AND json_extract(data, '$.WasDiscovered') = 0
    AND (json_extract(data, '$.PlanetClass') IS NOT NULL OR json_extract(data, '$.StarType') IS NOT NULL)
  GROUP BY json_extract(data, '$.SystemAddress'), json_extract(data, '$.BodyID')
)
GROUP BY kind
ORDER BY bodies DESC;`,
  },
  {
    label: 'Mapping Efficiency',
    query: `-- Bodies mapped with the surface scanner, and how many were within the probe target.
SELECT commanders.name AS commander,
  COUNT(*) AS bodies_mapped,
  SUM(json_extract(data, '$.ProbesUsed')) AS probes_used,
  SUM(json_extract(data, '$.ProbesUsed') <= json_extract(data, '$.EfficiencyTarget')) AS efficient,
  ROUND(100.0 * SUM(json_extract(data, '$.ProbesUsed') <= json_extract(data, '$.EfficiencyTarget')) / COUNT(*), 1) AS efficient_percent,
  ROUND(AVG(json_extract(data, '$.ProbesUsed')), 2) AS average_probes
FROM journal_entries
JOIN commanders ON commanders.id = journal_entries.commander_id
WHERE event = 'SAAScanComplete'
GROUP BY commander
ORDER BY bodies_mapped DESC;`,
  },
  {
    label: 'FSD Supercharges',
    query: `-- Supercharges picked up from a star's jet cone (the Travel page counts the jumps that used one).
-- A white dwarf's boost is 1.5x; a neutron star's 4x or more, depending on the FSD.
SELECT commanders.name AS commander,
  CASE WHEN json_extract(data, '$.BoostValue') >= 4 THEN 'Neutron star' ELSE 'White dwarf' END AS star,
  json_extract(data, '$.BoostValue') || 'x' AS boost,
  COUNT(*) AS supercharges,
  MAX(timestamp) AS last_time
FROM journal_entries
JOIN commanders ON commanders.id = journal_entries.commander_id
WHERE event = 'JetConeBoost'
GROUP BY commander, star, boost
ORDER BY supercharges DESC;`,
  },
];
