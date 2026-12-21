import { useEffect, useState } from 'react';
import { postJson } from '../../api.js';
import TerminalView from '../../components/TerminalView.jsx';
import { formatDateTime } from '../../format.js';
import { useApi } from '../../hooks/use-api.js';

/**
 * The page in a detached console window (see afk-console-window.js): the console of the hidden AFK Monitor for one
 * commander's journal, with its journal file and Stop. It follows the monitor across restarts
 * (a new one gets a new console), so the window can stay open through a session.
 */
export default function AfkConsoleWindow({ commanderId }) {
  const statusRequest = useApi('/api/afk-monitor', {}, ['afkMonitor', 'journals']);
  const status = statusRequest.data;
  const monitor = status?.monitors.find((candidate) => candidate.commanderId === commanderId) ?? null;
  const [isStopping, setIsStopping] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    document.title = monitor ? `AFK Monitor: ${monitor.journalFile}` : 'AFK Monitor';
  }, [monitor]);

  async function stop() {
    setIsStopping(true);
    setError(null);
    try {
      await postJson('/api/afk-monitor/stop', { commanderId });
    } catch (stopError) {
      setError(stopError.message);
    } finally {
      setIsStopping(false);
    }
  }

  return (
    <div className="afk-console-window">
      <header className="afk-console-window-header">
        <p className="muted small">
          {monitor
            ? <><code>{monitor.journalFile}</code>{monitor.startedAt && `, started ${formatDateTime(monitor.startedAt)}`}{!monitor.isRunning && monitor.hasEnded && ' (ended)'}</>
            : statusRequest.error ? statusRequest.error.message : 'Loading…'}
        </p>
        {monitor?.isRunning && monitor.isHidden && <button type="button" disabled={isStopping} onClick={stop}>{isStopping ? 'Stopping…' : 'Stop AFK Monitor'}</button>}
      </header>
      {error && <div className="notice notice-error small">{error}</div>}
      {monitor?.hasConsole
        // A new monitor gets a new console.
        ? <TerminalView key={monitor.startedAt} commanderId={commanderId} columns={status.console.columns} rows={status.console.rows} />
        : monitor && <div className="notice notice-info">AFK Monitor isn't running hidden for this journal, so there's no console to show. Start it from the combat panel.</div>}
    </div>
  );
}
