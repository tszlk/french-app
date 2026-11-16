import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { downloadOnce } from '../importers.js';
import { textLemmas } from './lemmas.js';
import { openZim } from './zim.js';
import { parseStorybook } from './sources/storybooks.js';
import { parseStoryweaverRead } from './sources/storyweaver.js';
import { vikidiaArticle } from './sources/vikidia.js';
import { wikisourceText } from './sources/wikisource.js';

export const USER_AGENT = 'Carnet/0.1 (personal French learning app)';
export const MIN_WORDS = 40;
export const REQUEST_TIMEOUT_MS = 30_000;
export const STORYWEAVER_LIMIT = 300;
export const VIKIDIA_LIMIT = 1500;
export const COMMON_LEMMAS = 3000;
export const STORYWEAVER_LOGIN_FAILED = 'StoryWeaver: login failed — check STORYWEAVER_EMAIL / STORYWEAVER_PASSWORD in .env';

const CC_BY = { licence: 'CC BY 4.0', licenceUrl: 'https://creativecommons.org/licenses/by/4.0/' };
const RETRY_STATUSES = new Set([429, 503]);
const MAX_RETRIES = 4;
const MAX_RETRY_WAIT_MS = 60_000;
const CLASSICS = new URL('../../seed/classics.json', import.meta.url);

// ---------- database ----------

// Only text and metadata are updated: read_at, look-ups and questions stay. Cached sentence
// translations stay too, unless the source gives new ones or the text changed under them; so does
// audio_url when the input's is undefined (unknown this time) rather than null (none).
const UPSERT = `
  insert into readings (source, source_id, cefr_level, title, body_fr, body_en, sentences_en, source_url, credits,
                        licence, licence_url, source_level, audio_url, lemmas, word_count)
  values ($1, $2, $3, $4, $5, $6, coalesce($7::jsonb, '{}'), $8, $9, $10, $11, $12, $13, $14, $15)
  on conflict (source, source_id) where source <> 'curated' do update set
    cefr_level = excluded.cefr_level,
    title = excluded.title,
    body_fr = excluded.body_fr,
    body_en = excluded.body_en,
    sentences_en = case
      when $7::jsonb is not null then excluded.sentences_en
      when readings.body_fr = excluded.body_fr then readings.sentences_en
      else '{}' end,
    source_url = excluded.source_url,
    credits = excluded.credits,
    licence = excluded.licence,
    licence_url = excluded.licence_url,
    source_level = excluded.source_level,
    audio_url = case when $16 then readings.audio_url else excluded.audio_url end,
    lemmas = excluded.lemmas,
    word_count = excluded.word_count
  returning id, (xmax = 0) as inserted`;

// Stores one imported text; null when it is under MIN_WORDS words.
export async function upsertReading(pool, input, lz) {
  const lemmas = textLemmas(input.bodyFr ?? '', lz, { names: input.names ?? [] });
  if (lemmas.length < MIN_WORDS) return null;
  const sentencesEn = input.sentencesEn ? JSON.stringify({ ...input.sentencesEn }) : null;
  const { rows: [r] } = await pool.query(UPSERT, [
    input.source, input.sourceId, input.cefrLevel, input.title, input.bodyFr, input.bodyEn ?? null, sentencesEn,
    input.sourceUrl, input.credits, input.licence, input.licenceUrl, input.sourceLevel ?? null, input.audioUrl ?? null,
    lemmas, lemmas.length, input.audioUrl === undefined,
  ]);
  return { id: r.id, inserted: r.inserted };
}

// Runs each source in turn; a source that throws is reported and the next one still runs.
export async function runSources(pool, lz, sources, log) {
  const summary = [];
  for (const { name, run } of sources) {
    let count = 0;
    const emit = async (input) => {
      if (await upsertReading(pool, input, lz)) count++;
    };
    log(`${name}: importing…`);
    try {
      await run(emit);
      summary.push({ name, count });
      log(`${name}: ${count} readings`);
    } catch (err) {
      summary.push({ name, count, error: err.message });
      log(`${name}: failed after ${count} readings — ${err.message}`);
    }
  }
  return summary;
}

// Curated readings come from the seed, which has no lemmas; recomputed each run since a reseed may
// have changed their text.
export async function backfillCuratedLemmas(pool, lz) {
  const { rows } = await pool.query(`select id, body_fr from readings where source = 'curated' order by id`);
  for (const { id, body_fr: bodyFr } of rows) {
    const lemmas = textLemmas(bodyFr, lz);
    await pool.query('update readings set lemmas = $2, word_count = $3 where id = $1', [id, lemmas, lemmas.length]);
  }
  return rows.length;
}

// ---------- levels and ranking ----------

