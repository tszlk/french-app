import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { getTestPool } from './helpers/db.js';
import { fakeLlm } from './helpers/fake-llm.js';
import { createApp } from '../server/app.js';
import { makeLemmatizer, parseLexiqueForms, saveWordForms, textLemmas } from '../server/readings/lemmas.js';

const SEED = fileURLToPath(new URL('./fixtures/seed/', import.meta.url));

const LEXIQUE = parseLexiqueForms([
  'ortho\tlemme\tcgram\tfreqlivres\tfreqfilms2',
  'le\tle\tART\t1000\t1000',
  'la\tle\tART\t900\t900',
  'chat\tchat\tNOM\t50\t50',
  'mange\tmanger\tVER\t20\t30',
  'pomme\tpomme\tNOM\t5\t3',
  'chien\tchien\tNOM\t40\t40',
  'dort\tdormir\tVER\t30\t30',
  'suis\têtre\tAUX\t300\t200',
].join('\n'));
const lz = makeLemmatizer(LEXIQUE);

// The learner's cards are always one of these sets: loadKnown rebuilds when the card count changes,
// so two different sets must not share a size.
const LEARNER = ['le', 'chat', 'manger'];

let pool;
let server;
let base;
const items = {};

before(async () => {
  pool = await getTestPool();
  await saveWordForms(pool, LEXIQUE);
  for (const fr of ['le', 'chat', 'manger', 'bonjour']) {
    const { rows: [item] } = await pool.query(
      `insert into items (kind, fr, en, cefr_level, source) values ('word', $1, '{"x"}', 'A1', 'curated') returning id`,
      [fr],
    );
    items[fr] = item.id;
  }
  const app = createApp({ pool, llm: fakeLlm(), config: { tz: 'Asia/Hong_Kong', seedDir: SEED } });
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
});

