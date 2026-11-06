import { Router } from 'express';

const MAX_INT = 2 ** 31 - 1;

const isId = (v) => Number.isInteger(v) && v > 0 && v <= MAX_INT;
const isWord = (v) => typeof v === 'string' && v !== '';

function logError(body) {
  if (!isId(body.pairId)) return 'pairId must be a positive integer';
  if (!isWord(body.played)) return 'played must be a non-empty string';
  if (!isWord(body.chosen)) return 'chosen must be a non-empty string';
  if (body.voice !== undefined && body.voice !== null && typeof body.voice !== 'string') return 'voice must be a string';
  return null;
}

export function pairsRoutes({ pool }) {
  const router = Router();

  router.post('/pairs/log', async (req, res) => {
    const body = req.body ?? {};
    const error = logError(body);
    if (error) return res.status(400).json({ error });
    const { pairId, played, chosen, voice = null } = body;

    const { rows: [pair] } = await pool.query('select words from minimal_pairs where id = $1', [pairId]);
    if (!pair) return res.status(404).json({ error: 'pair not found' });
    const words = pair.words.map((w) => w.fr);
    const stranger = [played, chosen].find((w) => !words.includes(w));
    if (stranger !== undefined) return res.status(400).json({ error: `${JSON.stringify(stranger)} is not a word of this pair` });

    const correct = chosen === played;
    await pool.query(
      'insert into pair_log (pair_id, played, chosen, correct, voice) values ($1, $2, $3, $4, $5)',
      [pairId, played, chosen, correct, voice],
    );
    res.json({ correct });
  });

  return router;
}
