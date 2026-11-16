import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { getTestPool } from './helpers/db.js';
import { fakeLlm } from './helpers/fake-llm.js';
import { applySeed, loadSeed } from '../server/seed.js';
import { createApp } from '../server/app.js';
import { MAX_TEXT } from '../server/chat.js';
import { defaultPracticeType } from '../server/exercises/practice.js';

const SEED = fileURLToPath(new URL('./fixtures/seed/', import.meta.url));
const SLUG = 'a1-01-etre';
const TIMEOUT_MS = 12345;
const NOT_GOOD = "Couldn't make a good exercise — try again.";
const GENERATE_PROMPT = 'You write French grammar exercises for an English-speaking learner. Write 6 new items of the '
  + "given type that practise the lesson's rules, at the lesson's level. Reply ONLY with JSON "
  + '{"items":[{"prompt":string,"answer":[accepted answers, model first],"note":the rule in one sentence,'
  + '"options":[strings] or null,"en":English translation or null}]}.';
const BLIND_PROMPT = 'Answer each item of this French exercise. Reply ONLY with JSON {"answers":[one answer per item, in order]}. '
  + 'Give one complete answer per item: no brackets, slashes or alternative forms.';

const fillItem = (prompt, answer, en) => ({ prompt, answer: [answer], note: `The rule for ${answer}.`, options: null, en });
const FILL = [
  fillItem('Je ___ en vacances. (être)', 'suis', 'I am on holiday.'),
  fillItem('Tu ___ malade ? (être)', 'es', 'Are you ill?'),
  fillItem('Nous ___ au marché. (être)', 'sommes', 'We are at the market.'),
  fillItem('Elles ___ contentes. (être)', 'sont', 'They are happy.'),
  fillItem('Vous ___ en France ? (être)', 'êtes', 'Are you in France?'),
  fillItem('Il ___ médecin. (être)', 'est', 'He is a doctor.'),
  fillItem('On ___ prêts. (être)', 'est', "We're ready."),
];

let pool;
let server;
let base;
let llm;
let llmHealthy = true;
let generate;
let blindWrong;
let blindReply;

