import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { getTestPool } from './helpers/db.js';
import { fakeLlm } from './helpers/fake-llm.js';
import { createApp } from '../server/app.js';
import { LlmError } from '../server/llm.js';
import { questionLangs } from '../server/readings/coverage.js';
import { parseLexiqueForms, saveWordForms } from '../server/readings/lemmas.js';

const SEED = fileURLToPath(new URL('./fixtures/seed/', import.meta.url));

const LEXIQUE = parseLexiqueForms([
  'ortho\tlemme\tcgram\tfreqlivres\tfreqfilms2',
  'le\tle\tART:def\t9000\t9000',
  'la\tle\tART:def\t8000\t8000',
  'une\tun\tART:ind\t5000\t5000',
  'mange\tmanger\tVER\t20\t30',
  'pomme\tpomme\tNOM\t5\t3',
  'dans\tdans\tPRE\t3000\t3000',
  'chien\tchien\tNOM\t30\t30',
  'dort\tdormir\tVER\t20\t20',
  'jardin\tjardin\tNOM\t15\t10',
  'pleut\tpleuvoir\tVER\t5\t5',
  'il\til\tPRO:per\t9000\t8000',
].join('\n'));

const TEXT = 'Marie mange une pomme. Le chien dort dans le jardin. Il pleut sur la ville.';
const UNUSABLE = { error: 'The tutor sent back something unusable. Try again.' };
const BAND_ERROR = { error: 'band must be one of easy, comfortable, stretch, hard, deep' };

const EAT = {
  question_en: 'What does Marie eat?',
  options_en: ['an apple', 'a cake', 'some bread', 'nothing'],
  question_fr: 'Que mange Marie ?',
  options_fr: ['une pomme', 'un gâteau', 'du pain', 'rien'],
  answer: 0,
  evidence_sentence: 0,
};
const DOG = {
  question_en: 'Where does the dog sleep?',
  options_en: ['on the bed', 'in the garden', 'in the kitchen', 'at the park'],
  question_fr: 'Où dort le chien ?',
  options_fr: ['sur le lit', 'dans le jardin', 'dans la cuisine', 'au parc'],
  answer: 1,
  evidence_sentence: 1,
};
const RAIN = {
  question_en: 'What is the weather like?',
  options_en: ['It is sunny', 'It is snowing', 'It is raining', 'It is windy'],
  question_fr: 'Quel temps fait-il ?',
  options_fr: ['Il fait beau', 'Il neige', 'Il pleut', 'Il y a du vent'],
  answer: 2,
  evidence_sentence: 2,
};
const WHO = {
  question_en: 'Who eats an apple?',
  options_en: ['Paul', 'Luc', 'Anne', 'Marie'],
  question_fr: 'Qui mange une pomme ?',
  options_fr: ['Paul', 'Luc', 'Anne', 'Marie'],
  answer: 3,
  evidence_sentence: 0,
};
const FOUR = { questions: [EAT, DOG, RAIN, WHO] };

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
  tutor = fakeLlm({ reply: FOUR });
  await pool.query('truncate readings restart identity cascade');
  await pool.query(`delete from settings where key = 'reading_band'`);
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
async function addReading(bodyFr = TEXT) {
  const title = `Texte ${++titles}`;
  const { rows: [r] } = await pool.query(
    `insert into readings (source, source_id, cefr_level, title, body_fr)
     values ('storybooks', $1, 'A1', $1, $2) returning id`,
    [title, bodyFr],
  );
  return r.id;
}

const questions = (id, band) => call('GET', `/api/readings/${id}/questions${band ? `?band=${band}` : ''}`);
const saved = async (id) => (await pool.query(
  'select * from reading_questions where reading_id = $1 order by position', [id],
)).rows;

test('questionLangs follows the band rule', () => {
  assert.deepEqual(questionLangs('easy', 4), ['en', 'en', 'en', 'en']);
  assert.deepEqual(questionLangs('stretch', 4), ['en', 'en', 'en', 'fr']);
  assert.deepEqual(questionLangs('hard', 5), ['en', 'en', 'fr', 'fr', 'fr']);
  assert.deepEqual(questionLangs('deep', 3), ['fr', 'fr', 'fr']);
  assert.deepEqual(questionLangs('comfortable', 5), ['en', 'en', 'en', 'en', 'en']);
  assert.deepEqual(questionLangs('hard', 4), ['en', 'en', 'fr', 'fr']);
  assert.deepEqual(questionLangs('stretch', 3), ['en', 'en', 'fr']);
});

