import { Router } from 'express';

const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function feedbackError(body) {
  if (!nonEmpty(body.screen)) return 'screen must be a non-empty string';
  if (body.context !== undefined && body.context !== null && !isPlainObject(body.context)) return 'context must be an object';
  if (!nonEmpty(body.text)) return 'text must be a non-empty string';
  return null;
}

export function feedbackRoutes({ pool }) {
  const router = Router();

  router.post('/feedback', async (req, res) => {
    const body = req.body ?? {};
    const error = feedbackError(body);
    if (error) return res.status(400).json({ error });
    const { rows: [note] } = await pool.query(
      'insert into feedback (screen, context, text) values ($1, $2, $3) returning id, ts, screen, context, text',
      [body.screen.trim(), body.context ?? {}, body.text.trim()],
    );
    res.status(201).json(note);
  });

  router.get('/feedback', async (req, res) => {
    const { rows } = await pool.query('select id, ts, screen, context, text from feedback order by ts, id');
    res.json(rows);
  });

  return router;
}
