import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { getTestPool } from './helpers/db.js';
import { fakeLlm } from './helpers/fake-llm.js';
import { createApp } from '../server/app.js';
import { buildSession } from '../server/session.js';
import { computeMastery, nextLevel, phaseStatus } from '../server/levels.js';

const SETTINGS = { built_up_to: 'A2', phase: 1 };
const NOW = new Date('2026-11-06T01:00:00Z');
const WARN_A2 = "You're 70% through the last level built (A2). Time to build Phase 2 soon.";
const DONE_A2 = "You've finished all built content (A2). Build Phase 2 (B1) next.";

function levelsWith(level, pct) {
  return ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].map((l) => ({ level: l, total: 0, mastered: 0, pct: l === level ? pct : 0 }));
}

describe('nextLevel', () => {
  test('is the CEFR successor, or null after C2', () => {
    assert.equal(nextLevel('A1'), 'A2');
    assert.equal(nextLevel('A2'), 'B1');
    assert.equal(nextLevel('C1'), 'C2');
    assert.equal(nextLevel('C2'), null);
  });
});

describe('phaseStatus', () => {
  test('below 70% of the top built level is none', () => {
    assert.deepEqual(phaseStatus(levelsWith('A2', 0.69), {}, SETTINGS, NOW), {
      kind: 'none', message: null, builtUpTo: 'A2', nextLevel: 'B1', phase: 1,
    });
  });

  test('at 70% is warn70 with the exact copy', () => {
    const s = phaseStatus(levelsWith('A2', 0.7), {}, SETTINGS, NOW);
    assert.equal(s.kind, 'warn70');
    assert.equal(s.message, WARN_A2);
  });

  test('other levels do not trigger the banner', () => {
    assert.equal(phaseStatus(levelsWith('A1', 0.95), {}, SETTINGS, NOW).kind, 'none');
  });

  test('once dismissed, the banner is none', () => {
    const state = { A2: { warned_70_at: new Date('2026-11-05T00:00:00Z'), completed_at: null } };
    assert.deepEqual(phaseStatus(levelsWith('A2', 0.75), state, SETTINGS, NOW).kind, 'none');
  });

  test('completed_at set is complete with the exact copy, even when dismissed', () => {
    const at = new Date('2026-11-05T00:00:00Z');
    const s = phaseStatus(levelsWith('A2', 0.9), { A2: { warned_70_at: at, completed_at: at } }, SETTINGS, NOW);
    assert.equal(s.kind, 'complete');
    assert.equal(s.message, DONE_A2);
  });

  test('copy takes the level and phase from settings', () => {
    const settings = { built_up_to: 'B1', phase: 2 };
    assert.equal(
      phaseStatus(levelsWith('B1', 0.8), {}, settings, NOW).message,
      "You're 70% through the last level built (B1). Time to build Phase 3 soon.",
    );
    const s = phaseStatus(levelsWith('B1', 0.9), { B1: { completed_at: NOW } }, settings, NOW);
    assert.equal(s.message, "You've finished all built content (B1). Build Phase 3 (B2) next.");
    assert.equal(s.nextLevel, 'B2');
    assert.equal(s.phase, 2);
  });
});

// ---------- database ----------

let pool;
let server;
let base;