test('questions are generated once, saved, and served in the band\'s language mix', async () => {
  const id = await addReading();
  const easy = await questions(id, 'easy');
  assert.equal(easy.status, 200);
  const rows = await saved(id);
  assert.deepEqual(rows.map((r) => [r.position, r.question_fr, r.answer, r.evidence_sentence]), [
    [0, 'Que mange Marie ?', 0, 0], [1, 'Où dort le chien ?', 1, 1], [2, 'Quel temps fait-il ?', 2, 2],
    [3, 'Qui mange une pomme ?', 3, 0],
  ]);
  assert.deepEqual(easy.body.questions[0], {
    id: rows[0].id, position: 0, lang: 'en', question: 'What does Marie eat?',
    options: ['an apple', 'a cake', 'some bread', 'nothing'], answer: 0, evidenceSentence: 0,
  });
  assert.deepEqual(easy.body.questions.map((q) => q.lang), ['en', 'en', 'en', 'en']);
  assert.equal(Object.hasOwn(easy.body, 'offline'), false);

  assert.equal(tutor.calls, 1);
  const [{ messages, opts }] = tutor.log;
  assert.equal(opts.temperature, 0.3);
  assert.equal(opts.timeoutMs, 180000, 'the generation timeout, by default without config.llm');
  assert.equal(messages[0].role, 'system');
  assert.match(messages[0].content, /write 4 multiple-choice questions/);
  assert.match(messages[0].content, /"evidence_sentence"/);
  assert.match(messages[1].content, /0\. Marie mange une pomme\.\n1\. Le chien dort dans le jardin\.\n2\. Il pleut sur la ville\./);
  assert.match(messages[1].content, new RegExp(`Texte ${titles}`));

  const hard = await questions(id, 'hard');
  assert.equal(tutor.calls, 1, 'saved questions are reused for any band');
  assert.deepEqual(hard.body.questions.map((q) => [q.id, q.lang]), rows.map((r, i) => [r.id, i < 2 ? 'en' : 'fr']));
  assert.deepEqual(hard.body.questions[2], {
    id: rows[2].id, position: 2, lang: 'fr', question: 'Quel temps fait-il ?',
    options: ['Il fait beau', 'Il neige', 'Il pleut', 'Il y a du vent'],
    questionEn: 'What is the weather like?', optionsEn: ['It is sunny', 'It is snowing', 'It is raining', 'It is windy'],
    answer: 2, evidenceSentence: 2,
  });

  assert.deepEqual((await questions(id)).body.questions.map((q) => q.lang), ['en', 'en', 'en', 'fr'], 'default band is stretch');
  await pool.query(`insert into settings (key, value) values ('reading_band', '"deep"')`);
  assert.deepEqual((await questions(id)).body.questions.map((q) => q.lang), ['fr', 'fr', 'fr', 'fr'], 'saved reading band');
  assert.equal(tutor.calls, 1);

  assert.deepEqual(await questions(id, 'medium'), { status: 400, body: BAND_ERROR });
  assert.equal((await call('GET', `/api/readings/${id}/questions?band=easy&band=deep`)).status, 400);
  assert.equal((await questions(id + 1, 'easy')).status, 404);
  assert.equal((await questions('abc', 'easy')).status, 400);
  assert.equal(tutor.calls, 1);
});

