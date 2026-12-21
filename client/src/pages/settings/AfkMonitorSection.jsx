import { useState } from 'react';
import { putJson } from '../../api.js';
import PathPickerDialog from '../../components/PathPickerDialog.jsx';
import { Badge, Section } from '../../components/ui.jsx';
import { useApi } from '../../hooks/use-api.js';

export const AFK_MONITOR_SETTINGS_HREF = '#/settings/afk-monitor';

/**
 * How to start ED AFK Monitor from the combat panel on the Missions page: the folder to run it in,
 * the command, and whether it gets a window of its own. It's a program EDJT runs, so it's only
 * shown and changed over a secure connection (this computer, or HTTPS), and from another device it
 * takes the password (see the server's afk-monitor-routes.mjs).
 */
export default function AfkMonitorSection({ hasPassword }) {
  const statusRequest = useApi('/api/afk-monitor', {}, ['afkMonitor']);
  const status = statusRequest.data;
  // Here, as the form starts afresh with what's saved each time that changes.
  const [savedMessage, setSavedMessage] = useState(null);
  return (
    <Section
      id="settings-afk-monitor"
      title="AFK Monitor"
      actions={status && <Badge tone={status.isConfigured ? 'live' : 'neutral'}>{status.isConfigured ? 'Set Up' : 'Not Set Up'}</Badge>}
      description={(
        <>
          <a href="https://github.com/PsiPab/ED-AFK-Monitor" target="_blank" rel="noreferrer">ED AFK Monitor</a> by CMDR PSIPAB watches a journal
          during an AFK massacre run and can send alerts to Discord. Once it's set up here, the combat panel on the Missions page has a button that
          starts it for that commander's journal.
        </>
      )}
    >
      {statusRequest.error && !status && <div className="notice notice-error">{statusRequest.error.message}</div>}
      {status && !status.isSecure && (
        <p className="notice notice-warning">
          Your connection to EDJT isn't encrypted. AFK Monitor can only be set up on the computer running EDJT or over HTTPS.
        </p>
      )}
      {status?.isSecure && status.settings && (
        <AfkMonitorForm
          key={JSON.stringify(status.settings)}
          settings={status.settings}
          canShowWindow={status.canShowWindow}
          needsPassword={hasPassword && !status.isLocal}
          savedMessage={savedMessage}
          onSaved={setSavedMessage}
        />
      )}
    </Section>
  );
}

/** The settings' form; it's made afresh (key) whenever what's saved changes, here or elsewhere. */
function AfkMonitorForm({ settings, canShowWindow, needsPassword, savedMessage, onSaved }) {
  const [runIn, setRunIn] = useState(settings.runIn);
  const [command, setCommand] = useState(settings.command);
  const [showWindow, setShowWindow] = useState(settings.showWindow);
  const [currentPassword, setCurrentPassword] = useState('');
  const [picker, setPicker] = useState(null);
  const [errors, setErrors] = useState({});
  const [errorMessage, setErrorMessage] = useState(null);
  const [isSaving, setIsSaving] = useState(false);
  const isChanged = runIn !== settings.runIn || command !== settings.command || showWindow !== settings.showWindow;
  const message = errorMessage ? { tone: 'error', text: errorMessage } : !isChanged && savedMessage ? { tone: 'info', text: savedMessage } : null;

  async function save(submitEvent) {
    submitEvent.preventDefault();
    setIsSaving(true);
    setErrors({});
    setErrorMessage(null);
    try {
      await putJson('/api/afk-monitor/settings', { runIn, command, showWindow, currentPassword: needsPassword ? currentPassword : undefined });
      setCurrentPassword('');
      onSaved(command.trim() ? 'Saved. The combat panel on the Missions page can start AFK Monitor now.' : 'Saved. AFK Monitor is no longer offered.');
    } catch (saveError) {
      setErrors(saveError.data?.errors ?? {});
      setErrorMessage(saveError.data?.errors ? 'Check the settings above.' : saveError.message);
    } finally {
      setIsSaving(false);
    }
  }

  // A program chosen in the picker replaces the command's first word, keeping its options. A
  // Python script is run with Python; the folder is the program's own, if none is chosen yet.
  function chooseProgram(programPath) {
    const options = command.trim().match(/^(?:"[^"]*"|\S+)\s*(.*)$/)?.[1] ?? '';
    const quoted = /\s/.test(programPath) ? `"${programPath}"` : programPath;
    const program = /\.py$/i.test(programPath) ? `${canShowWindow ? 'py' : 'python3'} ${quoted}` : quoted;
    setCommand([program, options].filter(Boolean).join(' '));
    if (!runIn.trim()) setRunIn(programPath.replace(/[\\/][^\\/]*$/, ''));
  }

  return (
    <>
      <form className="settings-form afk-monitor-form" onSubmit={save}>
        <label>
          <span>Run In</span>
          <span className="afk-monitor-path">
            <input type="text" spellCheck={false} placeholder="The directory where the command should be run." value={runIn} onChange={(changeEvent) => setRunIn(changeEvent.target.value)} />
            <button type="button" onClick={() => setPicker('folder')}>Browse…</button>
          </span>
          {errors.runIn && <span className="text-danger small">{errors.runIn}</span>}
        </label>
        <label>
          <span>Command</span>
          <span className="afk-monitor-path">
            <input type="text" spellCheck={false} placeholder="The command to be run." value={command} onChange={(changeEvent) => setCommand(changeEvent.target.value)} />
            <button type="button" onClick={() => setPicker('file')}>Browse…</button>
          </span>
          {errors.command && <span className="text-danger small">{errors.command}</span>}
        </label>
        <p className="muted small">
          The program, and any options after it (such as <code>-p</code> and a profile name). EDJT adds the journal itself
          (<code>-j</code> with its folder and <code>-s</code> with the file), so leave those out. For the Python version:{' '}
          <code>{canShowWindow ? 'py' : 'python3'} afk_monitor.py</code>. Leave it empty to stop offering AFK Monitor.
        </p>
        {canShowWindow && (
          <>
            <label className="checkbox-label">
              <input type="checkbox" checked={showWindow} onChange={(changeEvent) => setShowWindow(changeEvent.target.checked)} />
              Window Mode
            </label>
            <p className="muted small">
              Launch in external terminal window. When not checked (default), AFK Monitor is launched hidden with the console visible only through EDJT.
            </p>
          </>
        )}
        {errors.showWindow && <span className="text-danger small">{errors.showWindow}</span>}
        {needsPassword && (
          <label>
            <span>Password</span>
            <input type="password" autoComplete="current-password" value={currentPassword} onChange={(changeEvent) => setCurrentPassword(changeEvent.target.value)} />
          </label>
        )}
        {message && <div className={`notice notice-${message.tone}`}>{message.text}</div>}
        <div className="settings-actions">
          <button type="submit" className="button-primary" disabled={isSaving || !isChanged || (needsPassword && !currentPassword)}>{isSaving ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
      {/* Outside the form: the picker has a form of its own. */}
      {picker && (
        <PathPickerDialog
          kind={picker}
          title={picker === 'file' ? 'Choose AFK Monitor' : 'Choose the Folder to Run In'}
          startPath={runIn.trim()}
          onChoose={picker === 'file' ? chooseProgram : setRunIn}
          onClose={() => setPicker(null)}
        />
      )}
    </>
  );
}
