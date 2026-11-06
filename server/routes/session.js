import { Router } from 'express';
import { buildSession, recordAnswer, recordSelfRating } from '../session.js';

const MAX_INT = 2 ** 31 - 1;
const RATINGS = ['again', 'hard', 'good', 'easy'];

const isId = (v) => Number.isInteger(v) && v > 0 && v <= MAX_INT;
const isMs = (v) => v === undefined || v === null || (Number.isInteger(v) && v >= 0 && v <= MAX_INT);
const isOptionalText = (v) => v === undefined || v === null || typeof v === 'string';

function answerError(body) {
  if (!isId(body.cardId)) return 'cardId must be a positive integer';
  if (typeof body.answer !== 'string') return 'answer must be a string';
  if (!isId(body.attempt)) return 'attempt must be a positive integer';
  if (!isMs(body.msTaken)) return 'msTaken must be a non-negative integer';
  return null;
}

function rateError(body) {
  if (!isId(body.cardId)) return 'cardId must be a positive integer';
  if (!RATINGS.includes(body.rating)) return `rating must be one of ${RATINGS.join(', ')}`;
  if (!isOptionalText(body.answer)) return 'answer must be a string';
  if (!isMs(body.msTaken)) return 'msTaken must be a non-negative integer';
  return null;
}

// Until the answer is final, the client must not learn it: drop `expected` and the
// diff segments that spell out the missing part of the target.
function hideAnswer(result) {
  if (result.final) return result;
  return { ...result, expected: null, diff: result.diff?.filter((s) => s.kind !== 'missing') ?? null };
}

export function sessionRoutes({ pool, llm, config }) {
  const router = Router();

  router.get('/session', async (req, res) => {
    res.json(await buildSession(pool, llm, new Date(), config));
  });

  router.post('/answer', async (req, res) => {
    const body = req.body ?? {};
    const error = answerError(body);
    if (error) return res.status(400).json({ error });
    const { cardId, answer, attempt, msTaken = null } = body;
    const result = await recordAnswer(pool, { cardId, answer, attempt, msTaken }, llm, new Date());
    res.json(hideAnswer(result));
  });

  router.post('/rate', async (req, res) => {
    const body = req.body ?? {};
    const error = rateError(body);
    if (error) return res.status(400).json({ error });
    const { cardId, rating, answer = null, msTaken = null } = body;
    res.json(await recordSelfRating(pool, { cardId, rating, answer, msTaken }, new Date()));
  });

  router.post('/lessons/:slug/seen', async (req, res) => {
    const { rows: [lesson] } = await pool.query(
      'update lessons set seen_at = now() where slug = $1 returning slug, seen_at',
      [req.params.slug],
    );
    if (!lesson) return res.status(404).json({ error: 'lesson not found' });
    res.json({ slug: lesson.slug, seenAt: lesson.seen_at });
  });

  return router;
}
