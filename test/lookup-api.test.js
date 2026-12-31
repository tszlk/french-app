import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { getTestPool } from './helpers/db.js';
import { fakeLlm } from './helpers/fake-llm.js';
import { createApp } from '../server/app.js';
import { LlmError } from '../server/llm.js';

const SEED = fileURLToPath(new URL('./fixtures/seed/', import.meta.url));

const LOOKUP_PROMPT = 'You explain French to an English-speaking learner. Given a sentence and a word or phrase from it, '
  + 'reply ONLY with JSON {"meaning_en": the meaning of the selection in this sentence (a short English translation), '
  + '"lemma": the base form(s), "pos": part of speech, "gender": "m" | "f" | null, '
  + '"note_en": one short note on usage or grammar, or null, '
  + '"dictionary_en": [1–2 common general meanings of the base word]}.';
const UNUSABLE = { error: 'The tutor sent back something unusable. Try again.' };

const MANGE = {
  meaning_en: 'is eating', lemma: 'manger', pos: 'verb', gender: null, note_en: 'Present tense of manger.',
  dictionary_en: ['to eat', 'to have a meal', 'to consume'],
};

let pool;
let server;
let base;
// The app's LLM forwards to `tutor`, so each test can swap in its own fake.
let tutor;
const llm = {
  health: () => tutor.health(),
  cachedHealth: () => tutor.cachedHealth(),
  activeModel: () => tutor.activeModel(),
  chat: (...args) => tutor.chat(...args),
  chatJson: (...args) => tutor.chatJson(...args),
};

