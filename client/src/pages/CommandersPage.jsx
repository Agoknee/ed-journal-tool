import { useEffect, useRef, useState } from 'react';
import { commanderIdFromHash } from '../commander-links.js';
import CopyableText from '../components/CopyableText.jsx';
import { getRankImageUrl } from '../components/inara-images.js';
import RankIcon from '../components/RankIcon.jsx';
import { Badge, KeyValueList, LoadingState, Section, StatGrid, StatGroupCard } from '../components/ui.jsx';
import { useApi } from '../hooks/use-api.js';
import { STORED_BOOLEAN, STORED_ID, useStoredState } from '../hooks/use-stored-state.js';
import {
  formatCredits, formatDuration, formatNumber, formatRankTitle, formatRelativeTime, formatShipName,
  formatSystemName,
} from '../format.js';
import { ReportingStatusButton } from '../components/ReportingControls.jsx';
import { hasReportingTurnedOn, useReporting } from '../hooks/use-reporting.js';
import { DISPLAYED_RANKS, describeMercCoins, describePlace, formatGameMode, hasMercCoins } from './commanders/commander-display.jsx';
import CommandersTable from './commanders/CommandersTable.jsx';
import CreditsSection from './commanders/CreditsSection.jsx';
import EngineersSection from './commanders/EngineersSection.jsx';
import FleetSection from './commanders/FleetSection.jsx';
import InventorySection from './commanders/InventorySection.jsx';
import RanksSection from './commanders/RanksSection.jsx';
import ShipRouteButtons from './commanders/ShipRouteButtons.jsx';
import SquadronSection from './commanders/SquadronSection.jsx';
import './commanders/commanders.css';

// The ranks on each commander card, as small insignia with the rank name and type, in rows: the
// three main ranks, then the Odyssey ones, then the two navies (shorter rows are centred).
const CARD_RANK_ROWS = [DISPLAYED_RANKS.slice(0, 3), DISPLAYED_RANKS.slice(3, 5), DISPLAYED_RANKS.slice(5)];

const DETAIL_COMMANDER_STORAGE_KEY = 'commanders.detailCommander';
const SHOW_AS_TABLE_STORAGE_KEY = 'commanders.showAsTable';

