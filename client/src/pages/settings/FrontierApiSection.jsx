import { Fragment, useEffect, useState } from 'react';
import { deleteJson, postJson, putJson } from '../../api.js';
import { copyToClipboard } from '../../clipboard.js';
import CopyIcon from '../../components/CopyIcon.jsx';
import { Badge, Section } from '../../components/ui.jsx';
import { formatBytes, formatDate, formatDateTime, formatRelativeTime } from '../../format.js';
import { useApi } from '../../hooks/use-api.js';
import { FRONTIER_SETTINGS_ELEMENT_ID, formatPlatform, isLoginEndingSoon, useFrontier } from '../../hooks/use-frontier.js';
import { useNow } from '../../hooks/use-now.js';
import { usePendingChange } from '../../hooks/use-reporting.js';
import { formatJournalJson } from '../../journal-json.js';

/**
 * Frontier's API (CAPI): a row per commander with their login (logging in, again, or out), whether
 * EDJT asks for them, and how the last request went; and, folded away, an explorer for asking the
 * API directly and reading its answers. Logging in, and turning it on, only work over a secure
 * connection (this computer, or HTTPS), like reporting's API keys.
 *
 * Logging in opens Frontier's login page in a new tab. On this computer Frontier sends that tab
 * back to EDJT (/frontier/callback), which finishes the login. On another device it sends it to
 * this computer's localhost, which that device can't reach: the address it lands on is pasted in
 * here instead.
 */
