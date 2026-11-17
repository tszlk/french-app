import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { getTestPool } from './helpers/db.js';
import { fakeLlm } from './helpers/fake-llm.js';
import { LlmError } from '../server/llm.js';
import { applySeed, loadSeed } from '../server/seed.js';
import { localDay } from '../server/time.js';
import {
  introduceItems, buildSession, recordAnswer, recordSelfRating, rateDrillItem, withTransaction, NotFoundError,
} from '../server/session.js';

const SEED = fileURLToPath(new URL('./fixtures/seed/', import.meta.url));
const TZ = 'Asia/Hong_Kong';
const CONFIG = { tz: TZ };
const DAY_MS = 24 * 60 * 60 * 1000;
const NOV_6 = new Date('2026-11-06T01:00:00Z'); // 09:00 HKT, 6 Nov
const NOV_7_0030_HKT = new Date('2026-11-06T16:30:00Z'); // 00:30 HKT, 7 Nov
const CARD_FIELDS = 'due, stability, difficulty, scheduled_days, learning_steps, reps, lapses, state, last_review';

let pool;
// The drill cards the fixture lesson gets when unit 1 opens: one per item of its Exercice 1.
let lessonDrills;

before(async () => {
  pool = await getTestPool();
  const seed = await loadSeed(SEED);
  await applySeed(pool, seed);
  lessonDrills = seed.lessons[0].exercises[0].items.length;
});

after(async () => {
  await pool.end();
});

beforeEach(async () => {
  await pool.query('truncate cards, review_log, pair_log restart identity cascade');
  await pool.query('update lessons set seen_at = null');
  await pool.query('update readings set read_at = null');
  await pool.query(`delete from items where cefr_level = 'A2'`);
});

async function count(sql, params = []) {
  return (await pool.query(sql, params)).rows[0].n;
}

async function cardOf(fr, direction, pos = null) {
  const { rows: [card] } = await pool.query(
    `select c.id, ${CARD_FIELDS} from cards c join items i on i.id = c.item_id
      where i.fr = $1 and c.direction = $2 and ($3::text is null or i.pos = $3)`,
    [fr, direction, pos],
  );
  return card;
}

async function cardState(id) {
  return (await pool.query(`select ${CARD_FIELDS} from cards where id = $1`, [id])).rows[0];
}

async function logsOf(cardId) {
  return (await pool.query('select * from review_log where card_id = $1 order by id', [cardId])).rows;
}

// Item ids of the fixture lesson's exercise at `position`, in seed order.
async function exerciseItems(position) {
  const { rows } = await pool.query(
    `select i.id from items i join exercises e on e.id = i.exercise_id
      where e.lesson_slug = 'a1-01-etre' and e.position = $1 order by i.id`,
    [position],
  );
  return rows.map((r) => r.id);
}

async function drillCardOf(itemId) {
  const { rows: [card] } = await pool.query(
    `select id, from_exercise, ${CARD_FIELDS} from cards where item_id = $1 and direction = 'drill'`, [itemId],
  );
  return card;
}

const RATING = { rating: 'good', answer: 'suis', correct: true, errorType: null, gradedBy: 'rule' };

function rate(itemId, now, fields = {}) {
  return withTransaction(pool, (client) => rateDrillItem(client, { ...RATING, itemId, ...fields }, now));
}

// Local days alternate parity, so one of two consecutive days is odd.
function epochDay(date) {
  const [y, m, d] = localDay(date, TZ).split('-').map(Number);
  return Date.UTC(y, m - 1, d) / DAY_MS;
}

