import { spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { configDirectoryPath } from '../data-paths.mjs';

/**
 * Encrypts the API keys reporting needs (Inara, EDSM) before they're saved in settings.json, so
 * the file on its own (backed up, synced, pasted into a bug report) gives nothing away. EDJT has to
 * decrypt them by itself to send while nobody's at the computer, so any program running as the
 * same user could too; that's true of every tool that sends for you.
 *
 * - Windows: Windows' own protected storage (DPAPI, "CurrentUser"), through PowerShell. No prompts;
 *   only the same Windows user on the same computer can decrypt, so keys copied to another
 *   computer can't be read there.
 * - Linux and macOS: AES-256-GCM with a random key in a file only the user can read, kept outside
 *   the data folder (data-paths.mjs configDirectoryPath). No keyring: it can prompt, needs extra
 *   packages, and isn't there for a service.
 *
 * A key that can't be decrypted (the settings copied to another computer, the key file deleted)
 * reads as not set, and the dashboard asks for it again. Each encrypted value records its method.
 */

const KEY_FILE_NAME = 'secret.key';
const WINDOWS_PATH = process.env.SystemRoot ?? 'C:\\Windows';
const POWERSHELL_PATH = path.join(WINDOWS_PATH, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const POWERSHELL_TIMEOUT_MS = 30 * 1000;

// The input goes in on standard input, never on the command line, where other programs can see
// it. Both ways it's base64: Windows PowerShell reads standard input in the console's code page,
// which would garble anything but plain ASCII.
const DPAPI_SCRIPT = (operation) => `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$inputBytes = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())
$scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser
$bytes = [System.Security.Cryptography.ProtectedData]::${operation === 'protect' ? 'Protect' : 'Unprotect'}($inputBytes, $null, $scope)
[Console]::Out.Write([Convert]::ToBase64String($bytes))
`;

/**
 * @typedef {{ method: 'dpapi' | 'keyfile', value: string }} EncryptedSecret
 */

export class SecretStore {
  /**
   * @param {object} [options]
   * @param {'dpapi' | 'keyfile'} [options.method]  (for tests; by default DPAPI on Windows)
   * @param {string} [options.keyDirectory]  where the key file goes (for tests)
   */
  constructor({ method = process.platform === 'win32' ? 'dpapi' : 'keyfile', keyDirectory = configDirectoryPath } = {}) {
    this.method = method;
    this.keyFilePath = path.join(keyDirectory, KEY_FILE_NAME);
  }

  /**
   * @param {string} text
   * @returns {Promise<EncryptedSecret>}
   */
  async encrypt(text) {
    if (this.method === 'dpapi') return { method: 'dpapi', value: await runDpapi('protect', Buffer.from(text, 'utf8').toString('base64')) };
    const key = this.readKey({ create: true });
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    return { method: 'keyfile', value: Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64') };
  }

  /**
   * The text, or null when it can't be decrypted here (another computer or user, a lost key file,
   * a method this platform doesn't have).
   * @param {EncryptedSecret | undefined} secret
   * @returns {Promise<string | null>}
   */
  async decrypt(secret) {
    if (!secret || typeof secret.value !== 'string') return null;
    try {
      if (secret.method === 'dpapi') {
        if (this.method !== 'dpapi') return null;
        return Buffer.from(await runDpapi('unprotect', secret.value), 'base64').toString('utf8');
      }
      if (secret.method === 'keyfile') {
        const key = this.readKey({ create: false });
        if (!key) return null;
        const bytes = Buffer.from(secret.value, 'base64');
        const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
        decipher.setAuthTag(bytes.subarray(12, 28));
        return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
      }
    } catch {
      // Not decryptable here; treated as not set.
    }
    return null;
  }

  /** The key file's key, made the first time it's needed (folder and file readable only by the user). */
  readKey({ create }) {
    if (existsSync(this.keyFilePath)) {
      const key = Buffer.from(readFileSync(this.keyFilePath, 'utf8').trim(), 'base64');
      if (key.length === 32) return key;
      if (!create) return null;
      throw new Error(`The key file "${this.keyFilePath}" is damaged; delete it to make a new one (saved API keys will need entering again).`);
    }
    if (!create) return null;
    mkdirSync(path.dirname(this.keyFilePath), { recursive: true, mode: 0o700 });
    const key = randomBytes(32);
    writeFileSync(this.keyFilePath, `${key.toString('base64')}\n`, { mode: 0o600, flag: 'wx' });
    // mode is ignored when the file exists or the umask is odd; set it outright.
    if (process.platform !== 'win32') chmodSync(this.keyFilePath, 0o600);
    return key;
  }
}

/** Runs DPAPI through PowerShell, base64 in and base64 out. */
function runDpapi(operation, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(POWERSHELL_PATH, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', DPAPI_SCRIPT(operation)], {
      windowsHide: true,
      timeout: POWERSHELL_TIMEOUT_MS,
    });
    let output = '';
    let errorOutput = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { errorOutput += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(output.trim());
      else reject(new Error(`PowerShell couldn't ${operation} the key (exit code ${code}): ${errorOutput.trim().split('\n')[0]}`));
    });
    child.stdin.end(input, 'utf8');
  });
}
