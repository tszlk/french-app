import { Router } from 'express';
import { chatMessages, explainError, LlmOfflineError, MAX_TEXT, roleplayTurn } from '../chat.js';
import { currentLevel } from '../levels.js';
import { LEVELS, loadScenarios } from '../seed.js';

const MAX_INT = 2 ** 31 - 1;

const isId = (v) => Number.isInteger(v) && v > 0 && v <= MAX_INT;
const isText = (v) => typeof v === 'string' && v.trim() !== '' && v.trim().length <= MAX_TEXT;

function turnError(body) {
  if (body.sessionId !== undefined && body.sessionId !== null && !isId(body.sessionId)) {
    return 'sessionId must be a positive integer or null';
  }
  if (typeof body.scenarioId !== 'string' || body.scenarioId === '') return 'scenarioId must be a non-empty string';
  if (!isText(body.text)) return `text must be a non-empty string of at most ${MAX_TEXT} characters`;
  return null;
}

function explainBodyError(body) {
  for (const key of ['prompt', 'expected', 'answer']) {
    if (typeof body[key] !== 'string' || body[key].length > MAX_TEXT) {
      return `${key} must be a string of at most ${MAX_TEXT} characters`;
    }
  }
  if (!body.prompt.trim() || !body.expected.trim()) return 'prompt and expected must not be empty';
  return null;
}

// LlmOfflineError has no `expose`, so the app's error handler would make it a 500.
export async function sendOrOffline(res, work) {
  try {
    res.json(await work());
  } catch (err) {
    if (err instanceof LlmOfflineError) return res.status(503).json({ error: err.message });
    throw err;
  }
}

export function chatRoutes({ pool, llm, config }) {
  const router = Router();

  router.get('/scenarios', async (req, res) => {
    const top = LEVELS.indexOf(await currentLevel(pool));
    const scenarios = await loadScenarios(config.seedDir);
    res.json(scenarios.filter((s) => LEVELS.indexOf(s.level) <= top));
  });

  router.post('/chat', async (req, res) => {
    const body = req.body ?? {};
    const error = turnError(body);
    if (error) return res.status(400).json({ error });
    const input = { sessionId: body.sessionId ?? null, scenarioId: body.scenarioId, userText: body.text.trim() };
    await sendOrOffline(res, () => roleplayTurn(pool, llm, input, { seedDir: config.seedDir }));
  });

  router.get('/chat/:sessionId', async (req, res) => {
    const id = /^\d+$/.test(req.params.sessionId) ? Number(req.params.sessionId) : NaN;
    if (!isId(id)) return res.status(400).json({ error: 'sessionId must be a positive integer' });
    res.json({ messages: await chatMessages(pool, id) });
  });

  router.post('/explain', async (req, res) => {
    const body = req.body ?? {};
    const error = explainBodyError(body);
    if (error) return res.status(400).json({ error });
    const { prompt, expected, answer } = body;
    const level = await currentLevel(pool);
    await sendOrOffline(res, () => explainError(llm, { prompt, expected, answer, level }));
  });

  return router;
}
