import { Router } from 'express';
import { runInTransaction } from '../../database/database.mjs';
import { toJournalTimestamp } from '../../journals/journal-timestamp.mjs';

export const MAX_PROJECT_TITLE_LENGTH = 120;
/** A found project's key: its hub market, direction and first trip. */
const FOUND_PROJECT_KEY_PATTERN = /^\d+:(load|unload):\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/**
 * What the user decides about hauling projects (src/stats/hauling-projects.mjs), kept apart from the
 * hauling stats so rebuilds keep it. Changes are announced on the "hauling" topic.
 *
 * POST   /api/hauling-projects { title, commanderId (null: every commander), startAt, endAt (null: still going), replacesKey? }
 *        replacesKey: a found project whose times the user changed; it's hidden, as this replaces it
 * PUT    /api/hauling-projects/:id { the same }
 * DELETE /api/hauling-projects/:id
 * PUT    /api/hauling-project-overrides/:key { title?, isHidden?, isEnded? }
 *        for a project EDJT found; an empty title goes back to the one EDJT gave it
 * @param {import('node:sqlite').DatabaseSync} database
 * @param {import('../../events/event-hub.mjs').EventHub} eventHub
 */
export function createHaulingProjectRoutes(database, eventHub) {
  const router = Router();
  const insertProject = database.prepare(`
    INSERT INTO hauling_projects (title, commander_id, start_at, end_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
  `);
  const updateProject = database.prepare('UPDATE hauling_projects SET title = ?, commander_id = ?, start_at = ?, end_at = ?, updated_at = ? WHERE id = ?');
  const deleteProject = database.prepare('DELETE FROM hauling_projects WHERE id = ?');
  const selectCommander = database.prepare('SELECT 1 FROM commanders WHERE id = ?');
  const selectOverride = database.prepare('SELECT title, is_hidden AS isHidden, is_ended AS isEnded FROM hauling_project_overrides WHERE project_key = ?');
  const upsertOverride = database.prepare(`
    INSERT INTO hauling_project_overrides (project_key, title, is_hidden, is_ended, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (project_key) DO UPDATE SET title = excluded.title, is_hidden = excluded.is_hidden, is_ended = excluded.is_ended, updated_at = excluded.updated_at
  `);
  const deleteOverride = database.prepare('DELETE FROM hauling_project_overrides WHERE project_key = ?');

  /** The project's fields from a request body, or { error }. */
  const readProject = (body) => {
    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    if (!title) return { error: 'A title is needed.' };
    if (title.length > MAX_PROJECT_TITLE_LENGTH) return { error: `Titles are limited to ${MAX_PROJECT_TITLE_LENGTH} characters.` };
    const commanderId = body.commanderId === null || body.commanderId === undefined || body.commanderId === '' ? null : Number(body.commanderId);
    if (commanderId !== null && !selectCommander.get(commanderId)) return { error: 'No such commander.' };
    const startAt = parseTime(body.startAt);
    if (!startAt) return { error: 'A start time is needed.' };
    const endAt = body.endAt === null || body.endAt === undefined || body.endAt === '' ? null : parseTime(body.endAt);
    if (endAt === undefined) return { error: 'The end time isn’t a time.' };
    if (endAt && endAt <= startAt) return { error: 'The end has to be after the start.' };
    return { title, commanderId, startAt, endAt };
  };

  router.post('/hauling-projects', (request, response) => {
    const project = readProject(request.body);
    if (project.error) return response.status(400).json({ error: project.error });
    const replacesKey = request.body.replacesKey ?? null;
    if (replacesKey !== null && !FOUND_PROJECT_KEY_PATTERN.test(replacesKey)) return response.status(400).json({ error: 'Not a found project’s key.' });
    const now = new Date().toISOString();
    let lastInsertRowid;
    runInTransaction(database, () => {
      ({ lastInsertRowid } = insertProject.run(project.title, project.commanderId, project.startAt, project.endAt, now, now));
      // A found project whose times were changed: this replaces it, so it's hidden (keeping its title).
      if (replacesKey) {
        const current = selectOverride.get(replacesKey);
        upsertOverride.run(replacesKey, current?.title ?? null, 1, current?.isEnded ?? 0, now);
      }
    });
    eventHub.publish('hauling', {});
    response.status(201).json({ id: Number(lastInsertRowid), key: `manual:${lastInsertRowid}` });
  });

  router.put('/hauling-projects/:id', (request, response) => {
    const id = Number(request.params.id);
    const project = readProject(request.body);
    if (project.error) return response.status(400).json({ error: project.error });
    const { changes } = updateProject.run(project.title, project.commanderId, project.startAt, project.endAt, new Date().toISOString(), id);
    if (!changes) return response.status(404).json({ error: 'No such project.' });
    eventHub.publish('hauling', {});
    response.json({ id });
  });

  router.delete('/hauling-projects/:id', (request, response) => {
    const { changes } = deleteProject.run(Number(request.params.id));
    if (!changes) return response.status(404).json({ error: 'No such project.' });
    eventHub.publish('hauling', {});
    response.json({ id: Number(request.params.id) });
  });

  router.put('/hauling-project-overrides/:key', (request, response) => {
    const key = request.params.key;
    if (!FOUND_PROJECT_KEY_PATTERN.test(key)) return response.status(400).json({ error: 'Not a found project’s key.' });
    const current = selectOverride.get(key) ?? { title: null, isHidden: 0, isEnded: 0 };
    const body = request.body ?? {};
    const title = body.title === undefined ? current.title : (typeof body.title === 'string' ? body.title.trim() : '') || null;
    if (title && title.length > MAX_PROJECT_TITLE_LENGTH) return response.status(400).json({ error: `Titles are limited to ${MAX_PROJECT_TITLE_LENGTH} characters.` });
    const isHidden = body.isHidden === undefined ? current.isHidden : (body.isHidden ? 1 : 0);
    const isEnded = body.isEnded === undefined ? current.isEnded : (body.isEnded ? 1 : 0);
    // Nothing changed from what EDJT found: no row needed.
    if (!title && !isHidden && !isEnded) deleteOverride.run(key);
    else upsertOverride.run(key, title, isHidden, isEnded, new Date().toISOString());
    eventHub.publish('hauling', {});
    response.json({ key, title, isHidden: Boolean(isHidden), isEnded: Boolean(isEnded) });
  });

  return router;
}

/** A journal-style timestamp from an ISO time, null when missing, undefined when not a time. */
function parseTime(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  return Number.isNaN(Date.parse(value)) ? undefined : toJournalTimestamp(value);
}
