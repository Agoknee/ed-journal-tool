import express from 'express';
import { REPORTING_CATEGORIES } from '../../reporting/services.mjs';
import { isLocalRequest, isSecureRequest } from '../auth.mjs';

const MAX_API_KEY_LENGTH = 200;
const MAX_SERVICE_NAME_LENGTH = 100;

/**
 * Reporting to EDDN, Inara and EDSM (src/reporting). Turning services on or off, and their API
 * keys and names, can only be changed over a secure connection (auth.mjs): on the computer
 * running EDJT, or over HTTPS. EDJT itself serves plain HTTP, so a key typed on another device
 * would otherwise cross the network unencrypted. Pausing, resuming and the catch-up decision work
 * from any logged-in device. API keys are never sent back, only whether one is set.
 *
 * GET    /api/reporting                                          -> summary (reporter.getSummary), isLocal and isSecure
 * PUT    /api/reporting/commanders/:id/services/:service         { enabled?, serviceName? }  (secure connections only;
 *        turning on needs the service's API key and name first; clearing the name, or removing the key, turns it off)
 * PUT    /api/reporting/commanders/:id/services/:service/api-key { apiKey }                  (secure connections only;
 *        the first key turns the service on, if it has its name)
 * DELETE /api/reporting/commanders/:id/services/:service/api-key                             (secure connections only)
 * POST   /api/reporting/commanders/:id/pause                     { categories }
 * POST   /api/reporting/commanders/:id/resume                    { categories, held: 'send' | 'discard' }
 * POST   /api/reporting/commanders/:id/catch-up                  { action: 'send' | 'discard', selection? }
 *        (selection: [{ service, category: 'exploration' | 'other' }]; sending sends those and discards the rest)
 *
 * @param {object} options
 * @param {import('../../reporting/reporter.mjs').Reporter} options.reporter
 * @param {(request: import('express').Request) => boolean} [options.isLocal]  (for tests)
 */
