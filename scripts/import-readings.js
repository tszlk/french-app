import 'dotenv/config';
import { readFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../server/config.js';
import { createPool, ensureDatabase, maskUrl, migrate } from '../server/db.js';
import { downloadOnce } from '../server/importers.js';
import { loadLemmatizer, parseLexiqueForms, resetLemmatizer, saveWordForms } from '../server/readings/lemmas.js';
import {
  USER_AGENT, backfillCuratedLemmas, runSources, storybooksSource, storyweaverSource, vikidiaSource, wikisourceSource,
  withUserAgent,
} from '../server/readings/import.js';
import { envLine } from './env-file.js';

const LEXIQUE_URL = 'http://www.lexique.org/databases/Lexique383/Lexique383.tsv';
const DATA_DIR = fileURLToPath(new URL('../data/', import.meta.url));
const ENV_PATH = new URL('../.env', import.meta.url);

// Prints the prompt itself, then mutes readline's echo so the typed secret never shows (as in setup.js).
async function askSecret(rl, question) {
  process.stdout.write(`${question}: `);
  const write = rl._writeToOutput;
  rl._writeToOutput = (s) => {
    if (s.includes('\n')) write.call(rl, '\n');
  };
  try {
    return (await rl.question('')).trim();
  } finally {
    rl._writeToOutput = write;
  }
}

// Sets each key in .env: its line is replaced when present, else appended.
async function saveToEnv(values) {
  let text = await readFile(ENV_PATH, 'utf8').catch((err) => (err.code === 'ENOENT' ? '' : Promise.reject(err)));
  for (const [key, value] of Object.entries(values)) {
    const line = envLine(key, value);
    const existing = new RegExp(`^${key}=.*$`, 'm');
    if (existing.test(text)) text = text.replace(existing, () => line);
    else text += `${text && !text.endsWith('\n') ? '\n' : ''}${line}\n`;
  }
  await writeFile(ENV_PATH, text);
}

// StoryWeaver needs a free account: asked for once in a terminal and kept in .env. Returns why
// StoryWeaver is skipped, or null.
async function storyweaverLogin() {
  if (process.env.STORYWEAVER_EMAIL && process.env.STORYWEAVER_PASSWORD) return null;
  if (!process.stdin.isTTY) {
    return 'no STORYWEAVER_EMAIL / STORYWEAVER_PASSWORD in .env, and this is not a terminal to ask in';
  }
  console.log('StoryWeaver needs a free account (https://storyweaver.org.in). Press Enter to skip it.');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const email = (await rl.question('StoryWeaver email: ')).trim();
    if (!email) return 'no account given';
    const password = await askSecret(rl, 'StoryWeaver password');
    if (!password) return 'no password given';
    await saveToEnv({ STORYWEAVER_EMAIL: email, STORYWEAVER_PASSWORD: password });
    process.env.STORYWEAVER_EMAIL = email;
    process.env.STORYWEAVER_PASSWORD = password;
    console.log('Saved STORYWEAVER_EMAIL / STORYWEAVER_PASSWORD to .env.');
    return null;
  } finally {
    rl.close();
  }
}

const config = loadConfig();
if (!config.databaseUrl) {
  console.error('DATABASE_URL is not set. Run `npm run setup` first.');
  process.exit(1);
}

let pool;
try {
  await ensureDatabase(config.databaseUrl);
  pool = createPool(config.databaseUrl, config.tz);
  await migrate(pool);

  const { file, downloaded } = await downloadOnce(LEXIQUE_URL, DATA_DIR, { fetchImpl: withUserAgent(fetch) });
  console.log(`${downloaded ? 'Downloaded' : 'Using existing'} ${file}`);
  const saved = await saveWordForms(pool, parseLexiqueForms(await readFile(file, 'utf8')));
  console.log(`Base words: ${saved.forms} word forms, ${saved.lemmas} lemmas.`);
  resetLemmatizer();
  const lz = await loadLemmatizer(pool);

  const skipStoryweaver = await storyweaverLogin();
  const ctx = { fetchImpl: fetch, dataDir: DATA_DIR, env: process.env, userAgent: USER_AGENT, lz, log: console.log };
  const sources = [storybooksSource(ctx), ...(skipStoryweaver ? [] : [storyweaverSource(ctx)]), vikidiaSource(ctx), wikisourceSource(ctx)];
  if (skipStoryweaver) console.log(`StoryWeaver: skipped — ${skipStoryweaver}.`);

  const summary = await runSources(pool, lz, sources, console.log);
  const curated = await backfillCuratedLemmas(pool, lz);
  console.log(`Base words filled for ${curated} curated readings.`);

  const parts = summary.map((s) => `${s.name} ${s.count}`);
  if (skipStoryweaver) parts.splice(1, 0, 'storyweaver skipped');
  console.log(parts.join(' · '));
  for (const s of summary.filter((s) => s.error)) console.log(`${s.name} failed: ${s.error}`);
  if (summary.every((s) => s.error)) process.exitCode = 1;
} catch (err) {
  console.error(`Reading import failed${pool ? ` on ${maskUrl(config.databaseUrl)}` : ''}: ${err.message || err.code}`);
  process.exitCode = 1;
} finally {
  await pool?.end();
}
