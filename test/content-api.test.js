import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getTestPool } from './helpers/db.js';
import { fakeLlm } from './helpers/fake-llm.js';
import { applySeed, loadSeed } from '../server/seed.js';
import { createApp } from '../server/app.js';
import { segment, wordKey } from '../server/routes/reading.js';

const SEED = fileURLToPath(new URL('./fixtures/seed/', import.meta.url));

const SCENARIOS = [
  { id: 'cafe', level: 'A1', title: 'Café', setup_en: 'At a café.', bot_role_fr: 'serveur' },
  { id: 'doctor', level: 'A2', title: 'Doctor', setup_en: 'At the doctor.', bot_role_fr: 'médecin' },
];

let pool;
let server;
let base;
let llm;
let llmHealthy = false;
let scenarioDir;

before(async () => {
  pool = await getTestPool();
  await applySeed(pool, await loadSeed(SEED));
  scenarioDir = await mkdtemp(path.join(tmpdir(), 'french-app-scenarios-'));
  await writeFile(path.join(scenarioDir, 'scenarios.json'), JSON.stringify(SCENARIOS));
  llm = fakeLlm({ reply: { en: ['dog'] } });
  llm.health = async () => llmHealthy;
  const app = createApp({ pool, llm, config: { tz: 'Asia/Hong_Kong', seedDir: scenarioDir } });
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
  await rm(scenarioDir, { recursive: true, force: true });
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

async function insertReading(title, bodyFr) {
  const { rows: [r] } = await pool.query(
    `insert into readings (cefr_level, title, body_fr, body_en) values ('A1', $1, $2, 'English') returning id`,
    [title, bodyFr],
  );
  return r.id;
}

describe('lessons', () => {
  test('GET /api/lessons lists lessons with a seen flag', async () => {
    const { status, body } = await call('GET', '/api/lessons');
    assert.equal(status, 200);
    assert.deepEqual(body.map((l) => [l.slug, l.seen]), [['a1-01-etre', false]]);
    assert.equal(body[0].level, 'A1');
    assert.equal(typeof body[0].title, 'string');
  });

  test('GET /api/lessons/a1-01-etre returns the lesson with ≥ 10 drills', async () => {
    const { status, body } = await call('GET', '/api/lessons/a1-01-etre');
    assert.equal(status, 200);
    assert.equal(body.slug, 'a1-01-etre');
    assert.equal(body.level, 'A1');
    assert.equal(typeof body.title, 'string');
    assert.ok(body.bodyMd.length > 0);
    // Until the route returns exercises, drills holds the items of every exercise.
    assert.ok(body.drills.every((drill) => drill.prompt && drill.answers.length >= 1));
    const fills = body.drills.filter((drill) => drill.prompt.includes('___'));
    assert.ok(fills.length >= 10);
    for (const drill of fills) assert.equal(typeof drill.en, 'string');
  });

  test('an unknown lesson is 404', async () => {
    assert.equal((await call('GET', '/api/lessons/nope')).status, 404);
  });
});

describe('POST /api/pairs/log', () => {
  test('a correct choice returns {correct:true} and logs a pair_log row', async () => {
    const { rows: [pair] } = await pool.query('select id from minimal_pairs limit 1');
    const { status, body } = await call('POST', '/api/pairs/log', { pairId: pair.id, played: 'tu', chosen: 'tu', voice: 'Denise' });
    assert.equal(status, 200);
    assert.deepEqual(body, { correct: true });
    const { rows } = await pool.query('select played, chosen, correct, voice from pair_log where pair_id = $1', [pair.id]);
    assert.deepEqual(rows, [{ played: 'tu', chosen: 'tu', correct: true, voice: 'Denise' }]);

    const wrong = await call('POST', '/api/pairs/log', { pairId: pair.id, played: 'tu', chosen: 'tout' });
    assert.deepEqual(wrong.body, { correct: false });
  });

  test('validates the body and the pair', async () => {
    const { rows: [pair] } = await pool.query('select id from minimal_pairs limit 1');
    assert.equal((await call('POST', '/api/pairs/log', {})).status, 400);
    assert.equal((await call('POST', '/api/pairs/log', { pairId: pair.id, played: 'tu', chosen: '' })).status, 400);
    assert.equal((await call('POST', '/api/pairs/log', { pairId: pair.id, played: 'chat', chosen: 'tu' })).status, 400);
    assert.equal((await call('POST', '/api/pairs/log', { pairId: 999999, played: 'tu', chosen: 'tu' })).status, 404);
  });
});

describe('readings', () => {
  test('segment covers the text with surface runs and keeps elisions apart', () => {
    const text = "Bonjour ! L'école, c'est aujourd'hui… Qu’il vienne.";
    const runs = segment(text);
    assert.equal(runs.map((r) => r.text).join(''), text);
    assert.deepEqual(runs.filter((r) => r.isWord).map((r) => r.text),
      ['Bonjour', "L'", 'école', "c'", 'est', "aujourd'hui", 'Qu’', 'il', 'vienne']);
    assert.deepEqual(runs.filter((r) => !r.isWord).map((r) => r.text), [' ! ', ', ', ' ', '… ', ' ', '.']);
    assert.equal(wordKey('Qu’'), "qu'");
  });

  test('marks Bonjour known once it has cards, keeping the surface text', async () => {
    const bodyFr = 'Bonjour, madame Martin !';
    const id = await insertReading('Salut', bodyFr);
    const before = await call('GET', `/api/readings/${id}`);
    assert.equal(before.status, 200);
    assert.equal(before.body.title, 'Salut');
    assert.equal(before.body.bodyFr, bodyFr);
    assert.equal(before.body.words.map((w) => w.text).join(''), bodyFr);
    const bonjour = before.body.words.find((w) => w.text === 'Bonjour');
    assert.equal(bonjour.known, false);

    const { rows: [item] } = await pool.query(`select id from items where fr = 'bonjour'`);
    await pool.query(`insert into cards (item_id, direction) values ($1, 'recog')`, [item.id]);

    const { body } = await call('GET', `/api/readings/${id}`);
    assert.equal(body.words.map((w) => w.text).join(''), bodyFr);
    assert.deepEqual(body.words, [
      { text: 'Bonjour', isWord: true, known: true, itemId: item.id },
      { text: ', ', isWord: false, known: false, itemId: null },
      { text: 'madame', isWord: true, known: false, itemId: body.words[2].itemId },
      { text: ' ', isWord: false, known: false, itemId: null },
      { text: 'Martin', isWord: true, known: false, itemId: null },
      { text: ' !', isWord: false, known: false, itemId: null },
    ]);
    assert.equal(typeof body.words[2].itemId, 'number');
  });

  test('grammar drill answers are not reading words', async () => {
    const { rows: [drill] } = await pool.query(
      `insert into items (kind, fr, en, prompt, cefr_level, source)
       values ('grammar_drill', 'dort', '{"He sleeps."}', 'Il ___.', 'A1', 'curated') returning id`,
    );
    await pool.query(`insert into cards (item_id, direction) values ($1, 'drill')`, [drill.id]);
    const id = await insertReading('Il dort', 'Il dort.');
    const { body } = await call('GET', `/api/readings/${id}`);
    assert.deepEqual(body.words.find((w) => w.text === 'dort'), { text: 'dort', isWord: true, known: false, itemId: null });

    const added = await call('POST', `/api/readings/${id}/add-word`, { text: 'dort' });
    assert.equal(added.status, 201);
    assert.notEqual(added.body.itemId, drill.id);
  });

  test('a word that appears anywhere in the seed text is known, without an item', async () => {
    // The fixture's être item has the example "Je suis content d'être ici."
    const app = createApp({ pool, llm, config: { tz: 'Asia/Hong_Kong', seedDir: SEED } });
    const seeded = app.listen(0);
    await new Promise((resolve) => seeded.once('listening', resolve));
    try {
      const id = await insertReading('Ici', 'Je suis ici, xylophone.');
      const res = await fetch(`http://127.0.0.1:${seeded.address().port}/api/readings/${id}`);
      const words = Object.fromEntries((await res.json()).words.filter((w) => w.isWord).map((w) => [w.text, w]));
      assert.deepEqual(words.suis, { text: 'suis', isWord: true, known: true, itemId: null });
      assert.deepEqual(words.xylophone, { text: 'xylophone', isWord: true, known: false, itemId: null });
    } finally {
      await new Promise((resolve) => seeded.close(resolve));
    }
  });

  test('an unknown reading is 404', async () => {
    assert.equal((await call('GET', '/api/readings/999999')).status, 404);
    assert.equal((await call('GET', '/api/readings/abc')).status, 400);
  });

  test('POST /api/readings/:id/read sets read_at', async () => {
    const id = await insertReading('Lu', 'Merci.');
    const { status, body } = await call('POST', `/api/readings/${id}/read`);
    assert.equal(status, 200);
    assert.ok(!Number.isNaN(Date.parse(body.readAt)));
    const { rows: [r] } = await pool.query('select read_at from readings where id = $1', [id]);
    assert.ok(r.read_at);
    assert.equal((await call('POST', '/api/readings/999999/read')).status, 404);
  });

  test('add-word with the LLM offline creates a user item with no gloss', async () => {
    llmHealthy = false;
    const id = await insertReading('Le chat', 'Le chat dort.');
    const { status, body } = await call('POST', `/api/readings/${id}/add-word`, { text: 'Chat' });
    assert.equal(status, 201);
    assert.equal(body.fr, 'chat');
    assert.deepEqual(body.en, []);
    assert.equal(body.source, 'user');
    assert.equal(body.level, 'A1');

    const again = await call('POST', `/api/readings/${id}/add-word`, { text: 'chat' });
    assert.equal(again.status, 200);
    assert.equal(again.body.itemId, body.itemId);
    const { rows } = await pool.query(`select count(*)::int as n from items where fr = 'chat'`);
    assert.equal(rows[0].n, 1);
  });

  test('add-word with the LLM online takes the gloss from the LLM', async () => {
    llmHealthy = true;
    try {
      const id = await insertReading('Le chien', 'Le chien court.');
      const calls = llm.calls;
      const { status, body } = await call('POST', `/api/readings/${id}/add-word`, { text: 'chien' });
      assert.equal(status, 201);
      assert.deepEqual(body.en, ['dog']);
      assert.equal(llm.calls, calls + 1);
      assert.ok(llm.log.at(-1).opts.temperature <= 0.5);
    } finally {
      llmHealthy = false;
    }
  });

  test('add-word validates the text and the reading', async () => {
    const id = await insertReading('Vide', 'Rien.');
    assert.equal((await call('POST', `/api/readings/${id}/add-word`, { text: '  ' })).status, 400);
    assert.equal((await call('POST', `/api/readings/${id}/add-word`, {})).status, 400);
    assert.equal((await call('POST', '/api/readings/999999/add-word', { text: 'rien' })).status, 404);
  });

  test('PUT /api/items/:id sets the gloss of a user item', async () => {
    const id = await insertReading('Oiseau', "L'oiseau chante.");
    const { body: item } = await call('POST', `/api/readings/${id}/add-word`, { text: 'oiseau' });
    assert.equal((await call('PUT', `/api/items/${item.itemId}`, { en: [] })).status, 400);
    assert.equal((await call('PUT', `/api/items/${item.itemId}`, { en: [''] })).status, 400);
    assert.equal((await call('PUT', `/api/items/${item.itemId}`, {})).status, 400);
    assert.equal((await call('PUT', '/api/items/999999', { en: ['bird'] })).status, 404);

    const { status, body } = await call('PUT', `/api/items/${item.itemId}`, { en: [' bird '] });
    assert.equal(status, 200);
    assert.deepEqual(body.en, ['bird']);
    const { rows: [row] } = await pool.query('select en from items where id = $1', [item.itemId]);
    assert.deepEqual(row.en, ['bird']);

    const { rows: [curated] } = await pool.query(`select id from items where source = 'curated' limit 1`);
    assert.equal((await call('PUT', `/api/items/${curated.id}`, { en: ['x'] })).status, 400);
  });
});

describe('GET /api/items/unglossed', () => {
  async function addItem(fr, en, source, level = 'A2') {
    const { rows: [{ id }] } = await pool.query(
      `insert into items (kind, fr, en, cefr_level, source) values ('word', $1, $2, $3, $4) returning id`,
      [fr, en, level, source],
    );
    return id;
  }

  test('lists only user items without a meaning', async () => {
    const bare = await addItem('grenouille', [], 'user');
    const glossed = await addItem('crapaud', ['toad'], 'user');
    const imported = await addItem('salamandre', [], 'lexique', 'B1');
    const curated = await addItem('triton', [], 'curated');

    const { status, body } = await call('GET', '/api/items/unglossed');
    assert.equal(status, 200);
    const ids = body.map((i) => i.id);
    assert.ok(ids.includes(bare));
    for (const id of [glossed, imported, curated]) assert.ok(!ids.includes(id), `item ${id} should be excluded`);
    assert.deepEqual(body.find((i) => i.id === bare), { id: bare, fr: 'grenouille', cefrLevel: 'A2', source: 'user' });

    const { rows } = await pool.query(
      'select id from items where id = any($1::int[]) and (source <> $2 or cardinality(en) > 0)',
      [ids, 'user'],
    );
    assert.deepEqual(rows, []);
  });

  test('a saved meaning takes the item off the list', async () => {
    const id = await addItem('libellule', [], 'user');
    assert.ok((await call('GET', '/api/items/unglossed')).body.some((i) => i.id === id));
    assert.equal((await call('PUT', `/api/items/${id}`, { en: ['dragonfly'] })).status, 200);
    assert.ok(!(await call('GET', '/api/items/unglossed')).body.some((i) => i.id === id));
  });
});

describe('feedback', () => {
  test('empty text is 400', async () => {
    const { status, body } = await call('POST', '/api/feedback', { screen: '#/session', context: {}, text: '   ' });
    assert.equal(status, 400);
    assert.equal(typeof body.error, 'string');
    assert.equal((await call('POST', '/api/feedback', { context: {}, text: 'hi' })).status, 400);
    assert.equal((await call('POST', '/api/feedback', { screen: '#/', context: [], text: 'hi' })).status, 400);
  });

  test('a note is stored and listed', async () => {
    const { status, body } = await call('POST', '/api/feedback', { screen: '#/session', context: { cardId: 3 }, text: 'Too fast' });
    assert.equal(status, 201);
    assert.equal(body.text, 'Too fast');
    await call('POST', '/api/feedback', { screen: '#/', text: 'Nice' });
    const list = await call('GET', '/api/feedback');
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.map((n) => [n.screen, n.text, n.context]), [
      ['#/session', 'Too fast', { cardId: 3 }],
      ['#/', 'Nice', {}],
    ]);
  });
});

describe('GET /api/scenarios', () => {
  test('lists scenarios up to the current level', async () => {
    await pool.query('delete from levels_state');
    assert.deepEqual((await call('GET', '/api/scenarios')).body.map((s) => s.id), ['cafe']);

    await pool.query(`insert into levels_state (cefr_level, completed_at) values ('A1', now())`);
    const { status, body } = await call('GET', '/api/scenarios');
    assert.equal(status, 200);
    assert.deepEqual(body.map((s) => s.id), ['cafe', 'doctor']);
    assert.equal(body[1].bot_role_fr, 'médecin');
    await pool.query('delete from levels_state');
  });
});