test('concurrent first requests save one set of questions', async () => {
  const id = await addReading();
  let n = 0;
  const five = [WHO, RAIN, DOG, EAT, WHO];
  const inner = fakeLlm({ reply: () => (n++ === 0 ? FOUR : { questions: five }) });
  // Both requests find nothing saved and ask; the second reply arrives after the first set is saved.
  let bothAsked;
  const asking = new Promise((resolve) => { bothAsked = resolve; });
  let asked = 0;
  tutor = {
    ...inner,
    async chatJson(...args) {
      if (asked++ === 0) {
        await asking;
      } else {
        bothAsked();
        while ((await saved(id)).length === 0) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return inner.chatJson(...args);
    },
  };
  const [a, b] = await Promise.all([questions(id, 'easy'), questions(id, 'easy')]);
  assert.deepEqual([a.status, b.status], [200, 200]);
  assert.equal(inner.calls, 2);
  assert.deepEqual(a.body, b.body);
  const rows = await saved(id);
  assert.deepEqual(a.body.questions.map((q) => q.id), rows.map((r) => r.id));
  assert.deepEqual(rows.map((r) => r.question_fr), FOUR.questions.map((q) => q.question_fr), 'the first saved set, not a mix');
});

test('an invalid reply is retried once, then 502 with the tutor error message, and nothing is saved', async () => {
  const id = await addReading();
  let n = 0;
  tutor = fakeLlm({ reply: () => (n++ === 0 ? { questions: [EAT, { ...DOG, evidence_sentence: 9 }] } : FOUR) });
  const retried = await questions(id, 'easy');
  assert.deepEqual([retried.status, retried.body.questions.length, tutor.calls], [200, 4, 2]);

  const other = await addReading();
  tutor = fakeLlm({ reply: { questions: [EAT, DOG] } });
  assert.deepEqual(await questions(other, 'easy'), { status: 502, body: UNUSABLE });
  assert.equal(tutor.calls, 2);

  tutor = fakeLlm({ reply: 'Here are some questions.' });
  assert.deepEqual(await questions(other, 'easy'), { status: 502, body: UNUSABLE });
  assert.equal(tutor.calls, 2);
  assert.deepEqual(await saved(other), []);
});

test('offline with no saved questions → { questions: [], offline: true }', async () => {
  const id = await addReading();
  tutor = fakeLlm({ healthy: false, reply: FOUR });
  assert.deepEqual(await questions(id, 'easy'), { status: 200, body: { questions: [], offline: true } });
  assert.equal(tutor.calls, 0);

  tutor = fakeLlm({ reply: () => { throw new LlmError('LLM request timed out after 30000 ms'); } });
  assert.deepEqual(await questions(id, 'easy'), { status: 200, body: { questions: [], offline: true } });
  assert.deepEqual(await saved(id), []);

  tutor = fakeLlm({ reply: FOUR });
  assert.equal((await questions(id, 'easy')).body.questions.length, 4);
  tutor = fakeLlm({ healthy: false });
  const offline = await questions(id, 'deep');
  assert.deepEqual([offline.status, offline.body.questions.length, Object.hasOwn(offline.body, 'offline')], [200, 4, false],
    'saved questions are served while offline');
});

test('attempt saves the split score and marks the reading read', async () => {
  const id = await addReading();
  const attempt = (body, readingId = id) => call('POST', `/api/readings/${readingId}/attempt`, body);
  const score = { band: 'hard', correctEn: 2, totalEn: 2, correctFr: 1, totalFr: 2 };

  const first = await attempt(score);
  assert.equal(first.status, 200);
  const { rows: [row] } = await pool.query('select * from reading_attempts where reading_id = $1', [id]);
  const { rows: [reading] } = await pool.query('select read_at from readings where id = $1', [id]);
  assert.deepEqual(first.body, { id: row.id, readAt: reading.read_at.toISOString() });
  assert.deepEqual([row.band, row.correct_en, row.total_en, row.correct_fr, row.total_fr], ['hard', 2, 2, 1, 2]);
  assert.ok(row.finished_at instanceof Date);

  const second = await attempt({ band: 'easy', correctEn: 0, totalEn: 4, correctFr: 0, totalFr: 0 });
  assert.equal(second.status, 200);
  assert.notEqual(second.body.id, first.body.id);
  assert.equal(second.body.readAt, first.body.readAt, 'read_at keeps the first time');

  for (const bad of [
    { ...score, band: 'medium' }, { ...score, band: undefined }, { ...score, band: 3 },
    { ...score, correctEn: -1 }, { ...score, totalFr: 1.5 }, { ...score, totalEn: '2' }, { ...score, correctFr: undefined },
    { ...score, correctEn: 3, totalEn: 2 }, { ...score, correctFr: 3 },
  ]) {
    const res = await attempt(bad);
    assert.equal(res.status, 400, JSON.stringify(bad));
    assert.equal(typeof res.body.error, 'string');
  }
  assert.deepEqual((await attempt({ ...score, band: 'medium' })).body, BAND_ERROR);
  assert.equal((await call('POST', `/api/readings/${id}/attempt`)).status, 400);
  assert.equal((await attempt(score, id + 1)).status, 404);
  assert.equal((await attempt(score, 'abc')).status, 400);
  const { rows: [{ n }] } = await pool.query('select count(*)::int as n from reading_attempts');
  assert.equal(n, 2, 'nothing saved for a rejected attempt');
});
