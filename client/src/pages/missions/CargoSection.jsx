import { useState } from 'react';
import DataTable from '../../components/DataTable.jsx';
import { Badge, LoadingState, ProgressBar, Section, StatCard, StatGrid } from '../../components/ui.jsx';
import { formatCredits, formatDateTime, formatFullCredits, formatNumber, formatRelativeTime, formatSystemName } from '../../format.js';
import { useApi } from '../../hooks/use-api.js';
import { STORED_BOOLEAN, useStoredState } from '../../hooks/use-stored-state.js';
import { getCategoryLabel, getDestinationText, getStationNames, isMissionDone, renderExpiry, renderMissionFaction, renderPlace, renderStatus } from './mission-display.jsx';
import StackRewardCard from './StackRewardCard.jsx';

export function CargoSection({ commanderFilter }) {
  const [showAllTypes, setShowAllTypes] = useState(false);
  const [hideFilled, setHideFilled] = useStoredState('missions.cargo.hideFilled', false, STORED_BOOLEAN);
  const [showMissions, setShowMissions] = useStoredState('missions.cargo.showMissions', false, STORED_BOOLEAN);
  const cargoRequest = useApi('/api/stats/missions/cargo', { commander: commanderFilter });
  const showCommander = commanderFilter === 'all';

  return (
    <Section
      id="missions-cargo"
      title="Mining & Cargo"
      description="Open missions that need a commodity, with what’s been delivered and what’s in the hold now."
      actions={(
        <label className="checkbox">
          <input type="checkbox" checked={showAllTypes} onChange={(changeEvent) => setShowAllTypes(changeEvent.target.checked)} />
          Include Delivery and Source Missions
        </label>
      )}
    >
      <LoadingState requestState={cargoRequest}>
        {({ missions: allMissions }) => {
          const missions = showAllTypes ? allMissions : allMissions.filter((mission) => mission.category === 'mining');
          if (missions.length === 0) {
            return <div className="notice">{showAllTypes ? 'No open cargo missions.' : 'No open mining missions.'}</div>;
          }
          const commodities = summarizeCommodities(missions, cargoRequest.data.commodities);
          return (
            <>
              <CargoOverview missions={missions} commodities={commodities} currentShips={cargoRequest.data.currentShips ?? []} />
              <DataTable
                tableId="missions.cargoCommodities"
                rowKey="key"
                rows={commodities}
                // Everything delivered: nothing left to do but hand them in, so it steps back.
                rowClassName={(row) => (isAllFilled(row) ? 'mission-commodity-filled' : undefined)}
                columns={[
                  { key: 'commodityName', label: 'Commodity' },
                  ...(showCommander ? [{ key: 'commanderName', label: 'Commander', render: (row) => `CMDR ${row.commanderName}` }] : []),
                  {
                    key: 'missionCount',
                    label: 'Missions',
                    align: 'right',
                    render: (row) => (row.filledCount && !isAllFilled(row)
                      ? <>{row.missionCount} <span className="muted">({row.filledCount} filled)</span></>
                      : row.missionCount),
                  },
                  {
                    key: 'progress',
                    label: 'Delivered',
                    sortValue: (row) => row.delivered / (row.required || 1),
                    render: (row) => (
                      <span className="mission-progress-cell">
                        <ProgressBar value={row.delivered} max={row.required} />
                        <span>{formatNumber(row.delivered)} / {formatNumber(row.required)} t</span>
                      </span>
                    ),
                  },
                  { key: 'remaining', label: 'Remaining', align: 'right', render: (row) => (row.remaining ? `${formatNumber(row.remaining)} t` : <span className="muted">—</span>) },
                  { key: 'inCargo', label: 'In Hold', align: 'right', render: renderInHold },
                  {
                    key: 'stillToFind',
                    label: 'Still Needed',
                    align: 'right',
                    render: (row) => {
                      if (isAllFilled(row)) return <Badge tone="live" title="Everything delivered; return to hand in">Filled</Badge>;
                      if (row.stillToFind) return <strong title={row.isInCargoExact ? undefined : APPROXIMATE_TITLE}>{row.isInCargoExact ? '' : '≈ '}{formatNumber(row.stillToFind)} t</strong>;
                      // What's left to deliver is all in the hold.
                      return <Badge tone="live" title={row.isInCargoExact ? 'What’s left to deliver is in the hold' : APPROXIMATE_TITLE}>In Hold</Badge>;
                    },
                  },
                  {
                    key: 'stations',
                    label: 'Deliver To',
                    wrap: true,
                    sortValue: (row) => row.stations[0]?.station ?? '',
                    render: renderStationNeeds,
                  },
                  { key: 'reward', label: 'Reward', align: 'right', render: (row) => <span title={formatFullCredits(row.reward)}>{formatCredits(row.reward)}</span> },
                ]}
              />
              {commodities.some((commodity) => !commodity.isInCargoExact) && (
                <p className="muted small">≈ {APPROXIMATE_TITLE}</p>
              )}
              {/* Closed by default: the commodity table's Deliver To says where each commodity goes, so
                  the full list is only for the details. Kept open once opened. The <details> is only the
                  toggle (looking like the massacre stack's), with the table after it, so Hide Filled can
                  share its line without being part of the toggle. */}
              <div className="section-toolbar mission-list-toolbar">
                <details className="details" open={showMissions} onToggle={(toggleEvent) => setShowMissions(toggleEvent.currentTarget.open)}>
                  <summary>Show {formatNumber(missions.length)} {missions.length === 1 ? 'mission' : 'missions'}</summary>
                </details>
                {showMissions && (
                  <label className="checkbox">
                    <input type="checkbox" checked={hideFilled} onChange={(changeEvent) => setHideFilled(changeEvent.target.checked)} />
                    Hide Filled Missions
                  </label>
                )}
              </div>
              {showMissions && (
                <DataTable
                  tableId="missions.cargoMissions"
                  rows={hideFilled ? missions.filter((mission) => !isReady(mission)) : missions}
                  emptyMessage={hideFilled ? 'Every mission is filled.' : undefined}
                  columns={[
                    { key: 'category', label: 'Type', render: (row) => getCategoryLabel(row.category) },
                    ...(showCommander ? [{ key: 'commander_name', label: 'Commander', render: (row) => `CMDR ${row.commander_name}` }] : []),
                    { key: 'commodity_name', label: 'Commodity' },
                    {
                      key: 'progress',
                      label: 'Delivered',
                      sortValue: (row) => row.delivered / (row.commodity_count || 1),
                      render: (row) => (
                        <span className="mission-progress-cell">
                          <ProgressBar value={row.delivered} max={row.commodity_count} />
                          <span>{formatNumber(row.delivered)} / {formatNumber(row.commodity_count)} t</span>
                        </span>
                      ),
                    },
                    { key: 'faction', label: 'Faction', wrap: true, render: renderMissionFaction },
                    {
                      key: 'destination',
                      label: 'Deliver To',
                      sortValue: getDestinationText,
                      render: (row) => renderPlace(row.destination_system, row.destination_station),
                    },
                    { key: 'reward', label: 'Reward', align: 'right', render: (row) => <span title={formatFullCredits(row.reward)}>{formatCredits(row.reward)}</span> },
                    { key: 'status', label: 'Status', render: renderStatus },
                    { key: 'expiry', label: 'Expires', render: renderExpiry },
                  ]}
                />
              )}
            </>
          );
        }}
      </LoadingState>
    </Section>
  );
}

