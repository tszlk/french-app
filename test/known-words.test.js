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
    lessons: [{ level: 'A1', exercises: [{ type: 'fill', items: [{ prompt: 'Je ___ là.', answer: ['suis'] }] }] }],
  };
  assert.deepEqual(knownWords(seed), new Set(['chat', 'le', 'dort', 'néanmoins', 'je', 'là', 'suis']));
  assert.ok(!knownWords(seed, ['A1']).has('néanmoins'));
});

test('exercise items give their prompts, answers and options, but not translate or fix prompts', () => {
  const seed = {
    lessons: [{ level: 'A1', exercises: [
      { type: 'choice', items: [{ prompt: 'Tu ___ prêt ?', answer: ['es'], options: ['es', 'est', 'êtes'] }] },
      { type: 'order', items: [{ prompt: 'chat / un / ai / j', answer: ["J'ai un chat."], options: ['chat', 'un', 'ai', 'j'] }] },
      { type: 'translate', items: [{ prompt: 'We are ready.', answer: ['Nous sommes prêts.'] }] },
      { type: 'fix', items: [{ prompt: 'Ils sommes contents.', answer: ['Ils sont contents.'] }] },
    ] }],
  };
  const known = knownWords(seed);
  for (const word of ['tu', 'prêt', 'es', 'est', 'êtes', 'chat', 'un', 'ai', 'nous', 'sommes', 'prêts', 'ils', 'sont', 'contents']) {
    assert.ok(known.has(word), word);
  }
  for (const word of ['we', 'are', 'ready']) assert.ok(!known.has(word), `${word} is English`);
  const onlyFix = knownWords({ lessons: [{ level: 'A1', exercises: [seed.lessons[0].exercises[3]] }] });
  assert.ok(!onlyFix.has('sommes'), "a fix prompt's mistake is not a known word");
});

test('loadKnownWords reads a seed folder once and keeps the set', async () => {
  const known = await loadKnownWords(FIXTURE);
  assert.ok(known.has('suis'), 'from the être example');
  assert.ok(known.has('bonjour'));
  assert.equal(await loadKnownWords(FIXTURE), known);
});
