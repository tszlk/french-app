import { test } from 'node:test';
import assert from 'node:assert/strict';
import { speechText } from '../public/lib/speakable.js';
import { selectionSpeech } from '../public/lib/select-speak.js';

test('speechText keeps plain French as it is, whitespace tidied', () => {
  assert.equal(speechText('  le   livre '), 'le livre');
  assert.equal(speechText('Est-ce que tu viens ?'), 'Est-ce que tu viens ?');
});

test('speechText reads slashed alternatives as a list', () => {
  assert.equal(speechText('un/une'), 'un, une');
  assert.equal(speechText("de / d'"), "de, d'");
});

test('speechText drops optional endings in brackets', () => {
  assert.equal(speechText('heure(s)'), 'heure');
  assert.equal(speechText("Quand j'étais petit(e) …"), "Quand j'étais petit …");
});

test('speechText reads word endings without their hyphens', () => {
  assert.equal(speechText('-ais, -ait, -aient'), 'ais, ait, aient');
  assert.equal(speechText('-iss-'), 'iss');
});

test('speechText reads arrows as a pause, not as a symbol', () => {
  assert.equal(speechText('prendre → prendr-'), 'prendre, prendr');
});

test('speechText turns blanks into a pause', () => {
  assert.equal(speechText('Il ___ à Paris.'), 'Il … à Paris.');
});

test('speechText is null when there is nothing to say', () => {
  for (const text of ['', '   ', '—', '…', null, undefined]) assert.equal(speechText(text), null, String(text));
  assert.equal(speechText('14 h 30'), '14 h 30');
});

test('selectionSpeech cleans a selection like speechText', () => {
  assert.equal(selectionSpeech(' Il y a\n des stylos. '), 'Il y a des stylos.');
  assert.equal(selectionSpeech('  '), null);
});

test('selectionSpeech ignores selections too long to be a phrase', () => {
  assert.equal(selectionSpeech('mot '.repeat(200)), null);
});
