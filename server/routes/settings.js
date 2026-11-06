import { Router } from 'express';
import { getSettings, saveSettings, validateSettingsPatch } from '../settings.js';

export function settingsRoutes({ pool }) {
  const router = Router();

  router.get('/settings', async (req, res) => {
    res.json(await getSettings(pool));
  });

  router.put('/settings', async (req, res) => {
    const error = validateSettingsPatch(req.body);
    if (error) return res.status(400).json({ error });
    await saveSettings(pool, req.body);
    res.json(await getSettings(pool));
  });

  return router;
}
