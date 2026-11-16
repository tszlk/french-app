import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getTestPool } from './helpers/db.js';
import { buildZim } from './helpers/zim-builder.js';
import { makeLemmatizer, parseLexiqueForms } from '../server/readings/lemmas.js';
import {
  STORYWEAVER_LOGIN_FAILED, USER_AGENT, backfillCuratedLemmas, cefrLevel, mostAccessible, runSources, storybookLevels,
  storybooksSource, storyweaverSignIn, storyweaverSource, upsertReading, vikidiaSource, wikisourceSource, withUserAgent,
} from '../server/readings/import.js';

const TSV = [
  'ortho\tlemme\tcgram\tfreqlivres\tfreqfilms2',
  'le\tle\tART:def\t9000\t9000',
  'chat\tchat\tNOM\t50\t50',
  'dort\tdormir\tVER\t80\t80',
  'sur\tsur\tPRE\t3000\t3000',
  'tapis\ttapis\tNOM\t5\t5',
  'il\til\tPRO:per\t8000\t8000',
  'pleut\tpleuvoir\tVER\t20\t20',
].join('\n');
const lz = makeLemmatizer(parseLexiqueForms(TSV));

const fixture = (name) => readFileSync(new URL(`./fixtures/readings/${name}`, import.meta.url), 'utf8');
const SENTENCE = 'Le chat dort sur le tapis.';
const body = (n, sentence = SENTENCE) => Array(n).fill(sentence).join(' ');

function sample(id, overrides = {}) {
  return {
    source: 'vikidia',
    sourceId: id,
    title: `Titre ${id}`,
    bodyFr: body(8), // 48 words
    sourceUrl: `https://fr.vikidia.org/wiki/${id}`,
    credits: 'Contributeurs de Vikidia',
    licence: 'CC BY-SA 3.0',
    licenceUrl: 'https://creativecommons.org/licenses/by-sa/3.0/',
    cefrLevel: 'B1',
    ...overrides,
  };
}

let pool;
before(async () => {
  pool = await getTestPool();
});
after(async () => {
  await pool.end();
});

const row = async (id) => (await pool.query('select * from readings where id = $1', [id])).rows[0];

test('upsertReading inserts with lemmas and word_count, then updates in place by (source, source_id)', async () => {
  const first = await upsertReading(pool, sample('Chat', { names: ['Tapis'] }), lz);
  assert.equal(first.inserted, true);
  const r = await row(first.id);
  assert.equal(r.source, 'vikidia');
  assert.equal(r.source_id, 'Chat');
  assert.equal(r.word_count, 48);
  assert.deepEqual(r.lemmas.slice(0, 6), ['le', 'chat', 'dormir', 'sur', 'le', '']);
  assert.equal(r.licence, 'CC BY-SA 3.0');
  assert.equal(r.cefr_level, 'B1');

  const second = await upsertReading(pool, sample('Chat', { title: 'Le chat', bodyFr: body(9, 'Il pleut sur le chat.'), audioUrl: 'https://x/a.mp3' }), lz);
  assert.deepEqual(second, { id: first.id, inserted: false });
  const updated = await row(first.id);
  assert.equal(updated.title, 'Le chat');
  assert.equal(updated.word_count, 45);
  assert.equal(updated.lemmas[1], 'pleuvoir');
  assert.equal(updated.audio_url, 'https://x/a.mp3');
  const { rows } = await pool.query(`select count(*)::int as n from readings where source_id = 'Chat'`);
  assert.equal(rows[0].n, 1);
});