describe('introduceItems', () => {
  test('introduces new_per_day items with recog, prod and the unit lesson drill cards', async () => {
    const items = await introduceItems(pool, NOV_6, TZ);
    assert.equal(items.length, 12);
    assert.ok(items.every((i) => i.cefr_level === 'A1' && i.unit === 1 && i.kind !== 'grammar_drill'));
    assert.equal(items[0].fr, 'bonjour', 'freq_rank first, nulls last');

    assert.equal(await count(`select count(*)::int as n from cards where direction = 'recog'`), 12);
    assert.equal(await count(`select count(*)::int as n from cards where direction = 'prod'`), 12);
    assert.equal(await count(
      `select count(*)::int as n from cards c join items i on i.id = c.item_id
        where c.direction = 'drill' and i.lesson_slug = 'a1-01-etre'`,
    ), lessonDrills);
    assert.equal(await count('select count(*)::int as n from cards'), 24 + lessonDrills);
  });

  test('a second call the same local day introduces nothing', async () => {
    await introduceItems(pool, NOV_6, TZ);
    assert.deepEqual(await introduceItems(pool, new Date(NOV_6.getTime() + 6 * 60 * 60 * 1000), TZ), []);
    assert.equal(await count('select count(*)::int as n from cards'), 24 + lessonDrills);
  });

  test('00:30 HKT is the next local day, so new items come in', async () => {
    await introduceItems(pool, NOV_6, TZ);
    await pool.query(`update cards set reps = 1 where direction = 'recog'`);
    const next = await introduceItems(pool, NOV_7_0030_HKT, TZ);
    assert.equal(next.length, 12);
    assert.ok(next.every((i) => i.unit === 2 || i.unit === 3));
    assert.equal(await count(`select count(*)::int as n from cards where direction = 'drill'`), lessonDrills, 'no duplicate drill cards');
  });

  test('prod cards are due 24 h after introduction, recog and drill cards now', async () => {
    await introduceItems(pool, NOV_6, TZ);
    const { rows } = await pool.query('select direction, due, introduced_at from cards');
    for (const card of rows) {
      assert.equal(card.introduced_at.getTime(), NOV_6.getTime());
      const delay = card.direction === 'prod' ? DAY_MS : 0;
      assert.equal(card.due.getTime(), NOV_6.getTime() + delay, card.direction);
    }
  });

  test('items without English glosses are never introduced', async () => {
    await pool.query(`update items set en = '{}' where fr = 'bonjour'`);
    try {
      const items = await introduceItems(pool, NOV_6, TZ);
      assert.ok(!items.some((i) => i.fr === 'bonjour'));
      assert.equal(items.length, 12);
    } finally {
      await pool.query(`update items set en = '{hello,"good morning"}' where fr = 'bonjour'`);
    }
  });

  test('respects the new_per_day setting', async () => {
    await pool.query(`update settings set value = '5' where key = 'new_per_day'`);
    try {
      assert.equal((await introduceItems(pool, NOV_6, TZ)).length, 5);
    } finally {
      await pool.query(`update settings set value = '12' where key = 'new_per_day'`);
    }
  });

  test('no new items come in while new_per_day untested recog cards are pending', async () => {
    await introduceItems(pool, NOV_6, TZ);
    assert.deepEqual(await introduceItems(pool, NOV_7_0030_HKT, TZ), [], '12 pending from yesterday');
  });

  test('pending words count against the quota, so the new block never exceeds new_per_day', async () => {
    await introduceItems(pool, NOV_6, TZ);
    await pool.query(`update cards set reps = 1 where id = (select min(id) from cards where direction = 'recog')`);
    assert.equal((await introduceItems(pool, NOV_7_0030_HKT, TZ)).length, 1, '11 pending from yesterday');
    assert.equal(await count(`select count(*)::int as n from cards where direction = 'recog' and reps = 0`), 12);
    assert.deepEqual(await introduceItems(pool, new Date(NOV_7_0030_HKT.getTime() + 60_000), TZ), [], 'block full');
  });

  test("words added from a reading come first, whatever their level", async () => {
    const { rows: [mine] } = await pool.query(
      `insert into items (kind, fr, en, cefr_level, source) values ('word', 'grenouille', '{frog}', 'B1', 'user') returning id`,
    );
    try {
      const items = await introduceItems(pool, NOV_6, TZ);
      assert.equal(items.length, 12);
      assert.equal(items[0].id, mine.id);
      assert.equal(items[1].fr, 'bonjour');
    } finally {
      await pool.query('delete from items where id = $1', [mine.id]);
    }
  });

  test('concurrent calls never exceed new_per_day or duplicate cards', async () => {
    const results = await Promise.all([introduceItems(pool, NOV_6, TZ), introduceItems(pool, NOV_6, TZ)]);
    assert.deepEqual(results.map((r) => r.length).sort(), [0, 12]);
    assert.equal(await count('select count(*)::int as n from cards'), 24 + lessonDrills);
  });

  test("only the items of the lesson's Exercice 1 get drill cards", async () => {
    assert.ok((await exerciseItems(2)).length > 0, 'the fixture lesson has an Exercice 2');
    await introduceItems(pool, NOV_6, TZ);
    const { rows } = await pool.query(
      `select c.item_id from cards c where c.direction = 'drill' order by c.item_id`,
    );
    assert.deepEqual(rows.map((r) => r.item_id), await exerciseItems(1));
    assert.equal(rows.length, 10);
  });

  test('drill cards created by exercise Checks today do not use up the new-word quota', async () => {
    const items = [...await exerciseItems(2), ...await exerciseItems(3)].slice(0, 12);
    assert.equal(items.length, 12);
    for (const itemId of items) assert.equal(await rate(itemId, NOV_6), 'created');
    assert.equal(await count(`select count(*)::int as n from cards where from_exercise`), 12);

    const introduced = await introduceItems(pool, NOV_6, TZ);
    assert.equal(introduced.length, 12);
  });
});

