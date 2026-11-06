import { Router } from 'express';
import { writeReport } from '../report.js';

export function reportRoutes({ pool, llm, config }) {
  const router = Router();

  router.post('/report', async (req, res) => {
    const { mdPath, jsonPath, markdown } = await writeReport(pool, llm, {
      now: new Date(), tz: config.tz, dir: config.reportsDir,
    });
    res.json({ mdPath, jsonPath, markdown });
  });

  return router;
}
