import { useEffect, useRef, useState } from 'react';
import { buildQueryString, fetchJson } from '../api.js';

/**
 * A folder or file picker for paths on the computer running EDJT (a browser's own picker can only
 * give files on the device it's on, and never their path). The server lists each folder
 * (GET /api/afk-monitor/browse, secure connections only); a path can be typed or pasted too.
 *
 * It's open while it's rendered.
 * kind: "folder" (choose the folder shown) or "file" (click a file)
 * startPath: where to open ('' opens the drives on Windows)
 * onChoose(path): called with the chosen path; onClose follows
 */
export default function PathPickerDialog({ kind, title, startPath, onChoose, onClose }) {
  const dialogRef = useRef(null);
  const [folder, setFolder] = useState(null);
  const [typedPath, setTypedPath] = useState('');
  const [error, setError] = useState(null);
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    dialogRef.current.showModal();
  }, []);

  async function open(folderPath) {
    setIsLoading(true);
    setError(null);
    try {
      const listing = await fetchJson(`/api/afk-monitor/browse${buildQueryString({ path: folderPath, files: kind === 'file' ? '1' : undefined })}`);
      setFolder(listing);
      setTypedPath(listing.path);
    } catch (openError) {
      setError(openError.message);
    } finally {
      setIsLoading(false);
    }
  }

  // At the start path, or the drives (or root) when that isn't there.
  useEffect(() => {
    let isCurrent = true;
    fetchJson(`/api/afk-monitor/browse${buildQueryString({ path: startPath, files: kind === 'file' ? '1' : undefined })}`)
      .catch(() => fetchJson(`/api/afk-monitor/browse${buildQueryString({ files: kind === 'file' ? '1' : undefined })}`))
      .then((listing) => {
        if (!isCurrent) return;
        setFolder(listing);
        setTypedPath(listing.path);
      })
      .catch((openError) => {
        if (isCurrent) setError(openError.message);
      });
    return () => {
      isCurrent = false;
    };
  }, [startPath, kind]);

  function choose(chosenPath) {
    onChoose(chosenPath);
    onClose();
  }

  // A typed path: opened when it's a folder; for a file picker, a path that isn't one is taken
  // as the file (the server checks it's there when the settings are saved).
  async function goToTyped(submitEvent) {
    submitEvent.preventDefault();
    if (!typedPath.trim()) return;
    setIsLoading(true);
    setError(null);
    try {
      const listing = await fetchJson(`/api/afk-monitor/browse${buildQueryString({ path: typedPath.trim(), files: kind === 'file' ? '1' : undefined })}`);
      setFolder(listing);
      setTypedPath(listing.path);
    } catch (openError) {
      if (kind === 'file') choose(typedPath.trim());
      else setError(openError.message);
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="table-settings-dialog path-picker-dialog"
      onClose={onClose}
      onClick={(clickEvent) => clickEvent.target === dialogRef.current && onClose()}
    >
      <div className="table-settings-body">
        <header className="table-settings-header">
          <h2>{title}</h2>
          <button type="button" className="table-settings-close" aria-label="Close" onClick={onClose}>✕</button>
        </header>
        <form className="path-picker-path" onSubmit={goToTyped}>
          <button type="button" title="Up a folder" aria-label="Up a folder" disabled={!folder || folder.parent === null || isLoading} onClick={() => open(folder.parent)}>↑</button>
          <input
            type="text"
            spellCheck={false}
            placeholder={folder?.path === '' ? 'Drives' : 'Type or paste a path'}
            value={typedPath}
            onChange={(changeEvent) => setTypedPath(changeEvent.target.value)}
          />
          <button type="submit" disabled={isLoading || !typedPath.trim()}>Go</button>
        </form>
        {error && <div className="notice notice-error">{error}</div>}
        <ul className="path-picker-entries" aria-busy={isLoading}>
          {folder?.entries.map((entry) => (
            <li key={entry.path}>
              <button
                type="button"
                className={entry.isDirectory ? 'path-picker-folder' : 'path-picker-file'}
                onClick={() => (entry.isDirectory ? open(entry.path) : choose(entry.path))}
              >
                <span aria-hidden="true">{entry.isDirectory ? '📁' : '📄'}</span> {entry.name}
              </button>
            </li>
          ))}
          {folder && folder.entries.length === 0 && <li className="muted small path-picker-empty">{kind === 'file' ? 'Nothing here.' : 'No folders here.'}</li>}
          {folder?.isTruncated && <li className="muted small path-picker-empty">Only the first {folder.entries.length} are shown; type a path to go further.</li>}
        </ul>
        <div className="table-settings-footer">
          <span className="muted small">{kind === 'file' ? 'Click a file to choose it.' : folder?.path ? '' : 'Open a drive to choose a folder.'}</span>
          <span className="settings-actions">
            {kind === 'folder' && <button type="button" className="button-primary" disabled={!folder?.path} onClick={() => choose(folder.path)}>Choose This Folder</button>}
            <button type="button" onClick={onClose}>Cancel</button>
          </span>
        </div>
      </div>
    </dialog>
  );
}