describe('rateDrillItem', () => {
  test('creates the card from the exercise, reviews it and logs the answer', async () => {
    const [itemId] = await exerciseItems(2);
    assert.equal(await drillCardOf(itemId), undefined);
    assert.equal(await rate(itemId, NOV_6, { rating: 'again', answer: 'es', correct: false, errorType: 'conjugation' }), 'created');

    const card = await drillCardOf(itemId);
    assert.equal(card.from_exercise, true);
    assert.equal(card.reps, 1);
    assert.equal(card.last_review.getTime(), NOV_6.getTime());
    assert.ok(card.due > NOV_6);
    const logs = await logsOf(card.id);
    assert.deepEqual(
      { ...logs[0], id: undefined, card_id: undefined },
      {
        id: undefined, card_id: undefined, ts: NOV_6, rating: 'again', answer_given: 'es', correct: false,
        error_type: 'conjugation', hint_used: false, ms_taken: null, graded_by: 'rule',
      },
    );
    const { rows: [{ introduced_at: introducedAt }] } = await pool.query('select introduced_at from cards where id = $1', [card.id]);
    assert.equal(introducedAt.getTime(), NOV_6.getTime());
  });

  test('a card not yet due is left alone, with no review logged', async () => {
    const [itemId] = await exerciseItems(2);
    await rate(itemId, NOV_6);
    const card = await drillCardOf(itemId);
    assert.equal(await rate(itemId, new Date(NOV_6.getTime() + 1000)), 'not_due');
    assert.deepEqual(await drillCardOf(itemId), card);
    assert.equal((await logsOf(card.id)).length, 1);
  });

  test('a due card is reviewed and logged', async () => {
    const [itemId] = await exerciseItems(1);
    await introduceItems(pool, NOV_6, TZ);
    const card = await drillCardOf(itemId);
    await pool.query('update cards set due = $2 where id = $1', [card.id, new Date(NOV_6.getTime() - DAY_MS)]);
    assert.equal(await rate(itemId, NOV_6, { rating: 'hard' }), 'reviewed');

    const after = await drillCardOf(itemId);
    assert.equal(after.from_exercise, false, 'still the card introduceItems made');
    assert.equal(after.reps, 1);
    assert.deepEqual((await logsOf(card.id)).map((l) => [l.rating, l.hint_used, l.ms_taken]), [['hard', false, null]]);
  });

  test('two concurrent Checks of a new item review it once', async () => {
    const [itemId] = await exerciseItems(3);
    const results = await Promise.all([rate(itemId, NOV_6), rate(itemId, NOV_6)]);
    assert.deepEqual(results.sort(), ['created', 'not_due']);
    const card = await drillCardOf(itemId);
    assert.equal(card.reps, 1);
    assert.equal((await logsOf(card.id)).length, 1);
  });

  test('two concurrent Checks of a due card review it once', async () => {
    const [itemId] = await exerciseItems(3);
    await rate(itemId, NOV_6);
    const card = await drillCardOf(itemId);
    const later = new Date(NOV_6.getTime() + DAY_MS);
    await pool.query('update cards set due = $2 where id = $1', [card.id, later]);
    const results = await Promise.all([rate(itemId, later), rate(itemId, later)]);
    assert.deepEqual(results.sort(), ['not_due', 'reviewed']);
    assert.equal((await drillCardOf(itemId)).reps, 2);
    assert.equal((await logsOf(card.id)).length, 2);
  });
});