export function cefrLevel(source, level) {
  const n = Number(level);
  switch (source) {
    case 'storybooks': return n >= 3 ? 'A2' : 'A1';
    case 'storyweaver': return n >= 4 ? 'B1' : n === 3 ? 'A2' : 'A1';
    case 'vikidia': return 'B1';
    case 'wikisource': return 'B2';
    default: throw new Error(`No CEFR mapping for source ${source}`);
  }
}

// The `limit` texts with the largest share of tokens whose lemma is among the `common` most frequent
// ones; ties go to the shorter text. Names and numbers have no lemma, so they do not count as common:
// otherwise lists of names (biography stubs) would rank first.
export function mostAccessible(texts, lz, limit, { common = COMMON_LEMMAS } = {}) {
  const top = lz.topLemmas(common);
  return texts
    .map((t) => {
      const lemmas = textLemmas(t.text, lz);
      const hits = lemmas.filter((l) => top.has(l)).length;
      return { t, share: lemmas.length ? hits / lemmas.length : 0, size: lemmas.length };
    })
    .sort((a, b) => b.share - a.share || a.size - b.size)
    .slice(0, limit)
    .map(({ t }) => t);
}

// ---------- requests ----------

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const withUserAgent = (fetchImpl = fetch, userAgent = USER_AGENT) =>
  (url, init = {}) => fetchImpl(url, { ...init, headers: { ...init.headers, 'User-Agent': userAgent } });

// fetch with the User-Agent and a timeout; 429 and 503 are retried after Retry-After (or a backoff).
function httpClient({ fetchImpl = fetch, userAgent = USER_AGENT, sleep = defaultSleep }) {
  return async (url, init = {}) => {
    for (let attempt = 0; ; attempt++) {
      const res = await fetchImpl(url, {
        ...init,
        headers: { ...init.headers, 'User-Agent': userAgent },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!RETRY_STATUSES.has(res.status) || attempt === MAX_RETRIES) return res;
      await res.body?.cancel();
      const after = Number(res.headers.get('retry-after'));
      await sleep(Math.min(MAX_RETRY_WAIT_MS, after > 0 ? after * 1000 : 5000 * 2 ** attempt));
    }
  };
}

async function ok(res, url) {
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`${url}: HTTP ${res.status}`);
  }
  return res;
}

const getText = async (http, url, init) => (await ok(await http(url, init), url)).text();
const getJson = async (http, url, init) => (await ok(await http(url, init), url)).json();

// Runs work on each item; a failed item is logged and skipped, but a source whose every item failed
// has failed.
async function eachItem(items, log, label, work) {
  let failed = 0;
  let last;
  for (const item of items) {
    try {
      await work(item);
    } catch (err) {
      failed++;
      last = err;
      log(`  skipped ${label(item)}: ${err.message}`);
    }
  }
  if (items.length > 0 && failed === items.length) throw new Error(`every item failed (last: ${last.message})`);
}

