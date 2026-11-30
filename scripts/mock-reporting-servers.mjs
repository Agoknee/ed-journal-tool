// Runs the stand-ins for EDDN, Inara and EDSM (src/reporting/mock-servers.mjs) on port 4268, where
// development builds send Inara and EDSM reports (src/reporting/endpoints.mjs). Every request is
// printed and appended to %TEMP%\edjt-dev\mock-reporting.jsonl. Stop it with CTRL+C.
import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MOCK_REPORTING_PORT } from '../src/reporting/endpoints.mjs';
import { startMockReportingServers } from '../src/reporting/mock-servers.mjs';

const logDirectory = path.join(os.tmpdir(), 'edjt-dev');
mkdirSync(logDirectory, { recursive: true });
const logFilePath = path.join(logDirectory, 'mock-reporting.jsonl');

const servers = await startMockReportingServers({ port: MOCK_REPORTING_PORT, logFilePath });
console.log(`Mock EDDN, Inara and EDSM on http://127.0.0.1:${servers.port} (requests logged to ${logFilePath})`);
let printedCount = 0;
setInterval(() => {
  for (const request of servers.requests.slice(printedCount)) {
    console.log(`${request.receivedAt} ${request.service} ${request.method} ${request.url}`);
  }
  printedCount = servers.requests.length;
}, 500);
process.on('SIGINT', async () => {
  await servers.close();
  process.exit(0);
});
