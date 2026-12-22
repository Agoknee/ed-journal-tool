import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLiveUpdates } from '../hooks/live-updates-context.js';
import { readTableSettings, SETTINGS_CHANGE_EVENT, updateTableSettings } from '../hooks/table-settings.js';
import TableSettingsDialog from './TableSettingsDialog.jsx';

/**
 * Table with optional sorting and pagination, and a settings gear (columns, order, sort, page size).
 *
 * tableId: names the table for remembering its settings; tables sharing an id share settings
 * columns: [{ key, label, render?(row), sortKey?, sortValue?(row), align?, wrap?, shrink?, isHiddenByDefault?, className? }]
 *   isHiddenByDefault leaves the column out until it's switched on in the table's settings.
 *   wrap lets long text wrap instead of widening the table; shrink keeps the column at its content
 *   width instead of sharing the table's spare width. sortKey sorts on the server (with `sorting`);
 *   without `sorting`, rows are sorted here by sortValue(row), or by row[key] when that's a plain value.
 * rowClassName?(row): extra class names for a row
 * getSubRows?(row): rows shown under a row once it's opened (clicking it, or its ▸), in the same
 *   columns. Only the rows themselves are sorted and paged; their sub-rows stay in the order given.
 *   Rows with none (null or empty) don't open.
 * Server-side: pagination: { total, limit, offset, onOffsetChange }, sorting from useTableState
 * Client-side: pageSize pages the rows here; pageResetKey returns to the first page when it changes;
 *   defaultSort ({ value: column key, order }) applies until a sort is chosen
 *
 * Paging doesn't move the columns (the browser sizes them to the rows it's showing):
 * - Paged here, the other pages' rows stay in the table, collapsed: still counted when sizing
 *   columns, so the widths suit every page (up to MAX_COLLAPSED_ROWS rows).
 * - Paged by the server, only one page is ever here, so each column's content width is measured
 *   after each page and kept as its minimum: columns widen for a page with longer values but don't
 *   narrow again, until the columns, sort or page size change. Wrapping columns aren't measured:
 *   they take the spare width and wrap within it.
 */
