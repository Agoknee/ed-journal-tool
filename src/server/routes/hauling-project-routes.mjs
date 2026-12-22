import { Router } from 'express';
import { runInTransaction } from '../../database/database.mjs';
import { toJournalTimestamp } from '../../journals/journal-timestamp.mjs';
import { getTripId } from '../../stats/hauling-projects.mjs';
import { createHaulingProjectSource } from '../../stats/modules/hauling.mjs';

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
 *
 * A change to a found project is saved with the project's trips then, so it stays with the project
 * when more hauling changes its key (matchOverrides in hauling-projects.mjs). A change that was
 * carried over that way is moved to the project's new key when it's changed again.
 * @param {import('node:sqlite').DatabaseSync} database
 * @param {import('../../events/event-hub.mjs').EventHub} eventHub
 * @param {object} [options]
 * @param {() => object[]} [options.getProjects]  the found projects (the hauling module's, by default)
 */
export function createHaulingProjectRoutes(database, eventHub, { getProjects = createHaulingProjectSource(database) } = {}) {
  const router = Router();
  const insertProject = database.prepare(`
    INSERT INTO hauling_projects (title, commander_id, start_at, end_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
  `);
  const updateProject = database.prepare('UPDATE hauling_projects SET title = ?, commander_id = ?, start_at = ?, end_at = ?, updated_at = ? WHERE id = ?');
  const deleteProject = database.prepare('DELETE FROM hauling_projects WHERE id = ?');
  const selectCommander = database.prepare('SELECT 1 FROM commanders WHERE id = ?');
  const selectOverride = database.prepare('SELECT title, is_hidden AS isHidden, is_ended AS isEnded, trip_ids AS tripIds FROM hauling_project_overrides WHERE project_key = ?');
  const upsertOverride = database.prepare(`
    INSERT INTO hauling_project_overrides (project_key, title, is_hidden, is_ended, trip_ids, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (project_key) DO UPDATE SET title = excluded.title, is_hidden = excluded.is_hidden, is_ended = excluded.is_ended,
      trip_ids = excluded.trip_ids, updated_at = excluded.updated_at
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
    if (endAt === undefined) return { error: 'The end time isn\'t a time.' };
    if (endAt && endAt <= startAt) return { error: 'The end has to be after the start.' };
    return { title, commanderId, startAt, endAt };
  };

  /**
   * Saves a change to a found project: under its key, with its trips now. One carried over from an
   * earlier key starts from that, and moves here.
   * @param {string} key
   * @param {(current: { title: string | null, isHidden: number, isEnded: number }) => { title: string | null, isHidden: number, isEnded: number }} change
   */
  const saveOverride = (key, change, now) => {
    const project = getProjects().find((candidate) => candidate.key === key && !candidate.isManual);
    const carriedKey = project?.overrideKey && project.overrideKey !== key ? project.overrideKey : null;
    const current = selectOverride.get(key) ?? (carriedKey ? selectOverride.get(carriedKey) : null) ?? { title: null, isHidden: 0, isEnded: 0, tripIds: null };
    const next = change(current);
    const tripIds = project ? JSON.stringify(project.trips.map(getTripId)) : current.tripIds;
    runInTransaction(database, () => {
      if (carriedKey) deleteOverride.run(carriedKey);
      // Nothing changed from what EDJT found: no row needed.
      if (!next.title && !next.isHidden && !next.isEnded) deleteOverride.run(key);
      else upsertOverride.run(key, next.title, next.isHidden, next.isEnded, tripIds, now);
    });
    return next;
  };

  router.post('/hauling-projects', (request, response) => {
    const project = readProject(request.body);
    if (project.error) return response.status(400).json({ error: project.error });
    const replacesKey = request.body.replacesKey ?? null;
    if (replacesKey !== null && !FOUND_PROJECT_KEY_PATTERN.test(replacesKey)) return response.status(400).json({ error: 'Not a found project\'s key.' });
    const now = new Date().toISOString();
    // A found project whose times were changed: this replaces it, so it's hidden (keeping its title).
    if (replacesKey) saveOverride(replacesKey, (current) => ({ ...current, isHidden: 1 }), now);
    const { lastInsertRowid } = insertProject.run(project.title, project.commanderId, project.startAt, project.endAt, now, now);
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
    if (!FOUND_PROJECT_KEY_PATTERN.test(key)) return response.status(400).json({ error: 'Not a found project\'s key.' });
    const body = request.body ?? {};
    const title = body.title === undefined ? undefined : (typeof body.title === 'string' ? body.title.trim() : '') || null;
    if (title && title.length > MAX_PROJECT_TITLE_LENGTH) return response.status(400).json({ error: `Titles are limited to ${MAX_PROJECT_TITLE_LENGTH} characters.` });
    const saved = saveOverride(key, (current) => ({
      title: title === undefined ? current.title : title,
      isHidden: body.isHidden === undefined ? current.isHidden : (body.isHidden ? 1 : 0),
      isEnded: body.isEnded === undefined ? current.isEnded : (body.isEnded ? 1 : 0),
    }), new Date().toISOString());
    eventHub.publish('hauling', {});
    response.json({ key, title: saved.title, isHidden: Boolean(saved.isHidden), isEnded: Boolean(saved.isEnded) });
  });

  return router;
}

/** A journal-style timestamp from an ISO time, null when missing, undefined when not a time. */
function parseTime(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  return Number.isNaN(Date.parse(value)) ? undefined : toJournalTimestamp(value);
}
