import { useState } from 'react';
import CopyableText from '../../components/CopyableText.jsx';
import RouteIcon from '../../components/RouteIcon.jsx';
import { Badge, KeyValueList, ProgressBar } from '../../components/ui.jsx';
import { formatCredits, formatDate, formatDateTime, formatFullCredits, formatNumber, formatRelativeTime, formatSystemName } from '../../format.js';
import { buildSpanshCarrierRouterUrl, isCarrierHelperInstalled, isSpanshHelperInstalled } from '../../spansh.js';
import SpanshRouteDialog from '../commanders/SpanshRouteDialog.jsx';
import { CARRIER_TYPE_BADGE_TONES, formatDockingAccess, formatTaxService } from './carrier-display.jsx';
import { CarrierCargoSummary } from './CarrierCargoSection.jsx';

const MAX_CARRIER_FUEL = 1000;
// Crew roles left off the carrier cards' service list: the captain, and services every carrier has.
const HIDDEN_CREW_ROLES = new Set(['Captain', 'Commodities', 'CarrierFuel']);

/**
 * @param {{ carrier: object, onShowCargo: (carrierId: number) => void }} props  onShowCargo: shows the
 *   carrier's trade orders and cargo in the section below the cards
 */
export function CarrierCard({ carrier, onShowCargo }) {
  const finance = carrier.finance ?? {};
  const taxedServices = Object.entries(finance.taxRates ?? {}).filter(([, rate]) => Number(rate) !== 0);
  const spaceUsage = carrier.space_usage ?? {};
  const location = carrier.effective_location;
  // Only installed services; the journal can't tell removed ones from ones that were never installed.
  const crewServices = Object.entries(carrier.crew_services ?? {})
    .filter(([role, crewService]) => !HIDDEN_CREW_ROLES.has(role) && crewService.activated);

  return (
    <article className="card carrier-card">
      <header className="card-header">
        <div>
          <h3>{carrier.name ? <CopyableText copyText={carrier.name}>{carrier.name}</CopyableText> : 'Unnamed Carrier'}</h3>
          <div className="muted small">
            {carrier.callsign ? <CopyableText copyText={carrier.callsign}>{carrier.callsign}</CopyableText> : '—'}
            {' · '}{carrier.commanders.map((link) => `CMDR ${link.commander_name} (${link.relationship})`).join(', ')}
          </div>
          {/* In the header, so it lines up across a row of cards. */}
          {carrier.stats_updated_at && (
            <div className="muted small">
              Stats updated <FromFrontier at={carrier.details_from?.stats}>{formatRelativeTime(carrier.stats_updated_at)}</FromFrontier>
            </div>
          )}
        </div>
        <div className="badge-row carrier-card-badges">
          <CarrierRouteButton carrier={carrier} />
          <Badge tone={CARRIER_TYPE_BADGE_TONES[carrier.carrier_type] ?? 'neutral'}>{carrier.carrier_type_label ?? '?'}</Badge>
          {carrier.is_decommissioned && <Badge tone="danger">Decommissioned</Badge>}
          {!carrier.is_decommissioned && carrier.pending_decommission === 1 && <Badge tone="warning">Decommissioning</Badge>}
        </div>
      </header>

      <div className="carrier-columns">
        <KeyValueList items={[
          {
            label: 'Location',
            value: location?.starSystem ? `${formatSystemName(location.starSystem)}${location.isAssumed ? ' (Jumped, Unconfirmed)' : ''}` : null,
            copyText: location?.starSystem ?? null,
          },
          { label: 'Location Since', value: location?.since ? <FromFrontier at={carrier.details_from?.location}>{formatRelativeTime(location.since)}</FromFrontier> : null },
          carrier.pending_jump && !location?.isAssumed && {
            label: 'Pending Jump',
            value: `${formatSystemName(carrier.pending_jump.body ?? carrier.pending_jump.starSystem)} · Departs ${formatDateTime(carrier.pending_jump.departureTime)}`,
            // The destination system, for the galaxy map: the departure time isn't copied.
            copyText: carrier.pending_jump.starSystem ?? null,
          },
          { label: 'Docking', value: carrier.docking_access ? `${formatDockingAccess(carrier.docking_access)}${carrier.allow_notorious ? ' (Notorious Allowed)' : ''}` : null },
          // Jump range is in the fuel's tooltip: it's 500 ly unless the carrier's almost out of fuel.
          // None known (a squadron carrier only others jump) leaves the line off.
          (carrier.jumps?.total > 0 || carrier.jumps?.weekFrom) && { label: 'Jumps', value: <JumpCount jumps={carrier.jumps} /> },
          carrier.decommission_time && { label: 'Decommission At', value: formatDateTime(carrier.decommission_time) },
        ]} />

        <KeyValueList items={[
          { label: 'Balance', value: formatFullCredits(finance.carrierBalance) },
          {
            label: 'Upkeep',
            value: carrier.weekly_upkeep === null || carrier.weekly_upkeep === undefined ? null : (
              <FromFrontier at={carrier.details_from?.upkeep}>
                <span title={upkeepTitle(carrier, finance)}>{formatFullCredits(carrier.weekly_upkeep)} / week</span>
              </FromFrontier>
            ),
          },
          { label: 'Reserve', value: finance.reserveBalance === undefined ? null : `${formatFullCredits(finance.reserveBalance)} (${finance.reservePercent ?? 0}%)` },
          // Only the services that charge: 0% is the usual case, and listing it only lengthens the card.
          taxedServices.length > 0 && { label: 'Tax Rates', value: taxedServices.map(([service, rate]) => `${formatTaxService(service)} ${rate}%`).join(', ') },
          !carrier.purchase_price && carrier.acquired_at && { label: 'First Seen', value: formatDateTime(carrier.acquired_at) },
          carrier.purchase_price && { label: 'Purchased', value: `${formatDateTime(carrier.bought_at)} for ${formatCredits(carrier.purchase_price)}` },
        ]} />
      </div>

      <div className="meter-row">
        <span className="meter-label">Fuel</span>
        <ProgressBar value={carrier.fuel_level ?? 0} max={MAX_CARRIER_FUEL} />
        {/* The game's jump range, from the last CarrierStats: it only drops when fuel's nearly out. */}
        <span
          className="meter-value"
          title={carrier.jump_range_current ? `Jump range ${formatNumber(carrier.jump_range_current)} / ${formatNumber(carrier.jump_range_max)} ly when the game last reported the carrier's stats` : undefined}
        >
          {formatNumber(carrier.fuel_level)} / {MAX_CARRIER_FUEL} t
        </span>
      </div>
      {spaceUsage.TotalCapacity > 0 && (
        <div className="meter-row">
          <span className="meter-label">Space</span>
          <ProgressBar value={spaceUsage.TotalCapacity - spaceUsage.FreeSpace} max={spaceUsage.TotalCapacity} />
          <span className="meter-value">{formatNumber(spaceUsage.FreeSpace)} t Free · Cargo {formatNumber(spaceUsage.Cargo)} t</span>
        </div>
      )}

      {crewServices.length > 0 && (
        <div className="service-list">
          {crewServices.map(([role, crewService]) => {
            const serviceState = crewService.enabled ? 'active' : 'paused';
            return (
              <span
                key={role}
                className={`service-chip service-${serviceState}`}
                title={serviceState === 'paused' ? `Suspended${crewService.crewName ? ` · ${crewService.crewName}` : ''}` : crewService.crewName ?? 'Active'}
              >
                {serviceState === 'paused' && <PauseIcon />}
                {role.replace(/([a-z])([A-Z])/g, '$1 $2')}
              </span>
            );
          })}
        </div>
      )}

      <CarrierCargoSummary carrier={carrier} onShow={onShowCargo} />
    </article>
  );
}

