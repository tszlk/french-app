import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SEED_DIR } from '../server/config.js';
import { knownWords as seedWords, tokens } from '../server/known-words.js';
import { loadSeed } from '../server/seed.js';

export const MIN_COVERAGE = 0.95;
const LEVELS = ['A1', 'A2'];

// Proper nouns used in the readings: names, not vocabulary to learn. Numerals are known too.
export const STOP_LIST = new Set([
  'paris', 'lyon', 'marseille', 'lille', 'nantes', 'strasbourg', 'londres', 'france',
  'anne', 'julie', 'léa', 'léo', 'luc', 'marc', 'marie', 'max', 'paul', 'sophie', 'thomas',
  'dupont', 'martin', 'monet', 'van', 'gogh',
]);

const isNumber = (token) => /^\p{N}+$/u.test(token);

// Every token of the A1–A2 seed text (see server/known-words.js), the words the readings may use.
export function knownWords(seed) {
  return seedWords(seed, LEVELS);
}

export function checkReading(reading, known) {
  const all = tokens(reading.body_fr);
  const unknown = all.filter((t) => !known.has(t) && !STOP_LIST.has(t) && !isNumber(t));
  return {
    tokens: all.length,
    coverage: all.length ? (all.length - unknown.length) / all.length : 1,
    unknown: [...new Set(unknown)],
  };
}

export function checkReadings(seed) {
  const known = knownWords(seed);
  return seed.readings
    .filter((r) => LEVELS.includes(r.level))
    .map((reading) => {
      const result = checkReading(reading, known);
      return { file: reading.file, title: reading.title, ...result, ok: result.coverage >= MIN_COVERAGE };
    });
}

async function main(dir) {
  const results = checkReadings(await loadSeed(dir));
  for (const r of results) {
    const pct = `${(r.coverage * 100).toFixed(1)}%`;
    console.log(`${r.ok ? 'ok  ' : 'LOW '} ${pct.padStart(6)}  ${r.file} (${r.tokens} tokens)  unknown: ${r.unknown.join(', ') || '-'}`);
  }
  const low = results.filter((r) => !r.ok).length;
  console.log(low
    ? `${low} of ${results.length} readings under ${MIN_COVERAGE * 100}% coverage`
    : `All ${results.length} readings at or above ${MIN_COVERAGE * 100}% coverage`);
  if (low) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv[2] ?? SEED_DIR);
}
