import 'dotenv/config';
import { readFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../server/config.js';
import { createPool, ensureDatabase, maskUrl, migrate } from '../server/db.js';
import { parseLexiqueGenders, saveWordGenders } from '../server/genders.js';
import { downloadOnce } from '../server/importers.js';
import { loadLemmatizer, parseLexiqueForms, resetLemmatizer, saveWordForms } from '../server/readings/lemmas.js';
import {
  REQUEST_TIMEOUT_MS, USER_AGENT, backfillCuratedLemmas, runSources, storybooksSource, storyweaverSignIn, storyweaverSource,
  vikidiaSource, wikisourceSource, withUserAgent,
} from '../server/readings/import.js';
import { envLine } from './env-file.js';
import { ask, askSecret } from './prompt.js';
import { storyweaverLogin } from './storyweaver-login.js';

const LEXIQUE_URL = 'http://www.lexique.org/databases/Lexique383/Lexique383.tsv';
const DATA_DIR = fileURLToPath(new URL('../data/', import.meta.url));
const ENV_PATH = new URL('../.env', import.meta.url);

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

function checkStoryweaver() {
  const http = withUserAgent((url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }));
  return storyweaverLogin({
    env: process.env,
    interactive: Boolean(process.stdin.isTTY),
    openPrompt() {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      return { ask: (q) => ask(rl, q), askSecret: (q) => askSecret(rl, q), close: () => rl.close() };
    },
    signIn: async (email, password) => Boolean(await storyweaverSignIn(http, email, password)),
    save: saveToEnv,
    log: console.log,
  });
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
  const lexique = await readFile(file, 'utf8');
  const saved = await saveWordForms(pool, parseLexiqueForms(lexique));
  console.log(`Base words: ${saved.forms} word forms, ${saved.lemmas} lemmas.`);
  console.log(`Word genders: ${await saveWordGenders(pool, parseLexiqueGenders(lexique))} word forms.`);
  resetLemmatizer();
  const lz = await loadLemmatizer(pool);

  const skipStoryweaver = await checkStoryweaver();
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