const SPANSH_CARRIER_TYPES = { FleetCarrier: 'fleet', SquadronCarrier: 'squadron' };

/**
 * Opens Spansh's Fleet Carrier Router for the carrier: starting where it is, as a fleet or squadron
 * carrier, with its used capacity (everything but free space: cargo, services and packs).
 */
function CarrierRouteButton({ carrier }) {
  const [dialogRequest, setDialogRequest] = useState(null);
  const location = carrier.effective_location;
  const spaceUsage = carrier.space_usage ?? {};
  const usedCapacity = Number.isFinite(spaceUsage.TotalCapacity) && Number.isFinite(spaceUsage.FreeSpace)
    ? spaceUsage.TotalCapacity - spaceUsage.FreeSpace
    : null;
  const source = location?.starSystem ? { name: location.starSystem, id64: location.systemAddress ?? undefined } : null;
  const unavailableReason = carrier.is_decommissioned ? 'This carrier has been decommissioned.' : !source ? 'Where this carrier is isn\'t known.' : null;
  const request = {
    kind: 'carrier',
    label: carrier.name ?? carrier.callsign ?? 'the carrier',
    source,
    carrierType: SPANSH_CARRIER_TYPES[carrier.carrier_type] ?? 'fleet',
    usedCapacity,
  };
  const details = [
    location?.isAssumed && 'from where it jumped to (not yet confirmed)',
    usedCapacity === null && 'used capacity unknown',
  ].filter(Boolean).join('; ');

  const open = () => {
    if (!isCarrierHelperInstalled()) {
      setDialogRequest({ ...request, isOutdated: isSpanshHelperInstalled() });
      return;
    }
    window.open(buildSpanshCarrierRouterUrl(request), '_blank', 'noopener');
  };

  return (
    <>
      <button
        type="button"
        className="route-button"
        disabled={Boolean(unavailableReason)}
        title={unavailableReason ?? `Plot a route for this carrier on Spansh (opens a new tab)${details ? `; ${details}` : ''}`}
        aria-label={`Plot a route for ${request.label} on Spansh's Fleet Carrier Router`}
        onClick={open}
      >
        <RouteIcon />
      </button>
      <SpanshRouteDialog request={dialogRequest} onClose={() => setDialogRequest(null)} />
    </>
  );
}

