import 'dotenv/config';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool, ensureDatabase, maskUrl, migrate } from './db.js';
import { createLlmClient } from './llm.js';
import { applySeed, loadSeed, validateSeed } from './seed.js';

const SEED_DIR = fileURLToPath(new URL('../seed/', import.meta.url));

const config = loadConfig();
if (!config.databaseUrl) {
  console.error('DATABASE_URL is not set. Run `npm run setup` first.');
  process.exit(1);
}

function secretsOf(url) {
  try {
    const { password } = new URL(url);
    return password ? [password, decodeURIComponent(password)] : [];
  } catch {
    return [];
  }
}

const secrets = [...secretsOf(config.databaseUrl), config.llm.apiKey].filter(Boolean);

// Error text can quote a connection string; never let a secret reach the console.
function scrub(text) {
  return secrets.reduce((out, secret) => out.replaceAll(secret, '***'), String(text));
}

function logError(err) {
  console.error(scrub(err?.stack ?? err));
}

function describe(err) {
  return scrub(err?.message || err?.code || err);
}

async function seedIfEmpty(pool) {
  const { rows: [{ n }] } = await pool.query('select count(*)::int as n from items');
  if (n > 0) return;
  const seed = await loadSeed(SEED_DIR);
  const errors = validateSeed(seed);
  if (errors.length) {
    console.error(`Seed has ${errors.length} error(s):`);
    for (const error of errors) console.error(`  - ${error}`);
    process.exit(1);
  }
  const counts = await applySeed(pool, seed);
  console.log(`Seeded ${counts.items} items, ${counts.lessons} lessons, ${counts.pairs} minimal-pair sets, ${counts.readings} readings.`);
}

let pool;
try {
  await ensureDatabase(config.databaseUrl);
  pool = createPool(config.databaseUrl, config.tz);
  pool.on('error', logError);
  await migrate(pool);
  await seedIfEmpty(pool);
} catch (err) {
  console.error(`Cannot connect to Postgres at ${maskUrl(config.databaseUrl)}`);
  console.error(`  ${describe(err)}`);
  await pool?.end().catch(() => {});
  process.exit(1);
}

const llm = createLlmClient(config.llm);
const app = createApp({ pool, llm, config, logError });
const server = app.listen(config.port, (err) => {
  if (err) {
    console.error(`Cannot listen on port ${config.port}: ${describe(err)}`);
    process.exit(1);
  }
  console.log(`French app running on http://localhost:${config.port}`);
});

function shutdown() {
  server.close();
  pool.end().finally(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
