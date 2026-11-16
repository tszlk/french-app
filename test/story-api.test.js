import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { getTestPool } from './helpers/db.js';
import { fakeLlm } from './helpers/fake-llm.js';
import { createApp } from '../server/app.js';
import { LlmError } from '../server/llm.js';
import { parseLexiqueForms, saveWordForms } from '../server/readings/lemmas.js';
import { nextGenre, targetWords } from '../server/readings/tutor.js';

const SEED = fileURLToPath(new URL('./fixtures/seed/', import.meta.url));

const LEXIQUE = parseLexiqueForms([
  'ortho\tlemme\tcgram\tfreqlivres\tfreqfilms2',
  'le\tle\tART\t1000\t1000',
  'la\tle\tART\t900\t900',
  'et\tet\tCON\t800\t800',
  'chat\tchat\tNOM\t50\t50',
  'mange\tmanger\tVER\t20\t30',
  'pomme\tpomme\tNOM\t5\t3',
  'chien\tchien\tNOM\t40\t40',
  'dort\tdormir\tVER\t30\t30',
  'jardin\tjardin\tNOM\t15\t10',
  'maison\tmaison\tNOM\t60\t60',
  'oiseau\toiseau\tNOM\t10\t10',
].join('\n'));

const UNUSABLE = { error: 'The tutor sent back something unusable. Try again.' };
const BAND_ERROR = { error: 'band must be one of easy, comfortable, stretch, hard, deep' };
const GENRES = ['dialogue', 'diary entry', 'fable', 'mystery', 'news item', 'letter', 'recipe story', 'travel story'];

// In course order (A1 unit 1, by freq_rank); the learner has cards for the first five.
const COURSE = [
  ['le', 'the'], ['et', 'and'], ['chat', 'cat'], ['manger', 'to eat'], ['pomme', 'apple'],
  ['chien', 'dog'], ['jardin', 'garden'], ['maison', 'house'], ['oiseau', 'bird'], ['dormir', 'to sleep'],
  ['voir', 'to see'], ['rouge', 'red'], ['petit', 'small'],
];
const LEARNER = COURSE.slice(0, 5).map(([fr]) => fr);

let pool;
let server;
let base;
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
  await saveWordForms(pool, LEXIQUE);
  for (const [i, [fr, en]] of COURSE.entries()) {
    await pool.query(
      `insert into items (kind, fr, en, cefr_level, unit, freq_rank, source) values ('word', $1, $2, 'A1', 1, $3, 'curated')`,
      [fr, [en], i + 1],
    );
  }
  // Ahead in course order, but not targets: a phrase, a drill, a word without a meaning, a later level.
  await pool.query(`insert into items (kind, fr, en, cefr_level, unit, freq_rank, source) values
    ('phrase', 'bon appétit', '{"enjoy your meal"}', 'A1', 1, 0, 'curated'),
    ('grammar_drill', 'suis', '{"am"}', 'A1', 1, 0, 'curated'),
    ('word', 'vide', '{}', 'A1', 1, 0, 'curated'),
    ('word', 'abeille', '{"bee"}', 'B2', 1, 0, 'curated')`);
  const app = createApp({ pool, llm, config: { tz: 'Asia/Hong_Kong', seedDir: SEED } });
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

async function setLearner(frs) {
  await pool.query('delete from cards');
  await pool.query(`insert into cards (item_id, direction) select id, 'recog' from items where fr = any($1::text[])`, [frs]);
}