test('a re-import keeps read_at, look-ups (with their sentence_fr) and questions', async () => {
  const { id } = await upsertReading(pool, sample('Pluie'), lz);
  await pool.query(`update readings set read_at = '2026-11-01T10:00:00Z' where id = $1`, [id]);
  await pool.query(
    `insert into reading_lookups (reading_id, sentence_index, sentence_fr, text) values ($1, 0, 'Il pleut.', 'pleut')`, [id],
  );
  await pool.query(
    `insert into reading_questions (reading_id, position, question_en, options_en, question_fr, options_fr, answer, evidence_sentence)
     values ($1, 0, 'Who?', '{a,b,c,d}', 'Qui ?', '{a,b,c,d}', 1, 0)`, [id],
  );

  const again = await upsertReading(pool, sample('Pluie', { bodyFr: body(10, 'Il pleut sur le tapis.') }), lz);
  assert.equal(again.id, id);
  const r = await row(id);
  assert.equal(r.read_at.toISOString(), '2026-11-01T10:00:00.000Z');
  assert.ok(r.body_fr.startsWith('Il pleut'));
  const { rows: lookups } = await pool.query('select sentence_fr, text from reading_lookups where reading_id = $1', [id]);
  assert.deepEqual(lookups, [{ sentence_fr: 'Il pleut.', text: 'pleut' }]);
  const { rows: questions } = await pool.query('select count(*)::int as n from reading_questions where reading_id = $1', [id]);
  assert.equal(questions[0].n, 1);
});

test('sentences_en: stored when given, kept while the text is unchanged, cleared when it changes', async () => {
  const { id } = await upsertReading(pool, sample('Phrases', { sentencesEn: { 0: 'The cat sleeps on the rug.' } }), lz);
  assert.deepEqual((await row(id)).sentences_en, { 0: 'The cat sleeps on the rug.' });
  await upsertReading(pool, sample('Phrases'), lz);
  assert.deepEqual((await row(id)).sentences_en, { 0: 'The cat sleeps on the rug.' });
  await upsertReading(pool, sample('Phrases', { bodyFr: body(9, 'Il pleut sur le chat.') }), lz);
  assert.deepEqual((await row(id)).sentences_en, {});
});

test('texts under 40 words are skipped', async () => {
  assert.equal(await upsertReading(pool, sample('Court', { bodyFr: body(6) }), lz), null); // 36 words
  assert.equal(await upsertReading(pool, sample('Vide', { bodyFr: '' }), lz), null);
  const { rows } = await pool.query(`select count(*)::int as n from readings where source_id in ('Court', 'Vide')`);
  assert.equal(rows[0].n, 0);
  assert.ok(await upsertReading(pool, sample('Juste', { bodyFr: `${body(6)} Il pleut sur le chat.` }), lz)); // 41 words
});

test('one failing source does not stop the others, and the summary names it', async () => {
  const summary = await runSources(pool, lz, [
    { name: 'a', run: async (emit) => { await emit(sample('a1')); } },
    { name: 'b', run: async () => { throw new Error('login failed'); } },
    { name: 'c', run: async (emit) => { await emit(sample('c1')); } },
  ], () => {});
  assert.deepEqual(summary.map((s) => [s.name, s.count, s.error ?? null]), [['a', 1, null], ['b', 0, 'login failed'], ['c', 1, null]]);
});

test('runSources counts only the readings it stored', async () => {
  const [s] = await runSources(pool, lz, [
    { name: 'mixed', run: async (emit) => { await emit(sample('m1')); await emit(sample('m2', { bodyFr: 'Trop court.' })); } },
  ], () => {});
  assert.deepEqual(s, { name: 'mixed', count: 1 });
});

test('backfillCuratedLemmas fills lemmas for seeded readings', async () => {
  const { rows: [{ id }] } = await pool.query(
    `insert into readings (cefr_level, title, body_fr) values ('A1', 'Le chat', $1) returning id`, [body(2)],
  );
  const n = await backfillCuratedLemmas(pool, lz);
  assert.equal(n, 1);
  const r = await row(id);
  assert.deepEqual(r.lemmas, ['le', 'chat', 'dormir', 'sur', 'le', 'tapis', 'le', 'chat', 'dormir', 'sur', 'le', 'tapis']);
  assert.equal(r.word_count, 12);
  const { rows } = await pool.query(`select count(*)::int as n from readings where source <> 'curated' and lemmas is null`);
  assert.equal(rows[0].n, 0);
});

