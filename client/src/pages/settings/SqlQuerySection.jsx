import { useState } from 'react';
import { postJson } from '../../api.js';
import DataTable from '../../components/DataTable.jsx';
import { LoadingState, Section } from '../../components/ui.jsx';
import { formatNumber } from '../../format.js';
import { useApi } from '../../hooks/use-api.js';

const EXAMPLE_QUERIES = [
  { label: 'Events by Count', query: 'SELECT event, COUNT(*) AS count\nFROM journal_entries\nGROUP BY event\nORDER BY count DESC\nLIMIT 50;' },
  { label: 'Latest 50 Entries', query: 'SELECT id, timestamp, event, data\nFROM journal_entries\nORDER BY id DESC\nLIMIT 50;' },
  { label: 'Bounties by Commander', query: "SELECT commanders.name, COUNT(*) AS bounties,\n  SUM(json_extract(data, '$.TotalReward')) AS total_reward\nFROM journal_entries\nJOIN commanders ON commanders.id = journal_entries.commander_id\nWHERE event = 'Bounty'\nGROUP BY commanders.name;" },
  { label: 'Corrupt Journal Files', query: "SELECT file_name, status_reason, file_size, line_count\nFROM journal_files\nWHERE status = 'corrupt'\nORDER BY sort_key DESC;" },
  { label: 'Known Carriers', query: 'SELECT * FROM market_directory\nWHERE is_carrier = 1\nORDER BY last_seen DESC;' },
];

/** Read-only SQL queries on everything stored, with the schema and some examples. */
export default function SqlQuerySection() {
  const [queryText, setQueryText] = useState(EXAMPLE_QUERIES[0].query);
  const [queryResult, setQueryResult] = useState(null);
  const [queryError, setQueryError] = useState(null);
  const [isRunning, setIsRunning] = useState(false);
  const [isSchemaVisible, setIsSchemaVisible] = useState(false);
  const schemaRequest = useApi(isSchemaVisible ? '/api/sql/schema' : null, {}, []);

  const runQuery = async () => {
    setIsRunning(true);
    setQueryError(null);
    try {
      setQueryResult(await postJson('/api/sql', { query: queryText }));
    } catch (error) {
      setQueryError(error.message);
      setQueryResult(null);
    } finally {
      setIsRunning(false);
    }
  };

  const handleKeyDown = (keyEvent) => {
    if (keyEvent.key === 'Enter' && (keyEvent.ctrlKey || keyEvent.metaKey)) {
      keyEvent.preventDefault();
      runQuery();
    }
  };

  return (
    <Section
      id="settings-sql"
      title="SQL Query"
      description="Runs on a read-only connection. Results are limited to 1,000 rows. Use json_extract(data, '$.Field') to read journal fields."
      actions={(
        <>
          <select value="" onChange={(changeEvent) => changeEvent.target.value && setQueryText(changeEvent.target.value)}>
            <option value="">Example Queries…</option>
            {EXAMPLE_QUERIES.map((example) => <option key={example.label} value={example.query}>{example.label}</option>)}
          </select>
          <button type="button" onClick={() => setIsSchemaVisible(!isSchemaVisible)}>{isSchemaVisible ? 'Hide' : 'Show'} Schema</button>
        </>
      )}
    >
      {isSchemaVisible && (
        <LoadingState requestState={schemaRequest}>
          {({ tables }) => (
            <div className="schema-list">
              {tables.map((table) => (
                <details key={table.name} className="schema-table">
                  <summary>{table.name} <span className="muted small">{table.type}</span></summary>
                  <ul>{table.columns.map((column) => <li key={column.name}>{column.name} <span className="muted">{column.type}</span></li>)}</ul>
                </details>
              ))}
            </div>
          )}
        </LoadingState>
      )}
      <textarea
        className="sql-input"
        spellCheck={false}
        rows={6}
        value={queryText}
        onChange={(changeEvent) => setQueryText(changeEvent.target.value)}
        onKeyDown={handleKeyDown}
      />
      <div className="sql-actions">
        <button type="button" className="button-primary" onClick={runQuery} disabled={isRunning}>{isRunning ? 'Running…' : 'Run Query'}</button>
        <span className="muted small">Ctrl+Enter to run</span>
        {queryResult && (
          <span className="muted small">
            {formatNumber(queryResult.rowCount)} rows{queryResult.isTruncated ? ` (truncated to ${formatNumber(queryResult.maxRows)})` : ''} in {queryResult.elapsedMs} ms
          </span>
        )}
      </div>
      {queryError && <div className="notice notice-error">{queryError}</div>}
      {queryResult && (
        <DataTable
          // The id it had on the Journals page, so saved column settings carry over.
          tableId="journals.queryResults"
          rowKey="__rowIndex"
          rows={queryResult.rows.map((rowValues, rowIndex) => ({
            __rowIndex: rowIndex,
            ...Object.fromEntries(queryResult.columns.map((columnName, columnIndex) => [columnName, rowValues[columnIndex]])),
          }))}
          columns={queryResult.columns.map((columnName) => ({
            key: columnName,
            label: columnName,
            render: (row) => <span className="truncate" title={String(row[columnName] ?? '')}>{row[columnName] === null ? 'NULL' : String(row[columnName])}</span>,
          }))}
        />
      )}
    </Section>
  );
}