before(async () => {
  pool = await getTestPool();
  const app = createApp({ pool, llm, config: { tz: 'Asia/Hong_Kong', seedDir: SEED } });
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

beforeEach(async () => {
  tutor = fakeLlm({ reply: MANGE });
  await pool.query('truncate readings, items restart identity cascade');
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

async function addQuestion(readingId, { position = 0, questionFr, optionsFr }) {
  const { rows: [q] } = await pool.query(
    `insert into reading_questions (reading_id, position, question_en, options_en, question_fr, options_fr, answer,
                                    evidence_sentence)
     values ($1, $2, 'Question?', '{a,b,c,d}', $3, $4, 0, 0) returning id`,
    [readingId, position, questionFr, optionsFr],
  );
  return q.id;
}

const lookup = (id, sentenceIndex, text) => call('POST', `/api/readings/${id}/lookup`, { sentenceIndex, text });
const lookupInQuestion = (id, questionId, text) => call('POST', `/api/readings/${id}/lookup`, { questionId, text });
const lookups = async (id) => (await pool.query(
  'select * from reading_lookups where reading_id = $1 order by id', [id],
)).rows;

test('a look-up is answered by the tutor, saved, and a repeat tap does not call it again', async () => {
  const id = await addReading('Il fait beau. Le chat mange la pomme.');
  const first = await lookup(id, 1, 'mange');
  assert.equal(first.status, 200);
  const [row] = await lookups(id);
  assert.deepEqual(first.body, {
    id: row.id, text: 'mange', lemma: 'manger', meaningEn: 'is eating', noteEn: 'Present tense of manger.',
    pos: 'verb', gender: null, genderPos: null, dictionary: ['to eat', 'to have a meal'], courseMeanings: null, offline: false,
  });
  assert.equal(tutor.calls, 1);
  const [{ messages, opts }] = tutor.log;
  assert.deepEqual(messages, [
    { role: 'system', content: LOOKUP_PROMPT },
    { role: 'user', content: JSON.stringify({ sentence: 'Le chat mange la pomme.', selection: 'mange' }) },
  ]);
  assert.equal(opts.temperature, 0.2);
  assert.equal(opts.timeoutMs, undefined, 'a look-up keeps the client timeout');
  assert.deepEqual(
    [row.sentence_index, row.sentence_fr, row.text, row.meaning_en, row.dictionary_en],
    [1, 'Le chat mange la pomme.', 'mange', 'is eating', ['to eat', 'to have a meal']],
  );

  const again = await lookup(id, 1, 'mange');
  assert.deepEqual(again, first);
  assert.equal(tutor.calls, 1, 'a repeat tap is answered from the saved look-up');
  assert.equal((await lookups(id)).length, 1);
});

test('selection matching ignores curly vs straight apostrophes and NBSP', async () => {
  const id = await addReading('Il va à l’école. Elle dit\u00a0: « Bonjour\u00a0! »');
  const res = await lookup(id, 0, "l'école");
  assert.equal(res.status, 200);
  assert.equal(res.body.text, "l'école");
  assert.equal((await lookup(id, 0, 'IL VA')).status, 200, 'case is ignored');
  assert.equal((await lookup(id, 1, 'dit : « Bonjour !')).status, 200);
  assert.equal((await lookup(id, 1, 'dit\u202f:\n«\u00a0Bonjour')).status, 200);
});

test('a selection spanning two sentences matches from sentenceIndex and stores both sentences', async () => {
  const id = await addReading('Le chat dort. Il rêve.\n\nPuis il mange.');
  const res = await lookup(id, 0, 'dort.\nIl rêve');
  assert.equal(res.status, 200);
  assert.equal(res.body.text, 'dort. Il rêve');
  const [row] = await lookups(id);
  assert.deepEqual([row.sentence_index, row.sentence_fr], [0, 'Le chat dort. Il rêve.']);
  assert.equal(JSON.parse(tutor.log[0].messages[1].content).sentence, 'Le chat dort. Il rêve.');

  const three = await lookup(id, 0, 'dort. Il rêve. Puis');
  assert.equal(three.status, 200);
  assert.equal((await lookups(id))[1].sentence_fr, 'Le chat dort. Il rêve. Puis il mange.');

  const later = await lookup(id, 0, 'Il rêve. Puis');
  assert.equal(later.status, 400, 'the selection must start in the sentence at sentenceIndex');
});

test('400 for a sentence index out of range, empty or punctuation-only text, more than 25 words, or text not in the sentence', async () => {
  const id = await addReading(`Le chat dort. Mon ${Array(30).fill('chat').join(' ')}.`);
  const words = (n) => Array(n).fill('chat').join(' ');
  assert.equal((await lookup(id, 1, words(25))).status, 200);
  tutor.calls = 0;

  for (const [sentenceIndex, text] of [
    [2, 'chat'], [-1, 'chat'], ['0', 'chat'], [0.5, 'chat'], [undefined, 'chat'],
    [0, ''], [0, '   '], [0, '?!'], [0, 42], [0, undefined],
    [1, words(26)],
    [0, 'pomme'],
  ]) {
    const res = await lookup(id, sentenceIndex, text);
    assert.equal(res.status, 400, JSON.stringify([sentenceIndex, text]));
    assert.equal(typeof res.body.error, 'string');
  }
  assert.match((await lookup(id, 1, words(26))).body.error, /25 words/);
  assert.equal(tutor.calls, 0, 'nothing invalid reaches the tutor');
  assert.equal((await lookups(id)).length, 1);

  assert.equal((await lookup(id + 1, 0, 'chat')).status, 404);
  assert.equal((await call('POST', '/api/readings/abc/lookup', { sentenceIndex: 0, text: 'chat' })).status, 400);
});

test('a look-up in a French question: the question and its options are the context, stored at -(position + 1)', async () => {
  const id = await addReading('Le chat dort. Il rêve.');
  const questionId = await addQuestion(id, {
    position: 2, questionFr: 'Que fait le chat ?', optionsFr: ['Il dort', 'Il court', 'Il chante', 'Il nage'],
  });
  const res = await lookupInQuestion(id, questionId, 'Que fait');
  assert.equal(res.status, 200);
  assert.equal(res.body.meaningEn, 'is eating');
  const [row] = await lookups(id);
  assert.deepEqual([row.sentence_index, row.sentence_fr, row.text], [-3, 'Que fait le chat ?', 'Que fait']);
  assert.equal(JSON.parse(tutor.log[0].messages[1].content).sentence,
    'Que fait le chat ? Il dort Il court Il chante Il nage');

  assert.equal((await lookupInQuestion(id, questionId, 'Que fait')).status, 200);
  assert.equal(tutor.calls, 1, 'a repeat tap is answered from the saved look-up');
  assert.equal((await lookupInQuestion(id, questionId, 'court')).status, 200, 'an option counts as context');
  assert.equal((await lookupInQuestion(id, questionId, 'rêve')).status, 400, 'the reading is not the context');
  assert.equal((await lookups(id)).length, 2);
});

test('question look-ups: 404 for a question of another reading, 400 unless exactly one of questionId and sentenceIndex', async () => {
  const id = await addReading('Le chat dort.');
  const questionId = await addQuestion(id, { questionFr: 'Où dort le chat ?', optionsFr: ['Ici', 'Là', 'Dehors', 'Dedans'] });
  const other = await addReading('Le chien court.');
  const otherQuestion = await addQuestion(other, { questionFr: 'Que fait le chien ?', optionsFr: ['a', 'b', 'c', 'd'] });

  assert.equal((await lookupInQuestion(id, otherQuestion, 'Que fait')).status, 404);
  assert.equal((await lookupInQuestion(id, otherQuestion + 1, 'Que fait')).status, 404);

  const words = (n) => Array(n).fill('chat').join(' ');
  for (const body of [
    { text: 'chat' },
    { sentenceIndex: 0, questionId, text: 'chat' },
    { questionId: 0, text: 'chat' }, { questionId: '1', text: 'chat' }, { questionId: 1.5, text: 'chat' },
    { questionId, text: '?!' }, { questionId, text: '' }, { questionId, text: words(26) },
  ]) {
    const res = await call('POST', `/api/readings/${id}/lookup`, body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(typeof res.body.error, 'string');
  }
  assert.equal(tutor.calls, 0, 'nothing invalid reaches the tutor');
  assert.equal((await lookups(id)).length, 0);
});

test('offline: the look-up is saved without a meaning; course meanings are returned when the word is an item', async () => {
  await pool.query(`insert into items (kind, fr, en, cefr_level, source) values ('word', 'Chat', '{"cat"}', 'A1', 'curated')`);
  const id = await addReading('Le chat mange.');
  tutor = fakeLlm({ healthy: false, reply: MANGE });

  const res = await lookup(id, 0, 'chat');
  assert.equal(res.status, 200);
  const [row] = await lookups(id);
  assert.deepEqual(res.body, {
    id: row.id, text: 'chat', lemma: null, meaningEn: null, noteEn: null, pos: null, gender: null, genderPos: null,
    dictionary: [], courseMeanings: ['cat'], offline: true,
  });
  assert.deepEqual([row.sentence_fr, row.meaning_en], ['Le chat mange.', null]);
  assert.equal(tutor.calls, 0);

  const notItem = await lookup(id, 0, 'mange');
  assert.deepEqual([notItem.status, notItem.body.courseMeanings, notItem.body.offline], [200, null, true]);

  tutor = fakeLlm({ reply: () => { throw new LlmError('LLM request timed out after 30000 ms'); } });
  const failed = await lookup(id, 0, 'Le chat');
  assert.deepEqual([failed.status, failed.body.offline], [200, true], 'a failing call is offline too, never a 503');
  assert.equal((await lookups(id)).length, 3);
});

test('a single word\'s look-up has its gender, Lexique\'s over the tutor\'s, also offline; a phrase has none', async () => {
  await pool.query('truncate word_genders');
  await pool.query(`insert into word_genders (form, pos, gender, top) values ('pomme', 'noun', 'f', true), ('chat', 'noun', 'm', true)`);
  const id = await addReading('Le chat mange la pomme.');
  tutor = fakeLlm({ reply: { ...MANGE, meaning_en: 'apple', lemma: 'pomme', pos: 'noun', gender: 'm' } });

  const pomme = await lookup(id, 0, 'pomme');
  assert.deepEqual([pomme.body.gender, pomme.body.genderPos], ['f', 'noun']);
  assert.deepEqual([(await lookup(id, 0, 'pomme')).body.gender], ['f'], 'a saved look-up too');
  assert.deepEqual([(await lookup(id, 0, 'la pomme')).body.gender], [null]);

  tutor = fakeLlm({ healthy: false });
  const chat = await lookup(id, 0, 'chat');
  assert.deepEqual([chat.body.gender, chat.body.genderPos, chat.body.offline], ['m', 'noun', true]);
});

test('offline then online: the next tap fills the saved look-up', async () => {
  const id = await addReading('Le chat mange la pomme.');
  tutor = fakeLlm({ healthy: false });
  const offline = await lookup(id, 0, 'mange');
  assert.equal(offline.body.offline, true);

  tutor = fakeLlm({ reply: MANGE });
  const online = await lookup(id, 0, 'mange');
  assert.equal(online.status, 200);
  assert.equal(online.body.id, offline.body.id);
  assert.deepEqual([online.body.meaningEn, online.body.lemma, online.body.offline], ['is eating', 'manger', false]);
  assert.equal(tutor.calls, 1);

  await lookup(id, 0, 'mange');
  assert.equal(tutor.calls, 1);
  const rows = await lookups(id);
  assert.deepEqual(rows.map((r) => [r.id, r.meaning_en]), [[offline.body.id, 'is eating']]);
});

test('an unusable look-up reply is retried once, then 502 and nothing is saved', async () => {
  const id = await addReading('Le chat mange la pomme.');
  let n = 0;
  tutor = fakeLlm({ reply: () => (n++ === 0 ? { meaning_en: '' } : MANGE) });
  const retried = await lookup(id, 0, 'mange');
  assert.deepEqual([retried.status, retried.body.meaningEn, tutor.calls], [200, 'is eating', 2]);

  tutor = fakeLlm({ reply: { lemma: 'pomme' } });
  const failed = await lookup(id, 0, 'pomme');
  assert.deepEqual([failed.status, failed.body, tutor.calls], [502, UNUSABLE, 2]);
  assert.deepEqual((await lookups(id)).map((r) => r.text), ['mange']);
});

test('a look-up reply that is not JSON is unusable, not offline: retried once, then 502', async () => {
  const id = await addReading('Le chat mange la pomme.');
  let n = 0;
  tutor = fakeLlm({ reply: () => (n++ === 0 ? 'Sorry, I cannot help.' : MANGE) });
  const retried = await lookup(id, 0, 'mange');
  assert.deepEqual([retried.status, retried.body.meaningEn, retried.body.offline, tutor.calls], [200, 'is eating', false, 2]);

  tutor = fakeLlm({ reply: 'Sorry, I cannot help.' });
  const failed = await lookup(id, 0, 'pomme');
  assert.deepEqual([failed.status, failed.body, tutor.calls], [502, UNUSABLE, 2]);
  assert.deepEqual((await lookups(id)).map((r) => r.text), ['mange'], 'nothing saved');
});

test('a sentence-en reply that is not JSON is unusable, not offline: retried once, then 502', async () => {
  const id = await addReading('Le chat dort. Il rêve.');
  const english = (sentenceIndex) => call('POST', `/api/readings/${id}/sentence-en`, { sentenceIndex });
  let n = 0;
  tutor = fakeLlm({ reply: () => (n++ === 0 ? '{"en": ' : { en: 'The cat is sleeping.' }) });
  assert.deepEqual(await english(0), { status: 200, body: { sentenceIndex: 0, en: 'The cat is sleeping.', offline: false } });
  assert.equal(tutor.calls, 2);

  tutor = fakeLlm({ reply: 'He dreams.' });
  assert.deepEqual(await english(1), { status: 502, body: UNUSABLE });
  assert.equal(tutor.calls, 2);
  const { rows: [r] } = await pool.query('select sentences_en from readings where id = $1', [id]);
  assert.deepEqual(r.sentences_en, { 0: 'The cat is sleeping.' }, 'nothing saved for the failed sentence');
});

test('sentence English: from sentences_en when present, else the tutor, then cached', async () => {
  const id = await addReading('Le chat dort. Il rêve. Puis il mange.', { 0: 'The cat is sleeping.' });
  const english = (sentenceIndex) => call('POST', `/api/readings/${id}/sentence-en`, { sentenceIndex });
  tutor = fakeLlm({ reply: { en: 'He is dreaming.' } });

  assert.deepEqual(await english(0), { status: 200, body: { sentenceIndex: 0, en: 'The cat is sleeping.', offline: false } });
  assert.equal(tutor.calls, 0);

  assert.deepEqual(await english(1), { status: 200, body: { sentenceIndex: 1, en: 'He is dreaming.', offline: false } });
  assert.equal(tutor.calls, 1);
  assert.equal(tutor.log[0].messages.at(-1).content, 'Il rêve.');
  assert.equal(tutor.log[0].opts.temperature, 0.2);
  assert.equal(tutor.log[0].opts.timeoutMs, undefined, 'a translation keeps the client timeout');
  const { rows: [r] } = await pool.query('select sentences_en from readings where id = $1', [id]);
  assert.deepEqual(r.sentences_en, { 0: 'The cat is sleeping.', 1: 'He is dreaming.' });

  assert.deepEqual((await english(1)).body, { sentenceIndex: 1, en: 'He is dreaming.', offline: false });
  assert.equal(tutor.calls, 1, 'saved English is reused');

  tutor = fakeLlm({ healthy: false });
  assert.deepEqual(await english(2), { status: 200, body: { sentenceIndex: 2, en: null, offline: true } });

  tutor = fakeLlm({ reply: { en: ' ' } });
  assert.deepEqual([(await english(2)).status, tutor.calls], [502, 2]);
  const { rows: [after] } = await pool.query('select sentences_en from readings where id = $1', [id]);
  assert.equal(Object.hasOwn(after.sentences_en, '2'), false);

  for (const sentenceIndex of [3, -1, '1', undefined]) {
    assert.equal((await english(sentenceIndex)).status, 400, String(sentenceIndex));
  }
  assert.equal((await call('POST', `/api/readings/${id + 1}/sentence-en`, { sentenceIndex: 0 })).status, 404);
});
