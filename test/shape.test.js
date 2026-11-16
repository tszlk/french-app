import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EXERCISE_TYPES, itemShapeErrors, wordsOf } from '../server/exercises/shape.js';

const NOTE = 'ne goes before the verb, pas after it.';

const VALID = {
  fill: { prompt: 'Je ne parle ___ allemand. (not)', answer: ['pas'], note: NOTE },
  choice: { prompt: "Ce n'est pas ___ stylo.", answer: ['un'], note: NOTE, options: ['un', 'de', 'du'] },
  conjugate: { prompt: 'Nous (ne pas / manger) ___ de viande.', answer: ['ne mangeons pas'], note: NOTE },
  transform: { prompt: "J'ai un chien.", answer: ["Je n'ai pas de chien."], note: NOTE },
  fix: { prompt: "Je n'ai pas un chien.", answer: ["Je n'ai pas de chien."], note: NOTE },
  order: {
    prompt: 'pas / ne / je / travaille',
    answer: ['Je ne travaille pas.'],
    note: NOTE,
    options: ['pas', 'ne', 'je', 'travaille'],
  },
  translate: { prompt: 'I never drink coffee.', answer: ['Je ne bois jamais de café.'], note: NOTE },
};

const errorsOf = (type, changes) => itemShapeErrors(type, { ...VALID[type], ...changes }).join('; ');

test('EXERCISE_TYPES: the seven types in order', () => {
  assert.deepEqual(EXERCISE_TYPES, ['fill', 'choice', 'conjugate', 'transform', 'fix', 'order', 'translate']);
});

test('itemShapeErrors: a valid item of every type has no errors', () => {
  for (const type of EXERCISE_TYPES) assert.deepEqual(itemShapeErrors(type, VALID[type]), [], type);
});

test('itemShapeErrors: missing prompt', () => {
  assert.match(errorsOf('transform', { prompt: undefined }), /prompt/);
  assert.match(errorsOf('transform', { prompt: '  ' }), /prompt/);
});

test('itemShapeErrors: no answers', () => {
  assert.match(errorsOf('transform', { answer: [] }), /answer/);
});

test('itemShapeErrors: missing note', () => {
  assert.match(errorsOf('transform', { note: undefined }), /note/);
});

test('itemShapeErrors: fill and conjugate prompts need the blank', () => {
  assert.match(errorsOf('fill', { prompt: 'Je ne parle allemand. (not)' }), /___/);
  assert.match(errorsOf('conjugate', { prompt: 'Nous (ne pas / manger) de viande.' }), /___/);
});

test('itemShapeErrors: choice needs 2–4 options', () => {
  assert.match(errorsOf('choice', { options: ['un'] }), /2–4 options/);
  assert.match(errorsOf('choice', { options: ['un', 'une', 'de', 'du', 'des'] }), /2–4 options/);
});

test('itemShapeErrors: choice answer must be one of its options', () => {
  assert.match(errorsOf('choice', { answer: ['des'] }), /one of its options/);
});

test('itemShapeErrors: choice has exactly one answer', () => {
  assert.match(errorsOf('choice', { answer: ['un', 'de'] }), /exactly one answer/);
});

test('itemShapeErrors: order tiles must match the answer words', () => {
  const errors = errorsOf('order', { prompt: 'ne / je / travaille', options: ['ne', 'je', 'travaille'] });
  assert.match(errors, /tiles/);
});

test('itemShapeErrors: order prompt must be its tiles joined with " / "', () => {
  assert.match(errorsOf('order', { prompt: 'je / ne / travaille / pas' }), /prompt/);
});

test('itemShapeErrors: order tiles ignore case and end punctuation', () => {
  const item = {
    prompt: 'pas / ne / Je / travaille',
    answer: ['je ne travaille pas'],
    note: NOTE,
    options: ['pas', 'ne', 'Je', 'travaille'],
  };
  assert.deepEqual(itemShapeErrors('order', item), []);
});

test('itemShapeErrors: fix prompt must differ from its answers after normalising', () => {
  assert.match(errorsOf('fix', { prompt: "je n’ai pas de chien" }), /mistake/);
});

test('wordsOf: normalised French words', () => {
  assert.deepEqual(wordsOf('  Je  n’ai  pas de cœur. '), ['je', "n'ai", 'pas', 'de', 'coeur']);
});
