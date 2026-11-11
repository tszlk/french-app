import { test } from 'node:test';
import assert from 'node:assert/strict';
import dotenv from 'dotenv';
import { envLine } from '../scripts/env-file.js';

const roundTrip = (value) => dotenv.parse(envLine('KEY', value)).KEY;

test('plain values are written as they are', () => {
  assert.equal(envLine('LLM_MODEL', 'qwen38-27b'), 'LLM_MODEL=qwen38-27b');
  assert.equal(envLine('LLM_API_KEY', ''), 'LLM_API_KEY=');
});

test('values dotenv would cut or change are quoted so they read back intact', () => {
  for (const value of ['sk-a!#%&(1', 'a b', ' lead', "it's#1", 'say "hi" #', 'p@ss:w/rd%40']) {
    assert.equal(roundTrip(value), value, value);
  }
});

test('a value using every quote character cannot be written safely', () => {
  assert.throws(() => envLine('KEY', 'a\'b"c`d#'), /KEY/);
});
