import { useState } from 'react';
import CopyableSystem from '../../components/CopyableSystem.jsx';
import DataTable from '../../components/DataTable.jsx';
import SearchInput from '../../components/SearchInput.jsx';
import { Badge, Section, Tabs } from '../../components/ui.jsx';
import { useApi, useDebouncedValue } from '../../hooks/use-api.js';
import { useCommandersPresent } from '../../hooks/use-commanders-present.js';
import { useTableState } from '../../hooks/use-list-filters.js';
import { useStoredState } from '../../hooks/use-stored-state.js';
import { formatDateTime, formatNumber } from '../../format.js';

const VIEW_TABS = [
  { id: 'docks', label: 'Each Dock' },
  { id: 'places', label: 'By Place' },
];

const KIND_OPTIONS = [
  { value: '', label: 'Stations and Carriers' },
  { value: 'station', label: 'Stations Only' },
  { value: 'carrier', label: 'Carriers Only' },
];

/** The journal's StationType values that don't read well split into words. */
const STATION_TYPE_LABELS = {
  FleetCarrier: 'Fleet carrier',
  SquadronCarrier: 'Squadron carrier',
  Bernal: 'Ocellus',
  CraterOutpost: 'Surface outpost',
  CraterPort: 'Surface port',
  OnFootSettlement: 'Settlement',
  MegaShip: 'Megaship',
  SpaceConstructionDepot: 'Construction site',
  PlanetaryConstructionDepot: 'Construction site',
};

/**
 * Where the commanders have docked: each dock, or one row per station or carrier. A row is
 * highlighted when a commander is now in the system the dock happened in.
 * @param {{ commanderFilter: string, rangeParams: object }} props  rangeParams: the page's commander and time range
 */
export default function DocksSection({ commanderFilter, rangeParams }) {
  const [view, setView] = useStoredState('travel.docks.view', 'docks');
  const [kind, setKind] = useState('');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search);
  const filterParams = { ...rangeParams, kind, search: debouncedSearch };

  return (
    <Section
      id="travel-docks"
      title="Docking"
      description="Every time a commander docked at a station or carrier, in the time range above. A dock’s system is where it happened (by place, where the last dock happened), and it’s highlighted when a commander is in that system now."
    >
      <div className="section-toolbar">
        <Tabs tabs={VIEW_TABS} activeTab={view} onChange={setView} />
        <div className="travel-docks-filters">
          <select value={kind} onChange={(changeEvent) => setKind(changeEvent.target.value)} aria-label="Stations or carriers">
            {KIND_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
          <SearchInput value={search} onChange={setSearch} placeholder="Search station, carrier, system or faction…" className="toolbar-search" />
        </div>
      </div>
      {/* Keyed by view: each has its own sort and page. */}
      <DocksTable key={view} isPlaces={view === 'places'} commanderFilter={commanderFilter} filterParams={filterParams} />
    </Section>
  );
}

function DocksTable({ isPlaces, commanderFilter, filterParams }) {
  const tableId = isPlaces ? 'travel.dockedPlaces' : 'travel.docks';
  const tableState = useTableState({ tableId, defaultSort: 'timestamp', resetKey: JSON.stringify(filterParams) });
  const docksRequest = useApi(isPlaces ? '/api/stats/travel/docked-places' : '/api/stats/travel/docks', { ...filterParams, ...tableState.queryParams });
  const { commandersIn, describePresent } = useCommandersPresent(commanderFilter);

  const renderPlace = (row) => (
    <>
      {row.place_name ?? '—'} {Boolean(row.is_carrier) && <Badge tone="info">Carrier</Badge>}
      {row.station_type && !row.is_carrier && <div className="muted small">{formatStationType(row.station_type)}</div>}
    </>
  );
  const renderSystem = (row) => {
    const presentCommanders = commandersIn(row.star_system);
    return <CopyableSystem starSystem={row.star_system} title={presentCommanders ? describePresent(presentCommanders) : undefined} />;
  };
  const renderFaction = (row) => row.station_faction ?? <span className="muted">—</span>;
  const renderDistance = (row) => (row.distance_from_star === null ? '—' : `${formatNumber(Math.round(row.distance_from_star))} ls`);

  const columns = isPlaces
    ? [
      { key: 'place_name', label: 'Docked at', sortKey: 'station', render: renderPlace },
      { key: 'star_system', label: 'System', sortKey: 'system', render: renderSystem },
      { key: 'station_faction', label: 'Faction', render: renderFaction },
      { key: 'distance_from_star', label: 'From star', align: 'right', render: renderDistance },
      { key: 'dock_count', label: 'Docks', align: 'right', sortKey: 'count', render: (row) => formatNumber(row.dock_count) },
      ...(commanderFilter === 'all' ? [{ key: 'commander_count', label: 'Commanders', align: 'right' }] : []),
      { key: 'first_docked', label: 'First docked', render: (row) => formatDateTime(row.first_docked) },
      { key: 'last_docked', label: 'Last docked', sortKey: 'timestamp', render: (row) => formatDateTime(row.last_docked) },
    ]
    : [
      { key: 'timestamp', label: 'Time', sortKey: 'timestamp', render: (row) => formatDateTime(row.timestamp) },
      ...(commanderFilter === 'all' ? [{ key: 'commander_name', label: 'Commander', render: (row) => `CMDR ${row.commander_name}` }] : []),
      { key: 'place_name', label: 'Docked at', sortKey: 'station', render: renderPlace },
      { key: 'star_system', label: 'System', sortKey: 'system', render: renderSystem },
      { key: 'station_faction', label: 'Faction', render: renderFaction },
      { key: 'distance_from_star', label: 'From star', align: 'right', sortKey: 'distance', render: renderDistance },
      { key: 'ship', label: 'Ship', render: renderDockShip },
    ];

  return (
    <DataTable
      tableId={tableId}
      isLoading={docksRequest.isLoading}
      rows={docksRequest.data?.rows ?? []}
      rowKey={isPlaces ? 'market_id' : 'id'}
      sorting={tableState.sorting}
      pagination={docksRequest.data && { ...docksRequest.data, onOffsetChange: tableState.onOffsetChange }}
      rowClassName={(row) => (commandersIn(row.star_system) ? 'is-commander-present' : undefined)}
      emptyMessage="No docks match."
      columns={columns}
    />
  );
}

function formatStationType(stationType) {
  return STATION_TYPE_LABELS[stationType] ?? stationType.replace(/([a-z])([A-Z])/g, '$1 $2');
}

function renderDockShip(dock) {
  if (dock.is_taxi) return <Badge tone="live">Taxi</Badge>;
  if (dock.is_multicrew) return <Badge tone="neutral">Multicrew</Badge>;
  if (!dock.ship_type_name) return <span className="muted">—</span>;
  return (
    <>
      {dock.ship_type_name}
      {dock.ship_name && <div className="muted small">{dock.ship_name}</div>}
    </>
  );
}
