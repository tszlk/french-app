import { fileURLToPath } from 'node:url';
import express from 'express';
import { chatRoutes } from './routes/chat.js';
import { exercisesRoutes } from './routes/exercises.js';
import { feedbackRoutes } from './routes/feedback.js';
import { healthRoutes } from './routes/health.js';
import { lessonsRoutes } from './routes/lessons.js';
import { devLevelRoutes, levelsRoutes } from './routes/levels.js';
import { libraryRoutes } from './routes/library.js';
import { pairsRoutes } from './routes/pairs.js';
import { readingRoutes } from './routes/reading.js';
import { reportRoutes } from './routes/report.js';
import { sessionRoutes } from './routes/session.js';
import { settingsRoutes } from './routes/settings.js';
import { translateRoutes } from './routes/translate.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));

// devRoutes mounts /api/dev/* (manual testing only); off unless DEV_ROUTES=1.
export function createApp({ pool, llm, config, logError = console.error, devRoutes = process.env.DEV_ROUTES === '1' }) {
  const deps = { pool, llm, config };
  const app = express();
  app.use(express.json());

  app.use(
    '/api',
    sessionRoutes(deps), settingsRoutes(deps), healthRoutes(deps), levelsRoutes(deps),
    lessonsRoutes(deps), exercisesRoutes(deps), pairsRoutes(deps), readingRoutes(deps), libraryRoutes(deps), feedbackRoutes(deps),
    chatRoutes(deps), reportRoutes(deps), translateRoutes(deps),
  );
  if (devRoutes) app.use('/api', devLevelRoutes(deps));
  app.use('/api', (req, res) => res.status(404).json({ error: 'not found' }));
  app.use(express.static(PUBLIC_DIR));

  // Client errors (bad JSON, unknown card) carry `expose` and a 4xx status; so do tutor errors
  // meant for the learner, with 502 or 503.
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err.expose && err.status >= 400 && err.status < 500) {
      const error = err.type === 'entity.parse.failed' ? 'invalid JSON body' : err.message;
      return res.status(err.status).json({ error });
    }
    if (err.expose === true && (err.status === 502 || err.status === 503)) {
      return res.status(err.status).json({ error: err.message });
    }
    logError(err);
    res.status(500).json({ error: 'internal error' });
  });

  return app;
}