describe('recordAnswer', () => {
  beforeEach(async () => {
    await introduceItems(pool, NOV_6, TZ);
  });

  test('a correct answer reviews the card (reps 1) and logs one row', async () => {
    const card = await cardOf('bonjour', 'recog');
    const r = await recordAnswer(pool, { cardId: card.id, answer: 'Hello!', attempt: 1, msTaken: 4200 }, fakeLlm(), NOV_6);
    assert.equal(r.verdict, 'correct');
    assert.equal(r.final, true);
    assert.ok(r.nextDue instanceof Date && r.nextDue > NOV_6);

    const after = await cardState(card.id);
    assert.equal(after.reps, 1);
    assert.equal(after.due.getTime(), r.nextDue.getTime());
    assert.equal(after.last_review.getTime(), NOV_6.getTime());

    const logs = await logsOf(card.id);
    assert.equal(logs.length, 1);
    assert.deepEqual(
      { ...logs[0], id: undefined, card_id: undefined },
      {
        id: undefined, card_id: undefined, ts: NOV_6, rating: 'good', answer_given: 'Hello!', correct: true,
        error_type: null, hint_used: false, ms_taken: 4200, graded_by: 'rule',
      },
    );
  });

  test('a typo on attempt 1 logs a row but leaves the card unchanged', async () => {
    const card = await cardOf('bonjour', 'recog');
    const before = await cardState(card.id);
    const r = await recordAnswer(pool, { cardId: card.id, answer: 'helo', attempt: 1, msTaken: 3000 }, fakeLlm(), NOV_6);
    assert.equal(r.verdict, 'typo');
    assert.equal(r.final, false);
    assert.equal(r.nextDue.getTime(), before.due.getTime());
    assert.deepEqual(await cardState(card.id), before);

    const logs = await logsOf(card.id);
    assert.equal(logs.length, 1);
    assert.deepEqual(
      { rating: logs[0].rating, correct: logs[0].correct, error_type: logs[0].error_type, hint_used: logs[0].hint_used },
      { rating: null, correct: false, error_type: 'spelling', hint_used: false },
    );
  });

  test('a typo on attempt 2 reviews the card as Hard with hint_used', async () => {
    const card = await cardOf('bonjour', 'recog');
    await recordAnswer(pool, { cardId: card.id, answer: 'helo', attempt: 1, msTaken: 3000 }, fakeLlm(), NOV_6);
    const r = await recordAnswer(pool, { cardId: card.id, answer: 'helo', attempt: 2, msTaken: 2000 }, fakeLlm(), NOV_6);
    assert.equal(r.final, true);
    assert.equal(r.rating, 'hard');

    const after = await cardState(card.id);
    assert.equal(after.reps, 1);
    const logs = await logsOf(card.id);
    assert.deepEqual(logs.map((l) => [l.rating, l.hint_used]), [[null, false], ['hard', true]]);
  });

  test('an empty answer is a wrong attempt that never reaches the LLM', async () => {
    const card = await cardOf("s'il vous plaît", 'prod');
    const before = await cardState(card.id);
    const llm = fakeLlm({ reply: { correct: true } });
    const r = await recordAnswer(pool, { cardId: card.id, answer: '   ', attempt: 1, msTaken: 900 }, llm, NOV_6);
    assert.deepEqual({ verdict: r.verdict, final: r.final }, { verdict: 'wrong', final: false });
    assert.equal(llm.calls + llm.healthCalls, 0);
    assert.deepEqual(await cardState(card.id), before);
    assert.equal((await logsOf(card.id)).length, 1);

    const second = await recordAnswer(pool, { cardId: card.id, answer: '', attempt: 2, msTaken: 900 }, llm, NOV_6);
    assert.deepEqual({ final: second.final, rating: second.rating }, { final: true, rating: 'again' });
    assert.equal((await cardState(card.id)).reps, 1);
  });

  test("verdict 'self' leaves the card unchanged until recordSelfRating", async () => {
    const card = await cardOf("s'il vous plaît", 'prod');
    const before = await cardState(card.id);
    const r = await recordAnswer(
      pool, { cardId: card.id, answer: 'merci beaucoup', attempt: 1, msTaken: 5000 }, fakeLlm({ healthy: false }), NOV_6,
    );
    assert.deepEqual({ verdict: r.verdict, final: r.final, rating: r.rating }, { verdict: 'self', final: true, rating: null });
    assert.equal(r.expected, "s'il vous plaît");
    assert.deepEqual(await cardState(card.id), before);

    const rated = await recordSelfRating(pool, { cardId: card.id, rating: 'good', answer: 'merci beaucoup', msTaken: 1500 }, NOV_6);
    const after = await cardState(card.id);
    assert.equal(after.reps, 1);
    assert.equal(rated.nextDue.getTime(), after.due.getTime());

    const logs = await logsOf(card.id);
    assert.deepEqual(
      logs.map((l) => [l.graded_by, l.rating, l.correct, l.ms_taken]),
      [['self', null, null, 5000], ['self', 'good', true, 1500]],
    );
  });

  test('an LLM that fails mid-session falls back to self-grading', async () => {
    const card = await cardOf("s'il vous plaît", 'prod');
    const llm = fakeLlm({ reply: () => { throw new LlmError('HTTP 500'); } });
    const r = await recordAnswer(pool, { cardId: card.id, answer: 'merci beaucoup', attempt: 1, msTaken: 5000 }, llm, NOV_6);
    assert.equal(r.verdict, 'self');
    assert.equal((await cardState(card.id)).reps, 0);
  });

  test('drill cards are graded against the drill answer', async () => {
    const { rows: [card] } = await pool.query(
      `select c.id from cards c join items i on i.id = c.item_id where i.prompt = 'Nous ___ amis. (être)'`,
    );
    const r = await recordAnswer(pool, { cardId: card.id, answer: 'sommes', attempt: 1, msTaken: 2000 }, fakeLlm(), NOV_6);
    assert.equal(r.verdict, 'correct');
    assert.equal((await cardState(card.id)).reps, 1);
  });

  test("a drill card is marked like its exercise: a transform forgives a stem typo, a fill doesn't", async () => {
    const [transform] = await exerciseItems(4);
    await rate(transform, NOV_6);
    const card = await drillCardOf(transform);
    await pool.query('update cards set due = $2 where id = $1', [card.id, NOV_6]);
    const llm = fakeLlm({ healthy: false });
    const r = await recordAnswer(pool, { cardId: card.id, answer: 'Nous sommes éudiants.', attempt: 2, msTaken: 3000 }, llm, NOV_6);
    assert.deepEqual({ verdict: r.verdict, rating: r.rating, errorType: r.errorType }, { verdict: 'typo', rating: 'hard', errorType: 'spelling' });

    const { rows: [fill] } = await pool.query(
      `select c.id from cards c join items i on i.id = c.item_id where i.prompt = 'Nous ___ amis. (être)'`,
    );
    const f = await recordAnswer(pool, { cardId: fill.id, answer: 'somes', attempt: 2, msTaken: 3000 }, llm, NOV_6);
    assert.deepEqual({ verdict: f.verdict, rating: f.rating, errorType: f.errorType }, { verdict: 'wrong', rating: 'again', errorType: 'spelling' });
  });

  test("a drill card's hint on a wrong first attempt is its item's note, with the answer masked", async () => {
    const { rows: [card] } = await pool.query(
      `select c.id from cards c join items i on i.id = c.item_id where i.prompt = 'Nous ___ amis. (être)'`,
    );
    const r = await recordAnswer(pool, { cardId: card.id, answer: 'sont', attempt: 1, msTaken: 3000 }, fakeLlm(), NOV_6);
    assert.deepEqual({ final: r.final, hint: r.hint }, { final: false, hint: 'With nous, être is ___.' });
  });

  test('an unknown card is a NotFoundError', async () => {
    await assert.rejects(
      recordAnswer(pool, { cardId: 999999, answer: 'x', attempt: 1, msTaken: 1 }, fakeLlm(), NOV_6),
      NotFoundError,
    );
    await assert.rejects(recordSelfRating(pool, { cardId: 999999, rating: 'good' }, NOV_6), NotFoundError);
  });
});

