import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapLimit } from '../server/exercises/map-limit.js';
import { checkPractice } from '../server/exercises/practice.js';
import { fakeLlm } from './helpers/fake-llm.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('never has more than 2 calls in flight, and keeps the result order', async () => {
  const pending = [];
  let inFlight = 0;
  let most = 0;
  const run = mapLimit(['a', 'b', 'c', 'd', 'e'], 2, async (item, i) => {
    inFlight++;
    most = Math.max(most, inFlight);
    const d = deferred();
    pending.push({ item, i, d });
    try {
      return `${await d.promise}${item}${i}`;
    } finally {
      inFlight--;
    }
  });

  await flush();
  assert.deepEqual(pending.map((p) => p.item), ['a', 'b']);
  // Finishing out of order: b first, then c starts.
  pending[1].d.resolve('2');
  await flush();
  assert.deepEqual(pending.map((p) => p.item), ['a', 'b', 'c']);
  pending[2].d.resolve('3');
  await flush();
  assert.deepEqual(pending.map((p) => p.item), ['a', 'b', 'c', 'd']);
  pending[0].d.resolve('1');
  await flush();
  assert.equal(pending.length, 5);
  pending[4].d.resolve('5');
  pending[3].d.resolve('4');

  assert.deepEqual(await run, ['1a0', '2b1', '3c2', '4d3', '5e4']);
  assert.equal(most, 2);
});

test('More practice sends the tutor at most 2 items at once, results in item order', async () => {
  let inFlight = 0;
  let most = 0;
  const llm = fakeLlm({ reply: { correct: false, error_type: 'other', error_span: '' } });
  const chatJson = llm.chatJson;
  llm.chatJson = async (...args) => {
    inFlight++;
    most = Math.max(most, inFlight);
    await flush();
    inFlight--;
    return chatJson(...args);
  };
  const items = Array.from({ length: 6 }, (_, i) => ({
    prompt: `Item ${i}.`, answer: [`Je ne travaille pas ${i}.`], note: 'ne … pas.', given: `Je pas ne travaille ${i}.`,
  }));
  const { results } = await checkPractice(llm, { type: 'translate', instruction: 'Translate.', items });
  assert.equal(llm.calls, 6);
  assert.equal(most, 2);
  assert.deepEqual(results.map((r) => r.expected), items.map((i) => i.answer[0]));
});

test('an empty list gives an empty result', async () => {
  assert.deepEqual(await mapLimit([], 2, async () => { throw new Error('not called'); }), []);
});

test('a failing call rejects, and no new call starts after it', async () => {
  const started = [];
  const failure = mapLimit([1, 2, 3, 4], 2, async (n) => {
    started.push(n);
    await flush();
    if (n === 1) throw new Error('boom');
    return n;
  });
  await assert.rejects(failure, /boom/);
  await flush();
  assert.ok(!started.includes(4), `started ${started}`);
});
