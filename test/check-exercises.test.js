import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkExercises, formatMismatch, main } from '../scripts/check-exercises.js';
import { loadSeed } from '../server/seed.js';
import { fakeLlm } from './helpers/fake-llm.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/seed/', import.meta.url));
const WRONG_PROMPT = 'Elles (ne pas / être) ___ contentes.';

async function mtimes(dir) {
  const out = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    out[file] = (await stat(file)).mtimeMs;
  }
  return out;
}

// Answers each item with its key's model answer, except WRONG_PROMPT.
function keyedLlm(seed) {
  const key = new Map(seed.lessons.flatMap((l) => l.exercises.flatMap((e) => e.items.map((i) => [i.prompt, i.answer[0]]))));
  return fakeLlm({
    reply: (messages) => {
      const { items } = JSON.parse(messages.at(-1).content);
      return { answers: items.map(({ prompt }) => (prompt === WRONG_PROMPT ? 'ne sommes pas' : key.get(prompt))) };
    },
  });
}

test('checkExercises returns the one item the tutor answers against the key, one call per exercise in turn', async () => {
  const before = await mtimes(FIXTURE);
  const seed = await loadSeed(FIXTURE);
  const llm = keyedLlm(seed);
  let inFlight = 0;
  let maxInFlight = 0;
  const chatJson = llm.chatJson;
  llm.chatJson = async (...args) => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      await new Promise((resolve) => setImmediate(resolve));
      return await chatJson(...args);
    } finally {
      inFlight--;
    }
  };

  const mismatches = await checkExercises(seed, llm, { timeoutMs: 1234 });

  assert.deepEqual(mismatches, [{
    file: 'lessons/a1-01-etre.exercises.json',
    exercise: 3,
    type: 'conjugate',
    prompt: WRONG_PROMPT,
    expected: ['ne sont pas'],
    tutor: 'ne sommes pas',
  }]);
  assert.equal(llm.calls, 5);
  assert.equal(maxInFlight, 1);
  assert.ok(llm.log.every((call) => call.opts.timeoutMs === 1234));
  assert.deepEqual(await mtimes(FIXTURE), before);
});

test('a mismatch prints as file, exercise and type, prompt, key and tutor answer', () => {
  assert.equal(
    formatMismatch({
      file: 'lessons/a1-01-etre.exercises.json', exercise: 5, type: 'translate', prompt: 'I am tired.',
      expected: ['Je suis fatigué.', 'Je suis fatiguée.'], tutor: 'Je fatigué.',
    }),
    'lessons/a1-01-etre.exercises.json Ex 5 (translate): I am tired. — key Je suis fatigué. | Je suis fatiguée. / tutor Je fatigué.',
  );
});

function captureConsole(t) {
  const lines = [];
  t.mock.method(console, 'log', (...args) => lines.push(args.join(' ')));
  t.mock.method(console, 'error', (...args) => lines.push(args.join(' ')));
  return lines;
}

test('main prints progress, each mismatch and a summary, and exits 1 on mismatches', async (t) => {
  const llm = keyedLlm(await loadSeed(FIXTURE));
  const lines = captureConsole(t);
  const callsAt = [];
  const log = console.log;
  console.log = (...args) => {
    callsAt.push(llm.calls);
    log(...args);
  };
  try {
    await main(FIXTURE, { llm, timeoutMs: 1000 });
    assert.equal(process.exitCode, 1);
  } finally {
    process.exitCode = undefined;
  }
  assert.deepEqual(lines, [
    'Checking lessons/a1-01-etre.exercises.json …',
    `lessons/a1-01-etre.exercises.json Ex 3 (conjugate): ${WRONG_PROMPT} — key ne sont pas / tutor ne sommes pas`,
    '1 mismatch in 5 exercises',
  ]);
  assert.deepEqual(callsAt, [0, 5, 5], "the progress line comes before the lesson's tutor calls");
});

test('main says so when every answer matches the key', async (t) => {
  const lines = captureConsole(t);
  const seed = await loadSeed(FIXTURE);
  const key = new Map(seed.lessons.flatMap((l) => l.exercises.flatMap((e) => e.items.map((i) => [i.prompt, i.answer[0]]))));
  const llm = fakeLlm({ reply: (messages) => ({ answers: JSON.parse(messages.at(-1).content).items.map((i) => key.get(i.prompt)) }) });
  try {
    await main(FIXTURE, { llm, timeoutMs: 1000 });
    assert.equal(process.exitCode, undefined);
  } finally {
    process.exitCode = undefined;
  }
  assert.equal(lines.at(-1), 'All 5 exercises match the key');
});

test('main reports an offline tutor in one line and exits 1', async (t) => {
  const lines = captureConsole(t);
  try {
    await main(FIXTURE, { llm: fakeLlm({ healthy: false }), timeoutMs: 1000 });
    assert.equal(process.exitCode, 1);
  } finally {
    process.exitCode = undefined;
  }
  assert.deepEqual(lines, ['Tutor offline — start it and rerun.']);
});