const wikiPath = (title) => encodeURIComponent(title.replaceAll(' ', '_')).replaceAll('%2F', '/');
const limitOf = (value, fallback) => {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

function context(ctx) {
  return { http: httpClient(ctx), log: ctx.log ?? (() => {}), env: ctx.env ?? {} };
}

// ---------- Storybooks Canada ----------

const SBC_CONTENTS = 'https://api.github.com/repos/global-asp/sbc-source/contents';
const SBC_LISTING = 'https://storybookscanada.ca/stories/fr/';
// storybookscanada.ca answers scripts with a bot check; its sister site from the same project
// (Global Storybooks, same story numbers and levels) is plain HTML on GitHub.
const SBC_LISTING_MIRROR = 'https://raw.githubusercontent.com/global-asp/storybooks-quebec/master/stories/fr/index.html';
const SBC_AUDIO_TREE = 'https://gitlab.com/api/v4/projects/global-asp%2Fgsn-audio/repository/tree?path=fr/';
const SBC_AUDIO_RAW = 'https://gitlab.com/global-asp/gsn-audio/-/raw/master/fr/';

// Story number → level, from a Global Storybooks listing page: each story's links are followed by
// a link to its level page (…/stories/fr/level2).
export function storybookLevels(html) {
  const levels = new Map();
  let current = null;
  for (const m of html.matchAll(/stories\/fr\/(?:(\d{4})\/|level(\d)\b)/g)) {
    if (m[1]) current = m[1];
    else if (current && !levels.has(current)) levels.set(current, Number(m[2]));
  }
  return levels;
}

async function storybookLevelMap(http, log) {
  for (const url of [SBC_LISTING, SBC_LISTING_MIRROR]) {
    try {
      const levels = storybookLevels(await getText(http, url));
      if (levels.size) return levels;
    } catch (err) {
      log(`  storybooks levels: ${err.message}`);
    }
  }
  return new Map();
}

const byNumber = (files) => new Map(files
  .filter((f) => f.type === 'file' && /^\d{4}.*\.md$/.test(f.name))
  .map((f) => [f.name.slice(0, 4), f]));

// The story's recording; null when it has none, undefined when GitLab cannot list it (it
// rate-limits), so the story is still imported and keeps any recording found before.
async function storybookAudio(http, number, log) {
  const url = `${SBC_AUDIO_TREE}${number}`;
  try {
    const res = await http(url);
    if (res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    const entries = await (await ok(res, url)).json();
    const mp3 = entries.find((e) => e.type === 'blob' && e.name.endsWith('.mp3'));
    return mp3 ? `${SBC_AUDIO_RAW}${number}/${encodeURIComponent(mp3.name)}` : null;
  } catch (err) {
    log(`  story ${number}: audio unknown (${err.message})`);
    return undefined;
  }
}

export function storybooksSource(ctx) {
  const { http, log } = context(ctx);
  return {
    name: 'storybooks',
    async run(emit) {
      const fr = byNumber(await getJson(http, `${SBC_CONTENTS}/fr`));
      const en = byNumber(await getJson(http, `${SBC_CONTENTS}/en`));
      const levels = await storybookLevelMap(http, log);
      await eachItem([...fr].sort(([a], [b]) => a.localeCompare(b)), log, ([n]) => `story ${n}`, async ([number, file]) => {
        const story = parseStorybook(await getText(http, file.download_url));
        if (story.licence !== CC_BY.licence) {
          log(`  skipped story ${number}: licence ${story.licence || 'unknown'}`);
          return;
        }
        const english = en.has(number) ? parseStorybook(await getText(http, en.get(number).download_url)) : null;
        const level = levels.get(number) ?? null;
        await emit({
          source: 'storybooks',
          sourceId: number,
          title: story.title,
          bodyFr: story.text,
          bodyEn: english?.text || null,
          sourceUrl: `${SBC_LISTING}${number}/`,
          credits: story.credits,
          ...CC_BY,
          sourceLevel: level ? `Storybooks ${level}` : null,
          audioUrl: await storybookAudio(http, number, log),
          cefrLevel: cefrLevel('storybooks', level),
        });
      });
    },
  };
}

// ---------- StoryWeaver ----------

const SW = 'https://storyweaver.org.in';

function cookieJar() {
  const cookies = new Map();
  return {
    take(res) {
      for (const line of res.headers.getSetCookie?.() ?? []) {
        const [pair] = line.split(';');
        const eq = pair.indexOf('=');
        if (eq > 0) cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
      }
    },
    header: () => [...cookies].map(([k, v]) => `${k}=${v}`).join('; '),
  };
}

// Requests to StoryWeaver (paths are relative to it) with its session cookie; no other origin gets it.
function storyweaverSession(http) {
  const jar = cookieJar();
  return async (url, init = {}) => {
    const href = new URL(url, SW);
    const own = href.origin === SW;
    const headers = { Accept: 'application/json', ...init.headers };
    if (own && jar.header()) headers.Cookie = jar.header();
    const res = await http(href.href, { ...init, headers });
    if (own) jar.take(res);
    return res;
  };
}

// Signs in and returns the logged-in session's request function; null when StoryWeaver turns the
// email or password down.
export async function storyweaverSignIn(http, email, password) {
  const request = storyweaverSession(http);
  const url = '/node/api/v1/users/sign_in';
  const res = await request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user: { email, password } }),
  });
  if (res.status === 401) {
    await res.body?.cancel();
    return null;
  }
  const reply = await (await ok(res, url)).json().catch(() => null);
  const signedIn = typeof reply?.user?.email === 'string' && reply.user.email.toLowerCase() === email.toLowerCase();
  return signedIn ? request : null;
}

export function storyweaverSource(ctx) {
  const { http, log, env } = context(ctx);
  return {
    name: 'storyweaver',
    async run(emit) {
      const email = env.STORYWEAVER_EMAIL;
      const password = env.STORYWEAVER_PASSWORD;
      if (!email || !password) throw new Error(STORYWEAVER_LOGIN_FAILED);
      const limit = limitOf(env.STORYWEAVER_LIMIT, STORYWEAVER_LIMIT);
      const request = await storyweaverSignIn(http, email, password);
      if (!request) throw new Error(STORYWEAVER_LOGIN_FAILED);
      const json = async (url) => (await ok(await request(url), url)).json();

      const books = [];
      for (let page = 1; books.length < limit; page++) {
        const reply = await json(`/api/v1/books-search?languages[]=French&sort=Most%20Read&per_page=24&page=${page}`);
        const data = Array.isArray(reply.data) ? reply.data : [];
        books.push(...data);
        const pages = reply.metadata?.totalPages ?? reply.metadata?.total_pages;
        if (data.length === 0 || (pages && page >= pages)) break;
      }

      await eachItem(books.slice(0, limit), log, (b) => b.slug, async (book) => {
        const story = parseStoryweaverRead(await json(`/api/v1/stories/${encodeURIComponent(book.slug)}/read`));
        if (!story.text) throw new Error('no story text');
        await emit({
          source: 'storyweaver',
          sourceId: book.slug,
          title: book.title || story.title || book.slug,
          bodyFr: story.text,
          sourceUrl: `${SW}/en/stories/${book.slug}`,
          credits: story.credits,
          ...CC_BY,
          sourceLevel: book.level ? `StoryWeaver ${book.level}` : null,
          cefrLevel: cefrLevel('storyweaver', book.level),
        });
      });
    },
  };
}

