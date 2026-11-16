import 'dotenv/config';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../server/config.js';
import { createPool, ensureDatabase, maskUrl, migrate } from '../server/db.js';
import { applySeed, loadSeed, validateSeed } from '../server/seed.js';

const SEED_DIR = fileURLToPath(new URL('../seed/', import.meta.url));

const config = loadConfig();
if (!config.databaseUrl) {
  console.error('DATABASE_URL is not set. Run `npm run setup` first.');
  process.exit(1);
}

let seed;
try {
  seed = await loadSeed(SEED_DIR);
} catch (err) {
  console.error(`Cannot load seed: ${err.message}`);
  process.exit(1);
}

const errors = validateSeed(seed);
if (errors.length) {
  console.error(`Seed has ${errors.length} error(s):`);
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}

let pool;
try {
  await ensureDatabase(config.databaseUrl);
  pool = createPool(config.databaseUrl, config.tz);
  await migrate(pool);
  const counts = await applySeed(pool, seed);
  const { removed } = counts;
  console.log(
    `Seeded ${counts.items} items, ${counts.lessons} lessons, ${counts.exercises} exercises, ${counts.pairs} minimal-pair sets, ` +
      `${counts.readings} readings (${seed.scenarios.length} scenarios read from seed/scenarios.json).`,
  );
  console.log(
    `Removed stale rows no longer in seed/: ${removed.items} items, ${removed.lessons} lessons, ` +
      `${removed.exercises} exercises, ${removed.pairs} minimal-pair sets, ${removed.readings} readings.`,
  );
} catch (err) {
  console.error(`Seeding failed on ${maskUrl(config.databaseUrl)}: ${err.message || err.code}`);
  process.exitCode = 1;
} finally {
  await pool?.end();
}
