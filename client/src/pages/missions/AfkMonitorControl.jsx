import { useEffect, useRef, useState } from 'react';
import { postJson } from '../../api.js';
import TerminalView from '../../components/TerminalView.jsx';
import { formatDateTime } from '../../format.js';
import { useApi } from '../../hooks/use-api.js';
import { AFK_MONITOR_SETTINGS_HREF } from '../settings/AfkMonitorSection.jsx';
import { openConsoleWindow } from './afk-console-window.js';

/**
 * How often to look again whether AFK Monitor is running while a combat panel shows (one in a
 * window can be closed there, which nothing announces).
 */
const STATUS_REFRESH_MS = 10 * 1000;

/**
 * The AFK Monitor button in the combat panel's header: starts ED AFK Monitor for the commander's
 * journal (see the server's afk-monitor-launcher.mjs), or, while one is watching it, shows its
 * console (when EDJT runs it hidden) and stops it. Before it's set up, it links to Settings.
 */
export function AfkMonitorControl({ commanderId }) {
  const [refreshCount, setRefreshCount] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') setRefreshCount((count) => count + 1);
    }, STATUS_REFRESH_MS);
    return () => clearInterval(timer);
  }, []);
  const statusRequest = useApi('/api/afk-monitor', { refresh: refreshCount || undefined }, ['afkMonitor', 'journals']);
  const status = statusRequest.data;
  const monitor = status?.monitors.find((candidate) => candidate.commanderId === commanderId) ?? null;

  const [isOpen, setIsOpen] = useState(false);
  const [isConsoleOpen, setIsConsoleOpen] = useState(false);
  const [busyAction, setBusyAction] = useState(null);
  const [error, setError] = useState(null);
  const containerRef = useRef(null);

  // The popover closes on a click elsewhere, or Escape.
  useEffect(() => {
    if (!isOpen) return;
    const closeOnOutsideClick = (pointerEvent) => {
      if (!containerRef.current?.contains(pointerEvent.target)) setIsOpen(false);
    };
    const closeOnEscape = (keyEvent) => {
      if (keyEvent.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutsideClick);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [isOpen]);

  if (!status || !monitor) return null;
  if (!status.isConfigured) {
    return (
      <a className="afk-monitor-button afk-monitor-button-setup" href={AFK_MONITOR_SETTINGS_HREF} title="Set up ED AFK Monitor in Settings, to start it from here">
        <span className="afk-monitor-led" aria-hidden="true" />
        AFK Monitor
        <span className="afk-monitor-state">Set up…</span>
      </a>
    );
  }

  async function run(action) {
    setBusyAction(action);
    setError(null);
    try {
      await postJson(`/api/afk-monitor/${action}`, { commanderId });
      setIsOpen(false);
    } catch (actionError) {
      setError(actionError.message);
      setIsOpen(true);
    } finally {
      setBusyAction(null);
    }
  }

  // The LED: off, on (green), starting (blinking amber) or ended by itself (amber).
  const isStarting = monitor.isStarting || busyAction === 'launch';
  const state = isStarting ? 'starting' : monitor.isRunning ? 'on' : monitor.hasEnded ? 'ended' : 'off';
  const stateLabel = { starting: 'Starting…', on: 'On', ended: 'Ended', off: 'Start' }[state];
  // Not running (and nothing to read about the last one): one click starts it.
  const startsOnClick = !monitor.isRunning && !monitor.hasEnded;

  return (
    <span className="afk-monitor-control" ref={containerRef}>
      <button
        type="button"
        className={`afk-monitor-button afk-monitor-button-${state}`}
        aria-expanded={startsOnClick ? undefined : isOpen}
        disabled={busyAction !== null}
        title={startsOnClick ? `Start ED AFK Monitor for ${monitor.journalFile}` : `ED AFK Monitor for ${monitor.journalFile}`}
        onClick={() => (startsOnClick ? run('launch') : setIsOpen((open) => !open))}
      >
        <span className="afk-monitor-led" aria-hidden="true" />
        AFK Monitor
        <span className="afk-monitor-state">{stateLabel}</span>
        {!startsOnClick && <span className="afk-monitor-caret" aria-hidden="true">▾</span>}
      </button>
      {isOpen && (
        <div className="reporting-popover afk-monitor-popover">
          <p className="small">
            {monitor.isRunning
              ? <>Watching <code>{monitor.journalFile}</code>{monitor.isHidden && monitor.startedAt ? `, since ${formatDateTime(monitor.startedAt)}` : ''}{monitor.isHidden ? '' : ' in a window of its own'}. It stops by itself when this panel goes: you leave the system, or the game closes.</>
              : monitor.error
                ? <>It couldn't be started: {monitor.error}</>
                : <>It ended by itself{monitor.exitCode !== null ? ` (exit code ${monitor.exitCode})` : ''}. Its console may say why.</>}
          </p>
          {error && <div className="notice notice-error small">{error}</div>}
          <div className="settings-actions">
            {monitor.hasConsole && <button type="button" onClick={() => { setIsConsoleOpen(true); setIsOpen(false); }}>Show Console</button>}
            {monitor.isRunning
              ? <button type="button" disabled={busyAction !== null} onClick={() => run('stop')}>{busyAction === 'stop' ? 'Stopping…' : 'Stop'}</button>
              : <button type="button" className="button-primary" disabled={busyAction !== null} onClick={() => run('launch')}>{busyAction === 'launch' ? 'Starting…' : 'Start Again'}</button>}
          </div>
        </div>
      )}
      {!isOpen && error && <span className="text-danger small afk-monitor-error">{error}</span>}
      {isConsoleOpen && (
        <ConsoleDialog
          // A new monitor gets a new console.
          key={monitor.startedAt}
          commanderId={commanderId}
          monitor={monitor}
          size={status.console}
          onStop={() => run('stop')}
          isStopping={busyAction === 'stop'}
          onClose={() => setIsConsoleOpen(false)}
        />
      )}
    </span>
  );
}

function ConsoleDialog({ commanderId, monitor, size, onStop, isStopping, onClose }) {
  const dialogRef = useRef(null);
  useEffect(() => {
    dialogRef.current.showModal();
  }, []);
  return (
    <dialog
      ref={dialogRef}
      className="table-settings-dialog afk-monitor-console-dialog"
      onClose={onClose}
      onClick={(clickEvent) => clickEvent.target === dialogRef.current && onClose()}
    >
      <div className="table-settings-body">
        <header className="table-settings-header">
          <h2>AFK Monitor</h2>
          <button type="button" className="table-settings-close" aria-label="Close" onClick={onClose}>✕</button>
        </header>
        <p className="muted small">
          <code>{monitor.journalFile}</code>
          {monitor.startedAt && `, started ${formatDateTime(monitor.startedAt)}`}.{monitor.isRunning && ' Closing this leaves it running.'}
        </p>
        <TerminalView commanderId={commanderId} columns={size.columns} rows={size.rows} />
        <div className="table-settings-footer">
          <button type="button" title="Show the console in a window of its own, to keep beside the game" onClick={() => { openConsoleWindow(commanderId); onClose(); }}>
            Open in New Window
          </button>
          <span className="settings-actions">
            {monitor.isRunning && <button type="button" disabled={isStopping} onClick={onStop}>{isStopping ? 'Stopping…' : 'Stop AFK Monitor'}</button>}
            <button type="button" onClick={onClose}>Close</button>
          </span>
        </div>
      </div>
    </dialog>
  );
}
