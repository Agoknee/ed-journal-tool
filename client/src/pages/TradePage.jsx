import { useState } from 'react';
import ChoiceSearch from '../components/ChoiceSearch.jsx';
import CopyableSystem from '../components/CopyableSystem.jsx';
import CopyableText from '../components/CopyableText.jsx';
import DataTable from '../components/DataTable.jsx';
import FilterBar from '../components/FilterBar.jsx';
import { useListFilters, useTableState } from '../hooks/use-list-filters.js';
import { Badge, LoadingState, Section, StatCard, StatGrid } from '../components/ui.jsx';
import { useApi } from '../hooks/use-api.js';
import { formatCredits, formatDateTime, formatFullCredits, formatNumber } from '../format.js';

export default function TradePage({ commanderFilter }) {
  const { filters, updateFilter, queryParams } = useListFilters();
  const [tradeType, setTradeType] = useState('');
  const [commodity, setCommodity] = useState('');
  const [isCarriersOnly, setIsCarriersOnly] = useState(false);
  const [isSmuggledOnly, setIsSmuggledOnly] = useState(false);

  const filterParams = { commander: commanderFilter, ...queryParams, type: tradeType, commodity, carriersOnly: isCarriersOnly, smuggledOnly: isSmuggledOnly };
  const tableState = useTableState({ tableId: 'trade.trades', defaultSort: 'timestamp', resetKey: JSON.stringify(filterParams) });

  const commodityListRequest = useApi('/api/stats/commodities/list');
  const totalsRequest = useApi('/api/stats/commodities/totals', filterParams);
  const tradesRequest = useApi('/api/stats/commodities/trades', { ...filterParams, ...tableState.queryParams });

  return (
    <>
      <Section title="Filters">
        <FilterBar filters={filters} updateFilter={updateFilter} searchPlaceholder="Search carrier, station or commodity…">
          <select value={tradeType} onChange={(changeEvent) => setTradeType(changeEvent.target.value)}>
            <option value="">Purchases &amp; Sales</option>
            <option value="buy">Purchases Only</option>
            <option value="sell">Sales Only</option>
          </select>
          <ChoiceSearch
            label="All Commodities"
            value={commodity}
            choices={(commodityListRequest.data?.commodities ?? []).map((commodityOption) => ({
              value: commodityOption.commodity, label: commodityOption.commodity_name, count: commodityOption.trade_count,
            }))}
            onChange={setCommodity}
          />
          <label className="checkbox">
            <input type="checkbox" checked={isCarriersOnly} onChange={(changeEvent) => setIsCarriersOnly(changeEvent.target.checked)} />
            Carriers Only
          </label>
          <label className="checkbox" title="Sales to a black market, or of illegal or stolen goods">
            <input type="checkbox" checked={isSmuggledOnly} onChange={(changeEvent) => setIsSmuggledOnly(changeEvent.target.checked)} />
            Smuggled Only
          </label>
        </FilterBar>
      </Section>

      <LoadingState requestState={totalsRequest}>
        {({ combined, perCommander, byCommodity, byMarket }) => (
          <>
            <Section title="Totals">
              <StatGrid>
                <StatCard label="Purchases" value={formatNumber(combined.purchase_count)} detail={`${formatNumber(combined.units_bought)} t`} />
                <StatCard label="Spent" value={formatCredits(combined.total_spent)} />
                <StatCard label="Sales" value={formatNumber(combined.sale_count)} detail={`${formatNumber(combined.units_sold)} t`} />
                <StatCard label="Earned" value={formatCredits(combined.total_earned)} />
                <StatCard label="Profit" value={formatCredits(combined.total_profit)} tone="accent" detail="Sale price minus average price paid" />
                {/* Only for commanders who smuggle, so the rest don't get a row of zeros. */}
                {combined.smuggled_sale_count > 0 && (
                  <>
                    <StatCard label="Smuggled sales" value={formatNumber(combined.smuggled_sale_count)} detail={describeSmuggledUnits(combined)} />
                    <StatCard label="Smuggling profit" value={formatCredits(combined.smuggled_profit)} detail={`${formatCredits(combined.smuggled_earned)} earned`} />
                  </>
                )}
              </StatGrid>
              {commanderFilter === 'all' && perCommander.length > 1 && (
                <DataTable tableId="trade.byCommander" rowKey="commander_id" rows={perCommander} columns={[
                  { key: 'commander_name', label: 'Commander', render: (row) => `CMDR ${row.commander_name}` },
                  ...totalsColumns,
                ]} />
              )}
            </Section>
            <div className="two-column">
              <Section id="trade-commodities" title="By Commodity">
                <DataTable tableId="trade.byCommodity" rowKey="commodity" rows={byCommodity} columns={[{ key: 'commodity_name', label: 'Commodity' }, ...totalsColumns]} />
              </Section>
              <Section id="trade-markets" title="By Market / Carrier" description="Top 100 by volume">
                <DataTable tableId="trade.byMarket" rowKey="market_id" rows={byMarket} columns={[
                  { key: 'market_name', label: 'Market', render: (row) => <>{row.market_name ?? `Market #${row.market_id}`} {row.is_carrier === 1 && <Badge tone="info">Carrier</Badge>}</> },
                  ...totalsColumns,
                ]} />
              </Section>
            </div>
          </>
        )}
      </LoadingState>

      <Section id="trade-history" title="Trade History">
        <DataTable
          tableId="trade.trades"
          isLoading={tradesRequest.isLoading}
          rows={tradesRequest.data?.rows ?? []}
          sorting={tableState.sorting}
          pagination={tradesRequest.data && { ...tradesRequest.data, onOffsetChange: tableState.onOffsetChange }}
          columns={[
            { key: 'timestamp', label: 'Time', sortKey: 'timestamp', render: (trade) => formatDateTime(trade.timestamp) },
            { key: 'commander_name', label: 'Commander' },
            {
              key: 'trade_type', label: 'Type', render: (trade) => (
                <>
                  <Badge tone={trade.trade_type === 'buy' ? 'info' : 'accent'}>{trade.trade_type}</Badge>
                  {trade.is_black_market === 1 && <> <Badge tone="warning">Black market</Badge></>}
                  {trade.is_illegal === 1 && <> <Badge tone="danger">Illegal</Badge></>}
                  {trade.is_stolen === 1 && <> <Badge tone="danger">Stolen</Badge></>}
                </>
              ),
            },
            { key: 'commodity_name', label: 'Commodity', sortKey: 'commodity' },
            { key: 'quantity', label: 'Qty', align: 'right', sortKey: 'quantity' },
            { key: 'unit_price', label: 'Unit price', align: 'right', render: (trade) => formatFullCredits(trade.unit_price) },
            { key: 'total_value', label: 'Total', align: 'right', sortKey: 'value', render: (trade) => formatCredits(trade.total_value) },
            { key: 'profit', label: 'Profit', align: 'right', sortKey: 'profit', render: (trade) => (trade.profit === null ? '—' : formatCredits(trade.profit)) },
            { key: 'market_name', label: 'Market', sortKey: 'market', render: (trade) => <>{trade.market_name ? <CopyableText copyText={trade.market_name}>{trade.market_name}</CopyableText> : `#${trade.market_id}`} {trade.is_carrier === 1 && <Badge tone="info">FC</Badge>}</> },
            { key: 'star_system', label: 'System', render: (row) => <CopyableSystem starSystem={row.star_system} /> },
          ]}
        />
      </Section>
    </>
  );
}

/** "1,320 t (1,320 t illegal)"; illegal and stolen can overlap, and either can be sold to a black market. */
function describeSmuggledUnits(totals) {
  const kinds = [
    totals.illegal_units_sold > 0 && `${formatNumber(totals.illegal_units_sold)} t illegal`,
    totals.stolen_units_sold > 0 && `${formatNumber(totals.stolen_units_sold)} t stolen`,
  ].filter(Boolean);
  return `${formatNumber(totals.smuggled_units)} t${kinds.length > 0 ? ` (${kinds.join(', ')})` : ''}`;
}

const totalsColumns = [
  { key: 'units_bought', label: 'Bought (t)', align: 'right', render: (row) => formatNumber(row.units_bought) },
  { key: 'total_spent', label: 'Spent', align: 'right', render: (row) => formatCredits(row.total_spent) },
  { key: 'units_sold', label: 'Sold (t)', align: 'right', render: (row) => formatNumber(row.units_sold) },
  { key: 'total_earned', label: 'Earned', align: 'right', render: (row) => formatCredits(row.total_earned) },
  { key: 'total_profit', label: 'Profit', align: 'right', render: (row) => formatCredits(row.total_profit) },
];
