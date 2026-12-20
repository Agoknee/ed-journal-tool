import { useEffect, useState } from 'react';
import { fetchJson, postJson, putJson } from '../api.js';
import { REPORTING_SETTINGS_ELEMENT_ID, REPORTING_SETTINGS_HREF } from '../commander-links.js';
import CopyableText from '../components/CopyableText.jsx';
import { Badge, KeyValueList, Section, StatCard, StatGrid } from '../components/ui.jsx';
import { formatBytes, formatDateTime, formatNumber } from '../format.js';
import { useApi } from '../hooks/use-api.js';
import { FRONTIER_SETTINGS_ELEMENT_ID, FRONTIER_SETTINGS_HREF } from '../hooks/use-frontier.js';
import AfkMonitorSection, { AFK_MONITOR_SETTINGS_HREF } from './settings/AfkMonitorSection.jsx';
import FrontierApiSection from './settings/FrontierApiSection.jsx';
import ReportingSection from './settings/ReportingSection.jsx';
import SqlQuerySection from './settings/SqlQuerySection.jsx';
import StatModulesSection from './settings/StatModulesSection.jsx';

/**
 * Settings, kept by the server in settings.json in its data folder: the password other devices log
 * in with, and checking for updates (each setting gets a section of its own here; their values
 * come from GET /api/settings, and PATCH /api/settings changes them). Then the database and the
 * tools for looking into it: the stat modules and SQL queries.
 */
