import { useEffect, useRef, useState } from 'react';
import { postJson } from '../api.js';
import { formatNumber, formatRelativeTime } from '../format.js';
import {
  commanderCardHref, REPORTING_SETTINGS_ELEMENT_ID, REPORTING_SETTINGS_HREF, scrollToLinkTarget, showCommanderCard,
} from '../commander-links.js';
import { usePendingChange, useReporting } from '../hooks/use-reporting.js';
import { CATEGORY_DETAILS, CATEGORY_LABELS } from '../reporting-text.js';

/**
 * Reporting to EDDN, Inara and EDSM (src/reporting), where it's used day to day: a status dot on
 * each commander's card with pausing and resuming, and a banner for what needs a decision (a
 * catch-up, a pause, a stopped service). Turning services on and their API keys are in Settings.
 */


/** The services turned on for a commander, with their state, or [] when none is. */
function enabledServices(reporting, commander) {
  return reporting.services
    .filter((service) => commander.services[service.name]?.enabled)
    .map((service) => ({ ...service, ...commander.services[service.name] }));
}

/** green: sending; amber: paused or waiting on a catch-up; red: a service stopped. */
function commanderTone(reporting, commander) {
  const services = enabledServices(reporting, commander);
  if (services.some((service) => service.error || service.stoppedReason)) return 'danger';
  if (commander.paused.length > 0 || commander.catchUp.count > 0) return 'warning';
  return 'live';
}

/** What pausing, resuming and a catch-up decision change, to know when the summary shows it. */
function commanderSnapshot(commander) {
  return JSON.stringify([commander.paused, commander.heldWhilePaused, commander.catchUp]);
}

async function changeReporting(path, body) {
  await postJson(`/api/reporting/commanders/${path}`, body);
}

/**
 * The reporting button in a commander card's header (a status dot and "Reporting"), opening a
 * panel with what's sent and paused. Nothing shows for a commander without any service turned on,
 * nor for an offline one whose reporting is fine: a green dot there read as the game running. An
 * offline commander's button stays when it needs attention (paused, a catch-up, a service stopped).
 */
export function ReportingStatusButton({ commanderId, isOnline = false }) {
  const reportingRequest = useReporting();
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return undefined;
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

  const reporting = reportingRequest.data;
  const commander = reporting?.commanders.find((candidate) => candidate.id === commanderId);
  if (!commander || enabledServices(reporting, commander).length === 0) return null;
  const tone = commanderTone(reporting, commander);
  if (!isOnline && tone === 'live') return null;
  const label = { live: 'Reporting: sending', warning: 'Reporting: paused or waiting', danger: 'Reporting: stopped' }[tone];

  return (
    <div className="reporting-status" ref={containerRef}>
      <button type="button" className="reporting-status-button" title={`${isOnline ? 'Online. ' : ''}${label}. Click to pause or resume.`} aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>
        <span className={`status-dot status-dot-${tone}`} />
        Reporting
      </button>
      {isOpen && <div className="reporting-popover"><ReportingPanel reporting={reporting} commander={commander} /></div>}
    </div>
  );
}

