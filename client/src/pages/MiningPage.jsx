import { useState } from 'react';
import { ColumnChart } from '../components/charts.jsx';
import ChoiceSearch from '../components/ChoiceSearch.jsx';
import ChoiceSelect from '../components/ChoiceSelect.jsx';
import CopyableSystem from '../components/CopyableSystem.jsx';
import DataTable from '../components/DataTable.jsx';
import FilterBar from '../components/FilterBar.jsx';
import { Badge, LoadingState, Section, StatCard, StatGrid, StatGroupCard } from '../components/ui.jsx';
import { formatCredits, formatDateTime, formatFullCredits, formatNumber, formatRelativeTime, formatSystemName } from '../format.js';
import { useApi } from '../hooks/use-api.js';
import { useListFilters, useTableState } from '../hooks/use-list-filters.js';
import { useNow } from '../hooks/use-now.js';
import { formatPeriod, periodClickProps } from '../timeline-periods.js';
import './missions/missions.css';
import './mining/mining.css';

const METHODS = [
  { key: 'core', label: 'Core', className: 'chart-series-1', tone: 'accent', note: 'Fragments of a rock you cracked: its core material, and the other materials it listed while its core was still coming in.' },
  { key: 'laser', label: 'Laser', className: 'chart-series-2', tone: 'info', note: 'Everything else mined from asteroids: mining lasers, the Type-11\'s repeater and subsurface deposits.' },
  { key: 'surface', label: 'Surface', className: 'chart-series-3', tone: 'warning', note: 'Mined on a planet\'s surface in the Rhino SRV.' },
];
const METHOD_LABELS = Object.fromEntries(METHODS.map((method) => [method.key, method.label]));
const END_REASONS = {
  supercruise: 'Supercruise', jump: 'Jumped', docked: 'Docked', died: 'Died', quit: 'Quit', crash: 'Game closed',
  srv_docked: 'SRV docked', srv_lost: 'SRV lost',
};
const CYCLE_NOTE = 'From the last rock\'s last fragment (or dropping into the ring) until the next crack, and not counted when it had more than 30 minutes without mining (time away). Cores without a known start (cracked first after logging in inside the ring) aren\'t counted.';
const LOST_NOTE = 'Mined cargo that was never sold: destroyed with the ship or SRV, ejected (meeting a pirate\'s demand included), or left behind in a Rhino the game sent back to the ship at a relog, or that you left out (counted when it next launches, as it comes out empty). Ejected cargo only counts up to the mined tonnes of it aboard.';
// Fewer limpets than this left warns.
const LOW_LIMPETS = 5;
// Less of the Rhino's tank than this left warns, and under half of it is an alarm.
const LOW_SRV_FUEL_SHARE = 0.25;
// The Rhino's hull below this warns. The game logs it in steps of about a fifth (79%, 59%, 39%
// seen), so this catches the last step before it's lost, not a figure somewhere between.
const LOW_SRV_HULL = 0.2;
// The Rhino's fuel time left goes by its burn over this long (what the status monitor keeps), once
// there are at least SRV_FUEL_MIN_SPAN_MS of readings: it follows driving and parking without
// jumping about with each one. Past SRV_FUEL_MAX_SHOWN_S it's "over 2h" (parked, say).
// How long without mining activity before the panel says so, and how close to the time-away limit
// it turns orange.
const QUIET_SHOWN_S = 10 * 60;
const QUIET_WARNING_S = 5 * 60;
const SRV_FUEL_WINDOW_MS = 5 * 60_000;
const SRV_FUEL_MIN_SPAN_MS = 2 * 60_000;
const SRV_FUEL_MAX_SHOWN_S = 2 * 3600;

