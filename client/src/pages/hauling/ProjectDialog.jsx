import { useEffect, useRef, useState } from 'react';
import { postJson, putJson } from '../../api.js';
import { formatDateTime } from '../../format.js';
import { fromLocalInputValue, toLocalInputValue } from './hauling-display.jsx';

const MAX_TITLE_LENGTH = 120;
const MINUTE_MS = 60_000;

/**
 * Makes or changes a project of the user's own (a title, a commander or every commander, and a
 * time span: everything they hauled then), or changes one EDJT found. A found project can be
 * renamed as it is; changing its times or commander makes it one of the user's own, which takes
 * the hauling in those times, and hides the found one (how a wrongly found project is split or
 * joined to another).
 *
 * project: the project to change, or null to make one. onSaved(key) is called with its key.
 */
export default function ProjectDialog({ project, commanders, commanderFilter, onClose, onSaved }) {
  const dialogRef = useRef(null);
  const isFound = Boolean(project && !project.isManual);
  const [initial] = useState(() => getInitialValues(project, commanderFilter));
  const [title, setTitle] = useState(initial.title);
  const [commanderId, setCommanderId] = useState(initial.commanderId);
  const [startValue, setStartValue] = useState(initial.startValue);
  const [endValue, setEndValue] = useState(initial.endValue);
  const [saveState, setSaveState] = useState({ isSaving: false, error: null });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog.open) dialog.showModal();
  }, []);

  const startAt = fromLocalInputValue(startValue);
  const endAt = fromLocalInputValue(endValue);
  // A found project with other times or another commander becomes the user's own.
  const isBecomingOwn = isFound && (startValue !== initial.startValue || endValue !== initial.endValue || commanderId !== initial.commanderId);
  const ownTitle = isFound ? title.trim() || project.title : title.trim();
  const validationError = isFound && !isBecomingOwn ? null : getValidationError({ title: ownTitle, startAt, endAt });
  const canSave = !validationError && !saveState.isSaving;

  const save = async (submitEvent) => {
    submitEvent.preventDefault();
    if (!canSave) return;
    setSaveState({ isSaving: true, error: null });
    try {
      const body = { title: ownTitle, commanderId: commanderId === '' ? null : Number(commanderId), startAt, endAt };
      if (isBecomingOwn) {
        const result = await postJson('/api/hauling-projects', { ...body, replacesKey: project.key });
        onSaved?.(result.key);
      } else if (isFound) {
        await putJson(`/api/hauling-project-overrides/${encodeURIComponent(project.key)}`, { title: title.trim() });
        onSaved?.(project.key);
      } else {
        const result = project ? await putJson(`/api/hauling-projects/${project.id}`, body) : await postJson('/api/hauling-projects', body);
        onSaved?.(project ? project.key : result.key);
      }
      onClose();
    } catch (error) {
      setSaveState({ isSaving: false, error: error.message });
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="table-settings-dialog hauling-dialog"
      onClose={onClose}
      onClick={(clickEvent) => clickEvent.target === dialogRef.current && onClose()}
    >
      <form className="table-settings-body" onSubmit={save}>
        <header className="table-settings-header">
          <h2>{project ? 'Edit Project' : 'New Project'}</h2>
          <button type="button" className="table-settings-close" aria-label="Close" onClick={onClose}>✕</button>
        </header>
        {isFound && (
          <p className="muted small">
            Found by EDJT as “{project.autoTitle}”. Leave the title empty to go back to that.
            Change its times or commander to make it your own project, with everything hauled in those times:
            that’s how to split one EDJT got wrong, or join two.
          </p>
        )}
        {(!isFound || isBecomingOwn) && (
          <p className={isBecomingOwn ? 'notice notice-info small' : 'muted small'}>
            {isBecomingOwn && 'Saving makes this your own project, and hides the one EDJT found. '}
            Everything {commanderId === '' ? 'your commanders' : 'the commander'} hauled between the start and the end belongs to this project,
            and isn’t part of any project EDJT finds by itself. Leave the end empty while it’s still going.
          </p>
        )}

        <div className="hauling-dialog-fields">
          <label>
            Title
            <input
              type="text"
              value={title}
              maxLength={MAX_TITLE_LENGTH}
              placeholder={isFound ? project.autoTitle : 'Colonization Build Example Port - Example System'}
              onChange={(changeEvent) => setTitle(changeEvent.target.value)}
              autoFocus
            />
          </label>
          <label>
            Commander
            <select value={commanderId} onChange={(changeEvent) => setCommanderId(changeEvent.target.value)}>
              <option value="">All Commanders</option>
              {commanders.map((commander) => <option key={commander.id} value={commander.id}>CMDR {commander.name}</option>)}
            </select>
          </label>
          <label>
            Start
            <input type="datetime-local" value={startValue} onChange={(changeEvent) => setStartValue(changeEvent.target.value)} />
          </label>
          <label>
            End
            <input type="datetime-local" value={endValue} onChange={(changeEvent) => setEndValue(changeEvent.target.value)} />
            <span className="muted small">{endAt ? formatDateTime(endAt) : 'Still going'}</span>
          </label>
        </div>

        {(saveState.error || (validationError && title)) && <div className="notice notice-error">{saveState.error ?? validationError}</div>}

        <footer className="table-settings-footer">
          {isFound && project.title !== project.autoTitle
            ? <button type="button" onClick={() => setTitle('')}>Use EDJT’s Title</button>
            : <span />}
          <div className="hauling-dialog-buttons">
            <button type="button" onClick={onClose}>Cancel</button>
            <button type="submit" className="button-primary" disabled={!canSave}>{saveState.isSaving ? 'Saving…' : 'Save'}</button>
          </div>
        </footer>
      </form>
    </dialog>
  );
}

/**
 * The fields to start from. A found project's span is from its first trip to its last, the end
 * rounded up to the next minute (the field has no seconds) so the last trip stays in it; its
 * commander is the one who hauled it, or every commander when several did.
 */
function getInitialValues(project, commanderFilter) {
  if (!project) {
    // A new project starts now, unless told otherwise.
    return { title: '', commanderId: commanderFilter === 'all' ? '' : String(commanderFilter), startValue: toLocalInputValue(new Date().toISOString()), endValue: '' };
  }
  if (project.isManual) {
    return {
      title: project.title,
      commanderId: project.commanderId === null ? '' : String(project.commanderId),
      startValue: toLocalInputValue(project.startAt),
      endValue: toLocalInputValue(project.endAt),
    };
  }
  return {
    title: project.title === project.autoTitle ? '' : project.title,
    commanderId: project.commanderIds.length === 1 ? String(project.commanderIds[0]) : '',
    startValue: toLocalInputValue(project.startAt),
    endValue: project.lastActivityAt ? toLocalInputValue(new Date(Date.parse(project.lastActivityAt) + MINUTE_MS).toISOString()) : '',
  };
}

function getValidationError({ title, startAt, endAt }) {
  if (!title.trim()) return 'A title is needed.';
  if (!startAt) return 'A start time is needed.';
  if (endAt && endAt <= startAt) return 'The end has to be after the start.';
  return null;
}
