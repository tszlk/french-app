import { Router } from 'express';

export function lessonsRoutes({ pool }) {
  const router = Router();

  router.get('/lessons', async (req, res) => {
    const { rows } = await pool.query(
      `select slug, title, cefr_level, unit, seen_at from lessons
        order by cefr_level, unit nulls last, sort_order, slug`,
    );
    res.json(rows.map((l) => ({ slug: l.slug, title: l.title, level: l.cefr_level, unit: l.unit, seen: l.seen_at !== null })));
  });

  router.get('/lessons/:slug', async (req, res) => {
    const { rows: [lesson] } = await pool.query(
      'select slug, title, cefr_level, body_md from lessons where slug = $1',
      [req.params.slug],
    );
    if (!lesson) return res.status(404).json({ error: 'lesson not found' });
    const { rows: drills } = await pool.query(
      `select id, prompt, fr, alt_fr, en from items
        where lesson_slug = $1 and kind = 'grammar_drill'
        order by id`,
      [lesson.slug],
    );
    res.json({
      slug: lesson.slug,
      title: lesson.title,
      level: lesson.cefr_level,
      bodyMd: lesson.body_md,
      drills: drills.map((d) => ({ itemId: d.id, prompt: d.prompt, answers: [d.fr, ...d.alt_fr], en: d.en[0] ?? null })),
    });
  });

  return router;
}
