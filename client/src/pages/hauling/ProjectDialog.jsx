import { useEffect, useRef, useState } from 'react';
import { postJson, putJson } from '../../api.js';
import { formatDateTime } from '../../format.js';
import { fromLocalInputValue, toLocalInputValue } from './hauling-display.jsx';

const MAX_TITLE_LENGTH = 120;

/**
 * Makes or changes a project of the user's own (a title, a commander or every commander, and a
 * time span: everything they hauled then), or renames one EDJT found.
 *
 * project: the project to change, or null to make one. onSaved(key) is called with its key.
 */
export default function ProjectDialog({ project, commanders, commanderFilter, onClose, onSaved }) {
  const dialogRef = useRef(null);
  const isFound = Boolean(project && !project.isManual);
  const [title, setTitle] = useState(project ? (isFound && project.title === project.autoTitle ? '' : project.title) : '');
  const [commanderId, setCommanderId] = useState(() => {
    if (project) return project.commanderId === null ? '' : String(project.commanderId);
    return commanderFilter === 'all' ? '' : String(commanderFilter);
  });
  // A new project starts now, unless told otherwise.
  const [startValue, setStartValue] = useState(() => toLocalInputValue(project?.startAt ?? new Date().toISOString()));
  const [endValue, setEndValue] = useState(toLocalInputValue(project?.endAt));
  const [saveState, setSaveState] = useState({ isSaving: false, error: null });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog.open) dialog.showModal();
  }, []);

  const startAt = fromLocalInputValue(startValue);
  const endAt = fromLocalInputValue(endValue);
  const validationError = isFound ? null : getValidationError({ title, startAt, endAt });
  const canSave = !validationError && !saveState.isSaving;

  const save = async (submitEvent) => {
    submitEvent.preventDefault();
    if (!canSave) return;
    setSaveState({ isSaving: true, error: null });
    try {
      if (isFound) {
        await putJson(`/api/hauling-project-overrides/${encodeURIComponent(project.key)}`, { title: title.trim() });
        onSaved?.(project.key);
      } else {
        const body = { title: title.trim(), commanderId: commanderId === '' ? null : Number(commanderId), startAt, endAt };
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
          <h2>{isFound ? 'Rename Project' : project ? 'Edit Project' : 'New Project'}</h2>
          <button type="button" className="table-settings-close" aria-label="Close" onClick={onClose}>✕</button>
        </header>
        {isFound ? (
          <p className="muted small">Found by EDJT as “{project.autoTitle}”. Leave the title empty to go back to that.</p>
        ) : (
          <p className="muted small">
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
          {!isFound && (
            <>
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
            </>
          )}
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

function getValidationError({ title, startAt, endAt }) {
  if (!title.trim()) return 'A title is needed.';
  if (!startAt) return 'A start time is needed.';
  if (endAt && endAt <= startAt) return 'The end has to be after the start.';
  return null;
}