beforeEach(async () => {
  tutor = fakeLlm({ reply: storyReply(92, ['chien', 'jardin', 'dort', 'chien', 'jardin', 'dort', 'chien', 'jardin']) });
  await pool.query('truncate readings restart identity cascade');
  await pool.query('truncate levels_state');
  await setLearner(LEARNER);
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

const KNOWN_WORDS = ['le', 'chat', 'mange', 'la', 'pomme'];
const capitalise = (word) => word[0].toUpperCase() + word.slice(1);

// `known` known words then the `unknown` ones, five words to a sentence.
function storyBody(known, unknown = []) {
  const words = [...Array.from({ length: known }, (_, i) => KNOWN_WORDS[i % KNOWN_WORDS.length]), ...unknown];
  const sentences = [];
  for (let i = 0; i < words.length; i += 5) {
    const [first, ...rest] = words.slice(i, i + 5);
    sentences.push(`${[capitalise(first), ...rest].join(' ')}.`);
  }
  return sentences.join(' ');
}

let titles = 0;
function storyReply(known, unknown = [], title = `Histoire ${++titles}`) {
  const bodyFr = storyBody(known, unknown);
  const count = Math.ceil((known + unknown.length) / 5);
  return { title, body_fr: bodyFr, sentences_en: Array.from({ length: count }, (_, i) => `Sentence ${i}.`) };
}

const repeat = (n, ...words) => Array.from({ length: n }, (_, i) => words[i % words.length]);
const STRETCH = () => storyReply(92, repeat(8, 'chien', 'jardin'));
const HARD = () => storyReply(87, repeat(13, 'chien', 'jardin', 'dort'));
const DEEP = () => storyReply(70, [...repeat(12, 'jardin'), ...repeat(10, 'chien'), ...repeat(8, 'dort')]);
const EASY = () => storyReply(100);

const story = (body) => call('POST', '/api/library/story', body);
const adapt = (id, body) => call('POST', `/api/readings/${id}/adapt`, body);
const reading = async (id) => (await pool.query('select * from readings where id = $1', [id])).rows[0];
const readingCount = async () => (await pool.query('select count(*)::int as n from readings')).rows[0].n;

let originals = 0;
async function addOriginal(body = storyBody(60, repeat(40, 'chien', 'jardin', 'dort', 'maison'))) {
  const { rows: [r] } = await pool.query(
    `insert into readings (source, source_id, cefr_level, title, body_fr, credits, licence, licence_url, source_url)
     values ('storybooks', $2, 'A2', 'Le grand jardin', $1, 'Anne Dupont', 'CC BY 4.0',
             'https://creativecommons.org/licenses/by/4.0/', 'https://storybookscanada.ca/stories/fr/1')
     returning id`,
    [body, `orig-${++originals}`],
  );
  return r.id;
}

test('a story inside the band is saved with its genre, targets used and landedBand = band', async () => {
  const reply = STRETCH();
  tutor = fakeLlm({ reply });
  const res = await story({ band: 'stretch', topic: 'un pique-nique' });
  assert.equal(res.status, 201);
  assert.deepEqual(res.body, { id: res.body.id, title: reply.title, band: 'stretch', landedBand: 'stretch', pct: 0.92 });
  assert.equal(tutor.calls, 1, 'no retry inside the band');

  const row = await reading(res.body.id);
  assert.equal(row.source, 'llm');
  assert.match(row.source_id, /^llm-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.deepEqual(
    [row.title, row.body_fr, row.credits, row.licence, row.licence_url, row.target_band, row.genre, row.adapted_from],
    [reply.title, reply.body_fr, 'Écrit par le tuteur (fake-model)', 'Texte généré', null, 'stretch', 'dialogue', null],
  );
  assert.equal(row.cefr_level, 'A1', 'stretch keeps the learner\'s level');
  assert.equal(row.word_count, 100);
  assert.equal(row.lemmas.length, 100);
  assert.deepEqual(row.sentences_en, Object.fromEntries(reply.sentences_en.map((en, i) => [String(i), en])));

  const [{ messages, opts }] = tutor.log;
  const prompt = messages.map((m) => m.content).join('\n');
  assert.match(prompt, /chien \(dog\), jardin \(garden\), maison \(house\), oiseau \(bird\), dormir \(to sleep\), voir \(to see\)/);
  assert.doesNotMatch(prompt, /rouge \(red\)/, 'stretch asks for 6 target words');
  assert.match(prompt, /at least 3 times/);
  assert.match(prompt, /chat, et, le, manger, pomme/, 'the known words, comma-separated');
  assert.match(prompt, /90–95%/);
  assert.match(prompt, /150–400 words/);
  assert.match(prompt, /dialogue/);
  assert.match(prompt, /narrator/i);
  assert.match(prompt, /un pique-nique/);
  assert.match(prompt, /"body_fr"/);
  assert.match(prompt, /"sentences_en"/);
  assert.equal(opts.temperature, 0.8);

  // Without English for every sentence, sentences_en is left to be filled on demand.
  tutor = fakeLlm({ reply: { ...STRETCH(), sentences_en: ['Only one.'] } });
  const partial = await story({ band: 'stretch' });
  assert.equal(partial.status, 201);
  assert.deepEqual((await reading(partial.body.id)).sentences_en, {});
});

test('a story outside the band is retried once with the unknown words, then saved honestly as landed', async () => {
  const deep = DEEP();
  const hard = HARD();
  let n = 0;
  tutor = fakeLlm({ reply: () => (n++ === 0 ? deep : hard) });
  const res = await story({ band: 'stretch' });
  assert.equal(res.status, 201);
  assert.deepEqual(res.body, { id: res.body.id, title: hard.title, band: 'stretch', landedBand: 'hard', pct: 0.87 });
  assert.equal(tutor.calls, 2);
  const retry = tutor.log[1].messages.map((m) => m.content).join('\n');
  assert.match(retry, /Replace these words: jardin, chien, dormir/, 'most frequent first');
  const row = await reading(res.body.id);
  assert.deepEqual([row.body_fr, row.target_band, row.cefr_level], [hard.body_fr, 'stretch', 'A2'],
    'the closer attempt, at the next CEFR level since it landed hard');

  // Too easy: asked for more new words; both easy, so the first attempt is kept.
  const first = EASY();
  const second = EASY();
  n = 0;
  tutor = fakeLlm({ reply: () => (n++ === 0 ? first : second) });
  const easy = await story({ band: 'hard' });
  assert.deepEqual(easy.body, { id: easy.body.id, title: first.title, band: 'hard', landedBand: 'easy', pct: 1 });
  assert.match(tutor.log[1].messages.map((m) => m.content).join('\n'),
    /Use more new words, including: chien, jardin, maison, oiseau, dormir, voir, rouge/);
  assert.equal((await reading(easy.body.id)).body_fr, first.body_fr);

  // An unusable retry keeps the first attempt.
  n = 0;
  tutor = fakeLlm({ reply: () => (n++ === 0 ? deep : 'no story today') });
  const kept = await story({ band: 'stretch' });
  assert.equal(kept.status, 201);
  assert.deepEqual([kept.body.landedBand, kept.body.pct, tutor.calls], ['deep', 0.7, 3]);
});

test('genres rotate: two stories never share a genre back to back', async () => {
  const genres = [];
  for (let i = 0; i < 3; i++) {
    tutor = fakeLlm({ reply: STRETCH() });
    const res = await story({ band: 'stretch' });
    genres.push((await reading(res.body.id)).genre);
    assert.match(tutor.log[0].messages.map((m) => m.content).join('\n'), new RegExp(genres.at(-1)));
  }
  assert.deepEqual(genres, GENRES.slice(0, 3));

  // An adaptation has no genre and does not reset the rotation.
  const original = await addOriginal();
  tutor = fakeLlm({ reply: STRETCH() });
  assert.equal((await adapt(original, { band: 'stretch' })).status, 201);
  assert.equal(await nextGenre(pool), 'mystery');

  await pool.query(`insert into readings (source, source_id, cefr_level, title, body_fr, genre)
                    values ('llm', 'llm-last', 'A1', 'Dernier', 'Le chat.', 'travel story')`);
  assert.equal(await nextGenre(pool), 'dialogue', 'after the last genre comes the first');
});

test('a learner with zero cards gets the first course words as targets', async () => {
  await setLearner([]);
  assert.deepEqual(await targetWords(pool, 'deep'), COURSE.slice(0, 8).map(([fr, en]) => ({ fr, en })));
  assert.deepEqual((await targetWords(pool, 'easy')).map((t) => t.fr), ['le', 'et', 'chat', 'manger', 'pomme']);

  tutor = fakeLlm({ reply: STRETCH() });
  const res = await story({ band: 'easy' });
  assert.equal(res.status, 201);
  assert.match(tutor.log[0].messages.map((m) => m.content).join('\n'),
    /le \(the\), et \(and\), chat \(cat\), manger \(to eat\), pomme \(apple\)[^,]/);

  await setLearner(LEARNER);
  assert.deepEqual((await targetWords(pool, 'hard')).map((t) => t.fr),
    ['chien', 'jardin', 'maison', 'oiseau', 'dormir', 'voir', 'rouge']);
});

test('invalid JSON twice → 502 and no reading saved', async () => {
  tutor = fakeLlm({ reply: 'Il était une fois…' });
  assert.deepEqual(await story({ band: 'stretch' }), { status: 502, body: UNUSABLE });
  assert.equal(tutor.calls, 2);

  tutor = fakeLlm({ reply: storyReply(20) });
  assert.deepEqual(await story({ band: 'stretch' }), { status: 502, body: UNUSABLE }, 'a story under 100 words');
  assert.equal(tutor.calls, 2);

  const original = await addOriginal();
  tutor = fakeLlm({ reply: '{"title": "broken"' });
  assert.deepEqual(await adapt(original, { band: 'stretch' }), { status: 502, body: UNUSABLE });
  assert.equal(await readingCount(), 1, 'only the original');
});

test('offline → 503 for story and adapt', async () => {
  const original = await addOriginal();
  tutor = fakeLlm({ healthy: false, reply: STRETCH() });
  assert.deepEqual(await story({ band: 'stretch' }), { status: 503, body: { error: 'LLM offline' } });
  assert.deepEqual(await adapt(original, { band: 'stretch' }), { status: 503, body: { error: 'LLM offline' } });
  assert.equal(tutor.calls, 0);

  tutor = fakeLlm({ reply: () => { throw new LlmError('LLM request timed out after 30000 ms'); } });
  assert.equal((await story({ band: 'stretch' })).status, 503);
  assert.equal((await adapt(original, { band: 'stretch' })).status, 503);
  assert.equal(await readingCount(), 1);
});

test('before the word list is imported, story and adapt are 409 and the tutor is not asked', async () => {
  const original = await addOriginal();
  const notImported = {
    status: 409, body: { error: 'Run npm run import:readings first: the word list it downloads is needed to check difficulty.' },
  };
  await pool.query('truncate word_forms, lemma_freq');
  try {
    assert.deepEqual(await story({ band: 'stretch' }), notImported);
    assert.deepEqual(await adapt(original, { band: 'stretch' }), notImported);
    assert.equal(tutor.calls, 0);
    assert.equal(await readingCount(), 1);
  } finally {
    await saveWordForms(pool, LEXIQUE);
  }
});

test('adapt reuses an existing adaptation for the same band and links adapted_from', async () => {
  const original = await addOriginal();
  const reply = STRETCH();
  tutor = fakeLlm({ reply });
  const res = await adapt(original, { band: 'stretch' });
  assert.equal(res.status, 201);
  assert.deepEqual(res.body, { id: res.body.id, title: 'Le grand jardin', band: 'stretch', landedBand: 'stretch', pct: 0.92 });

  const row = await reading(res.body.id);
  assert.deepEqual(
    [row.source, row.adapted_from, row.target_band, row.genre, row.body_fr, row.credits, row.licence, row.licence_url,
      row.source_url],
    ['llm', original, 'stretch', null, reply.body_fr, 'Anne Dupont · adapté par le tuteur', 'CC BY 4.0',
      'https://creativecommons.org/licenses/by/4.0/', 'https://storybookscanada.ca/stories/fr/1'],
  );
  assert.match(row.source_id, /^llm-/);
  const prompt = tutor.log[0].messages.map((m) => m.content).join('\n');
  assert.match(prompt, /elaborat/i);
  assert.match(prompt, /summar/i);
  assert.match(prompt, /90–95%/);
  assert.match(prompt, /chat, et, le, manger, pomme/);
  assert.ok(prompt.includes((await reading(original)).body_fr), 'the original text');

  const again = await adapt(original, { band: 'stretch' });
  assert.deepEqual(again, { status: 200, body: res.body });
  assert.equal(tutor.calls, 1, 'the saved adaptation is reused');

  tutor = fakeLlm({ healthy: false });
  assert.equal((await adapt(original, { band: 'stretch' })).status, 200, 'reused even while offline');

  tutor = fakeLlm({ reply: EASY() });
  const easy = await adapt(original, { band: 'easy' });
  assert.equal(easy.status, 201);
  assert.notEqual(easy.body.id, res.body.id);
  assert.equal((await reading(easy.body.id)).adapted_from, original);

  assert.equal((await adapt(original + 100, { band: 'easy' })).status, 404);
  assert.deepEqual(await adapt(original, { band: 'medium' }), { status: 400, body: BAND_ERROR });
  assert.deepEqual(await adapt(original, {}), { status: 400, body: BAND_ERROR });
  assert.equal((await adapt('abc', { band: 'easy' })).status, 400);
});

test('the story call asks for rotation', async () => {
  tutor = fakeLlm({ reply: STRETCH() });
  await story({ band: 'stretch' });
  assert.equal(tutor.log.length, 1);
  assert.equal(tutor.log[0].opts.rotate, true);

  const original = await addOriginal();
  tutor = fakeLlm({ reply: STRETCH() });
  await adapt(original, { band: 'stretch' });
  assert.equal(tutor.log[0].opts.rotate, true);
});

test('story, adapt and questions send the generation timeout', async () => {
  tutor = fakeLlm({ reply: STRETCH() });
  const { body: { id } } = await story({ band: 'stretch' });
  assert.equal(tutor.log[0].opts.timeoutMs, 180000, 'the default without config.llm');

  const original = await addOriginal();
  tutor = fakeLlm({ reply: STRETCH() });
  await adapt(original, { band: 'stretch' });
  assert.equal(tutor.log[0].opts.timeoutMs, 180000);

  tutor = fakeLlm({ reply: { questions: [] } });
  await call('GET', `/api/readings/${id}/questions?band=easy`);
  assert.equal(tutor.log[0].opts.timeoutMs, 180000);

  // From config.llm.generationTimeoutMs when it is set.
  const app = createApp({ pool, llm, config: { tz: 'Asia/Hong_Kong', seedDir: SEED, llm: { generationTimeoutMs: 5000 } } });
  const other = app.listen(0);
  await new Promise((resolve) => other.once('listening', resolve));
  try {
    tutor = fakeLlm({ reply: STRETCH() });
    const res = await fetch(`http://127.0.0.1:${other.address().port}/api/library/story`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ band: 'stretch' }),
    });
    assert.equal(res.status, 201);
    assert.equal(tutor.log[0].opts.timeoutMs, 5000);
  } finally {
    await new Promise((resolve) => other.close(resolve));
  }
});

