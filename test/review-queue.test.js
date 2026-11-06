import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewQueue } from '../public/lib/review-queue.js';

const a = { cardId: 1 };
const b = { cardId: 2 };
const c = { cardId: 3 };

test('a card rated Again goes once more to the end of the queue', () => {
  const { queue, record } = reviewQueue([a, b, c]);
  record(a, { verdict: 'wrong', rating: 'again' });
  assert.deepEqual(queue, [a, b, c, a]);
  record(b, { verdict: 'correct', rating: 'good' });
  record(c, { verdict: 'self', rating: 'again' });
  assert.deepEqual(queue, [a, b, c, a, c]);
});

test('each card is re-queued at most once per session', () => {
  const { queue, record } = reviewQueue([a, b]);
  record(a, { verdict: 'wrong', rating: 'again' });
  record(a, { verdict: 'wrong', rating: 'again' });
  assert.deepEqual(queue, [a, b, a]);
});

test('hard, good and typo endings stay put; the input list is not changed', () => {
  const cards = [a, b];
  const { queue, record } = reviewQueue(cards);
  record(a, { verdict: 'typo', rating: 'hard' });
  record(b, { verdict: 'accent', rating: 'good' });
  assert.deepEqual(queue, [a, b]);
  record(a, { verdict: 'wrong', rating: 'again' });
  assert.deepEqual(cards, [a, b]);
});