/** What's sent for a commander, and pausing and resuming it (also shown in Settings). */
export function ReportingPanel({ reporting, commander, showSettingsLink = true }) {
  const [error, setError] = useState(null);
  const { isPending: isBusy, run: runChange } = usePendingChange(commanderSnapshot(commander));

  async function run(path, body) {
    setError(null);
    setError(await runChange(() => changeReporting(path, body)));
  }

  const services = enabledServices(reporting, commander);
  const pausedCategories = new Set(commander.paused);
  const totalHeld = Object.values(commander.heldWhilePaused).reduce((total, count) => total + count, 0);
  return (
    <div className="reporting-panel" role="group" aria-label={`Reporting for CMDR ${commander.name}`}>
      <div className="reporting-panel-top">
        <ul className="reporting-services">
          {services.map((service) => (
            <li key={service.name}>
              <strong>{service.title}</strong>{' '}
              <span className={service.error || service.stoppedReason ? 'text-danger' : 'muted'}>{describeService(service)}</span>
            </li>
          ))}
        </ul>
        <div className="reporting-pause-all">
          {pausedCategories.size < 3 && (
            <button type="button" disabled={isBusy} onClick={() => run(`${commander.id}/pause`, { categories: Object.keys(CATEGORY_LABELS) })}>Pause Everything</button>
          )}
          {pausedCategories.size === 3 && totalHeld === 0 && (
            <button type="button" disabled={isBusy} onClick={() => run(`${commander.id}/resume`, { categories: Object.keys(CATEGORY_LABELS), held: 'discard' })}>Resume Everything</button>
          )}
          {pausedCategories.size === 3 && totalHeld > 0 && (
            <>
              <button type="button" disabled={isBusy} title="Resume everything, and send what was held" onClick={() => run(`${commander.id}/resume`, { categories: Object.keys(CATEGORY_LABELS), held: 'send' })}>Resume & Send All</button>
              <button type="button" disabled={isBusy} title="Resume everything, and discard what was held" onClick={() => run(`${commander.id}/resume`, { categories: Object.keys(CATEGORY_LABELS), held: 'discard' })}>Resume & Discard All</button>
            </>
          )}
        </div>
      </div>

      {commander.catchUp.count > 0 && (
        <div className="reporting-panel-block">
          <p>{formatNumber(commander.catchUp.count)} from while EDJT wasn't running (oldest {formatRelativeTime(commander.catchUp.oldest)}).</p>
          <div className="settings-actions">
            <button type="button" disabled={isBusy} onClick={() => run(`${commander.id}/catch-up`, { action: 'send' })}>Send</button>
            <button type="button" disabled={isBusy} onClick={() => run(`${commander.id}/catch-up`, { action: 'discard' })}>Discard</button>
          </div>
        </div>
      )}

      <div className="reporting-panel-block">
        {Object.keys(CATEGORY_LABELS).map((category) => {
          const isPaused = pausedCategories.has(category);
          const heldCount = commander.heldWhilePaused[category] ?? 0;
          return (
            <div key={category} className="reporting-category">
              <div>
                <div>{CATEGORY_LABELS[category]}{isPaused && <span className="text-warning"> · paused{heldCount > 0 ? `, ${formatNumber(heldCount)} held` : ''}</span>}</div>
                <div className="muted small">{CATEGORY_DETAILS[category]}</div>
              </div>
              <div className="reporting-category-actions">
                {!isPaused && <button type="button" disabled={isBusy} onClick={() => run(`${commander.id}/pause`, { categories: [category] })}>Pause</button>}
                {isPaused && heldCount === 0 && <button type="button" disabled={isBusy} onClick={() => run(`${commander.id}/resume`, { categories: [category], held: 'discard' })}>Resume</button>}
                {isPaused && heldCount > 0 && (
                  <>
                    <button type="button" disabled={isBusy} title="Resume, and send what was held" onClick={() => run(`${commander.id}/resume`, { categories: [category], held: 'send' })}>Resume & Send</button>
                    <button type="button" disabled={isBusy} title="Resume, and discard what was held" onClick={() => run(`${commander.id}/resume`, { categories: [category], held: 'discard' })}>Resume & Discard</button>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {isBusy && <p className="muted small">Saving…</p>}
      {error && <div className="notice notice-error">{error}</div>}
      {showSettingsLink && <p className="muted small reporting-settings-link"><a href="#/settings">Reporting settings</a></p>}
    </div>
  );
}

function describeService(service) {
  if (service.stoppedReason) return service.stoppedReason;
  if (service.error) return `stopped: ${service.error}`;
  if (!service.isSending) return 'turned on (sending isn\'t built yet)';
  const parts = [];
  if (service.pendingCount > 0) parts.push(`${formatNumber(service.pendingCount)} waiting`);
  if (service.sentTodayCount > 0) parts.push(`${formatNumber(service.sentTodayCount)} sent in the last day`);
  if (service.failedCount > 0) parts.push(`${formatNumber(service.failedCount)} failed`);
  return parts.join(', ') || 'nothing to send yet';
}

/** A commander's catch-up, waiting to be sent or discarded. */
function CatchUpNotice({ commander, waitsForCatchUp }) {
  const [error, setError] = useState(null);
  const { isPending, run } = usePendingChange(JSON.stringify(commander.catchUp));
  const resolve = async (action) => setError(await run(() => changeReporting(`${commander.id}/catch-up`, { action })));
  return (
    <div className="notice notice-warning notice-with-action" role="status">
      <span>
        Reporting for CMDR {commander.name}: {formatNumber(commander.catchUp.count)} {commander.catchUp.count === 1 ? 'message' : 'messages'} from
        while EDJT wasn't running (oldest {formatRelativeTime(commander.catchUp.oldest)}) wait to be sent or discarded.
        {waitsForCatchUp && ' Inara and EDSM send nothing newer until then.'}
        {error && <span className="text-danger"> {error}</span>}
      </span>
      <span className="settings-actions">
        {isPending && <span className="muted">Saving…</span>}
        <button type="button" disabled={isPending} onClick={() => resolve('send')}>Send</button>
        <button type="button" disabled={isPending} onClick={() => resolve('discard')}>Discard</button>
      </span>
    </div>
  );
}

/**
 * Where a paused commander's banner sends them to resume: their card for an online commander
 * shown on the Commanders page, otherwise the Reporting section in Settings (which has the same
 * controls). Offline commanders' cards are further down among the others, or not shown at all
 * when another commander is picked at the top.
 */
function ResumeLink({ commander, commanders, commanderFilter }) {
  const isOnline = commanders.some((candidate) => candidate.id === commander.id && candidate.active_journal_count > 0);
  const isCardShown = commanderFilter === 'all' || commanderFilter === String(commander.id);
  if (isOnline && isCardShown) {
    return <>the Reporting button on the <a href={commanderCardHref(commander.id)} onClick={(clickEvent) => showCommanderCard(clickEvent, commander.id)}>commander's card</a></>;
  }
  return <><a href={REPORTING_SETTINGS_HREF} onClick={(clickEvent) => scrollToLinkTarget(clickEvent, REPORTING_SETTINGS_HREF, REPORTING_SETTINGS_ELEMENT_ID)}>Reporting settings</a></>;
}

/**
 * Banners for reporting that needs a decision or attention: a catch-up waiting to be sent or
 * discarded, a pause, a service that stopped. `commanders` (GET /api/commanders, with who's online)
 * and `commanderFilter` (the commander picked at the top) decide where a pause links to.
 */
export function ReportingBanner({ commanders = [], commanderFilter = 'all' }) {
  const reportingRequest = useReporting();
  const reporting = reportingRequest.data;
  if (!reporting) return null;

  const notices = [];
  for (const commander of reporting.commanders) {
    const services = enabledServices(reporting, commander);
    if (services.length === 0) continue;
    if (commander.catchUp.count > 0) {
      notices.push(<CatchUpNotice key={`catch-up-${commander.id}`} commander={commander} waitsForCatchUp={services.some((service) => service.waitsForCatchUp)} />);
    }
    if (commander.paused.length > 0) {
      const heldCount = Object.values(commander.heldWhilePaused).reduce((total, count) => total + count, 0);
      notices.push(
        <div key={`paused-${commander.id}`} className="notice notice-warning" role="status">
          Reporting for CMDR {commander.name} is paused ({commander.paused.length === 3 ? 'everything' : commander.paused.map((category) => CATEGORY_LABELS[category].toLowerCase()).join(', ')})
          {heldCount > 0 ? `, ${formatNumber(heldCount)} held` : ''}. Resume it from <ResumeLink commander={commander} commanders={commanders} commanderFilter={commanderFilter} />.
        </div>,
      );
    }
    for (const service of services.filter((candidate) => candidate.error || candidate.stoppedReason)) {
      notices.push(
        <div key={`error-${commander.id}-${service.name}`} className="notice notice-error" role="status">
          Reporting to {service.title} for CMDR {commander.name} has stopped: {service.stoppedReason ?? service.error} <a href="#/settings">Reporting settings</a>
        </div>,
      );
    }
  }
  return notices.length > 0 ? <>{notices}</> : null;
}
