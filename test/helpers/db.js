import 'dotenv/config';
import { loadConfig } from '../../server/config.js';
import { createPool, ensureDatabase, migrate } from '../../server/db.js';

const dbName = (url) => decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));

// getTestPool wipes its database, so it must be a *_test database and not the real one.
export function assertTestDatabase(testUrl, realUrl) {
  const name = dbName(testUrl);
  if (!name.endsWith('_test')) {
    throw new Error(`Refusing to reset "${name}": the TEST_DATABASE_URL database name must end with _test.`);
  }
  if (realUrl && dbName(realUrl) === name) {
    throw new Error(`Refusing to reset "${name}": TEST_DATABASE_URL names the same database as DATABASE_URL.`);
  }
}

export async function getTestPool() {
  const config = loadConfig();
  if (!config.testDatabaseUrl) throw new Error('TEST_DATABASE_URL is not set (run npm run setup)');
  assertTestDatabase(config.testDatabaseUrl, config.databaseUrl);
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