export function createReportingRoutes({ reporter, isLocal = isLocalRequest }) {
  const router = express.Router();

  router.get('/', (request, response) => sendSummary(request, response));

  /** The commander and service named in the path, or an error answer (and null). */
  function findTarget(request, response, { needsService = false, onlySecure = false } = {}) {
    if (onlySecure && !isSecureRequest(request, isLocal)) {
      response.status(403).json({ error: 'Reporting settings and API keys can only be changed on the computer running EDJT, or over HTTPS.', code: 'insecure' });
      return null;
    }
    const commander = reporter.findCommander(Number(request.params.id));
    if (!commander) {
      response.status(404).json({ error: 'There is no such commander.' });
      return null;
    }
    const service = needsService ? reporter.services.find((candidate) => candidate.name === request.params.service) : null;
    if (needsService && !service) {
      response.status(404).json({ error: 'There is no such service.' });
      return null;
    }
    return { commander, service };
  }

  function sendSummary(request, response) {
    response.json({ ...reporter.getSummary(), isLocal: isLocal(request), isSecure: isSecureRequest(request, isLocal) });
  }

  router.put('/commanders/:id/services/:service', (request, response) => {
    const target = findTarget(request, response, { needsService: true, onlySecure: true });
    if (!target) return;
    const { enabled, serviceName } = request.body ?? {};
    if (enabled !== undefined && typeof enabled !== 'boolean') return response.status(400).json({ error: 'enabled must be true or false.' });
    if (serviceName !== undefined) {
      if (!target.service.serviceNameLabel) return response.status(400).json({ error: `${target.service.title} doesn't need a name.` });
      if (typeof serviceName !== 'string' || serviceName.trim().length > MAX_SERVICE_NAME_LENGTH) return response.status(400).json({ error: `The ${target.service.serviceNameLabel} is too long.` });
    }
    const { reportingSettings } = reporter;
    const { commander, service } = target;
    // A service can't be on without what it needs to send.
    if (enabled === true) {
      const name = serviceName !== undefined ? serviceName.trim() : reportingSettings.getServiceName(commander.key, service.name);
      if (service.needsApiKey && !reportingSettings.hasApiKey(commander.key, service.name)) return response.status(400).json({ error: `Add the ${service.title} API key first.` });
      if (service.serviceNameLabel && !name) return response.status(400).json({ error: `Add the ${service.serviceNameLabel} first.` });
    }
    if (serviceName !== undefined) reportingSettings.setServiceName(commander.key, service.name, serviceName.trim());
    if (enabled !== undefined) reporter.setServiceEnabled(commander, service.name, enabled);
    else if (serviceName !== undefined && !serviceName.trim() && reportingSettings.isEnabled(commander.key, service.name)) reporter.setServiceEnabled(commander, service.name, false);
    else reporter.publish();
    sendSummary(request, response);
  });

  router.put('/commanders/:id/services/:service/api-key', async (request, response) => {
    const target = findTarget(request, response, { needsService: true, onlySecure: true });
    if (!target) return;
    if (!target.service.needsApiKey) return response.status(400).json({ error: `${target.service.title} doesn't use an API key.` });
    const apiKey = typeof request.body?.apiKey === 'string' ? request.body.apiKey.trim() : '';
    if (!apiKey || apiKey.length > MAX_API_KEY_LENGTH || /\s/.test(apiKey)) return response.status(400).json({ error: 'That doesn\'t look like an API key.' });
    const { reportingSettings } = reporter;
    const { commander, service } = target;
    const isFirstKey = !reportingSettings.hasApiKey(commander.key, service.name);
    await reportingSettings.setApiKey(commander.key, service.name, apiKey);
    // Adding the key is turning the service on, once nothing else is missing (EDSM's name). A
    // replaced key leaves it as it was, so a service turned off stays off.
    const hasName = !service.serviceNameLabel || Boolean(reportingSettings.getServiceName(commander.key, service.name));
    if (isFirstKey && hasName && !reportingSettings.isEnabled(commander.key, service.name)) reporter.setServiceEnabled(commander, service.name, true);
    else reporter.publish();
    sendSummary(request, response);
  });

  router.delete('/commanders/:id/services/:service/api-key', (request, response) => {
    const target = findTarget(request, response, { needsService: true, onlySecure: true });
    if (!target) return;
    reporter.reportingSettings.removeApiKey(target.commander.key, target.service.name);
    // Without its key the service can't send, so it's turned off.
    if (reporter.reportingSettings.isEnabled(target.commander.key, target.service.name)) reporter.setServiceEnabled(target.commander, target.service.name, false);
    else reporter.publish();
    sendSummary(request, response);
  });

  function readCategories(request, response) {
    const categories = request.body?.categories;
    if (!Array.isArray(categories) || categories.length === 0 || !categories.every((category) => REPORTING_CATEGORIES.includes(category))) {
      response.status(400).json({ error: `categories must list some of: ${REPORTING_CATEGORIES.join(', ')}.` });
      return null;
    }
    return categories;
  }

  function readAction(value, response) {
    if (value === 'send' || value === 'discard') return value;
    response.status(400).json({ error: 'Choose send or discard.' });
    return null;
  }

  router.post('/commanders/:id/pause', (request, response) => {
    const target = findTarget(request, response);
    const categories = target && readCategories(request, response);
    if (!categories) return;
    reporter.pause(target.commander, categories);
    sendSummary(request, response);
  });

  router.post('/commanders/:id/resume', (request, response) => {
    const target = findTarget(request, response);
    const categories = target && readCategories(request, response);
    const action = categories && readAction(request.body?.held, response);
    if (!action) return;
    reporter.resume(target.commander, categories, action);
    sendSummary(request, response);
  });

  router.post('/commanders/:id/catch-up', (request, response) => {
    const target = findTarget(request, response);
    const action = target && readAction(request.body?.action, response);
    if (!action) return;
    // Market data is never held for a catch-up, so a selection names exploration or other.
    const selection = request.body?.selection ?? null;
    const isCell = (cell) => reporter.services.some((service) => service.name === cell?.service) && ['exploration', 'other'].includes(cell?.category);
    if (selection !== null && (!Array.isArray(selection) || !selection.every(isCell))) {
      response.status(400).json({ error: 'selection must list { service, category } pairs, the category exploration or other.' });
      return;
    }
    reporter.resolveCatchUp(target.commander, action, selection);
    sendSummary(request, response);
  });

  return router;
}