before(async () => {
  pool = await getTestPool();
  await applySeed(pool, await loadSeed(SEED));
  // The blind answerer knows the key of the items generated last, except for the prompts in blindWrong.
  let key = new Map();
  llm = fakeLlm({
    reply: (messages) => {
      const system = messages[0].content;
      if (system === GENERATE_PROMPT) {
        const out = generate();
        key = new Map((out.items ?? []).map((i) => [i.prompt, i.answer[0]]));
        return out;
      }
      if (system === BLIND_PROMPT) {
        const { items } = JSON.parse(messages[1].content);
        if (blindReply) return blindReply(items, key);
        return { answers: items.map((i) => (blindWrong.has(i.prompt) ? 'xyz' : key.get(i.prompt))) };
      }
      return { correct: false, error_type: 'other', error_span: '' };
    },
  });
  llm.health = async () => llmHealthy;
  llm.cachedHealth = () => llmHealthy;
  const app = createApp({ pool, llm, config: { tz: 'Asia/Hong_Kong', llm: { generationTimeoutMs: TIMEOUT_MS } } });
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
  generate = () => ({ items: FILL.slice(0, 6) });
  blindWrong = new Set();
  blindReply = null;
  llm.log.length = 0;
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

const count = async (table) => (await pool.query(`select count(*)::int as n from ${table}`)).rows[0].n;
const practice = (body = {}) => call('POST', `/api/lessons/${SLUG}/practice`, body);
const callsTo = (system) => llm.log.filter((c) => c.messages[0].content === system);

describe('defaultPracticeType', () => {
  const ex = (type, level, position, best, total) => ({ type, level, position, best, total });

  test('the type with the lowest best/total over its attempted exercises', () => {
    assert.equal(defaultPracticeType([
      ex('fill', 1, 1, 10, 10), ex('choice', 1, 2, 3, 6), ex('conjugate', 2, 3, 5, 6), ex('transform', 2, 4, null, 6),
      ex('conjugate', 2, 5, 1, 6),
    ]), 'conjugate');
    assert.equal(defaultPracticeType([ex('fill', 1, 1, 9, 10), ex('choice', 1, 2, 3, 6), ex('translate', 3, 3, null, 6)]), 'choice');
  });

  test('ties go to the higher level, then the later position', () => {
    assert.equal(defaultPracticeType([ex('transform', 2, 2, 3, 6), ex('fill', 1, 1, 5, 10)]), 'transform');
    assert.equal(defaultPracticeType([ex('fill', 1, 1, 5, 10), ex('choice', 1, 2, 3, 6), ex('translate', 3, 3, 6, 6)]), 'choice');
  });

  test('with nothing attempted, the last exercise\'s type', () => {
    assert.equal(defaultPracticeType([ex('translate', 3, 5, null, 6), ex('fill', 1, 1, null, 10), ex('choice', 1, 2, null, 6)]),
      'translate');
    assert.equal(defaultPracticeType([]), null);
  });

  test('GET /api/lessons/:slug returns its pick as practiceType', async () => {
    assert.equal((await call('GET', `/api/lessons/${SLUG}`)).body.practiceType, 'translate');
    const { rows: exercises } = await pool.query(
      'select id from exercises where lesson_slug = $1 and position in (1, 2) order by position', [SLUG],
    );
    for (const [i, { id }] of exercises.entries()) {
      const { rows: items } = await pool.query('select id, fr from items where exercise_id = $1 order by id', [id]);
      const answers = items.map((it) => ({ itemId: it.id, answer: it.fr }));
      if (i === 1) answers[0].answer = 'es';
      assert.equal((await call('POST', `/api/exercises/${id}/check`, { answers })).status, 200);
    }
    assert.equal((await call('GET', `/api/lessons/${SLUG}`)).body.practiceType, 'choice');
  });
});

describe('POST /api/lessons/:slug/practice', () => {
  test('drops a malformed item and one the blind answer gets wrong', async () => {
    const items = FILL.slice(0, 6);
    items[1] = { ...items[1], prompt: 'Tu es malade ? (être)' };
    generate = () => ({ items });
    blindWrong = new Set([FILL[2].prompt]);
    const { status, body } = await practice({ type: 'fill' });
    assert.equal(status, 200);
    assert.equal(body.type, 'fill');
    assert.equal(body.instruction, 'Complete each sentence with être.');
    assert.deepEqual(body.items, [FILL[0], FILL[3], FILL[4], FILL[5]]);
    const [blind] = callsTo(BLIND_PROMPT);
    assert.equal(JSON.parse(blind.messages[1].content).items.length, 5);
  });

  test('keeps the first 6 and drops copies of the lesson\'s prompts', async () => {
    const copy = fillItem('Je ___ étudiant. (être)', 'suis', 'I am a student.');
    generate = () => ({ items: [copy, ...FILL] });
    const { status, body } = await practice({ type: 'fill' });
    assert.equal(status, 200);
    assert.deepEqual(body.items.map((i) => i.prompt), FILL.slice(0, 6).map((i) => i.prompt));
  });

  test('fewer than 4 survivors is 422 with the exact copy', async () => {
    blindWrong = new Set(FILL.slice(0, 3).map((i) => i.prompt));
    const { status, body } = await practice({ type: 'fill' });
    assert.deepEqual([status, body], [422, { error: NOT_GOOD }]);
  });

  test('an unparseable generation reply is 422', async () => {
    generate = () => 'Sorry, I cannot do that.';
    const { status, body } = await practice({ type: 'fill' });
    assert.deepEqual([status, body], [422, { error: NOT_GOOD }]);
    assert.equal(callsTo(BLIND_PROMPT).length, 0);
  });

  test('an unparseable blind reply drops every item: 422', async () => {
    blindReply = () => 'I think the answers are suis, es, sommes.';
    const { status, body } = await practice({ type: 'fill' });
    assert.deepEqual([status, body], [422, { error: NOT_GOOD }]);
    assert.equal(callsTo(BLIND_PROMPT).length, 1);
  });

  test('a blind reply with fewer answers than items drops the unanswered ones', async () => {
    blindReply = (items, key) => ({ answers: items.slice(0, 4).map((i) => key.get(i.prompt)) });
    const kept = await practice({ type: 'fill' });
    assert.equal(kept.status, 200);
    assert.deepEqual(kept.body.items, FILL.slice(0, 4));

    blindReply = (items, key) => ({ answers: items.slice(0, 3).map((i) => key.get(i.prompt)) });
    const { status, body } = await practice({ type: 'fill' });
    assert.deepEqual([status, body], [422, { error: NOT_GOOD }]);
  });

  test('tutor offline is 503', async () => {
    llmHealthy = false;
    const { status, body } = await practice({ type: 'fill' });
    assert.deepEqual([status, body], [503, { error: 'LLM offline' }]);
  });

  test('the generation prompt has the lesson and two curated items; the blind answer has no answers or notes', async () => {
    const choice = [
      { prompt: 'Nous ___ à Paris.', answer: ['sommes'], note: 'With nous, être is sommes.', options: ['sommes', 'sont'], en: 'We are in Paris.' },
      { prompt: 'Tu ___ là ?', answer: ['es'], note: 'With tu, être is es.', options: ['es', 'est'], en: 'Are you there?' },
      { prompt: 'Ils ___ ici.', answer: ['sont'], note: 'With ils, être is sont.', options: ['sont', 'sommes'], en: 'They are here.' },
      { prompt: 'Je ___ ici.', answer: ['suis'], note: 'With je, être is suis.', options: ['suis', 'es'], en: 'I am here.' },
    ];
    generate = () => ({ items: choice });
    const { status, body } = await practice({ type: 'choice' });
    assert.equal(status, 200);
    assert.equal(body.items.length, 4);

    const [gen] = callsTo(GENERATE_PROMPT);
    assert.deepEqual([gen.opts.temperature, gen.opts.timeoutMs], [0.7, TIMEOUT_MS]);
    const { rows: [{ body_md: bodyMd }] } = await pool.query('select body_md from lessons where slug = $1', [SLUG]);
    const user = gen.messages[1].content;
    assert.ok(user.includes(bodyMd));
    assert.ok(user.includes('Choose the right form of être.'));
    assert.ok(user.includes(JSON.stringify([
      { prompt: 'Je ___ content.', answer: ['suis'], note: 'With je, être is suis.', options: ['suis', 'es', 'est'], en: 'I am happy.' },
      { prompt: 'Vous ___ prêts ?', answer: ['êtes'], note: 'With vous, être is êtes.', options: ['êtes', 'sommes', 'sont'], en: 'Are you ready?' },
    ])));
    assert.ok(!user.includes('Nous ___ en classe.'), 'only two model items');

    const [blind] = callsTo(BLIND_PROMPT);
    assert.deepEqual([blind.opts.temperature, blind.opts.timeoutMs], [0, TIMEOUT_MS]);
    const sent = blind.messages[1].content;
    assert.doesNotMatch(sent, /"answer"|"note"/);
    assert.ok(choice.every((i) => !sent.includes(i.note)));
    assert.deepEqual(JSON.parse(sent).items[0], { prompt: choice[0].prompt, options: choice[0].options });
  });

  test('without a type it uses practiceType; unknown slug 404, bad type 400', async () => {
    const { status, body } = await practice({});
    assert.equal(status, 200);
    assert.equal(body.type, 'translate');
    assert.equal(body.instruction, 'Translate into French.');
    assert.ok(body.items.every((i) => i.en === null && i.options === null));

    llm.log.length = 0;
    const fix = await practice({ type: 'fix' });
    assert.equal(fix.status, 200);
    assert.equal(fix.body.instruction, 'Spot and fix the mistake', 'a type the lesson lacks takes its label');
    assert.ok(callsTo(GENERATE_PROMPT)[0].messages[1].content.endsWith('Model items: []'));

    assert.equal((await call('POST', '/api/lessons/no-such-lesson/practice', {})).status, 404);
    for (const type of ['nope', 3, '']) assert.equal((await practice({ type })).status, 400, String(type));
  });
});

describe('POST /api/practice/check', () => {
  const item = (prompt, answer, given) => ({ prompt, options: null, answer: [answer], note: `Use ${answer}.`, given });
  const valid = () => ({
    type: 'fill',
    instruction: 'Complete each sentence with être.',
    items: [item('Je ___ ici. (être)', 'suis', 'suis'), item('Tu ___ ici. (être)', 'es', 'est'), item('Il ___ ici. (être)', 'est', '')],
  });

  test('marks each item and writes nothing', async () => {
    const before = [await count('exercise_attempts'), await count('review_log'), await count('cards')];
    const { status, body } = await call('POST', '/api/practice/check', valid());
    assert.equal(status, 200);
    assert.deepEqual(body.results.map((r) => ({ ...r, diff: undefined })), [
      { verdict: 'correct', expected: 'suis', accepted: ['suis'], diff: undefined, errorType: null, note: 'Use suis.' },
      { verdict: 'wrong', expected: 'es', accepted: ['es'], diff: undefined, errorType: null, note: 'Use es.' },
      { verdict: 'wrong', expected: 'est', accepted: ['est'], diff: undefined, errorType: null, note: 'Use est.' },
    ]);
    assert.deepEqual([await count('exercise_attempts'), await count('review_log'), await count('cards')], before);
  });

  test('rejects malformed bodies', async () => {
    const withItem = (patch) => {
      const body = valid();
      body.items[0] = { ...body.items[0], ...patch };
      return body;
    };
    const bad = [
      { ...valid(), type: 'nope' },
      { ...valid(), instruction: 3 },
      { ...valid(), items: 'x' },
      { ...valid(), items: [] },
      { ...valid(), items: Array(11).fill(valid().items[0]) },
      { ...valid(), items: [null] },
      withItem({ prompt: 3 }),
      withItem({ answer: 'suis' }),
      withItem({ note: 3 }),
      withItem({ given: 3 }),
      withItem({ options: 'suis' }),
      withItem({ prompt: 'Je suis ici.' }),
    ];
    for (const body of bad) {
      const res = await call('POST', '/api/practice/check', body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(typeof res.body.error, 'string');
    }
  });

  test('a given answer longer than MAX_TEXT is 400', async () => {
    const body = valid();
    body.items[0].given = 'a'.repeat(MAX_TEXT + 1);
    assert.equal((await call('POST', '/api/practice/check', body)).status, 400);
  });
});
