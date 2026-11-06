import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMeanings } from '../public/lib/meanings.js';

test('splits comma-separated meanings and trims them', () => {
  assert.deepEqual(parseMeanings(' frog ,  little   frog,toad '), ['frog', 'little frog', 'toad']);
});

test('drops empty pieces and repeats, keeping the first spelling', () => {
  assert.deepEqual(parseMeanings('frog,, Frog , ,toad,'), ['frog', 'toad']);
});

test('blank input gives no meanings', () => {
  assert.deepEqual(parseMeanings(''), []);
  assert.deepEqual(parseMeanings(' , ,'), []);
});