/**
 * The stack at a glance, for the missions shown: reward (click to copy the shareable part), missions
 * and stations, what's ready to hand in, tonnage, reward per tonne, trips left and the next expiry.
 */
function CargoOverview({ missions, commodities, currentShips }) {
  const readyMissions = missions.filter(isReady);
  const stationNames = getStationNames(missions);
  const reward = sumOf(missions, (mission) => mission.reward);
  const required = sumOf(commodities, (row) => row.required);
  const delivered = sumOf(commodities, (row) => row.delivered);
  const remaining = sumOf(commodities, (row) => row.remaining);
  const stillToMine = sumOf(commodities, (row) => row.stillToFind);
  const isHoldApproximate = commodities.some((row) => !row.isInCargoExact);
  const nextExpiry = missions.filter((mission) => !isMissionDone(mission)).map((mission) => mission.expiry).filter(Boolean).sort()[0] ?? null;

  return (
    <StatGrid>
      <StackRewardCard reward={reward} wingReward={sumOf(missions.filter((mission) => mission.is_wing), (mission) => mission.reward)} missions={missions} />
      <StatCard label="Missions" value={formatNumber(missions.length)}
        detail={(
          <>
            {formatNumber(readyMissions.length)} filled
            {' · '}
            <span title={stationNames.join(', ')}>{formatNumber(stationNames.length)} {stationNames.length === 1 ? 'station' : 'stations'}</span>
          </>
        )} />
      <StatCard label="Ready to Hand In" value={formatCredits(sumOf(readyMissions, (mission) => mission.reward))}
        detail={readyMissions.length ? `${formatNumber(readyMissions.length)} filled ${readyMissions.length === 1 ? 'mission' : 'missions'}` : 'None filled yet'} />
      {/* What's still to mine is on hover: the commodity table's Still Needed shows it too, and a second line didn't fit. */}
      <StatCard label="Delivered" value={`${formatNumber(delivered)} t`}
        title={`${isHoldApproximate ? '≈ ' : ''}${formatNumber(stillToMine)} t still to mine (still to deliver, less what’s in the hold)`}
        detail={(
          <>
            <ProgressBar value={delivered} max={required} />
            of {formatNumber(required)} t
          </>
        )} />
      <StatCard label="Per Tonne" value={formatCredits(required ? reward / required : 0)} title="Reward ÷ tonnes required" />
      {renderTripsCard(remaining, missions, currentShips)}
      <StatCard label="Next Expiry" value={nextExpiry ? formatRelativeTime(nextExpiry) : '—'} detail={nextExpiry ? formatDateTime(nextExpiry) : null} />
    </StatGrid>
  );
}

