import { useState } from 'react';
import { postJson } from '../../api.js';
import DataTable from '../../components/DataTable.jsx';
import { useNow } from '../../hooks/use-now.js';
import { STORED_BOOLEAN, useStoredState } from '../../hooks/use-stored-state.js';
import { Badge, Section } from '../../components/ui.jsx';
import { formatDateTime, formatFullCredits, formatNumber, formatRelativeTime } from '../../format.js';
import { getCarrierLabel, toTitleCase } from './carrier-display.jsx';

/** Where what's left on the orders came from, by snapshot source (carrier-snapshots.mjs). */
const ORDERS_LEFT_SOURCES = {
  market: 'the carrier\'s market, opened in the game',
  'capi-market': 'Frontier\'s API, on docking at the carrier',
  'capi-carrier': 'Frontier\'s copy of the carrier',
  'capi-squadron': 'Frontier\'s copy of the squadron\'s carrier',
};

/** A carrier's name with its callsign, as Carrier History shows them: names can repeat. */
const describeCarrier = (carrier) => (carrier.name && carrier.callsign ? `${carrier.name} (${carrier.callsign})` : getCarrierLabel(carrier));

/** The hover text for an order only Frontier's API lists: no journal entry says how much or when. */
const FRONTIER_ONLY_TITLE = 'Only Frontier\'s API lists this order: none of your commanders set it (another squadron member, say), so how much it was set to and when aren\'t known.';

/** Rows per page in both tables, until changed in a table's settings. */
const PAGE_SIZE = 10;

/** An order with nothing left: a sold-out sell order (the game keeps those open) or a filled buy order. */
const isDone = (order) => order.left === 0;

/** Whether all carriers' cargo is grouped by commodity (remembered). */
const GROUP_CARGO_STORAGE_KEY = 'carriers.groupCargoByCommodity';

/**
 * The commodity an order is for, as the hold's rows key it: an order's key is the commodity's, or
 * "frontier:<commodity>:<type>" for one only Frontier lists (carriers.mjs).
 */
const getOrderCommodity = (orderKey) => (orderKey.startsWith('frontier:') ? orderKey.split(':')[1] : orderKey);

/**
 * All carriers' cargo as one row per commodity: its total and how many carriers hold it, opening to
 * the same per-carrier rows the ungrouped table shows. Open orders are summed up per commodity too.
 * @param {object[]} cargo the per-carrier rows (each with carrierId and commodity)
 * @param {object[]} orders every chosen carrier's orders (each with carrierId and commodityKey)
 */
function groupCargoByCommodity(cargo, orders) {
  const openOrders = orders.filter((order) => !isDone(order));
  const ordersFor = (row) => openOrders.filter((order) => order.commodityKey === row.commodity && order.carrierId === row.carrierId);
  const groups = new Map();
  for (const row of cargo) {
    const group = groups.get(row.commodity) ?? { rowKey: `commodity:${row.commodity}`, commodity: row.commodity, name: row.name, tonnes: 0, carrierRows: [] };
    group.tonnes += row.tonnes;
    group.carrierRows.push({ ...row, openOrders: ordersFor(row) });
    groups.set(row.commodity, group);
  }
  return [...groups.values()].map((group) => {
    const carrierRows = group.carrierRows.sort((first, second) => second.tonnes - first.tonnes);
    // The oldest copy among them: the total is only as current as that.
    const takenAt = carrierRows.map((row) => row.takenAt).sort()[0];
    return {
      ...group,
      carrierRows,
      takenAt,
      carrierCount: carrierRows.length,
      carrierLabel: carrierRows.length === 1 ? carrierRows[0].carrierLabel : `${carrierRows.length} carriers`,
      openOrders: carrierRows.flatMap((row) => row.openOrders),
      isGroup: true,
    };
  });
}

/** A grouped row's open orders ("Sell ×2 · Buy"), or a carrier's under it ("Sell, 12,450 left"). */
function renderOpenOrders(row) {
  if (row.openOrders.length === 0) return <span className="muted">—</span>;
  if (!row.isGroup || row.carrierCount === 1) {
    return row.openOrders.map((order) => `${toTitleCase(order.orderType)}${order.left > 0 ? `, ${formatNumber(order.left)} left` : ''}`).join(' · ');
  }
  return ['sell', 'buy']
    .map((orderType) => [orderType, row.openOrders.filter((order) => order.orderType === orderType).length])
    .filter(([, count]) => count > 0)
    .map(([orderType, count]) => `${toTitleCase(orderType)}${count > 1 ? ` ×${count}` : ''}`)
    .join(' · ');
}

