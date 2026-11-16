import { Router } from 'express';
import { checkExercise, markSelf } from '../exercises/store.js';
import { BadRequestError } from '../levels.js';
import { idParam } from './reading.js';

const MAX_INT = 2 ** 31 - 1;

const isId = (v) => Number.isInteger(v) && v > 0 && v <= MAX_INT;
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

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
    if (typeof a.answer !== 'string') return 'each answer needs a string answer';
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

export function exercisesRoutes({ pool, llm }) {
  const router = Router();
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

  return router;
}