test('cefrLevel maps each source’s levels', () => {
  assert.deepEqual([null, 1, 2, 3, 4, 5].map((l) => cefrLevel('storybooks', l)), ['A1', 'A1', 'A1', 'A2', 'A2', 'A2']);
  // The live search reply gives level as a string, and also has level 5.
  assert.deepEqual(['1', '2', '3', '4', '5'].map((l) => cefrLevel('storyweaver', l)), ['A1', 'A1', 'A2', 'B1', 'B1']);
  assert.equal(cefrLevel('vikidia'), 'B1');
  assert.equal(cefrLevel('wikisource'), 'B2');
});

test('mostAccessible keeps the texts with the largest share of common lemmas, ties to the shorter', () => {
  // The two most frequent lemmas here are le and il; names have no lemma, so they are not common.
  const texts = [
    { id: 'rare', text: 'Le tapis dort sur le chat.' }, // le le → 2/6
    { id: 'common', text: 'Il le dit. Il le fait.' }, // il le il le → 4/6
    { id: 'names', text: 'Le roi Paul et Marie.' }, // le, roi, '', et, '' → 1/5
    { id: 'common-long', text: 'Il le dit. Il le fait. Il le dit. Il le fait. Il le dit. Il le fait.' }, // 12/18
    { id: 'rare-short', text: 'Le chat dort.' }, // le → 1/3
  ];
  assert.deepEqual(mostAccessible(texts, lz, 2, { common: 2 }).map((t) => t.id), ['common', 'common-long']);
  assert.deepEqual(mostAccessible(texts, lz, 10, { common: 2 }).map((t) => t.id), ['common', 'common-long', 'rare-short', 'rare', 'names']);
});

// ---------- fetchers, with a fake fetch ----------

function fakeFetch(routes) {
  const calls = [];
  const impl = async (url, init = {}) => {
    const headers = new Headers(init.headers);
    calls.push({ url: String(url), method: init.method ?? 'GET', headers, body: init.body ? String(init.body) : null });
    for (const [pattern, reply] of routes) {
      if (typeof pattern === 'string' ? String(url) === pattern : pattern.test(String(url))) {
        const r = typeof reply === 'function' ? await reply(String(url), init, headers) : reply;
        if (r instanceof Response) return r;
        return typeof r === 'string' || r instanceof Uint8Array ? new Response(r) : Response.json(r);
      }
    }
    return new Response('not found', { status: 404 });
  };
  return { impl, calls };
}

function collect(source) {
  const emitted = [];
  return source.run(async (input) => { emitted.push(input); }).then(() => emitted);
}

const ctxFor = (fetchImpl, extra = {}) => ({ fetchImpl, dataDir: os.tmpdir(), env: {}, userAgent: USER_AGENT, lz, sleep: async () => {}, log: () => {}, ...extra });