export default function FrontierApiSection() {
  const frontierRequest = useFrontier();
  const frontier = frontierRequest.data;
  // The login being done here: { commanderId, authorizeUrl, previousLoggedInAt, previousActivityAt }.
  const [loginFlow, setLoginFlow] = useState(null);
  const [callbackResult] = useState(readCallbackResult);

  return (
    <Section
      id={FRONTIER_SETTINGS_ELEMENT_ID}
      title="Frontier API"
      description="Frontier's Companion API (CAPI) contains information the journal doesn't, such as exact fleet carrier cargo details. Off until you log in to Frontier for a commander. The API Explorer below shows what information it provides."
    >
      {frontierRequest.error && <div className="notice notice-error">{frontierRequest.error.message}</div>}
      {callbackResult && <CallbackNotice result={callbackResult} commanders={frontier?.commanders ?? []} />}
      {frontier && (
        <>
          {frontier.isMock && <p className="notice notice-info">This is a test copy: it logs in to a local stand-in for Frontier, not the real one. Its login page lets you pick how long logins last.</p>}
          {frontier.stoppedReason && <p className="notice notice-error">EDJT has stopped polling Frontier API: {frontier.stoppedReason}</p>}
          {!frontier.isSecure && <p className="notice notice-warning">Your connection to EDJT isn't encrypted. Changing the Frontier API configuration can only be done on the computer running EDJT or over HTTPS.</p>}
          {frontier.commanders.length === 0 ? <p className="muted">No commanders yet.</p> : (
            <div className="table-scroll">
              <table className="data-table frontier-table">
                <thead>
                  <tr>
                    <th>Commander</th>
                    <th>Status</th>
                    <th>Login</th>
                    <th>Polling</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {frontier.commanders.map((commander) => (
                    <Fragment key={commander.id}>
                      <CommanderRow
                        commander={commander}
                        canChange={frontier.isSecure}
                        isLoggingInHere={loginFlow?.commanderId === commander.id}
                        onLoginStarted={setLoginFlow}
                      />
                      {loginFlow?.commanderId === commander.id && (
                        <tr className="reporting-edit-row">
                          <td colSpan={5}>
                            <LoginPanel commander={commander} flow={loginFlow} onClose={() => setLoginFlow(null)} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="muted small">
            Frontier API tokens expire after 25 days or after logging in with EDJT somewhere else (another computer). Only your
            Frontier account number and platform are saved; the login token itself is stored encrypted.
          </p>
          <ApiExplorer frontier={frontier} />
        </>
      )}
    </Section>
  );
}

/** ?frontier=logged-in|error from /frontier/callback, read once and taken off the address. */
function readCallbackResult() {
  const parameters = new URLSearchParams(window.location.search);
  const outcome = parameters.get('frontier');
  if (!outcome) return null;
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.hash}`);
  return { outcome, commanderId: Number(parameters.get('commander')), message: parameters.get('message') };
}

function CallbackNotice({ result, commanders }) {
  const [isDismissed, setIsDismissed] = useState(false);
  if (isDismissed) return null;
  const commander = commanders.find((candidate) => candidate.id === result.commanderId);
  const isLoggedIn = result.outcome === 'logged-in';
  return (
    <div className={`notice ${isLoggedIn ? 'notice-info' : 'notice-error'} frontier-callback-notice`} role="status">
      <span>
        {isLoggedIn
          ? `Logged in to Frontier API${commander ? ` for CMDR ${commander.name}` : ''}. You can close the other EDJT tab if one is still open.`
          : `The Frontier API login didn't work: ${result.message ?? 'no reason given.'}`}
      </span>
      <button type="button" className="link-button" onClick={() => setIsDismissed(true)}>Dismiss</button>
    </div>
  );
}

/**
 * How a commander's Frontier API is doing, as a dot, a label and a short line under it (with the
 * whole message on hover when it's long, as Frontier's refusals are).
 */
function describeFrontierStatus(commander) {
  const activity = commander.lastActivity;
  if (commander.status === 'login-needed') return { tone: 'warning', label: 'Login Needed', detail: commander.loginNeeded?.reason };
  if (commander.status === 'logged-out') return { tone: null, label: 'Not Logged In', detail: null };
  if (!commander.enabled) return { tone: null, label: 'Off', detail: 'Logged in, but EDJT doesn\'t poll Frontier API for this commander.' };
  if (commander.isWaitingForGame) {
    // An Epic login: Frontier answers again once the game runs on the account (frontier-api.mjs).
    return {
      tone: 'warning',
      label: 'Waiting for the Game',
      detail: describeActivity(activity),
      hint: 'Resumes once you play.',
      hintTitle: 'Frontier only answers for an Epic account while the game is running, and for about an hour after.',
      fullMessage: activity?.message,
    };
  }
  if (commander.status === 'problem') {
    const label = { maintenance: 'Frontier API Under Maintenance', refused: 'Frontier API Refused' }[activity?.kind] ?? 'Frontier API Not Answering';
    // Seen with an Epic login that still refreshed: logging in again is the thing to try.
    const hint = activity?.kind === 'refused' ? 'Logging in again may fix it.' : null;
    if (activity?.path && activity.httpStatus) {
      return { tone: 'danger', label, detail: describeActivity(activity), hint, fullMessage: activity.message };
    }
    return { tone: 'danger', label, detail: `${activity?.message ?? ''} ${formatRelativeTime(activity?.at)}`.trim(), hint };
  }
  if (commander.status === 'connected') return { tone: 'live', label: 'Connected', detail: describeActivity(activity) };
  return { tone: null, label: 'Logged In', detail: 'Not checked with Frontier API since EDJT started.' };
}

function describeActivity(activity) {
  if (!activity) return null;
  const when = formatRelativeTime(activity.at);
  if (activity.action === 'query') return `${activity.path} answered ${activity.httpStatus} ${when}`;
  if (activity.action === 'login') return `Logged in ${when}`;
  return `Login refreshed ${when}`;
}

function StatusLabel({ commander }) {
  const status = describeFrontierStatus(commander);
  return (
    <div className="frontier-status">
      <span className="frontier-status-label">
        <span className={`status-dot ${status.tone ? `status-dot-${status.tone}` : 'status-dot-off'}`} />
        {status.label}
      </span>
      {status.detail && <span className="muted small" title={status.fullMessage ?? undefined}>{status.detail}</span>}
      {status.hint && <span className="muted small" title={status.hintTitle ?? undefined}>{status.hint}</span>}
    </div>
  );
}

function CommanderRow({ commander, canChange, isLoggingInHere, onLoginStarted }) {
  const [error, setError] = useState(null);
  const [isBusy, setIsBusy] = useState(false);
  const { isPending: isSaving, run } = usePendingChange(String(commander.enabled));
  const [chosenEnabled, setChosenEnabled] = useState(commander.enabled);
  const now = useNow(60 * 1000);
  const isEndingSoon = isLoginEndingSoon(commander, now);

  async function setEnabled(isEnabled) {
    setChosenEnabled(isEnabled);
    setError(await run(() => putJson(`/api/frontier/commanders/${commander.id}`, { enabled: isEnabled })));
  }

  async function startLogin() {
    setError(null);
    // Opened now, while the click still allows a new tab; it's sent to Frontier once EDJT answers.
    const loginTab = window.open('', '_blank');
    setIsBusy(true);
    try {
      const { authorizeUrl, returnAddress } = await postJson(`/api/frontier/commanders/${commander.id}/login`);
      if (loginTab) {
        loginTab.opener = null;
        loginTab.location.href = authorizeUrl;
      }
      onLoginStarted({
        commanderId: commander.id,
        authorizeUrl,
        returnAddress,
        wasTabOpened: Boolean(loginTab),
        previousLoggedInAt: commander.login?.loggedInAt ?? null,
        previousActivityAt: commander.lastActivity?.at ?? null,
      });
    } catch (loginError) {
      loginTab?.close();
      setError(loginError.message);
    } finally {
      setIsBusy(false);
    }
  }

  async function logOut() {
    if (!window.confirm(`Log CMDR ${commander.name} out of Frontier API? EDJT forgets the login; Frontier keeps EDJT's approval until you remove it on Frontier's site.`)) return;
    setIsBusy(true);
    try {
      await postJson(`/api/frontier/commanders/${commander.id}/logout`);
    } catch (logoutError) {
      setError(logoutError.message);
    } finally {
      setIsBusy(false);
    }
  }

  // A refused request with a working login is offered a new login too.
  const needsLogin = commander.status === 'logged-out' || commander.status === 'login-needed'
    // Not an Epic login waiting for the game: logging in again doesn't help there.
    || (commander.status === 'problem' && commander.lastActivity?.kind === 'refused' && !commander.isWaitingForGame);
  const loginTitle = !canChange ? 'Only on the computer running EDJT or over HTTPS' : undefined;
  return (
    <tr>
      <td>CMDR {commander.name}</td>
      <td><StatusLabel commander={commander} /></td>
      <td>
        {commander.login ? (
          <div className="frontier-status">
            <span>{formatPlatform(commander.login.platform)} Account</span>
            <span className={`small ${isEndingSoon ? 'text-warning' : 'muted'}`} title={`Logged in ${formatDateTime(commander.login.loggedInAt)}; Frontier API tokens expire after 25 days`}>
              {commander.status === 'login-needed' ? `Expired ${formatRelativeTime(commander.loginNeeded?.at)}` : `Expires ${formatDate(commander.login.endsAt)} (${formatRelativeTime(commander.login.endsAt)})`}
            </span>
          </div>
        ) : <span className="muted">—</span>}
      </td>
      <td>
        {commander.login ? (
          <label className="checkbox-label" title={!canChange ? loginTitle :`EDJT ${commander.enabled ? 'polls' : 'doesn\'t poll'} Frontier API for CMDR ${commander.name}`}>
            <input
              type="checkbox"
              checked={isSaving ? chosenEnabled : commander.enabled}
              disabled={isSaving || !canChange}
              onChange={(changeEvent) => setEnabled(changeEvent.target.checked)}
            />
            {isSaving ? <span className="muted">Saving…</span> : (commander.enabled ? 'On' : 'Off')}
          </label>
        ) : <span className="muted">—</span>}
      </td>
      <td>
        <div className="settings-actions frontier-actions">
          {!commander.canLogIn ? (
            <span className="muted small" title="A login is matched to the commander by the Frontier ID their journals give">No Frontier ID in the journals</span>
          ) : (
            <>
              {(needsLogin || isEndingSoon) && (
                <button type="button" className={needsLogin ? 'button-primary' : undefined} disabled={!canChange || isBusy || isLoggingInHere} title={loginTitle} onClick={startLogin}>
                  {commander.status === 'logged-out' ? 'Log In' : 'Log In Again'}
                </button>
              )}
              {commander.login && (
                <button type="button" disabled={!canChange || isBusy} title={loginTitle} onClick={logOut}>Log Out</button>
              )}
            </>
          )}
          {error && <span className="text-danger small" title={error}>{error}</span>}
        </div>
      </td>
    </tr>
  );
}

/**
 * A login under way: what to do in Frontier's tab, and where to paste the address it ends on if it
 * doesn't come back by itself. Closes itself once the summary shows the new login.
 */
function LoginPanel({ commander, flow, onClose }) {
  const returnHost = new URL(flow.returnAddress).host;
  // The forwarding page only sends a login on to localhost by itself; anywhere else, it asks first.
  const isThisComputer = new URL(flow.returnAddress).hostname === 'localhost';
  const [address, setAddress] = useState('');
  const [error, setError] = useState(null);
  const [isSending, setIsSending] = useState(false);
  const isDone = Boolean(commander.login?.loggedInAt) && commander.login.loggedInAt !== flow.previousLoggedInAt && commander.status !== 'login-needed';
  const failure = commander.lastActivity?.action === 'login' && !commander.lastActivity.ok && commander.lastActivity.at !== flow.previousActivityAt
    ? commander.lastActivity.message
    : null;

  useEffect(() => {
    if (!isDone) return undefined;
    const timer = setTimeout(onClose, 4000);
    return () => clearTimeout(timer);
  }, [isDone, onClose]);

  async function finish(submitEvent) {
    submitEvent.preventDefault();
    setIsSending(true);
    setError(null);
    try {
      await postJson('/api/frontier/login/complete', { address });
      setAddress('');
    } catch (sendError) {
      setError(sendError.message);
    } finally {
      setIsSending(false);
    }
  }

  async function cancel() {
    await deleteJson(`/api/frontier/commanders/${commander.id}/login`).catch(() => {});
    onClose();
  }

  if (isDone) {
    return <div className="notice notice-info">Logged in to Frontier API for CMDR {commander.name} ({formatPlatform(commander.login.platform)} Account).</div>;
  }
  return (
    <form className="reporting-details frontier-login-panel" onSubmit={finish}>
      <strong>Logging in to Frontier API for CMDR {commander.name}</strong>
      <ol className="frontier-login-steps">
        <li>
          {flow.wasTabOpened ? 'Frontier\'s login page opened in a new tab' : 'Open Frontier\'s login page'}{' '}
          (<a href={flow.authorizeUrl} target="_blank" rel="noopener noreferrer">{flow.wasTabOpened ? 'open it again' : 'open it'}</a>).
          Log in with CMDR {commander.name}'s account and approve EDJT.
        </li>
        <li>
          Frontier sends that tab to EDJT's login page on GitHub, which passes it back to EDJT (<code>{returnHost}</code>)
          {isThisComputer ? '' : ' once you confirm that\'s your EDJT'}, and the login finishes by itself.
        </li>
        <li>If it doesn't, copy the whole address that tab ends on from its address bar, and paste it here:</li>
      </ol>
      <div className="reporting-fields">
        <label className="frontier-paste-field">
          <span>Address After Approving</span>
          <input type="text" value={address} spellCheck={false} placeholder="https://…?code=…&state=…" disabled={isSending} onChange={(changeEvent) => setAddress(changeEvent.target.value)} />
        </label>
      </div>
      {(error ?? failure) && <div className="notice notice-error">{error ?? failure}</div>}
      <div className="settings-actions">
        <button type="submit" className="button-primary" disabled={isSending || !address.trim()}>Finish Login</button>
        <button type="button" onClick={cancel}>Cancel</button>
      </div>
      <p className="muted small">The login attempt expires if it isn't finished within 10 minutes.</p>
    </form>
  );
}

/**
 * Asking the API directly and reading its answers (kept in memory, the last 30 per commander):
 * for working out what it gives before the other pages use it. Folded away by default.
 */
function ApiExplorer({ frontier }) {
  // Any commander with a login, so answers already kept can still be read once a login has ended.
  const usable = frontier.commanders.filter((commander) => commander.login);
  const [chosenCommanderId, setChosenCommanderId] = useState(null);
  const commander = usable.find((candidate) => candidate.id === chosenCommanderId) ?? usable[0] ?? null;
  const cantAskReason = !commander ? null
    : commander.status === 'login-needed' ? `CMDR ${commander.name}'s login has expired: log in again to ask.`
    : !commander.enabled ? `The Frontier API is off for CMDR ${commander.name}.`
    : null;
  const [path, setPath] = useState(frontier.queryPaths[0].path);
  const [journalDate, setJournalDate] = useState('');
  const [error, setError] = useState(null);
  const [isSending, setIsSending] = useState(false);
  const [shownResponseId, setShownResponseId] = useState(null);
  const responsesRequest = useApi(commander ? `/api/frontier/commanders/${commander.id}/responses` : null, {}, ['frontier']);
  const responses = responsesRequest.data?.responses ?? [];
  const now = useNow(1000);

  const pathInfo = frontier.queryPaths.find((entry) => entry.path === path);
  const fullPath = pathInfo?.takesDate && journalDate ? `${path}/${journalDate.replaceAll('-', '/')}` : path;
  const lastAsked = Date.parse(commander?.lastQueries?.[path] ?? '');
  const waitSeconds = Number.isFinite(lastAsked) ? Math.ceil((lastAsked + frontier.queryCooldownSeconds * 1000 - now) / 1000) : 0;

  async function send(submitEvent) {
    submitEvent.preventDefault();
    setIsSending(true);
    setError(null);
    try {
      const record = await postJson(`/api/frontier/commanders/${commander.id}/query`, { path: fullPath });
      setShownResponseId(record.id);
    } catch (sendError) {
      setError(sendError.message);
    } finally {
      setIsSending(false);
    }
  }

  return (
    <details className="details frontier-explorer">
      <summary>API Explorer</summary>
      <p className="muted small">
        Sends a request to Frontier API directly and shows the exact response, headers included. Each endpoint can be requested once a minute per
        commander. Responses are kept until EDJT restarts (the newest 30 per commander, with bodies for the newest up to 20 MB in all).
      </p>
      {usable.length === 0 ? <p className="muted">Log in to Frontier API for a commander to use the explorer.</p> : (
        <form className="frontier-query-form" onSubmit={send}>
          <label>
            <span>Commander</span>
            <select value={commander.id} onChange={(changeEvent) => {
              setChosenCommanderId(Number(changeEvent.target.value));
              setShownResponseId(null);
              setError(null);
            }}>
              {usable.map((candidate) => <option key={candidate.id} value={candidate.id}>CMDR {candidate.name}</option>)}
            </select>
          </label>
          <label>
            <span>Endpoint</span>
            <select value={path} onChange={(changeEvent) => setPath(changeEvent.target.value)}>
              {frontier.queryPaths.map((entry) => <option key={entry.path} value={entry.path}>{entry.path}</option>)}
            </select>
          </label>
          {pathInfo?.takesDate && (
            <label>
              <span>Day (empty for today)</span>
              <input type="date" value={journalDate} onChange={(changeEvent) => setJournalDate(changeEvent.target.value)} />
            </label>
          )}
          <button type="submit" className="button-primary" disabled={isSending || waitSeconds > 0 || Boolean(cantAskReason)} title={cantAskReason ?? undefined}>
            {isSending ? 'Requesting…' : waitSeconds > 0 ? `Again in ${waitSeconds} s` : `GET ${fullPath}`}
          </button>
          {pathInfo && <p className="muted small frontier-path-description">{pathInfo.description}</p>}
          {cantAskReason && <p className="text-warning small frontier-path-description">{cantAskReason}</p>}
        </form>
      )}
      {error && <div className="notice notice-error">{error}</div>}
      {responses.length > 0 && (
        <div className="table-scroll">
          <table className="data-table frontier-responses">
            <thead>
              <tr><th>Asked</th><th>Endpoint</th><th>Status</th><th className="align-right">Took</th><th className="align-right">Size</th></tr>
            </thead>
            <tbody>
              {responses.map((response) => (
                <tr key={response.id} className={response.id === shownResponseId ? 'is-selected' : undefined}>
                  <td><button type="button" className="link-button" onClick={() => setShownResponseId(response.id === shownResponseId ? null : response.id)}>{formatDateTime(response.requestedAt)}</button></td>
                  <td><code>{response.path}</code></td>
                  <td><HttpStatusBadge status={response.httpStatus} /></td>
                  <td className="align-right">{(response.durationMs / 1000).toFixed(1)} s</td>
                  <td className="align-right">{formatBytes(response.size)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {shownResponseId !== null && <ResponseView responseId={shownResponseId} />}
    </details>
  );
}

function HttpStatusBadge({ status }) {
  const tone = status >= 500 || status === 418 ? 'danger' : status >= 400 ? 'warning' : status === 200 ? 'live' : 'info';
  return <Badge tone={tone}>{status}</Badge>;
}

/** One kept answer: its status, headers and body (JSON laid out, every number as sent). */
function ResponseView({ responseId }) {
  // A kept answer never changes, so no live refresh.
  const responseRequest = useApi(`/api/frontier/responses/${responseId}`, {}, []);
  const record = responseRequest.data;
  // What the copy button says (its tooltip, and to screen readers); a tick shows once copied.
  const [copyLabel, setCopyLabel] = useState('Copy');

  if (responseRequest.error) return <div className="notice notice-error">{responseRequest.error.message}</div>;
  if (!record) return <p className="muted">Loading…</p>;
  const body = record.contentType?.includes('json') ? formatJournalJson(record.body) : record.body;

  // The body as shown (JSON laid out), then the label goes back to Copy.
  async function copyBody() {
    setCopyLabel(await copyToClipboard(body) ? 'Copied' : 'Couldn\'t copy');
    setTimeout(() => setCopyLabel('Copy'), 2000);
  }
  return (
    <div className="frontier-response">
      <div className="frontier-response-header">
        <strong><code>GET {record.path}</code></strong>
        <HttpStatusBadge status={record.httpStatus} />
        <span className="muted small">
          {record.statusText} · {formatDateTime(record.requestedAt)} · {(record.durationMs / 1000).toFixed(1)} s · {formatBytes(record.size)}
          {record.isCut && ' · cut short (too long to keep whole)'}
        </span>
      </div>
      <details className="details">
        <summary>Headers ({Object.keys(record.headers).length})</summary>
        <pre className="json-block">{Object.entries(record.headers).map(([name, value]) => `${name}: ${value}`).join('\n')}</pre>
      </details>
      {record.isBodyDropped ? (
        <p className="muted">Body no longer kept: only the newest bodies are, up to 20 MB in all.</p>
      ) : record.body ? (
        // The button sits on the body's corner, outside the part that scrolls, so it stays put.
        <div className="frontier-response-body-wrap">
          <pre className="json-block frontier-response-body">{body}</pre>
          <button type="button" className="frontier-copy-button" title={copyLabel} aria-label={copyLabel} onClick={copyBody}>
            <CopyIcon isDone={copyLabel === 'Copied'} />
          </button>
        </div>
      ) : <p className="muted">No body ({record.httpStatus === 204 ? 'nothing to send' : 'empty'}).</p>}
    </div>
  );
}
