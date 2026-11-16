import { Router } from 'express';
import { defaultPracticeType } from '../exercises/practice.js';
import { lessonExercises, lessonProgress } from '../exercises/store.js';

export function lessonsRoutes({ pool, llm }) {
  const router = Router();

  router.get('/lessons', async (req, res) => {
    const { rows } = await pool.query(
      `select slug, title, cefr_level, unit, seen_at from lessons
        order by cefr_level, unit nulls last, sort_order, slug`,
    );
    const progress = await lessonProgress(pool);
    res.json(rows.map((l) => {
      const { done, total } = progress.get(l.slug) ?? { done: 0, total: 0 };
      return {
        slug: l.slug, title: l.title, level: l.cefr_level, unit: l.unit, seen: l.seen_at !== null,
        exercisesDone: done, exercisesTotal: total,
      };
    }));
  });

  router.get('/lessons/:slug', async (req, res) => {
    const { rows: [lesson] } = await pool.query(
      'select slug, title, cefr_level, body_md from lessons where slug = $1',
      [req.params.slug],
    );
    if (!lesson) return res.status(404).json({ error: 'lesson not found' });
    const exercises = await lessonExercises(pool, lesson.slug);
    res.json({
      slug: lesson.slug,
      title: lesson.title,
      level: lesson.cefr_level,
      bodyMd: lesson.body_md,
      exercises,
      practiceType: defaultPracticeType(exercises),
      llmOnline: llm.cachedHealth(),
    });
  });

  return router;
}
