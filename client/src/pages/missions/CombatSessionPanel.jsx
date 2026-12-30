import CopyableSystem from '../../components/CopyableSystem.jsx';
import { Badge } from '../../components/ui.jsx';
import { formatCredits, formatDateTime, formatFullCredits, formatNumber, formatRelativeTime } from '../../format.js';
import { useNow } from '../../hooks/use-now.js';
import { AfkMonitorControl } from './AfkMonitorControl.jsx';

// Warning levels, as in ED AFK Monitor: no kill for 20 minutes, fuel under 20% (10% critical).
// Hull warns once the game reports it under 40% (20% critical).
const NO_KILL_WARNING_S = 20 * 60;

const FUEL_LOW_RATIO = 0.2;

const FUEL_CRITICAL_RATIO = 0.1;

const HULL_LOW_RATIO = 0.4;

const HULL_CRITICAL_RATIO = 0.2;

const HULL_NOTE = 'The game only logs hull damage as it falls past 80%, 60%, 40% and 20%, so this is the last level it reported.';

const FIGHTER_STATUS = {
  deployed: { tone: 'live', label: 'Fighter deployed' },
  destroyed: { tone: 'danger', label: 'Fighter destroyed', alert: 'Your fighter was destroyed. Launch a new one once it\'s rebuilt.' },
  ready: { tone: 'warning', label: 'Fighter not deployed', alert: 'Your fighter has been rebuilt but isn\'t deployed.' },
  docked: { tone: 'warning', label: 'Fighter not deployed', alert: 'Your fighter is docked. Launch it to keep it fighting.' },
  none: { tone: 'warning', label: 'Fighter not deployed', alert: 'No fighter is deployed.' },
};

/**
 * The commander's current combat session, for watching an AFK massacre run or any other fight: kill
 * and scan rates, time since the last kill, fuel, the fighter, hardpoints and shields. The kill rate
 * shown counts every kill, as does the time since the last kill (as ED AFK Monitor counts them).
 *
 * On a massacre stack's card, stack ({ targetFaction, killsRemaining }) adds the time to finish,
 * which counts only its target faction, whose own figures are in the tooltips. Without one (the
 * Combat page), it shows what the session has earned instead, and where it is (and whose, with
 * showCommander), which the stack's card says itself.
 *
 * Shields come from the commander's journal. shipStatus is the live state from the game's
 * Status.json, when the server has matched it to this commander; it gives up-to-the-second fuel and
 * the hardpoints.
 */
