import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickFrenchVoices } from '../public/lib/voices.js';

const names = (voices) => voices.map((v) => v.name);

test('keeps only French voices, natural/online ones first', () => {
  const voices = [
    { name: 'Microsoft Denise Online (Natural)', lang: 'fr-FR' },
    { name: 'Microsoft Hortense', lang: 'fr-FR' },
    { name: 'Google US', lang: 'en-US' },
  ];
  assert.deepEqual(names(pickFrenchVoices(voices, [])), ['Microsoft Denise Online (Natural)', 'Microsoft Hortense']);
});

test('preferred names come first, then Natural|Google|Online, then the rest in original order', () => {
  const voices = [
    { name: 'Microsoft Hortense', lang: 'fr-FR' },
    { name: 'Amélie', lang: 'fr-CA' },
    { name: 'Google français', lang: 'fr-FR' },
    { name: 'Microsoft Henri Online (Natural)', lang: 'fr-FR' },
    { name: 'Microsoft Paul', lang: 'fr-FR' },
    { name: 'Daniel', lang: 'en-GB' },
  ];
  assert.deepEqual(names(pickFrenchVoices(voices, ['Microsoft Paul'])), [
    'Microsoft Paul',
    'Google français',
    'Microsoft Henri Online (Natural)',
    'Microsoft Hortense',
    'Amélie',
  ]);
});

test('matches lang case-insensitively and with underscores (fr_FR on some platforms)', () => {
  const voices = [{ name: 'A', lang: 'FR-fr' }, { name: 'B', lang: 'fr_BE' }, { name: 'C', lang: 'fi-FI' }];
  assert.deepEqual(names(pickFrenchVoices(voices, [])), ['A', 'B']);
});

test('returns an empty list when no French voice is installed', () => {
  assert.deepEqual(pickFrenchVoices([{ name: 'Google US', lang: 'en-US' }], []), []);
  assert.deepEqual(pickFrenchVoices([], []), []);
});
