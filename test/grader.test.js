import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalize, stripAccents, checkAnswer } from '../server/grader.js';

test('checkAnswer: curly apostrophe and trailing period still correct', () => {
  assert.equal(checkAnswer('J’ai faim.', ["j'ai faim"], { lang: 'fr' }).verdict, 'correct');
});

test('checkAnswer: English leading "the" and surrounding spaces ignored', () => {
  assert.equal(checkAnswer('  The cat ', ['cat'], { lang: 'en' }).verdict, 'correct');
});

test('checkAnswer: English leading "to" ignored', () => {
  assert.equal(checkAnswer('to eat', ['eat'], { lang: 'en' }).verdict, 'correct');
});

test('checkAnswer: missing accent is flagged accent with the matched answer', () => {
  const r = checkAnswer('etre', ['être'], { lang: 'fr' });
  assert.equal(r.verdict, 'accent');
  assert.equal(r.matched, 'être');
});

test('checkAnswer: two edits is wrong', () => {
  assert.equal(checkAnswer('bonjuor', ['bonjour'], { lang: 'fr' }).verdict, 'wrong');
});

test('checkAnswer: one edit on a 5+ letter word is a typo', () => {
  assert.equal(checkAnswer('bonjor', ['bonjour'], { lang: 'fr' }).verdict, 'typo');
});

test('checkAnswer: short word gets no typo leniency', () => {
  assert.equal(checkAnswer('lit', ['lot'], { lang: 'fr' }).verdict, 'wrong');
});

test('checkAnswer: blank answer is empty', () => {
  assert.equal(checkAnswer('   ', ['oui'], { lang: 'fr' }).verdict, 'empty');
});

test('checkAnswer: matches the right one of several accepted answers', () => {
  assert.equal(checkAnswer('house', ['home', 'house'], { lang: 'en' }).matched, 'house');
});

test('checkAnswer: French articles are never stripped', () => {
  assert.equal(checkAnswer('le chat', ['chat'], { lang: 'fr' }).verdict, 'wrong');
});

test('checkAnswer: oe ligature folded for French', () => {
  assert.equal(checkAnswer('coeur', ['cœur'], { lang: 'fr' }).verdict, 'correct');
});

test('checkAnswer: one-letter article gender error in a phrase is wrong, not typo', () => {
  assert.equal(checkAnswer('le maison', ['la maison'], { lang: 'fr' }).verdict, 'wrong');
});

test('checkAnswer: extra letter on a short article in a phrase is wrong, not typo', () => {
  assert.equal(checkAnswer('une chat', ['un chat'], { lang: 'fr' }).verdict, 'wrong');
});

test('checkAnswer: one-letter conjugation error on a short verb is wrong, not typo', () => {
  assert.equal(checkAnswer("j'as faim", ["j'ai faim"], { lang: 'fr' }).verdict, 'wrong');
});

test('checkAnswer: one edit inside a 5+ letter word of a phrase is a typo', () => {
  assert.equal(checkAnswer('la maisom', ['la maison'], { lang: 'fr' }).verdict, 'typo');
});

test('checkAnswer: correct and empty carry no diff', () => {
  assert.deepEqual(checkAnswer('chat', ['chat'], { lang: 'fr' }), { verdict: 'correct', matched: 'chat', diff: null });
  assert.deepEqual(checkAnswer('', ['chat'], { lang: 'fr' }), { verdict: 'empty', matched: null, diff: null });
});

test('checkAnswer: accent diff marks the wrong letter and the missing accented one', () => {
  assert.deepEqual(checkAnswer('etre', ['être'], { lang: 'fr' }).diff, [
    { text: 'e', kind: 'wrong' },
    { text: 'ê', kind: 'missing' },
    { text: 'tre', kind: 'same' },
  ]);
});

test('checkAnswer: typo diff shows the missing letter', () => {
  assert.deepEqual(checkAnswer('bonjor', ['bonjour'], { lang: 'fr' }).diff, [
    { text: 'bonjo', kind: 'same' },
    { text: 'u', kind: 'missing' },
    { text: 'r', kind: 'same' },
  ]);
});

test('checkAnswer: wrong diff is against the closest accepted answer, matched is null', () => {
  const r = checkAnswer('le chat', ['maison', 'chat'], { lang: 'fr' });
  assert.equal(r.matched, null);
  assert.deepEqual(r.diff, [
    { text: 'le ', kind: 'wrong' },
    { text: 'chat', kind: 'same' },
  ]);
});

test('normalize: lowercases, unifies apostrophes, collapses spaces, strips end punctuation', () => {
  assert.equal(normalize('  Qu’est-ce   QUE c‘est ?! ', { lang: 'fr' }), "qu'est-ce que c'est");
});

test('normalize: strips a leading English article only when asked', () => {
  assert.equal(normalize('An apple', { stripArticles: true, lang: 'en' }), 'apple');
  assert.equal(normalize('An apple', { lang: 'en' }), 'an apple');
});

test('stripAccents: removes marks and folds ligatures', () => {
  assert.equal(stripAccents('élève à Noël, œuvre, ex æquo'), 'eleve a Noel, oeuvre, ex aequo');
});