/** Two small bars marking a suspended crew service. */
function PauseIcon() {
  return (
    <svg className="service-pause-icon" viewBox="0 0 8 8" width="8" height="8" aria-label="Suspended">
      <rect x="1" y="1" width="2" height="6" rx="0.5" fill="currentColor" />
      <rect x="5" y="1" width="2" height="6" rx="0.5" fill="currentColor" />
    </svg>
  );
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The Upkeep tooltip: what it covers, and how long the balance lasts, counted from when the balance
 * was last reported. Each week costs the upkeep plus the carrier's usual jumps (its rate over the
 * last 8 weeks of Carrier History, at Frontier's cost per jump when known, or the estimate).
 */
function upkeepTitle(carrier, finance) {
  const description = 'Per week: the carrier\'s core cost plus its installed services. Doesn\'t include the cost of jumps.';
  const balance = finance.carrierBalance;
  const balanceAt = Date.parse(carrier.stats_updated_at);
  if (!(carrier.weekly_upkeep > 0) || !Number.isFinite(balance) || !Number.isFinite(balanceAt)) return description;
  const perWeek = carrier.jumps?.perWeek ?? 0;
  const costPerJump = carrier.jumps?.costPerJump ?? 0;
  const fundedUntil = new Date(balanceAt + Math.max(0, balance) / (carrier.weekly_upkeep + perWeek * costPerJump) * WEEK_MS);
  const jumpNote = perWeek > 0
    ? `, with ${formatNumber(Math.round(perWeek * 10) / 10)} jumps a week at ${formatFullCredits(costPerJump)} each (${carrier.jumps.costFrom ? 'Frontier\'s cost' : 'estimated'})`
    : '';
  return `${description}\nFunded Until ${formatDate(fundedUntil.toISOString())} (${formatTimeLeft(new Date(), fundedUntil)})${jumpNote}`;
}

/** How long from now until then, in whole calendar years and days: "9 years 12 days". */
function formatTimeLeft(now, then) {
  if (then <= now) return 'overdue';
  let years = 0;
  const yearsOn = (count) => {
    const date = new Date(now);
    date.setFullYear(now.getFullYear() + count);
    return date;
  };
  while (yearsOn(years + 1) <= then) years += 1;
  const days = Math.floor((then - yearsOn(years)) / (24 * 60 * 60 * 1000));
  const plural = (count, unit) => `${count} ${unit}${count === 1 ? '' : 's'}`;
  return [years > 0 && plural(years, 'year'), (days > 0 || years === 0) && plural(days, 'day')].filter(Boolean).join(' ');
}

/**
 * The carrier's jumps in Carrier History, with the past week's in the tooltip: Frontier's count
 * and their cost when its copy is newer, otherwise the journal's for the past 7 days.
 */
function JumpCount({ jumps }) {
  const week = jumps.weekFrom
    ? `This week: ${formatNumber(jumps.week)}${jumps.weekCost !== null ? `, costing ${formatFullCredits(jumps.weekCost)}` : ''} (from Frontier API, ${formatDateTime(jumps.weekFrom)})`
    : `Past 7 days: ${formatNumber(jumps.week)}`;
  return <span title={`Jumps in Carrier History. ${week}`}>{formatNumber(jumps.total)}</span>;
}

/**
 * A card value Frontier's API gave, newer than the journal's (the carriers module's
 * applyFrontierDetails): marked, with when on hover. Otherwise just the value.
 */
function FromFrontier({ at, children }) {
  if (!at) return children;
  return (
    <span title={`From Frontier API, ${formatDateTime(at)}: newer than the journal's`}>
      {children}
      <span className="muted"> · Frontier</span>
    </span>
  );
}
