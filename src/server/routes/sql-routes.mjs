import { Router } from 'express';
import { SqlQueryRunner } from '../../database/sql-query.mjs';

/**
 * Raw SQL query tool. Queries run in a process of their own on a read-only connection, so they
 * can't modify data, and a slow one is stopped rather than freezing the server (SqlQueryRunner).
 * @param {object} options
 * @param {string} options.databasePath
 * @param {import('node:sqlite').DatabaseSync} options.database  main connection, used to list the schema
 * @param {string} options.entryScript  the app's entry script, which the query process runs
 * @param {number} [options.timeLimitMs]
 */
export function createSqlRoutes({ databasePath, database, entryScript, timeLimitMs }) {
  const router = Router();
  const runner = new SqlQueryRunner({ databasePath, entryScript, timeLimitMs });

  // GET /api/sql/schema -> tables/views and their columns
  router.get('/schema', (request, response) => {
    const schemaObjects = database.prepare(`
      SELECT name, type FROM sqlite_schema
      WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'
      ORDER BY type, name
    `).all();
    const tables = schemaObjects.map((schemaObject) => ({
      ...schemaObject,
      columns: database.prepare(`SELECT name, type FROM pragma_table_info(?)`).all(schemaObject.name),
    }));
    response.json({ tables });
  });

  // POST /api/sql { query: "SELECT ..." }
  router.post('/', async (request, response) => {
    const queryText = typeof request.body?.query === 'string' ? request.body.query.trim() : '';
    if (!queryText) {
      response.status(400).json({ error: 'A "query" string is required.' });
      return;
    }
    try {
      response.json(await runner.run(queryText));
    } catch (error) {
      response.status(error.status ?? 500).json({ error: error.message });
    }
  });

  /** Closes the query process, resolving once it's gone (for tests; it also closes when idle, or when the app exits). */
  router.closeDatabase = () => runner.close();
  return router;
}
