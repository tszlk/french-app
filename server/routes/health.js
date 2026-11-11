import { Router } from 'express';

export function healthRoutes({ pool, llm }) {
  const router = Router();

  router.get('/health', async (req, res) => {
    const [db, llmOnline] = await Promise.all([
      pool.query('select 1').then(() => true, () => false),
      llm.health(),
    ]);
    res.status(db ? 200 : 503).json({ db, llm: llmOnline, llmModel: llmOnline ? llm.activeModel() : null });
  });

  return router;
}
