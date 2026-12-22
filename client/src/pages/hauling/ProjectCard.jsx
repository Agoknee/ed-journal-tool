import { useState } from 'react';
import { deleteJson, putJson } from '../../api.js';
import DataTable from '../../components/DataTable.jsx';
import { LoadingState, ProgressBar, StatCard, StatGrid } from '../../components/ui.jsx';
import { formatCredits, formatDateTime, formatDuration, formatFullCredits, formatNumber, formatRelativeTime } from '../../format.js';
import { useApi } from '../../hooks/use-api.js';
import { describeDirection, formatTonnes, renderKind, renderMarket } from './hauling-display.jsx';

/**
 * One hauling project: what it's about, its totals, a build's progress, what was carried and
 * where, and (opened on request) every trip.
 * onEdit(project) opens the dialog for it; onShowProject(key) shows a related project.
 */
export default function ProjectCard({ project, showCommander, onEdit, onShowProject }) {
  const [actionError, setActionError] = useState(null);
  const { totals, depot } = project;

  const runAction = async (action) => {
    setActionError(null);
    try {
      await action();
    } catch (error) {
      setActionError(error.message);
    }
  };
  const setOverride = (changes) => runAction(() => putJson(`/api/hauling-project-overrides/${encodeURIComponent(project.key)}`, changes));
  const deleteProject = () => {
    if (!window.confirm(`Delete “${project.title}”? The hauling in it goes back to the projects EDJT finds by itself.`)) return;
    runAction(() => deleteJson(`/api/hauling-projects/${project.id}`));
  };

  return (
    <div className="card hauling-project">
      <header className="hauling-project-header">
        <div>
          <h3>{project.title}</h3>
          <div className="muted small hauling-project-meta">
            {renderKind(project)}
            {project.hub && <span>{describeDirection(project.hub.isLoad)} {renderMarket(project.hub)}</span>}
            {project.extraHubs.length > 0 && <span title={project.extraHubs.map((hub) => hub.name).join(', ')}>and {formatNumber(project.extraHubs.length)} more</span>}
            {showCommander && <span>{project.commanders.map((commander) => `CMDR ${commander.commanderName}`).join(', ') || (project.commanderId === null ? 'All Commanders' : '')}</span>}
            <span title={formatDateTime(project.startAt)}>
              {formatDateTime(project.startAt)}
              {' – '}
              {project.isManual
                ? (project.endAt ? formatDateTime(project.endAt) : 'still going')
                : (project.lastActivityAt ? formatDateTime(project.lastActivityAt) : '—')}
            </span>
          </div>
          {project.cruiseAt && (
            <div className="muted small" title="When the cruise began">For the cruise of {formatDateTime(project.cruiseAt)}</div>
          )}
          {project.related.length > 0 && (
            <div className="hauling-related small">
              {project.related.map((other) => (
                <button key={other.key} type="button" className="link-button" onClick={() => onShowProject?.(other.key)}>
                  {RELATED_LABELS[other.kind] ?? 'Show Project'}
                  {/* Several of one kind (a build loaded for in stretches): told apart by when. */}
                  {project.related.filter((candidate) => candidate.kind === other.kind).length > 1 && ` (${formatDateTime(other.startAt)})`}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="hauling-project-actions">
          <button type="button" onClick={() => onEdit(project)}>Edit</button>
          {/* Finishing only takes a project off Current Projects, so it's offered while it's there. */}
          {!project.isManual && (project.isCurrent || project.isEnded) && (
            <button type="button" onClick={() => setOverride({ isEnded: !project.isEnded })}
              title={project.isEnded ? 'Show it under Current Projects again while it\'s being hauled for' : 'Take it off Current Projects'}>
              {project.isEnded ? 'Reopen' : 'Mark Finished'}
            </button>
          )}
          {!project.isManual && (
            <button type="button" onClick={() => setOverride({ isHidden: !project.isHidden })}
              title={project.isHidden ? 'Show it again' : 'Not a project: hide it'}>
              {project.isHidden ? 'Unhide' : 'Hide'}
            </button>
          )}
          {project.isManual && <button type="button" onClick={deleteProject}>Delete</button>}
        </div>
      </header>

      {actionError && <div className="notice notice-error">{actionError}</div>}

      {depot && (
        <div className="hauling-build-progress">
          <span>
            <strong>{depot.isComplete ? 'Complete' : depot.isFailed ? 'Failed' : `${formatNumber(Math.floor((depot.progress ?? 0) * 1000) / 10)}%`}</strong>
            {!depot.isComplete && !depot.isFailed && <> · {formatTonnes(depot.remaining)} still needed</>}
          </span>
          <ProgressBar value={depot.progress ?? 0} max={1} />
          <span className="muted small" title={formatDateTime(depot.updatedAt)}>As of {formatRelativeTime(depot.updatedAt)}</span>
        </div>
      )}

      {project.communityGoal && <CommunityGoalSummary goal={project.communityGoal} deliveredByCommander={project.commanders} />}

      {project.tradeOrders && <TradeOrdersSummary tradeOrders={project.tradeOrders} commodities={project.commodities} />}

      <StatGrid>
        <StatCard label="Trips" value={formatNumber(totals.trips)} detail={`${formatNumber(project.commanders.length)} ${project.commanders.length === 1 ? 'commander' : 'commanders'}`} />
        <StatCard label="Hauled" value={formatTonnes(totals.tonnes)} detail={totals.trips ? `${formatTonnes(totals.tonnes / totals.trips)} a trip` : null} />
        <StatCard label="Time Hauling" value={formatDuration(totals.activeMs / 1000)} title="Trips less than an hour apart count as one stretch of hauling" />
        <StatCard label="Rate" value={totals.tonnesPerHour ? `${formatNumber(Math.round(totals.tonnesPerHour))} t/h` : '—'} title="Tonnes hauled ÷ time hauling" />
        {totals.spent > 0 && <StatCard label="Spent" value={formatCredits(totals.spent)} title={formatFullCredits(totals.spent)} />}
        {totals.earned > 0 && <StatCard label="Earned" value={formatCredits(totals.earned)} title={formatFullCredits(totals.earned)} />}
        {totals.profit !== null && (
          <StatCard label="Profit" value={formatCredits(totals.profit)} title={formatFullCredits(totals.profit)} tone={totals.profit < 0 ? 'danger' : undefined} />
        )}
      </StatGrid>

      {depot && depot.resources.length > 0 && (
        <details className="details" open={project.isCurrent && !depot.isComplete}>
          <summary>Build Materials ({formatNumber(depot.resources.filter((resource) => resource.remaining > 0).length)} still needed)</summary>
          <DataTable
            tableId="hauling.buildResources"
            rowKey="commodity"
            rows={depot.resources}
            defaultSort={{ value: 'remaining', order: 'desc' }}
            rowClassName={(row) => (row.remaining === 0 ? 'hauling-row-done' : undefined)}
            columns={[
              { key: 'name', label: 'Commodity' },
              {
                key: 'progress',
                label: 'Delivered',
                sortValue: (row) => row.provided / (row.required || 1),
                render: (row) => (
                  <span className="mission-progress-cell">
                    <ProgressBar value={row.provided} max={row.required} />
                    <span>{formatNumber(row.provided)} / {formatNumber(row.required)} t</span>
                  </span>
                ),
              },
              { key: 'remaining', label: 'Still Needed', align: 'right', render: (row) => (row.remaining ? formatTonnes(row.remaining) : <span className="muted">—</span>) },
            ]}
          />
        </details>
      )}

      <div className="hauling-project-tables">
        <div>
          <h4 className="subheading">Carried</h4>
          <DataTable
            tableId="hauling.commodities"
            rowKey="commodity"
            rows={project.commodities}
            columns={[
              { key: 'name', label: 'Commodity' },
              { key: 'trips', label: 'Trips', align: 'right' },
              { key: 'tonnes', label: 'Tonnes', align: 'right', render: (row) => formatTonnes(row.tonnes) },
            ]}
          />
        </div>
        <div className="hauling-places">
          <h4 className="subheading">Places{describePlaceCounts(project.places)}</h4>
          <DataTable
            tableId="hauling.places"
            rowKey="key"
            rows={project.places.map((place) => ({ ...place, key: `${place.marketId}|${place.isLoad}` }))}
            columns={[
              { key: 'name', label: 'Place', className: 'hauling-place-cell', render: renderMarket },
              { key: 'isLoad', label: 'Direction', render: (row) => (row.isLoad ? 'Picked Up' : 'Dropped Off') },
              {
                key: 'commodities',
                label: 'Commodity',
                className: 'hauling-place-cell',
                sortValue: (row) => row.commodities[0]?.name,
                // Most tonnes first; hover for each one's tonnes.
                render: (row) => (
                  <span title={row.commodities.map((commodity) => `${commodity.name}: ${formatTonnes(commodity.tonnes)}`).join('\n')}>
                    {row.commodities.map((commodity) => commodity.name).join(', ')}
                  </span>
                ),
              },
              { key: 'trips', label: 'Trips', align: 'right' },
              { key: 'tonnes', label: 'Tonnes', align: 'right', render: (row) => formatTonnes(row.tonnes) },
            ]}
          />
        </div>
        {showCommander && project.commanders.length > 1 && (
          <div>
            <h4 className="subheading">Commanders</h4>
            <DataTable
              tableId="hauling.commanders"
              rowKey="commanderId"
              rows={project.commanders}
              columns={[
                { key: 'commanderName', label: 'Commander', render: (row) => `CMDR ${row.commanderName}` },
                { key: 'trips', label: 'Trips', align: 'right' },
                { key: 'tonnes', label: 'Tonnes', align: 'right', render: (row) => formatTonnes(row.tonnes) },
              ]}
            />
          </div>
        )}
      </div>

      <TripList project={project} showCommander={showCommander} />
    </div>
  );
}

/** The link to a related project, by its kind. */
const RELATED_LABELS = {
  colonisation: 'Show Build',
  colonisation_loading: 'Show Carrier Loading',
  booze_cruise: 'Show Cruise',
  booze_cruise_prep: 'Show Prep',
};

/**
 * " (2 Stations / 16 Carriers)": how many different stations and carriers (a place picked up from
 * and dropped off at is listed twice, but counted once).
 */
function describePlaceCounts(places) {
  const counts = { station: new Set(), carrier: new Set() };
  for (const place of places) counts[place.isCarrier ? 'carrier' : 'station'].add(place.marketId);
  const parts = [
    counts.station.size && `${formatNumber(counts.station.size)} ${counts.station.size === 1 ? 'Station' : 'Stations'}`,
    counts.carrier.size && `${formatNumber(counts.carrier.size)} ${counts.carrier.size === 1 ? 'Carrier' : 'Carriers'}`,
  ].filter(Boolean);
  return parts.length ? ` (${parts.join(' / ')})` : '';
}

/**
 * What was left on the carrier's orders the last time its market was opened, with a bar for how much
 * of each order the project hauled (hauled out of hauled plus what's left). An order the market no
 * longer listed was filled or cancelled.
 */
function TradeOrdersSummary({ tradeOrders, commodities }) {
  const isBuyOrder = tradeOrders.orderType === 'buy';
  return (
    <div>
      {tradeOrders.orders.map((order) => {
        const hauled = commodities.find((commodity) => commodity.commodity === order.commodity)?.tonnes ?? 0;
        return (
          <div key={order.commodity} className="hauling-build-progress">
            <span>
              {order.isGone
                ? <><strong>{order.name}</strong> · order filled or closed</>
                : <><strong>{formatTonnes(order.left)}</strong> of {order.name} {isBuyOrder ? 'still wanted' : 'still for sale'}
                  {order.price ? ` at ${formatNumber(order.price)} cr/t` : ''}</>}
            </span>
            <ProgressBar value={hauled} max={order.isGone ? hauled || 1 : hauled + order.left} />
            <span className="muted small" title={`${formatDateTime(tradeOrders.asOf)}: the last time its market was opened`}>
              As of {formatRelativeTime(tradeOrders.asOf)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/**
 * A community goal's tier, when it ends, and each commander's part, as of the journal's last report.
 * A part bigger than the tonnes this project's trips took there means deliveries the journals here
 * don't have (played on another computer, or journals lost), which the part's tooltip says, so
 * the card's totals don't look like a miscount.
 */
function CommunityGoalSummary({ goal, deliveredByCommander }) {
  const missingDeliveryNote = (commander) => {
    const delivered = deliveredByCommander.find((other) => other.commanderId === commander.commanderId)?.tonnes ?? 0;
    if (!(commander.contribution > delivered)) return null;
    return `The game reports ${formatNumber(commander.contribution)} contributed, but the journals here show only ${formatTonnes(delivered)} delivered: journal entries are missing for some deliveries.`;
  };
  return (
    <div className="hauling-goal">
      <span>
        <strong>{goal.tierReached ?? 'No tier yet'}</strong>
        {goal.topTier && <span className="muted"> of {goal.topTier}</span>}
        {' · '}
        <span title={formatDateTime(goal.expiry)}>{goal.isComplete ? 'Complete' : `Ends ${formatRelativeTime(goal.expiry)}`}</span>
      </span>
      <span className="muted small">
        {goal.commanders.map((commander) => {
          const note = missingDeliveryNote(commander);
          return (
            <span key={commander.commanderId} className="hauling-goal-commander">
              CMDR {commander.commanderName}:{' '}
              {note
                ? <span className="hauling-goal-missing" title={note}>{formatNumber(commander.contribution)}</span>
                : formatNumber(commander.contribution)}
              {commander.isInTopRank ? ' (top rank)' : commander.percentileBand ? ` (top ${commander.percentileBand}%)` : ''}
            </span>
          );
        })}
      </span>
    </div>
  );
}

/** Every trip, loaded when opened. */
function TripList({ project, showCommander }) {
  const [isOpen, setIsOpen] = useState(false);
  const detailRequest = useApi(isOpen ? `/api/stats/hauling/projects/${encodeURIComponent(project.key)}` : null, {}, ['stats', 'hauling']);
  return (
    <details className="details" onToggle={(toggleEvent) => setIsOpen(toggleEvent.currentTarget.open)}>
      <summary>Show {formatNumber(project.totals.trips)} {project.totals.trips === 1 ? 'trip' : 'trips'}</summary>
      {isOpen && (
        <LoadingState requestState={detailRequest}>
          {({ project: detail }) => (
            <DataTable
              tableId="hauling.trips"
              rowKey="key"
              rows={detail.trips.map((trip, index) => ({ ...trip, key: index }))}
              pageSize={50}
              defaultSort={{ value: 'startAt', order: 'desc' }}
              columns={[
                { key: 'startAt', label: 'Picked Up', render: (row) => formatDateTime(row.startAt) },
                ...(showCommander ? [{ key: 'commanderName', label: 'Commander', render: (row) => `CMDR ${row.commanderName}` }] : []),
                { key: 'from', label: 'From', wrap: true, sortValue: (row) => row.source?.name ?? '', render: (row) => renderMarket(row.source) },
                { key: 'to', label: 'To', wrap: true, sortValue: (row) => row.destination?.name ?? '', render: (row) => renderMarket(row.destination) },
                { key: 'commodities', label: 'Cargo', wrap: true, sortValue: (row) => row.commodities.map((item) => item.name).join(', '), render: (row) => row.commodities.map((item) => `${formatTonnes(item.tonnes)} ${item.name}`).join(', ') },
                { key: 'tonnes', label: 'Tonnes', align: 'right', render: (row) => formatTonnes(row.tonnes) },
              ]}
            />
          )}
        </LoadingState>
      )}
    </details>
  );
}