export default function SettingsPage() {
  const [state, setState] = useState(null);
  const [loadError, setLoadError] = useState(null);
  // Bumped to load again after a change.
  const [loadCount, setLoadCount] = useState(0);

  useEffect(() => {
    let isCurrent = true;
    fetchJson('/api/settings')
      .then((nextState) => {
        if (!isCurrent) return;
        setState(nextState);
        setLoadError(null);
      })
      .catch((error) => {
        if (isCurrent) setLoadError(error.message);
      });
    return () => {
      isCurrent = false;
    };
  }, [loadCount]);

  // "#/settings/<section>" (the reporting banner links to "#/settings/reporting", the combat
  // panel to "#/settings/afk-monitor"): scroll to that section once the sections are there, and
  // each time the link is followed again.
  const [linkCount, setLinkCount] = useState(0);
  useEffect(() => {
    const handleHashChange = () => setLinkCount((count) => count + 1);
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);
  const isLoaded = state !== null;
  useEffect(() => {
    if (!isLoaded) return;
    const elementIdsByHref = {
      [REPORTING_SETTINGS_HREF]: REPORTING_SETTINGS_ELEMENT_ID,
      // From the Frontier login banner, and back from Frontier's login page (/frontier/callback).
      [FRONTIER_SETTINGS_HREF]: FRONTIER_SETTINGS_ELEMENT_ID,
      [AFK_MONITOR_SETTINGS_HREF]: 'settings-afk-monitor',
      // From the Chat page, opened while chat recording is off.
      '#/settings/chat': 'settings-chat',
    };
    const elementId = elementIdsByHref[window.location.hash] ?? null;
    if (elementId) document.getElementById(elementId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [isLoaded, linkCount]);

  if (loadError) return <div className="notice notice-error">{loadError}</div>;
  if (!state) return <p className="muted">Loading…</p>;
  return (
    <>
      <PasswordSection hasPassword={state.hasPassword} isLocal={state.isLocal} isSecure={state.isSecure} onChanged={() => setLoadCount((count) => count + 1)} />
      <UpdatesSection checkForUpdates={state.settings.checkForUpdates} onChanged={() => setLoadCount((count) => count + 1)} />
      <ReportingSection />
      <FrontierApiSection />
      <AfkMonitorSection hasPassword={state.hasPassword} />
      <DatabaseSection
        needsPassword={state.hasPassword && !state.isLocal}
        isSecure={state.isSecure}
        recordChat={state.settings.recordChat}
        onSettingsChanged={() => setLoadCount((count) => count + 1)}
      />
      <SqlQuerySection />
      <StatModulesSection />
    </>
  );
}

const DATABASE_REFRESH_MS = 30 * 1000;

/**
 * The database: its size on disk and what it holds, whether chat is recorded, a link to the
 * journals, shrinking the file, and resetting it.
 */
function DatabaseSection({ needsPassword, isSecure, recordChat, onSettingsChanged }) {
  // Fetched again every 30 seconds while this page is open (and the browser tab showing), so the
  // disk's free space stays current while the game is closed; more often as journals change.
  const [refreshCount, setRefreshCount] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') setRefreshCount((count) => count + 1);
    }, DATABASE_REFRESH_MS);
    return () => clearInterval(timer);
  }, []);
  const databaseRequest = useApi('/api/database', { refresh: refreshCount || undefined }, ['journals', 'scan', 'stats']);
  const database = databaseRequest.data;
  const [isResetOpen, setIsResetOpen] = useState(false);
  const [isShrinking, setIsShrinking] = useState(false);
  const [shrinkMessage, setShrinkMessage] = useState(null);

  async function shrink() {
    setIsShrinking(true);
    setShrinkMessage(null);
    try {
      const { beforeBytes, afterBytes } = await postJson('/api/database/shrink');
      setShrinkMessage({ text: `The database file went from ${formatBytes(beforeBytes)} to ${formatBytes(afterBytes)}.` });
      setRefreshCount((count) => count + 1);
    } catch (shrinkError) {
      setShrinkMessage({ text: shrinkError.message, isError: true });
    } finally {
      setIsShrinking(false);
    }
  }

  return (
    <Section
      id="settings-database"
      title="Database"
      description="Everything EDJT has read from your journals, and what you've added (notes, BGS adjustments). Journal files are only ever read, never changed."
    >
      {/* While EDJT can't be reached, the banner at the top says so; the last figures stay. */}
      {databaseRequest.error && !databaseRequest.error.isUnreachable && <div className="notice notice-error">{databaseRequest.error.message}</div>}
      {!database && databaseRequest.error?.isUnreachable && <div className="notice">Not loaded yet: EDJT can’t be reached.</div>}
      {database && (
        <>
          <StatGrid>
            <StatCard
              label="Size on Disk"
              value={formatBytes(database.sizeOnDisk.totalBytes)}
              detail={`${formatBytes(database.sizeOnDisk.freeBytes)} free inside${database.sizeOnDisk.walBytes > 0 ? `, ${formatBytes(database.sizeOnDisk.walBytes)} write-ahead log` : ''}`}
            />
            <StatCard label="Journal Entries" value={formatNumber(database.entryCount)} detail={database.firstEntryAt ? `${formatDateTime(database.firstEntryAt)} to ${formatDateTime(database.lastEntryAt)}` : 'None yet'} />
            <StatCard
              label="Journal Files"
              value={formatNumber(database.journalFiles.total)}
              detail={[
                database.journalFiles.missing > 0 && `${formatNumber(database.journalFiles.missing)} no longer on disk`,
                database.journalFiles.corrupt > 0 && `${formatNumber(database.journalFiles.corrupt)} unreadable`,
              ].filter(Boolean).join(', ') || null}
            />
            <StatCard label="Commanders" value={formatNumber(database.commanderCount)} />
            <StatCard
              label="Your Additions"
              value={formatNumber(database.noteCount + database.bgsAdjustmentCount + database.haulingProjectCount)}
              detail={`${formatNumber(database.noteCount)} notes, ${formatNumber(database.bgsAdjustmentCount)} BGS adjustments, ${formatNumber(database.haulingProjectCount)} hauling project changes`}
            />
            {database.disk && (
              <StatCard
                label="Disk Free"
                value={formatBytes(database.disk.freeBytes)}
                detail={`of ${formatBytes(database.disk.totalBytes)} on the database's disk`}
                tone={database.disk.freeBytes < database.sizeOnDisk.totalBytes ? 'warning' : undefined}
              />
            )}
            {database.resetCopies.length > 0 && (
              <StatCard
                label="Copies Kept on Reset"
                value={formatNumber(database.resetCopies.length)}
                detail={`${formatBytes(database.resetCopies.reduce((total, copy) => total + copy.bytes, 0))}, beside the database (delete them when you no longer need them)`}
              />
            )}
          </StatGrid>
          <p className="muted small settings-path">
            Database Path: <CopyableText copyText={database.path}>{database.path}</CopyableText>
          </p>
          <ChatRecordingSetting recordChat={recordChat} onChanged={onSettingsChanged} />
          <div className="settings-actions">
            <a className="button" href="#/journals">Journal Details</a>
            {/* Always offered: "free inside" counts only whole free pages, and a file with none can
                still have half-empty ones (a fresh import of 1.8M entries: 6%), which only a shrink
                shows. */}
            <button type="button" disabled={isShrinking} onClick={shrink}>{isShrinking ? 'Shrinking…' : 'Shrink Database File'}</button>
            {/* Resetting sends the password, so the server only allows it over a secure connection. */}
            {!isResetOpen && isSecure && <button type="button" className="button-danger" onClick={() => setIsResetOpen(true)}>Reset Database…</button>}
          </div>
          {database.isShrinkDue && !isShrinking && !shrinkMessage && (
            <p className="muted small">
              Stored entries were compressed again or removed, so the database file can be made smaller. It’s done by itself the next time EDJT
              starts, or now with Shrink Database File.
            </p>
          )}
          {!database.isShrinkDue && !isShrinking && !shrinkMessage && (
            <p className="muted small">
              Shrink Database File rewrites the file without the space left unused inside it: usually a few percent. After chat is removed or
              entries are compressed again, EDJT does it by itself on the next start.
            </p>
          )}
          {isShrinking && <p className="muted small">Rewriting the database file without its free space. EDJT does nothing else meanwhile, which can take a minute or two for a large database.</p>}
          {shrinkMessage && <div className={shrinkMessage.isError ? 'notice notice-error' : 'notice notice-info'}>{shrinkMessage.text}</div>}
          {!isSecure && <p className="muted small">The database can only be reset on the computer running EDJT, or over HTTPS.</p>}
          {isResetOpen && <ResetDatabase database={database} needsPassword={needsPassword} onClose={() => setIsResetOpen(false)} />}
        </>
      )}
    </Section>
  );
}

