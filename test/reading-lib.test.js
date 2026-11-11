import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bandChip, boldParts, creditParts, findSpan, offersAdaptation, scoreAnswers, scoreLine, sentenceWith,
} from '../public/lib/reading.js';
import { segment, wordKey } from '../public/lib/words.js';
import * as server from '../server/known-words.js';

const bold = (parts) => parts.filter((p) => p.bold).map((p) => p.text);
const joined = (parts) => parts.map((p) => p.text).join('');

test('boldParts bolds the selection inside its sentence and keeps the sentence intact', () => {
  const parts = boldParts('Le chat noir dort.', 'chat noir');
  assert.deepEqual(parts, [
    { text: 'Le ', bold: false }, { text: 'chat noir', bold: true }, { text: ' dort.', bold: false },
  ]);
});

test('boldParts ignores case, treats ’ and \' alike and any whitespace run as one space', () => {
  const sentence = 'Il va à\u00a0l’école,\n  puis  Rentre.';
  assert.deepEqual(bold(boldParts(sentence, "À l'école")), ['à\u00a0l’école']);
  assert.deepEqual(bold(boldParts(sentence, 'l’école, puis rentre')), ['l’école,\n  puis  Rentre']);
  assert.deepEqual(bold(boldParts('Un\u202f!', 'un !')), ['Un\u202f!']);
  assert.equal(joined(boldParts(sentence, 'puis rentre')), sentence);
});

test('boldParts prefers a whole word over the same letters inside another word', () => {
  assert.deepEqual(boldParts('Il lave la table.', 'la'), [
    { text: 'Il lave ', bold: false }, { text: 'la', bold: true }, { text: ' table.', bold: false },
  ]);
  // An elided form is whole even though a letter follows its apostrophe.
  assert.deepEqual(bold(boldParts('Elle l’aime, l’autre aussi.', "l'")), ['l’']);
});

test('boldParts leaves the sentence plain when the text is not in it', () => {
  assert.deepEqual(boldParts('Le chat dort.', 'chien'), [{ text: 'Le chat dort.', bold: false }]);
  assert.deepEqual(boldParts('Le chat dort.', '   '), [{ text: 'Le chat dort.', bold: false }]);
});

test('findSpan gives offsets in the original text, falling back to a part of a word', () => {
  assert.deepEqual(findSpan('Il  lave  LA table', 'la'), { start: 10, end: 12 });
  assert.deepEqual(findSpan('Il lave', 'la'), { start: 3, end: 5 });
  assert.equal(findSpan('Il lave', 'chat'), null);
});

test('sentenceWith finds the sentence holding a whole word, the preferred one first', () => {
  const sentences = ['Le chat dort.', 'Il lave la table.', 'La table est grande.'];
  assert.equal(sentenceWith(sentences, 'table', 2), 2);
  assert.equal(sentenceWith(sentences, 'table', 0), 1);
  assert.equal(sentenceWith(sentences, 'Lave', 0), 1);
  assert.equal(sentenceWith(sentences, 'chien', 0), -1);
  // "la" inside "lave" alone is not enough.
  assert.equal(sentenceWith(['Il lave.'], 'la', 0), -1);
});

test('scoreAnswers splits the score by language; scoreLine leaves out a language with no questions', () => {
  const questions = [
    { lang: 'en', answer: 0 }, { lang: 'en', answer: 1 }, { lang: 'en', answer: 2 }, { lang: 'fr', answer: 3 },
  ];
  const score = scoreAnswers(questions, [0, 2, 2, 3]);
  assert.deepEqual(score, { correctEn: 2, totalEn: 3, correctFr: 1, totalFr: 1 });
  assert.equal(scoreLine(score), 'English 2/3 · French 1/1');
  assert.equal(scoreLine(scoreAnswers(questions.slice(0, 3), [1, 1, 1])), 'English 1/3');
  assert.equal(scoreLine(scoreAnswers([{ lang: 'fr', answer: 0 }], [0])), 'French 1/1');
});

test('offersAdaptation when the text is more than one band harder than the selected band', () => {
  assert.equal(offersAdaptation('deep', 'stretch'), true);
  assert.equal(offersAdaptation('hard', 'stretch'), false);
  assert.equal(offersAdaptation('hard', 'easy'), true);
  assert.equal(offersAdaptation('comfortable', 'easy'), false);
  assert.equal(offersAdaptation(undefined, 'easy'), false);
  assert.equal(offersAdaptation('deep', undefined), false);
});

test('bandChip shows the band label and the rounded share of known words', () => {
  assert.equal(bandChip({ band: 'stretch', pct: 0.926 }), 'Stretch · 93% known');
  assert.equal(bandChip({ band: 'deep', pct: 0.5 }), 'Deep end · 50% known');
  assert.equal(bandChip({ band: null, pct: 0.5 }), null);
});

test('creditParts: credits, the source linked to the original, the licence linked when it has a link', () => {
  assert.deepEqual(creditParts({
    source: 'vikidia', credits: 'Contributeurs de Vikidia', sourceUrl: 'https://fr.vikidia.org/wiki/Chat',
    licence: 'CC BY-SA 3.0', licenceUrl: 'https://creativecommons.org/licenses/by-sa/3.0/',
  }), [
    { text: 'Contributeurs de Vikidia', lang: 'fr' },
    { text: 'Vikidia', href: 'https://fr.vikidia.org/wiki/Chat' },
    { text: 'CC BY-SA 3.0', href: 'https://creativecommons.org/licenses/by-sa/3.0/' },
  ]);
  // An adaptation links to its original's page by host name; a tutor story has no source link.
  assert.deepEqual(creditParts({
    source: 'llm', credits: 'X · adapté par le tuteur', sourceUrl: 'https://www.storyweaver.org.in/en/stories/1',
    licence: 'CC BY 4.0', licenceUrl: null,
  }), [
    { text: 'X · adapté par le tuteur', lang: 'fr' },
    { text: 'storyweaver.org.in', href: 'https://www.storyweaver.org.in/en/stories/1' },
    { text: 'CC BY 4.0' },
  ]);
  assert.deepEqual(creditParts({ source: 'curated', credits: null, sourceUrl: null, licence: null }), []);
});

test('the browser and the server split text into the same words', () => {
  assert.equal(server.segment, segment);
  assert.equal(server.wordKey, wordKey);
  assert.deepEqual(segment("L'école, aujourd'hui."), [
    { text: "L'", isWord: true }, { text: 'école', isWord: true }, { text: ', ', isWord: false },
    { text: "aujourd'hui", isWord: true }, { text: '.', isWord: false },
  ]);
});
