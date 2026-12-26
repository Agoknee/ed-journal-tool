#!/usr/bin/env node
/**
 * Entry point. Kept free of top-level await so the same code can be bundled into a standalone executable.
 *
 * Also the SQL tool's query process (database/sql-query.mjs), started from this same script (or
 * executable) with SQL_WORKER_ENV set.
 */
import './intl-segmenter-fallback.mjs';
import { startApp } from './app.mjs';
import { runSqlWorker, SQL_WORKER_ENV } from './database/sql-query.mjs';

if (process.env[SQL_WORKER_ENV] === '1') runSqlWorker();
else startApp();
