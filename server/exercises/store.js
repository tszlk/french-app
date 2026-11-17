import { BadRequestError } from '../levels.js';
import { NotFoundError, rateDrillItem, withTransaction } from '../session.js';
import { mapLimit } from './map-limit.js';
import { MARK_CONCURRENCY, markItem } from './mark.js';

const FINISHED = 'a.exercise_id = e.id and a.score is not null';

export async function lessonExercises(pool, slug) {
  const { rows: exercises } = await pool.query(
    `select e.id, e.position, e.type, e.level, e.instruction,
            (select a.score from exercise_attempts a where ${FINISHED} order by a.ts desc, a.id desc limit 1) as last,
            (select max(a.score) from exercise_attempts a where ${FINISHED}) as best
       from exercises e where e.lesson_slug = $1
      order by e.position`,
    [slug],
  );
  const { rows: items } = await pool.query(
    `select id, exercise_id, prompt, options, en from items
      where exercise_id = any($1::int[]) order by id`,
    [exercises.map((e) => e.id)],
  );
  return exercises.map((e) => {
    const own = items.filter((i) => i.exercise_id === e.id);
    return {
      id: e.id,
      position: e.position,
      type: e.type,
      level: e.level,
      instruction: e.instruction,
      last: e.last,
      best: e.best,
      total: own.length,
      items: own.map((i) => ({
        itemId: i.id,
        prompt: i.prompt,
        options: i.options,
        en: e.type === 'translate' ? null : (i.en[0] ?? null),
      })),
    };
  });
}

// Exercises per lesson slug, and how many have a finished attempt.
export async function lessonProgress(pool) {
  const { rows } = await pool.query(
    `select e.lesson_slug, count(*)::int as total,
            count(*) filter (where exists (select 1 from exercise_attempts a where ${FINISHED}))::int as done
       from exercises e group by e.lesson_slug`,
  );
  return new Map(rows.map((r) => [r.lesson_slug, { done: r.done, total: r.total }]));
}

async function bestScore(db, exerciseId) {
  const { rows: [{ best }] } = await db.query(
    'select max(score) as best from exercise_attempts where exercise_id = $1', [exerciseId],
  );
  return best;
}

async function loadExercise(pool, exerciseId) {
  const { rows: [exercise] } = await pool.query(
    'select id, type, instruction from exercises where id = $1', [exerciseId],
  );
  if (!exercise) throw new NotFoundError(`exercise ${exerciseId} not found`);
  const { rows: items } = await pool.query(
    'select id, prompt, fr, alt_fr, note from items where exercise_id = $1 order by id', [exerciseId],
  );
  return { ...exercise, items };
}

async function loadAttempt(db, attemptId, { lock = false } = {}) {
  const { rows: [attempt] } = await db.query(
    `select id, exercise_id, score, total, correct, pending from exercise_attempts where id = $1
      ${lock ? 'for update' : ''}`,
    [attemptId],
  );
  if (!attempt) throw new NotFoundError(`exercise attempt ${attemptId} not found`);
  return attempt;
}

const byItemId = (a, b) => a.itemId - b.itemId;

export async function checkExercise(pool, llm, { exerciseId, answers, attemptId = null }, now) {
  const exercise = await loadExercise(pool, exerciseId);
  const given = new Map(answers.map((a) => [a.itemId, a.answer]));
  const unknown = answers.find((a) => !exercise.items.some((i) => i.id === a.itemId));
  if (unknown) throw new BadRequestError(`item ${unknown.itemId} is not in exercise ${exerciseId}`);
  const retryOf = attemptId === null ? null : await loadAttempt(pool, attemptId);
  if (retryOf && retryOf.exercise_id !== exercise.id) {
    throw new BadRequestError(`attempt ${attemptId} is not of exercise ${exerciseId}`);
  }

  // A first Check marks every item (one left out is blank); a retry marks only the items it sends.
  const toMark = retryOf ? exercise.items.filter((item) => given.has(item.id)) : exercise.items;
  // Marked before any transaction opens: a tutor call can take seconds.
  const marked = await mapLimit(toMark, MARK_CONCURRENCY, async (item) => {
    const answer = given.get(item.id) ?? '';
    const accepted = [item.fr, ...item.alt_fr];
    const mark = await markItem({
      type: exercise.type, instruction: exercise.instruction,
      item: { prompt: item.prompt, answers: accepted, note: item.note }, answer, llm,
    });
    return { item, answer, accepted, mark };
  });
  const results = marked.map(({ item, accepted, mark }) => ({
    itemId: item.id,
    verdict: mark.verdict,
    expected: item.fr,
    accepted,
    diff: mark.diff,
    errorType: mark.errorType,
    note: item.note || null,
  }));

  if (retryOf) {
    return {
      attemptId: retryOf.id, score: retryOf.score, total: retryOf.total, best: await bestScore(pool, exercise.id), results,
    };
  }

  const correct = marked.filter((m) => m.mark.verdict === 'correct').length;
  const pending = marked.filter((m) => m.mark.verdict === 'self').map((m) => m.item.id);
  const total = exercise.items.length;
  const score = pending.length ? null : correct;
  return withTransaction(pool, async (client) => {
    const { rows: [attempt] } = await client.query(
      `insert into exercise_attempts (exercise_id, ts, score, total, correct, pending)
       values ($1, $2, $3, $4, $5, $6) returning id`,
      [exercise.id, now, score, total, correct, pending],
    );
    // Ascending item ids: each call locks a card row, so concurrent Checks lock in the same order.
    const rated = marked.filter((m) => m.mark.verdict !== 'self')
      .map((m) => ({ itemId: m.item.id, answer: m.answer, mark: m.mark })).sort(byItemId);
    for (const { itemId, answer, mark } of rated) {
      await rateDrillItem(client, {
        itemId, rating: mark.rating, answer, correct: mark.verdict === 'correct',
        errorType: mark.errorType, gradedBy: mark.gradedBy,
      }, now);
    }
    return { attemptId: attempt.id, score, total, best: await bestScore(client, exercise.id), results };
  });
}

export async function markSelf(pool, { attemptId, marks }, now) {
  return withTransaction(pool, async (client) => {
    const attempt = await loadAttempt(client, attemptId, { lock: true });
    const notPending = marks.find((m) => !attempt.pending.includes(m.itemId));
    if (notPending) throw new BadRequestError(`item ${notPending.itemId} is not awaiting a self mark in attempt ${attemptId}`);

    for (const { itemId, right } of [...marks].sort(byItemId)) {
      await rateDrillItem(client, {
        itemId, rating: right ? 'good' : 'again', answer: null, correct: right, errorType: null, gradedBy: 'self',
      }, now);
    }
    const marked = new Set(marks.map((m) => m.itemId));
    const pending = attempt.pending.filter((id) => !marked.has(id));
    const correct = attempt.correct + marks.filter((m) => m.right).length;
    const score = pending.length ? null : correct;
    await client.query(
      'update exercise_attempts set correct = $2, pending = $3, score = $4 where id = $1',
      [attempt.id, correct, pending, score],
    );
    return { score, total: attempt.total, best: await bestScore(client, attempt.exercise_id) };
  });
}
