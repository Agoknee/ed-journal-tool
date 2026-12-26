import express from 'express';
import { FrontierError } from '../../frontier/frontier-auth.mjs';
import { readCallbackParameters } from '../../frontier/frontier-api.mjs';
import { frontierReturnAddress } from '../../frontier/frontier-endpoints.mjs';
import { isLocalRequest, isSecureRequest } from '../auth.mjs';

const MAX_PASTED_ADDRESS_LENGTH = 4000;

/**
 * Frontier's API (src/frontier). Logging in and out, and turning polling on or off, can only be
 * done over a secure connection (auth.mjs): on the computer running EDJT, or over HTTPS, as with
 * reporting's API keys. Polling is part of the login's setup, so it follows the same rule as
 * logging out. Asking it things from the explorer works from any logged-in device.
 * Nothing secret is ever sent: no tokens, and none of the account's personal details.
 *
 * GET    /api/frontier                               -> summary (FrontierApi.getSummary), isLocal and isSecure
 * PUT    /api/frontier/commanders/:id                { enabled }  (secure connections only)
 * POST   /api/frontier/commanders/:id/login          -> { authorizeUrl, returnAddress }  (secure connections only)
 * DELETE /api/frontier/commanders/:id/login          stops a login under way
 * POST   /api/frontier/commanders/:id/logout         (secure connections only)
 * POST   /api/frontier/login/complete                { address }  the address the browser ended on after
 *        approving, pasted in when it didn't come back by itself (secure connections only)
 * POST   /api/frontier/commanders/:id/query          { path }  -> the answer, kept for the explorer
 * GET    /api/frontier/commanders/:id/responses      -> the kept answers, newest first (no bodies)
 * GET    /api/frontier/responses/:responseId         -> one kept answer, with its headers and body
 * POST   /api/frontier/carriers/:carrierId/refresh   -> { isRefreshed, takenAt, freshFrom }  asks for a
 *        new copy of a carrier (FrontierCarrierPolling.refreshCarrier)
 * GET    /api/frontier/squadrons                     -> { squadrons }  the commanders' squadrons as
 *        Frontier last described them (FrontierCarrierPolling.listSquadrons)
 *
 * @param {object} options
 * @param {import('../../frontier/frontier-api.mjs').FrontierApi} options.frontierApi
 * @param {import('../../frontier/carrier-polling.mjs').FrontierCarrierPolling} [options.carrierPolling]
 * @param {(request: import('express').Request) => boolean} [options.isLocal]  (for tests)
 */