/**
 * The carriers' trade orders and cargo in two tables, all carriers together or one chosen (the
 * cards' summary line chooses one). Kept off the cards so their heights don't change.
 * @param {{ carriers: object[], carrierId: number | null, onCarrierChange: (carrierId: number | null) => void }} props
 *   carriers: the cards' carriers, in their order
 */
export function CarrierCargoSection({ carriers, carrierId, onCarrierChange }) {
  const chosenCarriers = carrierId === null ? carriers : carriers.filter((carrier) => carrier.carrier_id === carrierId);
  const isOneCarrier = chosenCarriers.length === 1;
  // Keyed by the order's own key: one only Frontier lists can share a commodity's name with another kind.
  const orders = chosenCarriers.flatMap((carrier) => Object.entries(carrier.trade_orders ?? {})
    .map(([orderKey, order]) => ({
      ...order, carrierId: carrier.carrier_id, carrierLabel: describeCarrier(carrier), commodityKey: getOrderCommodity(orderKey), rowKey: `${carrier.carrier_id}:${orderKey}`,
    })))
    // Open orders first, then done ones; each newest first.
    .sort((first, second) => Number(isDone(first)) - Number(isDone(second)) || String(second.updatedAt ?? '').localeCompare(String(first.updatedAt ?? '')));
  const holdCarriers = chosenCarriers.filter((carrier) => carrier.hold);
  const cargo = holdCarriers.flatMap((carrier) => carrier.hold.commodities
    .map((row) => ({ ...row, carrierId: carrier.carrier_id, carrierLabel: describeCarrier(carrier), takenAt: carrier.hold.takenAt, rowKey: `${carrier.carrier_id}:${row.commodity}` })));
  const carrierColumn = { key: 'carrierLabel', label: 'Carrier' };
  const [isGroupedSetting, changeIsGrouped] = useStoredState(GROUP_CARGO_STORAGE_KEY, false, STORED_BOOLEAN);
  // Grouping only means something with several carriers' cargo.
  const canGroup = !isOneCarrier && holdCarriers.length > 1;
  const isGrouped = canGroup && isGroupedSetting;
  const asOfColumn = {
    key: 'takenAt',
    label: 'As Of',
    render: (row) => (
      <span title={row.isGroup && row.carrierCount > 1 ? `The oldest of these ${row.carrierCount} carriers' copies. ${describeCopy(row.takenAt)}` : describeCopy(row.takenAt)}>
        {formatRelativeTime(row.takenAt)}
      </span>
    ),
  };

  return (
    <Section
      id="carrier-cargo"
      title="Trade Orders & Cargo"
      actions={(
        <select value={carrierId ?? ''} onChange={(changeEvent) => onCarrierChange(changeEvent.target.value ? Number(changeEvent.target.value) : null)} aria-label="Carrier">
          <option value="">All Carriers</option>
          {carriers.map((carrier) => <option key={carrier.carrier_id} value={carrier.carrier_id}>{describeCarrier(carrier)}</option>)}
        </select>
      )}
    >
      <div className="table-toolbar">
        <div>
          <h3 id="carrier-trade-orders" className="subheading">Trade Orders</h3>
          <p className="muted small">
            <strong>"Left" column:</strong>
            {' '}
            {isOneCarrier ? describeOrdersLeft(chosenCarriers[0]) : 'how much of each order is still unfilled, as of each carrier\'s last market update. Hover over a figure for when, and where it came from.'}
          </p>
        </div>
      </div>
      <DataTable
        tableId="carriers.tradeOrders"
        pageSize={PAGE_SIZE}
        pageResetKey={carrierId}
        rowKey="rowKey"
        rows={orders}
        rowClassName={(order) => (isDone(order) ? 'carrier-order-done' : undefined)}
        emptyMessage="No open trade orders."
        columns={[
          ...(isOneCarrier ? [] : [carrierColumn]),
          { key: 'orderType', label: 'Order', render: (order) => <Badge tone={order.orderType === 'buy' ? 'info' : 'accent'}>{toTitleCase(order.orderType)}</Badge> },
          { key: 'commodity', label: 'Commodity' },
          { key: 'quantity', label: 'Quantity', align: 'right', sortValue: (order) => order.quantity ?? -1, render: (order) => (order.quantity === null
            ? <span className="muted" title={FRONTIER_ONLY_TITLE}>—</span>
            : <span title="What the order was set to">{formatNumber(order.quantity)}</span>) },
          { key: 'left', label: 'Left', align: 'right', sortValue: (order) => order.left ?? -1, render: renderOrderLeft },
          { key: 'price', label: 'Price', align: 'right', render: (order) => formatFullCredits(order.price) },
          { key: 'updatedAt', label: 'Set', render: (order) => (order.updatedAt ? formatRelativeTime(order.updatedAt) : <span className="muted" title={FRONTIER_ONLY_TITLE}>Not by you</span>) },
        ]}
      />

      <div className="table-toolbar">
        <div>
          <h3 id="carrier-cargo-hold" className="subheading">Cargo</h3>
          {holdCarriers.length > 0 && (isOneCarrier
            ? <HoldMeta hold={holdCarriers[0].hold} />
            : <p className="muted small">Choose a carrier above to refresh its cargo.</p>)}
        </div>
        {isOneCarrier && holdCarriers.length === 1 && <CarrierRefresh carrier={holdCarriers[0]} />}
        {canGroup && (
          <label className="checkbox">
            <input type="checkbox" checked={isGroupedSetting} onChange={(changeEvent) => changeIsGrouped(changeEvent.target.checked)} />
            Group by Commodity
          </label>
        )}
      </div>
      {holdCarriers.length === 0 ? (
        <div className="notice">
          {'The journal can\'t say what other players bought from or sold to a carrier, so its cargo by commodity comes from Frontier\'s API: log in to it for the carrier\'s owner (or a member of its squadron) under Settings → Frontier API.'}
        </div>
      ) : isGrouped ? (
        // Its own table settings: its columns and sort aren't the ungrouped table's.
        <DataTable
          tableId="carriers.cargoByCommodity"
          pageSize={PAGE_SIZE}
          pageResetKey={carrierId}
          rowKey="rowKey"
          rows={groupCargoByCommodity(cargo, orders)}
          getSubRows={(row) => (row.carrierCount > 1 ? row.carrierRows : null)}
          defaultSort={{ value: 'tonnes', order: 'desc' }}
          columns={[
            // A carrier's row under a commodity leaves the commodity out: it's the one above.
            { key: 'name', label: 'Commodity', render: (row) => (row.isGroup ? row.name : '') },
            { key: 'tonnes', label: 'Tonnes', align: 'right', render: (row) => formatNumber(row.tonnes) },
            { ...carrierColumn, sortValue: (row) => (row.isGroup ? row.carrierCount : null) },
            asOfColumn,
            { key: 'openOrders', label: 'Open Orders', sortValue: (row) => row.openOrders.length, render: renderOpenOrders },
          ]}
        />
      ) : (
        <DataTable
          tableId="carriers.cargo"
          pageSize={PAGE_SIZE}
          pageResetKey={carrierId}
          rowKey="rowKey"
          rows={cargo}
          columns={[
            ...(isOneCarrier ? [] : [carrierColumn, asOfColumn]),
            { key: 'name', label: 'Commodity' },
            { key: 'tonnes', label: 'Tonnes', align: 'right', render: (row) => formatNumber(row.tonnes) },
          ]}
        />
      )}
    </Section>
  );
}

