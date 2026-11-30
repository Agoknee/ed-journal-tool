import { Fragment, useState } from 'react';
import { fetchJson, putJson } from '../../api.js';
import { ReportingPanel } from '../../components/ReportingControls.jsx';
import { Badge, Section } from '../../components/ui.jsx';
import { usePendingChange, useReporting } from '../../hooks/use-reporting.js';
import { describePaused } from '../../reporting-text.js';

/** In the row being edited, the pause controls rather than a service's key. */
const PAUSE = 'pause';

/**
 * Reporting to EDDN, Inara and EDSM: a row per commander with a column per service (on or off,
 * and the API key and name it needs) and what's paused. Everything starts off. Services and keys
 * can only be changed over a private connection: on the computer running EDJT, or over HTTPS
 * through a trusted reverse proxy (EDJT's own connection to other devices isn't encrypted).
 * Pausing works anywhere, here or on the commander's card.
 */
export default function ReportingSection() {
  const reportingRequest = useReporting();
  const reporting = reportingRequest.data;
  // The service whose key or name is being edited: { commanderId, serviceName }.
  const [editing, setEditing] = useState(null);

  return (
    <Section
      id="settings-reporting"
      title="Reporting"
      description="Send new journal entries to EDDN and to your Inara and EDSM profiles. Each service is off until turned on for a commander, and nothing from before then is sent."
    >
      {reportingRequest.error && <div className="notice notice-error">{reportingRequest.error.message}</div>}
      {reporting && (
        <>
          {reporting.isMock && <p className="notice notice-info">This is a test copy: reports go to the local stand-ins, not to the real services.</p>}
          {!reporting.canChangeServices && <p className="notice notice-warning">Services and API keys can only be changed on the computer running EDJT, or over HTTPS. Pausing works from here.</p>}
          <dl className="reporting-service-list">
            {reporting.services.map((service) => (
              <Fragment key={service.name}>
                <dt>{service.title}{!service.isSending && <Badge tone="neutral" title="It can be set up, but EDJT doesn’t send to it yet.">Not sending yet</Badge>}</dt>
                <dd className="muted small">{service.description}</dd>
              </Fragment>
            ))}
          </dl>
          <p className="muted small">
            Don’t turn on a service here that another tool (EDMC, EDDiscovery, EDDI) already sends to for that commander, or everything
            is sent twice. API keys are stored encrypted and never shown again.
          </p>
          {reporting.commanders.length === 0 ? <p className="muted">No commanders yet.</p> : (
            <div className="table-scroll">
              <table className="data-table reporting-table">
                <thead>
                  <tr>
                    <th>Commander</th>
                    {reporting.services.map((service) => <th key={service.name}>{service.title}</th>)}
                    <th>Paused</th>
                  </tr>
                </thead>
                <tbody>
                  {reporting.commanders.map((commander) => {
                    const editedService = editing?.commanderId === commander.id ? reporting.services.find((service) => service.name === editing.serviceName) : null;
                    const isEditingPause = editing?.commanderId === commander.id && editing.serviceName === PAUSE;
                    return (
                      <Fragment key={commander.id}>
                        <tr>
                          <td>CMDR {commander.name}</td>
                          {reporting.services.map((service) => (
                            <td key={service.name}>
                              <ServiceCell
                                commander={commander}
                                service={service}
                                canChange={reporting.canChangeServices}
                                isEditing={editedService?.name === service.name}
                                onEdit={() => setEditing(editedService?.name === service.name ? null : { commanderId: commander.id, serviceName: service.name })}
                              />
                            </td>
                          ))}
                          <td>
                            {reporting.services.some((service) => commander.services[service.name].enabled) ? (
                              <button
                                type="button"
                                className="reporting-pause-button"
                                aria-expanded={isEditingPause}
                                onClick={() => setEditing(isEditingPause ? null : { commanderId: commander.id, serviceName: PAUSE })}
                              >
                                <span className={`status-dot status-dot-${commander.paused.length > 0 ? 'warning' : 'live'}`} />
                                {describePaused(commander.paused)}
                              </button>
                            ) : <span className="muted">—</span>}
                          </td>
                        </tr>
                        {isEditingPause && (
                          <tr className="reporting-edit-row">
                            <td colSpan={reporting.services.length + 2}>
                              <ReportingPanel reporting={reporting} commander={commander} showSettingsLink={false} />
                              <div className="settings-actions"><button type="button" onClick={() => setEditing(null)}>Close</button></div>
                            </td>
                          </tr>
                        )}
                        {editedService && (
                          <tr className="reporting-edit-row">
                            <td colSpan={reporting.services.length + 2}>
                              <ServiceDetails commander={commander} service={editedService} canChange={reporting.canChangeServices} onClose={() => setEditing(null)} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Section>
  );
}

/** A service's on/off switch for a commander, and what it still needs (its key, a name). */
function ServiceCell({ commander, service, canChange, isEditing, onEdit }) {
  const state = commander.services[service.name];
  const [error, setError] = useState(null);
  // The value just chosen is shown (with the box disabled) until the refreshed summary has it.
  const { isPending: isSaving, run } = usePendingChange(String(state.enabled));
  const [chosenEnabled, setChosenEnabled] = useState(state.enabled);

  async function setEnabled(isEnabled) {
    setChosenEnabled(isEnabled);
    setError(null);
    setError(await run(() => putJson(`/api/reporting/commanders/${commander.id}/services/${service.name}`, { enabled: isEnabled })));
  }

  const needsDetails = service.needsApiKey || service.serviceNameLabel;
  const missing = [
    service.serviceNameLabel && !state.serviceName && service.serviceNameLabel,
    service.needsApiKey && !state.hasApiKey && 'API key',
  ].filter(Boolean);
  // Turning on needs what the service sends with (the server checks too); off always works.
  const canTurnOn = missing.length === 0;
  const title = !state.enabled && !canTurnOn
    ? `Add the ${service.title} ${missing.join(' and ')} first`
    : `Sending to ${service.title} is ${state.enabled ? 'on' : 'off'}`;
  return (
    <div className="reporting-cell">
      <label className="checkbox-label" title={title}>
        <input
          type="checkbox"
          checked={isSaving ? chosenEnabled : state.enabled}
          disabled={!canChange || isSaving || (!state.enabled && !canTurnOn)}
          onChange={(changeEvent) => setEnabled(changeEvent.target.checked)}
        />
        {isSaving ? <span className="muted">Saving…</span> : (state.enabled ? 'On' : 'Off')}
      </label>
      {/* Keys and names can only be changed over a private connection; elsewhere there's nothing to open. */}
      {needsDetails && canChange && (
        <button type="button" className={`link-button${isEditing ? ' is-active' : ''}`} onClick={onEdit}>
          {missing.length > 0 ? `Add ${missing.includes('API key') ? 'Key' : 'Name'}` : 'Key Set'}
        </button>
      )}
      {state.error && <span className="text-danger small" title={state.error}>Stopped</span>}
      {error && <span className="text-danger small" title={error}>Couldn’t save</span>}
    </div>
  );
}

/** Editing a service's API key and name for a commander, under the commander's row. */
function ServiceDetails({ commander, service, canChange, onClose }) {
  const state = commander.services[service.name];
  const [apiKey, setApiKey] = useState('');
  const [serviceName, setServiceName] = useState(state.serviceName ?? '');
  const [error, setError] = useState(null);
  const [isSaving, setIsSaving] = useState(false);
  const basePath = `/api/reporting/commanders/${commander.id}/services/${service.name}`;
  const isDisabled = !canChange || isSaving;

  async function run(action) {
    setIsSaving(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (saveError) {
      setError(saveError.message);
      return false;
    } finally {
      setIsSaving(false);
    }
  }

  async function save(submitEvent) {
    submitEvent.preventDefault();
    const isSaved = await run(async () => {
      if (service.serviceNameLabel && serviceName.trim() !== (state.serviceName ?? '')) await putJson(basePath, { serviceName });
      if (apiKey.trim()) await putJson(`${basePath}/api-key`, { apiKey });
    });
    if (isSaved) setApiKey('');
  }

  const hasChanges = Boolean(apiKey.trim()) || (service.serviceNameLabel && serviceName.trim() !== (state.serviceName ?? ''));
  return (
    <form className="reporting-details" onSubmit={save}>
      <strong>{service.title} for CMDR {commander.name}</strong>
      {state.error && <div className="notice notice-error">Stopped: {state.error}</div>}
      <div className="reporting-fields">
        {service.serviceNameLabel && (
          <label>
            <span>{service.serviceNameLabel}</span>
            <input type="text" value={serviceName} disabled={isDisabled} spellCheck={false} onChange={(changeEvent) => setServiceName(changeEvent.target.value)} />
          </label>
        )}
        {service.needsApiKey && (
          <label>
            <span>API key {state.hasApiKey ? <Badge tone="live">Set</Badge> : <Badge tone="neutral">Not set</Badge>}</span>
            <input
              type="password"
              autoComplete="off"
              placeholder={state.hasApiKey ? 'Enter a new key to replace it' : 'Paste the API key'}
              value={apiKey}
              disabled={isDisabled}
              onChange={(changeEvent) => setApiKey(changeEvent.target.value)}
            />
          </label>
        )}
      </div>
      {error && <div className="notice notice-error">{error}</div>}
      <div className="settings-actions">
        <button type="submit" className="button-primary" disabled={isDisabled || !hasChanges}>Save</button>
        {state.hasApiKey && (
          <button type="button" disabled={isDisabled} onClick={() => {
            if (window.confirm(`Remove the ${service.title} API key for CMDR ${commander.name}?`)) run(() => fetchJson(`${basePath}/api-key`, { method: 'DELETE' }));
          }}>Remove Key</button>
        )}
        <button type="button" onClick={onClose}>Close</button>
      </div>
    </form>
  );
}