export default function DataTable({
  tableId,
  columns,
  rows,
  rowKey = 'id',
  rowClassName,
  getSubRows,
  pagination,
  sorting,
  pageSize: defaultPageSize,
  pageResetKey,
  defaultSort,
  onRowClick,
  emptyMessage = 'No rows.',
  isLoading,
}) {
  const { isUnreachable } = useLiveUpdates();
  const [settings, setSettings] = useState(() => readTableSettings(tableId));
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [clientPage, setClientPage] = useState({ offset: 0, resetKey: pageResetKey });
  if (clientPage.resetKey !== pageResetKey) setClientPage({ offset: 0, resetKey: pageResetKey });
  // Opened rows (getSubRows), by row key: they stay open across live refreshes, which bring new row objects.
  const [openRowKeys, setOpenRowKeys] = useState(() => new Set());
  const toggleRow = (key) => setOpenRowKeys((currentKeys) => {
    const nextKeys = new Set(currentKeys);
    if (!nextKeys.delete(key)) nextKeys.add(key);
    return nextKeys;
  });

  useEffect(() => {
    const handleSettingsChange = (changeEvent) => {
      if (changeEvent.detail.tableId === tableId) setSettings(readTableSettings(tableId));
    };
    window.addEventListener(SETTINGS_CHANGE_EVENT, handleSettingsChange);
    return () => window.removeEventListener(SETTINGS_CHANGE_EVENT, handleSettingsChange);
  }, [tableId]);

  const changeSettings = (changes) => {
    setSettings((currentSettings) => ({ ...currentSettings, ...changes }));
    updateTableSettings(tableId, changes);
  };

  // Columns: saved order and visibility applied over the page's definition. Columns hidden by default
  // are remembered when switched on (shownColumns) rather than the other way round, so one added to a
  // table later starts hidden even for tables whose columns have already been changed.
  const hiddenColumnKeys = new Set(settings.hiddenColumns ?? []);
  const shownColumnKeys = new Set(settings.shownColumns ?? []);
  const isColumnHidden = (column) => (column.isHiddenByDefault ? !shownColumnKeys.has(column.key) : hiddenColumnKeys.has(column.key));
  const orderedColumns = applyColumnOrder(columns, settings.columnOrder);
  let visibleColumns = orderedColumns.filter((column) => !isColumnHidden(column));
  if (visibleColumns.length === 0) visibleColumns = orderedColumns;

  // Sorting: by the server when the page passes `sorting`, otherwise here.
  const isServerSorted = Boolean(sorting);
  const clientSortableKeys = new Set(isServerSorted ? [] : columns
    .filter((column) => column.sortValue || rows.some((row) => isPlainValue(row[column.key])))
    .map((column) => column.key));
  const getColumnSortKey = (column) => (isServerSorted ? column.sortKey : clientSortableKeys.has(column.key) && column.key);
  const requestedSort = settings.sort ?? defaultSort;
  const clientSort = !isServerSorted && clientSortableKeys.has(requestedSort?.value) ? requestedSort : null;
  const currentSort = isServerSorted ? { value: sorting.sort, order: sorting.order } : clientSort;

  let displayedRows = rows;
  if (clientSort) {
    const sortColumn = columns.find((column) => column.key === clientSort.value);
    displayedRows = sortRows(rows, (row) => (sortColumn.sortValue ? sortColumn.sortValue(row) : row[sortColumn.key]), clientSort.order);
  }

  // Client-side paging, after sorting so pages follow the chosen order. The other pages' rows are
  // rendered collapsed (see above), unless there are too many of them.
  const clientPageSize = defaultPageSize ? settings.pageSize ?? defaultPageSize : null;
  let clientPagination = null;
  let collapsedRowCountBefore = 0;
  let collapsedRowCountAfter = 0;
  if (clientPageSize) {
    const lastPageOffset = Math.max(0, Math.ceil(displayedRows.length / clientPageSize) - 1) * clientPageSize;
    const offset = Math.min(clientPage.offset, lastPageOffset);
    clientPagination = {
      total: displayedRows.length,
      limit: clientPageSize,
      offset,
      onOffsetChange: (nextOffset) => setClientPage((currentPage) => ({ ...currentPage, offset: nextOffset })),
    };
    if (displayedRows.length <= MAX_COLLAPSED_ROWS) {
      collapsedRowCountBefore = offset;
      collapsedRowCountAfter = Math.max(0, displayedRows.length - offset - clientPageSize);
    } else {
      displayedRows = displayedRows.slice(offset, offset + clientPageSize);
    }
  }
  const pageRowCount = displayedRows.length - collapsedRowCountBefore - collapsedRowCountAfter;
  const isRowOnPage = (rowIndex) => rowIndex >= collapsedRowCountBefore && rowIndex < displayedRows.length - collapsedRowCountAfter;

  const changeSort = (nextSort) => {
    if (isServerSorted) {
      sorting.onSortSet(nextSort.value, nextSort.order);
      return;
    }
    changeSettings({ sort: nextSort ?? undefined });
    setClientPage((currentPage) => ({ ...currentPage, offset: 0 }));
  };

  const handleHeaderSortClick = (column) => {
    if (isServerSorted) {
      sorting.onSortChange(column.sortKey);
      return;
    }
    if (currentSort?.value === column.key) {
      changeSort({ value: column.key, order: currentSort.order === 'asc' ? 'desc' : 'asc' });
    } else {
      // Text starts A to Z; numbers and dates start with the largest/latest.
      const firstValue = rows.map((row) => (column.sortValue ? column.sortValue(row) : row[column.key])).find(isPlainValue);
      changeSort({ value: column.key, order: typeof firstValue === 'string' && !isTimestamp(firstValue) ? 'asc' : 'desc' });
    }
  };

  const resetSettings = () => {
    changeSettings({ hiddenColumns: undefined, shownColumns: undefined, columnOrder: undefined, sort: undefined, pageSize: undefined });
    sorting?.onReset?.();
    setClientPage((currentPage) => ({ ...currentPage, offset: 0 }));
  };

  const moveColumn = (columnKey, direction) => {
    const columnKeys = orderedColumns.map((column) => column.key);
    const fromIndex = columnKeys.indexOf(columnKey);
    const toIndex = fromIndex + direction;
    if (toIndex < 0 || toIndex >= columnKeys.length) return;
    [columnKeys[fromIndex], columnKeys[toIndex]] = [columnKeys[toIndex], columnKeys[fromIndex]];
    changeSettings({ columnOrder: columnKeys });
  };

  const toggleColumn = (columnKey) => {
    if (columns.find((column) => column.key === columnKey)?.isHiddenByDefault) {
      const nextShown = shownColumnKeys.has(columnKey)
        ? [...shownColumnKeys].filter((shownKey) => shownKey !== columnKey)
        : [...shownColumnKeys, columnKey];
      changeSettings({ shownColumns: nextShown.length > 0 ? nextShown : undefined });
      return;
    }
    const nextHidden = hiddenColumnKeys.has(columnKey)
      ? [...hiddenColumnKeys].filter((hiddenKey) => hiddenKey !== columnKey)
      : [...hiddenColumnKeys, columnKey];
    changeSettings({ hiddenColumns: nextHidden.length > 0 ? nextHidden : undefined });
  };

  const sortOptions = orderedColumns
    .filter((column) => getColumnSortKey(column))
    .map((column) => ({ value: getColumnSortKey(column), label: getColumnLabel(column) }));
  const activePagination = pagination ?? clientPagination;

  // Paged by the server: the widest content seen in each column so far, kept as its minimum width.
  const tableRef = useRef(null);
  const isServerPaged = Boolean(pagination);
  const columnWidthsKey = [visibleColumns.map((column) => column.key).join(','), currentSort?.value, currentSort?.order, activePagination?.limit, pageResetKey].join('|');
  const [columnMinWidths, setColumnMinWidths] = useState({ key: columnWidthsKey, widths: {} });
  if (columnMinWidths.key !== columnWidthsKey) setColumnMinWidths({ key: columnWidthsKey, widths: {} });
  useLayoutEffect(() => {
    const table = tableRef.current;
    if (!isServerPaged || !table || rows.length === 0) return;
    const measuredWidths = measureColumnContentWidths(table);
    const grownWidths = Object.entries(measuredWidths).filter(([columnKey, width]) => width > (columnMinWidths.widths[columnKey] ?? 0) + 0.5);
    if (grownWidths.length > 0) {
      setColumnMinWidths((current) => ({ ...current, widths: { ...current.widths, ...Object.fromEntries(grownWidths) } }));
    }
    // Measured again when another page (or a refresh of this one) is shown, or the minimums change
    // (they're reset when the visible columns change); not on every render, since measuring lays the
    // table out twice. That's why it reads the columns from the header rather than taking
    // visibleColumns, which is a new array each render.
  }, [isServerPaged, rows, activePagination?.offset, columnMinWidths]);
  // Wrapping columns take the spare width, so it isn't shared out by each page's text lengths (which
  // would move the other columns); the others keep to their minimums.
  const wrapColumnCount = visibleColumns.filter((column) => column.wrap).length;
  const hasMinWidths = Object.keys(columnMinWidths.widths).length > 0;
  const getHeaderStyle = (column) => {
    if (!isServerPaged || !hasMinWidths) return undefined;
    if (column.wrap) return { width: `${100 / wrapColumnCount}%` };
    const minWidth = columnMinWidths.widths[column.key];
    return minWidth ? { minWidth: `${Math.ceil(minWidth)}px` } : undefined;
  };

  return (
    <div className={`table-wrapper ${isLoading ? 'is-loading' : ''}`}>
      <div className="table-scroll">
        <table className="data-table" ref={tableRef}>
          <thead>
            <tr>
              {visibleColumns.map((column) => {
                const columnSortKey = getColumnSortKey(column);
                // On right-aligned columns the arrow goes first, so the label lines up with the values.
                const isRightAligned = column.align === 'right';
                const sortIndicator = currentSort?.value === columnSortKey && (
                  <span className={isRightAligned ? 'sort-indicator sort-indicator-leading' : 'sort-indicator'}>{currentSort.order === 'asc' ? '▲' : '▼'}</span>
                );
                return (
                  <th key={column.key} className={getCellClassName(column)} style={getHeaderStyle(column)} data-column-key={column.key}>
                    {columnSortKey ? (
                      <button type="button" className="sort-button" onClick={() => handleHeaderSortClick(column)}>
                        {isRightAligned && sortIndicator}
                        {column.label}
                        {!isRightAligned && sortIndicator}
                      </button>
                    ) : column.label}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {pageRowCount === 0 && (
              <tr>
                <td colSpan={visibleColumns.length} className="empty-cell">
                  {/* An empty table while EDJT can't be reached most likely just hasn't loaded ("No missions yet" would mislead). */}
                  {isUnreachable ? 'Not loaded yet. It loads once EDJT is back.' : emptyMessage}
                </td>
              </tr>
            )}
            {displayedRows.flatMap((row, rowIndex) => {
              const key = row[rowKey] ?? rowIndex;
              const subRows = getSubRows?.(row) ?? [];
              const canOpen = subRows.length > 0;
              const isOpen = canOpen && openRowKeys.has(key) && isRowOnPage(rowIndex);
              // The last row on the page has no bottom border (the table's own border is below it): an
              // opened row's last sub-row, if it's open.
              const isLastOnPage = rowIndex === displayedRows.length - collapsedRowCountAfter - 1;
              const handleClick = onRowClick ? () => onRowClick(row) : canOpen ? () => toggleRow(key) : undefined;
              const renderCells = (cellRow, isSubRow) => visibleColumns.map((column, columnIndex) => (
                <td key={column.key} className={getCellClassName(column)}>
                  {columnIndex === 0 && canOpen && !isSubRow && (
                    <button
                      type="button"
                      className="row-toggle"
                      aria-expanded={isOpen}
                      aria-label={isOpen ? 'Close row' : 'Open row'}
                      onClick={(clickEvent) => { clickEvent.stopPropagation(); toggleRow(key); }}
                    >
                      {isOpen ? '▾' : '▸'}
                    </button>
                  )}
                  {columnIndex === 0 && isSubRow && <span className="row-toggle-spacer" aria-hidden="true" />}
                  {/* Rows that don't open line up with those that do. */}
                  {columnIndex === 0 && getSubRows && !canOpen && !isSubRow && <span className="row-toggle-placeholder" aria-hidden="true" />}
                  {column.render ? column.render(cellRow) : formatCellValue(cellRow[column.key])}
                </td>
              ));
              const rowElement = (
                <tr
                  key={key}
                  className={[
                    (onRowClick || canOpen) && 'clickable-row',
                    rowClassName?.(row),
                    isOpen && 'open-row',
                    !isRowOnPage(rowIndex) && 'collapsed-row',
                    isLastOnPage && !isOpen && 'last-page-row',
                  ].filter(Boolean).join(' ') || undefined}
                  aria-hidden={isRowOnPage(rowIndex) ? undefined : true}
                  onClick={handleClick}
                >
                  {renderCells(row, false)}
                </tr>
              );
              if (!isOpen) return [rowElement];
              return [rowElement, ...subRows.map((subRow, subRowIndex) => (
                <tr
                  key={`${key}:${subRow[rowKey] ?? subRowIndex}`}
                  className={['sub-row', rowClassName?.(subRow), isLastOnPage && subRowIndex === subRows.length - 1 && 'last-page-row'].filter(Boolean).join(' ')}
                >
                  {renderCells(subRow, true)}
                </tr>
              ))];
            })}
          </tbody>
        </table>
      </div>
      {/* Sits over the end of the header row rather than in a column of its own, so it doesn't change column widths. */}
      <button type="button" className="table-settings-button" aria-label="Table settings" title="Table settings" onClick={() => setIsSettingsOpen(true)}>
        <GearIcon />
      </button>
      {activePagination && <Pagination {...activePagination} />}

      <TableSettingsDialog
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        columns={orderedColumns.map((column) => ({
          key: column.key,
          label: getColumnLabel(column),
          isVisible: visibleColumns.includes(column),
        }))}
        onToggleColumn={toggleColumn}
        onMoveColumn={moveColumn}
        sortOptions={sortOptions}
        sort={currentSort}
        allowDefaultSort={!isServerSorted}
        onSortChange={changeSort}
        pageSize={isServerSorted ? sorting.pageSize ?? null : clientPageSize}
        onPageSizeChange={(nextPageSize) => {
          if (isServerSorted) {
            sorting.onPageSizeChange(nextPageSize);
            return;
          }
          changeSettings({ pageSize: nextPageSize });
          setClientPage((currentPage) => ({ ...currentPage, offset: 0 }));
        }}
        onReset={resetSettings}
      />
    </div>
  );
}

/**
 * Puts the columns in the saved order. Columns the saved order doesn't know about (added since)
 * keep their place after the column that precedes them in the page's definition.
 */
function applyColumnOrder(columns, columnOrder) {
  if (!columnOrder?.length) return columns;
  const columnsByKey = new Map(columns.map((column) => [column.key, column]));
  const orderedColumns = columnOrder.filter((columnKey) => columnsByKey.has(columnKey)).map((columnKey) => columnsByKey.get(columnKey));
  columns.forEach((column, index) => {
    if (orderedColumns.includes(column)) return;
    const previousColumn = columns[index - 1];
    const insertAt = previousColumn ? orderedColumns.indexOf(previousColumn) + 1 : 0;
    orderedColumns.splice(insertAt, 0, column);
  });
  return orderedColumns;
}

/** Sorts a copy of the rows; empty values always go last. Text compares naturally ("N2" before "N10"). */
function sortRows(rows, getValue, order) {
  const direction = order === 'asc' ? 1 : -1;
  return rows
    .map((row, index) => ({ row, index, value: getValue(row) }))
    .sort((first, second) => {
      const isFirstEmpty = first.value === null || first.value === undefined || first.value === '';
      const isSecondEmpty = second.value === null || second.value === undefined || second.value === '';
      if (isFirstEmpty || isSecondEmpty) return isFirstEmpty - isSecondEmpty || first.index - second.index;
      const comparison = typeof first.value === 'string' || typeof second.value === 'string'
        ? String(first.value).localeCompare(String(second.value), undefined, { numeric: true, sensitivity: 'base' })
        : Number(first.value) - Number(second.value);
      return comparison * direction || first.index - second.index;
    })
    .map(({ row }) => row);
}

function isPlainValue(value) {
  return value !== null && value !== undefined && value !== '' && ['string', 'number', 'boolean'].includes(typeof value);
}

function isTimestamp(value) {
  return /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value);
}

function getColumnLabel(column) {
  return typeof column.label === 'string' && column.label ? column.label : column.key;
}

function GearIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
}

function Pagination({ total, limit, offset, onOffsetChange }) {
  if (!total) return null;
  const pageNumber = Math.floor(offset / limit) + 1;
  const pageCount = Math.max(1, Math.ceil(total / limit));
  return (
    <div className="pagination">
      <span>{Number(total).toLocaleString()} rows</span>
      <div className="pagination-buttons">
        <button type="button" disabled={offset === 0} onClick={() => onOffsetChange(0)}>«</button>
        <button type="button" disabled={offset === 0} onClick={() => onOffsetChange(Math.max(0, offset - limit))}>‹</button>
        <span>Page {pageNumber} of {pageCount}</span>
        <button type="button" disabled={pageNumber >= pageCount} onClick={() => onOffsetChange(offset + limit)}>›</button>
        <button type="button" disabled={pageNumber >= pageCount} onClick={() => onOffsetChange((pageCount - 1) * limit)}>»</button>
      </div>
    </div>
  );
}

/** Rows rendered collapsed at most, for client-side paging; more and only the page is rendered. */
const MAX_COLLAPSED_ROWS = 1000;

/**
 * Each column's content width (its widest cell, unwrapped), by column key, leaving out wrapping
 * columns, as a min-width for its header cell (so with its padding when the cell is border-box).
 * Measured with the table briefly at its content width, so the table's spare width isn't counted;
 * it's put back before the page is painted.
 */
function measureColumnContentWidths(table) {
  const headerCells = [...(table.tHead?.rows[0]?.cells ?? [])];
  const previousWidth = table.style.width;
  table.style.width = 'max-content';
  const widths = {};
  headerCells.forEach((cell) => {
    const columnKey = cell.dataset.columnKey;
    // Wrapping columns take the spare width instead of keeping a minimum.
    if (!columnKey || cell.classList.contains('wrap-cell')) return;
    const cellStyle = getComputedStyle(cell);
    const horizontalEdges = cellStyle.boxSizing === 'border-box' ? 0 : ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth']
      .reduce((sum, property) => sum + (Number.parseFloat(cellStyle[property]) || 0), 0);
    widths[columnKey] = cell.getBoundingClientRect().width - horizontalEdges;
  });
  table.style.width = previousWidth;
  return widths;
}

function getCellClassName(column) {
  const classNames = [column.align === 'right' && 'align-right', column.wrap && 'wrap-cell', column.shrink && 'shrink-cell', column.className].filter(Boolean);
  return classNames.length > 0 ? classNames.join(' ') : undefined;
}

function formatCellValue(value) {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'object') return JSON.stringify(value);
  if (typeof value === 'number') return value.toLocaleString();
  return String(value);
}