export function createFrontierRoutes({ frontierApi, carrierPolling = null, isLocal = isLocalRequest }) {
  const router = express.Router();

  function sendSummary(request, response) {
    response.json({ ...frontierApi.getSummary(), isLocal: isLocal(request), isSecure: isSecureRequest(request, isLocal) });
  }

  function refuseInsecure(request, response) {
    if (isSecureRequest(request, isLocal)) return false;
    response.status(403).json({ error: 'Logging in to Frontier, and turning polling on or off, can only be done on the computer running EDJT, or over HTTPS.', code: 'insecure' });
    return true;
  }

  /** Answers with a FrontierError's message (anything else goes to the server's error handler). */
  function sendError(response, error, next) {
    if (!(error instanceof FrontierError)) return next(error);
    const status = error.code === 'not-found' ? 404 : error.code === 'cooldown' ? 429 : error.kind === 'unreachable' || error.kind === 'maintenance' ? 502 : 400;
    response.status(status).json({ error: error.message, code: error.code ?? error.kind, ...(error.retryAfterSeconds && { retryAfterSeconds: error.retryAfterSeconds }) });
  }

  router.get('/', (request, response) => sendSummary(request, response));

  router.put('/commanders/:id', (request, response, next) => {
    const { enabled } = request.body ?? {};
    if (typeof enabled !== 'boolean') {
      response.status(400).json({ error: 'enabled must be true or false.' });
      return;
    }
    if (refuseInsecure(request, response)) return;
    try {
      frontierApi.setEnabled(Number(request.params.id), enabled);
      sendSummary(request, response);
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.post('/commanders/:id/login', (request, response, next) => {
    if (refuseInsecure(request, response)) return;
    try {
      // Back to this EDJT as the browser reaches it: localhost here, the proxy's address over HTTPS.
      const returnAddress = frontierReturnAddress({ isLocal: isLocal(request), port: request.socket.localPort, origin: `${request.protocol}://${request.host}` });
      response.json(frontierApi.startLogin(Number(request.params.id), { returnAddress }));
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.delete('/commanders/:id/login', (request, response) => {
    frontierApi.cancelLogin(Number(request.params.id));
    sendSummary(request, response);
  });

  router.post('/commanders/:id/logout', (request, response, next) => {
    if (refuseInsecure(request, response)) return;
    try {
      frontierApi.logout(Number(request.params.id));
      sendSummary(request, response);
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.post('/login/complete', async (request, response, next) => {
    if (refuseInsecure(request, response)) return;
    const address = request.body?.address;
    if (typeof address !== 'string' || !address.trim() || address.length > MAX_PASTED_ADDRESS_LENGTH) {
      response.status(400).json({ error: 'Paste the address the browser went to after approving.' });
      return;
    }
    try {
      const commander = await frontierApi.completeLogin(readCallbackParameters(address));
      response.json({ commander });
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.post('/commanders/:id/query', async (request, response, next) => {
    try {
      response.json(await frontierApi.query(Number(request.params.id), request.body?.path));
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.get('/commanders/:id/responses', (request, response, next) => {
    try {
      response.json({ responses: frontierApi.listResponses(Number(request.params.id)) });
    } catch (error) {
      sendError(response, error, next);
    }
  });

  router.get('/responses/:responseId', (request, response) => {
    const record = frontierApi.getResponse(Number(request.params.responseId));
    if (!record) {
      response.status(404).json({ error: 'That answer isn\'t kept any more.' });
      return;
    }
    response.json(record);
  });

  router.get('/squadrons', (request, response) => {
    response.json({ squadrons: carrierPolling ? carrierPolling.listSquadrons() : [] });
  });

  router.post('/carriers/:carrierId/refresh', async (request, response, next) => {
    const carrierId = Number(request.params.carrierId);
    if (!carrierPolling || !Number.isSafeInteger(carrierId)) {
      response.status(404).json({ error: 'No such carrier.' });
      return;
    }
    try {
      response.json(await carrierPolling.refreshCarrier(carrierId));
    } catch (error) {
      sendError(response, error, next);
    }
  });

  return router;
}

/**
 * GET /frontier/callback: where the forwarding page Frontier sends the browser to passes the login
 * on (pages/frontier-callback.html). It came from a secure connection, so it's only taken from one:
 * this computer, or HTTPS through the proxy. Finishes the login and goes back to Settings, saying
 * how it went. A login can only be finished with its state, which only the browser that was sent
 * to Frontier has, and its code is useless without the verifier EDJT keeps.
 * @param {object} options
 * @param {import('../../frontier/frontier-api.mjs').FrontierApi} options.frontierApi
 * @param {(request: import('express').Request) => boolean} [options.isLocal]  (for tests)
 */
export function createFrontierCallback({ frontierApi, isLocal = isLocalRequest }) {
  return async (request, response, next) => {
    const back = (parameters) => response.redirect(303, `/?${new URLSearchParams(parameters)}#/settings/frontier`);
    if (!isSecureRequest(request, isLocal)) {
      back({ frontier: 'error', message: 'The login came back over a connection that isn\'t encrypted. Paste the address into Settings → Frontier API on the computer running EDJT, or over HTTPS.' });
      return;
    }
    try {
      const commander = await frontierApi.completeLogin(readCallbackParameters(request.query));
      back({ frontier: 'logged-in', commander: String(commander.id) });
    } catch (error) {
      if (!(error instanceof FrontierError)) return next(error);
      back({ frontier: 'error', message: error.message });
    }
  };
}