before(async () => {
  pool = await getTestPool();
  const app = createApp({ pool, llm: fakeLlm({ healthy: false }), config: { tz: 'Asia/Hong_Kong' }, devRoutes: true });
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

beforeEach(async () => {
  await pool.query('truncate items, cards, review_log, levels_state, lessons restart identity cascade');
});

async function call(method, path, body) {
  const init = { method, headers: {} };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`${base}${path}`, init);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function addItem(level, fr, en, { kind = 'word', altFr = [] } = {}) {
  const { rows: [{ id }] } = await pool.query(
    `insert into items (kind, fr, alt_fr, en, cefr_level, source, prompt)
     values ($1, $2, $3, $4, $5, 'curated', $6) returning id`,
    [kind, fr, altFr, en, level, kind === 'grammar_drill' ? `${fr} ___` : null],
  );
  return id;
}

async function addCard(itemId, direction, stability) {
  await pool.query('insert into cards (item_id, direction, stability) values ($1, $2, $3)', [itemId, direction, stability]);
}

async function stateOf(level) {
  return (await pool.query('select * from levels_state where cefr_level = $1', [level])).rows[0];
}

// `n` items at `level`, every card mastered when `mastered` is true.
async function addLevel(level, n, { mastered = false } = {}) {
  const ids = [];
  for (let i = 0; i < n; i++) {
    const id = await addItem(level, `mot${level}${i}`, [`word ${i}`]);
    if (mastered) {
      await addCard(id, 'recog', 25);
      await addCard(id, 'prod', 25);
    }
    ids.push(id);
  }
  return ids;
}

describe('computeMastery', () => {
  test('2 of 4 A1 items with all cards at stability 25 is 0.5', async () => {
    const a = await addItem('A1', 'un', ['one']);
    const b = await addItem('A1', 'deux', ['two'], { kind: 'grammar_drill' });
    const c = await addItem('A1', 'trois', ['three']);
    await addItem('A1', 'quatre', ['four']); // no cards
    const blank = await addItem('A1', 'cinq', []); // no English: not counted
    await addCard(a, 'recog', 25);
    await addCard(a, 'prod', 25);
    await addCard(b, 'drill', 25);
    await addCard(c, 'recog', 25);
    await addCard(c, 'prod', 10);
    await addCard(blank, 'recog', 25);

    const levels = await computeMastery(pool);
    assert.deepEqual(levels.map((l) => l.level), ['A1', 'A2', 'B1', 'B2', 'C1', 'C2']);
    assert.deepEqual(levels[0], { level: 'A1', total: 4, mastered: 2, pct: 0.5 });
    assert.deepEqual(levels[1], { level: 'A2', total: 0, mastered: 0, pct: 0 });
    assert.equal((await stateOf('A1')).mastered_pct, 0.5);
    assert.equal((await stateOf('C2')).mastered_pct, 0);
  });

  test("only Exercice 1 items of a lesson's exercises count towards a level", async () => {
    await pool.query(
      `insert into lessons (slug, cefr_level, unit, sort_order, title, body_md) values ('a1-01-test', 'A1', 1, 0, 'Test', '# Test')`,
    );
    const { rows: [first, second] } = await pool.query(
      `insert into exercises (lesson_slug, position, type, level, instruction)
       values ('a1-01-test', 1, 'fill', 1, 'Complete.'), ('a1-01-test', 2, 'transform', 2, 'Transform.')
       returning id`,
    );
    const drill = async (fr, exerciseId) => {
      const id = await addItem('A1', fr, [`${fr} in English`], { kind: 'grammar_drill' });
      await pool.query('update items set exercise_id = $2 where id = $1', [id, exerciseId]);
    };
    await addItem('A1', 'un', ['one']);
    assert.equal((await computeMastery(pool))[0].total, 1);

    await drill('deux', second.id);
    assert.equal((await computeMastery(pool))[0].total, 1, 'an Exercice 2 item without a card');
    await drill('trois', first.id);
    assert.equal((await computeMastery(pool))[0].total, 2, 'an Exercice 1 item still counts');
  });

  test('sets completed_at at 85% only once the placement is passed', async () => {
    await addLevel('A2', 4, { mastered: true });
    await computeMastery(pool);
    assert.equal((await stateOf('A2')).completed_at, null);

    await pool.query(`update levels_state set placement_passed_at = now() where cefr_level = 'A2'`);
    await computeMastery(pool);
    assert.ok((await stateOf('A2')).completed_at instanceof Date);
  });

  test('a forced level keeps its forced pct until cleared', async () => {
    await addLevel('A2', 2);
    assert.equal((await call('POST', '/api/dev/force-level', { level: 'A2', pct: 0.7 })).status, 200);
    const levels = await computeMastery(pool);
    assert.equal(levels.find((l) => l.level === 'A2').pct, 0.7);
    assert.equal((await stateOf('A2')).mastered_pct, 0.7);

    assert.equal((await call('POST', '/api/dev/force-level', { level: 'A2', clear: true })).status, 200);
    assert.equal((await computeMastery(pool)).find((l) => l.level === 'A2').pct, 0);
  });
});

describe('phase in the session and /api/phase/dismiss', () => {
  test('the 70% banner shows until dismissed', async () => {
    await call('POST', '/api/dev/force-level', { level: 'A2', pct: 0.7 });
    const s = await buildSession(pool, fakeLlm({ healthy: false }), NOW, { tz: 'Asia/Hong_Kong' });
    assert.deepEqual(s.phase, { kind: 'warn70', message: WARN_A2, builtUpTo: 'A2', nextLevel: 'B1', phase: 1 });
    assert.equal((await call('GET', '/api/session')).body.phase.kind, 'warn70');

    const dismissed = await call('POST', '/api/phase/dismiss');
    assert.equal(dismissed.status, 200);
    assert.equal(dismissed.body.phase.kind, 'none');
    assert.ok((await stateOf('A2')).warned_70_at instanceof Date);
    assert.equal((await call('GET', '/api/session')).body.phase.kind, 'none');
  });

  test('the completion modal cannot be dismissed', async () => {
    await call('POST', '/api/dev/force-level', { level: 'A2', pct: 0.9, completed: true });
    const state = await stateOf('A2');
    assert.ok(state.completed_at instanceof Date);
    assert.ok(state.placement_passed_at instanceof Date);
    await call('POST', '/api/phase/dismiss');
    const { body } = await call('GET', '/api/session');
    assert.equal(body.phase.kind, 'complete');
    assert.equal(body.phase.message, DONE_A2);
  });
});

describe('GET /api/levels', () => {
  test('returns the mastery per level and the phase status', async () => {
    await addLevel('A1', 2, { mastered: true });
    const { status, body } = await call('GET', '/api/levels');
    assert.equal(status, 200);
    assert.deepEqual(body.levels[0], { level: 'A1', total: 2, mastered: 2, pct: 1 });
    assert.equal(body.levels.length, 6);
    assert.equal(body.phase.kind, 'none');
  });

  test('names the current level: the lowest one not completed', async () => {
    assert.equal((await call('GET', '/api/levels')).body.current, 'A1');
    await call('POST', '/api/dev/force-level', { level: 'A1', pct: 0.9, completed: true });
    assert.equal((await call('GET', '/api/levels')).body.current, 'A2');
  });
});

describe('placement', () => {
  async function answerKey(itemId, direction) {
    const { rows: [item] } = await pool.query('select fr, en from items where id = $1', [itemId]);
    return direction === 'recog' ? item.en[0] : item.fr;
  }

  async function takePlacement(level, correct) {
    const { body: items } = await call('GET', `/api/placement/${level}`);
    const answers = [];
    for (const [i, it] of items.entries()) {
      answers.push({ itemId: it.itemId, direction: it.direction, answer: i < correct ? await answerKey(it.itemId, it.direction) : 'zzz' });
    }
    return call('POST', `/api/placement/${level}`, { answers });
  }

  test('GET draws 30 items split evenly between recog and prod, without answers', async () => {
    await addLevel('B1', 40);
    await addItem('B1', 'faire', ['to do'], { kind: 'grammar_drill' });
    const { status, body } = await call('GET', '/api/placement/B1');
    assert.equal(status, 200);
    assert.equal(body.length, 30);
    assert.equal(body.filter((c) => c.direction === 'recog').length, 15);
    assert.equal(body.filter((c) => c.direction === 'prod').length, 15);
    assert.equal(new Set(body.map((c) => c.itemId)).size, 30);
    for (const card of body) {
      assert.equal(card.answerLang, card.direction === 'recog' ? 'en' : 'fr');
      assert.equal(typeof card.prompt, 'string');
      for (const key of ['fr', 'en', 'altFr', 'expected', 'exampleFr', 'exampleEn']) assert.ok(!Object.hasOwn(card, key), key);
      if (card.direction === 'prod') assert.equal(card.audioUrl, null);
    }
  });

  test('GET returns every item when the level has fewer than 30', async () => {
    await addLevel('B1', 5);
    const { body } = await call('GET', '/api/placement/B1');
    assert.equal(body.length, 5);
  });

  test('24/30 correct passes; 23/30 does not', async () => {
    await addLevel('B1', 30);
    const fail = await takePlacement('B1', 23);
    assert.equal(fail.status, 200);
    assert.equal(fail.body.score, 23 / 30);
    assert.equal(fail.body.passed, false);
    assert.equal(fail.body.completed, false);
    assert.equal((await stateOf('B1'))?.placement_passed_at ?? null, null);

    const pass = await takePlacement('B1', 24);
    assert.equal(pass.body.score, 0.8);
    assert.equal(pass.body.passed, true);
    assert.equal(pass.body.completed, false, 'pct is below 0.85');
    const state = await stateOf('B1');
    assert.ok(state.placement_passed_at instanceof Date);
    assert.equal(state.completed_at, null, 'pct is below 0.85');
  });

  test('a pass at 85% mastery completes the level', async () => {
    await addLevel('B1', 30, { mastered: true });
    const { body } = await takePlacement('B1', 30);
    assert.equal(body.passed, true);
    assert.equal(body.completed, true);
    assert.ok((await stateOf('B1')).completed_at instanceof Date);
  });

  test('a pass on a forced 90% level completes it', async () => {
    await addLevel('A1', 3);
    await call('POST', '/api/dev/force-level', { level: 'A1', pct: 0.9 });
    const { body } = await takePlacement('A1', 3);
    assert.equal(body.completed, true);
    assert.ok((await stateOf('A1')).completed_at instanceof Date);
    assert.equal((await call('GET', '/api/levels')).body.current, 'A2');
  });

  test('POST returns each answer with its accepted answers, in answer order', async () => {
    const chat = await addItem('B1', 'chat', ['cat', 'tomcat']);
    const chien = await addItem('B1', 'chien', ['dog'], { altFr: ['toutou'] });
    const { status, body } = await call('POST', '/api/placement/B1', {
      answers: [
        { itemId: chien, direction: 'prod', answer: 'chat' },
        { itemId: chat, direction: 'recog', answer: 'Cat' },
      ],
    });
    assert.equal(status, 200);
    assert.deepEqual(body.results, [
      { itemId: chien, direction: 'prod', correct: false, expected: ['chien', 'toutou'] },
      { itemId: chat, direction: 'recog', correct: true, expected: ['cat', 'tomcat'] },
    ]);
  });

  test('accent slips count as correct; typos do not', async () => {
    const ete = await addItem('B1', 'été', ['summer']);
    const fenetre = await addItem('B1', 'fenêtre', ['window']);
    const { body } = await call('POST', '/api/placement/B1', {
      answers: [
        { itemId: ete, direction: 'prod', answer: 'ete' },
        { itemId: fenetre, direction: 'prod', answer: 'fenetres' },
      ],
    });
    assert.equal(body.score, 0.5);
    assert.deepEqual(body.results.map((r) => r.correct), [true, false]);
  });

  test('noun answers may carry an article of the right gender', async () => {
    const { rows: [{ id: chat }] } = await pool.query(
      `insert into items (kind, fr, en, cefr_level, pos, gender, source)
       values ('word', 'chat', '{cat}', 'B1', 'noun', 'm', 'curated') returning id`,
    );
    const { body } = await call('POST', '/api/placement/B1', {
      answers: [
        { itemId: chat, direction: 'prod', answer: 'le chat' },
        { itemId: chat, direction: 'prod', answer: "l'chat" },
        { itemId: chat, direction: 'prod', answer: 'la chat' },
      ],
    });
    assert.deepEqual(body.results.map((r) => r.correct), [true, true, false]);
  });

  test('rejects bad levels and bodies', async () => {
    const id = await addItem('B1', 'chat', ['cat']);
    assert.equal((await call('GET', '/api/placement/Z9')).status, 400);
    for (const body of [
      {}, { answers: [] }, { answers: 'x' },
      { answers: [{ itemId: id, direction: 'drill', answer: 'cat' }] },
      { answers: [{ itemId: id, direction: 'recog', answer: 5 }] },
      { answers: [{ itemId: 999999, direction: 'recog', answer: 'cat' }] },
    ]) {
      const res = await call('POST', '/api/placement/B1', body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(typeof res.body.error, 'string');
    }
    assert.equal((await call('POST', '/api/placement/A2', { answers: [{ itemId: id, direction: 'recog', answer: 'cat' }] })).status, 400);
  });
});

describe('POST /api/dev/force-level', () => {
  test('validates its body', async () => {
    for (const body of [{}, { level: 'Z9', pct: 0.5 }, { level: 'A2', pct: 2 }, { level: 'A2', completed: 'yes' }]) {
      assert.equal((await call('POST', '/api/dev/force-level', body)).status, 400, JSON.stringify(body));
    }
  });

  test('is mounted only when DEV_ROUTES=1', async () => {
    const statusWith = async (env) => {
      const previous = process.env.DEV_ROUTES;
      if (env === undefined) delete process.env.DEV_ROUTES;
      else process.env.DEV_ROUTES = env;
      try {
        const app = createApp({ pool, llm: fakeLlm({ healthy: false }), config: { tz: 'Asia/Hong_Kong' } });
        const other = app.listen(0);
        await new Promise((resolve) => other.once('listening', resolve));
        const res = await fetch(`http://127.0.0.1:${other.address().port}/api/dev/force-level`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
        });
        await new Promise((resolve) => other.close(resolve));
        return res.status;
      } finally {
        if (previous === undefined) delete process.env.DEV_ROUTES;
        else process.env.DEV_ROUTES = previous;
      }
    };
    assert.equal(await statusWith(undefined), 404);
    assert.equal(await statusWith('0'), 404);
    assert.equal(await statusWith('1'), 400, 'mounted: the empty body is rejected');
  });
});
