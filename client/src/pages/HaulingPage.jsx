import { useState } from 'react';
import DataTable from '../components/DataTable.jsx';
import FilterBar from '../components/FilterBar.jsx';
import { LoadingState, Section } from '../components/ui.jsx';
import { formatCredits, formatDateTime, formatFullCredits, formatNumber } from '../format.js';
import { useApi } from '../hooks/use-api.js';
import { useListFilters } from '../hooks/use-list-filters.js';
import { filterProjects, formatTonnes, KIND_OPTIONS, renderKind } from './hauling/hauling-display.jsx';
import ProjectCard from './hauling/ProjectCard.jsx';
import ProjectDialog from './hauling/ProjectDialog.jsx';
import './hauling/hauling.css';

/**
 * Hauling projects: runs of loads carried to or from one place (a colonisation build, a Booze
 * Cruise, carrier trade orders), found by EDJT (src/stats/hauling-projects.mjs) or made by the user.
 */
export default function HaulingPage({ commanderFilter, commanders }) {
  const [showHidden, setShowHidden] = useState(false);
  const { filters, updateFilter, queryParams } = useListFilters();
  const [kindFilter, setKindFilter] = useState('');
  const [selectedKey, setSelectedKey] = useState(null);
  // null: closed; { project: null }: a new project; { project }: that one.
  const [dialog, setDialog] = useState(null);
  const projectsRequest = useApi('/api/stats/hauling/projects', { commander: commanderFilter, hidden: showHidden ? 'true' : undefined }, ['stats', 'hauling']);
  const showCommander = commanderFilter === 'all';

  // A related project is shown in the history, below its table.
  const showProject = (key) => {
    setSelectedKey(key);
    requestAnimationFrame(() => document.getElementById('hauling-selected')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  const openDialog = (project) => setDialog({ project });

  return (
    <>
      <Section
        id="hauling-current"
        title="Current Projects"
        description="Hauling going on now: found by EDJT when loads keep going to or from one place (a construction site, a carrier, a station), or a project of your own. A found project stays here until two days after its last trip (a community goal until it ends), or until it’s complete or you mark it finished."
        actions={<button type="button" className="button-primary" onClick={() => setDialog({ project: null })}>New Project</button>}
      >
        <LoadingState requestState={projectsRequest}>
          {({ projects }) => {
            const current = projects.filter((project) => project.isCurrent && !project.isHidden);
            if (current.length === 0) return <div className="notice">No hauling going on right now.</div>;
            return current.map((project) => (
              <ProjectCard key={project.key} project={project} showCommander={showCommander} onEdit={openDialog} onShowProject={showProject} />
            ));
          }}
        </LoadingState>
      </Section>

      <Section
        id="hauling-history"
        title="Projects"
        description="Every hauling project, newest first. Click one for its details."
        actions={(
          <label className="checkbox">
            <input type="checkbox" checked={showHidden} onChange={(changeEvent) => setShowHidden(changeEvent.target.checked)} />
            Show Hidden
          </label>
        )}
      >
        <FilterBar filters={filters} updateFilter={updateFilter} searchPlaceholder="Search project, place, system or commodity…">
          <select value={kindFilter} onChange={(changeEvent) => setKindFilter(changeEvent.target.value)}>
            <option value="">All Kinds</option>
            {KIND_OPTIONS.map((kind) => <option key={kind.value} value={kind.value}>{kind.label}</option>)}
          </select>
        </FilterBar>
        <LoadingState requestState={projectsRequest}>
          {({ projects: allProjects }) => {
            const projects = filterProjects(allProjects, { ...queryParams, kind: kindFilter });
            const selected = allProjects.find((project) => project.key === selectedKey) ?? null;
            return (
              <>
                <DataTable
                  tableId="hauling.projects"
                  rowKey="key"
                  rows={projects}
                  pageResetKey={JSON.stringify([queryParams, kindFilter])}
                  pageSize={25}
                  onRowClick={(row) => showProject(row.key === selectedKey ? null : row.key)}
                  rowClassName={(row) => [row.key === selectedKey && 'hauling-row-selected', row.isHidden && 'hauling-row-done'].filter(Boolean).join(' ') || undefined}
                  emptyMessage="No hauling projects yet."
                  columns={[
                    { key: 'title', label: 'Project', wrap: true, render: (row) => <div className="hauling-title-cell">{row.title}{renderKind(row)}</div> },
                    ...(showCommander ? [{ key: 'commanders', label: 'Commanders', wrap: true, sortValue: (row) => row.commanders.length, render: (row) => row.commanders.map((commander) => commander.commanderName).join(', ') || '—' }] : []),
                    { key: 'startAt', label: 'Started', render: (row) => formatDateTime(row.startAt) },
                    { key: 'lastActivityAt', label: 'Last Trip', render: (row) => formatDateTime(row.lastActivityAt) },
                    { key: 'trips', label: 'Trips', align: 'right', sortValue: (row) => row.totals.trips, render: (row) => formatNumber(row.totals.trips) },
                    { key: 'tonnes', label: 'Hauled', align: 'right', sortValue: (row) => row.totals.tonnes, render: (row) => formatTonnes(row.totals.tonnes) },
                    {
                      key: 'profit',
                      label: 'Profit',
                      align: 'right',
                      sortValue: (row) => row.totals.profit ?? -Infinity,
                      render: (row) => (row.totals.profit === null ? <span className="muted">—</span> : <span title={formatFullCredits(row.totals.profit)}>{formatCredits(row.totals.profit)}</span>),
                    },
                  ]}
                />
                {selectedKey && (
                  <div id="hauling-selected" className="hauling-selected">
                    {selected
                      ? <ProjectCard project={selected} showCommander={showCommander} onEdit={openDialog} onShowProject={showProject} />
                      : <div className="notice">That project isn’t listed{commanderFilter === 'all' ? '' : ' for this commander'}{showHidden ? '' : ', or it’s hidden'}.</div>}
                  </div>
                )}
              </>
            );
          }}
        </LoadingState>
      </Section>

      {dialog && (
        <ProjectDialog
          project={dialog.project}
          commanders={commanders}
          commanderFilter={commanderFilter}
          onClose={() => setDialog(null)}
          // A new project, or a found one made the user's own, is shown under the list.
          onSaved={(key) => key !== dialog.project?.key && showProject(key)}
        />
      )}
    </>
  );
}