test('storybooks pairs French and English files by number, with level and audio', async () => {
  const gh = 'https://api.github.com/repos/global-asp/sbc-source/contents';
  const listing = (lang, names) => names.map((name) => ({ name, type: 'file', download_url: `https://raw.example/${lang}/${name}` }));
  const nc = fixture('storybooks-fr.md').replace('[CC-BY]', '[CC-BY-NC]');
  const { impl, calls } = fakeFetch([
    [`${gh}/fr`, listing('fr', ['0001_un-homme-très-grand.md', '0002_regardez.md', '0003_sans-anglais.md'])],
    [`${gh}/en`, listing('en', ['0001_a-very-tall-man.md', '0002_look.md'])],
    ['https://raw.example/fr/0001_un-homme-très-grand.md', fixture('storybooks-fr.md')],
    ['https://raw.example/en/0001_a-very-tall-man.md', fixture('storybooks-en.md')],
    ['https://raw.example/fr/0002_regardez.md', nc],
    ['https://raw.example/fr/0003_sans-anglais.md', fixture('storybooks-fr.md')],
    ['https://storybookscanada.ca/stories/fr/', '<a href="/stories/fr/0001/">x</a><a href="/stories/fr/level2">Level 2</a><a href="/stories/fr/0003/">y</a><a href="/stories/fr/level4">Level 4</a>'],
    [/gitlab\.com\/api\/v4\/projects\/global-asp%2Fgsn-audio\/repository\/tree\?path=fr\/0001$/, [
      { name: 'mp3', type: 'tree', path: 'fr/0001/mp3' },
      { name: 'fr-0001_tall.mp3', type: 'blob', path: 'fr/0001/fr-0001_tall.mp3' },
    ]],
  ]);
  const out = await collect(storybooksSource(ctxFor(impl)));
  assert.equal(out.length, 2, 'the CC BY-NC story is skipped');
  const [tall, third] = out;
  assert.equal(tall.source, 'storybooks');
  assert.equal(tall.sourceId, '0001');
  assert.equal(tall.title, 'Un homme très grand');
  assert.ok(tall.bodyFr.startsWith('Sa houe était trop courte.'));
  assert.ok(tall.bodyEn.startsWith('His hoe was too short.'));
  assert.equal(tall.sentencesEn, undefined);
  assert.equal(tall.sourceLevel, 'Storybooks 2');
  assert.equal(tall.cefrLevel, 'A1');
  assert.equal(tall.audioUrl, 'https://gitlab.com/global-asp/gsn-audio/-/raw/master/fr/0001/fr-0001_tall.mp3');
  assert.equal(tall.sourceUrl, 'https://storybookscanada.ca/stories/fr/0001/');
  assert.equal(third.sourceUrl, 'https://storybookscanada.ca/stories/fr/0003/');
  assert.equal(tall.licence, 'CC BY 4.0');
  assert.equal(tall.licenceUrl, 'https://creativecommons.org/licenses/by/4.0/');
  assert.match(tall.credits, /Cornelius Gulere/);
  assert.equal(third.bodyEn, null);
  assert.equal(third.audioUrl, null);
  assert.equal(third.cefrLevel, 'A2');
  assert.ok(calls.every((c) => c.headers.get('user-agent') === USER_AGENT));
});

test('storybooks keeps a story whose audio cannot be listed, without audio', async () => {
  const gh = 'https://api.github.com/repos/global-asp/sbc-source/contents';
  const logs = [];
  const { impl } = fakeFetch([
    [`${gh}/fr`, [{ name: '0001_grand.md', type: 'file', download_url: 'https://raw.example/fr/0001.md' }]],
    [`${gh}/en`, []],
    ['https://raw.example/fr/0001.md', fixture('storybooks-fr.md')],
    [/gitlab\.com/, () => new Response('Retry later', { status: 429 })],
  ]);
  const out = await collect(storybooksSource(ctxFor(impl, { log: (m) => logs.push(m) })));
  assert.equal(out.length, 1);
  assert.equal(out[0].audioUrl, undefined, 'unknown, not "no audio"');
  assert.ok(logs.some((m) => /audio.*HTTP 429/.test(m)), logs.join('\n'));
});

test('a re-import with unknown audio keeps the stored audio_url; null clears it', async () => {
  const { id } = await upsertReading(pool, sample('Son', { audioUrl: 'https://x/son.mp3' }), lz);
  await upsertReading(pool, sample('Son', { audioUrl: undefined }), lz);
  assert.equal((await row(id)).audio_url, 'https://x/son.mp3');
  await upsertReading(pool, sample('Son', { audioUrl: null }), lz);
  assert.equal((await row(id)).audio_url, null);
});

test('storybookLevels reads each story’s level from a listing page', () => {
  const html = '<option value="/stories/fr/level1">Niveau 1</option>'
    + '<a href="/s/stories/fr/0089/">a</a><a href="/s/stories/fr/0089/"><h3>A</h3></a><a href="/s/stories/fr/level2">Niveau 2</a>'
    + '<a href="/s/stories/fr/0001/">b</a><a href="/s/stories/fr/level5">Niveau 5</a>';
  assert.deepEqual([...storybookLevels(html)], [['0089', 2], ['0001', 5]]);
  assert.equal(storybookLevels('<title>One moment, please...</title>').size, 0);
});

const SW = 'https://storyweaver.org.in';
const swPage = (pageType, pagePostion, html) => ({ pageId: pagePostion, pagePostion, pageType, isLastStoryPage: false, html });

