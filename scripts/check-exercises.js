import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LlmOfflineError } from '../server/chat.js';
import { DEFAULTS, loadConfig, SEED_DIR } from '../server/config.js';
import { answerBlind } from '../server/exercises/practice.js';
import { checkAnswer } from '../server/grader.js';
import { createLlmClient } from '../server/llm.js';
import { loadSeed } from '../server/seed.js';

const exercisesFile = (lesson) => lesson.file.replace(/\.md$/, '.exercises.json');
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

// The items the tutor, answering blind, gets wrong: a likely mistake in the key.
// One tutor call per exercise, in turn: the local tutor serves one request at a time.
export async function checkExercises(seed, llm, { timeoutMs } = {}) {
  const mismatches = [];
  for (const lesson of seed.lessons) {
    for (const [i, exercise] of lesson.exercises.entries()) {
      const answers = await answerBlind(llm, exercise, { timeoutMs });
      exercise.items.forEach((item, j) => {
        if (checkAnswer(answers[j], item.answer, { lang: 'fr' }).verdict === 'correct') return;
        mismatches.push({
          file: exercisesFile(lesson), exercise: i + 1, type: exercise.type, prompt: item.prompt, expected: item.answer, tutor: answers[j],
        });
      });
    }
  }
  return mismatches;
}

export function formatMismatch({ file, exercise, type, prompt, expected, tutor }) {
  return `${file} Ex ${exercise} (${type}): ${prompt} — key ${expected.join(' | ')} / tutor ${tutor || '(no answer)'}`;
}

// Loaded here, not at import: importing this module (as the tests do) leaves process.env alone.
async function defaultTutor() {
  await import('dotenv/config');
  const config = loadConfig();
  return { llm: createLlmClient(config.llm), timeoutMs: config.llm.generationTimeoutMs ?? DEFAULTS.llmGenerationTimeoutMs };
}

export async function main(dir = SEED_DIR, tutor) {
  const { llm, timeoutMs } = tutor ?? await defaultTutor();
  const lessons = (await loadSeed(dir)).lessons.filter((l) => l.exercises.length);
  let total = 0;
  let found = 0;
  try {
    // Before the first progress line, so an offline tutor prints nothing else.
    if (!(await llm.health())) throw new LlmOfflineError();
    for (const lesson of lessons) {
      console.log(`Checking ${exercisesFile(lesson)} …`);
      const mismatches = await checkExercises({ lessons: [lesson] }, llm, { timeoutMs });
      total += lesson.exercises.length;
      found += mismatches.length;
      for (const m of mismatches) console.log(formatMismatch(m));
    }
  } catch (err) {
    if (!(err instanceof LlmOfflineError)) throw err;
    console.error('Tutor offline — start it and rerun.');
    process.exitCode = 1;
    return;
  }
  console.log(found
    ? `${plural(found, 'mismatch', 'mismatches')} in ${plural(total, 'exercise')}`
    : `All ${plural(total, 'exercise')} match the key`);
  if (found) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv[2] ?? SEED_DIR);
}
