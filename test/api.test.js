import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { getTestPool } from './helpers/db.js';
import { fakeLlm } from './helpers/fake-llm.js';
import { applySeed, loadSeed } from '../server/seed.js';
import { createApp } from '../server/app.js';

const SEED = fileURLToPath(new URL('./fixtures/seed/', import.meta.url));

let pool;
let server;
let base;

before(async () => {
  pool = await getTestPool();
  await applySeed(pool, await loadSeed(SEED));
  const app = createApp({ pool, llm: fakeLlm({ healthy: false }), config: { tz: 'Asia/Hong_Kong' } });
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

async function call(method, path, body) {
  const init = { method, headers: {} };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await fetch(`${base}${path}`, init);
  const text = await res.text();
  return { status: res.status, type: res.headers.get('content-type'), body: text ? JSON.parse(text) : null };
}

async function recogCard(fr) {
  const { rows: [card] } = await pool.query(
    `select c.id from cards c join items i on i.id = c.item_id where i.fr = $1 and c.direction = 'recog'`, [fr],
  );
  return card.id;
}

describe('GET /api/session', () => {
  test('returns the session with every documented key', async () => {
    const { status, body } = await call('GET', '/api/session');
    assert.equal(status, 200);
    for (const key of ['reviews', 'newItems', 'lesson', 'pairs', 'activity', 'phase', 'stats']) {
      assert.ok(Object.hasOwn(body, key), key);
    }
    assert.equal(body.newItems.length, 12);
    assert.equal(body.lesson.slug, 'a1-01-etre');
    assert.equal(body.stats.llmOnline, false);
  });
});

describe('POST /api/answer', () => {
  test('an empty body is 400 with a JSON error', async () => {
    const { status, body } = await call('POST', '/api/answer', {});
    assert.equal(status, 400);
    assert.equal(typeof body.error, 'string');
  });

  test('no body and malformed JSON are 400', async () => {
    assert.equal((await call('POST', '/api/answer')).status, 400);
    const bad = await call('POST', '/api/answer', '{"cardId":');
    assert.equal(bad.status, 400);
    assert.equal(typeof bad.body.error, 'string');
  });

  test('invalid field types are 400', async () => {
    for (const body of [
      { cardId: '1', answer: 'x', attempt: 1 },
      { cardId: 1, answer: 5, attempt: 1 },
      { cardId: 1, answer: 'x', attempt: 0 },
      { cardId: 1, answer: 'x', attempt: 1, msTaken: -5 },
      { cardId: 2 ** 31, answer: 'x', attempt: 1 },
    ]) {
      assert.equal((await call('POST', '/api/answer', body)).status, 400, JSON.stringify(body));
    }
  });

  test('an unknown cardId is 404', async () => {
    const { status, body } = await call('POST', '/api/answer', { cardId: 999999, answer: 'x', attempt: 1, msTaken: 10 });
    assert.equal(status, 404);
    assert.equal(typeof body.error, 'string');
  });

  test('a correct answer returns the grade with nextDue', async () => {
    const cardId = await recogCard('merci');
    const { status, body } = await call('POST', '/api/answer', { cardId, answer: 'thanks', attempt: 1, msTaken: 1200 });
    assert.equal(status, 200);
    assert.equal(body.verdict, 'correct');
    assert.equal(body.final, true);
    assert.equal(body.expected, 'thank you');
    assert.ok(!Number.isNaN(Date.parse(body.nextDue)));
  });

  test('a non-final response never reveals the answer', async () => {
    const cardId = await recogCard('bonjour');
    const { status, body } = await call('POST', '/api/answer', { cardId, answer: 'helo', attempt: 1, msTaken: 1200 });
    assert.equal(status, 200);
    assert.equal(body.verdict, 'typo');
    assert.equal(body.final, false);
    assert.equal(body.expected, null);
    assert.ok(Array.isArray(body.diff) && body.diff.length > 0);
    assert.ok(body.diff.every((s) => s.kind !== 'missing'));

    const final = await call('POST', '/api/answer', { cardId, answer: 'helo', attempt: 2, msTaken: 1200 });
    assert.equal(final.body.expected, 'hello');
    assert.ok(final.body.diff.some((s) => s.kind === 'missing'));
  });
});

describe('POST /api/rate', () => {
  test('validates the body and the card', async () => {
    assert.equal((await call('POST', '/api/rate', {})).status, 400);
    assert.equal((await call('POST', '/api/rate', { cardId: 1, rating: 'great' })).status, 400);
    assert.equal((await call('POST', '/api/rate', { cardId: 999999, rating: 'good' })).status, 404);
  });

  test('records a self rating', async () => {
    const cardId = await recogCard('oui');
    const { status, body } = await call('POST', '/api/rate', { cardId, rating: 'again', answer: 'no', msTaken: 800 });
    assert.equal(status, 200);
    assert.equal(body.rating, 'again');
    assert.ok(!Number.isNaN(Date.parse(body.nextDue)));
    const { rows } = await pool.query('select graded_by, rating, correct from review_log where card_id = $1', [cardId]);
    assert.deepEqual(rows, [{ graded_by: 'self', rating: 'again', correct: false }]);
  });
});

describe('POST /api/lessons/:slug/seen', () => {
  test('marks the lesson seen and drops it from the session', async () => {
    const { status, body } = await call('POST', '/api/lessons/a1-01-etre/seen');
    assert.equal(status, 200);
    assert.equal(body.slug, 'a1-01-etre');
    assert.ok(!Number.isNaN(Date.parse(body.seenAt)));
    assert.equal((await call('GET', '/api/session')).body.lesson, null);
    assert.equal((await call('POST', '/api/lessons/nope/seen')).status, 404);
  });
});

describe('/api/settings', () => {
  test('GET returns the defaults as JSON values', async () => {
    const { status, body } = await call('GET', '/api/settings');
    assert.equal(status, 200);
    assert.deepEqual(body, {
      new_per_day: 12, retention: 0.9, slow_rate: 0.75, session_minutes: 25, built_up_to: 'A2', phase: 1,
      reading_band: 'stretch',
    });
  });

  test('PUT accepts a reading band and rejects an unknown one', async () => {
    const ok = await call('PUT', '/api/settings', { reading_band: 'hard' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.reading_band, 'hard');
    assert.equal((await call('PUT', '/api/settings', { reading_band: 'medium' })).status, 400);
    assert.equal((await call('GET', '/api/settings')).body.reading_band, 'hard');
    await call('PUT', '/api/settings', { reading_band: 'stretch' });
  });

  test('PUT updates known settings and rejects invalid ones', async () => {
    const ok = await call('PUT', '/api/settings', { new_per_day: 8, session_minutes: 20 });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.new_per_day, 8);
    assert.equal(ok.body.session_minutes, 20);
    assert.equal((await call('GET', '/api/settings')).body.new_per_day, 8);

    for (const body of [{}, [], { colour: 'red' }, { new_per_day: 'many' }, { retention: 1.5 }, { built_up_to: 'Z9' }]) {
      const res = await call('PUT', '/api/settings', body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(typeof res.body.error, 'string');
    }
    assert.equal((await call('GET', '/api/settings')).body.new_per_day, 8, 'a rejected PUT changes nothing');
    await call('PUT', '/api/settings', { new_per_day: 12, session_minutes: 25 });
  });
});

describe('GET /api/health', () => {
  test('reports the database up and the LLM down, with no model in use', async () => {
    const { status, body } = await call('GET', '/api/health');
    assert.equal(status, 200);
    assert.deepEqual(body, { db: true, llm: false, llmModel: null });
  });
});

describe('error handler', () => {
  // POSTs to a route whose database query throws `err`.
  async function failWith(err) {
    const logged = [];
    const pool = { query: async () => { throw err; } };
    const app = createApp({ pool, llm: fakeLlm(), config: { tz: 'Asia/Hong_Kong' }, logError: (e) => logged.push(e) });
    const s = app.listen(0);
    await new Promise((resolve) => s.once('listening', resolve));
    try {
      const res = await fetch(`http://127.0.0.1:${s.address().port}/api/readings/1/read`, { method: 'POST' });
      return { status: res.status, body: await res.json(), logged };
    } finally {
      await new Promise((resolve) => s.close(resolve));
    }
  }
  const error = (message, props) => Object.assign(new Error(message), props);

  test('an exposed 502 or 503 keeps its status and message', async () => {
    for (const status of [502, 503]) {
      const res = await failWith(error('The tutor sent back something unusable. Try again.', { status, expose: true }));
      assert.equal(res.status, status);
      assert.deepEqual(res.body, { error: 'The tutor sent back something unusable. Try again.' });
    }
  });

  test('every other server error is a 500 internal error, and is logged', async () => {
    for (const props of [{ status: 503 }, { status: 500, expose: true }, { status: 504, expose: true }, {}]) {
      const res = await failWith(error('secret detail', props));
      assert.equal(res.status, 500, JSON.stringify(props));
      assert.deepEqual(res.body, { error: 'internal error' });
      assert.equal(res.logged.length, 1);
    }
  });
});

test('an unknown API route is a JSON 404', async () => {
  const { status, type, body } = await call('GET', '/api/nope');
  assert.equal(status, 404);
  assert.match(type, /json/);
  assert.equal(typeof body.error, 'string');
});