// Credentials it accepts: moi@example.com / "secret pw" (any case for the email).
function storyweaver({ loginEmail = 'Moi@Example.com', emptySlug = null } = {}) {
  const books = Array.from({ length: 30 }, (_, i) => ({ slug: `livre-${i}`, title: `Livre ${i}`, level: String((i % 4) + 1) }));
  return fakeFetch([
    [`${SW}/node/api/v1/users/sign_in`, (url, init) => {
      const { user } = JSON.parse(init.body);
      if (user?.email?.toLowerCase() !== 'moi@example.com' || user.password !== 'secret pw') {
        return Response.json({ error: 'Invalid email or password.' }, { status: 401 });
      }
      return new Response(JSON.stringify({ user: { id: 7, email: loginEmail, firstName: 'Moi', lastName: '' } }), {
        headers: [['content-type', 'application/json'], ['set-cookie', '_session_id=abc; path=/; HttpOnly']],
      });
    }],
    [/books-search\?languages\[\]=French&sort=Most%20Read&per_page=24&page=(\d+)$/, (url) => {
      const page = Number(url.match(/page=(\d+)$/)[1]);
      return { data: books.slice((page - 1) * 24, page * 24), metadata: { page, perPage: 24, totalPages: 2 } };
    }],
    [/\/api\/v1\/stories\/(livre-\d+)\/read$/, (url, init, headers) => {
      if (!headers.get('cookie')?.includes('_session_id=abc')) return Response.json({ ok: false }, { status: 401 });
      const slug = url.match(/stories\/([^/]+)\/read$/)[1];
      const story = slug === emptySlug ? [] : [swPage('StoryPage', 2, `<p>${body(5, 'Il pleut sur le chat.')}</p><div class="page_number">2/3</div>`),
        swPage('StoryPage', 3, `<p>${body(5)}</p><div class="page_number">3/3</div>`)];
      return { ok: true, data: { slug, level: '1', authors: [{ name: 'Sak Untala', id: 1, slug: '1-sak' }], pages: [
        swPage('FrontCoverPage', 1, `<p>Livre ${slug}</p><p>Author: Parismita</p><p>Translator: Sak Untala</p>`),
        ...story,
        swPage('BackCoverPage', 4, '<p>Pratham Books goes digital.</p>'),
      ] } };
    }],
  ]);
}

const swEnv = (extra = {}) => ({ STORYWEAVER_EMAIL: 'moi@example.com', STORYWEAVER_PASSWORD: 'secret pw', ...extra });

test('storyweaver signs in with JSON, reads each story with the session cookie and honours STORYWEAVER_LIMIT', async () => {
  const { impl, calls } = storyweaver();
  const out = await collect(storyweaverSource(ctxFor(impl, { env: swEnv({ STORYWEAVER_LIMIT: '26' }) })));
  assert.equal(out.length, 26);
  const [login] = calls;
  assert.equal(login.url, `${SW}/node/api/v1/users/sign_in`);
  assert.equal(login.method, 'POST');
  assert.equal(login.headers.get('content-type'), 'application/json');
  assert.deepEqual(JSON.parse(login.body), { user: { email: 'moi@example.com', password: 'secret pw' } });
  assert.equal(calls.filter((c) => c.url.includes('books-search')).length, 2);
  assert.equal(calls.filter((c) => c.url.endsWith('/read')).length, 26);
  for (const c of calls.slice(1)) assert.match(c.headers.get('cookie') ?? '', /_session_id=abc/, c.url);
  const [first] = out;
  assert.equal(first.source, 'storyweaver');
  assert.equal(first.sourceId, 'livre-0');
  assert.equal(first.title, 'Livre 0');
  assert.equal(first.bodyFr, `${body(5, 'Il pleut sur le chat.')}\n\n${body(5)}`);
  assert.equal(first.credits, 'Texte : Parismita · Traduction : Sak Untala');
  assert.equal(first.sourceLevel, 'StoryWeaver 1');
  assert.equal(first.cefrLevel, 'A1');
  assert.equal(out[3].cefrLevel, 'B1');
  assert.equal(first.sourceUrl, 'https://storyweaver.org.in/en/stories/livre-0');
  assert.equal(first.licence, 'CC BY 4.0');
  assert.ok(calls.every((c) => c.headers.get('user-agent') === USER_AGENT));
});

