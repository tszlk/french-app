import { test } from 'node:test';
import assert from 'node:assert/strict';
import { State } from 'ts-fsrs';
import { newCardState, review, isMastered, toRow, fromRow } from '../server/srs.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const now = new Date('2026-11-06T09:00:00Z');

test('newCardState: delayDays shifts due by whole days', () => {
  assert.equal(newCardState(now, { delayDays: 1 }).due.getTime(), now.getTime() + DAY_MS);
});

test('newCardState: due defaults to now', () => {
  assert.equal(newCardState(now).due.getTime(), now.getTime());
});

test('review good on a new card: one rep, due in the future', () => {
  const { state, log } = review(newCardState(now), 'good', now);
  assert.equal(state.reps, 1);
  assert.ok(state.due > now);
  assert.ok(log);
});

test('review again: due within 1 day', () => {
  const { state } = review(newCardState(now), 'again', now);
  assert.ok(state.due.getTime() - now.getTime() <= DAY_MS);
});

test('review: unknown rating throws', () => {
  assert.throws(() => review(newCardState(now), 'perfect', now));
});

test('review good from Review state: scheduled_days strictly increase', () => {
  let state = newCardState(now);
  let t = now;
  while (state.state !== State.Review) {
    ({ state } = review(state, 'good', t));
    t = state.due;
  }
  const intervals = [];
  for (let i = 0; i < 4; i++) {
    ({ state } = review(state, 'good', t));
    intervals.push(state.scheduled_days);
    t = state.due;
  }
  for (let i = 1; i < intervals.length; i++) {
    assert.ok(intervals[i] > intervals[i - 1], `intervals not increasing: ${intervals}`);
  }
});

test('isMastered: empty list is not mastered', () => {
  assert.equal(isMastered([]), false);
});

test('isMastered: every stability >= 21 is mastered', () => {
  assert.equal(isMastered([{ stability: 21 }, { stability: 30 }]), true);
});

test('isMastered: one stability below 21 is not mastered', () => {
  assert.equal(isMastered([{ stability: 20.9 }, { stability: 30 }]), false);
});

test('toRow/fromRow round-trips a reviewed card', () => {
  const { state } = review(newCardState(now), 'good', now);
  assert.deepEqual(fromRow(toRow(state)), state);
});

test('toRow/fromRow round-trips a new card', () => {
  const state = newCardState(now, { delayDays: 1 });
  assert.deepEqual(fromRow(toRow(state)), state);
});

test('toRow uses the cards column names; fromRow accepts timestamp strings', () => {
  const { state } = review(newCardState(now), 'good', now);
  const row = toRow(state);
  assert.deepEqual(Object.keys(row).sort(), [
    'difficulty', 'due', 'lapses', 'last_review', 'learning_steps', 'reps',
    'scheduled_days', 'stability', 'state',
  ]);
  const back = fromRow({ ...row, id: 7, item_id: 3, due: row.due.toISOString(), last_review: row.last_review.toISOString() });
  assert.deepEqual(back, state);
});