// ---------- Vikidia ----------

const KIWIX = 'https://download.kiwix.org/zim/vikidia/';
const VIKIDIA_FILE = /^vikidia_fr_all_nopic_[\w-]+\.zim$/;

// The newest nopic file on Kiwix, downloaded once into dataDir; when Kiwix cannot be reached, the
// newest one already there.
async function vikidiaFile(http, ctx, log) {
  let url;
  try {
    const listing = await getText(http, KIWIX);
    const names = [...listing.matchAll(/href="([^"]+)"/g)].map((m) => m[1]).filter((n) => VIKIDIA_FILE.test(n)).sort();
    if (!names.length) throw new Error(`${KIWIX} lists no vikidia_fr_all_nopic file`);
    url = new URL(names.at(-1), KIWIX).href;
  } catch (err) {
    const local = (await readdir(ctx.dataDir).catch(() => [])).filter((n) => VIKIDIA_FILE.test(n)).sort();
    if (!local.length) throw err;
    log(`  vikidia: ${err.message}; using ${local.at(-1)}`);
    return path.join(ctx.dataDir, local.at(-1));
  }
  const { file, downloaded } = await downloadOnce(url, ctx.dataDir, { fetchImpl: withUserAgent(ctx.fetchImpl, ctx.userAgent) });
  log(`  vikidia: ${downloaded ? 'downloaded' : 'using'} ${file}`);
  return file;
}

export function vikidiaSource(ctx) {
  const { http, log, env } = context(ctx);
  return {
    name: 'vikidia',
    async run(emit) {
      const zim = await openZim(await vikidiaFile(http, ctx, log));
      const candidates = [];
      try {
        for await (const entry of zim.articles()) {
          const article = vikidiaArticle(entry);
          if (article) candidates.push({ url: entry.url, ...article });
        }
      } finally {
        await zim.close();
      }
      const limit = limitOf(env.VIKIDIA_LIMIT, VIKIDIA_LIMIT);
      log(`  vikidia: ${candidates.length} usable articles, keeping the ${Math.min(limit, candidates.length)} most accessible`);
      for (const a of mostAccessible(candidates, ctx.lz, limit)) {
        await emit({
          source: 'vikidia',
          sourceId: a.url,
          title: a.title,
          bodyFr: a.text,
          sourceUrl: `https://fr.vikidia.org/wiki/${wikiPath(a.url)}`,
          credits: 'Contributeurs de Vikidia',
          licence: 'CC BY-SA 3.0',
          licenceUrl: 'https://creativecommons.org/licenses/by-sa/3.0/',
          cefrLevel: cefrLevel('vikidia'),
        });
      }
    },
  };
}

// ---------- Wikisource ----------

export function wikisourceSource(ctx) {
  const { http, log } = context(ctx);
  return {
    name: 'wikisource',
    async run(emit) {
      const classics = ctx.classics ?? JSON.parse(await readFile(CLASSICS, 'utf8'));
      await eachItem(classics, log, (c) => c.title, async ({ title, author }) => {
        const url = `https://fr.wikisource.org/w/api.php?action=parse&page=${encodeURIComponent(title)}&prop=text&format=json&formatversion=2`;
        const reply = await getJson(http, url);
        if (!reply.parse) throw new Error(reply.error?.info ?? reply.error?.code ?? 'no parse output');
        await emit({
          source: 'wikisource',
          sourceId: title,
          title: title.split('/').at(-1).replaceAll('_', ' '),
          bodyFr: wikisourceText(reply.parse.text),
          sourceUrl: `https://fr.wikisource.org/wiki/${wikiPath(title)}`,
          credits: author,
          licence: 'Domaine public',
          licenceUrl: 'https://fr.wikisource.org/wiki/Wikisource:Droit_d%E2%80%99auteur',
          cefrLevel: cefrLevel('wikisource'),
        });
      });
    },
  };
}
