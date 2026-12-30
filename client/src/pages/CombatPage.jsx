import { useState } from 'react';
import { ColumnChart, HeatmapChart, ScatterChart } from '../components/charts.jsx';
import ChoiceSearch from '../components/ChoiceSearch.jsx';
import ChoiceSelect from '../components/ChoiceSelect.jsx';
import CopyableSystem from '../components/CopyableSystem.jsx';
import DataTable from '../components/DataTable.jsx';
import FilterBar from '../components/FilterBar.jsx';
import { Badge, LoadingState, Section, StatCard, StatGrid } from '../components/ui.jsx';
import { useApi } from '../hooks/use-api.js';
import { useListFilters, useTableState } from '../hooks/use-list-filters.js';
import { formatCredits, formatDateTime, formatDuration, formatFullCredits, formatNumber, formatSystemName } from '../format.js';
import { formatPeriod, periodClickProps } from '../timeline-periods.js';
import { CombatSessionPanel } from './missions/CombatSessionPanel.jsx';
import './missions/missions.css';
import './combat/combat.css';

const KILL_SERIES = [
  { key: 'bounty', label: 'Bounties', className: 'chart-series-1' },
  { key: 'bond', label: 'Combat bonds', className: 'chart-series-2' },
];
// Three ships get their own colour on the session chart; the rest are "Other".
const SCATTER_SHIP_SLOTS = ['chart-series-1', 'chart-series-2', 'chart-series-3'];
const WEEKDAYS = [
  { key: 1, label: 'Mon', name: 'Monday' }, { key: 2, label: 'Tue', name: 'Tuesday' }, { key: 3, label: 'Wed', name: 'Wednesday' },
  { key: 4, label: 'Thu', name: 'Thursday' }, { key: 5, label: 'Fri', name: 'Friday' }, { key: 6, label: 'Sat', name: 'Saturday' },
  { key: 0, label: 'Sun', name: 'Sunday' },
];
const HOURS = Array.from({ length: 24 }, (_, hour) => ({ key: hour, label: hour % 3 === 0 ? String(hour).padStart(2, '0') : null }));
const DEATH_CAUSES = {
  player: { label: 'Commander', tone: 'danger', title: 'Killed by another player' },
  thargoid: { label: 'Thargoid', tone: 'accent' },
  structure: { label: 'Station defences', tone: 'warning', title: 'Shot down by a station, carrier, megaship or settlement' },
  npc: { label: 'NPC ship', tone: 'neutral' },
  on_foot: { label: 'On foot', tone: 'info', title: 'Killed by an NPC soldier' },
  self_destruct: { label: 'Self-destruct', tone: 'neutral' },
  heat: { label: 'Overheated', tone: 'warning', title: 'Heat damage just before' },
  unknown: { label: 'No killer logged', tone: 'neutral', title: 'A crash, the environment or something else the journal doesn\'t name' },
};
const END_REASONS = {
  supercruise: 'Supercruise', jump: 'Jumped', docked: 'Docked', died: 'Died', quit: 'Quit', crash: 'Game closed',
};
const SESSION_KINDS = {
  ax_conflict_zone: 'AX Conflict Zones',
  conflict_zone: 'Conflict Zones',
  power_conflict_zone: 'Power Conflict Zones',
  resource_extraction_site: 'Resource Extraction Sites',
  nav_beacon: 'Nav Beacons',
  compromised_nav_beacon: 'Compromised Nav Beacons',
  ring: 'Planetary Rings',
  other: 'Other Combat Sites',
};
const KILL_KINDS = {
  bounty: { label: 'Bounty', plural: 'Bounties', tone: 'info' },
  bond: { label: 'Combat bond', plural: 'Combat Bonds', tone: 'accent' },
  capship: { label: 'Capital ship', plural: 'Capital Ship Bonds', tone: 'warning' },
};
const NO_KILL_FILTERS = { kind: '', faction: '', target: '', ship: '' };
const LOST_VOUCHERS_NOTE = 'Bounties and combat bonds earned since the last hand-in, at face value (hand-ins often pay a bonus on top). Thargoid bonds aren\'t lost on death, so they aren\'t counted.';