describe('buildSession', () => {
  test('returns the session shape with today\'s new items, lesson and drill reviews', async () => {
    const llm = fakeLlm({ healthy: false });
    const s = await buildSession(pool, llm, NOV_6, CONFIG);
    assert.deepEqual(
      Object.keys(s).sort(),
      ['activity', 'lesson', 'newItems', 'pairs', 'phase', 'reading', 'reviews', 'shadow', 'stats'],
    );
    assert.deepEqual(s.phase, { kind: 'none', message: null, builtUpTo: 'A2', nextLevel: 'B1', phase: 1 });
    assert.equal(s.stats.llmOnline, false);

    assert.equal(s.newItems.length, 12);
    assert.equal(s.newItems[0].fr, 'bonjour');
    const bonjour = await cardOf('bonjour', 'recog');
    assert.equal(s.newItems[0].cardId, bonjour.id);
    assert.deepEqual(Object.keys(s.newItems[0]).sort(), [
      'audioUrl', 'cardId', 'en', 'exampleAudioUrl', 'exampleEn', 'exampleFr', 'fr', 'gender', 'itemId', 'kind', 'level',
      'pos', 'unit',
    ]);

    assert.equal(s.lesson.slug, 'a1-01-etre');
    assert.equal(s.lesson.title, 'Être — to be (present tense)');
    assert.match(s.lesson.bodyMd, /^# /);

    // New recog cards are taught in the new block; prod cards are due tomorrow; drills are due now.
    assert.equal(s.reviews.length, lessonDrills);
    assert.ok(s.reviews.every((c) => c.direction === 'drill' && c.kind === 'grammar_drill'));
    const drill = s.reviews.find((c) => c.prompt === 'Je ___ étudiant. (être)');
    assert.deepEqual({ ...drill, cardId: undefined, itemId: undefined }, {
      cardId: undefined, itemId: undefined, direction: 'drill', kind: 'grammar_drill', prompt: 'Je ___ étudiant. (être)',
      answerLang: 'fr', audioUrl: null, exampleFr: null, exampleEn: null, exampleAudioUrl: null, gender: null, pos: 'drill',
      lessonSlug: 'a1-01-etre', exerciseType: 'fill', instruction: 'Complete each sentence with être.', options: null,
    });
    assert.equal(s.stats.dueToday, lessonDrills);
    assert.equal(s.stats.streak, 0);
    await pool.query(`update cards set reps = 1 where direction = 'recog'`);
    const word = (await buildSession(pool, llm, new Date(NOV_6.getTime() + 2 * DAY_MS), CONFIG)).reviews
      .find((c) => c.direction === 'prod');
    assert.deepEqual([word.exerciseType, word.instruction, word.options], [null, null, null]);
  });

  test('a due drill card from a choice exercise carries its instruction and options', async () => {
    const [choice] = await exerciseItems(2);
    await rate(choice, NOV_6);
    const later = new Date(NOV_6.getTime() + DAY_MS);
    await pool.query(`update cards set due = $1 where item_id = $2 and direction = 'drill'`, [NOV_6, choice]);
    const s = await buildSession(pool, fakeLlm(), later, CONFIG);
    const card = s.reviews.find((c) => c.itemId === choice);
    assert.deepEqual(
      { prompt: card.prompt, exerciseType: card.exerciseType, instruction: card.instruction, options: card.options },
      { prompt: 'Je ___ content.', exerciseType: 'choice', instruction: 'Choose the right form of être.', options: ['suis', 'es', 'est'] },
    );
  });

  test('llmOnline is the cached health check; a cold, hanging probe does not hold the session', { timeout: 5000 }, async () => {
    const hanging = { ...fakeLlm(), health: () => new Promise(() => {}), cachedHealth: () => null };
    assert.equal((await buildSession(pool, hanging, NOV_6, CONFIG)).stats.llmOnline, null);
    const known = { ...fakeLlm(), health: () => new Promise(() => {}), cachedHealth: () => true };
    assert.equal((await buildSession(pool, known, NOV_6, CONFIG)).stats.llmOnline, true);
  });

  test('reloading the same day keeps the same new block and creates no cards', async () => {
    const llm = fakeLlm();
    const first = await buildSession(pool, llm, NOV_6, CONFIG);
    const cards = await count('select count(*)::int as n from cards');
    const again = await buildSession(pool, llm, new Date(NOV_6.getTime() + 60 * 60 * 1000), CONFIG);
    assert.deepEqual(again.newItems.map((i) => i.itemId), first.newItems.map((i) => i.itemId));
    assert.equal(await count('select count(*)::int as n from cards'), cards);

    const bonjour = again.newItems.find((i) => i.fr === 'bonjour');
    await recordAnswer(pool, { cardId: bonjour.cardId, answer: 'hello', attempt: 1, msTaken: 1000 }, llm, NOV_6);
    const later = await buildSession(pool, llm, new Date(NOV_6.getTime() + 2 * 60 * 60 * 1000), CONFIG);
    assert.equal(later.newItems.length, 11);
    assert.ok(!later.newItems.some((i) => i.fr === 'bonjour'));
  });

  test('the lesson is dropped once seen', async () => {
    await buildSession(pool, fakeLlm(), NOV_6, CONFIG);
    await pool.query(`update lessons set seen_at = now() where slug = 'a1-01-etre'`);
    assert.equal((await buildSession(pool, fakeLlm(), NOV_6, CONFIG)).lesson, null);
  });

  test('reviews: due cards ordered by local day, prod prompts carry a pos cue', async () => {
    await introduceItems(pool, NOV_6, TZ);
    await pool.query(`update cards set reps = 1 where direction = 'recog'`); // tested yesterday, still due
    await pool.query(`update items set example_audio_url = '/madame.mp3' where example_fr = 'Bonsoir, madame Martin.'`);
    const nextDay = new Date(NOV_6.getTime() + DAY_MS);
    const s = await buildSession(pool, fakeLlm(), nextDay, CONFIG);
    const prod = s.reviews.filter((c) => c.direction === 'prod');
    assert.equal(prod.length, 12);
    const recog = s.reviews.filter((c) => c.direction === 'recog');
    assert.equal(recog.length, 12, "yesterday's tested recog cards");

    const madame = prod.find((c) => c.exampleFr === 'Bonsoir, madame Martin.');
    assert.equal(madame.prompt, 'madam (noun, f)');
    assert.equal(madame.answerLang, 'fr');
    assert.equal(madame.gender, 'f');
    assert.equal(madame.exampleAudioUrl, '/madame.mp3');
    assert.equal(madame.audioUrl, null, 'the example recording is not the word’s audio');
    const etre = prod.find((c) => c.exampleFr === "Je suis content d'être ici.");
    assert.equal(etre.prompt, 'to be (verb)');
    const recogEtre = recog.find((c) => c.itemId === etre.itemId);
    assert.deepEqual([recogEtre.prompt, recogEtre.answerLang], ['être', 'en']);

    const days = s.reviews.map((c) => c.direction === 'drill' || c.direction === 'recog' ? 0 : 1);
    assert.deepEqual(days, [...days].sort(), 'cards due yesterday come before cards due today');
  });

  test("yesterday's untested recog cards are still new words; their prod cards wait", async () => {
    const first = await buildSession(pool, fakeLlm(), NOV_6, CONFIG);
    const s = await buildSession(pool, fakeLlm(), new Date(NOV_6.getTime() + DAY_MS), CONFIG);
    assert.deepEqual(s.newItems.map((i) => i.itemId), first.newItems.map((i) => i.itemId));
    assert.equal(await count(`select count(*)::int as n from cards where direction = 'recog'`), 12, 'nothing new introduced');
    assert.equal(s.lesson.slug, 'a1-01-etre');
    assert.ok(s.reviews.every((c) => c.direction === 'drill'), 'no recog or prod card of a pending word');
    assert.equal(s.reviews.length, lessonDrills, "the lesson's drills, after the lesson");
    assert.equal(s.stats.dueToday, lessonDrills);
    assert.ok(s.stats.forecast.every((d, i) => d.due === (i === 0 ? lessonDrills : 0)), JSON.stringify(s.stats.forecast));
  });

  test("drills of an unseen lesson of a pending word's unit wait until that lesson is shown", async () => {
    await pool.query(
      `insert into lessons (slug, cefr_level, unit, sort_order, title, body_md) values ('a1-02-test', 'A1', 2, 0, 'Test', '# Test')`,
    );
    const { rows: [exercise] } = await pool.query(
      `insert into exercises (lesson_slug, position, type, level, instruction)
       values ('a1-02-test', 1, 'fill', 1, 'Complete.') returning id`,
    );
    await pool.query(
      `insert into items (kind, fr, en, prompt, lesson_slug, cefr_level, unit, pos, source, exercise_id)
       values ('grammar_drill', 'ai', '{I have}', 'J''___ faim.', 'a1-02-test', 'A1', 2, 'drill', 'curated', $1)`,
      [exercise.id],
    );
    await pool.query(`update settings set value = '20' where key = 'new_per_day'`);
    try {
      const s = await buildSession(pool, fakeLlm(), NOV_6, CONFIG);
      assert.ok(s.newItems.some((i) => i.unit === 2));
      assert.equal(s.lesson.slug, 'a1-01-etre');
      assert.equal(s.reviews.length, lessonDrills);
      assert.ok(!s.reviews.some((c) => c.lessonSlug === 'a1-02-test'));
      assert.equal(s.stats.dueToday, lessonDrills);

      await pool.query(`update lessons set seen_at = now() where slug = 'a1-01-etre'`);
      const next = await buildSession(pool, fakeLlm(), NOV_6, CONFIG);
      assert.equal(next.lesson.slug, 'a1-02-test');
      assert.equal(next.reviews.filter((c) => c.lessonSlug === 'a1-02-test').length, 1);
      assert.equal(next.stats.dueToday, lessonDrills + 1);
    } finally {
      await pool.query(`update settings set value = '12' where key = 'new_per_day'`);
      await pool.query(`delete from items where lesson_slug = 'a1-02-test'`);
      await pool.query(`delete from lessons where slug = 'a1-02-test'`);
    }
  });

  test("a due card from an exercise Check of an unseen lesson is reviewed; that lesson's Exercice 1 cards wait", async () => {
    await pool.query(
      `insert into lessons (slug, cefr_level, unit, sort_order, title, body_md) values ('a1-02-test', 'A1', 2, 0, 'Test', '# Test')`,
    );
    const { rows: exercises } = await pool.query(
      `insert into exercises (lesson_slug, position, type, level, instruction)
       values ('a1-02-test', 1, 'fill', 1, 'Complete.'), ('a1-02-test', 2, 'fill', 1, 'Complete again.')
       returning id`,
    );
    const { rows: [first, checked] } = await pool.query(
      `insert into items (kind, fr, en, prompt, lesson_slug, cefr_level, unit, pos, source, exercise_id)
       values ('grammar_drill', 'ai', '{I have}', 'J''___ faim.', 'a1-02-test', 'A1', 2, 'drill', 'curated', $1),
              ('grammar_drill', 'as', '{You have}', 'Tu ___ soif.', 'a1-02-test', 'A1', 2, 'drill', 'curated', $2)
       returning id`,
      [exercises[0].id, exercises[1].id],
    );
    await pool.query(`update settings set value = '20' where key = 'new_per_day'`);
    try {
      const earlier = new Date(NOV_6.getTime() - 2 * DAY_MS);
      assert.equal(await rate(checked.id, earlier), 'created');
      await pool.query(`update cards set due = $2 where item_id = $1`, [checked.id, earlier]);

      const s = await buildSession(pool, fakeLlm(), NOV_6, CONFIG);
      assert.equal(s.lesson.slug, 'a1-01-etre');
      assert.ok((await drillCardOf(first.id)), "introduceItems made the unseen lesson's Exercice 1 card");
      const later = s.reviews.filter((c) => c.lessonSlug === 'a1-02-test');
      assert.deepEqual(later.map((c) => c.itemId), [checked.id]);
      assert.equal(s.stats.dueToday, lessonDrills + 1);
    } finally {
      await pool.query(`update settings set value = '12' where key = 'new_per_day'`);
      await pool.query(`delete from items where lesson_slug = 'a1-02-test'`);
      await pool.query(`delete from lessons where slug = 'a1-02-test'`);
    }
  });

  test('reviews are capped at 150', async () => {
    await introduceItems(pool, NOV_6, TZ);
    const { rows } = await pool.query(
      `insert into items (kind, fr, en, prompt, cefr_level, source)
       select 'grammar_drill', 'x' || g, '{x}', 'cap ' || g || ' ___', 'A1', 'curated' from generate_series(1, 200) g
       returning id`,
    );
    try {
      await pool.query(
        `insert into cards (item_id, direction, due, introduced_at) select unnest($1::int[]), 'drill', $2, $2`,
        [rows.map((r) => r.id), NOV_6],
      );
      const s = await buildSession(pool, fakeLlm(), new Date(NOV_6.getTime() + 60_000), CONFIG);
      assert.equal(s.reviews.length, 150);
    } finally {
      await pool.query(`delete from items where prompt like 'cap % ___'`);
    }
  });

  test('pairs: 8 trials whose played word is one of the options', async () => {
    const s = await buildSession(pool, fakeLlm(), NOV_6, CONFIG);
    assert.equal(s.pairs.length, 8);
    const words = ['tu', 'tout', 'rue', 'roue'];
    for (const trial of s.pairs) {
      assert.equal(trial.contrast, 'u/ou');
      assert.ok(Number.isInteger(trial.pairId));
      assert.ok([['tu', 'tout'], ['rue', 'roue']].some((g) => g.join() === trial.options.map((o) => o.fr).join()));
      assert.ok(trial.options.some((o) => o.fr === trial.played));
      assert.ok(words.includes(trial.played));
    }
  });

  test('pairs come from the lowest-accuracy sets, unseen sets first', async () => {
    const { rows: [weak] } = await pool.query(
      `insert into minimal_pairs (contrast, cefr_level, words) values ('weak', 'A1', '[{"fr":"a","en":"a"},{"fr":"b","en":"b"}]') returning id`,
    );
    const { rows: [unseen] } = await pool.query(
      `insert into minimal_pairs (contrast, cefr_level, words) values ('unseen', 'A1', '[{"fr":"c","en":"c"},{"fr":"d","en":"d"}]') returning id`,
    );
    const { rows: [strong] } = await pool.query(`select id from minimal_pairs where contrast = 'u/ou'`);
    try {
      await pool.query(
        `insert into pair_log (pair_id, played, chosen, correct)
         values ($1, 'a', 'b', false), ($1, 'a', 'a', true), ($2, 'tu', 'tu', true), ($2, 'rue', 'rue', true)`,
        [weak.id, strong.id],
      );
      const s = await buildSession(pool, fakeLlm(), NOV_6, CONFIG);
      assert.equal(s.pairs.length, 8);
      assert.deepEqual(s.pairs.slice(0, 3).map((t) => t.contrast), ['unseen', 'weak', 'u/ou']);
    } finally {
      await pool.query(`delete from minimal_pairs where contrast in ('weak', 'unseen')`);
    }
  });

  test('activity: shadow from reviewed items, reading only on odd days once A2 has started', async () => {
    const days = [NOV_6, new Date(NOV_6.getTime() + DAY_MS)];
    const odd = days.find((d) => epochDay(d) % 2 === 1);
    const even = days.find((d) => epochDay(d) % 2 === 0);

    const first = await buildSession(pool, fakeLlm(), odd, CONFIG);
    assert.equal(first.activity, 'shadow', 'no A2 item introduced yet');
    assert.equal(first.reading, null);
    assert.deepEqual(first.shadow, [], 'nothing reviewed yet');

    for (const fr of ['bonjour', 'merci', 'oui', 'non']) {
      const card = await cardOf(fr, 'recog');
      await pool.query('update cards set reps = 1 where id = $1', [card.id]);
    }
    const shadowDay = await buildSession(pool, fakeLlm(), odd, CONFIG);
    assert.equal(shadowDay.shadow.length, 3);
    assert.ok(shadowDay.shadow.every((i) => ['bonjour', 'merci', 'oui', 'non'].includes(i.fr) && i.exampleFr));

    const { rows: [a2] } = await pool.query(
      `insert into items (kind, fr, en, cefr_level, unit, pos, source) values ('word', 'marché', '{market}', 'A2', 1, 'noun', 'curated') returning id`,
    );
    await pool.query(`insert into cards (item_id, direction) values ($1, 'recog')`, [a2.id]);

    const readingDay = await buildSession(pool, fakeLlm(), odd, CONFIG);
    assert.equal(readingDay.activity, 'reading');
    assert.equal(readingDay.reading.level, 'A2');
    assert.ok(readingDay.reading.id && readingDay.reading.title && readingDay.reading.bodyFr);

    assert.equal((await buildSession(pool, fakeLlm(), even, CONFIG)).activity, 'shadow');

    await pool.query('update readings set read_at = now()');
    assert.equal((await buildSession(pool, fakeLlm(), odd, CONFIG)).activity, 'shadow', 'no unread reading left');
  });

  test('the session reading is a seeded one, never a library or tutor text', async () => {
    const odd = [NOV_6, new Date(NOV_6.getTime() + DAY_MS)].find((d) => epochDay(d) % 2 === 1);
    const { rows: [a2] } = await pool.query(
      `insert into items (kind, fr, en, cefr_level, unit, pos, source) values ('word', 'marché', '{market}', 'A2', 1, 'noun', 'curated') returning id`,
    );
    await pool.query(`insert into cards (item_id, direction) values ($1, 'recog')`, [a2.id]);
    const { rows: others } = await pool.query(
      `insert into readings (source, source_id, cefr_level, title, body_fr)
       values ('storybooks', '9001', 'A1', 'Livre', 'Le chat dort.'), ('llm', 'llm-session-test', 'A1', 'Tuteur', 'Il pleut.')
       returning id`,
    );
    try {
      const s = await buildSession(pool, fakeLlm(), odd, CONFIG);
      assert.equal(s.activity, 'reading');
      const { rows: [picked] } = await pool.query('select source, cefr_level from readings where id = $1', [s.reading.id]);
      assert.deepEqual(picked, { source: 'curated', cefr_level: 'A2' });

      await pool.query(`update readings set read_at = now() where source = 'curated'`);
      const later = await buildSession(pool, fakeLlm(), odd, CONFIG);
      assert.equal(later.reading, null, 'unread library and tutor texts are not picked');
    } finally {
      await pool.query('delete from readings where id = any($1::int[])', [others.map((r) => r.id)]);
    }
  });

  test('streak counts consecutive local days with reviews, ending today or yesterday', async () => {
    await introduceItems(pool, NOV_6, TZ);
    const card = await cardOf('merci', 'recog');
    const at = (iso) => pool.query(
      `insert into review_log (card_id, ts, graded_by) values ($1, $2, 'rule')`, [card.id, new Date(iso)],
    );
    await at('2026-11-04T03:00:00Z'); // 4 Nov HKT
    await at('2026-11-04T16:30:00Z'); // 00:30 HKT 5 Nov
    await at('2026-11-06T00:30:00Z'); // 6 Nov, before NOV_6
    const llm = fakeLlm();
    assert.equal((await buildSession(pool, llm, NOV_6, CONFIG)).stats.streak, 3);
    assert.equal((await buildSession(pool, llm, NOV_7_0030_HKT, CONFIG)).stats.streak, 3, 'today not studied yet');
    assert.equal((await buildSession(pool, llm, new Date('2026-11-08T03:00:00Z'), CONFIG)).stats.streak, 0);
  });

  test('forecast: cards due per local day for 7 days from today, overdue counted today', async () => {
    await introduceItems(pool, NOV_6, TZ);
    // Every card reviewed and parked beyond the window, then a few placed by hand.
    await pool.query(`update cards set reps = 1, due = '2027-01-01T00:00:00Z'`);
    const ids = (await pool.query('select id from cards order by id limit 5')).rows.map((r) => r.id);
    const dues = [
      '2026-11-05T03:00:00Z', // 5 Nov HKT: overdue → today
      '2026-11-06T10:00:00Z', // 18:00 HKT 6 Nov: later today
      '2026-11-06T15:59:00Z', // 23:59 HKT 6 Nov: still today
      '2026-11-06T16:30:00Z', // 00:30 HKT 7 Nov: tomorrow, although still 6 Nov in UTC
      '2026-11-09T03:00:00Z', // 9 Nov HKT: today + 3
    ];
    for (const [i, due] of dues.entries()) await pool.query('update cards set due = $2 where id = $1', [ids[i], due]);

    const s = await buildSession(pool, fakeLlm(), NOV_6, CONFIG);
    assert.deepEqual(s.stats.forecast, [
      { day: '2026-11-06', due: 3 },
      { day: '2026-11-07', due: 1 },
      { day: '2026-11-08', due: 0 },
      { day: '2026-11-09', due: 1 },
      { day: '2026-11-10', due: 0 },
      { day: '2026-11-11', due: 0 },
      { day: '2026-11-12', due: 0 },
    ]);
    assert.equal(s.stats.dueToday, s.stats.forecast[0].due);
  });

  test("forecast leaves out the new block's recog cards and their prod cards, like the reviews", async () => {
    const s = await buildSession(pool, fakeLlm(), NOV_6, CONFIG);
    assert.equal(s.stats.forecast.length, 7);
    assert.equal(s.stats.forecast[0].due, lessonDrills, "the lesson's drills; the 12 new recog cards are taught, not reviewed");
    assert.equal(s.stats.forecast[1].due, 0, 'prod cards wait until their recog card is tested');
    assert.equal(s.stats.dueToday, lessonDrills);

    await pool.query(`update cards set reps = 1 where direction = 'recog'`);
    const tested = await buildSession(pool, fakeLlm(), NOV_6, CONFIG);
    assert.equal(tested.stats.forecast[1].due, 12, "tomorrow's prod cards once their recog cards are tested");
  });
});
