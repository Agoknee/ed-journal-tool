import CopyableSystem from '../../components/CopyableSystem.jsx';
import CopyableText from '../../components/CopyableText.jsx';
import DataTable from '../../components/DataTable.jsx';
import { getRankImageUrl } from '../../components/inara-images.js';
import RankIcon from '../../components/RankIcon.jsx';
import { ReportingStatusButton } from '../../components/ReportingControls.jsx';
import { Badge } from '../../components/ui.jsx';
import { formatCredits, formatDuration, formatNumber, formatRankTitle, formatRelativeTime } from '../../format.js';
import { useApi } from '../../hooks/use-api.js';
import { hasReportingTurnedOn, useReporting } from '../../hooks/use-reporting.js';
import { DISPLAYED_RANKS, describeMercCoins, describePlace, formatGameMode, hasMercCoins } from './commander-display.jsx';
import ShipRouteButtons from './ShipRouteButtons.jsx';

/**
 * Commander Details as a table, a row for each commander, in place of the cards (Show As Table).
 * What belongs together shares a cell, one above the other, or the table would be far wider than
 * the page: the place under its system, the ship's type under its name.
 */
export default function CommandersTable({ commanders, commanderFilter, locationsByCommander, onShowShip, onShowCredits }) {
  // Asked for here, so only while the table is shown: the cards don't have the carrier's balance.
  const carriersRequest = useApi('/api/stats/carriers', { commander: commanderFilter });
  const carriersByOwner = indexCarriersByOwner(carriersRequest.data?.carriers);
  const locationOf = (profile) => locationsByCommander[profile.id];
  const columns = [
    {
      key: 'name',
      label: 'Commander',
      render: (profile) => (
        // The id is what "#/commanders/<id>" links scroll to, as on a card.
        <TwoLines
          id={`commander-card-${profile.id}`}
          first={<CopyableText copyText={profile.name}>{profile.name}</CopyableText>}
          second={profile.fid && <CopyableText copyText={profile.fid}>{profile.fid}</CopyableText>}
        />
      ),
    },
    { key: 'status', label: 'Status', sortValue: (profile) => profile.last_seen, render: (profile) => <CommanderStatus profile={profile} /> },
    {
      key: 'location',
      label: 'Location',
      sortValue: (profile) => locationOf(profile)?.star_system,
      render: (profile) => {
        const place = describePlace(locationOf(profile));
        return (
          <TwoLines
            first={<CopyableSystem starSystem={locationOf(profile)?.star_system} />}
            second={place && <CopyableText copyText={place.copyText} title={`${place.label} ${place.value}`}>{place.value}</CopyableText>}
          />
        );
      },
    },
    {
      key: 'ship',
      label: 'Ship',
      sortValue: (profile) => profile.summary.currentShip?.shipTypeName,
      render: ({ id, summary: { currentShip } }) => currentShip ? (
        <TwoLines
          first={(
            <button type="button" className="link-button link-button-plain" onClick={() => onShowShip(id)} title="Show this ship's loadout">
              {currentShip.name || currentShip.shipTypeName}
            </button>
          )}
          second={currentShip.name && currentShip.shipTypeName}
        />
      ) : '—',
    },
    {
      key: 'credits',
      label: 'Credits',
      align: 'right',
      sortValue: (profile) => profile.summary.credits,
      render: (profile) => (
        <TwoLines
          first={(
            <button type="button" className="link-button link-button-plain" onClick={() => onShowCredits(profile.id)} title="Show this commander's credits">
              {formatCredits(profile.summary.credits)}
            </button>
          )}
          second={<CarrierBalance carrier={carriersByOwner.get(profile.id)} />}
        />
      ),
    },
    // Like the cards' lines, these two are left out when no commander has any.
    commanders.some((profile) => hasMercCoins(profile.summary.mercCoins)) && {
      key: 'mercCoin',
      label: 'Merc Coin',
      align: 'right',
      sortValue: ({ summary: { mercCoins } }) => (hasMercCoins(mercCoins) ? mercCoins.current : null),
      render: ({ summary: { mercCoins } }) => (hasMercCoins(mercCoins)
        ? <span title={describeMercCoins(mercCoins)}>{formatNumber(mercCoins.current)}</span>
        : '—'),
    },
    {
      key: 'fleet',
      label: 'Fleet',
      align: 'right',
      sortValue: (profile) => profile.summary.shipCount,
      render: ({ summary }) => <TwoLines first={`${formatNumber(summary.shipCount)} ${summary.shipCount === 1 ? 'ship' : 'ships'}`} second={formatCredits(summary.fleetValue)} />,
    },
    commanders.some((profile) => profile.squadron_name) && {
      key: 'squadron',
      label: 'Squadron',
      className: 'commanders-table-squadron',
      sortValue: (profile) => profile.squadron_name,
      render: (profile) => (profile.squadron_name
        ? <TwoLines first={<CopyableText copyText={profile.squadron_name}>{profile.squadron_name}</CopyableText>} second={profile.squadron_rank} />
        : '—'),
    },
    {
      key: 'timePlayed',
      label: 'Played',
      align: 'right',
      sortValue: (profile) => profile.time_played_s,
      render: (profile) => formatDuration(profile.time_played_s),
    },
    ...DISPLAYED_RANKS.map((rank) => ({
      key: rank.key,
      label: rank.label,
      className: 'commanders-table-rank',
      // All seven only just fit a 1920-pixel screen, and Ranks and Reputation has them too.
      isHiddenByDefault: true,
      // By the rank itself, not its name's spelling.
      sortValue: (profile) => profile.ranks?.[rank.key],
      render: (profile) => {
        const rankName = profile.rank_names?.[rank.key];
        if (!rankName) return '—';
        return (
          <span className="commanders-table-rank-content" title={formatRankTitle(rank.label, rankName, profile.rank_since?.[rank.key])}>
            <RankIcon size={22} imageUrl={getRankImageUrl(rank.key, profile.ranks?.[rank.key])} />
            <span>{rankName}</span>
          </span>
        );
      },
    })),
    {
      key: 'route',
      label: 'Route',
      shrink: true,
      render: (profile) => {
        const location = locationOf(profile);
        return profile.summary.currentShip && (
          <ShipRouteButtons
            commanderId={profile.id}
            ship={profile.summary.currentShip}
            source={location?.star_system ? { name: location.star_system, id64: location.system_address ?? undefined } : null}
          />
        );
      },
    },
  ].filter(Boolean);
  return <DataTable tableId="commanders.details" rows={commanders} columns={columns} />;
}

