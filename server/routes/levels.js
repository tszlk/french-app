import { Router } from 'express';
import { currentLevel, dismissWarning, drawPlacement, forceLevel, gradePlacement, levelsAndPhase } from '../levels.js';
import { LEVELS } from '../seed.js';
import { cardPrompt } from '../session.js';

const MAX_INT = 2 ** 31 - 1;
const DIRECTIONS = ['recog', 'prod'];

const isId = (v) => Number.isInteger(v) && v > 0 && v <= MAX_INT;
const isOptional = (check) => (v) => v === undefined || check(v);
const isBool = (v) => typeof v === 'boolean';
const isPct = (v) => typeof v === 'number' && v >= 0 && v <= 1;

function answersError(body) {
  const { answers } = body;
  if (!Array.isArray(answers) || answers.length === 0) return 'answers must be a non-empty array';
  for (const a of answers) {
    if (!a || typeof a !== 'object') return 'each answer must be an object';
    if (!isId(a.itemId)) return 'itemId must be a positive integer';
    if (!DIRECTIONS.includes(a.direction)) return `direction must be one of ${DIRECTIONS.join(', ')}`;
    if (typeof a.answer !== 'string') return 'answer must be a string';
  }
  return null;
}

function forceError(body) {
  if (!LEVELS.includes(body.level)) return `level must be one of ${LEVELS.join(', ')}`;
  if (!isOptional(isPct)(body.pct)) return 'pct must be a number from 0 to 1';
  if (!isOptional(isBool)(body.completed)) return 'completed must be a boolean';
  if (!isOptional(isBool)(body.clear)) return 'clear must be a boolean';
  return null;
}

// CardDTO-like, minus anything that gives the answer away.
function placementDto(row) {
  const recog = row.direction === 'recog';
  return {
    itemId: row.id,
    direction: row.direction,
    kind: row.kind,
    prompt: cardPrompt(row),
    answerLang: recog ? 'en' : 'fr',
    audioUrl: recog ? row.audio_url : null,
    gender: row.gender,
    pos: row.pos,
  };
}

export function levelsRoutes({ pool }) {
  const router = Router();

  router.get('/levels', async (req, res) => {
    const { levels, phase } = await levelsAndPhase(pool, new Date());
    res.json({ levels, phase, current: await currentLevel(pool) });
  });

  router.post('/phase/dismiss', async (req, res) => {
    const now = new Date();
    await dismissWarning(pool, now);
    const { phase } = await levelsAndPhase(pool, now);
    res.json({ phase });
  });

  router.param('level', (req, res, next, level) => {
    if (!LEVELS.includes(level)) return res.status(400).json({ error: `level must be one of ${LEVELS.join(', ')}` });
    next();
  });

  router.get('/placement/:level', async (req, res) => {
    res.json((await drawPlacement(pool, req.params.level)).map(placementDto));
  });

  router.post('/placement/:level', async (req, res) => {
    const error = answersError(req.body ?? {});
    if (error) return res.status(400).json({ error });
    res.json(await gradePlacement(pool, req.params.level, req.body.answers, new Date()));
  });

  return router;
}

// Mounted only outside production (see app.js).
export function devLevelRoutes({ pool }) {
  const router = Router();

  router.post('/dev/force-level', async (req, res) => {
    const body = req.body ?? {};
    const error = forceError(body);
    if (error) return res.status(400).json({ error });
    const now = new Date();
    await forceLevel(pool, body, now);
    res.json(await levelsAndPhase(pool, now));
  });

  return router;
}
