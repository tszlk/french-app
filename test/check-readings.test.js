import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { knownWords, checkReading, checkReadings, MIN_COVERAGE } from '../scripts/check-readings.js';
import { SEED_DIR } from '../server/config.js';
import { loadSeed } from '../server/seed.js';

const SCRIPT = fileURLToPath(new URL('../scripts/check-readings.js', import.meta.url));
const FIXTURE = fileURLToPath(new URL('./fixtures/seed/', import.meta.url));

const seed = {
  units: [
    { level: 'A1', unit: 1, items: [
      { fr: 'école', alt_fr: ['lycée'], example_fr: "Je vais à l'école." },
      { fr: 'arc-en-ciel' },
    ] },
    { level: 'A2', unit: 19, items: [{ fr: 'aujourd\'hui', example_fr: 'Il fait beau.' }] },
    { level: 'B1', unit: 41, items: [{ fr: 'néanmoins' }] },
  ],
  lessons: [
    { level: 'A2', exercises: [{ type: 'fill', items: [{ prompt: 'Nous ___ partis. (être)', answer: ['sommes'] }] }] },
    { level: 'B1', exercises: [{ type: 'fill', items: [{ prompt: 'Il ___ venu. (être)', answer: ['serait'] }] }] },
  ],
  readings: [
    { file: 'readings/a2-01-ok.json', level: 'A2', title: 'Ok', body_fr: "Aujourd'hui, Paris : l'école." },
    { file: 'readings/a2-02-low.json', level: 'A2', title: 'Low', body_fr: 'Néanmoins il fait beau.' },
    { file: 'readings/b1-01.json', level: 'B1', title: 'B1', body_fr: 'Néanmoins.' },
  ],
};

test('known words come from A1–A2 item fr, alt_fr, example_fr and drill prompts and answers', () => {
  const known = knownWords(seed);
  for (const word of ['école', 'lycée', 'je', 'vais', 'à', "l'", 'arc', 'en', 'ciel', "aujourd'hui", 'il', 'fait', 'beau',
    'nous', 'partis', 'être', 'sommes']) {
    assert.ok(known.has(word), word);
  }
  for (const word of ['néanmoins', 'serait', 'venu', '___']) assert.ok(!known.has(word), word);
});

test('a reading is tokenised like the reader: lowercase, elisions and hyphens split, stop list and numbers known', () => {
  const known = knownWords(seed);
  assert.deepEqual(checkReading({ body_fr: "Aujourd'hui, Paris : l'École, 20 ans." }, known), {
    tokens: 6, coverage: 5 / 6, unknown: ['ans'],
  });
  assert.deepEqual(checkReading({ body_fr: 'Arc-en-ciel ! Lycée ?' }, known), { tokens: 4, coverage: 1, unknown: [] });
});

test('checkReadings reports A1–A2 readings and flags those under the threshold', () => {
  const results = checkReadings(seed);
  assert.deepEqual(results.map((r) => [r.file, r.coverage, r.ok]), [
    ['readings/a2-01-ok.json', 1, true],
    ['readings/a2-02-low.json', 3 / 4, false],
  ]);
  assert.deepEqual(results[1].unknown, ['néanmoins']);
  assert.equal(MIN_COVERAGE, 0.95);
});

test('the script prints each reading and exits 1 when one is under the threshold', async () => {
  const run = promisify(execFile)(process.execPath, [SCRIPT, FIXTURE]);
  const err = await run.then(() => null, (e) => e);
  assert.ok(err, 'expected a non-zero exit');
  assert.equal(err.code, 1);
  assert.match(err.stdout, /a2-01-le-marche\.json/);
  assert.match(err.stdout, /unknown: .*marché/);
});

test('every real seed reading reaches the coverage threshold', async () => {
  const results = checkReadings(await loadSeed(SEED_DIR));
  assert.ok(results.length >= 20);
  const low = results.filter((r) => !r.ok).map((r) => `${r.file} ${r.coverage.toFixed(3)}: ${r.unknown.join(', ')}`);
  assert.deepEqual(low, []);
});