/**
 * Resetting the database, behind strong confirmation: what's lost is spelled out, and it takes
 * ticking that it can't be undone and typing the confirmation word (and the password, from
 * another device).
 */
function ResetDatabase({ database, needsPassword, onClose }) {
  const [keepCopy, setKeepCopy] = useState(true);
  const [hasAcknowledged, setHasAcknowledged] = useState(false);
  const [typed, setTyped] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [error, setError] = useState(null);
  const [isResetting, setIsResetting] = useState(false);
  const [result, setResult] = useState(null);
  const confirmation = database.resetConfirmation;
  const canReset = hasAcknowledged && typed === confirmation && (!needsPassword || currentPassword) && !isResetting && !database.resetBlockedReason;

  async function reset(submitEvent) {
    submitEvent.preventDefault();
    setIsResetting(true);
    setError(null);
    try {
      setResult(await postJson('/api/database/reset', { confirmation: typed, keepCopy, currentPassword: needsPassword ? currentPassword : undefined }));
    } catch (resetError) {
      setError(resetError.message);
    } finally {
      setIsResetting(false);
    }
  }

  if (result) {
    return (
      <div className="notice notice-info reset-database">
        The database has been reset. The journals still in your journal folder are being read again; the banners at the top
        show how far along it is.
        {result.copy && (
          <p>
            The copy kept ({formatBytes(result.copy.bytes)}): <CopyableText copyText={result.copy.path}>{result.copy.path}</CopyableText>
          </p>
        )}
        <button type="button" onClick={onClose}>Close</button>
      </div>
    );
  }

  return (
    <form className="settings-form reset-database" onSubmit={reset}>
      <div className="notice notice-error">
        <strong>
          {keepCopy
            ? 'This deletes everything in the database. Only the copy kept can bring it back.'
            : 'This deletes everything in the database, and it can’t be undone or recovered.'}
        </strong>
        <ul>
          <li>All {formatNumber(database.entryCount)} stored journal entries. Journals that are no longer in your journal folder (deleted, or from another computer) can’t be read again{database.journalFiles.missing > 0 ? `: ${formatNumber(database.journalFiles.missing)} of them right now` : ''}.</li>
          <li>Your notes ({formatNumber(database.noteCount)}), manual BGS adjustments ({formatNumber(database.bgsAdjustmentCount)}), and hauling projects you made, renamed, finished, or hid ({formatNumber(database.haulingProjectCount)}).</li>
          <li>The BGS tick history ({formatNumber(database.tickCount)} ticks), which can’t be read from journals.</li>
          {database.carrierSnapshotCount > 0 && (
            <li>What was left on your carriers’ trade orders at each market visit ({formatNumber(database.carrierSnapshotCount)}), which can’t be read from journals.</li>
          )}
        </ul>
        Afterwards, the journals still in your journal folder are read again from scratch, which can take several minutes. Settings
        (like the password) are kept.
      </div>
      <label className="checkbox-label">
        <input type="checkbox" checked={keepCopy} onChange={(changeEvent) => setKeepCopy(changeEvent.target.checked)} />
        Keep a copy of the database first (about {formatBytes(database.sizeOnDisk.totalBytes - database.sizeOnDisk.freeBytes - database.sizeOnDisk.walBytes)}, beside it)
      </label>
      {keepCopy && (
        <p className="muted small">
          To go back to the copy later: quit EDJT, delete the database file and any files beside it ending in -wal or -shm, then rename the
          copy to the database’s name.
        </p>
      )}
      {database.resetBlockedReason && <div className="notice notice-warning">{database.resetBlockedReason}</div>}
      <label className="checkbox-label">
        <input type="checkbox" checked={hasAcknowledged} onChange={(changeEvent) => setHasAcknowledged(changeEvent.target.checked)} />
        {keepCopy ? 'I understand that this deletes my data from EDJT.' : 'I understand that this deletes my data permanently.'}
      </label>
      <label>
        <span>Type {confirmation} to confirm</span>
        <input type="text" autoComplete="off" spellCheck={false} value={typed} onChange={(changeEvent) => setTyped(changeEvent.target.value)} />
      </label>
      {needsPassword && (
        <label>
          <span>Password</span>
          <input type="password" autoComplete="current-password" value={currentPassword} onChange={(changeEvent) => setCurrentPassword(changeEvent.target.value)} />
        </label>
      )}
      {error && <div className="notice notice-error">{error}</div>}
      <div className="settings-actions">
        <button type="submit" className="button-danger" disabled={!canReset}>{isResetting ? 'Resetting…' : 'Delete Everything and Read the Journals Again'}</button>
        <button type="button" onClick={onClose} disabled={isResetting}>Cancel</button>
      </div>
    </form>
  );
}

