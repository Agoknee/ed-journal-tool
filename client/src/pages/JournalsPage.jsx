import { useEffect, useRef, useState } from 'react';
import DataTable from '../components/DataTable.jsx';
import FilterBar from '../components/FilterBar.jsx';
import SearchInput from '../components/SearchInput.jsx';
import { useListFilters, useTableState } from '../hooks/use-list-filters.js';
import { Badge, LoadingState, Section, StatCard, StatGrid, StatGroupCard } from '../components/ui.jsx';
import { useApi } from '../hooks/use-api.js';
import { formatBytes, formatDateTime, formatNumber, formatRelativeTime } from '../format.js';
import { formatJournalJson } from '../journal-json.js';
import RawJournalLines from './journals/RawJournalLines.jsx';

const JOURNAL_TOPICS = ['journals', 'stats'];
const STATUS_TONES = { ok: 'live', pending: 'warning', corrupt: 'danger', duplicate: 'warning' };
const STATUS_LABELS = { ok: 'parsed', duplicate: 'copy' };
const NOT_PARSED_REASONS = { pending: 'waiting for commander info' };

export default function JournalsPage({ commanderFilter }) {
  const [selection, setSelection] = useState(null);
  const entriesSectionRef = useRef(null);

  // The request counter makes clicking the already-open file scroll to it again.
  const selectFile = (journalFile) => setSelection((previous) => ({ journalFile, requestCount: (previous?.requestCount ?? 0) + 1 }));

  useEffect(() => {
    if (selection) entriesSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [selection]);

  return (
    <>
      <LargeIntegersNotice />
      <JournalSummarySection commanderFilter={commanderFilter} onSelectFile={selectFile} />
      <JournalFilesSection commanderFilter={commanderFilter} onSelectFile={selectFile} />
      {selection && (
        <div ref={entriesSectionRef} className="scroll-target">
          <JournalEntriesSection journalFile={selection.journalFile} onClose={() => setSelection(null)} />
        </div>
      )}
    </>
  );
}

/**
 * Journal values too large for EDJT to read exactly, in fields it doesn't expect them in (a game
 * update adding one, say). Stored lines keep them exactly; EDJT itself needs updating, so this asks
 * for them to be reported instead of showing as a banner on every page.
 */
function LargeIntegersNotice() {
  const request = useApi('/api/journals/large-integers', {}, JOURNAL_TOPICS);
  const fields = request.data?.fields ?? [];
  if (fields.length === 0) return null;
  return (
    <div className="notice notice-warning">
      Some journal values are too large for ED Journal Tool to read exactly, so stats and reports may round them:{' '}
      {fields.map((field, index) => (
        <span key={`${field.event} ${field.field}`}>
          {index > 0 && ', '}
          <code>{field.field}</code> in <code>{field.event}</code> (first seen {formatDateTime(field.firstSeen)}, {formatNumber(field.entryCount)} {field.entryCount === 1 ? 'entry' : 'entries'})
        </span>
      ))}
      . The journals themselves are kept exactly. <a href={request.data.reportUrl} target="_blank" rel="noreferrer">Report it on GitHub</a> so a new version can handle them.
    </div>
  );
}

const EVENTS_PER_PAGE = 10;

/** "1 journal", "3,911 journals". */
function formatJournalCount(count) {
  return `${formatNumber(count)} ${count === 1 ? 'journal' : 'journals'}`;
}

/** A journal folder's short name, by its place in the list of folders ("Folder 1"); hover shows the path. */
function folderLabel(index) {
  return `Folder ${index + 1}`;
}

function JournalSummarySection({ commanderFilter, onSelectFile }) {
  const summaryRequest = useApi('/api/journals/summary', { commander: commanderFilter }, JOURNAL_TOPICS);
  return (
    <LoadingState requestState={summaryRequest}>
      {({ summary, activeFiles, topEvents, folders = [], unplacedFileCount = 0 }) => (
        <>
          <Section title="Overview">
            <StatGrid>
              {folders.length > 1 && (
                <StatGroupCard
                  label="Journal folders"
                  value={formatNumber(folders.length)}
                  rows={[
                    ...folders.map((folder, index) => ({
                      label: folderLabel(index),
                      value: formatJournalCount(folder.fileCount),
                      title: `${folder.directory}${folder.missingCount ? ` (${formatNumber(folder.missingCount)} no longer there)` : ''}`,
                    })),
                    unplacedFileCount > 0 && {
                      label: 'In no folder',
                      value: formatJournalCount(unplacedFileCount),
                      title: 'Read before folders were recorded, and not found in any of these folders; their entries are kept',
                    },
                  ]}
                />
              )}
              <StatCard label="Journal files" value={formatNumber(summary.total_files)} detail={formatBytes(summary.total_bytes)} />
              <StatCard label="Active" value={formatNumber(summary.active_files)} tone={summary.active_files > 0 ? 'live' : undefined} />
              <StatCard label="Parsed" value={formatNumber(summary.ok_files)} detail={summary.missing_files ? `${formatNumber(summary.missing_files)} no longer in the folder` : null} />
              <StatCard label="Flagged / corrupt" value={formatNumber(summary.corrupt_files)} tone={summary.corrupt_files > 0 ? 'danger' : undefined} />
              <StatCard label="Pending" value={formatNumber(summary.pending_files)} detail="Waiting for commander info" />
              {summary.duplicate_files > 0 && <StatCard label="Copies" value={formatNumber(summary.duplicate_files)} detail="Copies of journals already read; skipped" />}
              <StatCard label="Entries" value={formatNumber(summary.total_entries)} detail={summary.skipped_lines ? `${formatNumber(summary.skipped_lines)} unparseable lines skipped` : null} />
              <StatCard label="Date range" value={formatRelativeTime(summary.last_timestamp)} detail={`since ${formatDateTime(summary.first_timestamp)}`} />
            </StatGrid>
          </Section>
          <div className="two-column">
            <Section title="Active Journals" description="Journals the game is currently writing to. Click one to view its entries.">
              <DataTable
                tableId="journals.active"
                rows={activeFiles}
                onRowClick={onSelectFile}
                emptyMessage="No active journals. The game doesn't appear to be running."
                columns={[
                  { key: 'file_name', label: 'File' },
                  { key: 'commander_name', label: 'Commander', render: (file) => file.commander_name ?? <Badge tone="warning">{file.status}</Badge> },
                  { key: 'entry_count', label: 'Entries', align: 'right' },
                  { key: 'last_timestamp', label: 'Last entry', render: (file) => formatRelativeTime(file.last_timestamp) },
                ]}
              />
            </Section>
            <Section title="Most Common Events">
              <DataTable tableId="journals.events" rowKey="event" rows={topEvents} pageSize={EVENTS_PER_PAGE} pageResetKey={commanderFilter} columns={[
                { key: 'event', label: 'Event' },
                { key: 'entry_count', label: 'Entries', align: 'right' },
              ]} />
            </Section>
          </div>
        </>
      )}
    </LoadingState>
  );
}

function JournalFilesSection({ commanderFilter, onSelectFile }) {
  const { filters, updateFilter, queryParams } = useListFilters();
  const [status, setStatus] = useState('');
  const [isActiveOnly, setIsActiveOnly] = useState(false);
  const [folder, setFolder] = useState('');
  // The journal folders (shared with the overview's request); with more than one, files show theirs.
  const summaryRequest = useApi('/api/journals/summary', { commander: commanderFilter }, JOURNAL_TOPICS);
  const folders = summaryRequest.data?.folders ?? [];
  const hasFolders = folders.length > 1;
  const folderIndex = new Map(folders.map((entry, index) => [entry.directory, index]));
  const filterParams = { commander: commanderFilter, ...queryParams, status, active: isActiveOnly, folder: hasFolders ? folder : '' };
  const tableState = useTableState({ tableId: 'journals.files', defaultSort: 'file', pageSize: 25, resetKey: JSON.stringify(filterParams) });
  const filesRequest = useApi('/api/journals', { ...filterParams, ...tableState.queryParams }, JOURNAL_TOPICS);

  return (
    <Section title="Journal Files" description="Click a file to view its entries. Flagged files have no single commander and aren't parsed; copies of journals already read are skipped.">
      <FilterBar filters={filters} updateFilter={updateFilter} searchPlaceholder="Search file name, commander or reason…">
        <select value={status} onChange={(changeEvent) => setStatus(changeEvent.target.value)}>
          <option value="">All Statuses</option>
          <option value="ok">Parsed</option>
          <option value="corrupt">Flagged / Corrupt</option>
          <option value="pending">Pending</option>
          <option value="duplicate">Copies</option>
          <option value="missing">No Longer in Folder</option>
        </select>
        {hasFolders && (
          <select className="folder-filter" value={folder} onChange={(changeEvent) => setFolder(changeEvent.target.value)} aria-label="Journal folder" title={folder || undefined}>
            <option value="">All Folders</option>
            {folders.map((entry, index) => <option key={entry.directory} value={entry.directory}>{folderLabel(index)}: {entry.directory}</option>)}
          </select>
        )}
        <label className="checkbox">
          <input type="checkbox" checked={isActiveOnly} onChange={(changeEvent) => setIsActiveOnly(changeEvent.target.checked)} />
          Active Only
        </label>
      </FilterBar>
      <DataTable
        tableId="journals.files"
        isLoading={filesRequest.isLoading}
        rows={filesRequest.data?.rows ?? []}
        sorting={tableState.sorting}
        pagination={filesRequest.data && { ...filesRequest.data, onOffsetChange: tableState.onOffsetChange }}
        onRowClick={onSelectFile}
        columns={[
          {
            key: 'file_name',
            label: 'File',
            sortKey: 'file',
            render: (file) => (
              <>
                {file.file_name} {file.is_active === 1 && <Badge tone="live">Active</Badge>}
                {file.is_missing === 1 && <Badge title="No longer in the journal folder; its entries are kept">Removed</Badge>}
              </>
            ),
          },
          ...(hasFolders ? [{
            key: 'directory',
            label: 'Folder',
            render: (file) => (folderIndex.has(file.directory)
              ? <span title={file.directory}>{folderLabel(folderIndex.get(file.directory))}</span>
              : <span className="muted" title={file.directory || 'Read before folders were recorded, and not found in any of the journal folders'}>{file.directory ? 'Other' : 'None'}</span>),
          }] : []),
          { key: 'status', label: 'Status', render: (file) => <Badge tone={STATUS_TONES[file.status]} title={file.status_reason ?? ''}>{STATUS_LABELS[file.status] ?? file.status}</Badge> },
          { key: 'commander_name', label: 'Commander', render: (file) => file.commander_name ?? <span className="muted">{file.status_reason}</span> },
          { key: 'entry_count', label: 'Entries', align: 'right', sortKey: 'entries' },
          { key: 'file_size', label: 'Size', align: 'right', sortKey: 'size', render: (file) => formatBytes(file.file_size) },
          {
            key: 'game_version',
            label: 'Game version',
            render: (file) => (
              <>
                {file.game_version ?? '—'}
                {file.is_legacy === 1 && <> <Badge title="Written by the Legacy game client; left out of all stats">Legacy</Badge></>}
              </>
            ),
          },
          { key: 'last_timestamp', label: 'Last entry', sortKey: 'lastTimestamp', render: (file) => formatDateTime(file.last_timestamp) },
        ]}
      />
    </Section>
  );
}

function JournalEntriesSection({ journalFile, onClose }) {
  const [eventFilter, setEventFilter] = useState('');
  const [expandedEntryId, setExpandedEntryId] = useState(null);
  const tableState = useTableState({ tableId: 'journals.entries', defaultSort: 'line', defaultOrder: 'desc', pageSize: 50, resetKey: `${journalFile.id}:${eventFilter}` });
  const isParsed = journalFile.status === 'ok';
  const entriesRequest = useApi(isParsed ? `/api/journals/${journalFile.id}/entries` : null, { event: eventFilter, ...tableState.queryParams }, JOURNAL_TOPICS);

  if (!isParsed) {
    return (
      <Section
        title={journalFile.file_name}
        description={`Not parsed: ${journalFile.status_reason ?? NOT_PARSED_REASONS[journalFile.status] ?? journalFile.status}. Showing the file as it is in the journal folder.`}
        actions={<button type="button" onClick={onClose}>Close</button>}
      >
        <RawJournalLines key={journalFile.id} journalFile={journalFile} />
      </Section>
    );
  }

  return (
    <Section
      title={journalFile.file_name}
      description={`CMDR ${journalFile.commander_name}`}
      actions={<button type="button" onClick={onClose}>Close</button>}
    >
      <div className="filter-bar">
        <SearchInput
          className="filter-search"
          placeholder="Filter by exact event name, e.g. FSDJump"
          value={eventFilter}
          onChange={(eventName) => setEventFilter(eventName.trim())}
        />
      </div>
      <DataTable
        tableId="journals.entries"
        isLoading={entriesRequest.isLoading}
        rows={entriesRequest.data?.rows ?? []}
        pagination={entriesRequest.data && { ...entriesRequest.data, onOffsetChange: tableState.onOffsetChange }}
        emptyMessage="No entries."
        onRowClick={(entry) => setExpandedEntryId(expandedEntryId === entry.id ? null : entry.id)}
        columns={[
          { key: 'line_number', label: 'Line', align: 'right' },
          { key: 'timestamp', label: 'Time', render: (entry) => formatDateTime(entry.timestamp) },
          { key: 'event', label: 'Event' },
          {
            key: 'data',
            label: 'Data',
            render: (entry) => (expandedEntryId === entry.id
              ? <pre className="json-block">{formatJournalJson(entry.text)}</pre>
              : <span className="truncate">{entry.text}</span>),
          },
        ]}
      />
    </Section>
  );
}

