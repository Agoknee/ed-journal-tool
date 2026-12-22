import { appendFileSync } from 'node:fs';
import http from 'node:http';
import { gunzipSync } from 'node:zlib';
import { createMockFrontier } from '../frontier/mock-frontier.mjs';
import { parseJournalJson } from '../journals/journal-json.mjs';

/**
 * Stand-ins for EDDN, Inara and EDSM, so development and tests never send to a real commander
 * profile (endpoints.mjs). Each request is recorded (and appended to a JSON Lines file when one is
 * given), and answered the way the real service answers a good request:
 * - EDDN (POST /eddn/upload/): "OK". Also usable as the capture server for comparing EDJT's
 *   messages with EDMC's: point EDMC's EDDN address at it.
 * - Inara (POST /inara/inapi/v1/): status 200 for the request and for each event.
 * - EDSM (POST /edsm/api-journal-v1): msgnum 100 for the request and for each event; GET
 *   /edsm/api-journal-v1/discard gives a short discard list.
 *
 * - Frontier's login server and API (under /frontier): see frontier/mock-frontier.mjs.
 *
 * A test can make the next answers something else with `respondWith(service, handler)`.
 */
const DISCARD_LIST = ['Music', 'Status', 'Market', 'Shipyard', 'Outfitting', 'ReceiveText', 'SendText', 'Fileheader', 'Commander'];

/**
 * @param {object} [options]
 * @param {number} [options.port]  0 for any free port
 * @param {string} [options.logFilePath]  JSON Lines file each request is appended to
 * @returns {Promise<{ port: number, requests: object[], respondWith: (service: string, handler: Function | null) => void, close: () => Promise<void> }>}
 */
export async function startMockReportingServers({ port = 0, logFilePath = null } = {}) {
  const requests = [];
  const overrides = new Map();
  const mockFrontier = createMockFrontier();

  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      let body = Buffer.concat(chunks);
      if (request.headers['content-encoding'] === 'gzip') body = gunzipSync(body);
      const text = body.toString('utf8');
      const service = request.url.split('/')[1];
      const record = { receivedAt: new Date().toISOString(), service, method: request.method, url: request.url, headers: request.headers, body: parseBody(text, request.headers['content-type']) };
      requests.push(record);
      if (logFilePath) appendFileSync(logFilePath, `${JSON.stringify(record)}\n`);

      const override = overrides.get(service);
      const answer = override ? override(record) : service === 'frontier' ? mockFrontier.handle(record) : defaultAnswer(record);
      response.writeHead(answer.status, { 'Content-Type': typeof answer.body === 'string' ? 'text/plain' : 'application/json', ...answer.headers });
      if (answer.status === 204) response.end();
      else response.end(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body));
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return {
    port: server.address().port,
    requests,
    respondWith: (service, handler) => (handler ? overrides.set(service, handler) : overrides.delete(service)),
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

// Exact numbers (journal-json.mjs), so the log and tests see the digits that were sent.
function parseBody(text, contentType = '') {
  if (contentType.includes('application/x-www-form-urlencoded')) {
    const fields = Object.fromEntries(new URLSearchParams(text));
    if (fields.message) {
      try {
        fields.message = parseJournalJson(fields.message);
      } catch {
        // Left as text; the answer says it couldn't be read.
      }
    }
    return fields;
  }
  try {
    return parseJournalJson(text);
  } catch {
    return text;
  }
}

function defaultAnswer(record) {
  switch (record.service) {
    case 'eddn':
      return record.method === 'POST' ? { status: 200, body: 'OK' } : { status: 404, body: 'Not found' };
    case 'inara': {
      const events = Array.isArray(record.body?.events) ? record.body.events : [];
      return { status: 200, body: { header: { eventStatus: 200 }, events: events.map((event) => ({ eventStatus: 200, ...(event.eventCustomID !== undefined && { eventCustomID: event.eventCustomID }) })) } };
    }
    case 'edsm': {
      if (record.method === 'GET' && record.url.endsWith('/discard')) return { status: 200, body: DISCARD_LIST };
      const messages = Array.isArray(record.body?.message) ? record.body.message : [record.body?.message].filter(Boolean);
      return { status: 200, body: { msgnum: 100, msg: 'OK', events: messages.map(() => ({ event: 'OK', msgnum: 100, msg: 'Message processed' })) } };
    }
    default:
      return { status: 404, body: 'Not found' };
  }
}
