import 'dotenv/config';
import { loadConfig } from '../server/config.js';
import { createPool, ensureDatabase, maskUrl, migrate } from '../server/db.js';

const config = loadConfig();
if (!config.databaseUrl) {
  console.error('DATABASE_URL is not set. Run `npm run setup` first.');
  process.exit(1);
}

let pool;
try {
  await ensureDatabase(config.databaseUrl);
  pool = createPool(config.databaseUrl, config.tz);
  const applied = await migrate(pool);
  console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Database is up to date.');
} catch (err) {
  console.error(`Migration failed on ${maskUrl(config.databaseUrl)}: ${err.message || err.code}`);
  process.exitCode = 1;
} finally {
  await pool?.end();
}
