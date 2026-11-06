import 'dotenv/config';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../server/config.js';
import { createPool, ensureDatabase, maskUrl, migrate } from '../server/db.js';
import { attachExamples, createTatoebaCollector, downloadOnce, readLines } from '../server/importers.js';

const EXPORTS = 'https://downloads.tatoeba.org/exports/per_language/';
const URLS = {
  audio: `${EXPORTS}fra/fra_sentences_with_audio.tsv.bz2`,
  links: `${EXPORTS}fra/fra-eng_links.tsv.bz2`,
  english: `${EXPORTS}eng/eng_sentences.tsv.bz2`,
  french: `${EXPORTS}fra/fra_sentences.tsv.bz2`,
};
const DATA_DIR = fileURLToPath(new URL('../data/', import.meta.url));

const config = loadConfig();
if (!config.databaseUrl) {
  console.error('DATABASE_URL is not set. Run `npm run setup` first.');
  process.exit(1);
}

let pool;
try {
  const files = {};
  for (const [name, url] of Object.entries(URLS)) {
    const { file, downloaded } = await downloadOnce(url, DATA_DIR);
    console.log(`${downloaded ? 'Downloaded' : 'Using existing'} ${file}`);
    files[name] = file;
  }

  // The order matters: each pass keeps only what the next one needs.
  const collector = createTatoebaCollector();
  for await (const line of readLines(files.audio)) collector.addAudio(line);
  for await (const line of readLines(files.links)) collector.addLink(line);
  for await (const line of readLines(files.english)) collector.addEnglish(line);
  for await (const line of readLines(files.french)) collector.addFrench(line);
  const pairs = collector.pairs;
  let withEnglish = 0;
  let withAudio = 0;
  for (const { en, audioUrl } of pairs.values()) {
    if (en) withEnglish++;
    if (audioUrl) withAudio++;
  }

  await ensureDatabase(config.databaseUrl);
  pool = createPool(config.databaseUrl, config.tz);
  await migrate(pool);
  const counts = await attachExamples(pool, pairs);
  console.log(
    `Tatoeba: ${pairs.size} French sentences kept (${withEnglish} with English, ${withAudio} with audio); ` +
      `examples attached ${counts.examples}, word audio attached ${counts.audio}, example audio attached ${counts.exampleAudio}.`,
  );
} catch (err) {
  console.error(`Tatoeba import failed${pool ? ` on ${maskUrl(config.databaseUrl)}` : ''}: ${err.message || err.code}`);
  process.exitCode = 1;
} finally {
  await pool?.end();
}