test('storyweaver defaults to 300 books and skips a story without text', async () => {
  const logs = [];
  const { impl, calls } = storyweaver({ emptySlug: 'livre-4' });
  const out = await collect(storyweaverSource(ctxFor(impl, { env: swEnv(), log: (m) => logs.push(m) })));
  assert.equal(out.length, 29, 'every listed book under the default limit, but the empty one');
  assert.ok(!out.some((r) => r.sourceId === 'livre-4'));
  assert.ok(logs.some((m) => m.includes('skipped livre-4')), logs.join('\n'));
  assert.equal(calls.filter((c) => c.url.includes('books-search')).length, 2, 'stops at totalPages');
});

test('storyweaver login failure has the exact message', async () => {
  for (const [env, options] of [[swEnv({ STORYWEAVER_PASSWORD: 'wrong' }), {}], [swEnv(), { loginEmail: 'someone-else@example.com' }]]) {
    const { impl, calls } = storyweaver(options);
    await assert.rejects(collect(storyweaverSource(ctxFor(impl, { env }))), { message: STORYWEAVER_LOGIN_FAILED });
    assert.equal(calls.length, 1, 'nothing else is fetched');
  }
  assert.equal(STORYWEAVER_LOGIN_FAILED, 'StoryWeaver: login failed — check STORYWEAVER_EMAIL / STORYWEAVER_PASSWORD in .env');
});

test('storyweaverSignIn: null for rejected credentials; its session sends the cookie to StoryWeaver only', async () => {
  const { impl, calls } = storyweaver();
  const http = withUserAgent(impl);
  assert.equal(await storyweaverSignIn(http, 'moi@example.com', 'wrong'), null);
  const request = await storyweaverSignIn(http, 'MOI@example.com', 'secret pw');
  assert.equal(typeof request, 'function');
  await request('/api/v1/stories/livre-1/read');
  await request('https://example.org/elsewhere');
  await request('https://storyweaver.org.in.example.org/x');
  const [toSw, elsewhere, lookalike] = calls.slice(-3);
  assert.match(toSw.headers.get('cookie') ?? '', /_session_id=abc/);
  assert.equal(elsewhere.headers.get('cookie'), null);
  assert.equal(lookalike.headers.get('cookie'), null);
});

test('wikisource fetches each classic through the parse API', async () => {
  const fable = fixture('wikisource-perrault.html');
  const { impl, calls } = fakeFetch([
    [/action=parse&page=Contes_de_Perrault_\(%C3%A9d\._1902\)%2FLe_petit_Chaperon_rouge&prop=text&format=json&formatversion=2$/, { parse: { title: 'x', text: fable } }],
    [/page=Manquant/, { error: { code: 'missingtitle', info: 'The page you specified doesn’t exist.' } }],
  ]);
  const logs = [];
  const classics = [
    { title: 'Contes_de_Perrault_(éd._1902)/Le_petit_Chaperon_rouge', author: 'Charles Perrault' },
    { title: 'Manquant', author: 'Personne' },
  ];
  const out = await collect(wikisourceSource(ctxFor(impl, { classics, log: (m) => logs.push(m) })));
  assert.equal(out.length, 1);
  const [r] = out;
  assert.equal(r.source, 'wikisource');
  assert.equal(r.sourceId, 'Contes_de_Perrault_(éd._1902)/Le_petit_Chaperon_rouge');
  assert.equal(r.title, 'Le petit Chaperon rouge');
  assert.equal(r.credits, 'Charles Perrault');
  assert.equal(r.cefrLevel, 'B2');
  assert.equal(r.licence, 'Domaine public');
  assert.equal(r.licenceUrl, 'https://fr.wikisource.org/wiki/Wikisource:Droit_d%E2%80%99auteur');
  assert.equal(r.sourceUrl, 'https://fr.wikisource.org/wiki/Contes_de_Perrault_(%C3%A9d._1902)/Le_petit_Chaperon_rouge');
  assert.ok(r.bodyFr.startsWith('Il était une fois'));
  assert.ok(logs.some((m) => m.includes('Manquant')), logs.join('\n'));
  assert.equal(calls.length, 2);
});

