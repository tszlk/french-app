import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SEED_DIR } from '../server/config.js';
import { segment, wordKey } from '../server/routes/reading.js';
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

export function tokens(text) {
  return segment(text).filter((run) => run.isWord).map((run) => wordKey(run.text));
}

// Every token of the A1–A2 seed text: items' fr, alt_fr and example_fr, and drill prompts and answers.
export function knownWords(seed) {
  const known = new Set();
  const add = (text) => {
    if (typeof text === 'string') for (const token of tokens(text)) known.add(token);
  };
  for (const unit of seed.units.filter((u) => LEVELS.includes(u.level))) {
    for (const item of unit.items ?? []) {
      add(item.fr);
      (item.alt_fr ?? []).forEach(add);
      add(item.example_fr);
    }
  }
  for (const lesson of seed.lessons.filter((l) => LEVELS.includes(l.level))) {
    for (const drill of lesson.drills ?? []) {
      add(drill.prompt);
      (drill.answer ?? []).forEach(add);
    }
  }
  return known;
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