/** How long Frontier serves one copy of a carrier, and how often EDJT asks for one (carrier-polling.mjs). */
const COPY_SERVED_MS = 60 * 60 * 1000;
const COPY_MARGIN_MS = 30 * 1000;

/** The hover text for a copy's time: what it is, and when the next one comes. */
const describeCopy = (takenAt) => `Frontier's copy of the carrier, made ${formatDateTime(takenAt)}. Other players' trades on your orders show in the next one: EDJT asks for one every 2 hours.`;

/** One carrier's hold under the Cargo heading: its total, the copy's age, and the moves added since. */
function HoldMeta({ hold }) {
  return (
    <p className="muted small">
      {`${formatNumber(hold.totalTonnes)} t · `}
      <span title={describeCopy(hold.takenAt)}>{`from Frontier's API, ${formatRelativeTime(hold.takenAt)}`}</span>
      {hold.movesSince > 0 && (
        <>
          {' · '}
          <span title="Your commanders' transfers and trades at the carrier since the copy, from the journal">
            {`${formatNumber(hold.movesSince)} move${hold.movesSince === 1 ? '' : 's'} of yours since`}
          </span>
        </>
      )}
    </p>
  );
}

/**
 * Asks Frontier for a new copy of the carrier now (POST /api/frontier/carriers/:id/refresh). Off
 * while the last copy is under an hour old: Frontier would only send that one back.
 */