test('wikisource waits and retries when the API says too many requests', async () => {
  let n = 0;
  const waits = [];
  const { impl } = fakeFetch([
    [/action=parse/, () => (++n === 1
      ? new Response('You are making too many requests to the API.', { status: 429, headers: { 'retry-after': '7' } })
      : Response.json({ parse: { text: `<p>${body(8)}</p>` } }))],
  ]);
  const out = await collect(wikisourceSource(ctxFor(impl, { classics: [{ title: 'A/B', author: 'X' }], sleep: async (ms) => { waits.push(ms); } })));
  assert.equal(out.length, 1);
  assert.deepEqual(waits, [7000]);
});

test('a source fails when every one of its items fails', async () => {
  const { impl } = fakeFetch([]);
  await assert.rejects(collect(wikisourceSource(ctxFor(impl, { classics: [{ title: 'A', author: 'X' }, { title: 'B', author: 'Y' }] }))),
    /every item failed.*HTTP 404/);
});

test('seed/classics.json lists at least 40 modern-spelling Wikisource edition subpages', async () => {
  const classics = JSON.parse(await readFile(new URL('../seed/classics.json', import.meta.url), 'utf8'));
  assert.ok(classics.length >= 40 && classics.length <= 100, String(classics.length));
  assert.equal(new Set(classics.map((c) => c.title)).size, classics.length, 'no duplicates');
  for (const c of classics) {
    assert.ok(c.title.includes('/'), `${c.title} is an edition subpage`);
    assert.ok(!/Barbin|ſ/.test(c.title), c.title);
    assert.ok(!c.title.includes(' '), `${c.title} is written with underscores`);
    assert.ok(c.author, c.title);
  }
});

test('vikidia picks the newest nopic ZIM, keeps the VIKIDIA_LIMIT most accessible articles', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'vikidia-'));
  try {
    const article = (url, sentence) => ({ ns: 'C', url, title: url.replaceAll('_', ' '), mime: 'text/html', content: `<div class="mw-parser-output"><p>${body(8, sentence)}</p></div>` });
    const zim = buildZim([
      article('Chat', 'Le chat dort sur le tapis.'),
      article('Il_pleut', 'Il pleut sur le chat.'),
      article('Tapis', 'Un tapis persan orne le salon.'),
      { ns: 'C', url: 'Court', title: 'Court', mime: 'text/html', content: '<p>Trop court.</p>' },
    ]);
    const listing = '<a href="vikidia_fr_all_maxi_2026-09.zim">m</a><a href="vikidia_fr_all_nopic_2026-05.zim">a</a><a href="vikidia_fr_all_nopic_2026-09.zim">b</a>';
    const { impl, calls } = fakeFetch([
      ['https://download.kiwix.org/zim/vikidia/', listing],
      ['https://download.kiwix.org/zim/vikidia/vikidia_fr_all_nopic_2026-09.zim', () => new Response(zim)],
    ]);
    const out = await collect(vikidiaSource(ctxFor(impl, { dataDir, env: { VIKIDIA_LIMIT: '2' } })));
    assert.deepEqual(out.map((r) => r.sourceId).sort(), ['Chat', 'Il_pleut']);
    const chat = out.find((r) => r.sourceId === 'Chat');
    assert.equal(chat.source, 'vikidia');
    assert.equal(chat.title, 'Chat');
    assert.equal(chat.sourceUrl, 'https://fr.vikidia.org/wiki/Chat');
    assert.equal(chat.credits, 'Contributeurs de Vikidia');
    assert.equal(chat.licence, 'CC BY-SA 3.0');
    assert.equal(chat.licenceUrl, 'https://creativecommons.org/licenses/by-sa/3.0/');
    assert.equal(chat.cefrLevel, 'B1');
    assert.ok(calls.every((c) => c.headers.get('user-agent') === USER_AGENT));

    const again = await collect(vikidiaSource(ctxFor(fakeFetch([]).impl, { dataDir })));
    assert.equal(again.length, 3, 'offline, the ZIM already in data/ is used; default limit 1500');
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