export default function CommandersPage({ commanderFilter }) {
  const commanderParams = { commander: commanderFilter };
  // Also refreshed when the active journals change, so "Online" clears when the game closes (the
  // Commanders stats don't change then, so their own updates wouldn't).
  const profilesRequest = useApi('/api/stats/commanders', commanderParams, ['stats', 'journals']);
  const locationsRequest = useApi('/api/stats/travel/locations', commanderParams);

  const locationsByCommander = indexBy(locationsRequest.data?.locations, 'commander_id');

  // The detail sections show one commander: the one chosen at the top of the app, or with all
  // commanders shown, the one picked here (remembered in the browser).
  const [pickedCommanderId, pickCommander] = useStoredState(DETAIL_COMMANDER_STORAGE_KEY, null, STORED_ID);
  const [isTableShown, setIsTableShown] = useStoredState(SHOW_AS_TABLE_STORAGE_KEY, false, STORED_BOOLEAN);
  const profiles = sortCommandersForDisplay(profilesRequest.data?.commanders ?? []);
  const detailCommanderId = commanderFilter !== 'all'
    ? Number(commanderFilter)
    : profiles.some((profile) => profile.id === pickedCommanderId) ? pickedCommanderId : profiles[0]?.id ?? null;
  // Clicking a commander card's ship, credits, squadron, or a rank shows that commander's details and scrolls to them
  // once they've loaded (the sections act on the request; the nonce makes each click count).
  const [focusRequest, setFocusRequest] = useState(null);
  const showDetails = (commanderId, target) => {
    if (commanderFilter === 'all' && commanderId !== detailCommanderId) pickCommander(commanderId);
    setFocusRequest((previous) => ({ target, commanderId, nonce: (previous?.nonce ?? 0) + 1 }));
  };
  // "#/commanders/<id>" (the reporting banner links there): scroll to that commander's card once
  // the cards are there. Each link followed counts once.
  const [cardToShow, setCardToShow] = useState(commanderIdFromHash);
  const shownCardRef = useRef(null);
  useEffect(() => {
    const handleHashChange = () => setCardToShow(commanderIdFromHash());
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);
  useEffect(() => {
    if (!cardToShow || shownCardRef.current === cardToShow || !profilesRequest.data) return;
    const card = document.getElementById(`commander-card-${cardToShow}`);
    if (!card) return;
    shownCardRef.current = cardToShow;
    card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [cardToShow, profilesRequest.data]);

  const picker = commanderFilter === 'all' && profiles.length > 1 ? (
    <select className="commander-picker" aria-label="Commander" value={detailCommanderId ?? ''} onChange={(changeEvent) => pickCommander(Number(changeEvent.target.value))}>
      {profiles.map((profile) => <option key={profile.id} value={profile.id}>CMDR {profile.name}</option>)}
    </select>
  ) : null;

  return (
    <>
      <Section title="Overview">
        <LoadingState requestState={profilesRequest}>
          {({ combined, commanders }) => <OverviewCards combined={combined} commanders={commanders} />}
        </LoadingState>
      </Section>

      <Section
        title="Commander Details"
        description="Click a value to copy it to the clipboard, or the ship, credits, squadron, or a rank to see their details below."
        actions={(
          <label className="checkbox">
            <input type="checkbox" checked={isTableShown} onChange={(changeEvent) => setIsTableShown(changeEvent.target.checked)} />
            Show As Table
          </label>
        )}
      >
        <LoadingState requestState={profilesRequest} emptyMessage="No commanders found yet.">
          {({ commanders }) => commanders.length > 0 && (isTableShown ? (
            <CommandersTable
              commanders={sortCommandersForDisplay(commanders)}
              commanderFilter={commanderFilter}
              locationsByCommander={locationsByCommander}
              onShowShip={(commanderId) => showDetails(commanderId, 'loadout')}
              onShowCredits={(commanderId) => showDetails(commanderId, 'credits')}
            />
          ) : (
            <div className="card-grid">
              {sortCommandersForDisplay(commanders).map((profile) => (
                <CommanderCard
                  key={profile.id}
                  profile={profile}
                  location={locationsByCommander[profile.id]}
                  onShowShip={() => showDetails(profile.id, 'loadout')}
                  onShowCredits={() => showDetails(profile.id, 'credits')}
                  onShowRanks={() => showDetails(profile.id, 'ranks')}
                  onShowSquadron={() => showDetails(profile.id, 'squadron')}
                />
              ))}
            </div>
          ))}
        </LoadingState>
      </Section>

      <FleetSection commanderId={detailCommanderId} picker={picker} focusRequest={focusRequest} />
      <InventorySection commanderId={detailCommanderId} picker={picker} />
      <RanksSection commanderId={detailCommanderId} picker={picker} focusRequest={focusRequest} />
      <CreditsSection commanderId={detailCommanderId} picker={picker} focusRequest={focusRequest} />
      <EngineersSection commanderId={detailCommanderId} picker={picker} />
      <SquadronSection commanderId={detailCommanderId} picker={picker} focusRequest={focusRequest} journalSquadronName={profiles.find((profile) => profile.id === detailCommanderId)?.squadron_name ?? null} />
    </>
  );
}

/**
 * The overview: four grouped cards (commanders, credits, fleet, inventory), each a headline figure
 * with a couple of related ones under it, across all the commanders shown.
 */
function OverviewCards({ combined, commanders }) {
  const onlineCount = commanders.filter((profile) => profile.active_journal_count > 0).length;
  // Time played is the game's own figure for each commander, added up.
  const played = commanders.filter((profile) => profile.time_played_s > 0);
  const playedSeconds = played.reduce((total, profile) => total + profile.time_played_s, 0);
  const mostPlayed = played.reduce((most, profile) => (!most || profile.time_played_s > most.time_played_s ? profile : most), null);
  return (
    <StatGrid className="stat-grid-groups">
      <StatGroupCard
        label="Commanders"
        value={formatNumber(commanders.length)}
        rows={[
          { label: 'Online', value: formatNumber(onlineCount) },
          {
            label: 'Time played',
            value: playedSeconds > 0 ? formatDuration(playedSeconds) : null,
            title: mostPlayed && played.length > 1 ? `Most played: CMDR ${mostPlayed.name} (${formatDuration(mostPlayed.time_played_s)})` : undefined,
          },
        ]}
      />
      <StatGroupCard
        label="Credits"
        value={formatCredits(combined.credits)}
        title="Each commander's last known balance, added up"
        rows={[
          { label: 'Total wealth', value: combined.currentWealth ? formatCredits(combined.currentWealth) : null, title: 'Credits and assets, per the game\'s own statistics' },
        ]}
      />
      <StatGroupCard
        label="Fleet"
        value={formatNumber(combined.shipCount)}
        unit={combined.shipCount === 1 ? 'ship' : 'ships'}
        rows={[
          { label: 'Fleet value', value: formatCredits(combined.fleetValue) },
          { label: 'Stored modules', value: formatNumber(combined.storedModuleCount) },
        ]}
      />
      <StatGroupCard
        label="Inventory"
        value={formatNumber(combined.materialCount)}
        unit="materials"
        rows={[
          { label: 'Cargo', value: `${formatNumber(combined.cargoCount)} t` },
          { label: 'Ship locker', value: `${formatNumber(combined.shipLockerCount)} items`, title: 'On-foot items: goods, assets and data' },
        ]}
      />
    </StatGrid>
  );
}

function CommanderCard({ profile, location, onShowShip, onShowCredits, onShowRanks, onShowSquadron }) {
  const { summary } = profile;
  const currentShip = summary.currentShip;
  const ranks = profile.rank_names ?? {};
  const isOnline = profile.active_journal_count > 0;
  const showsReporting = hasReportingTurnedOn(useReporting().data, profile.id);
  return (
    <article className="card commander-card" id={`commander-card-${profile.id}`}>
      <header className="card-header">
        <div>
          <h3><CopyableText copyText={profile.name}>CMDR {profile.name}</CopyableText></h3>
          <div className="muted small">
            {profile.fid ? <CopyableText copyText={profile.fid}>{profile.fid}</CopyableText> : '—'} · last seen {formatRelativeTime(profile.last_seen)}
          </div>
        </div>
        <div className="badge-row commander-card-badges">
          {/* One or the other: there isn't room for both. The Reporting button says Online in its tooltip
              (and is hidden while offline unless reporting needs attention). */}
          {isOnline && !showsReporting && <Badge tone="live">Online</Badge>}
          <ReportingStatusButton commanderId={profile.id} isOnline={isOnline} />
          {currentShip && (
            <ShipRouteButtons
              commanderId={profile.id}
              ship={currentShip}
              source={location?.star_system ? { name: location.star_system, id64: location.system_address ?? undefined } : null}
            />
          )}
        </div>
      </header>
      <KeyValueList items={[
        { label: 'Location', value: formatSystemName(location?.star_system), copyText: location?.star_system },
        describePlace(location),
        {
          label: 'Ship',
          value: (
            <button type="button" className="link-button link-button-plain" onClick={onShowShip} title="Show this ship's loadout">
              {formatShipName(currentShip?.shipTypeName, currentShip?.name)}
            </button>
          ),
        },
        {
          label: 'Credits',
          value: (
            <button type="button" className="link-button link-button-plain" onClick={onShowCredits} title="Show this commander's credits">
              {formatCredits(summary.credits)}
            </button>
          ),
        },
        hasMercCoins(summary.mercCoins) && {
          label: 'Merc Coin',
          value: <span title={describeMercCoins(summary.mercCoins)}>{formatNumber(summary.mercCoins.current)}</span>,
        },
        { label: 'Fleet', value: `${formatNumber(summary.shipCount)} ships · ${formatCredits(summary.fleetValue)}` },
        isOnline && { label: 'Game Mode', value: formatGameMode(profile.game_mode, profile.game_group) },
        profile.squadron_name && {
          label: 'Squadron',
          value: (
            <button type="button" className="link-button link-button-plain" onClick={onShowSquadron} title="Show this commander's squadron">
              {profile.squadron_name}{profile.squadron_rank ? ` · ${profile.squadron_rank}` : ''}
            </button>
          ),
        },
        { label: 'Time Played', value: formatDuration(profile.time_played_s) },
      ]} />
      {Object.keys(ranks).length > 0 && (
        <div className="rank-list">
          {CARD_RANK_ROWS.map((row) => row.filter((rank) => ranks[rank.key])).filter((row) => row.length > 0).map((row) => (
            <div key={row[0].key} className="rank-row">
              {row.map((rank) => (
                <button key={rank.key} type="button" className="link-button link-button-plain rank-mini" onClick={onShowRanks} title={formatRankTitle(rank.label, ranks[rank.key], profile.rank_since?.[rank.key])}>
                  <RankIcon size={22} imageUrl={getRankImageUrl(rank.key, profile.ranks?.[rank.key])} />
                  <span className="rank-mini-text">
                    <span className="rank-mini-type">{rank.label}</span>
                    <span>{ranks[rank.key]}</span>
                  </span>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </article>
  );
}

/** Active (online) commanders first, then everyone else; alphabetical within each group so cards don't move around. */
function sortCommandersForDisplay(commanders) {
  return [...commanders].sort((first, second) => {
    const activeDifference = Number(second.active_journal_count > 0) - Number(first.active_journal_count > 0);
    return activeDifference || first.name.localeCompare(second.name, undefined, { sensitivity: 'base' });
  });
}

function indexBy(rows, keyName) {
  return Object.fromEntries((rows ?? []).map((row) => [row[keyName], row]));
}