function CarrierRefresh({ carrier }) {
  const [isBusy, setIsBusy] = useState(false);
  // What came of the last refresh, for the copy it was about: a new copy (takenAt changes) clears it.
  const [result, setResult] = useState({ message: null, copyKey: null });
  const copyKey = `${carrier.carrier_id} ${carrier.hold.takenAt}`;
  const message = result.copyKey === copyKey ? result.message : null;
  // Only an owner's /fleetcarrier copy is served for an hour; a squadron carrier's (/squadron) is live.
  const freshFromMs = carrier.hold.source === 'capi-squadron' ? -Infinity : Date.parse(carrier.hold.takenAt) + COPY_SERVED_MS + COPY_MARGIN_MS;
  const now = useNow(15 * 1000, (currentMs) => currentMs < freshFromMs);
  const isWaiting = now < freshFromMs;
  async function refresh() {
    setIsBusy(true);
    setResult({ message: null, copyKey: null });
    try {
      const answer = await postJson(`/api/frontier/carriers/${carrier.carrier_id}/refresh`);
      if (!answer.isRefreshed) setResult({ message: 'Frontier sent the same copy back.', copyKey });
    } catch (error) {
      setResult({ message: error.message, copyKey });
    } finally {
      setIsBusy(false);
    }
  }

  const title = isWaiting
    ? `Frontier sends the same copy for an hour after making it: a new one can be had from ${formatDateTime(new Date(freshFromMs).toISOString())}.`
    : 'Ask Frontier for a new copy of the carrier now';
  return (
    <div className="carrier-refresh">
      {message && <span className="muted small">{message}</span>}
      <button type="button" onClick={refresh} disabled={isWaiting || isBusy} title={title}>
        {isBusy ? 'Refreshing…' : isWaiting ? `Refresh in ${formatWait(freshFromMs - now)}` : 'Refresh'}
      </button>
    </div>
  );
}

/** Minutes left, rounded up ("12m"), for the Refresh button while it waits. */
const formatWait = (remainingMs) => `${Math.max(1, Math.ceil(remainingMs / 60000))}m`;

/**
 * The line under one carrier's Trade Orders heading: what "Left" is, how fresh, and where from. The
 * journal doesn't log other players trading on the orders, so it's only as new as the last market seen.
 */
function describeOrdersLeft(carrier) {
  if (!carrier.market_seen_at) {
    return 'how much of each order is still unfilled. It shows once you open this carrier\'s market while docked there, or dock there with Frontier\'s API on (Settings).';
  }
  const source = ORDERS_LEFT_SOURCES[carrier.market_seen_source] ?? ORDERS_LEFT_SOURCES.market;
  return `how much of each order is still unfilled, as of ${formatRelativeTime(carrier.market_seen_at)} (from ${source}).`;
}

/** What's left on an order at the last snapshot: a dash before one, and "sold out" or "filled" when nothing is. */
function renderOrderLeft(order) {
  if (order.left === null) return <span className="muted" title="Set after the last market visit">—</span>;
  const asOf = `As of ${formatDateTime(order.leftAt)}, from ${ORDERS_LEFT_SOURCES[order.leftSource] ?? ORDERS_LEFT_SOURCES.market}.`;
  if (order.left === 0) {
    const note = order.orderType === 'sell' ? ' The game keeps a sold-out sell order open until it\'s cancelled.' : '';
    return <span title={`${asOf}${note}`}>{order.orderType === 'sell' ? 'Sold Out' : 'Filled'}</span>;
  }
  return <span title={asOf}>{formatNumber(order.left)}</span>;
}

/**
 * The card's one line for its orders and cargo ("2 Trade Orders (1 done) · Cargo 11,846 t"), which
 * shows them in the section. Nothing when it has neither.
 */
export function CarrierCargoSummary({ carrier, onShow }) {
  const tradeOrders = Object.values(carrier.trade_orders ?? {});
  if (tradeOrders.length === 0 && !carrier.hold) return null;
  const doneCount = tradeOrders.filter(isDone).length;
  const parts = [
    tradeOrders.length > 0 && `${tradeOrders.length} Trade Order${tradeOrders.length === 1 ? '' : 's'}${doneCount > 0 ? ` (${doneCount} done)` : ''}`,
    carrier.hold && `Cargo ${formatNumber(carrier.hold.totalTonnes)} t`,
  ].filter(Boolean);
  return (
    <>
      <div className="carrier-card-spacer" />
      <button type="button" className="carrier-cargo-summary" onClick={() => onShow(carrier.carrier_id)} title="Show this carrier's trade orders and cargo">
        <span>{parts.join(' · ')}</span>
        <span className="carrier-cargo-summary-more" aria-hidden="true">Show ↓</span>
      </button>
    </>
  );
}
