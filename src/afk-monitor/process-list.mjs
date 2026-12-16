import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { findJournalFileArgument } from './command-line.mjs';

/**
 * Finding AFK Monitors that are already running, whoever started them, and stopping them. A monitor
 * is told which journal to watch on its command line (-s Journal.….log), so each process's command
 * line is read: on Windows through PowerShell (Win32_Process), elsewhere from /proc.
 */

const WINDOWS_PATH = process.env.SystemRoot ?? 'C:\\Windows';
const POWERSHELL_PATH = path.join(WINDOWS_PATH, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const TASKKILL_PATH = path.join(WINDOWS_PATH, 'System32', 'taskkill.exe');
const LIST_TIMEOUT_MS = 20 * 1000;

// Only processes that mention a journal, which keeps it quick. UTF-8 out, as Windows PowerShell
// otherwise writes in the console's code page, garbling names outside it.
const LIST_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
@(Get-CimInstance Win32_Process -Filter "CommandLine LIKE '%Journal.%'" | ForEach-Object {
  [pscustomobject]@{ pid = $_.ProcessId; parentPid = $_.ParentProcessId; name = $_.Name; commandLine = $_.CommandLine }
}) | ConvertTo-Json -Compress
`;

/**
 * @typedef {{ pid: number, parentPid: number | null, groupId?: number | null, name: string, commandLine: string, journalFile: string }} MonitorProcess
 * groupId: the process group, outside Windows (a monitor EDJT started hidden leads its own).
 */

/**
 * The running processes given a journal file with -s (AFK Monitors, and on Windows the console
 * hosting one EDJT started), each with that file's name.
 * @returns {Promise<MonitorProcess[]>}
 */
export async function listMonitorProcesses() {
  const processes = process.platform === 'win32' ? await listWindowsProcesses() : await listProcProcesses();
  return processes
    .filter((candidate) => candidate.pid !== process.pid)
    .map((candidate) => ({ ...candidate, journalFile: findJournalFileArgument(candidate.commandLine) }))
    .filter((candidate) => candidate.journalFile);
}

function listWindowsProcesses() {
  return new Promise((resolve, reject) => {
    execFile(POWERSHELL_PATH, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', LIST_SCRIPT], {
      windowsHide: true,
      timeout: LIST_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
      encoding: 'utf8',
    }, (error, output) => {
      if (error) {
        reject(new Error(`Couldn't list the running programs: ${error.message.split('\n')[0]}`));
        return;
      }
      const text = output.trim();
      // ConvertTo-Json gives a lone object for one process and nothing for none.
      const parsed = text ? JSON.parse(text) : [];
      resolve((Array.isArray(parsed) ? parsed : [parsed]).map((entry) => ({
        pid: Number(entry.pid),
        parentPid: entry.parentPid === null ? null : Number(entry.parentPid),
        name: String(entry.name ?? ''),
        commandLine: String(entry.commandLine ?? ''),
      })));
    });
  });
}

async function listProcProcesses() {
  let entries;
  try {
    entries = await readdir('/proc');
  } catch {
    return [];
  }
  const processes = [];
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const commandLine = (await readFile(`/proc/${entry}/cmdline`, 'utf8')).split('\0').filter(Boolean).join(' ');
      if (!commandLine.includes('Journal.')) continue;
      const status = await readFile(`/proc/${entry}/status`, 'utf8');
      // stat's fields after the name (in parentheses, which may hold spaces): state, parent, group.
      const stat = await readFile(`/proc/${entry}/stat`, 'utf8');
      const [, , groupId] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      processes.push({
        pid: Number(entry),
        parentPid: Number(/^PPid:\s*(\d+)/m.exec(status)?.[1] ?? 0) || null,
        groupId: Number(groupId) || null,
        name: /^Name:\s*(.*)$/m.exec(status)?.[1] ?? '',
        commandLine,
      });
    } catch {
      // Ended while being read, or another user's.
    }
  }
  return processes;
}

/**
 * Stops a process and everything it started: on Windows with taskkill /T (a console host's program
 * outlives the console host otherwise), elsewhere its process group when it leads one (EDJT starts
 * its own monitors as group leaders), or else the process alone.
 * @param {number} pid
 */
export function stopProcessTree(pid) {
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      // An error is the process having ended already.
      execFile(TASKKILL_PATH, ['/T', '/F', '/PID', String(pid)], { windowsHide: true }, () => resolve());
    });
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // Ended already.
    }
  }
  return Promise.resolve();
}