export function CombatSessionPanel({ combat, shipStatus, stack = null, showCommander = false }) {
  const now = useNow(1000);
  const { session, fighter } = combat;
  const liveFlags = session.isActive && shipStatus?.flags?.inMainShip ? shipStatus.flags : null;
  // Only the ship's: in the SRV or a fighter, Status.json's main tank reads 0.
  const fuel = combat.fuel && shipStatus?.fuel?.vessel === 'ship'
    ?{ ...combat.fuel, main: shipStatus.fuel.main, at: shipStatus.updatedAt, isLive: true }
    : combat.fuel;
  const endMs = session.isActive ? now : Date.parse(session.endedAt);
  const sessionSeconds = Math.max(0, (endMs - Date.parse(session.startedAt)) / 1000);
  const hasRate = sessionSeconds >= 60;
  const targetFaction = stack?.targetFaction;
  const factionKills = combat.kills.byFaction.find((faction) => faction.faction === targetFaction) ?? { count: 0, lastAt: null };
  const factionKillsPerHour = hasRate ? factionKills.count / (sessionSeconds / 3600) : null;
  const allKillsPerHour = hasRate ? combat.kills.total / (sessionSeconds / 3600) : null;
  const scansPerHour = hasRate ? combat.scans.total / (sessionSeconds / 3600) : null;
  const earned = combat.earned.bounties + combat.earned.bonds;
  // Like the AFK Monitor, any faction's kill counts, and time without a kill counts from the session
  // start until the first one. The stack's own faction is in the tooltip.
  const lastKillAt = combat.kills.lastAt;
  const sinceKillSeconds = Math.max(0, (endMs - Date.parse(lastKillAt ?? session.startedAt)) / 1000);
  const sinceFactionKillSeconds = Math.max(0, (endMs - Date.parse(factionKills.lastAt ?? session.startedAt)) / 1000);

  const fuelRatio = fuel?.capacity ? fuel.main / fuel.capacity : null;
  const fuelHoursLeft = fuel?.perHour ? fuel.main / fuel.perHour : null;
  const fuelTone = fuelRatio === null ? undefined : fuelRatio < FUEL_CRITICAL_RATIO ? 'danger' : fuelRatio < FUEL_LOW_RATIO ? 'warning' : undefined;

  const shipHull = combat.hull?.health ?? null;
  const fighterHull = fighter.state === 'deployed' ? combat.fighterHull?.health ?? null : null;
  const shipHullTone = getHullTone(shipHull);
  const fighterHullTone = getHullTone(fighterHull);

  const fighterStatus = fighter.hasBay === false ? { tone: 'neutral', label: 'No fighter bay' } : FIGHTER_STATUS[fighter.state] ?? FIGHTER_STATUS.none;
  const otherKills = stack ? combat.kills.total - factionKills.count : 0;
  // Time to finish the stack's remaining kills at this session's rate, and whether fuel lasts that long.
  const killsRemaining = stack?.killsRemaining ?? 0;
  const finishSeconds = session.isActive && factionKillsPerHour > 0 && killsRemaining > 0 ? (killsRemaining / factionKillsPerHour) * 3600 : null;
  const isFuelShort = finishSeconds !== null && fuelHoursLeft !== null && fuelHoursLeft * 3600 < finishSeconds;

  // Status badges, and a warning line for each problem while the session is under way.
  const badges = [];
  const alerts = [];
  if (session.isActive) {
    // Unknown (no ShieldState since logging in) counts as up.
    const areShieldsDown = combat.shields?.isUp === false;
    const shieldsTitle = combat.shields?.changedAt && combat.shields.isUp !== null ? `Since ${formatDateTime(combat.shields.changedAt)}` : undefined;
    badges.push(areShieldsDown ? { tone: 'danger', label: 'Shields down', title: shieldsTitle } : { tone: 'live', label: 'Shields up', title: shieldsTitle });
    if (areShieldsDown) alerts.push({ tone: 'danger', text: 'Your shields are down.' });
  }
  if (liveFlags) {
    badges.push(liveFlags.hardpointsDeployed ? { tone: 'live', label: 'Hardpoints deployed' } : { tone: 'warning', label: 'Hardpoints retracted' });
    if (!liveFlags.hardpointsDeployed) alerts.push({ tone: 'warning', text: 'Your hardpoints are retracted, so your ship won\'t fire back.' });
  }
  badges.push({ ...fighterStatus, tone: session.isActive ? fighterStatus.tone : 'neutral', title: fighter.changedAt ? `Since ${formatDateTime(fighter.changedAt)}` : undefined });
  if (session.isActive && fighter.hasBay !== false && fighterStatus.alert) alerts.push({ tone: fighterStatus.tone, text: fighterStatus.alert });
  if (session.isActive && shipHullTone) alerts.push({ tone: shipHullTone, text: `Your ship's hull is down to ${formatPercent(shipHull)}.` });
  if (session.isActive && fighterHullTone) alerts.push({ tone: fighterHullTone, text: `Your fighter's hull is down to ${formatPercent(fighterHull)}.` });
  const alertTone = alerts.some((alert) => alert.tone === 'danger') ? 'danger' : alerts.length ? 'warning' : null;

  return (
    <div className={['combat-panel', !session.isActive && 'combat-panel-ended', alertTone && `combat-panel-alert-${alertTone}`].filter(Boolean).join(' ')}>
      <div className="combat-panel-header">
        <span className="combat-panel-status">
          <span className={`combat-status-dot ${session.isActive ? 'combat-status-dot-live' : ''}`} aria-hidden="true" />
          <strong>{session.isActive ? 'In combat' : 'Last session'}</strong>
          <span className="muted">
            {[
              showCommander && `CMDR ${combat.commanderName}`,
              session.location,
              !stack && session.system && <>in <CopyableSystem starSystem={session.system} /></>,
              session.isActive ? `${formatElapsed(sessionSeconds)} so far` : `${formatElapsed(sessionSeconds)}, ended ${formatRelativeTime(session.endedAt)}`,
            ].filter(Boolean).map((part, index) => <span key={index}>{index > 0 && ' · '}{part}</span>)}
          </span>
        </span>
        <span className="combat-panel-badges">
          {badges.map((badge) => <Badge key={badge.label} tone={badge.tone} title={badge.title}>{badge.label}</Badge>)}
          {/* The server only starts one for a stack's panel (afk-monitor-launcher.mjs findPanelJournals). */}
          {stack && <AfkMonitorControl commanderId={combat.commanderId} />}
        </span>
      </div>

      {alerts.map((alert) => (
        <div key={alert.text} className={`combat-panel-alert combat-panel-alert-text-${alert.tone}`}>⚠ {alert.text}</div>
      ))}

      <div className="combat-metrics">
        {/* Every kill, as ED AFK Monitor counts them; the stack's own rate (which the time to finish
            uses) is in the tooltip. */}
        <CombatMetric
          label="Kills / hour"
          value={allKillsPerHour === null ? '—' : allKillsPerHour.toFixed(1)}
          detail={`${formatNumber(combat.kills.total)} ${combat.kills.total === 1 ? 'kill' : 'kills'}${otherKills ? ` (${formatNumber(factionKills.count)} for the stack)` : ''}`}
          title={stack ? `${targetFaction}: ${factionKillsPerHour === null ? 'no rate yet' : `${factionKillsPerHour.toFixed(1)}/h`} (${formatNumber(factionKills.count)} ${factionKills.count === 1 ? 'kill' : 'kills'}) this session${otherKills ? `. ${formatNumber(otherKills)} ${otherKills === 1 ? 'kill' : 'kills'} of other factions count here but not toward the stack.` : '.'}` : describeVictims(combat.kills.byFaction)}
        />
        <CombatMetric
          label="Scans / hour"
          value={scansPerHour === null ? '—' : scansPerHour.toFixed(1)}
          detail={`${formatNumber(combat.scans.total)} cargo ${combat.scans.total === 1 ? 'scan' : 'scans'}`}
          title="Pirates scanning your cargo this session (repeat scans by the same pirate count once)"
        />
        <CombatMetric
          label={lastKillAt ? 'Since last kill' : 'No kills yet'}
          value={formatElapsed(sinceKillSeconds)}
          tone={session.isActive && sinceKillSeconds >= NO_KILL_WARNING_S ? 'warning' : undefined}
          detail={lastKillAt ? `at ${new Date(lastKillAt).toLocaleTimeString()}` : 'since the session started'}
          title={!stack ? undefined : factionKills.lastAt
            ? `Since the last ${targetFaction} kill: ${formatElapsed(sinceFactionKillSeconds)} (at ${new Date(factionKills.lastAt).toLocaleTimeString()})`
            : `No ${targetFaction} kills yet this session`}
        />
        {stack
          ? (
            <CombatMetric
              label="Time to finish"
              value={killsRemaining === 0 ? 'Done' : finishSeconds === null ? '—' : formatEstimate(finishSeconds)}
              tone={isFuelShort ? 'warning' : undefined}
              detail={killsRemaining === 0
                ? 'all kills done'
                : finishSeconds === null
                  ? `${formatNumber(killsRemaining)} kills left`
                  : isFuelShort ? 'fuel runs out first' : `${formatNumber(killsRemaining)} kills, done ${formatClockTime(now + finishSeconds * 1000)}`}
              title={`${formatNumber(killsRemaining)} kills left in this stack at this session's kill rate${factionKillsPerHour ? ` (${factionKillsPerHour.toFixed(1)}/h)` : ''}. Kills by wingmates aren't in your journal, so it may finish sooner.`}
            />
          )
          : (
            <CombatMetric
              label="Earned"
              value={formatCredits(earned)}
              detail={hasRate ? `${formatCredits(earned / (sessionSeconds / 3600))} / hour` : null}
              title={`Bounties ${formatFullCredits(combat.earned.bounties)}, combat bonds ${formatFullCredits(combat.earned.bonds)}. Face value: handing them in often pays a bonus on top.`}
            />
          )}
        <CombatMetric
          label="Fuel"
          value={fuelRatio === null ? '—' : `${Math.round(fuelRatio * 100)}%`}
          tone={fuelTone}
          detail={fuel ? [
            `${fuel.main.toFixed(1)} t`,
            fuelHoursLeft !== null ? `${formatEstimate(fuelHoursLeft * 3600)} left` : session.isActive && 'time left pending',
          ].filter(Boolean).join(' · ') : null}
          title={fuel ? [
            `As of ${formatDateTime(fuel.at)}${fuel.isLive ? '' : ' (the journal reports fuel every few minutes)'}.`,
            fuel.perHour
              ? `Burning ${fuel.perHour.toFixed(2)} t/h, from the last two fuel transfers this session.`
              : 'Time left is worked out from the fuel used between two fuel transfers in this session.',
          ].join('\n') : undefined}
        />
        <CombatMetric
          label="Hull"
          value={shipHull === null ? '—' : formatPercent(shipHull)}
          tone={shipHullTone}
          detail={fighter.state === 'deployed'
            ? `Fighter ${fighterHull === null ? '—' : formatPercent(fighterHull)}`
            : shipHull === null ? 'unknown since repairs' : 'ship'}
          title={[
            shipHull === null ? 'Ship hull unknown: repair limpets don\'t report how much of the hull they restored.' : `Ship hull as of ${formatDateTime(combat.hull.changedAt)}.`,
            fighter.state === 'deployed' && fighterHull !== null && `Fighter hull as of ${formatDateTime(combat.fighterHull.changedAt)}.`,
            HULL_NOTE,
          ].filter(Boolean).join('\n')}
        />
      </div>
    </div>
  );
}