/**
 * Checking GitHub for a newer release (hourly, on the server): turning it on or off, and the last
 * result. A newer release also shows as a banner at the top of every page.
 */
function UpdatesSection({ checkForUpdates, onChanged }) {
  const statusRequest = useApi('/api/status', {}, ['update']);
  const status = statusRequest.data;
  const update = status?.update;
  const [error, setError] = useState(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isChecking, setIsChecking] = useState(false);

  // The result comes back through the "update" live update, which refreshes the status.
  async function checkNow() {
    setIsChecking(true);
    setError(null);
    try {
      await postJson('/api/update/check');
    } catch (checkError) {
      setError(checkError.message);
    } finally {
      setIsChecking(false);
    }
  }

  async function setCheckForUpdates(isOn) {
    setIsSaving(true);
    setError(null);
    try {
      await fetchJson('/api/settings', { method: 'PATCH', body: { checkForUpdates: isOn } });
      await onChanged();
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Section
      id="settings-updates"
      title="Updates"
      actions={update?.isNewer ? <Badge tone="warning">Update available</Badge> : null}
      description="EDJT can check GitHub once an hour for a newer release, and say so at the top of the dashboard. Nothing is sent besides the request itself, and updates are never installed by themselves."
    >
      <div className="settings-form">
        <label className="checkbox-label">
          <input type="checkbox" checked={checkForUpdates} disabled={isSaving} onChange={(changeEvent) => setCheckForUpdates(changeEvent.target.checked)} />
          Automatically check for updates
        </label>
        {status && (
          <KeyValueList items={[
            { label: 'This Version', value: status.version },
            (checkForUpdates || update) && { label: 'Latest Release', value: describeLatestRelease(update) },
            (checkForUpdates || update) && { label: 'Last Checked', value: update ? formatDateTime(update.checkedAt) : 'Not yet' },
          ]} />
        )}
        {/* Asked for, so it checks even with the automatic checks turned off. */}
        <div className="settings-actions">
          <button type="button" disabled={isChecking} onClick={checkNow}>{isChecking ? 'Checking…' : 'Check Now'}</button>
          {update?.isNewer && <a className="button" href={update.url} target="_blank" rel="noreferrer">Download {update.latestVersion}</a>}
        </div>
        {error && <div className="notice notice-error">{error}</div>}
      </div>
    </Section>
  );
}

/**
 * Recording chat (the recordChat setting), in the Database section since it's about what's stored.
 * Turning it off removes the chat already stored, so it asks first; turned back on, chat is
 * recorded from then on.
 */
function ChatRecordingSetting({ recordChat, onChanged }) {
  const statusRequest = useApi('/api/status', {}, ['chat']);
  const removal = statusRequest.data?.chat?.removal;
  // The live state, so a change made elsewhere (another device, --no-chat) shows without reloading.
  const isRecorded = statusRequest.data?.chat?.isRecorded ?? recordChat;
  const [isConfirmingOff, setIsConfirmingOff] = useState(false);
  const [error, setError] = useState(null);
  const [isSaving, setIsSaving] = useState(false);

  async function setRecordChat(isOn) {
    setIsSaving(true);
    setError(null);
    try {
      await fetchJson('/api/settings', { method: 'PATCH', body: { recordChat: isOn } });
      setIsConfirmingOff(false);
      await onChanged();
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setIsSaving(false);
    }
  }

  return (
    // The Chat page links here (#/settings/chat) while chat recording is off.
    <div id="settings-chat" className="settings-form chat-recording-setting">
      <label className="checkbox-label">
        <input
          type="checkbox"
          checked={isRecorded}
          disabled={isSaving || isConfirmingOff}
          onChange={(changeEvent) => (changeEvent.target.checked ? setRecordChat(true) : setIsConfirmingOff(true))}
        />
        Record chat messages
      </label>
      <p className="muted small">
        Messages from other players and NPCs, and those you sent, for the Chat page. After long combat sessions, NPC chatter can be most of
        the database; with this off, chat isn’t kept.
      </p>
      {isConfirmingOff && (
        <div className="notice notice-warning">
          Turning chat recording off removes all the chat stored so far, and the Chat page goes from the sidebar. Pirate cargo scans
          are kept, for the combat stats. Turned back on, chat is recorded from then on: what was removed only comes back by resetting
          the database, and only from journals still in your journal folder.
          <div className="settings-actions">
            <button type="button" className="button-danger" disabled={isSaving} onClick={() => setRecordChat(false)}>
              {isSaving ? 'Turning Off…' : 'Turn Off and Remove Chat'}
            </button>
            <button type="button" disabled={isSaving} onClick={() => setIsConfirmingOff(false)}>Cancel</button>
          </div>
        </div>
      )}
      {removal?.isRemoving && (
        <p className="muted small">Removing stored chat: {formatNumber(removal.removedCount)} of {formatNumber(removal.totalCount)} ({removal.percent}%).</p>
      )}
      {error && <div className="notice notice-error">{error}</div>}
    </div>
  );
}

function describeLatestRelease(update) {
  if (!update) return '—';
  if (!update.latestVersion) return 'None published yet';
  return update.isNewer ? `${update.latestVersion} (available)` : `${update.latestVersion} (up to date)`;
}

const MIN_PASSWORD_LENGTH = 8;

function PasswordSection({ hasPassword, isLocal, isSecure, onChanged }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [message, setMessage] = useState(null);
  const [isSaving, setIsSaving] = useState(false);
  // From another device, changing or removing the password needs the current one.
  const needsCurrent = hasPassword && !isLocal;

  const problem = newPassword.length > 0 && newPassword.length < MIN_PASSWORD_LENGTH ? `At least ${MIN_PASSWORD_LENGTH} characters.` : null;
  const canSave = newPassword.length >= MIN_PASSWORD_LENGTH && (!needsCurrent || currentPassword) && !isSaving;

  async function run(action, successText) {
    setIsSaving(true);
    setMessage(null);
    try {
      await action();
      setCurrentPassword('');
      setNewPassword('');
      setMessage({ tone: 'info', text: successText });
      await onChanged();
    } catch (error) {
      setMessage({ tone: 'error', text: error.message });
    } finally {
      setIsSaving(false);
    }
  }

  function savePassword(submitEvent) {
    submitEvent.preventDefault();
    run(
      () => putJson('/api/settings/password', { newPassword, currentPassword: needsCurrent ? currentPassword : undefined }),
      hasPassword ? 'Password changed. Other devices need to log in again.' : 'Password set. Other devices can now log in with it.',
    );
  }

  function logOut() {
    postJson('/api/auth/logout', {}).then(() => window.location.reload());
  }

  function removePassword() {
    if (!window.confirm('Remove the password? Other devices won’t be able to use EDJT until one is set again.')) return;
    run(
      () => fetchJson('/api/settings/password', { method: 'DELETE', body: needsCurrent ? { currentPassword } : {} }),
      'Password removed. Other devices can no longer use EDJT.',
    );
  }

  return (
    <Section
      id="settings-password"
      title="Password"
      actions={<Badge tone={hasPassword ? 'live' : 'neutral'}>{hasPassword ? 'Set' : 'Not set'}</Badge>}
      description="Other devices (a phone, another computer) log in with this password to use the dashboard. On the computer running EDJT it's never asked. Without one, other devices can't use EDJT."
    >
      {/* Secure: this computer, or HTTPS (see the server's auth.mjs). Elsewhere the server refuses
          password changes, so there's no form, only logging out. */}
      {!isSecure ? (
        <div className="settings-form">
          <p className="notice notice-warning">
            Your connection to EDJT isn’t encrypted, so the password can only be changed on the computer running EDJT, or over HTTPS.
          </p>
          <div className="settings-actions">
            <button type="button" onClick={logOut}>Log Out</button>
          </div>
        </div>
      ) : (
        <form className="settings-form" onSubmit={savePassword}>
          {needsCurrent && (
            <label>
              <span>Current password</span>
              <input type="password" autoComplete="current-password" value={currentPassword} onChange={(changeEvent) => setCurrentPassword(changeEvent.target.value)} />
            </label>
          )}
          <label>
            <span>{hasPassword ? 'New password' : 'Password'}</span>
            <input type="password" autoComplete="new-password" value={newPassword} onChange={(changeEvent) => setNewPassword(changeEvent.target.value)} />
          </label>
          {problem && <div className="muted small">{problem}</div>}
          {message && <div className={`notice notice-${message.tone}`}>{message.text}</div>}
          <div className="settings-actions">
            <button type="submit" className="button-primary" disabled={!canSave}>{hasPassword ? 'Change Password' : 'Set Password'}</button>
            {hasPassword && (
              <button type="button" onClick={removePassword} disabled={isSaving || (needsCurrent && !currentPassword)}>Remove Password</button>
            )}
            {!isLocal && <button type="button" onClick={logOut}>Log Out</button>}
          </div>
        </form>
      )}
    </Section>
  );
}
