import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../server/config.js';
import { createPool, ensureDatabase, maskUrl, migrate } from '../server/db.js';
import { downloadOnce, importLexique, parseLexique } from '../server/importers.js';
import { createLlmClient } from '../server/llm.js';

const LEXIQUE_URL = 'http://www.lexique.org/databases/Lexique383/Lexique383.tsv';
const DATA_DIR = fileURLToPath(new URL('../data/', import.meta.url));

const config = loadConfig();
if (!config.databaseUrl) {
  console.error('DATABASE_URL is not set. Run `npm run setup` first.');
  process.exit(1);
}

let pool;
try {
  const { file, downloaded } = await downloadOnce(LEXIQUE_URL, DATA_DIR);
  console.log(`${downloaded ? 'Downloaded' : 'Using existing'} ${file}`);
  const entries = parseLexique(await readFile(file, 'utf8'));

  await ensureDatabase(config.databaseUrl);
  pool = createPool(config.databaseUrl, config.tz);
  await migrate(pool);
  const llm = createLlmClient(config.llm);
  const r = await importLexique(pool, entries, llm, {
    onProgress: (done, total) => console.log(`  glossing ${done} / ${total}`),
  });

  console.log(
    `Lexique: parsed ${r.parsed} lemmas; ${r.candidates} uncurated B1/B2 lemmas; ` +
      `inserted B1 ${r.inserted.B1}, B2 ${r.inserted.B2}; updated ${r.updated}; removed ${r.removed} no longer selected.`,
  );
  const rerun = r.offline ? ' (LLM offline — rerun `npm run import` later)' : '';
  console.log(`glossed ${r.glossed} / ${r.toGloss}${rerun}`);
} catch (err) {
  console.error(`Lexique import failed${pool ? ` on ${maskUrl(config.databaseUrl)}` : ''}: ${err.message || err.code}`);
  process.exitCode = 1;
} finally {
  await pool?.end();
}