export default function MiningPage({ commanderFilter }) {
  const { filters, updateFilter, queryParams } = useListFilters();
  const [utcOffset] = useState(() => -new Date().getTimezoneOffset());
  // A core mining session chosen in the table narrows the Cores section to it.
  const [selectedSession, setSelectedSession] = useState(null);
  // A month (or week or day) clicked in Tonnes Over Time narrows the whole page to it, over the
  // period chosen (which comes back when it's cleared).
  const [selectedPeriod, setSelectedPeriod] = useState(null);
  const rangeParams = selectedPeriod
    ? { commander: commanderFilter, period: '', from: selectedPeriod.from, to: selectedPeriod.to }
    : { commander: commanderFilter, period: queryParams.period, from: queryParams.from, to: queryParams.to };
  const rangeOverride = selectedPeriod && { label: selectedPeriod.label, onClear: () => setSelectedPeriod(null) };
  const listParams = { ...rangeParams, search: queryParams.search };
  const selectSession = (session) => {
    setSelectedSession(session);
    requestAnimationFrame(() => document.getElementById('mining-cores')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  const statusRequest = useApi('/api/stats/mining/status', { commander: commanderFilter });
  // Mining now, or paused (left the ring or docked the Rhino) while it can still carry on.
  const liveStatuses = (statusRequest.data?.commanders ?? []).filter((status) => status.session.isActive || status.session.pausedUntil);
  // Status.json's live state, for the Rhino's fuel (the journal doesn't record it).
  const isSurfaceMining = liveStatuses.some((status) => status.session.kind === 'surface' && status.session.isActive);
  const shipStatusRequest = useApi(isSurfaceMining ? '/api/ship-status' : null, {}, ['shipStatus', 'journals']);
  const shipStatusByCommander = new Map((shipStatusRequest.data?.commanders ?? []).map((shipStatus) => [shipStatus.commanderId, shipStatus]));

  return (
    <>
      <CurrentSessionSection statuses={liveStatuses} shipStatusByCommander={shipStatusByCommander} showCommander={commanderFilter === 'all'} />
      <Section
        id="mining-overview"
        title="Mining"
        description="Everything refined from asteroids and planet surfaces. A cracked rock's fragments count as core mining, other asteroid tonnes as laser, and tonnes refined in the Rhino as surface mining."
      >
        <FilterBar filters={filters} updateFilter={updateFilter} searchPlaceholder="Search sessions and cores…" rangeOverride={rangeOverride} />
        <SummaryCards rangeParams={rangeParams} />
      </Section>
      <TimelineSection rangeParams={rangeParams} utcOffset={utcOffset} onSelectPeriod={setSelectedPeriod} />
      <SessionsSection rangeParams={rangeParams} listParams={listParams} commanderFilter={commanderFilter} onSelectSession={selectSession} />
      <CoresSection rangeParams={rangeParams} listParams={listParams} commanderFilter={commanderFilter} selectedSession={selectedSession} onClearSession={() => setSelectedSession(null)} />
      <CommoditiesSection rangeParams={rangeParams} />
    </>
  );
}

/**
 * Only while mining, or paused until it can no longer carry on: a finished session at the top of
 * the page, above its heading, looked out of place, and the last one is the Sessions table's first
 * row anyway. Its own clock, so a pause running out hides it without re-rendering the page.
 */
function CurrentSessionSection({ statuses, shipStatusByCommander, showCommander }) {
  const now = useNow(1000);
  const shown = statuses.filter((status) => status.session.isActive || Date.parse(status.session.pausedUntil) > now);
  if (shown.length === 0) return null;
  return (
    <Section title="Current Session" description="The mining session under way.">
      {shown.map((status) => <MiningSessionPanel key={status.commanderId} status={status} shipStatus={shipStatusByCommander.get(status.commanderId) ?? null} showCommander={showCommander} />)}
    </Section>
  );
}

/**
 * Like the massacre stack's combat panel: the current (or last) mining session at a glance.
 * shipStatus is Status.json's live state, which gives the Rhino's fuel while driving it.
 */
function MiningSessionPanel({ status, shipStatus, showCommander }) {
  const now = useNow(1000);
  const { session, rock, cores, hold, limpets, lastProspect, topCommodity, usualCycleSeconds, srvFuelCapacity, idleGapSeconds, srvHull, rhinos = [] } = status;
  // With more than one Rhino out, each goes by its number (launch order): the one driven (or last
  // driven) in the cargo tile and alerts, the others on a line of their own.
  const currentRhino = rhinos.length > 1 ? rhinos.find((rhino) => rhino.isCurrent) ?? null : null;
  const rhinoName = currentRhino ? `Rhino #${currentRhino.number}` : 'The Rhino';
  const otherRhinos = currentRhino ? rhinos.filter((rhino) => rhino !== currentRhino) : [];
  const isActive = session.isActive;
  const endMs = isActive ? now : Date.parse(session.ended_at);
  // While mining, the quiet gap under way counts only up to the server's limit, as it will once it ends.
  const currentAwaySeconds = isActive && idleGapSeconds ? Math.max(0, (now - Date.parse(session.last_activity_at)) / 1000 - idleGapSeconds) : 0;
  const sessionSeconds = Math.max(0, (endMs - Date.parse(session.started_at)) / 1000 - session.idle_seconds - currentAwaySeconds);
  const hours = sessionSeconds / 3600;
  const hasRate = sessionSeconds >= 60;
  const tonnesPerHour = hasRate ? session.tonnes / hours : null;
  const isSurface = session.kind === 'surface';
  const hasCores = session.cores > 0;
  // Left the ring or docked the Rhino: how long is left to carry on.
  const pausedSeconds = !isActive && session.pausedUntil ? Math.max(0, (Date.parse(session.pausedUntil) - now) / 1000) : null;

  const freeTonnes = hold?.capacity ? Math.max(0, hold.capacity - hold.count) : null;
  const isHoldFull = freeTonnes === 0;
  const fullSeconds = freeTonnes > 0 && tonnesPerHour > 0 ? (freeTonnes / tonnesPerHour) * 3600 : null;
  const limpetsPerHour = hasRate ? (session.prospectors + session.collectors) / hours : null;
  const limpetSeconds = limpets > 0 && limpetsPerHour > 0 ? (limpets / limpetsPerHour) * 3600 : null;
  const limpetTone = limpets === null ? undefined : limpets === 0 ? 'danger' : limpets < LOW_LIMPETS ? 'warning' : undefined;
  // Only from a Status.json write made in the SRV: the ship's own writes put its reservoir there.
  const srvFuel = isActive && isSurface && srvFuelCapacity && shipStatus?.fuel?.vessel === 'srv' && Number.isFinite(shipStatus.fuel.reservoir)
    ? shipStatus.fuel.reservoir
    : null;
  const srvFuelShare = srvFuel === null ? null : Math.min(1, srvFuel / srvFuelCapacity);
  const srvFuelSeconds = srvFuel === null ? null : srvFuelSecondsLeft(shipStatus.srvFuelReadings ?? [], srvFuel, now);
  const srvFuelTone = srvFuelShare === null ? undefined : srvFuelShare < LOW_SRV_FUEL_SHARE / 2 ? 'danger' : srvFuelShare < LOW_SRV_FUEL_SHARE ? 'warning' : undefined;

  const alerts = [];
  if (isActive && isHoldFull) alerts.push({ tone: 'danger', text: isSurface ? `${rhinoName}'s hold is full, so nothing more will refine.` : 'Your cargo hold is full, so fragments won\'t refine.' });
  // Only an alert, and without the logged figure: the game logs the Rhino's hull at some levels, not
  // as it changes, so it may well be lower by now.
  if (isActive && srvHull && srvHull.health < LOW_SRV_HULL) alerts.push({ tone: 'danger', text: `${rhinoName}'s hull is below ${Math.round(LOW_SRV_HULL * 100)}%.` });
  if (srvFuelTone) alerts.push({ tone: srvFuelTone, text: `${rhinoName} is down to ${Math.round(srvFuelShare * 100)}% fuel.` });
  if (isActive && limpets === 0) alerts.push({ tone: 'danger', text: 'You\'re out of limpets.' });
  else if (isActive && limpetTone === 'warning') alerts.push({ tone: 'warning', text: `Only ${limpets} ${limpets === 1 ? 'limpet' : 'limpets'} left.` });
  const alertTone = alerts.some((alert) => alert.tone === 'danger') ? 'danger' : alerts.length ? 'warning' : null;

  const badges = [];
  if (rock?.material) {
    // The report that found it (hidden as the last prospect while the rock is collected) goes here.
    const found = rock.prospect && [
      `Prospected ${formatDateTime(rock.prospect.at)}${rock.prospect.content ? `, ${rock.prospect.content} content` : ''}`,
      describeProspectMaterials(rock.prospect),
    ];
    badges.push({ tone: 'accent', label: `Core: ${rock.material}`, title: [`Cracked ${formatDateTime(rock.crackedAt)}`, ...(found || [])].filter(Boolean).join('\n') });
  }
  if (lastProspect && !isSurface) {
    const label = lastProspect.motherlode
      ? `Last prospect: ${lastProspect.motherlode} core${lastProspect.content ? `, ${lastProspect.content} content` : ''}`
      : `Last prospect: ${lastProspect.materials.slice(0, 2).map((material) => material.name).join(', ') || 'nothing'}`;
    badges.push({ tone: 'neutral', label, title: [formatDateTime(lastProspect.at), describeProspectMaterials(lastProspect)].filter(Boolean).join('\n') });
  }
  // How long since the last mining activity, once it's long enough to matter: a quiet gap counts as
  // session time only up to the server's limit (idleGapSeconds), and the rest is away.
  const quietSeconds = isActive && idleGapSeconds ? (now - Date.parse(session.last_activity_at)) / 1000 : 0;
  if (quietSeconds >= QUIET_SHOWN_S) {
    const limit = formatLength(idleGapSeconds);
    const isAway = quietSeconds >= idleGapSeconds;
    const label = isAway
      ? `Away ${formatLength(quietSeconds - idleGapSeconds)} (not counted)`
      : quietSeconds >= idleGapSeconds - QUIET_WARNING_S
        ? `Quiet ${formatLength(quietSeconds)} · away in ${formatLength(Math.max(60, idleGapSeconds - quietSeconds))}`
        : `Quiet ${formatLength(quietSeconds)}`;
    badges.push({
      key: 'quiet',
      tone: isAway || quietSeconds >= idleGapSeconds - QUIET_WARNING_S ? 'warning' : 'neutral',
      label,
      title: `Last mining activity ${formatDateTime(session.last_activity_at)} (prospecting, cracking, refining, or launching a limpet). A quiet stretch counts as session time for up to ${limit}; past that it's time away, left out of the session's time and rates.`,
    });
  }

  const metrics = [
    {
      label: 'Tonnes / hour',
      value: tonnesPerHour === null ? '—' : formatNumber(Math.round(tonnesPerHour)),
      detail: isSurface || !hasCores
        ? `${formatNumber(session.tonnes)} t this session`
        : `${formatNumber(session.tonnes)} t: ${formatNumber(session.core_tonnes)} core, ${formatNumber(session.laser_tonnes)} laser`,
      title: 'Tonnes refined this session, over its time (leaving out time away)',
    },
  ];
  if (hasCores) {
    metrics.push(
      {
        label: 'Cores',
        value: formatNumber(session.cores),
        detail: [cores.yield.average !== null && `${cores.yield.average.toFixed(1)} t each`, hasRate && `every ${formatLength(sessionSeconds / session.cores)}`].filter(Boolean).join(', '),
        title: 'Cores cracked this session, their average yield and how often you crack one',
      },
      {
        label: 'This rock',
        value: rock ? `${formatNumber(rock.tonnes)} t` : '—',
        detail: rock ? `${rock.material ?? 'Unknown'} · ${formatLength((endMs - Date.parse(rock.crackedAt)) / 1000)} since the crack` : 'no rock being collected',
      },
      {
        label: 'Core cycle',
        value: cores.cycle.median === null ? '—' : formatLength(cores.cycle.median),
        detail: usualCycleSeconds === null ? 'this session' : `your usual: ${formatLength(usualCycleSeconds)}`,
        title: `This session's median against your usual. ${CYCLE_NOTE}`,
      },
    );
  } else if (!isSurface) {
    metrics.push(
      { label: 'Prospected', value: formatNumber(session.prospects), detail: `${formatNumber(session.prospectors)} prospectors launched`, title: 'Prospector reports this session' },
      { label: 'Top material', value: topCommodity ? `${formatNumber(topCommodity.tonnes)} t` : '—', detail: topCommodity?.name ?? 'nothing refined yet' },
      {
        label: 'Collectors launched',
        value: formatNumber(session.collectors),
        detail: hasRate ? `${formatNumber(Math.round(session.collectors / hours))} an hour` : 'this session',
        // How many are still out can't be shown: the journal doesn't say when a limpet expires or is lost.
        title: 'Collector limpets launched this session (the journal doesn\'t record when they expire)',
      },
    );
  } else {
    metrics.push(
      { label: 'Top material', value: topCommodity ? `${formatNumber(topCommodity.tonnes)} t` : '—', detail: topCommodity?.name ?? 'nothing refined yet' },
      { label: 'Driving', value: formatLength(sessionSeconds), detail: 'in the Rhino', title: 'Time this session, leaving out time away' },
    );
  }
  metrics.push({
    key: 'cargo',
    label: isSurface ? (currentRhino ? `Rhino #${currentRhino.number} cargo` : 'Rhino cargo') : 'Cargo hold',
    value: hold?.capacity ? `${Math.round((hold.count / hold.capacity) * 100)}%` : '—',
    tone: isHoldFull ? 'danger' : undefined,
    detail: hold?.capacity
      ? `${formatNumber(hold.count)} of ${formatNumber(hold.capacity)} t${isActive && fullSeconds !== null ? ` · full in ~${formatLength(fullSeconds)}` : ''}`
      : 'capacity unknown',
    // The other Rhinos out, each with its cargo as the game last listed it; "?" for one that may
    // have gone back to the ship at a relog.
    note: otherRhinos.length > 0
      ? otherRhinos.map((rhino) => `Rhino #${rhino.number}: ${rhino.cargo === null ? '—' : formatNumber(rhino.cargo)} t${rhino.isUnconfirmed ? '?' : ''}`).join(' · ')
      : null,
    title: isSurface
      ? [
        `${currentRhino ? `Rhino #${currentRhino.number}, the one you're driving (or drove last): its` : 'The Rhino\'s'} own hold (it moves to the ship when the Rhino docks), and how long until it's full at this session's rate.`,
        otherRhinos.length > 0 && 'Other Rhinos out are numbered as they launched.',
        otherRhinos.some((rhino) => rhino.isUnconfirmed)
          && 'A “?” is one you haven\'t driven since logging back in: a relog sometimes sends a second Rhino back to the ship, its cargo lost, and the journal doesn\'t say. Getting into it confirms it\'s still there.',
      ].filter(Boolean).join(' ')
      : 'The hold, and how long until it\'s full at this session\'s rate',
  });
  if (isSurface && isActive) {
    metrics.push({
      label: 'Rhino fuel',
      value: srvFuelShare === null ? '—' : `${Math.round(srvFuelShare * 100)}%`,
      tone: srvFuelTone,
      detail: srvFuel === null
        ? 'not known yet'
        : `${srvFuel.toFixed(2)} of ${srvFuelCapacity} t${srvFuelSeconds === null ? '' : ` · ${formatFuelLeft(srvFuelSeconds)}`}`,
      // Status.json only has the current reading, so EDJT must be running to show it.
      title: 'The Rhino\'s fuel, live from the game\'s Status.json (the journal doesn\'t record it), and how long it lasts at its burn over the last 5 minutes',
    });
  }
  if (!isSurface) {
    metrics.push(
      {
        label: 'Limpets',
        value: limpets === null ? '—' : formatNumber(limpets),
        tone: limpetTone,
        detail: isActive && limpetSeconds !== null ? `~${formatLength(limpetSeconds)} left at this rate` : 'in the hold',
        title: 'Limpets in the hold, and how long they last at this session\'s use (prospectors and collectors)',
      },
    );
  }

  return (
    <div className={['combat-panel', 'mining-panel', !isActive && 'combat-panel-ended', alertTone && `combat-panel-alert-${alertTone}`].filter(Boolean).join(' ')}>
      <div className="combat-panel-header">
        <span className="combat-panel-status">
          <span className={`combat-status-dot ${isActive ? 'combat-status-dot-live' : ''}`} aria-hidden="true" />
          <strong>{isActive ? (isSurface ? 'Surface mining' : 'Mining') : pausedSeconds !== null ? 'Paused' : 'Last session'}</strong>
          <span className="muted">
            {showCommander && <>{status.commanderName} · </>}
            <SessionPlace session={session} />
            {' · '}
            {[
              session.ship_type_name,
              isActive || pausedSeconds !== null ? `${formatLength(sessionSeconds)} so far` : `${formatLength(sessionSeconds)}, ended ${formatRelativeTime(session.ended_at)}`,
              pausedSeconds !== null && (isSurface
                ? `Rhino docked: launch it again here within ${formatLength(pausedSeconds)} to carry on`
                : `Left the ring: drop back in within ${formatLength(pausedSeconds)} to carry on`),
            ].filter(Boolean).join(' · ')}
          </span>
        </span>
        <span className="combat-panel-badges">
          {badges.map((badge) => <Badge key={badge.key ?? badge.label} tone={badge.tone} title={badge.title}>{badge.label}</Badge>)}
        </span>
      </div>
      {alerts.map((alert) => (
        <div key={alert.text} className={`combat-panel-alert combat-panel-alert-text-${alert.tone}`}>⚠ {alert.text}</div>
      ))}
      <div className="combat-metrics">
        {metrics.map((metric) => (
          <div key={metric.key ?? metric.label} className={`combat-metric ${metric.tone ? `combat-metric-${metric.tone}` : ''}`} title={metric.title}>
            <span className="combat-metric-label">{metric.label}</span>
            <span className="combat-metric-value">{metric.value}</span>
            {metric.detail && <span className="combat-metric-detail">{metric.detail}</span>}
            {metric.note && <span className="combat-metric-detail">{metric.note}</span>}
          </div>
        ))}
      </div>
    </div>
  );
}

function SummaryCards({ rangeParams }) {
  const summaryRequest = useApi('/api/stats/mining/summary', rangeParams);
  return (
    <LoadingState requestState={summaryRequest}>
      {({ tonnes, sessions, cores, losses, profits }) => (
        <StatGrid>
          <StatGroupCard
            label="Tonnes Mined"
            value={formatNumber(tonnes.total)}
            unit="t"
            rows={METHODS.map((method) => ({ label: method.label, value: `${formatNumber(tonnes[method.key])} t`, title: method.note }))}
          />
          <StatCard
            label="Mining Profits"
            value={profits === null ? '—' : <span title={formatFullCredits(profits)}>{formatCredits(profits)}</span>}
            title="The game's Mining_Profits statistic. Individual sales don't indicate whether cargo was mined."
          />
          <StatCard label="Cores Cracked" value={formatNumber(cores.count)} detail={`${formatNumber(cores.prospected)} prospected first`} />
          <StatCard
            label="Average Core"
            value={cores.yield.average === null ? '—' : `${cores.yield.average.toFixed(1)} t`}
            detail={cores.yield.collectingSeconds === null ? null : `in ${formatLength(cores.yield.collectingSeconds)}`}
            title="Tonnes of each core's own material, and how long its fragments took to come in (median)"
          />
          <StatCard
            label="Best Core"
            value={cores.yield.best ? `${formatNumber(cores.yield.best.tonnes)} t` : '—'}
            detail={cores.yield.best ? `${cores.yield.best.material} · ${formatDateTime(cores.yield.best.crackedAt)}` : null}
          />
          <StatCard label="Sessions" value={formatNumber(sessions.sessions)} detail={`${formatLength(sessions.activeSeconds)} mining`} title="Time in sessions, leaving out time away" />
          <StatCard
            label="Median Core Cycle"
            value={cores.cycle.median === null ? '—' : formatLength(cores.cycle.median)}
            detail={cores.cycle.count ? `over ${formatNumber(cores.cycle.count)} cores` : null}
            title={`The median, so a few very long searches don't stretch it. ${CYCLE_NOTE}`}
          />
          <StatCard
            label="Lost"
            value={`${formatNumber(losses.tonnes)} t`}
            tone={losses.tonnes > 0 ? 'warning' : undefined}
            detail={losses.tonnes > 0
              ? [
                `${formatNumber(losses.destroyed)} t destroyed`,
                `${formatNumber(losses.ejected)} t ejected`,
                losses.leftBehind > 0 && `${formatNumber(losses.leftBehind)} t left behind`,
              ].filter(Boolean).join(' · ')
              : null}
            title={[
              LOST_NOTE,
              ...losses.recent.map((loss) => `${formatDateTime(loss.timestamp)} · ${formatNumber(loss.tonnes)} t ${loss.name} · ${describeLoss(loss)}`),
              losses.count > losses.recent.length ? `and ${formatNumber(losses.count - losses.recent.length)} more` : null,
            ].filter(Boolean).join('\n')}
          />
        </StatGrid>
      )}
    </LoadingState>
  );
}

function TimelineSection({ rangeParams, utcOffset, onSelectPeriod }) {
  const timelineRequest = useApi('/api/stats/mining/timeline', { ...rangeParams, utcOffset });
  return (
    <Section id="mining-timeline" title="Tonnes Over Time" description="Tonnes refined, by method. Click a column to see only its time on the whole page.">
      <LoadingState requestState={timelineRequest}>
        {({ bucket, periods }) => {
          if (periods.length === 0) return <div className="notice">Nothing mined in this period.</div>;
          return (
            <ColumnChart
              isStacked
              label={`Tonnes refined per ${bucket}`}
              series={METHODS}
              groups={periods.map((period) => ({
                key: period.period,
                label: formatPeriod(period.period, bucket, true),
                fullLabel: formatPeriod(period.period, bucket, false),
                values: period,
              }))}
              formatValue={(value) => `${formatNumber(value)} t`}
              {...periodClickProps(periods, bucket, rangeParams, onSelectPeriod)}
            />
          );
        }}
      </LoadingState>
    </Section>
  );
}

function SessionsSection({ rangeParams, listParams, commanderFilter, onSelectSession }) {
  const [sessionFilters, setSessionFilters] = useState({ system: '', ring: '', ship: '', method: '', material: '' });
  const filterParams = { ...listParams, ...sessionFilters };
  const tableState = useTableState({ tableId: 'mining.sessions', defaultSort: 'started_at', pageSize: 10, resetKey: JSON.stringify(filterParams) });
  const choicesRequest = useApi('/api/stats/mining/filters', rangeParams);
  const sessionsRequest = useApi('/api/stats/mining/sessions', { ...filterParams, ...tableState.queryParams });
  const updateSessionFilter = (name, value) => setSessionFilters((current) => ({ ...current, [name]: value }));
  const choices = choicesRequest.data?.sessions;
  return (
    <Section
      id="mining-sessions"
      title="Sessions"
      description="A session is one visit to a ring (from dropping in to leaving it) or one Rhino drive, with what was refined. Click a core mining session's start time to see its details below."
    >
      <div className="mining-table-filters">
        <ChoiceSearch label="All Systems" value={sessionFilters.system} choices={choices?.systems} onChange={(value) => updateSessionFilter('system', value)} formatLabel={formatSystemName} />
        <ChoiceSearch label="All Rings" value={sessionFilters.ring} choices={choices?.rings} onChange={(value) => updateSessionFilter('ring', value)} />
        <ChoiceSelect label="All Ships" value={sessionFilters.ship} choices={choices?.ships} onChange={(value) => updateSessionFilter('ship', value)} />
        <ChoiceSelect label="All Methods" value={sessionFilters.method} choices={choices?.methods} onChange={(value) => updateSessionFilter('method', value)} formatLabel={(method) => METHOD_LABELS[method] ?? method} />
        <ChoiceSearch label="All Materials" value={sessionFilters.material} choices={choices?.materials} onChange={(value) => updateSessionFilter('material', value)} />
      </div>
      <DataTable
        tableId="mining.sessions"
        isLoading={sessionsRequest.isLoading}
        rows={sessionsRequest.data?.rows ?? []}
        sorting={tableState.sorting}
        pagination={sessionsRequest.data && { ...sessionsRequest.data, onOffsetChange: tableState.onOffsetChange }}
        emptyMessage="No mining sessions."
        columns={[
          {
            key: 'started_at',
            label: 'Started',
            sortKey: 'started_at',
            render: (session) => (session.cores > 0
              ? (
                <button type="button" className="link-button" title="Show this session's cores below" onClick={() => onSelectSession(session)}>
                  {formatDateTime(session.started_at)}
                </button>
              )
              : formatDateTime(session.started_at)),
          },
          ...(commanderFilter === 'all' ? [{ key: 'commander_name', label: 'Commander' }] : []),
          { key: 'body', label: 'Where', wrap: true, sortKey: 'where', render: (session) => <SessionPlace session={session} /> },
          { key: 'ship', label: 'Ship', render: renderShip },
          { key: 'active_seconds', label: 'Length', align: 'right', sortKey: 'duration', render: (session) => formatLength(session.active_seconds) },
          {
            key: 'tonnes',
            label: 'Tonnes',
            align: 'right',
            sortKey: 'tonnes',
            render: (session) => {
              // Commodities come most first, so the first is the top material.
              const top = session.commodities[0];
              const tonnes = <span title={top ? `Top material: ${top.name} ${formatNumber(top.tonnes)} t` : undefined}>{formatNumber(session.tonnes)}</span>;
              return session.lost_tonnes > 0
                ? <span className="mining-badged"><Badge tone="danger" title={`${formatNumber(session.lost_tonnes)} t of this session's cargo was lost`}>Lost</Badge>{tonnes}</span>
                : tonnes;
            },
          },
          {
            key: 'tonnes_per_hour',
            label: 't / hour',
            align: 'right',
            sortKey: 'tonnes_per_hour',
            render: (session) => (session.active_seconds >= 300 && session.tonnes_per_hour !== null ? formatNumber(Math.round(session.tonnes_per_hour)) : '—'),
          },
          { key: 'cores', label: 'Cores', align: 'right', sortKey: 'cores', render: (session) => (session.cores ? formatNumber(session.cores) : '—') },
          {
            key: 'core_cycle_seconds',
            label: 'Core cycle',
            align: 'right',
            render: (session) => (session.core_cycle_seconds === null ? '—' : <span title={`Median of this session's cores. ${CYCLE_NOTE}`}>{formatLength(session.core_cycle_seconds)}</span>),
          },
          { key: 'methods', label: 'Method', render: renderMethods },
          { key: 'commodities', label: 'Mined', wrap: true, render: renderCommodities },
          {
            key: 'limpets',
            label: 'Limpets',
            align: 'right',
            render: (session) => (session.prospectors + session.collectors
              ? <span title={`${formatNumber(session.prospectors)} prospectors, ${formatNumber(session.collectors)} collectors`}>{formatNumber(session.prospectors + session.collectors)}</span>
              : '—'),
          },
          { key: 'end_reason', label: 'Ended', render: (session) => (session.is_open ? <Badge tone="live">Under way</Badge> : END_REASONS[session.end_reason] ?? '—') },
        ]}
      />
    </Section>
  );
}

function CoresSection({ rangeParams, listParams, commanderFilter, selectedSession, onClearSession }) {
  const [coreFilters, setCoreFilters] = useState({ material: '', ring: '' });
  // A chosen session shows all its cores, whatever the period.
  const scopeParams = selectedSession
    ? { commander: selectedSession.commander_id, session: selectedSession.id, ...coreFilters }
    : { ...rangeParams, ...coreFilters };
  const tableParams = selectedSession ? scopeParams : { ...scopeParams, search: listParams.search };
  const tableState = useTableState({ tableId: 'mining.cores', defaultSort: 'cracked_at', pageSize: 10, resetKey: JSON.stringify(tableParams) });
  const choicesRequest = useApi('/api/stats/mining/filters', rangeParams);
  const summaryRequest = useApi('/api/stats/mining/cores/summary', scopeParams);
  const coresRequest = useApi('/api/stats/mining/cores', { ...tableParams, ...tableState.queryParams });
  const updateCoreFilter = (name, value) => setCoreFilters((current) => ({ ...current, [name]: value }));
  return (
    <Section
      id="mining-cores"
      title="Cores"
      description="Every rock you cracked. Its material comes from your prospector (or, if you didn't prospect it, whatever was refined most after the crack), and its yield counts that material until the next crack, leaving the ring, or other mining."
    >
      <div className="mining-table-filters">
        {selectedSession && (
          <span className="filter-range">
            Session {formatDateTime(selectedSession.started_at)}{selectedSession.body ? ` · ${selectedSession.body}` : ''}
            <button type="button" className="filter-range-clear" onClick={onClearSession} aria-label="Clear" title="Back to every core">×</button>
          </span>
        )}
        <ChoiceSearch label="All Materials" value={coreFilters.material} choices={choicesRequest.data?.cores.materials} onChange={(value) => updateCoreFilter('material', value)} />
        <ChoiceSearch label="All Rings" value={coreFilters.ring} choices={choicesRequest.data?.cores.rings} onChange={(value) => updateCoreFilter('ring', value)} />
      </div>
      <LoadingState requestState={summaryRequest}>
        {(summary) => (summary.count === 0 ? null : <CoreSummary summary={summary} isSession={Boolean(selectedSession)} />)}
      </LoadingState>
      <DataTable
        tableId="mining.cores"
        isLoading={coresRequest.isLoading}
        rows={coresRequest.data?.rows ?? []}
        sorting={tableState.sorting}
        pagination={coresRequest.data && { ...coresRequest.data, onOffsetChange: tableState.onOffsetChange }}
        emptyMessage="No cores cracked."
        columns={[
          { key: 'cracked_at', label: 'Cracked', sortKey: 'cracked_at', render: (rock) => formatDateTime(rock.cracked_at) },
          ...(commanderFilter === 'all' ? [{ key: 'commander_name', label: 'Commander' }] : []),
          { key: 'ring', label: 'Ring', wrap: true, sortKey: 'ring', render: (rock) => <CopyableSystem starSystem={rock.star_system}>{rock.ring ?? undefined}</CopyableSystem> },
          {
            key: 'material_name',
            label: 'Core',
            sortKey: 'material',
            render: (rock) => (rock.material_name
              ? <>{rock.material_name}{!rock.is_prospected && <div className="muted small" title="Not prospected: the material refined most after the crack">not prospected</div>}</>
              : '—'),
          },
          { key: 'content', label: 'Content', render: (rock) => rock.content ?? '—' },
          { key: 'tonnes', label: 'Yield', align: 'right', sortKey: 'tonnes', render: (rock) => `${formatNumber(rock.tonnes)} t` },
          {
            key: 'other_tonnes',
            label: 'Also',
            align: 'right',
            sortKey: 'other_tonnes',
            render: (rock) => (rock.other_tonnes ? <span title="Other materials this rock listed, refined while its core was coming in">{formatNumber(rock.other_tonnes)} t</span> : '—'),
          },
          {
            key: 'cycle_seconds',
            label: 'Core cycle',
            align: 'right',
            sortKey: 'cycle',
            render: (rock) => (rock.cycle_seconds === null ? '—' : (
              <span title={rock.find_seconds === null ? CYCLE_NOTE : `${formatLength(rock.find_seconds)} finding, ${formatLength(rock.crack_seconds)} cracking${rock.prospects_to_find ? `, ${rock.prospects_to_find} prospected` : ''}`}>
                {formatLength(rock.cycle_seconds)}
              </span>
            )),
          },
          {
            key: 'collecting_seconds',
            label: 'Collecting',
            align: 'right',
            sortKey: 'collecting',
            render: (rock) => (rock.collecting_seconds === null ? '—' : <span title="From the crack to the last fragment of its core material">{formatLength(rock.collecting_seconds)}</span>),
          },
          { key: 'collectors', label: 'Collectors', align: 'right', sortKey: 'collectors', render: (rock) => formatNumber(rock.collectors) },
        ]}
      />
    </Section>
  );
}

/** The core cycle and core yield, as two labelled rows of cards, and yield by core material. */
function CoreSummary({ summary, isSession }) {
  const { cycle, yield: coreYield, byMaterial, count } = summary;
  const length = (seconds) => (seconds === null ? '—' : formatLength(seconds));
  return (
    <>
      <h3 className="subheading">Core Cycle</h3>
      <StatGrid className="mining-core-row">
        <StatCard
          label="Median Cycle"
          value={length(cycle.median)}
          detail={cycle.slowestQuarter !== null ? `1 in 4 over ${formatLength(cycle.slowestQuarter)}` : `${formatNumber(cycle.count)} ${cycle.count === 1 ? 'core' : 'cores'}`}
          title={`${cycle.longest !== null ? `The longest took ${formatLength(cycle.longest)}. ` : ''}${CYCLE_NOTE}`}
        />
        <StatCard label="Finding" value={length(cycle.finding)} detail="until a motherlode shows" title="From the start of the cycle to the prospector report that found the core (median)" />
        <StatCard label="Cracking" value={length(cycle.cracking)} detail="from that prospect" title="From the prospect that found the core to the crack: placing the charges and detonating them (median)" />
        <StatCard
          label="Prospectors"
          value={cycle.prospects === null ? '—' : formatNumber(cycle.prospects)}
          detail={cycle.averageProspects === null ? 'per core' : `per core · avg ${cycle.averageProspects.toFixed(1)}`}
          title="Prospector reports in a core's cycle, up to the one that found it. Rocks ruled out by eye or with the pulse wave analyser aren't in the journal."
        />
        <StatCard
          label={isSession ? 'First Core' : 'First in a Ring'}
          value={length(cycle.firstInRing)}
          detail={cycle.later !== null ? `later cores ${formatLength(cycle.later)}` : 'no later cores'}
          title="The first core after dropping into a ring includes finding a good spot in the ring (median)"
        />
      </StatGrid>
      <h3 className="subheading">Core Yield</h3>
      <StatGrid className="mining-core-row">
        <StatCard label="Average" value={coreYield.average === null ? '—' : `${coreYield.average.toFixed(1)} t`} detail={`${formatNumber(count)} ${count === 1 ? 'core' : 'cores'}`} />
        <StatCard label="Best" value={coreYield.best ? `${formatNumber(coreYield.best.tonnes)} t` : '—'} detail={coreYield.best ? `${coreYield.best.material} · ${formatDateTime(coreYield.best.crackedAt)}` : null} />
        <StatCard label="Collecting" value={length(coreYield.collectingSeconds)} detail="crack to last fragment" title="From the crack to the last fragment of the core material (median)" />
        <StatCard label="Collectors" value={coreYield.collectors === null ? '—' : coreYield.collectors.toFixed(1)} detail="per core" />
        <StatCard label="Other Materials" value={`${formatNumber(coreYield.otherTonnes)} t`} detail="besides the cores" title="Other materials the cracked rocks listed, refined while their cores were coming in" />
      </StatGrid>
      {byMaterial.length > 0 && (
        <div className="chart-card">
          <h3 className="subheading">Yield by Core Material</h3>
          <ColumnChart
            label="Average and best yield by core material"
            height={170}
            groups={byMaterial.map((material) => ({
              key: material.material,
              label: material.name,
              fullLabel: `${material.name} · ${formatNumber(material.cores)} ${material.cores === 1 ? 'core' : 'cores'}`,
              values: { average: Math.round(material.average * 10) / 10, best: material.best },
            }))}
            series={[
              { key: 'average', label: 'Average', className: 'chart-series-1' },
              { key: 'best', label: 'Best', className: 'chart-series-2' },
            ]}
            formatValue={(value) => `${formatNumber(value)} t`}
          />
        </div>
      )}
    </>
  );
}

function CommoditiesSection({ rangeParams }) {
  const [method, setMethod] = useState('');
  const commoditiesRequest = useApi('/api/stats/mining/commodities', { ...rangeParams, method });
  const choices = METHODS.map((entry) => ({ value: entry.key, label: entry.label, count: null }));
  return (
    <Section id="mining-commodities" title="Commodities" description="Tonnes of each commodity, by how it was mined.">
      <div className="mining-table-filters">
        <select value={method} onChange={(changeEvent) => setMethod(changeEvent.target.value)} aria-label="All Methods">
          <option value="">All Methods</option>
          {choices.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
        </select>
      </div>
      <LoadingState requestState={commoditiesRequest}>
        {({ commodities }) => (commodities.length === 0 ? <div className="notice">Nothing mined in this period.</div> : (
          <>
            <div className="chart-card">
              <h3 className="subheading">Top Commodities</h3>
              <ColumnChart
                isStacked
                label="Tonnes of the most-mined commodities, by method"
                height={200}
                series={METHODS}
                groups={commodities.slice(0, 12).map((commodity) => ({ key: commodity.commodity, label: commodity.name, values: commodity }))}
                formatValue={(value) => `${formatNumber(value)} t`}
              />
            </div>
            <DataTable
              tableId="mining.commodities"
              rowKey="commodity"
              rows={commodities}
              pageSize={8}
              pageResetKey={JSON.stringify({ ...rangeParams, method })}
              columns={[
                { key: 'name', label: 'Commodity' },
                { key: 'total', label: 'Total', align: 'right', render: (row) => <strong>{formatNumber(row.total)} t</strong> },
                ...METHODS.map((entry) => ({ key: entry.key, label: entry.label, align: 'right', render: (row) => (row[entry.key] ? `${formatNumber(row[entry.key])} t` : '—') })),
                { key: 'sessions', label: 'Sessions', align: 'right' },
                { key: 'lastAt', label: 'Last mined', render: (row) => formatDateTime(row.lastAt) },
              ]}
            />
          </>
        ))}
      </LoadingState>
    </Section>
  );
}

/** A session's ring (or the body the Rhino drove on), copying its system when clicked. */
function SessionPlace({ session }) {
  if (!session.body && !session.star_system) return '—';
  return <CopyableSystem starSystem={session.star_system}>{session.body ?? undefined}</CopyableSystem>;
}

/** The ship type, with the commander's name for it underneath. */
function renderShip(session) {
  if (!session.ship_type_name) return session.ship_name || '—';
  return (
    <>
      {session.ship_type_name}
      {session.ship_name && <div className="muted small">{session.ship_name}</div>}
    </>
  );
}

function renderMethods(session) {
  const tonnes = { core: session.core_tonnes, laser: session.laser_tonnes, surface: session.surface_tonnes };
  const badges = METHODS.filter((method) => tonnes[method.key] > 0).map((method) => (
    <Badge key={method.key} tone={method.tone} title={`${method.label}: ${formatNumber(tonnes[method.key])} t`}>{method.label}</Badge>
  ));
  // More than one method in a session reads as one split badge, each half its method's colour.
  return badges.length > 1 ? <span className="mining-method-group">{badges}</span> : badges;
}

function renderCommodities(session) {
  if (session.commodities.length === 0) return '—';
  const shown = session.commodities.slice(0, 3);
  const rest = session.commodities.slice(3);
  return (
    <span title={rest.length ? session.commodities.map((commodity) => `${commodity.name} ${commodity.tonnes} t`).join('\n') : undefined}>
      {shown.map((commodity) => `${commodity.name} ${formatNumber(commodity.tonnes)}`).join(', ')}
      {rest.length > 0 && <span className="muted"> +{rest.length}</span>}
    </span>
  );
}

/** A prospector report's materials and their shares: "Platinum 14.8%, Painite 3.9%". */
function describeProspectMaterials(prospect) {
  return prospect.materials.map((material) => `${material.name}${material.proportion ? ` ${material.proportion.toFixed(1)}%` : ''}`).join(', ');
}

function describeLoss(loss) {
  if (loss.kind === 'ejected') return 'ejected';
  if (loss.kind === 'left_behind') return 'left behind in a Rhino';
  return loss.vessel === 'srv' ? 'SRV destroyed' : 'ship destroyed';
}

/**
 * Seconds of the Rhino's fuel left at its burn over the last SRV_FUEL_WINDOW_MS, up to now (the
 * level unchanged since the last reading, so it climbs while parked), or null with too little to go by.
 * readings: the status monitor's { atMs, reservoir }, oldest first.
 */
function srvFuelSecondsLeft(readings, reservoir, now) {
  if (readings.length === 0 || now - readings[0].atMs < SRV_FUEL_MIN_SPAN_MS) return null;
  const startMs = Math.max(readings[0].atMs, now - SRV_FUEL_WINDOW_MS);
  // The level at the window's start: the last reading at or before it.
  const startLevel = readings.findLast((reading) => reading.atMs <= startMs)?.reservoir ?? readings[0].reservoir;
  const burnPerSecond = (startLevel - reservoir) / ((now - startMs) / 1000);
  return burnPerSecond > 0 ? reservoir / burnPerSecond : Infinity;
}

/** Rounded so it doesn't flicker: to the minute under 10 minutes, to 5 minutes above. */
function formatFuelLeft(seconds) {
  if (seconds > SRV_FUEL_MAX_SHOWN_S) return 'over 2h left';
  const step = seconds < 600 ? 60 : 300;
  return `~${formatLength(Math.max(60, Math.round(seconds / step) * step))} left`;
}

/** A duration: "45s", "12m", "3h 4m" or "1h" (no "0m"). */
function formatLength(totalSeconds) {
  if (totalSeconds === null || totalSeconds === undefined || !Number.isFinite(totalSeconds)) return '—';
  const seconds = Math.max(0, Math.round(totalSeconds));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
}