/** Deliveries still to make in the ship being flown: what's left to deliver ÷ what it carries. */
function renderTripsCard(remaining, missions, currentShips) {
  const commanderIds = new Set(missions.map((mission) => mission.commander_id));
  // Missions of several commanders shown: whose ship would it be?
  const ship = commanderIds.size === 1 ? currentShips.find((candidate) => commanderIds.has(candidate.commanderId)) : null;
  if (!remaining) return <StatCard label="Trips Left" value="0" detail="Everything delivered" />;
  if (!ship?.cargoCapacity) {
    const reason = commanderIds.size > 1 ? 'Choose a commander' : 'Ship’s cargo capacity unknown';
    return <StatCard label="Trips Left" value="—" detail={reason} />;
  }
  const shipLabel = ship.shipName || ship.shipTypeName;
  return (
    <StatCard label="Trips Left" value={`≈ ${formatNumber(Math.ceil(remaining / ship.cargoCapacity))}`}
      title={`${formatNumber(remaining)} t to deliver ÷ ${formatNumber(ship.cargoCapacity)} t of cargo space`}
      detail={`in the ${shipLabel} (${formatNumber(ship.cargoCapacity)} t)`} />
  );
}

function sumOf(rows, getValue) {
  return rows.reduce((total, row) => total + (getValue(row) ?? 0), 0);
}

const APPROXIMATE_TITLE = 'Approximate: worked out from journal events, as the game’s own list of the hold isn’t available. It’s exact again after the next one (at the latest, at login).';

function renderInHold(row) {
  if (row.isInCargoExact) return row.inCargo ? `${formatNumber(row.inCargo)} t` : <span className="muted">—</span>;
  return <span title={APPROXIMATE_TITLE}>≈ {formatNumber(row.inCargo)} t</span>;
}

/** Delivered in full (or its objective done), waiting to be handed in: shown as Filled. */
function isReady(mission) {
  return mission.status === 'filled' || mission.status === 'redirected';
}

/** Every mission for the commodity is delivered in full, waiting to be handed in. */
function isAllFilled(row) {
  return row.missionCount > 0 && row.filledCount === row.missionCount;
}

