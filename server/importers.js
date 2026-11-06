import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { PassThrough, Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { StringDecoder } from 'node:string_decoder';
import bz2 from 'unbzip2-stream';

export const GLOSS_BATCH = 50;
export const EXAMPLE_MIN_WORDS = 4;
export const EXAMPLE_MAX_WORDS = 12;

// ---------- files ----------

export const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
export const DOWNLOAD_STALL_MS = 60_000;

// Downloads url into dir under its own file name, unless that file is already there. Fails when
// the whole download takes longer than timeoutMs or no data arrives for stallMs.
export async function downloadOnce(url, dir, {
  fetchImpl = fetch, timeoutMs = DOWNLOAD_TIMEOUT_MS, stallMs = DOWNLOAD_STALL_MS,
} = {}) {
  const file = path.join(dir, path.basename(new URL(url).pathname));
  try {
    if ((await stat(file)).size > 0) return { file, downloaded: false };
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  await mkdir(dir, { recursive: true });

  const controller = new AbortController();
  const { signal } = controller;
  const total = setTimeout(
    () => controller.abort(new Error(`Download of ${url} took longer than ${timeoutMs / 1000} s`)), timeoutMs,
  );
  let stall;
  const armStall = () => {
    clearTimeout(stall);
    stall = setTimeout(() => controller.abort(new Error(`Download of ${url} stalled for ${stallMs / 1000} s`)), stallMs);
  };
  const aborted = new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  const part = `${file}.part`;
  try {
    armStall();
    const res = await Promise.race([fetchImpl(url, { signal }), aborted]);
    if (!res.ok || !res.body) throw new Error(`Download of ${url} failed: HTTP ${res.status}`);
    const watch = new Transform({
      transform(chunk, _encoding, done) {
        armStall();
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body), watch, createWriteStream(part), { signal });
    await rename(part, file);
  } catch (err) {
    await rm(part, { force: true });
    throw signal.aborted ? signal.reason : err;
  } finally {
    clearTimeout(total);
    clearTimeout(stall);
  }
  return { file, downloaded: true };
}

// Streams the lines of a text file, decompressing *.bz2 on the fly.
export async function* readLines(file) {
  const source = createReadStream(file);
  let stream = source;
  if (file.endsWith('.bz2')) {
    // unbzip2-stream is a legacy stream: its pipe() ends the PassThrough on 'end' (Readable.wrap
    // would destroy it on 'close' and could drop the last chunks), but errors must be forwarded.
    const decompress = bz2();
    const out = new PassThrough();
    source.on('error', (err) => out.destroy(err));
    decompress.on('error', (err) => out.destroy(err));
    source.pipe(decompress).pipe(out);
    stream = out;
  }
  const decoder = new StringDecoder('utf8');
  let rest = '';
  let first = true;
  try {
    for await (const chunk of stream) {
      const lines = (rest + decoder.write(chunk)).split('\n');
      rest = lines.pop();
      for (const line of lines) {
        yield clean(line, first);
        first = false;
      }
    }
    rest += decoder.end();
    if (rest) yield clean(rest, first);
  } finally {
    source.destroy();
    stream.destroy();
  }
}

function clean(line, first) {
  const trimmed = line.endsWith('\r') ? line.slice(0, -1) : line;
  return first ? trimmed.replace(/^\uFEFF/, '') : trimmed;
}

const linesOf = (text) => text.replace(/^\uFEFF/, '').split(/\r?\n/);

// ---------- Lexique ----------

const LEXIQUE_POS = { NOM: 'noun', VER: 'verb', ADJ: 'adj', ADV: 'adv', PRE: 'prep', CON: 'conj' };

// Lexique cgram → our pos; null for tags we do not import (ONO, proper nouns, AUX, ART, ADJ:num…).
export function lexiquePos(cgram) {
  if (cgram === 'ONO' || /PROPRE/.test(cgram)) return null;
  if (cgram.startsWith('PRO')) return 'pron';
  return LEXIQUE_POS[cgram] ?? null;
}

// Lexique writes œ as "oe" (coeur, oeil). French has œ before u (cœur, sœur, œuvre), at the start
// of a word (œil, œsophage) and in fœt-/cœl-; elsewhere oe is two letters (coefficient, moelle).
export function restoreLigature(word) {
  return word.replace(/oe(?=u)|(?<![\p{L}\p{N}])oe|(?<=f)oe(?=t)|(?<=c)oe(?=l)/gu, 'œ');
}

const toNumber = (value) => {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : 0;
};

// The gender with the larger frequency (then more rows); null when neither or a tie.
function dominantGender({ m, f }) {
  const diff = m.freq - f.freq || m.rows - f.rows;
  if (diff > 0) return 'm';
  if (diff < 0) return 'f';
  return null;
}

// One entry per lemma and pos (PRO:per, PRO:dem… all count as pron), with its word forms' book and
// film frequencies summed, most frequent first. Elided forms (s', d') are not lemmas a learner studies.
export function parseLexique(tsvText) {
  const [headerLine, ...lines] = linesOf(tsvText);
  const header = headerLine.split('\t');
  const column = (name) => {
    const i = header.indexOf(name);
    if (i === -1) throw new Error(`Lexique file has no ${name} column`);
    return i;
  };
  const [iLemma, iCgram, iGenre, iBooks, iFilms] = ['lemme', 'cgram', 'genre', 'freqlivres', 'freqfilms2'].map(column);

  const groups = new Map();
  for (const line of lines) {
    if (!line) continue;
    const cells = line.split('\t');
    const lemma = restoreLigature(cells[iLemma]?.trim() ?? '');
    const pos = lexiquePos(cells[iCgram]?.trim() ?? '');
    if (!lemma || lemma.endsWith("'") || !pos) continue;
    const key = `${lemma}\t${pos}`;
    let group = groups.get(key);
    if (!group) {
      group = { lemma, pos, freq: 0, genders: { m: { freq: 0, rows: 0 }, f: { freq: 0, rows: 0 } } };
      groups.set(key, group);
    }
    const freq = toNumber(cells[iBooks]) + toNumber(cells[iFilms]);
    group.freq += freq;
    const genre = cells[iGenre]?.trim();
    if (genre === 'm' || genre === 'f') {
      group.genders[genre].freq += freq;
      group.genders[genre].rows++;
    }
  }

  return [...groups.values()]
    .map((g) => ({
      lemma: g.lemma,
      pos: g.pos,
      gender: g.pos === 'noun' ? dominantGender(g.genders) : null,
      freq: Math.round(g.freq * 100) / 100,
    }))
    .sort((a, b) => b.freq - a.freq || a.lemma.localeCompare(b.lemma) || a.pos.localeCompare(b.pos));
}

// Imported lemmas never get A1/A2, so A2 mastery (and the phase trigger) rests on curated content only.
export function assignLevel(rank) {
  if (rank <= 3000) return 'B1';
  if (rank <= 5000) return 'B2';
  return null;
}

// Entries (in rank order) worth importing: ranked into B1/B2, not curated, and nouns with a known gender.
export function selectImports(entries, curatedFr) {
  const selected = [];
  entries.forEach((entry, i) => {
    const rank = i + 1;
    const level = assignLevel(rank);
    if (!level || curatedFr.has(entry.lemma.toLowerCase())) return;
    if (entry.pos === 'noun' && !entry.gender) return;
    selected.push({ ...entry, rank, level });
  });
  return selected;
}

// ---------- glosses ----------

const glossKey = (lemma, pos) => `${lemma}\t${pos}`;

function glossMessages(batch) {
  const list = batch.map(({ lemma, pos, gender }) => (gender ? { lemma, pos, gender } : { lemma, pos }));
  return [
    {
      role: 'system',
      content: 'You write concise English dictionary glosses for French lemmas. Reply with JSON only, in the form '
        + '{"glosses":[{"lemma":"…","en":["…"]}]}: one entry per lemma, the lemma copied exactly as given, and en '
        + 'listing 1–3 short English meanings for that part of speech, most common first. Gloss verbs as "to …".',
    },
    { role: 'user', content: `Gloss these lemmas:\n${JSON.stringify(list)}` },
  ];
}

// Pairs each reply with an unglossed batch entry of the same lemma (and pos, when the reply names one).
function matchGlosses(batch, replies) {
  const matched = new Map();
  if (!Array.isArray(replies)) return matched;
  for (const reply of replies) {
    if (typeof reply?.lemma !== 'string' || !Array.isArray(reply.en)) continue;
    const en = reply.en.filter((g) => typeof g === 'string' && g.trim() !== '').map((g) => g.trim());
    if (en.length === 0) continue;
    const open = batch.filter((e) => e.lemma === reply.lemma.trim() && !matched.has(glossKey(e.lemma, e.pos)));
    const target = open.find((e) => e.pos === reply.pos) ?? open[0];
    if (target) matched.set(glossKey(target.lemma, target.pos), en);
  }
  return matched;
}

// Glosses lemmas in batches through the LLM. A failed batch (malformed reply, timeout) is skipped
// and counted; the run stops early only when checkOnline then finds the LLM offline. Skipped
// lemmas keep en [] and are retried by the next run.
export async function glossLemmas(llm, lemmas, {
  batchSize = GLOSS_BATCH, onProgress, checkOnline = () => llm.health(),
} = {}) {
  const glosses = new Map();
  let failedBatches = 0;
  if (lemmas.length === 0) return { glosses, failedBatches, offline: false };
  if (!(await checkOnline())) return { glosses, failedBatches, offline: true };
  for (let i = 0; i < lemmas.length; i += batchSize) {
    const batch = lemmas.slice(i, i + batchSize);
    try {
      const reply = await llm.chatJson(glossMessages(batch), ['glosses'], { temperature: 0.2 });
      for (const [key, en] of matchGlosses(batch, reply.glosses)) glosses.set(key, en);
    } catch {
      failedBatches++;
      if (!(await checkOnline())) return { glosses, failedBatches, offline: true };
    }
    onProgress?.(Math.min(i + batchSize, lemmas.length), lemmas.length, failedBatches);
  }
  return { glosses, failedBatches, offline: false };
}

// ---------- database ----------

async function withTransaction(pool, work) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await work(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Only lexique rows are ever updated, and a gloss already present is kept.
const UPSERT_LEXIQUE = `
  insert into items (kind, fr, en, cefr_level, freq_rank, pos, gender, source)
  values ('word', $1, $2, $3, $4, $5, $6, 'lexique')
  on conflict (fr, kind, cefr_level, (coalesce(pos, '')), (coalesce(prompt, ''))) do update set
    en = case when cardinality(items.en) = 0 then excluded.en else items.en end,
    freq_rank = excluded.freq_rank,
    gender = excluded.gender
  where items.source = 'lexique'
  returning (xmax = 0) as inserted`;

// Imported items no longer selected (say, the lemma was curated since), unless the learner has cards for them.
const DELETE_STALE_LEXIQUE = `
  delete from items i
   where i.source = 'lexique' and i.kind = 'word'
     and not exists (select 1 from cards c where c.item_id = i.id)
     and (i.fr, coalesce(i.pos, ''), i.cefr_level) not in (select * from unnest($1::text[], $2::text[], $3::text[]))`;

export async function importLexique(pool, entries, llm, { onProgress, checkOnline } = {}) {
  if (entries.length === 0) throw new Error('The Lexique file has no usable rows');
  const { rows: curated } = await pool.query(`select distinct fr from items where source = 'curated'`);
  const candidates = selectImports(entries, new Set(curated.map((r) => r.fr.toLowerCase())));

  const { rows: glossed } = await pool.query(
    `select fr, pos from items where source = 'lexique' and kind = 'word' and cardinality(en) > 0`,
  );
  const done = new Set(glossed.map((r) => glossKey(r.fr, r.pos)));
  const toGloss = candidates.filter((c) => !done.has(glossKey(c.lemma, c.pos)));
  const { glosses, failedBatches, offline } = await glossLemmas(llm, toGloss, { onProgress, checkOnline });

  const inserted = { B1: 0, B2: 0 };
  let updated = 0;
  const removed = await withTransaction(pool, async (client) => {
    for (const c of candidates) {
      const { rows } = await client.query(UPSERT_LEXIQUE, [
        c.lemma, glosses.get(glossKey(c.lemma, c.pos)) ?? [], c.level, c.rank, c.pos, c.gender,
      ]);
      if (rows.length === 0) continue;
      if (rows[0].inserted) inserted[c.level]++;
      else updated++;
    }
    const { rowCount } = await client.query(DELETE_STALE_LEXIQUE, [
      candidates.map((c) => c.lemma), candidates.map((c) => c.pos), candidates.map((c) => c.level),
    ]);
    return rowCount;
  });

  return {
    parsed: entries.length,
    candidates: candidates.length,
    inserted,
    updated,
    removed,
    toGloss: toGloss.length,
    glossed: glosses.size,
    failedBatches,
    offline,
  };
}

// ---------- Tatoeba ----------

export const tatoebaAudioUrl = (id) => `https://audio.tatoeba.org/sentences/fra/${id}.mp3`;

function parseSentence(line) {
  const [id, , ...rest] = line.split('\t');
  const text = rest.join('\t').trim();
  return id?.trim() && text ? { id: id.trim(), text } : null;
}

function audioId(line) {
  const id = line.split('\t')[0].trim();
  return /^\d+$/.test(id) ? id : null;
}

// Builds Map<fraText, {en, audioUrl}> from Tatoeba exports fed line by line, in this order:
// audio ids, fra→eng links, English sentences, French sentences. Only the English sentences that
// a link needs are kept, so the large files can be streamed. French sentences with neither a
// translation nor audio are dropped; audio-only ones keep en: null.
export function createTatoebaCollector(audioIds = new Set()) {
  const links = new Map();
  const wanted = new Set();
  const english = new Map();
  const pairs = new Map();
  return {
    pairs,
    addAudio(line) {
      const id = audioId(line);
      if (id) audioIds.add(id);
    },
    addLink(line) {
      const [fra, eng] = line.split('\t').map((s) => s?.trim());
      if (!fra || !eng) return;
      if (links.has(fra)) links.get(fra).push(eng);
      else links.set(fra, [eng]);
      wanted.add(eng);
    },
    addEnglish(line) {
      const s = parseSentence(line);
      if (s && wanted.has(s.id) && !english.has(s.id)) english.set(s.id, s.text);
    },
    addFrench(line) {
      const s = parseSentence(line);
      if (!s) return;
      const en = links.get(s.id)?.map((id) => english.get(id)).find(Boolean) ?? null;
      const audioUrl = audioIds.has(s.id) ? tatoebaAudioUrl(s.id) : null;
      if (!en && !audioUrl) return;
      const seen = pairs.get(s.text);
      if (!seen) {
        pairs.set(s.text, { en, audioUrl });
      } else {
        seen.en ??= en;
        seen.audioUrl ??= audioUrl;
      }
    },
  };
}

// The ids (as strings) of the sentences in a sentences_with_audio export.
export function parseAudioIds(tsvText) {
  const ids = new Set();
  for (const line of linesOf(tsvText)) {
    const id = audioId(line);
    if (id) ids.add(id);
  }
  return ids;
}

export function parseTatoebaPairs(fraTsv, engTsv, linksTsv, audioIdsSet) {
  const collector = createTatoebaCollector(new Set(audioIdsSet));
  for (const line of linesOf(linksTsv)) collector.addLink(line);
  for (const line of linesOf(engTsv)) collector.addEnglish(line);
  for (const line of linesOf(fraTsv)) collector.addFrench(line);
  return collector.pairs;
}

// ---------- examples and audio ----------

export const normalizeSentence = (text) => text.replace(/[’‘ʼ]/g, "'").replace(/\s+/g, ' ').trim();

const wordCount = (text) => text.split(' ').filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
const tokens = (text) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Translated sentences of 4–12 words, shortest first, indexed by each of their tokens.
function indexExamples(pairs) {
  const candidates = [];
  for (const [fr, { en }] of pairs) {
    if (!en) continue;
    const text = normalizeSentence(fr);
    const words = wordCount(text);
    if (words < EXAMPLE_MIN_WORDS || words > EXAMPLE_MAX_WORDS) continue;
    candidates.push({ fr, en, text, words });
  }
  candidates.sort((a, b) => a.words - b.words || a.text.length - b.text.length || a.text.localeCompare(b.text));
  const byToken = new Map();
  for (const c of candidates) {
    for (const token of new Set(tokens(c.text))) {
      if (byToken.has(token)) byToken.get(token).push(c);
      else byToken.set(token, [c]);
    }
  }
  return byToken;
}

// The shortest sentence containing fr as a whole word (an elided l'/d' before it still counts).
function findExample(byToken, fr) {
  const text = normalizeSentence(fr);
  const keys = [...new Set(tokens(text))];
  if (keys.length === 0) return null;
  const lists = keys.map((k) => byToken.get(k));
  if (lists.some((list) => !list)) return null;
  const rarest = lists.reduce((a, b) => (b.length < a.length ? b : a));
  const whole = new RegExp(`(?<![\\p{L}\\p{N}-])${escapeRegExp(text)}(?![\\p{L}\\p{N}-])`, 'iu');
  return rarest.find((c) => whole.test(c.text)) ?? null;
}

const UPDATE_ITEM_MEDIA = `
  update items set
    example_fr = coalesce(example_fr, $2),
    example_en = case when example_fr is null and $2::text is not null then $3 else example_en end,
    audio_url = coalesce(audio_url, $4),
    example_audio_url = coalesce(example_audio_url, $5)
  where id = $1`;

// Sentence identity for audio: case, outer punctuation and spacing aside (« À bientôt ! » is
// "à bientôt"), so a curated phrase gets the recording of the very same words, and nothing more.
export const audioKey = (text) => normalizeSentence(text).toLowerCase().replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, '');

// Recordings by exact (normalised) sentence first, then by audioKey.
function audioIndex(pairsMap) {
  const exact = new Map();
  const loose = new Map();
  for (const [fr, { audioUrl }] of pairsMap) {
    if (!audioUrl) continue;
    const text = normalizeSentence(fr);
    if (!exact.has(text)) exact.set(text, audioUrl);
    const key = audioKey(fr);
    if (key && !loose.has(key)) loose.set(key, audioUrl);
  }
  return (sentence) => exact.get(normalizeSentence(sentence)) ?? loose.get(audioKey(sentence)) ?? null;
}

// Fills only what is missing: an example for items without one, audio_url when the item's whole fr
// is a sentence with audio, and example_audio_url when its example is.
export async function attachExamples(pool, pairsMap) {
  const byToken = indexExamples(pairsMap);
  const recordingOf = audioIndex(pairsMap);

  const { rows: items } = await pool.query(
    `select id, fr, example_fr, audio_url, example_audio_url from items where kind <> 'grammar_drill' order by id`,
  );
  const counts = { examples: 0, audio: 0, exampleAudio: 0 };
  const updates = [];
  for (const item of items) {
    let example = null;
    let exampleFr = item.example_fr;
    if (exampleFr === null) {
      example = findExample(byToken, item.fr);
      if (example) {
        exampleFr = example.fr;
        counts.examples++;
      }
    }
    const exampleAudio = item.example_audio_url === null && exampleFr !== null ? recordingOf(exampleFr) : null;
    if (exampleAudio) counts.exampleAudio++;
    const audio = item.audio_url === null ? recordingOf(item.fr) : null;
    if (audio) counts.audio++;
    if (example || exampleAudio || audio) {
      updates.push([item.id, example?.fr ?? null, example?.en ?? null, audio, exampleAudio]);
    }
  }

  await withTransaction(pool, async (client) => {
    for (const params of updates) await client.query(UPDATE_ITEM_MEDIA, params);
  });
  return counts;
}