async function call(method, urlPath) {
  const res = await fetch(`${base}${urlPath}`, { method });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function setLearner(frs) {
  await pool.query('delete from cards');
  await pool.query(`insert into cards (item_id, direction) select id, 'recog' from items where fr = any($1::text[])`, [frs]);
}

async function clearReadings() {
  await pool.query('truncate readings restart identity cascade');
}

const knownWords = (n) => Array.from({ length: n }, (_, i) => ['le', 'chat', 'mange'][i % 3]);
const times = (n, word) => Array(n).fill(word);
const text = (...parts) => `${parts.flat().join(' ')}.`;

let titles = 0;
async function addReading(body, {
  source = 'storybooks', title = `Texte ${++titles}`, read = false, audioUrl = null, sourceLevel = null,
  adaptedFrom = null, targetBand = null, credits = null, licence = null, licenceUrl = null, sourceUrl = null,
} = {}) {
  const lemmas = textLemmas(body, lz);
  const { rows: [r] } = await pool.query(
    `insert into readings (source, source_id, cefr_level, title, body_fr, lemmas, word_count, read_at, audio_url,
                           source_level, adapted_from, target_band, credits, licence, licence_url, source_url)
     values ($1, $2, 'A1', $3, $4, $5, $6, case when $7 then now() end, $8, $9, $10, $11, $12, $13, $14, $15)
     returning id`,
    [source, source === 'curated' ? null : title, title, body, lemmas, lemmas.length, read, audioUrl, sourceLevel,
      adaptedFrom, targetBand, credits, licence, licenceUrl, sourceUrl],
  );
  return r.id;
}

test('lists only the requested band, ordered by usefulness then unread then shorter', async () => {
  await clearReadings();
  await setLearner(LEARNER);
  const useful = await addReading(text(knownWords(37), times(3, 'pomme')));
  const mostUseful = await addReading(text(knownWords(37), times(3, 'chien')));
  const unreadLong = await addReading(text(knownWords(27), times(2, 'pomme'), 'chien'));
  const readShort = await addReading(text(knownWords(18), 'pomme', 'chien'), { read: true });
  const unreadShort = await addReading(text(knownWords(18), times(2, 'chien')));
  const easy = await addReading(text(knownWords(20)));
  await addReading(text(knownWords(5), times(5, 'pomme')));

  const { status, body } = await call('GET', '/api/library?band=stretch');
  assert.equal(status, 200);
  assert.equal(body.band, 'stretch');
  assert.deepEqual(body.readings.map((r) => r.id), [mostUseful, useful, unreadShort, unreadLong, readShort]);
  assert.ok(body.readings.every((r) => r.band === 'stretch'));
  assert.equal(body.nearest, null);

  const easyList = await call('GET', '/api/library?band=easy');
  assert.deepEqual(easyList.body.readings.map((r) => [r.id, r.band, r.pct]), [[easy, 'easy', 1]]);
});

test('a learner with no cards sees every text as deep end; other bands are empty and name the nearest band with texts', async () => {
  await clearReadings();
  await setLearner([]);
  for (const body of ['le chat mange la pomme.', 'le chien dort.', 'je suis le chat.']) await addReading(body);

  const { body } = await call('GET', '/api/library?band=stretch');
  assert.deepEqual(body.readings, []); assert.deepEqual(body.nearest, { band: 'deep', count: 3 });

  const deep = await call('GET', '/api/library?band=deep');
  assert.equal(deep.body.readings.length, 3);
  assert.ok(deep.body.readings.every((r) => r.band === 'deep' && r.pct === 0));
  assert.equal(deep.body.nearest, null);

  await clearReadings();
  assert.deepEqual((await call('GET', '/api/library?band=easy')).body, { band: 'easy', readings: [], nearest: null, imported: true });
});

test('nearest band ties go to the easier band', async () => {
  await clearReadings();
  await setLearner(LEARNER);
  await addReading(text(knownWords(20)));
  await addReading(text(knownWords(37), times(3, 'pomme')));
  const { body } = await call('GET', '/api/library?band=comfortable');
  assert.deepEqual(body.nearest, { band: 'easy', count: 1 });
  assert.deepEqual((await call('GET', '/api/library?band=deep')).body.nearest, { band: 'stretch', count: 1 });
});

test('source filter groups sources', async () => {
  await clearReadings();
  await setLearner([]);
  const body = 'le chat mange.';
  const ids = {};
  for (const source of ['storybooks', 'storyweaver', 'curated', 'vikidia', 'wikisource', 'llm']) {
    ids[source] = await addReading(body, { source });
  }
  ids.classicAdapted = await addReading(body, { source: 'llm', adaptedFrom: ids.wikisource, targetBand: 'stretch' });
  ids.storyAdapted = await addReading(body, { source: 'llm', adaptedFrom: ids.storybooks, targetBand: 'stretch' });
  ids.articleAdapted = await addReading(body, { source: 'llm', adaptedFrom: ids.vikidia, targetBand: 'stretch' });

  const list = async (source) => (await call('GET', `/api/library?band=deep&source=${source}`)).body.readings
    .map((r) => r.id).sort((a, b) => a - b);
  assert.deepEqual(await list('stories'), [ids.storybooks, ids.storyweaver, ids.curated, ids.storyAdapted]);
  assert.deepEqual(await list('articles'), [ids.vikidia, ids.articleAdapted]);
  assert.deepEqual(await list('classics'), [ids.wikisource, ids.classicAdapted]);
  assert.deepEqual(await list('tutor'), [ids.llm], 'adaptations go with their original, not the tutor');
  assert.deepEqual(await list('all'), Object.values(ids).sort((a, b) => a - b));
  assert.equal((await call('GET', '/api/library?band=deep')).body.readings.length, 9, 'source defaults to all');

  const { body: filtered } = await call('GET', '/api/library?band=easy&source=articles');
  assert.deepEqual(filtered.nearest, { band: 'deep', count: 2 }, 'nearest counts only the filtered sources');
});

test('unknown band or source is a 400', async () => {
  assert.equal((await call('GET', '/api/library?band=medium')).status, 400);
  assert.deepEqual((await call('GET', '/api/library?band=medium')).body,
    { error: 'band must be one of easy, comfortable, stretch, hard, deep' });
  const badSource = await call('GET', '/api/library?band=easy&source=poems');
  assert.equal(badSource.status, 400);
  assert.deepEqual(badSource.body, { error: 'source must be one of all, stories, articles, classics, tutor' });
  assert.equal((await call('GET', '/api/library?band=easy&band=deep')).status, 400);
});

test('a missing band uses the saved reading band', async () => {
  await pool.query(`insert into settings (key, value) values ('reading_band', '"hard"')
                    on conflict (key) do update set value = excluded.value`);
  try {
    assert.equal((await call('GET', '/api/library')).body.band, 'hard');
  } finally {
    await pool.query(`delete from settings where key = 'reading_band'`);
  }
  assert.equal((await call('GET', '/api/library')).body.band, 'stretch');
});

test('rows report words, minutes (100 wpm, at least 1), newWords and read', async () => {
  await clearReadings();
  await setLearner([]);
  const sentence = 'le chat de Marie mange la pomme.';
  const long = await addReading(Array(36).fill(sentence).join(' '), {
    title: 'Le chat de Marie', sourceLevel: 'Storybooks 2', audioUrl: 'https://example.org/chat.mp3',
  });
  const short = await addReading('le chien dort.', { source: 'llm', title: 'Le chien', adaptedFrom: long, targetBand: 'easy' });
  assert.equal((await call('POST', `/api/readings/${short}/read`)).status, 200);

  const { body } = await call('GET', '/api/library?band=deep');
  const rows = Object.fromEntries(body.readings.map((r) => [r.id, r]));
  assert.deepEqual(rows[long], {
    id: long, title: 'Le chat de Marie', source: 'storybooks', sourceLevel: 'Storybooks 2', words: 252, minutes: 3,
    pct: 36 / 252, band: 'deep', newWords: 5, read: false, hasAudio: true, adaptedFrom: null,
  });
  assert.deepEqual(rows[short], {
    id: short, title: 'Le chien', source: 'llm', sourceLevel: null, words: 3, minutes: 1,
    pct: 0, band: 'deep', newWords: 3, read: true, hasAudio: false, adaptedFrom: long,
  });
});

test('imported says whether npm run import:readings has filled the word list', async () => {
  await clearReadings();
  assert.equal((await call('GET', '/api/library?band=easy')).body.imported, true);
  await pool.query('truncate word_forms, lemma_freq');
  try {
    const { status, body } = await call('GET', '/api/library?band=easy');
    assert.equal(status, 200);
    assert.deepEqual(body, { band: 'easy', readings: [], nearest: null, imported: false });
  } finally {
    await saveWordForms(pool, LEXIQUE);
  }
});

test('readings without lemmas are left out of the library', async () => {
  await clearReadings();
  await setLearner([]);
  const listed = await addReading('le chat mange.');
  await pool.query(`insert into readings (cefr_level, title, body_fr) values ('A1', 'Sans lemmes', 'Le chat.')`);
  assert.deepEqual((await call('GET', '/api/library?band=deep')).body.readings.map((r) => r.id), [listed]);
});

test('GET /api/readings/:id marks words known from cards for imported readings', async () => {
  await clearReadings();
  await setLearner(LEARNER);
  const id = await addReading('Bonjour, madame Martin ! Le chat mange la pomme.', {
    title: 'Bonjour', credits: 'Anne Dupont', licence: 'CC BY 4.0', licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
    sourceUrl: 'https://storybookscanada.ca/stories/fr/', audioUrl: 'https://example.org/a.mp3',
  });
  await pool.query(`update readings set sentences_en = '{"0": "Hello, Mrs Martin!"}' where id = $1`, [id]);

  const { status, body } = await call('GET', `/api/readings/${id}`);
  assert.equal(status, 200);
  assert.deepEqual(body.words.filter((w) => w.isWord).map((w) => [w.text, w.known, w.itemId]), [
    ['Bonjour', false, items.bonjour],
    ['madame', false, null],
    ['Martin', true, null],
    ['Le', true, items.le],
    ['chat', true, items.chat],
    ['mange', true, null],
    ['la', true, null],
    ['pomme', false, null],
  ]);
  assert.equal(body.words.map((w) => w.text).join(''), body.bodyFr);
  const { words, ...rest } = body;
  assert.deepEqual(rest, {
    id, level: 'A1', title: 'Bonjour', bodyFr: 'Bonjour, madame Martin ! Le chat mange la pomme.', bodyEn: null,
    readAt: null, source: 'storybooks', credits: 'Anne Dupont', licence: 'CC BY 4.0',
    licenceUrl: 'https://creativecommons.org/licenses/by/4.0/', sourceUrl: 'https://storybookscanada.ca/stories/fr/',
    audioUrl: 'https://example.org/a.mp3', adaptedFrom: null, targetBand: null, pct: 5 / 8, band: 'deep',
    sentencesEn: { 0: 'Hello, Mrs Martin!' },
  });

  const adapted = await addReading('le chat mange.', { source: 'llm', adaptedFrom: id, targetBand: 'easy' });
  const { body: a } = await call('GET', `/api/readings/${adapted}`);
  assert.deepEqual([a.adaptedFrom, a.targetBand, a.pct, a.band], [id, 'easy', 1, 'easy']);
});

test('GET /api/readings/:id keeps seed-based known flags for curated readings', async () => {
  await clearReadings();
  await setLearner(['chat']);
  const body = 'Je suis ici, xylophone. Le chat dort.';
  const curated = await addReading(body, { source: 'curated', title: 'Ici' });
  const imported = await addReading(body, { source: 'storyweaver', title: 'Ici aussi' });

  const flags = async (id) => {
    const { body: r } = await call('GET', `/api/readings/${id}`);
    return { r, words: Object.fromEntries(r.words.filter((w) => w.isWord).map((w) => [w.text, [w.known, w.itemId]])) };
  };
  const seeded = await flags(curated);
  assert.deepEqual(seeded.words, {
    Je: [true, null], suis: [true, null], ici: [true, null], xylophone: [false, null],
    Le: [false, items.le], chat: [true, items.chat], dort: [false, null],
  });
  assert.deepEqual([seeded.r.source, seeded.r.pct, seeded.r.band], ['curated', 1 / 7, 'deep']);

  const library = await flags(imported);
  assert.deepEqual(library.words.suis, [false, null], 'imported readings ignore the seed text');
  assert.deepEqual(library.words.chat, [true, items.chat]);

  await pool.query('update readings set lemmas = null where id = $1', [curated]);
  assert.equal((await flags(curated)).r.pct, 1 / 7, 'a curated reading without lemmas still gets its coverage');
});
