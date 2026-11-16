import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { getTestPool } from './helpers/db.js';
import { fakeLlm } from './helpers/fake-llm.js';
import { createApp } from '../server/app.js';
import { introduceItems } from '../server/session.js';

const SEED = fileURLToPath(new URL('./fixtures/seed/', import.meta.url));
const TZ = 'Asia/Hong_Kong';
const NOV_11 = new Date('2026-11-11T01:00:00Z');

let pool;
let server;
let base;

before(async () => {
  pool = await getTestPool();
  const app = createApp({ pool, llm: fakeLlm(), config: { tz: TZ, seedDir: SEED } });
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

beforeEach(async () => {
  await pool.query('truncate readings, items restart identity cascade');
  await pool.query(`update settings set value = '12' where key = 'new_per_day'`);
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

let titles = 0;
async function addReading(bodyFr, sentencesEn = {}) {
  const title = `Texte ${++titles}`;
  const { rows: [r] } = await pool.query(
    `insert into readings (source, source_id, cefr_level, title, body_fr, sentences_en)
     values ('storybooks', $1, 'A1', $1, $2, $3) returning id`,
    [title, bodyFr, sentencesEn],
  );
  return r.id;
}

async function addLookup(readingId, { sentenceIndex = 0, sentenceFr, text, lemma = null, meaningEn = null, dictionaryEn = [] }) {
  const { rows: [r] } = await pool.query(
    `insert into reading_lookups (reading_id, sentence_index, sentence_fr, text, lemma, meaning_en, dictionary_en)
     values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [readingId, sentenceIndex, sentenceFr, text, lemma, meaningEn, dictionaryEn],
  );
  return r.id;
}

async function addItem(fr, { level = 'A1', unit = 1, freqRank = null, source = 'curated', exampleFr = null, en = [fr] } = {}) {
  const { rows: [r] } = await pool.query(
    `insert into items (kind, fr, en, cefr_level, unit, freq_rank, source, example_fr)
     values ('word', $1, $2, $3, $4, $5, $6, $7) returning *`,
    [fr, en, level, unit, freqRank, source, exampleFr],
  );
  return r;
}

const item = async (id) => (await pool.query('select * from items where id = $1', [id])).rows[0];
const itemCount = async () => (await pool.query('select count(*)::int as n from items')).rows[0].n;
const lookupRow = async (id) => (await pool.query('select * from reading_lookups where id = $1', [id])).rows[0];
const recap = (id) => call('GET', `/api/readings/${id}/recap`);
const add = (id, lookupIds) => call('POST', `/api/readings/${id}/recap/add`, { lookupIds });

test('adds the base word with the sentence as example and the met-as note', async () => {
  const id = await addReading("Demain, j'irai au marché. Il fait beau.", { 0: 'Tomorrow I will go to the market.' });
  const sentence = "Demain, j'irai au marché.";
  const irai = await addLookup(id, {
    text: 'irai', lemma: 'aller', meaningEn: 'will go', dictionaryEn: ['to go', 'Will go'], sentenceFr: sentence,
  });
  const phrase = await addLookup(id, {
    text: 'au marché', lemma: 'à le marché', meaningEn: 'to the market', sentenceFr: sentence,
  });
  const across = await addLookup(id, {
    text: 'marché. Il fait', meaningEn: 'market. It is', sentenceFr: "Demain, j'irai au marché. Il fait beau.",
  });

  const res = await add(id, [irai, phrase, across]);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { added: 3, queued: 0, withoutMeaning: 0, alreadyCarded: 0, newPerDay: 12 });

  const aller = await item((await lookupRow(irai)).added_item_id);
  assert.deepEqual(
    [aller.fr, aller.kind, aller.en, aller.cefr_level, aller.source, aller.example_fr, aller.example_en, aller.tags],
    ['aller', 'word', ['will go', 'to go'], 'A1', 'user', sentence, 'Tomorrow I will go to the market.',
      ['reading', 'met as irai']],
  );
  assert.ok(aller.queued_at instanceof Date);

  const market = await item((await lookupRow(phrase)).added_item_id);
  assert.deepEqual([market.fr, market.kind, market.en, market.tags], ['au marché', 'phrase', ['to the market'], ['reading']]);

  const spanning = await item((await lookupRow(across)).added_item_id);
  assert.deepEqual([spanning.fr, spanning.example_fr, spanning.example_en],
    ['marché. il fait', "Demain, j'irai au marché. Il fait beau.", null], 'sentence 1 has no English');

  const { body } = await recap(id);
  assert.deepEqual(body.lookups[0], {
    id: irai, text: 'irai', sentenceFr: sentence, meaningEn: 'will go', noteEn: null, lemma: 'aller',
    recapResult: null, added: true, alreadyCarded: false, preselected: false,
  });
});

test('a course word without cards is queued, not duplicated, and introduceItems picks it first', async () => {
  await addItem('bonjour', { freqRank: 1 });
  await addItem('grenouille', { level: 'B1', source: 'user' });
  const aller = await addItem('aller', { unit: 5, freqRank: 50 });
  const manger = await addItem('manger', { unit: 6, exampleFr: 'Je mange une pomme.' });
  const id = await addReading("J'irai manger. Il fait beau.", { 0: 'I will go and eat.' });
  const irai = await addLookup(id, { text: 'irai', lemma: 'aller', meaningEn: 'will go', sentenceFr: "J'irai manger." });
  const mange = await addLookup(id, { text: 'manger', meaningEn: 'to eat', sentenceFr: "J'irai manger." });
  const before = await itemCount();

  const res = await add(id, [irai, mange]);
  assert.deepEqual(res.body, { added: 0, queued: 2, withoutMeaning: 0, alreadyCarded: 0, newPerDay: 12 });
  assert.equal(await itemCount(), before, 'no new item');

  const queued = await item(aller.id);
  assert.ok(queued.queued_at instanceof Date);
  assert.deepEqual([queued.example_fr, queued.example_en, queued.source], ["J'irai manger.", 'I will go and eat.', 'curated']);
  assert.equal((await lookupRow(irai)).added_item_id, aller.id);
  const kept = await item(manger.id);
  assert.deepEqual([kept.example_fr, kept.example_en], ['Je mange une pomme.', null],
    'an existing example is kept, without English from another sentence');
  assert.ok(kept.queued_at instanceof Date);

  const introduced = await introduceItems(pool, NOV_11, TZ);
  assert.deepEqual(introduced.slice(0, 4).map((i) => i.fr), ['aller', 'manger', 'grenouille', 'bonjour']);
});

test('a look-up from a French question takes the question’s English as its example, and comes after the text’s', async () => {
  const lieu = await addItem('lieu', { unit: 3 });
  const id = await addReading('Le chat dort. Il rêve.', { 0: 'The cat sleeps.', 1: 'He dreams.' });
  await pool.query(
    `insert into reading_questions (reading_id, position, question_en, options_en, question_fr, options_fr, answer,
                                    evidence_sentence)
     values ($1, 1, 'In what place is the cat sleeping?', '{a,b,c,d}', 'En quel lieu dort le chat ?',
             '{Ici,Là,Dehors,Dedans}', 0, 0)`,
    [id],
  );
  const question = 'En quel lieu dort le chat ?';
  const quel = await addLookup(id, { sentenceIndex: -2, sentenceFr: question, text: 'quel', meaningEn: 'which', lemma: 'quel' });
  const lieuLookup = await addLookup(id, { sentenceIndex: -2, sentenceFr: question, text: 'lieu', meaningEn: 'place' });
  const dort = await addLookup(id, { sentenceIndex: 1, sentenceFr: 'Il rêve.', text: 'rêve', meaningEn: 'dreams' });

  const { body } = await recap(id);
  assert.deepEqual(body.lookups.map((l) => l.id), [dort, quel, lieuLookup], 'question look-ups come last');

  const res = await add(id, [quel, lieuLookup]);
  assert.deepEqual(res.body, { added: 1, queued: 1, withoutMeaning: 0, alreadyCarded: 0, newPerDay: 12 });
  const created = await item((await lookupRow(quel)).added_item_id);
  assert.deepEqual([created.fr, created.example_fr, created.example_en],
    ['quel', question, 'In what place is the cat sleeping?']);
  const queued = await item(lieu.id);
  assert.deepEqual([queued.example_fr, queued.example_en], [question, 'In what place is the cat sleeping?']);
});

test('a word already carded is reported, not changed', async () => {
  const chat = await addItem('chat', { exampleFr: null });
  await pool.query(`insert into cards (item_id, direction) values ($1, 'recog'), ($1, 'prod')`, [chat.id]);
  const id = await addReading('Le chat dort.', { 0: 'The cat sleeps.' });
  const lookupId = await addLookup(id, { text: 'chat', meaningEn: 'cat', sentenceFr: 'Le chat dort.' });

  const { body: before } = await recap(id);
  assert.deepEqual([before.lookups[0].alreadyCarded, before.lookups[0].preselected], [true, false]);

  const res = await add(id, [lookupId]);
  assert.deepEqual(res.body, { added: 0, queued: 0, withoutMeaning: 0, alreadyCarded: 1, newPerDay: 12 });
  assert.deepEqual(await item(chat.id), chat);
  assert.equal(await itemCount(), 1);
});

test('adding twice (double click) creates one item and counts it once', async () => {
  const id = await addReading('Le chat mange la pomme.');
  const mange = await addLookup(id, { text: 'mange', lemma: 'manger', meaningEn: 'eats', sentenceFr: 'Le chat mange la pomme.' });
  const pomme = await addLookup(id, { text: 'pomme', meaningEn: 'apple', sentenceFr: 'Le chat mange la pomme.' });

  // Inserts into items wait until both requests are inside their transactions.
  const blocker = await pool.connect();
  let results;
  try {
    await blocker.query('begin');
    await blocker.query('lock table items in exclusive mode');
    const both = Promise.all([add(id, [mange, pomme]), add(id, [pomme, mange])]);
    for (let waited = 0; waited < 100; waited++) {
      const { rows: [{ n }] } = await pool.query(
        `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
      );
      if (n === 2) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await blocker.query('commit');
    results = await both;
  } finally {
    blocker.release();
  }
  assert.deepEqual(results.map((r) => r.status), [200, 200]);
  assert.equal(results.reduce((n, r) => n + r.body.added + r.body.queued, 0), 2);
  assert.equal(await itemCount(), 2);

  const again = await add(id, [mange, pomme]);
  assert.deepEqual(again.body, { added: 0, queued: 0, withoutMeaning: 0, alreadyCarded: 0, newPerDay: 12 });
  assert.equal(await itemCount(), 2);
});

test('a look-up without meaning is added with empty en and shows in GET /api/items/unglossed', async () => {
  const id = await addReading('Le chat mange la pomme.');
  const pomme = await addLookup(id, { text: 'pomme', sentenceFr: 'Le chat mange la pomme.' });

  const res = await add(id, [pomme]);
  assert.deepEqual(res.body, { added: 1, queued: 0, withoutMeaning: 1, alreadyCarded: 0, newPerDay: 12 });
  const created = await item((await lookupRow(pomme)).added_item_id);
  assert.deepEqual([created.fr, created.en, created.source], ['pomme', [], 'user']);

  const unglossed = await call('GET', '/api/items/unglossed');
  assert.deepEqual(unglossed.body, [{ id: created.id, fr: 'pomme', cefrLevel: 'A1', source: 'user' }]);
});

test('a queued course word without a meaning takes the look-up’s, and is then introduced', async () => {
  const pomme = await addItem('pomme', { source: 'lexique', en: [], freqRank: 900 });
  const id = await addReading('Le chat mange la pomme.');
  const lookupId = await addLookup(id, { text: 'pomme', meaningEn: 'apple', dictionaryEn: ['apple', 'pome'], sentenceFr: 'Le chat mange la pomme.' });

  const res = await add(id, [lookupId]);
  assert.deepEqual(res.body, { added: 0, queued: 1, withoutMeaning: 0, alreadyCarded: 0, newPerDay: 12 });
  const queued = await item(pomme.id);
  assert.deepEqual([queued.en, queued.source], [['apple', 'pome'], 'lexique']);
  assert.ok(queued.queued_at instanceof Date);
  assert.deepEqual((await introduceItems(pool, NOV_11, TZ)).map((i) => i.fr), ['pomme']);
});

test('a queued course word left without a meaning is listed as unglossed and can be given one', async () => {
  const pomme = await addItem('pomme', { source: 'lexique', en: [] });
  const id = await addReading('Le chat mange la pomme.');
  const lookupId = await addLookup(id, { text: 'pomme', sentenceFr: 'Le chat mange la pomme.' });

  const res = await add(id, [lookupId]);
  assert.deepEqual(res.body, { added: 0, queued: 1, withoutMeaning: 1, alreadyCarded: 0, newPerDay: 12 });
  const unglossed = await call('GET', '/api/items/unglossed');
  assert.deepEqual(unglossed.body, [{ id: pomme.id, fr: 'pomme', cefrLevel: 'A1', source: 'lexique' }]);
  assert.deepEqual(await introduceItems(pool, NOV_11, TZ), [], 'no card without a meaning');

  const put = await call('PUT', `/api/items/${pomme.id}`, { en: ['apple'] });
  assert.equal(put.status, 200);
  assert.deepEqual(put.body.en, ['apple']);
  assert.deepEqual((await call('GET', '/api/items/unglossed')).body, []);
  assert.deepEqual((await introduceItems(pool, NOV_11, TZ)).map((i) => i.fr), ['pomme']);

  const curated = await addItem('chat');
  assert.equal((await call('PUT', `/api/items/${curated.id}`, { en: ['cat'] })).status, 400, 'other course items stay read-only');
});

test('new_per_day still caps what introduceItems creates after a large recap', async () => {
  await pool.query(`update settings set value = '3' where key = 'new_per_day'`);
  const words = ['chat', 'chien', 'pomme', 'maison', 'arbre', 'livre'];
  const id = await addReading(`Le ${words.join(' et ')}.`);
  const ids = [];
  for (const text of words) ids.push(await addLookup(id, { text, meaningEn: text, sentenceFr: `Le ${words.join(' et ')}.` }));

  const res = await add(id, ids);
  assert.deepEqual(res.body, { added: 6, queued: 0, withoutMeaning: 0, alreadyCarded: 0, newPerDay: 3 });
  assert.equal((await introduceItems(pool, NOV_11, TZ)).length, 3);
  const { rows: [{ n }] } = await pool.query(`select count(*)::int as n from cards where direction = 'recog'`);
  assert.equal(n, 3);
});

test('recap/result saves knew/didnt and preselected follows it', async () => {
  const id = await addReading('Le chat mange la pomme.');
  const sentenceFr = 'Le chat mange la pomme.';
  const chat = await addLookup(id, { text: 'chat', meaningEn: 'cat', sentenceFr });
  const pomme = await addLookup(id, { text: 'pomme', meaningEn: 'apple', sentenceFr });
  const mange = await addLookup(id, { text: 'mange', meaningEn: 'eats', sentenceFr });
  const result = (lookupId, value) => call('POST', `/api/readings/${id}/recap/result`, { lookupId, result: value });

  assert.deepEqual(await result(chat, 'knew'), { status: 200, body: { ok: true } });
  assert.deepEqual(await result(pomme, 'didnt'), { status: 200, body: { ok: true } });
  assert.equal((await lookupRow(chat)).recap_result, 'knew');

  const { body } = await recap(id);
  assert.deepEqual(body.lookups.map((l) => [l.id, l.recapResult, l.preselected]), [
    [chat, 'knew', false], [pomme, 'didnt', true], [mange, null, true],
  ]);

  assert.equal((await result(chat, 'maybe')).status, 400);
  assert.equal((await result('1', 'knew')).status, 400);
  const other = await addReading('Il pleut.');
  assert.equal((await call('POST', `/api/readings/${other}/recap/result`, { lookupId: chat, result: 'knew' })).status, 404);
  assert.equal((await recap(other + 1)).status, 404);
  assert.equal((await add(id, ['x'])).status, 400);
  assert.equal((await add(id, [chat + 100])).status, 400, 'a look-up of another reading');
  assert.equal((await add(other + 1, [])).status, 404);
});
