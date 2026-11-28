import pg from 'pg';
import { ensureGlobalChat } from '../src/chats/global.js';
import { createDb } from '../src/db/client.js';
import { runMigrations } from '../src/db/migrate.js';
import { TEST_DATABASE_URL } from './helpers.js';

/** Creates the test database if needed and migrates it once per run. */
export default async function setup(): Promise<void> {
  const url = new URL(TEST_DATABASE_URL);
  const dbName = url.pathname.slice(1);
  url.pathname = '/postgres';

  const admin = new pg.Client({ connectionString: url.toString() });
  await admin.connect();
  const { rowCount } = await admin.query('select 1 from pg_database where datname = $1', [dbName]);
  if (!rowCount) {
    await admin.query(`create database "${dbName}"`);
  }
  await admin.end();

  const { db, pool } = createDb(TEST_DATABASE_URL);
  await runMigrations(db);
  await ensureGlobalChat(db);
  await pool.end();
}