/**
 * Where a commodity still has to go: one entry per station with tonnes left to deliver there, the
 * soonest expiring first. The hold isn't tied to a mission until it's delivered, so it's assigned in
 * that same order, top entry first: a guess, but the one that matches delivering to what expires first.
 */
function getStationNeeds(missions, inCargo) {
  const stationsByPlace = new Map();
  for (const mission of missions) {
    if (!mission.remaining) continue;
    // Mining and source missions name the station they're handed in at; older ones may not.
    const system = mission.destination_system ?? mission.origin_system;
    const station = mission.destination_station ?? mission.destination_settlement ?? mission.origin_station ?? system ?? 'Unknown';
    const place = `${system}|${station}`;
    const need = stationsByPlace.get(place) ?? { place, system, station, remaining: 0, expiry: null };
    need.remaining += mission.remaining;
    if (mission.expiry && (!need.expiry || mission.expiry < need.expiry)) need.expiry = mission.expiry;
    stationsByPlace.set(place, need);
  }
  let holdLeft = inCargo;
  return [...stationsByPlace.values()]
    .sort((first, second) => (first.expiry ?? '9999').localeCompare(second.expiry ?? '9999') || second.remaining - first.remaining)
    .map((need) => {
      const inHold = Math.min(need.remaining, holdLeft);
      holdLeft -= inHold;
      return { ...need, inHold, stillToFind: need.remaining - inHold };
    });
}

function renderStationNeeds(row) {
  if (row.stations.length === 0) return <span className="muted">—</span>;
  const systemCount = new Set(row.stations.map((need) => need.system)).size;
  const approximate = row.isInCargoExact ? '' : '≈ ';
  return (
    <span className="mission-station-needs">
      {row.stations.map((need) => {
        const holdNote = need.inHold
          ? `${approximate}${formatNumber(need.inHold)} t from the hold, ${approximate}${formatNumber(need.stillToFind)} t still needed`
          : `${formatNumber(need.stillToFind)} t still needed`;
        const isCovered = need.stillToFind === 0;
        return (
          <span key={need.place} className={isCovered ? 'mission-station-need mission-station-need-covered' : 'mission-station-need'}
            title={`${[formatSystemName(need.system), need.station].filter(Boolean).join(' · ')}\n${formatNumber(need.remaining)} t to deliver: ${holdNote}`}>
            {systemCount > 1 && need.system && need.system !== need.station ? `${formatSystemName(need.system)} · ` : ''}{need.station}
            {' '}<span className="muted">{formatNumber(need.remaining)} t</span>
            {isCovered && <span className="mission-station-need-check" aria-label="in the hold">✓</span>}
          </span>
        );
      })}
    </span>
  );
}

/** The server's commodity totals, limited to the commodities of the missions shown. */
function summarizeCommodities(missions, allCommodities) {
  const totalsByKey = new Map();
  for (const mission of missions) {
    const key = `${mission.commander_id}|${mission.commodity}`;
    const totals = totalsByKey.get(key) ?? { missionCount: 0, filledCount: 0, required: 0, delivered: 0, remaining: 0, reward: 0, missions: [] };
    totals.missions.push(mission);
    totals.missionCount += 1;
    if (mission.status === 'filled') totals.filledCount += 1;
    totals.required += mission.commodity_count;
    totals.delivered += mission.delivered;
    totals.remaining += mission.remaining;
    totals.reward += mission.reward ?? 0;
    totalsByKey.set(key, totals);
  }
  return allCommodities
    .filter((commodity) => totalsByKey.has(commodity.key))
    .map((commodity) => {
      const { missions: commodityMissions, ...totals } = totalsByKey.get(commodity.key);
      return {
        ...commodity,
        ...totals,
        stillToFind: Math.max(0, totals.remaining - commodity.inCargo),
        stations: getStationNeeds(commodityMissions, commodity.inCargo),
      };
    })
    // Ones still being worked on first (the server's order: most left to deliver first).
    .sort((first, second) => Number(isAllFilled(first)) - Number(isAllFilled(second)));
}
