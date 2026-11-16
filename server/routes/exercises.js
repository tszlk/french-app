import { Router } from 'express';
import { LlmOfflineError, MAX_TEXT } from '../chat.js';
import { DEFAULTS } from '../config.js';
import { checkPractice, makePractice } from '../exercises/practice.js';
import { EXERCISE_TYPES, itemShapeErrors } from '../exercises/shape.js';
import { checkExercise, markSelf } from '../exercises/store.js';
import { BadRequestError } from '../levels.js';
import { idParam } from './reading.js';

const MAX_INT = 2 ** 31 - 1;
const MAX_PRACTICE_ITEMS = 10;

const isId = (v) => Number.isInteger(v) && v > 0 && v <= MAX_INT;
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isAnswer = (v) => typeof v === 'string' && v.length <= MAX_TEXT;
const ANSWER_ERROR = `must be a string of at most ${MAX_TEXT} characters`;

function duplicateId(list) {
  const seen = new Set();
  for (const { itemId } of list) {
    if (seen.has(itemId)) return itemId;
    seen.add(itemId);
  }
  return null;
}

function checkError(body) {
  if (!Array.isArray(body.answers)) return 'answers must be an array';
  for (const a of body.answers) {
    if (!isObject(a) || !isId(a.itemId)) return 'each answer needs a positive integer itemId';
    if (!isAnswer(a.answer)) return `each answer ${ANSWER_ERROR}`;
  }
  const dup = duplicateId(body.answers);
  if (dup !== null) return `item ${dup} is answered twice`;
  if (body.attemptId !== undefined && body.attemptId !== null && !isId(body.attemptId)) {
    return 'attemptId must be a positive integer';
  }
  return null;
}

function selfError(body) {
  if (!Array.isArray(body.marks) || body.marks.length === 0) return 'marks must be a non-empty array';
  for (const m of body.marks) {
    if (!isObject(m) || !isId(m.itemId)) return 'each mark needs a positive integer itemId';
    if (typeof m.right !== 'boolean') return 'each mark needs a boolean right';
  }
  const dup = duplicateId(body.marks);
  if (dup !== null) return `item ${dup} is marked twice`;
  return null;
}

const TYPE_ERROR = `type must be one of ${EXERCISE_TYPES.join(', ')}`;

function practiceCheckError(body) {
  if (!EXERCISE_TYPES.includes(body.type)) return TYPE_ERROR;
  if (typeof body.instruction !== 'string') return 'instruction must be a string';
  const { items } = body;
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_PRACTICE_ITEMS) {
    return `items must be an array of 1–${MAX_PRACTICE_ITEMS} items`;
  }
  for (const [i, item] of items.entries()) {
    const n = i + 1;
    if (!isObject(item)) return `item ${n} must be an object`;
    if (typeof item.prompt !== 'string' || typeof item.note !== 'string') return `item ${n} needs a string prompt and note`;
    if (!Array.isArray(item.answer)) return `item ${n} needs an answer list`;
    if (item.options !== undefined && item.options !== null && !Array.isArray(item.options)) {
      return `item ${n} options must be a list or null`;
    }
    if (!isAnswer(item.given)) return `item ${n} given ${ANSWER_ERROR}`;
    const errors = itemShapeErrors(body.type, item);
    if (errors.length) return `item ${n}: ${errors.join('; ')}`;
  }
  return null;
}

async function sendOrOffline(res, work) {
  try {
    res.json(await work());
  } catch (err) {
    if (err instanceof LlmOfflineError) return res.status(503).json({ error: err.message });
    throw err;
  }
}

export function exercisesRoutes({ pool, llm, config }) {
  const router = Router();
  const timeoutMs = config?.llm?.generationTimeoutMs ?? DEFAULTS.llmGenerationTimeoutMs;
  router.param('id', idParam);

  router.post('/exercises/:id/check', async (req, res) => {
    const body = req.body ?? {};
    const error = checkError(body);
    if (error) throw new BadRequestError(error);
    const answers = body.answers.map(({ itemId, answer }) => ({ itemId, answer }));
    res.json(await checkExercise(pool, llm, { exerciseId: req.id, answers, attemptId: body.attemptId ?? null }, new Date()));
  });

  router.post('/exercise-attempts/:id/self', async (req, res) => {
    const body = req.body ?? {};
    const error = selfError(body);
    if (error) throw new BadRequestError(error);
    const marks = body.marks.map(({ itemId, right }) => ({ itemId, right }));
    res.json(await markSelf(pool, { attemptId: req.id, marks }, new Date()));
  });

  router.post('/lessons/:slug/practice', async (req, res) => {
    const { type } = req.body ?? {};
    if (type !== undefined && type !== null && !EXERCISE_TYPES.includes(type)) throw new BadRequestError(TYPE_ERROR);
    await sendOrOffline(res, () => makePractice(pool, llm, { slug: req.params.slug, type: type ?? undefined, timeoutMs }));
  });

  router.post('/practice/check', async (req, res) => {
    const body = req.body ?? {};
    const error = practiceCheckError(body);
    if (error) throw new BadRequestError(error);
    const items = body.items.map(({ prompt, answer, note, given }) => ({ prompt, answer, note, given }));
    res.json(await checkPractice(llm, { type: body.type, instruction: body.instruction, items }));
  });

  return router;
}