/** A value with a related one under it, smaller and muted. */
function TwoLines({ id, first, second }) {
  return (
    <div id={id} className="commanders-table-lines">
      <div>{first}</div>
      {second && <div className="muted small">{second}</div>}
    </div>
  );
}

/** Each commander's own fleet carrier, by commander id: not their squadron's, whose bank isn't theirs. */
function indexCarriersByOwner(carriers) {
  return new Map((carriers ?? [])
    .filter((carrier) => !carrier.is_decommissioned)
    .flatMap((carrier) => carrier.commanders
      .filter((link) => link.relationship === 'owner')
      .map((link) => [link.commander_id, carrier])));
}

function CarrierBalance({ carrier }) {
  const balance = carrier?.finance?.carrierBalance;
  if (balance === null || balance === undefined) return null;
  return <span title={`Balance of their fleet carrier, ${carrier.name ?? carrier.callsign}`}>FC {formatCredits(balance)}</span>;
}

/** Online (or the Reporting button, which says so in its tooltip) with the game mode under it, or when they were last seen. */
function CommanderStatus({ profile }) {
  const isOnline = profile.active_journal_count > 0;
  const showsReporting = hasReportingTurnedOn(useReporting().data, profile.id);
  const lastSeen = `Seen ${formatRelativeTime(profile.last_seen)}`;
  return (
    <TwoLines
      first={(
        <>
          {isOnline && !showsReporting && <Badge tone="live">Online</Badge>}
          <ReportingStatusButton commanderId={profile.id} isOnline={isOnline} isInTable />
          {!isOnline && <span className="muted small commanders-table-seen">{lastSeen}</span>}
        </>
      )}
      second={isOnline && (formatGameMode(profile.game_mode, profile.game_group) ?? lastSeen)}
    />
  );
}
