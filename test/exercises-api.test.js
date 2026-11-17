import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { getTestPool } from './helpers/db.js';
import { fakeLlm } from './helpers/fake-llm.js';
import { applySeed, loadSeed } from '../server/seed.js';
import { createApp } from '../server/app.js';
import { MAX_TEXT } from '../server/chat.js';

const SEED = fileURLToPath(new URL('./fixtures/seed/', import.meta.url));
const SLUG = 'a1-01-etre';

let pool;
let server;
let base;
let llmHealthy = true;

before(async () => {
  pool = await getTestPool();
  await applySeed(pool, await loadSeed(SEED));
  const llm = fakeLlm({ reply: { correct: false, error_type: 'other', error_span: '' } });
  llm.health = async () => llmHealthy;
  llm.cachedHealth = () => llmHealthy;
  const app = createApp({ pool, llm, config: { tz: 'Asia/Hong_Kong' } });
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

beforeEach(async () => {
  llmHealthy = true;
  await pool.query('truncate cards, review_log, exercise_attempts restart identity cascade');
});

async function call(method, urlPath, body) {
  const init = { method, headers: {} };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`${base}${urlPath}`, init);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function count(sql, params = []) {
  return (await pool.query(sql, params)).rows[0].n;
}

// The fixture lesson's exercise at `position`, with its items in seed order.
async function exercise(position) {
  const { rows: [e] } = await pool.query(
    'select id, type from exercises where lesson_slug = $1 and position = $2', [SLUG, position],
  );
  const { rows: items } = await pool.query(
    'select id, fr, alt_fr, note from items where exercise_id = $1 order by id', [e.id],
  );
  return { ...e, items };
}

const rightAnswers = (items) => items.map((i) => ({ itemId: i.id, answer: i.fr }));
const check = (exerciseId, body) => call('POST', `/api/exercises/${exerciseId}/check`, body);
const reviewLogs = () => count('select count(*)::int as n from review_log');
const attempts = () => count('select count(*)::int as n from exercise_attempts');

describe('GET /api/lessons/:slug', () => {
  test('returns the exercises in order without answers or notes', async () => {
    const { status, body } = await call('GET', `/api/lessons/${SLUG}`);
    assert.equal(status, 200);
    assert.equal(body.slug, SLUG);
    assert.equal(body.level, 'A1');
    assert.ok(body.bodyMd.length > 0);
    assert.equal(body.llmOnline, true);
    assert.equal(body.drills, undefined);
    assert.deepEqual(body.exercises.map((e) => [e.position, e.type, e.level]), [
      [1, 'fill', 1], [2, 'choice', 1], [3, 'conjugate', 2], [4, 'transform', 2], [5, 'translate', 3],
    ]);
    assert.doesNotMatch(JSON.stringify(body), /"note"|"answer"|"fr"|"accepted"|"expected"/);

    const [fill, choice, , , translate] = body.exercises;
    assert.equal(fill.instruction, 'Complete each sentence with être.');
    assert.deepEqual([fill.last, fill.best, fill.total], [null, null, 10]);
    assert.deepEqual(Object.keys(fill.items[0]).sort(), ['en', 'itemId', 'options', 'prompt']);
    assert.ok(fill.items.every((i) => typeof i.en === 'string' && i.options === null));
    assert.deepEqual(choice.items[0].options, ['suis', 'es', 'est']);
    assert.ok(translate.items.every((i) => i.en === null));
    assert.equal(translate.items[0].prompt, 'I am tired.');
    assert.deepEqual(fill.items.map((i) => i.itemId), (await exercise(1)).items.map((i) => i.id));
  });
});

describe('POST /api/exercises/:id/check', () => {
  test('all right but one: the score, the wrong result with its note, and a drill card per item', async () => {
    const ex = await exercise(1);
    const answers = rightAnswers(ex.items);
    answers[2].answer = 'sont';
    const { status, body } = await check(ex.id, { answers });
    assert.equal(status, 200);
    assert.equal(typeof body.attemptId, 'number');
    assert.deepEqual([body.score, body.total, body.best], [9, 10, 9]);
    assert.deepEqual(body.results.map((r) => r.itemId), ex.items.map((i) => i.id));

    const wrong = body.results.filter((r) => r.verdict !== 'correct');
    assert.equal(wrong.length, 1);
    const item = ex.items[2];
    assert.deepEqual({ ...wrong[0], diff: undefined }, {
      itemId: item.id, verdict: 'wrong', expected: item.fr, accepted: [item.fr, ...item.alt_fr],
      diff: undefined, errorType: null, note: item.note,
    });
    assert.ok(body.results.every((r) => typeof r.note === 'string' && r.expected));

    const ids = ex.items.map((i) => i.id);
    assert.equal(await count(
      `select count(*)::int as n from cards where direction = 'drill' and from_exercise and item_id = any($1::int[])`, [ids],
    ), 10);
    assert.equal(await count('select count(*)::int as n from cards'), 10);
    assert.equal(await reviewLogs(), 10);
    const { rows: [log] } = await pool.query(
      `select l.rating, l.answer_given, l.correct, l.graded_by from review_log l join cards c on c.id = l.card_id
        where c.item_id = $1`, [item.id],
    );
    assert.deepEqual(log, { rating: 'again', answer_given: 'sont', correct: false, graded_by: 'rule' });
    const { rows: [attempt] } = await pool.query('select * from exercise_attempts where id = $1', [body.attemptId]);
    assert.deepEqual([attempt.exercise_id, attempt.score, attempt.total, attempt.correct, attempt.pending], [ex.id, 9, 10, 9, []]);
  });

  test('a retry with the attemptId marks the corrected answers and writes nothing', async () => {
    const ex = await exercise(1);
    const answers = rightAnswers(ex.items);
    answers[0].answer = 'es';
    const first = await check(ex.id, { answers });
    const cards = (await pool.query('select * from cards order by id')).rows;

    const retry = await check(ex.id, { answers: rightAnswers(ex.items), attemptId: first.body.attemptId });
    assert.equal(retry.status, 200);
    assert.ok(retry.body.results.every((r) => r.verdict === 'correct'));
    assert.deepEqual([retry.body.attemptId, retry.body.score, retry.body.total, retry.body.best],
      [first.body.attemptId, 9, 10, 9]);
    assert.deepEqual(Object.keys(retry.body.results[0]).sort(), Object.keys(first.body.results[0]).sort());
    assert.equal(await reviewLogs(), 10);
    assert.equal(await attempts(), 1);
    assert.deepEqual((await pool.query('select * from cards order by id')).rows, cards);
    assert.equal(await count('select score as n from exercise_attempts where id = $1', [first.body.attemptId]), 9);
  });

  test('a retry with 2 of the items marks and returns exactly those 2, and writes nothing', async () => {
    const ex = await exercise(1);
    const answers = rightAnswers(ex.items);
    answers[3].answer = 'es';
    answers[7].answer = 'sont';
    const first = await check(ex.id, { answers });
    assert.equal(first.body.results.length, 10);
    const cards = (await pool.query('select * from cards order by id')).rows;
    const logs = await reviewLogs();

    const open = [answers[7], answers[3]].map((a) => ({ ...a, answer: ex.items.find((i) => i.id === a.itemId).fr }));
    open[1].answer = 'est';
    const retry = await check(ex.id, { answers: open, attemptId: first.body.attemptId });
    assert.equal(retry.status, 200);
    assert.deepEqual(
      retry.body.results.map((r) => [r.itemId, r.verdict]).sort((a, b) => a[0] - b[0]),
      [[ex.items[3].id, 'wrong'], [ex.items[7].id, 'correct']],
    );
    assert.deepEqual([retry.body.attemptId, retry.body.score, retry.body.total], [first.body.attemptId, 8, 10]);
    assert.equal(await reviewLogs(), logs);
    assert.equal(await attempts(), 1);
    assert.deepEqual((await pool.query('select * from cards order by id')).rows, cards);
  });

  test('checking twice in a row makes two attempts but reviews the cards once', async () => {
    const ex = await exercise(2);
    const answers = rightAnswers(ex.items);
    answers[0].answer = 'es';
    const first = await check(ex.id, { answers });
    const second = await check(ex.id, { answers: rightAnswers(ex.items) });
    assert.equal(second.status, 200);
    assert.notEqual(second.body.attemptId, first.body.attemptId);
    assert.deepEqual([second.body.score, second.body.best], [ex.items.length, ex.items.length]);
    assert.equal(await attempts(), 2);
    assert.equal(await reviewLogs(), ex.items.length, 'cards are not due again yet');
    assert.equal(await count('select count(*)::int as n from cards'), ex.items.length);
  });

  test('rejects malformed bodies and writes nothing', async () => {
    const ex = await exercise(1);
    const other = await exercise(2);
    const answers = rightAnswers(ex.items);
    const otherAttempt = (await check(other.id, { answers: rightAnswers(other.items) })).body.attemptId;
    const logs = await reviewLogs();

    const bad = [
      { answers: [...answers, { itemId: other.items[0].id, answer: other.items[0].fr }] },
      { answers: [...answers, { itemId: answers[0].itemId, answer: 'es' }] },
      { answers, attemptId: otherAttempt },
      { answers, attemptId: 'x' },
      { answers: 'suis' },
      {},
      { answers: [{ itemId: String(answers[0].itemId), answer: 'suis' }] },
      { answers: [{ itemId: answers[0].itemId, answer: 3 }] },
      { answers: [null] },
    ];
    for (const body of bad) {
      const res = await check(ex.id, body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(typeof res.body.error, 'string');
    }
    assert.equal((await check(999999, { answers: [] })).status, 404);
    assert.equal((await check(ex.id, { answers, attemptId: 999999 })).status, 404);
    assert.equal((await call('POST', '/api/exercises/abc/check', { answers: [] })).status, 400);
    assert.equal(await attempts(), 1);
    assert.equal(await reviewLogs(), logs);
  });

  test('an answer longer than MAX_TEXT is 400', async () => {
    const ex = await exercise(1);
    const answers = rightAnswers(ex.items);
    answers[0].answer = 'a'.repeat(MAX_TEXT + 1);
    assert.equal((await check(ex.id, { answers })).status, 400);
    assert.equal(await attempts(), 0);
  });

  test('items left out are marked wrong', async () => {
    const ex = await exercise(1);
    const { status, body } = await check(ex.id, { answers: rightAnswers(ex.items).slice(0, 1) });
    assert.equal(status, 200);
    assert.equal(body.score, 1);
    assert.deepEqual(body.results.map((r) => r.verdict), ['correct', ...Array(9).fill('wrong')]);
    assert.equal(await reviewLogs(), 10);
    const { rows } = await pool.query(`select answer_given, rating from review_log where not correct`);
    assert.ok(rows.length === 9 && rows.every((r) => r.answer_given === '' && r.rating === 'again'));
  });
});

describe('self marks', () => {
  // With the tutor offline, a translate answer that matches none of the accepted ones is the learner's to mark.
  async function selfCheck() {
    llmHealthy = false;
    const ex = await exercise(5);
    const answers = rightAnswers(ex.items);
    answers[1].answer = 'Il fait très beau aujourd\'hui.';
    answers[3].answer = 'Mon frère habite à Londres.';
    const { status, body } = await check(ex.id, { answers });
    assert.equal(status, 200);
    return { ex, body, selfIds: [ex.items[1].id, ex.items[3].id] };
  }

  test('a Check with self items leaves the score null, and last, best and done ignore it', async () => {
    const { ex, body, selfIds } = await selfCheck();
    assert.equal(body.score, null);
    assert.equal(body.best, null);
    assert.equal(body.total, 6);
    assert.deepEqual(body.results.filter((r) => r.verdict === 'self').map((r) => r.itemId), selfIds);
    assert.ok(body.results.filter((r) => !selfIds.includes(r.itemId)).every((r) => r.verdict === 'correct'));
    assert.equal(await count('select count(*)::int as n from cards where item_id = any($1::int[])', [selfIds]), 0);
    assert.equal(await reviewLogs(), 4);
    const { rows: [attempt] } = await pool.query('select score, correct, pending from exercise_attempts');
    assert.deepEqual(attempt, { score: null, correct: 4, pending: selfIds });

    const lesson = (await call('GET', `/api/lessons/${SLUG}`)).body;
    const translate = lesson.exercises.find((e) => e.id === ex.id);
    assert.deepEqual([translate.last, translate.best], [null, null]);
    assert.equal(lesson.llmOnline, false);
    const list = (await call('GET', '/api/lessons')).body;
    assert.deepEqual([list[0].exercisesDone, list[0].exercisesTotal], [0, 5]);
  });

  test('self marks schedule the items and save the score once every item is marked', async () => {
    const { ex, body, selfIds } = await selfCheck();
    const self = (marks) => call('POST', `/api/exercise-attempts/${body.attemptId}/self`, { marks });

    const partial = await self([{ itemId: selfIds[0], right: true }]);
    assert.equal(partial.status, 200);
    assert.deepEqual(partial.body, { score: null, total: 6, best: null });
    assert.equal((await self([{ itemId: selfIds[0], right: true }])).status, 400, 'already marked');

    const done = await self([{ itemId: selfIds[1], right: false }]);
    assert.equal(done.status, 200);
    assert.deepEqual(done.body, { score: 5, total: 6, best: 5 });
    assert.deepEqual((await pool.query('select score, correct, pending from exercise_attempts')).rows,
      [{ score: 5, correct: 5, pending: [] }]);

    const { rows: logs } = await pool.query(
      `select c.item_id, c.from_exercise, l.rating, l.correct, l.graded_by from review_log l join cards c on c.id = l.card_id
        where c.item_id = any($1::int[]) order by c.item_id`, [selfIds],
    );
    assert.deepEqual(logs, [
      { item_id: selfIds[0], from_exercise: true, rating: 'good', correct: true, graded_by: 'self' },
      { item_id: selfIds[1], from_exercise: true, rating: 'again', correct: false, graded_by: 'self' },
    ]);

    const translate = (await call('GET', `/api/lessons/${SLUG}`)).body.exercises.find((e) => e.id === ex.id);
    assert.deepEqual([translate.last, translate.best], [5, 5]);
    const list = (await call('GET', '/api/lessons')).body;
    assert.deepEqual([list[0].exercisesDone, list[0].exercisesTotal], [1, 5]);
  });

  test('a self mark for an item not pending, or a malformed body, is 400', async () => {
    const { ex, body, selfIds } = await selfCheck();
    const self = (marks, id = body.attemptId) => call('POST', `/api/exercise-attempts/${id}/self`, { marks });
    const bad = [
      [{ itemId: ex.items[0].id, right: true }],
      [{ itemId: selfIds[0], right: true }, { itemId: ex.items[0].id, right: true }],
      [{ itemId: selfIds[0], right: true }, { itemId: selfIds[0], right: false }],
      [{ itemId: selfIds[0], right: 'yes' }],
      [{ itemId: 'x', right: true }],
      'all',
      [],
    ];
    for (const marks of bad) assert.equal((await self(marks)).status, 400, JSON.stringify(marks));
    assert.equal((await self([{ itemId: selfIds[0], right: true }], 999999)).status, 404);
    assert.equal((await self([{ itemId: selfIds[0], right: true }], 'abc')).status, 400);
    assert.deepEqual((await pool.query('select score, correct, pending from exercise_attempts')).rows,
      [{ score: null, correct: 4, pending: selfIds }]);
  });
});

describe('GET /api/lessons', () => {
  test('counts the exercises with a finished attempt', async () => {
    const before = (await call('GET', '/api/lessons')).body;
    assert.deepEqual([before[0].exercisesDone, before[0].exercisesTotal], [0, 5]);

    for (const position of [1, 2]) {
      const ex = await exercise(position);
      await check(ex.id, { answers: rightAnswers(ex.items) });
      await check(ex.id, { answers: [] });
    }
    const { status, body } = await call('GET', '/api/lessons');
    assert.equal(status, 200);
    assert.deepEqual([body[0].exercisesDone, body[0].exercisesTotal], [2, 5]);

    const [fill] = (await call('GET', `/api/lessons/${SLUG}`)).body.exercises;
    assert.deepEqual([fill.last, fill.best], [0, 10], 'last is the latest attempt, best the highest');
  });
});
