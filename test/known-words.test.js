import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { knownWords, loadKnownWords } from '../server/known-words.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/seed/', import.meta.url));

test('knownWords takes every level unless given some', () => {
  const seed = {
    units: [
      { level: 'A1', items: [{ fr: 'chat', example_fr: 'Le chat dort.' }] },
      { level: 'B1', items: [{ fr: 'néanmoins' }] },
    ],
    lessons: [{ level: 'A1', drills: [{ prompt: 'Je ___ là.', answer: ['suis'] }] }],
  };
  assert.deepEqual(knownWords(seed), new Set(['chat', 'le', 'dort', 'néanmoins', 'je', 'là', 'suis']));
  assert.ok(!knownWords(seed, ['A1']).has('néanmoins'));
});

test('loadKnownWords reads a seed folder once and keeps the set', async () => {
  const known = await loadKnownWords(FIXTURE);
  assert.ok(known.has('suis'), 'from the être example');
  assert.ok(known.has('bonjour'));
  assert.equal(await loadKnownWords(FIXTURE), known);
});