test('a long original is adapted from its opening, cut at a paragraph or sentence end at or before word 400', async () => {
  const userMessage = () => tutor.log[0].messages[1].content;
  const SENTENCE = 'Le chat mange la pomme.';
  const sentences = (n, text = SENTENCE) => Array(n).fill(text).join(' ');

  // The last paragraph end at or before word 400 (here, after word 300).
  const opening = `${sentences(20)}\n\n${sentences(40)}`;
  const byParagraph = await addOriginal(`${opening}\n\n${sentences(40, 'Oiseau oiseau oiseau oiseau oiseau.')}`);
  tutor = fakeLlm({ reply: STRETCH() });
  const res = await adapt(byParagraph, { band: 'stretch' });
  assert.equal(res.status, 201);
  assert.equal(res.body.title, 'Le grand jardin (début)');
  assert.equal((await reading(res.body.id)).title, 'Le grand jardin (début)');
  assert.match(userMessage(), /Title: Le grand jardin \(début\)/);
  assert.ok(userMessage().endsWith(`\n${opening}`), 'the opening paragraphs only');
  assert.doesNotMatch(userMessage(), /Oiseau/);
  assert.deepEqual(await adapt(byParagraph, { band: 'stretch' }), { status: 200, body: res.body });

  // One paragraph: the last sentence end at or before word 400 (word 399).
  const numbered = Array.from({ length: 65 }, (_, i) => `Le chat mange la pomme numéro ${i + 1}.`);
  const bySentence = await addOriginal(numbered.join(' '));
  tutor = fakeLlm({ reply: STRETCH() });
  assert.equal((await adapt(bySentence, { band: 'stretch' })).body.title, 'Le grand jardin (début)');
  assert.ok(userMessage().endsWith(`\n${numbered.slice(0, 57).join(' ')}`));

  // A first sentence over 400 words: cut at word 400.
  const words = repeat(450, 'le', 'chat', 'mange', 'la', 'pomme');
  words[0] = 'Le';
  words[399] = 'jardin';
  words[400] = 'oiseau';
  const byWord = await addOriginal(`${words.join(' ')}.`);
  tutor = fakeLlm({ reply: STRETCH() });
  assert.equal((await adapt(byWord, { band: 'stretch' })).body.title, 'Le grand jardin (début)');
  assert.ok(userMessage().endsWith(`\n${words.slice(0, 400).join(' ')}`));
  assert.doesNotMatch(userMessage(), /oiseau/);

  // 400 words or fewer go whole, with the original title.
  const whole = await addOriginal(`${sentences(40)}\n\n${sentences(40)}`);
  tutor = fakeLlm({ reply: STRETCH() });
  assert.equal((await adapt(whole, { band: 'stretch' })).body.title, 'Le grand jardin');
  assert.ok(userMessage().endsWith(`\nTitle: Le grand jardin\n\n${sentences(40)}\n\n${sentences(40)}`));
});

test('story rejects a bad band or topic', async () => {
  tutor = fakeLlm({ reply: STRETCH() });
  assert.deepEqual(await story({ band: 'medium' }), { status: 400, body: BAND_ERROR });
  assert.deepEqual(await story({}), { status: 400, body: BAND_ERROR });
  const long = await story({ band: 'stretch', topic: 'x'.repeat(81) });
  assert.equal(long.status, 400);
  assert.equal(typeof long.body.error, 'string');
  assert.equal((await story({ band: 'stretch', topic: 42 })).status, 400);
  assert.equal(tutor.calls, 0);
  assert.equal((await story({ band: 'stretch', topic: 'x'.repeat(80) })).status, 201);
});
