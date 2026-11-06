import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarisePlacement } from '../public/lib/placement.js';

const QUESTIONS = [
  { itemId: 1, direction: 'recog', prompt: 'chat', answerLang: 'en' },
  { itemId: 2, direction: 'prod', prompt: 'dog (noun, m)', answerLang: 'fr' },
];
const ANSWERS = ['cat', 'chat'];
const RESULTS = [
  { itemId: 1, direction: 'recog', correct: true, expected: ['cat', 'tomcat'] },
  { itemId: 2, direction: 'prod', correct: false, expected: ['chien'] },
];

test('pairs each question with its answer and the accepted answers', () => {
  const s = summarisePlacement('A1', QUESTIONS, ANSWERS, { score: 0.5, passed: false, completed: false, results: RESULTS });
  assert.deepEqual(s.rows, [
    { prompt: 'chat', direction: 'recog', answerLang: 'en', answer: 'cat', correct: true, expected: 'cat / tomcat' },
    { prompt: 'dog (noun, m)', direction: 'prod', answerLang: 'fr', answer: 'chat', correct: false, expected: 'chien' },
  ]);
  assert.equal(s.correct, 1);
  assert.equal(s.total, 2);
  assert.equal(s.pct, 50);
  assert.equal(s.scoreLine, '1 of 2 correct (50%) · pass mark 80%');
});

test('a fail says what is needed', () => {
  const s = summarisePlacement('A1', QUESTIONS, ANSWERS, { score: 0.5, passed: false, completed: false, results: RESULTS });
  assert.equal(s.passed, false);
  assert.equal(s.title, 'Not passed yet');
  assert.equal(s.note, 'You need 80% to pass. Keep reviewing and try again later.');
});

test('a pass that completes the level says so', () => {
  const all = RESULTS.map((r) => ({ ...r, correct: true }));
  const s = summarisePlacement('A1', QUESTIONS, ANSWERS, { score: 1, passed: true, completed: true, results: all });
  assert.equal(s.title, 'Passed');
  assert.equal(s.note, 'A1 is complete.');
  assert.equal(s.pct, 100);
});

test('a pass below 85% mastery explains when the level completes', () => {
  const all = RESULTS.map((r) => ({ ...r, correct: true }));
  const s = summarisePlacement('B1', QUESTIONS, ANSWERS, { score: 1, passed: true, completed: false, results: all });
  assert.equal(s.note, 'B1 completes once 85% of it is mastered.');
});

test('rounds the percentage', () => {
  const thirds = summarisePlacement('A1', QUESTIONS, ANSWERS, { score: 23 / 30, passed: false, completed: false, results: RESULTS });
  assert.equal(thirds.pct, 77);
});
