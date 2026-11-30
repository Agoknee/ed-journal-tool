import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** App data lives in %LOCALAPPDATA%\edjt (~/.local/share/edjt where LOCALAPPDATA isn't set, e.g. Linux). */
export const dataDirectoryPath = path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), '.local', 'share'), 'edjt');

/**
 * Creates the data folder (and the folders above it) if it isn't there yet, as on a new system:
 * done at startup, before anything is written there.
 */
export function ensureDataDirectory() {
  mkdirSync(dataDirectoryPath, { recursive: true });
}

/**
 * Where the key that encrypts saved API keys is kept on Linux and macOS (settings/secret-store.mjs):
 * $XDG_CONFIG_HOME/edjt, or ~/.config/edjt. Outside the data folder on purpose, so a copy of the
 * data folder doesn't carry the key that unlocks the API keys in it.
 */
export const configDirectoryPath = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'edjt');

/** Where the Inara artwork is downloaded to (src/assets/inara-assets.mjs) and served from (/inara). */
export const inaraAssetDirectory = path.join(dataDirectoryPath, 'inara');