/** The session's kills by the victims' factions, most first, a line each. */
function describeVictims(byFaction) {
  return byFaction.toSorted((first, second) => second.count - first.count)
    .map((faction) => `${faction.faction ?? 'Unknown faction'}: ${formatNumber(faction.count)}`).join('\n') || undefined;
}

function getHullTone(health) {
  if (health === null) return undefined;
  return health < HULL_CRITICAL_RATIO ? 'danger' : health < HULL_LOW_RATIO ? 'warning' : undefined;
}

function formatPercent(ratio) {
  return `${Math.round(ratio * 100)}%`;
}

function CombatMetric({ label, value, detail, tone, title }) {
  return (
    <div className={`combat-metric ${tone ? `combat-metric-${tone}` : ''}`} title={title}>
      <span className="combat-metric-label">{label}</span>
      <span className="combat-metric-value">{value}</span>
      {detail && <span className="combat-metric-detail">{detail}</span>}
    </div>
  );
}

/** A future time of day, e.g. "3:45 AM", with the weekday when it's a day or more away. */
function formatClockTime(timeMs) {
  const date = new Date(timeMs);
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return timeMs - Date.now() < 24 * 3600 * 1000 ? time : `${date.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

/** Two units, the smaller left out when it's 0: "3h 4m", "1h", "12m 5s". */
function joinUnits(large, largeUnit, small, smallUnit) {
  return small === 0 ? `${large}${largeUnit}` : `${large}${largeUnit} ${small}${smallUnit}`;
}

/** An estimated duration, to the minute: "~45m", "~3h 4m", "~1h". */
function formatEstimate(totalSeconds) {
  const minutes = Math.max(1, Math.round(totalSeconds / 60));
  return minutes < 60 ? `~${minutes}m` : `~${joinUnits(Math.floor(minutes / 60), 'h', minutes % 60, 'm')}`;
}

/** Elapsed time as "45s", "12m 5s", "12m", "3h 4m" or "3h". */
function formatElapsed(totalSeconds) {
  const seconds = Math.floor(totalSeconds);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return joinUnits(minutes, 'm', seconds % 60, 's');
  return joinUnits(Math.floor(minutes / 60), 'h', minutes % 60, 'm');
}
