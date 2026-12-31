import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { getTestPool } from './helpers/db.js';
import { fakeLlm } from './helpers/fake-llm.js';
import { createApp } from '../server/app.js';
import { LlmError } from '../server/llm.js';

const UNUSABLE = { error: 'The tutor sent back something unusable. Try again.' };
const LOOKUP_START = 'You explain French to an English-speaking learner.';
const PORTE = {
  meaning_en: 'door', lemma: 'porte', pos: 'noun', gender: 'f', note_en: null, dictionary_en: ['door', 'gate'],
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
  tutor = fakeLlm({ reply: { en: 'The cat is sleeping.' } });
  await pool.query('truncate word_genders, word_forms, lemma_freq, items restart identity cascade');
});

async function translate(body) {
  const res = await fetch(`${base}/api/translate`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

const addGender = (form, pos, gender, top = true) => pool.query(
  'insert into word_genders (form, pos, gender, top) values ($1, $2, $3, $4)', [form, pos, gender, top],
);

test('translate: the tutor\'s English of the highlighted French, spaces made one', async () => {
  assert.deepEqual(await translate({ text: '  Le  chat\n dort. ' }), {
    status: 200, body: { text: 'Le chat dort.', en: 'The cat is sleeping.', gender: null, genderPos: null, offline: false },
  });
  assert.equal(tutor.calls, 1);
  assert.equal(tutor.log[0].messages.at(-1).content, 'Le chat dort.');
  assert.equal(tutor.log[0].opts.temperature, 0.2);
});

test('translate: offline, or a failing call, answers en null and offline', async () => {
  tutor = fakeLlm({ healthy: false });
  assert.deepEqual(await translate({ text: 'Le chat dort.' }), {
    status: 200, body: { text: 'Le chat dort.', en: null, gender: null, genderPos: null, offline: true },
  });
  tutor = fakeLlm({ reply: () => { throw new LlmError('LLM request timed out after 30000 ms'); } });
  assert.deepEqual((await translate({ text: 'Le chat dort.' })).body.offline, true);
});

test('translate: an unusable reply is retried once, then 502', async () => {
  tutor = fakeLlm({ reply: 'The cat sleeps.' });
  assert.deepEqual(await translate({ text: 'Le chat dort.' }), { status: 502, body: UNUSABLE });
  assert.equal(tutor.calls, 2);
});

test('translate: text must be a non-empty string of at most 400 characters', async () => {
  for (const text of [undefined, '', '   ', 42, 'a'.repeat(401)]) {
    const res = await translate({ text });
    assert.equal(res.status, 400, JSON.stringify(text));
    assert.match(res.body.error, /text/);
  }
  assert.equal(tutor.calls, 0);
  const longest = `${'mot '.repeat(99)}mots`;
  assert.equal(longest.length, 400);
  assert.equal((await translate({ text: longest })).status, 200);
});

test('translate: a single word is looked up in its sentence, with its gender', async () => {
  tutor = fakeLlm({ reply: PORTE });
  await addGender('porte', 'noun', 'f');
  const res = await translate({ text: 'porte', context: '  Ferme la\nporte, s’il te plaît. ' });
  assert.deepEqual(res, {
    status: 200, body: { text: 'porte', en: 'door', gender: 'f', genderPos: 'noun', offline: false },
  });
  assert.equal(tutor.calls, 1);
  assert.ok(tutor.log[0].messages[0].content.startsWith(LOOKUP_START));
  assert.equal(tutor.log[0].messages.at(-1).content, JSON.stringify({ sentence: 'Ferme la porte, s’il te plaît.', selection: 'porte' }));

  // A context without the word, or none, is not a sentence for it.
  await translate({ text: 'porte', context: 'Autre chose.' });
  await translate({ text: "l'porte" });
  assert.deepEqual(tutor.log.slice(1).map((c) => JSON.parse(c.messages.at(-1).content).sentence), ['porte', "l'porte"]);
});

test('translate: the tutor\'s part of speech decides; a verb has no gender', async () => {
  tutor = fakeLlm({ reply: { ...PORTE, meaning_en: 'carries', pos: 'verb', gender: null } });
  await addGender('porte', 'noun', 'f');
  assert.deepEqual((await translate({ text: 'porte', context: 'Il porte un sac.' })).body,
    { text: 'porte', en: 'carries', gender: null, genderPos: null, offline: false });
});

test('translate offline: a single word has its gender, and the course\'s English when it is a course word', async () => {
  tutor = fakeLlm({ healthy: false });
  await addGender('chat', 'noun', 'm');
  await addGender('rouet', 'noun', 'm');
  await pool.query(`insert into items (kind, fr, en, cefr_level, source, pos, gender)
    values ('word', 'chat', '{"cat","tomcat"}', 'A1', 'curated', 'noun', 'm')`);
  assert.deepEqual((await translate({ text: 'Chat' })).body,
    { text: 'Chat', en: 'cat, tomcat', gender: 'm', genderPos: 'noun', offline: true });
  assert.deepEqual((await translate({ text: 'rouet' })).body,
    { text: 'rouet', en: null, gender: 'm', genderPos: 'noun', offline: true });
  assert.deepEqual((await translate({ text: 'charkha' })).body,
    { text: 'charkha', en: null, gender: null, genderPos: null, offline: true });
  assert.equal(tutor.calls, 0);
});
