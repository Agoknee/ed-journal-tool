import { useState } from 'react';
import { postJson } from '../../api.js';
import DataTable from '../../components/DataTable.jsx';
import { LoadingState, Section } from '../../components/ui.jsx';
import { formatRelativeTime } from '../../format.js';
import { useApi } from '../../hooks/use-api.js';

/** The stat modules, how far each has got, and rebuilding them. */
export default function StatModulesSection() {
  const modulesRequest = useApi('/api/stats', {}, ['journals', 'stats']);
  const [rebuildingModule, setRebuildingModule] = useState(null);

  const rebuild = async (moduleName) => {
    setRebuildingModule(moduleName ?? 'all');
    try {
      await postJson('/api/stats/rebuild', moduleName ? { module: moduleName } : {});
    } finally {
      setRebuildingModule(null);
    }
  };

  return (
    <Section
      id="settings-stat-modules"
      title="Stat Modules"
      description="Each module parses specific journal events into its own tables and only processes new entries."
      actions={<button type="button" disabled={Boolean(rebuildingModule)} onClick={() => rebuild()}>Rebuild All</button>}
    >
      <LoadingState requestState={modulesRequest}>
        {({ modules }) => (
          <DataTable
            // The id it had on the Journals page, so saved column settings carry over.
            tableId="journals.statModules"
            rowKey="name"
            rows={[...modules].sort((first, second) => first.title.localeCompare(second.title))}
            columns={[
              // Both wrap and share the width left over, so a long description doesn't push the events off the table.
              { key: 'title', label: 'Module', wrap: true, render: (statModule) => <><strong>{statModule.title}</strong><div className="muted small">{statModule.description}</div></> },
              { key: 'events', label: 'Events', wrap: true, render: (statModule) => <span className="muted small">{statModule.events.join(', ')}</span> },
              { key: 'lastEntryId', label: 'Processed To Entry', align: 'right' },
              { key: 'updatedAt', label: 'Updated', render: (statModule) => formatRelativeTime(statModule.updatedAt) },
              {
                key: 'rebuild',
                label: '',
                render: (statModule) => (
                  <button type="button" disabled={Boolean(rebuildingModule)} onClick={() => rebuild(statModule.name)}>
                    {rebuildingModule === statModule.name || rebuildingModule === 'all' ? 'Rebuilding…' : 'Rebuild'}
                  </button>
                ),
              },
            ]}
          />
        )}
      </LoadingState>
    </Section>
  );
}
