import 'dotenv/config';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool, ensureDatabase, maskUrl, migrate } from './db.js';
import { fillWordGenders } from './genders.js';
import { createLlmClient } from './llm.js';
import { applySeed, loadSeed, needsSeed, validateSeed } from './seed.js';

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

const secrets = [...secretsOf(config.databaseUrl), ...config.llm.endpoints.map((e) => e.apiKey)].filter(Boolean);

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

async function seedIfNeeded(pool) {
  const reason = await needsSeed(pool);
  if (!reason) return;
  if (reason === 'exercises') console.log('Lessons have no exercises yet: applying the seed.');
  const seed = await loadSeed(config.seedDir);
  const errors = validateSeed(seed);
  if (errors.length) {
    console.error(`Seed has ${errors.length} error(s):`);
    for (const error of errors) console.error(`  - ${error}`);
    process.exit(1);
  }
  const counts = await applySeed(pool, seed);
  console.log(`Seeded ${counts.items} items, ${counts.lessons} lessons, ${counts.exercises} exercises, ${counts.pairs} minimal-pair sets, ${counts.readings} readings.`);
}

let pool;
try {
  await ensureDatabase(config.databaseUrl);
  pool = createPool(config.databaseUrl, config.tz);
  pool.on('error', logError);
  await migrate(pool);
  await seedIfNeeded(pool);
} catch (err) {
  console.error(`Cannot connect to Postgres at ${maskUrl(config.databaseUrl)}`);
  console.error(`  ${describe(err)}`);
  await pool?.end().catch(() => {});
  process.exit(1);
}

// Word genders for Translate; the app works without them.
try {
  const genders = await fillWordGenders(pool);
  if (genders) console.log(`Word genders: ${genders} word forms from Lexique.`);
} catch (err) {
  console.error(`Word genders could not be loaded: ${describe(err)}`);
}

const llm = createLlmClient(config.llm);
const app = createApp({ pool, llm, config, logError });
const server = app.listen(config.port, config.host, (err) => {
  if (err) {
    console.error(`Cannot listen on ${config.host}:${config.port}: ${describe(err)}`);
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
