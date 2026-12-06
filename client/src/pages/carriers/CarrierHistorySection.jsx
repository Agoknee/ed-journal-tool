import CopyableText from '../../components/CopyableText.jsx';
import DataTable from '../../components/DataTable.jsx';
import FilterBar from '../../components/FilterBar.jsx';
import { Badge, Section } from '../../components/ui.jsx';
import { formatCredits, formatDateTime, formatFullCredits, formatNumber, formatSystemName } from '../../format.js';
import { useApi } from '../../hooks/use-api.js';
import { useListFilters, useTableState } from '../../hooks/use-list-filters.js';

export function CarrierHistorySection({ commanderFilter }) {
  const { filters, updateFilter, queryParams } = useListFilters();
  const filterParams = { commander: commanderFilter, ...queryParams };
  const jumpTableState = useTableState({ tableId: 'carriers.jumps', defaultSort: 'timestamp', pageSize: 25, resetKey: JSON.stringify(filterParams) });
  const transactionTableState = useTableState({ tableId: 'carriers.bankTransfers', defaultSort: 'timestamp', pageSize: 25, resetKey: JSON.stringify(filterParams) });
  const orderTableState = useTableState({ tableId: 'carriers.orderHistory', defaultSort: 'timestamp', pageSize: 25, resetKey: JSON.stringify(filterParams) });

  const jumpsRequest = useApi('/api/stats/carriers/jumps', { ...filterParams, ...jumpTableState.queryParams });
  const transactionsRequest = useApi('/api/stats/carriers/transactions', { ...filterParams, ...transactionTableState.queryParams });
  const ordersRequest = useApi('/api/stats/carriers/orders', { ...filterParams, ...orderTableState.queryParams });

  return (
    <Section title="Carrier History">
      <FilterBar filters={filters} updateFilter={updateFilter} searchPlaceholder="Search carrier, system or commodity…" />
      <h3 id="carrier-jump-history" className="subheading">Jumps</h3>
      <DataTable
        tableId="carriers.jumps"
        isLoading={jumpsRequest.isLoading}
        rows={jumpsRequest.data?.rows ?? []}
        sorting={jumpTableState.sorting}
        pagination={jumpsRequest.data && { ...jumpsRequest.data, onOffsetChange: jumpTableState.onOffsetChange }}
        columns={[
          { key: 'timestamp', label: 'Time', sortKey: 'timestamp', render: (jump) => formatDateTime(jump.timestamp) },
          { key: 'carrier_name', label: 'Carrier', render: (jump) => `${jump.carrier_name ?? '—'} (${jump.callsign ?? '?'})` },
          { key: 'jump_event', label: 'Event', render: (jump) => <Badge tone={{ requested: 'info', cancelled: 'warning', arrived: 'live' }[jump.jump_event]}>{jump.jump_event}</Badge> },
          { key: 'star_system', label: 'System', render: renderJumpSystem },
          { key: 'departure_time', label: 'Departure', render: (jump) => formatDateTime(jump.departure_time) },
          { key: 'commander_name', label: 'By' },
        ]}
      />
      <h3 id="carrier-bank-history" className="subheading">Bank transfers</h3>
      <DataTable
        tableId="carriers.bankTransfers"
        isLoading={transactionsRequest.isLoading}
        rows={transactionsRequest.data?.rows ?? []}
        sorting={transactionTableState.sorting}
        pagination={transactionsRequest.data && { ...transactionsRequest.data, onOffsetChange: transactionTableState.onOffsetChange }}
        columns={[
          { key: 'timestamp', label: 'Time', sortKey: 'timestamp', render: (transaction) => formatDateTime(transaction.timestamp) },
          { key: 'carrier_name', label: 'Carrier', render: (transaction) => `${transaction.carrier_name ?? '—'} (${transaction.callsign ?? '?'})` },
          { key: 'transaction_type', label: 'Type', render: (transaction) => <Badge tone={transaction.transaction_type === 'deposit' ? 'live' : 'warning'}>{transaction.transaction_type}</Badge> },
          { key: 'amount', label: 'Amount', align: 'right', sortKey: 'amount', render: (transaction) => formatFullCredits(transaction.amount) },
          { key: 'carrier_balance', label: 'Carrier balance', align: 'right', render: (transaction) => formatCredits(transaction.carrier_balance) },
          { key: 'commander_name', label: 'Commander' },
        ]}
      />
      <h3 id="carrier-order-history" className="subheading">Trade orders</h3>
      <DataTable
        tableId="carriers.orderHistory"
        isLoading={ordersRequest.isLoading}
        rows={ordersRequest.data?.rows ?? []}
        sorting={orderTableState.sorting}
        pagination={ordersRequest.data && { ...ordersRequest.data, onOffsetChange: orderTableState.onOffsetChange }}
        emptyMessage="No trade orders."
        columns={[
          { key: 'timestamp', label: 'Time', sortKey: 'timestamp', render: (order) => formatDateTime(order.timestamp) },
          { key: 'carrier_name', label: 'Carrier', render: (order) => `${order.carrier_name ?? '—'} (${order.callsign ?? '?'})` },
          { key: 'action', label: 'Event', render: (order) => <Badge tone={ORDER_ACTION_TONES[order.action]}>{order.action}</Badge> },
          { key: 'order_type', label: 'Order', render: (order) => (order.order_type ? <Badge tone={order.order_type === 'buy' ? 'info' : 'accent'}>{order.order_type}</Badge> : '—') },
          { key: 'commodity_name', label: 'Commodity', sortKey: 'commodity', render: (order) => <>{order.commodity_name ?? '—'}{order.is_black_market ? <span className="muted"> (black market)</span> : null}</> },
          { key: 'quantity', label: 'Quantity', align: 'right', sortKey: 'quantity', render: (order) => renderOrderChange(order, 'quantity', formatNumber) },
          { key: 'price', label: 'Price', align: 'right', sortKey: 'price', render: (order) => renderOrderChange(order, 'price', formatFullCredits) },
          { key: 'commander_name', label: 'By' },
        ]}
      />
    </Section>
  );
}

const ORDER_ACTION_TONES = { set: 'live', changed: 'info', cancelled: 'warning' };

/**
 * Where a jump went: the body when it's known, the system otherwise. A click copies the system's
 * full name, which is what the galaxy map and route planners search for.
 */
function renderJumpSystem(jump) {
  const shownName = formatSystemName(jump.body ?? jump.star_system);
  if (!shownName) return '—';
  return jump.star_system ? <CopyableText copyText={jump.star_system}>{shownName}</CopyableText> : shownName;
}

/** A quantity or price, with what it was before for a change that altered it ("21,276 → 25,000"). */
function renderOrderChange(order, field, format) {
  const value = order[field];
  if (value === null) return '—';
  const previous = order[`previous_${field}`];
  if (order.action !== 'changed' || previous === null || previous === value) return format(value);
  return <><span className="muted">{format(previous)} → </span>{format(value)}</>;
}
