import { useEffect, useRef } from 'react';
import DataTable from '../../components/DataTable.jsx';
import { Badge, KeyValueList, LoadingState, Section, StatCard, StatGrid } from '../../components/ui.jsx';
import { FRONTIER_SETTINGS_HREF } from '../../hooks/use-frontier.js';
import { useApi } from '../../hooks/use-api.js';
import { formatDate, formatDateTime, formatFullCredits, formatNumber, formatRelativeTime } from '../../format.js';
import { scrollToSection } from '../../scroll-to-section.js';

/**
 * The commander's squadron as Frontier's API last described it (GET /api/frontier/squadrons):
 * members and activity, allegiance and faction, perks, the bank, and open applications. The
 * journal only gives the squadron's name and the commander's rank, so without the API this says
 * how to turn it on.
 * @param {{ commanderId: number | null, picker: import('react').ReactNode, journalSquadronName: string | null, focusRequest: object | null }} props
 *   journalSquadronName: the squadron the journal says the commander is in
 */
export default function SquadronSection({ commanderId, picker, journalSquadronName, focusRequest }) {
  const squadronsRequest = useApi('/api/frontier/squadrons', {}, ['frontier']);

  // Asked to show a commander's squadron (from their card): scroll here once it has loaded.
  const handledFocusRef = useRef(null);
  const isSquadronReady = Boolean(squadronsRequest.data) && !squadronsRequest.isLoading;
  useEffect(() => {
    if (focusRequest?.target !== 'squadron' || focusRequest.commanderId !== commanderId || !isSquadronReady) return;
    if (handledFocusRef.current === focusRequest.nonce) return;
    handledFocusRef.current = focusRequest.nonce;
    // The last section: the ones above are often still loading this commander's data.
    scrollToSection('commanders-squadron');
  }, [focusRequest, commanderId, isSquadronReady]);

  return (
    <Section id="commanders-squadron" title="Squadron" actions={picker}>
      <LoadingState requestState={squadronsRequest}>
        {({ squadrons }) => {
          const squadron = squadrons.find((entry) => entry.commanders.some((commander) => commander.id === commanderId));
          if (!squadron) {
            return (
              <div className="notice">
                {journalSquadronName
                  ? <>{`The journal only gives ${journalSquadronName}'s name and your rank in it. Its members, perks, bank, and applications come from Frontier API: `}<a href={FRONTIER_SETTINGS_HREF}>log in to it</a> for this commander.</>
                  : 'This commander isn\'t in a squadron.'}
              </div>
            );
          }
          return <SquadronDetails squadron={squadron} commanderId={commanderId} />;
        }}
      </LoadingState>
    </Section>
  );
}

function SquadronDetails({ squadron, commanderId }) {
  const { details } = squadron;
  const commander = squadron.commanders.find((entry) => entry.id === commanderId);
  const otherCommanders = squadron.commanders.filter((entry) => entry.id !== commanderId);
  const { bank } = details;

  return (
    <>
      <div className="squadron-heading">
        <h3>
          {details.name}
          {details.tag && <span className="muted">{` [${details.tag}]`}</span>}
        </h3>
        <Badge tone={details.isAcceptingNewMembers && !details.isFull ? 'live' : 'neutral'}>
          {details.isFull ? 'Full' : details.isAcceptingNewMembers ? 'Accepting Members' : 'Not Accepting Members'}
        </Badge>
        <span className="muted small" title={formatDateTime(squadron.takenAt)}>{`From Frontier API, ${formatRelativeTime(squadron.takenAt)}`}</span>
      </div>
      {details.motto && <p className="squadron-motto">{details.motto}</p>}
      {details.description && <p className="muted small">{details.description}</p>}

      <StatGrid>
        <StatCard label="Members" value={formatNumber(details.memberCount)} />
        <StatCard label="Active, Last 7 Days" value={formatNumber(details.active7Days)} />
        <StatCard label="Active, Last 30 Days" value={formatNumber(details.active30Days)} />
        <StatCard label="Open Applications" value={formatNumber(details.applications.length)} />
      </StatGrid>

      <div className="squadron-columns">
        <KeyValueList items={[
          { label: 'Your Rank', value: commander?.rank ?? null },
          otherCommanders.length > 0 && { label: 'Also Yours', value: otherCommanders.map((entry) => `CMDR ${entry.name}${entry.rank ? ` (${entry.rank})` : ''}`).join(', ') },
          { label: 'Allegiance', value: details.superpower },
          { label: 'Power', value: details.power },
          { label: 'Faction', value: details.faction ? `${details.faction}${details.factionHomeSystem ? ` (${details.factionHomeSystem})` : ''}` : null, copyText: details.faction },
          { label: 'Perks', value: details.perks.length > 0 ? details.perks.join(', ') : null },
          { label: 'Carrier', value: details.carrierCallsign },
          { label: 'Founded', value: details.createdAt ? formatDate(details.createdAt) : null },
        ]} />
        <KeyValueList items={[
          ...bank.credits.map((entry) => ({ label: entry.section, value: formatFullCredits(entry.credits) })),
          bank.credits.length === 0 && { label: 'Bank', value: 'No credits' },
          bank.commodities.length > 0 && { label: 'Commodities', value: bank.commodities.map((item) => `${item.name} ${formatNumber(item.quantity)}`).join(', ') },
          bank.materials.length > 0 && { label: 'Materials', value: bank.materials.map((item) => `${item.name} ${formatNumber(item.quantity)}`).join(', ') },
        ]} />
      </div>

      <h3 className="subheading">Open Applications</h3>
      <DataTable
        tableId="commanders.squadronApplications"
        pageSize={10}
        rowKey="name"
        rows={details.applications}
        emptyMessage="No open applications."
        defaultSort={{ value: 'appliedAt', order: 'desc' }}
        columns={[
          { key: 'name', label: 'Commander', render: (application) => `CMDR ${application.name}` },
          { key: 'appliedAt', label: 'Applied', render: (application) => (application.appliedAt ? <span title={formatDateTime(application.appliedAt)}>{formatRelativeTime(application.appliedAt)}</span> : '—') },
        ]}
      />
    </>
  );
}
