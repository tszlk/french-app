import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitSentences } from '../public/lib/sentences.js';
import { segment } from '../server/routes/reading.js';

const joined = (sentences) => sentences.flatMap((s) => s.runs).map((r) => r.text).join('');
const texts = (sentences) => sentences.map((s) => s.text);

test('splits a reading into sentences whose runs join back to the text exactly', () => {
  const body = 'Marie habite à Lyon. Elle aime le café !\n\nLe matin, elle lit… Puis elle part.';
  const sentences = splitSentences(segment(body));
  assert.deepEqual(texts(sentences), [
    'Marie habite à Lyon.',
    'Elle aime le café !',
    'Le matin, elle lit…',
    'Puis elle part.',
  ]);
  assert.equal(joined(sentences), body);
});

test('the space between sentences starts the next sentence, so the terminator ends its own', () => {
  const [first, second] = splitSentences(segment('Ça va ? Oui.'));
  assert.equal(first.runs.at(-1).text, ' ?');
  assert.equal(second.runs[0].text, ' ');
  assert.equal(second.text, 'Oui.');
});

test('closing quotes stay with their sentence, opening quotes go to the next', () => {
  const body = 'Il dit : « Bonjour. » « Salut ! » répond Paul.';
  const sentences = splitSentences(segment(body));
  assert.deepEqual(texts(sentences), ['Il dit : « Bonjour. »', '« Salut ! » répond Paul.']);
  assert.equal(joined(sentences), body);
});

test('text without a terminator is one sentence; trailing space stays in the last sentence', () => {
  assert.deepEqual(texts(splitSentences(segment('Bonjour Paul'))), ['Bonjour Paul']);
  const sentences = splitSentences(segment('Bonjour. Merci.\n'));
  assert.deepEqual(texts(sentences), ['Bonjour.', 'Merci.']);
  assert.equal(joined(sentences), 'Bonjour. Merci.\n');
});

test('word runs keep their fields; split punctuation runs are not words', () => {
  const runs = [
    { text: 'Oui', isWord: true, known: true, itemId: 3 },
    { text: '. ', isWord: false, known: false, itemId: null },
    { text: 'Non', isWord: true, known: false, itemId: 4 },
  ];
  const sentences = splitSentences(runs);
  assert.deepEqual(sentences[0].runs, [runs[0], { text: '.', isWord: false, known: false, itemId: null }]);
  assert.deepEqual(sentences[1].runs, [{ text: ' ', isWord: false, known: false, itemId: null }, runs[2]]);
});

test('an empty reading has no sentences', () => {
  assert.deepEqual(splitSentences([]), []);
});