export default function CombatPage({ commanderFilter }) {
  const { filters, updateFilter, queryParams } = useListFilters();
  const [utcOffset] = useState(() => -new Date().getTimezoneOffset());
  // One session chosen in the table, or one column of Kills Over Time, narrows the whole page to
  // its time (a session also to its commander), over the period chosen (which comes back when
  // it's cleared). Choosing one replaces the other.
  const [selectedSession, setSelectedSession] = useState(null);
  const [selectedPeriod, setSelectedPeriod] = useState(null);
  const selectSession = (session) => {
    setSelectedPeriod(null);
    setSelectedSession(session);
  };
  const selectPeriod = (period) => {
    setSelectedSession(null);
    setSelectedPeriod(period);
  };
  const rangeParams = selectedSession
    ? { commander: selectedSession.commander_id, period: '', from: selectedSession.started_at, to: selectedSession.is_open ? '' : selectedSession.ended_at }
    : selectedPeriod
      ? { commander: commanderFilter, period: '', from: selectedPeriod.from, to: selectedPeriod.to }
      : { commander: commanderFilter, period: queryParams.period, from: queryParams.from, to: queryParams.to };
  const listParams = { ...rangeParams, search: queryParams.search };
  // The kills list's filters live here, so a victim or faction clicked in Victims can show its kills.
  const [killFilters, setKillFilters] = useState(NO_KILL_FILTERS);
  const showKills = (filters) => {
    setKillFilters({ ...NO_KILL_FILTERS, ...filters });
    requestAnimationFrame(() => document.getElementById('combat-kills')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  const rangeOverride = selectedSession
    ? { label: `Session ${formatDateTime(selectedSession.started_at)} (${formatSessionLength(selectedSession.duration_s)})`, onClear: () => setSelectedSession(null) }
    : selectedPeriod && { label: selectedPeriod.label, onClear: () => setSelectedPeriod(null) };

  return (
    <>
      <CurrentSessionSection commanderFilter={commanderFilter} />
      <Section title="Combat" description="Kills, sessions and deaths from every journal. A session runs from dropping into a combat zone, ring or extraction site (or the first kill) until leaving it. Click a session's start time to see only that session.">
        <FilterBar filters={filters} updateFilter={updateFilter} searchPlaceholder="Search sessions, kills and deaths…" rangeOverride={rangeOverride} />
        <SummaryCards rangeParams={rangeParams} />
      </Section>
      <TimelineSection rangeParams={rangeParams} utcOffset={utcOffset} onSelectPeriod={selectPeriod} />
      <HeatmapSection rangeParams={rangeParams} utcOffset={utcOffset} />
      <SessionsSection rangeParams={rangeParams} listParams={listParams} commanderFilter={commanderFilter} onSelectSession={selectSession} />
      <KillsSection rangeParams={rangeParams} listParams={listParams} commanderFilter={commanderFilter} killFilters={killFilters} setKillFilters={setKillFilters} />
      <DeathsSection listParams={listParams} commanderFilter={commanderFilter} />
      <VictimsSection rangeParams={rangeParams} onShowKills={showKills} />
    </>
  );
}

/**
 * Only while fighting, like the Mining page's: a finished session is the Sessions table's first row
 * anyway. Shown with a massacre stack under way too, so the session is always found here.
 */
function CurrentSessionSection({ commanderFilter }) {
  const statusRequest = useApi('/api/stats/combat/status', { commander: commanderFilter });
  const fights = (statusRequest.data?.commanders ?? []).filter((combat) => combat.session.isFight);
  const shipStatusRequest = useApi(fights.length > 0 ? '/api/ship-status' : null, {}, ['shipStatus', 'journals']);
  if (fights.length === 0) return null;
  const shipStatusByCommander = new Map((shipStatusRequest.data?.commanders ?? []).map((status) => [status.commanderId, status]));
  return (
    <Section title="Current Session" description="The combat session under way.">
      {fights.map((combat) => (
        <CombatSessionPanel key={combat.commanderId} combat={combat} shipStatus={shipStatusByCommander.get(combat.commanderId) ?? null} showCommander={commanderFilter === 'all'} />
      ))}
    </Section>
  );
}

function SummaryCards({ rangeParams }) {
  const summaryRequest = useApi('/api/stats/combat-history/summary', rangeParams);
  return (
    <LoadingState requestState={summaryRequest}>
      {({ kills, sessions, deaths, interdictions }) => {
        const hours = sessions.seconds / 3600;
        const interdictionCount = (outcome) => interdictions.filter((row) => row.outcome === outcome).reduce((total, row) => total + row.count, 0);
        const totalInterdictions = interdictions.reduce((total, row) => total + row.count, 0);
        const byPlayers = interdictions.filter((row) => row.isPlayer).reduce((total, row) => total + row.count, 0);
        return (
          <StatGrid>
            <StatCard label="Kills" value={formatNumber(kills.kills)} tone="accent" detail={`${formatNumber(kills.bountyKills)} bounties · ${formatNumber(kills.bondKills)} bonds`} />
            <StatCard
              label="Earned"
              value={formatCredits(kills.bountyCredits + kills.bondCredits)}
              detail={`Bounties ${formatCredits(kills.bountyCredits)} · bonds ${formatCredits(kills.bondCredits)}`}
              title="Face value of the bounties and bonds; hand-ins often pay a bonus on top"
            />
            <StatCard label="Time in combat" value={formatDuration(sessions.seconds)} detail={`${formatNumber(sessions.sessions)} session${sessions.sessions === 1 ? '' : 's'}`} />
            <StatCard
              label="Kills per hour"
              value={hours > 0 ? formatNumber(Math.round((kills.kills / hours) * 10) / 10) : '—'}
              detail={sessions.bestKillsPerHour ? `Best session ${formatNumber(Math.round(sessions.bestKillsPerHour))}/h` : null}
              title="Across all sessions; the best is from sessions of 15 minutes or more"
            />
            <StatCard
              label="Deaths"
              value={formatNumber(deaths.deaths)}
              tone={deaths.deaths > 0 ? 'danger' : undefined}
              detail={deaths.deaths > 0 ? `${formatNumber(Math.round(kills.kills / deaths.deaths))} kills per death` : null}
            />
            <StatCard label="Vouchers lost" value={formatCredits(deaths.vouchersLost)} tone={deaths.vouchersLost > 0 ? 'warning' : undefined} detail="unclaimed at death" title={LOST_VOUCHERS_NOTE} />
            <StatCard
              label="Interdicted"
              value={formatNumber(totalInterdictions)}
              detail={`${formatNumber(interdictionCount('escaped'))} escaped · ${formatNumber(interdictionCount('submitted'))} submitted`}
              title={`${formatNumber(interdictionCount('pulled_out'))} lost the fight to escape; ${formatNumber(byPlayers)} by other commanders`}
            />
          </StatGrid>
        );
      }}
    </LoadingState>
  );
}

function TimelineSection({ rangeParams, utcOffset, onSelectPeriod }) {
  const timelineRequest = useApi('/api/stats/combat-history/timeline', { ...rangeParams, utcOffset });
  return (
    <Section id="combat-timeline" title="Kills Over Time" description="Click a column to see only its time on the whole page.">
      <LoadingState requestState={timelineRequest}>
        {({ bucket, periods }) => {
          if (periods.length === 0) return null;
          const columnClick = periodClickProps(periods, bucket, rangeParams, onSelectPeriod);
          const toGroups = (bountyKey, bondKey) => periods.map((period) => ({
            key: period.period,
            label: formatPeriod(period.period, bucket, true),
            fullLabel: formatPeriod(period.period, bucket, false),
            values: { bounty: period[bountyKey], bond: period[bondKey] },
          }));
          const per = { day: 'day', week: 'week', month: 'month' }[bucket];
          return (
            <>
              <div className="chart-card">
                <h3 className="subheading">Kills per {per}</h3>
                <ColumnChart isStacked label={`Kills per ${per}`} series={KILL_SERIES} groups={toGroups('bountyKills', 'bondKills')} formatValue={(value) => formatNumber(value)} {...columnClick} />
              </div>
              <div className="chart-card">
                <h3 className="subheading">Credits earned per {per}</h3>
                <p className="muted small">Face value of the bounties and bonds, before any hand-in bonus.</p>
                <ColumnChart
                  isStacked
                  label={`Credits earned per ${per}`}
                  series={KILL_SERIES}
                  groups={toGroups('bountyCredits', 'bondCredits')}
                  formatValue={(value, isFull) => (isFull ? formatFullCredits(value) : formatCredits(value))}
                  {...columnClick}
                />
              </div>
            </>
          );
        }}
      </LoadingState>
    </Section>
  );
}

function HeatmapSection({ rangeParams, utcOffset }) {
  const heatmapRequest = useApi('/api/stats/combat-history/heatmap', { ...rangeParams, utcOffset });
  return (
    <Section id="combat-heatmap" title="When You Fight" description="Kills by day of the week and hour, in your time zone.">
      <LoadingState requestState={heatmapRequest}>
        {({ cells }) => {
          const kills = new Map(cells.map((cell) => [`${cell.weekday}:${cell.hour}`, cell.kills]));
          const total = cells.reduce((sum, cell) => sum + cell.kills, 0);
          return (
            <HeatmapChart
              label="Kills by weekday and hour"
              rows={WEEKDAYS}
              columns={HOURS}
              getValue={(weekday, hour) => kills.get(`${weekday}:${hour}`) ?? 0}
              formatValue={(value) => formatNumber(value)}
              renderTooltip={(weekday, hour, value) => (
                <>
                  <div className="muted">{WEEKDAYS.find((day) => day.key === weekday).name} {formatHour(hour)}–{formatHour((hour + 1) % 24)}</div>
                  <strong>{formatNumber(value)} kills</strong>
                  {total > 0 && <span className="muted"> · {Math.round((value / total) * 1000) / 10}%</span>}
                </>
              )}
            />
          );
        }}
      </LoadingState>
    </Section>
  );
}

function SessionsSection({ rangeParams, listParams, commanderFilter, onSelectSession }) {
  const [sessionFilters, setSessionFilters] = useState({ kind: '', system: '', ship: '' });
  const filterParams = { ...listParams, ...sessionFilters };
  const tableState = useTableState({ tableId: 'combat.sessions', defaultSort: 'started_at', pageSize: 10, resetKey: JSON.stringify(filterParams) });
  const pointsRequest = useApi('/api/stats/combat-history/session-points', rangeParams);
  const choicesRequest = useApi('/api/stats/combat-history/filters', rangeParams);
  const sessionsRequest = useApi('/api/stats/combat-history/sessions', { ...filterParams, ...tableState.queryParams });
  const updateSessionFilter = (name, value) => setSessionFilters((current) => ({ ...current, [name]: value }));
  return (
    <Section id="combat-sessions" title="Sessions">
      <div className="chart-card">
        <h3 className="subheading">Session length and kill rate</h3>
        <p className="muted small">One dot per session of 5 minutes or more with a kill, coloured by ship.</p>
        <LoadingState requestState={pointsRequest}>
          {({ sessions }) => <SessionScatter sessions={sessions} />}
        </LoadingState>
      </div>

      <div className="combat-table-filters">
        <ChoiceSelect
          label="All Places"
          value={sessionFilters.kind}
          choices={choicesRequest.data?.sessions.kinds}
          onChange={(value) => updateSessionFilter('kind', value)}
          formatLabel={(kind) => SESSION_KINDS[kind] ?? SESSION_KINDS.other}
        />
        <ChoiceSearch label="All Systems" value={sessionFilters.system} choices={choicesRequest.data?.sessions.systems} onChange={(value) => updateSessionFilter('system', value)} formatLabel={formatSystemName} />
        <ChoiceSelect label="All Ships" value={sessionFilters.ship} choices={choicesRequest.data?.sessions.ships} onChange={(value) => updateSessionFilter('ship', value)} />
      </div>
      <DataTable
        tableId="combat.sessions"
        isLoading={sessionsRequest.isLoading}
        rows={sessionsRequest.data?.rows ?? []}
        sorting={tableState.sorting}
        pagination={sessionsRequest.data && { ...sessionsRequest.data, onOffsetChange: tableState.onOffsetChange }}
        emptyMessage="No combat sessions."
        columns={[
          {
            key: 'started_at',
            label: 'Started',
            sortKey: 'started_at',
            render: (session) => (
              <button type="button" className="link-button" title="Show only this session on the whole page" onClick={() => onSelectSession(session)}>
                {formatDateTime(session.started_at)}
              </button>
            ),
          },
          ...(commanderFilter === 'all' ? [{ key: 'commander_name', label: 'Commander' }] : []),
          { key: 'location', label: 'Where', wrap: true, render: (session) => <SessionPlace session={session} /> },
          { key: 'ship', label: 'Ship', render: renderShip },
          { key: 'duration_s', label: 'Length', align: 'right', sortKey: 'duration', render: (session) => formatSessionLength(session.duration_s) },
          { key: 'kills', label: 'Kills', align: 'right', sortKey: 'kills', render: (session) => formatNumber(session.kills) },
          { key: 'kills_per_hour', label: 'Per hour', align: 'right', sortKey: 'kills_per_hour', render: (session) => (session.duration_s >= 300 ? formatNumber(Math.round(session.kills_per_hour)) : '—') },
          { key: 'credits', label: 'Earned', align: 'right', sortKey: 'credits', render: (session) => <span title={formatFullCredits(session.credits)}>{formatCredits(session.credits)}</span> },
          { key: 'shields_down', label: 'Shields lost', align: 'right', render: (session) => formatNumber(session.shields_down) },
          { key: 'lowest_hull', label: 'Lowest hull', align: 'right', sortKey: 'lowest_hull', render: renderHull },
          { key: 'fighters_lost', label: 'Fighters lost', align: 'right', render: (session) => formatNumber(session.fighters_lost) },
          { key: 'shutdowns', label: 'Shutdowns', align: 'right', sortKey: 'shutdowns', render: (session) => (session.shutdowns > 0 ? <span title="Thargoid shutdown fields">{formatNumber(session.shutdowns)}</span> : '—') },
          { key: 'wingmates', label: 'Wing', align: 'right', render: renderWingmates },
          { key: 'end_reason', label: 'Ended', render: renderSessionEnd },
        ]}
      />
    </Section>
  );
}

function KillsSection({ rangeParams, listParams, commanderFilter, killFilters, setKillFilters }) {
  const filterParams = { ...listParams, ...killFilters };
  const tableState = useTableState({ tableId: 'combat.kills', defaultSort: 'timestamp', pageSize: 10, resetKey: JSON.stringify(filterParams) });
  const choicesRequest = useApi('/api/stats/combat-history/filters', rangeParams);
  const killsRequest = useApi('/api/stats/combat-history/kills', { ...filterParams, ...tableState.queryParams });
  const updateKillFilter = (name, value) => setKillFilters((current) => ({ ...current, [name]: value }));
  return (
    <Section id="combat-kills" title="Kills" description="Every kill. Thargoid variants are worked out from the bond's reward, which the journal logs without the ship.">
      <div className="combat-table-filters">
        <ChoiceSelect
          label="All Kinds"
          value={killFilters.kind}
          choices={choicesRequest.data?.kills.kinds}
          onChange={(value) => updateKillFilter('kind', value)}
          formatLabel={(kind) => KILL_KINDS[kind]?.plural ?? kind}
        />
        <ChoiceSearch label="All Victims" value={killFilters.target} choices={choicesRequest.data?.kills.targets} onChange={(value) => updateKillFilter('target', value)} />
        <ChoiceSearch label="All Factions" value={killFilters.faction} choices={choicesRequest.data?.kills.factions} onChange={(value) => updateKillFilter('faction', value)} />
        <ChoiceSelect label="All Ships" value={killFilters.ship} choices={choicesRequest.data?.kills.ships} onChange={(value) => updateKillFilter('ship', value)} />
      </div>
      <DataTable
        tableId="combat.kills"
        isLoading={killsRequest.isLoading}
        rows={killsRequest.data?.rows ?? []}
        sorting={tableState.sorting}
        pagination={killsRequest.data && { ...killsRequest.data, onOffsetChange: tableState.onOffsetChange }}
        emptyMessage="No kills."
        columns={[
          { key: 'timestamp', label: 'Time', sortKey: 'timestamp', render: (kill) => formatDateTime(kill.timestamp) },
          ...(commanderFilter === 'all' ? [{ key: 'commander_name', label: 'Commander' }] : []),
          { key: 'kind', label: 'Kind', sortKey: 'kind', render: renderKillKind },
          { key: 'target_name', label: 'Victim', sortKey: 'target', wrap: true, render: renderVictim },
          { key: 'victim_faction', label: 'Faction', sortKey: 'faction', wrap: true, render: (kill) => kill.victim_faction ?? '—' },
          { key: 'reward', label: 'Reward', align: 'right', sortKey: 'reward', render: (kill) => <span title={formatFullCredits(kill.reward)}>{formatCredits(kill.reward)}</span> },
          { key: 'ship', label: 'Your ship', render: renderShip },
          { key: 'session_location', label: 'Where', wrap: true, render: (kill) => <SessionPlace session={{ location: kill.session_location, star_system: kill.star_system }} /> },
        ]}
      />
    </Section>
  );
}

function SessionScatter({ sessions }) {
  // The three ships with the most sessions get a colour each; the rest fold into "Other".
  const sessionsByShip = new Map();
  for (const session of sessions) {
    const ship = session.ship_type_name ?? 'Unknown';
    sessionsByShip.set(ship, (sessionsByShip.get(ship) ?? 0) + 1);
  }
  const rankedShips = [...sessionsByShip].sort((first, second) => second[1] - first[1]).map(([ship]) => ship);
  const namedShips = rankedShips.slice(0, SCATTER_SHIP_SLOTS.length);
  const series = [
    ...namedShips.map((ship, index) => ({ key: ship, label: ship, className: SCATTER_SHIP_SLOTS[index] })),
    ...(rankedShips.length > namedShips.length ? [{ key: 'other', label: 'Other ships', className: 'chart-series-other' }] : []),
  ];
  const points = sessions.map((session) => ({
    key: session.id,
    x: session.duration_s / 3600,
    y: session.kills_per_hour,
    seriesKey: namedShips.includes(session.ship_type_name ?? 'Unknown') ? session.ship_type_name ?? 'Unknown' : 'other',
    session,
  }));
  return (
    <ScatterChart
      label="Sessions by length and kills per hour"
      points={points}
      series={series}
      xLabel="Session length (hours)"
      yLabel="Kills per hour"
      formatX={(value) => `${formatNumber(value)}h`}
      formatY={(value) => formatNumber(value)}
      renderTooltip={({ session }) => (
        <>
          <div className="muted">{formatDateTime(session.started_at)}</div>
          <div>{[session.location, formatSystemName(session.star_system)].filter(Boolean).join(' · ') || 'Unknown location'}</div>
          <div className="muted">{session.ship_name ? `${session.ship_name} (${session.ship_type_name})` : session.ship_type_name}</div>
          <strong>{formatNumber(session.kills)} kills in {formatSessionLength(session.duration_s)} · {formatNumber(Math.round(session.kills_per_hour))}/h</strong>
          <div className="muted">{formatCredits(session.credits)} earned</div>
        </>
      )}
    />
  );
}

function DeathsSection({ listParams, commanderFilter }) {
  const [deathFilters, setDeathFilters] = useState({ cause: '', killer: '', system: '', ship: '' });
  const filterParams = { ...listParams, ...deathFilters };
  const tableState = useTableState({ tableId: 'combat.deaths', defaultSort: 'timestamp', pageSize: 10, resetKey: JSON.stringify(filterParams) });
  const deathsRequest = useApi('/api/stats/combat-history/deaths', { ...filterParams, ...tableState.queryParams });
  const rangeParams = { commander: listParams.commander, period: listParams.period, from: listParams.from, to: listParams.to };
  const summaryRequest = useApi('/api/stats/combat-history/summary', rangeParams);
  const choicesRequest = useApi('/api/stats/combat-history/filters', rangeParams);
  const causes = summaryRequest.data?.deaths.byCause ?? [];
  const updateDeathFilter = (name, value) => setDeathFilters((current) => ({ ...current, [name]: value }));
  const causeChoices = choicesRequest.data?.deaths.causes
    .map((choice) => ({ ...choice, label: (DEATH_CAUSES[choice.value] ?? DEATH_CAUSES.unknown).label }))
    .sort((first, second) => first.label.localeCompare(second.label));
  return (
    <Section id="combat-deaths" title="Deaths" description={`Vouchers lost: ${LOST_VOUCHERS_NOTE.charAt(0).toLowerCase()}${LOST_VOUCHERS_NOTE.slice(1)}`}>
      {causes.length > 0 && (
        <div className="combat-causes">
          {causes.map((cause) => {
            const display = DEATH_CAUSES[cause.cause] ?? DEATH_CAUSES.unknown;
            const isSelected = deathFilters.cause === cause.cause;
            return (
              <button
                key={cause.cause}
                type="button"
                className={isSelected ? 'combat-cause combat-cause-selected' : 'combat-cause'}
                title={`${display.title ? `${display.title}. ` : ''}${isSelected ? 'Click to show every cause' : 'Click to show only these'}`}
                aria-pressed={isSelected}
                onClick={() => updateDeathFilter('cause', isSelected ? '' : cause.cause)}
              >
                <Badge tone={display.tone}>{display.label}</Badge>
                <strong>{formatNumber(cause.count)}</strong>
                {cause.vouchersLost > 0 && <span className="muted small">{formatCredits(cause.vouchersLost)} lost</span>}
              </button>
            );
          })}
        </div>
      )}
      <div className="combat-table-filters">
        <ChoiceSelect label="All Causes" value={deathFilters.cause} choices={causeChoices} onChange={(value) => updateDeathFilter('cause', value)} />
        <ChoiceSearch label="All Killers" value={deathFilters.killer} choices={choicesRequest.data?.deaths.killers} onChange={(value) => updateDeathFilter('killer', value)} />
        <ChoiceSearch label="All Systems" value={deathFilters.system} choices={choicesRequest.data?.deaths.systems} onChange={(value) => updateDeathFilter('system', value)} formatLabel={formatSystemName} />
        <ChoiceSelect label="All Ships" value={deathFilters.ship} choices={choicesRequest.data?.deaths.ships} onChange={(value) => updateDeathFilter('ship', value)} />
      </div>
      <DataTable
        tableId="combat.deaths"
        isLoading={deathsRequest.isLoading}
        rows={deathsRequest.data?.rows ?? []}
        sorting={tableState.sorting}
        pagination={deathsRequest.data && { ...deathsRequest.data, onOffsetChange: tableState.onOffsetChange }}
        emptyMessage="No deaths. Fly safe!"
        columns={[
          { key: 'timestamp', label: 'Time', sortKey: 'timestamp', render: (death) => formatDateTime(death.timestamp) },
          ...(commanderFilter === 'all' ? [{ key: 'commander_name', label: 'Commander' }] : []),
          { key: 'cause', label: 'Cause', sortKey: 'cause', render: renderDeathCause },
          { key: 'killer_name', label: 'Killer', sortKey: 'killer', wrap: true, render: renderKiller },
          { key: 'killer_ship_name', label: 'Killer\'s ship', render: (death) => death.killer_ship_name ?? '—' },
          { key: 'ship', label: 'Your ship', render: renderShip },
          { key: 'star_system', label: 'System', sortKey: 'system', render: (death) => <CopyableSystem starSystem={death.star_system} /> },
          { key: 'vouchers_lost', label: 'Vouchers lost', align: 'right', sortKey: 'vouchers_lost', render: (death) => (death.vouchers_lost > 0 ? <span title={formatFullCredits(death.vouchers_lost)}>{formatCredits(death.vouchers_lost)}</span> : '—') },
        ]}
      />
    </Section>
  );
}

function VictimsSection({ rangeParams, onShowKills }) {
  const [victimKind, setVictimKind] = useState('');
  const [factionKind, setFactionKind] = useState('');
  const victimsRequest = useApi('/api/stats/combat-history/victims', { ...rangeParams, kind: victimKind, factionKind });
  return (
    <Section id="combat-victims" title="Victims" description="What you killed: ships from bounties and Thargoids from their bonds, bounty kills by pilot rank (known when the pilot was fully scanned first), and kills by faction.">
      <LoadingState requestState={victimsRequest}>
        {({ byVictim, byRank, byFaction }) => {
          const victimKills = byVictim.reduce((total, row) => total + row.kills, 0);
          const bountyKills = byRank.reduce((total, row) => total + row.kills, 0);
          const allKills = byFaction.reduce((total, row) => total + row.kills, 0);
          return (
            <div className="combat-victims">
              <ShareTable
                tableId="combat.victimShips"
                title="Victim"
                titleControl={<KillKindSelect value={victimKind} onChange={setVictimKind} />}
                rows={byVictim.map((row) => ({ key: row.name, label: row.name, kills: row.kills, credits: row.credits, canSelect: row.hasType }))}
                total={victimKills}
                onSelect={(row) => onShowKills({ kind: victimKind, target: row.label })}
              />
              <ShareTable
                tableId="combat.victimRanks"
                title="Pilot rank"
                rows={byRank.filter((row) => row.kills > 0).map((row) => ({ key: row.rank ?? 'unknown', label: row.rank ?? 'Not scanned', kills: row.kills }))}
                total={bountyKills}
                isOrdered
              />
              <ShareTable
                tableId="combat.victimFactions"
                title="Faction"
                titleControl={<KillKindSelect value={factionKind} onChange={setFactionKind} />}
                rows={byFaction.map((row) => ({ key: row.faction ?? '?', label: row.faction ?? 'Unknown', kills: row.kills, credits: row.credits, canSelect: row.faction !== null }))}
                total={allKills}
                // The kills list has no "all bonds" choice (capital ship bonds are their own kind), so bonds show every kind there.
                onSelect={(row) => onShowKills({ kind: factionKind === 'bounty' ? 'bounty' : '', faction: row.label })}
              />
            </div>
          );
        }}
      </LoadingState>
    </Section>
  );
}

/** A small choice of all kills, bounties or combat bonds, for one table. */
function KillKindSelect({ value, onChange }) {
  return (
    <select className="select-small" value={value} onChange={(changeEvent) => onChange(changeEvent.target.value)} aria-label="Kind of kill">
      <option value="">All kills</option>
      <option value="bounty">Bounties</option>
      <option value="bond">Combat bonds</option>
    </select>
  );
}

/**
 * A table of kills with a share bar; isOrdered keeps the given order (ranks) instead of sorting by
 * kills. titleControl (a small filter, say) goes beside the title. With onSelect, the labels of
 * rows with canSelect are links to that row (its kills, say).
 */
function ShareTable({ tableId, title, titleControl = null, rows, total, isOrdered = false, onSelect = null }) {
  const hasCredits = rows.some((row) => row.credits !== undefined);
  // Bars are scaled to the largest row so they stay readable; the share of all kills is in the tooltip.
  const maxKills = Math.max(1, ...rows.map((row) => row.kills));
  return (
    <section>
      <div className="combat-share-header">
        <h4 className="category-table-title">{title}</h4>
        {titleControl}
      </div>
      <DataTable
        tableId={tableId}
        rowKey="key"
        rows={isOrdered ? rows : [...rows].sort((first, second) => second.kills - first.kills)}
        pageSize={10}
        emptyMessage="No kills."
        columns={[
          {
            key: 'label',
            label: title,
            render: (row) => (onSelect && row.canSelect
              ? <button type="button" className="link-button" title="Show these kills" onClick={() => onSelect(row)}>{row.label}</button>
              : row.label),
          },
          {
            key: 'kills',
            label: 'Kills',
            render: (row) => (
              <span className="category-amount" title={`${total ? Math.round((row.kills / total) * 1000) / 10 : 0}%`}>
                <span className="category-bar-track"><span className="category-bar chart-series-1" style={{ width: `${(row.kills / maxKills) * 100}%` }} /></span>
                <span className="category-amount-value">{formatNumber(row.kills)}</span>
              </span>
            ),
          },
          ...(hasCredits ? [{ key: 'credits', label: 'Earned', align: 'right', render: (row) => <span title={formatFullCredits(row.credits)}>{formatCredits(row.credits)}</span> }] : []),
        ]}
      />
    </section>
  );
}

function SessionPlace({ session }) {
  // The body names the system too ("HIP 23402 A 3"), so it's shown in place of it when known.
  const system = (session.body || session.star_system) ? <CopyableSystem starSystem={session.star_system}>{session.body ?? undefined}</CopyableSystem> : null;
  if (!session.location) return system ?? '—';
  return (
    <>
      {session.location}
      {system && <div className="muted small">{system}</div>}
    </>
  );
}

/** The ship type, with the commander's name for it underneath. */
function renderShip(row) {
  if (!row.ship_type_name) return row.ship_name || '—';
  return (
    <>
      {row.ship_type_name}
      {row.ship_name && <div className="muted small">{row.ship_name}</div>}
    </>
  );
}

function renderHull(session) {
  if (session.lowest_hull === null) return <span className="muted" title="The hull never fell below 80%">—</span>;
  const percent = Math.round(session.lowest_hull * 100);
  return <span className={percent < 40 ? 'combat-hull-low' : undefined}>{percent}%</span>;
}

function renderWingmates(session) {
  if (session.wingmates.length === 0) return '—';
  return <span title={session.wingmates.map((name) => `CMDR ${name}`).join('\n')}>{formatNumber(session.wingmates.length)}</span>;
}

function renderKillKind(kill) {
  const display = KILL_KINDS[kill.kind] ?? { label: kill.kind, tone: 'neutral' };
  return <Badge tone={display.tone}>{display.label}</Badge>;
}

/** The victim's ship (or Thargoid), with the pilot's name and rank underneath when known. */
function renderVictim(kill) {
  const pilot = [kill.pilot_name, kill.pilot_rank].filter(Boolean).join(' · ');
  if (!kill.target_name && !pilot) return '—';
  return (
    <>
      {kill.target_name ?? 'Unknown ship'}
      {pilot && <div className="muted small">{pilot}</div>}
    </>
  );
}

function renderSessionEnd(session) {
  if (session.is_open) return <Badge tone="live">Under way</Badge>;
  if (session.died) return <Badge tone="danger">Died</Badge>;
  return END_REASONS[session.end_reason] ?? '—';
}

function renderDeathCause(death) {
  const display = DEATH_CAUSES[death.cause] ?? DEATH_CAUSES.unknown;
  return <Badge tone={display.tone} title={display.title}>{display.label}</Badge>;
}

function renderKiller(death) {
  if (!death.killer_name) return death.killer_count > 1 ? `${death.killer_count} attackers` : '—';
  const name = death.cause === 'player' ? `CMDR ${death.killer_name}` : death.killer_name;
  return (
    <>
      {name}
      {death.killer_count > 1 && <span className="muted"> and {death.killer_count - 1} more</span>}
      {death.killer_rank && <div className="muted small">{death.killer_rank}</div>}
    </>
  );
}

/** Hours and minutes: "3h 12m", or "12m" under an hour. */
function formatSessionLength(seconds) {
  if (!(seconds > 0)) return '—';
  const totalMinutes = Math.round(seconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  return hours > 0 ? `${hours}h ${totalMinutes % 60}m` : `${totalMinutes}m`;
}

function formatHour(hour) {
  return `${String(hour).padStart(2, '0')}:00`;
}
