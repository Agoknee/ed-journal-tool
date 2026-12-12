import { existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

/** The most entries listed for one folder, so a huge one doesn't make a huge answer. */
const MAX_ENTRIES = 2000;

/**
 * A folder's contents for the Settings page's folder and file picker (the browser can't give a
 * path on this computer itself): its folders, and its files when asked for, folders first. On
 * Windows an empty path lists the drives; elsewhere it's the root.
 * @param {string} folderPath
 * @param {{ includeFiles?: boolean, platform?: NodeJS.Platform }} [options]
 * @returns {Promise<{ path: string, parent: string | null, entries: { name: string, path: string, isDirectory: boolean }[], isTruncated: boolean }>}
 */
export async function listFolder(folderPath, { includeFiles = false, platform = process.platform } = {}) {
  if (!folderPath && platform === 'win32') {
    const entries = [];
    for (let code = 'A'.charCodeAt(0); code <= 'Z'.charCodeAt(0); code += 1) {
      const drive = `${String.fromCharCode(code)}:\\`;
      if (existsSync(drive)) entries.push({ name: drive, path: drive, isDirectory: true });
    }
    return { path: '', parent: null, entries, isTruncated: false };
  }
  const resolved = path.resolve(folderPath || '/');
  const directoryEntries = await readdir(resolved, { withFileTypes: true });
  const entries = [];
  for (const entry of directoryEntries) {
    const entryPath = path.join(resolved, entry.name);
    let isDirectory = entry.isDirectory();
    // A link (or junction) to a folder is shown as the folder.
    if (entry.isSymbolicLink()) isDirectory = await stat(entryPath).then((target) => target.isDirectory(), () => false);
    if (isDirectory || (includeFiles && (entry.isFile() || entry.isSymbolicLink()))) entries.push({ name: entry.name, path: entryPath, isDirectory });
  }
  entries.sort((first, second) => (first.isDirectory === second.isDirectory
    ? first.name.localeCompare(second.name, undefined, { sensitivity: 'base', numeric: true })
    : first.isDirectory ? -1 : 1));
  const parentPath = path.dirname(resolved);
  // Above a drive's root come the drives (Windows); the root has nothing above it elsewhere.
  const parent = parentPath !== resolved ? parentPath : platform === 'win32' ? '' : null;
  return { path: resolved, parent, entries: entries.slice(0, MAX_ENTRIES), isTruncated: entries.length > MAX_ENTRIES };
}
