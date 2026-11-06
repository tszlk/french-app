import 'dotenv/config';
import { loadConfig } from '../../server/config.js';
import { createPool, ensureDatabase, migrate } from '../../server/db.js';

export async function getTestPool() {
  const config = loadConfig();
  if (!config.testDatabaseUrl) throw new Error('TEST_DATABASE_URL is not set (run npm run setup)');
  await ensureDatabase(config.testDatabaseUrl);
  const pool = createPool(config.testDatabaseUrl, config.tz);
  try {
    await pool.query('drop schema if exists public cascade');
    await pool.query('create schema public');
    await migrate(pool);
  } catch (err) {
    await pool.end();
    throw err;
  }
  return pool;
}
