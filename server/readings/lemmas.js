import { STOP_LIST } from '../../scripts/check-readings.js';
import { splitSentences } from '../../public/lib/sentences.js';
import { restoreLigature } from '../importers.js';
import { segment, wordKey } from '../known-words.js';

const SAVE_BATCH = 5000;

// segment() splits these off the word they precede (l'école → l' + école).
const ELISIONS = {
  "l'": 'le', "j'": 'je', "d'": 'de', "qu'": 'que', "n'": 'ne', "s'": 'se', "c'": 'ce', "m'": 'me', "t'": 'te',
  "jusqu'": 'jusque', "lorsqu'": 'lorsque', "puisqu'": 'puisque', "quoiqu'": 'quoique',
};

const isNumber = (word) => /^\p{N}+$/u.test(word);
const isCapitalised = (word) => /^\p{Lu}/u.test(word);
const toNumber = (value) => {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : 0;
};

// Lexique 3 rows → each word form's base word (the lemma it is most often, when a form is ambiguous:
// est is être, not est "east") and each lemma's book + film frequency.
export function parseLexiqueForms(tsvText) {
  const [headerLine, ...lines] = tsvText.replace(/^\uFEFF/, '').split(/\r?\n/);
  const header = headerLine.split('\t');
  const column = (name) => {
    const i = header.indexOf(name);
    if (i === -1) throw new Error(`Lexique file has no ${name} column`);
    return i;
  };
  const [iForm, iLemma, iBooks, iFilms] = ['ortho', 'lemme', 'freqlivres', 'freqfilms2'].map(column);

  const pairs = new Map(); // form → Map<lemma, freq>
  const freq = new Map();
  for (const line of lines) {
    if (!line) continue;
    const cells = line.split('\t');
    const form = wordKey(restoreLigature(cells[iForm]?.trim() ?? ''));
    const lemma = wordKey(restoreLigature(cells[iLemma]?.trim() ?? ''));
    if (!form || !lemma) continue;
    const f = toNumber(cells[iBooks]) + toNumber(cells[iFilms]);
    freq.set(lemma, (freq.get(lemma) ?? 0) + f);
    let lemmas = pairs.get(form);
    if (!lemmas) pairs.set(form, (lemmas = new Map()));
    lemmas.set(lemma, (lemmas.get(lemma) ?? 0) + f);
  }

  const forms = new Map();
  for (const [form, lemmas] of pairs) {
    let best = null;
    for (const [lemma, f] of lemmas) if (best === null || f > best.f) best = { lemma, f };
    forms.set(form, best.lemma);
  }
  for (const [lemma, f] of freq) freq.set(lemma, Math.round(f * 100) / 100);
  return { forms, freq };
}

export function makeLemmatizer({ forms, freq }) {
  const top = new Map();
  return {
    lemmaOf(token) {
      const key = wordKey(token);
      return ELISIONS[key] ?? forms.get(key) ?? forms.get(restoreLigature(key)) ?? restoreLigature(key);
    },
    freqOf: (lemma) => freq.get(lemma) ?? 0,
    // The n most frequent lemmas (ties in alphabetical order).
    topLemmas(n) {
      if (!top.has(n)) {
        const ranked = [...freq].sort(([a, fa], [b, fb]) => fb - fa || (a < b ? -1 : a > b ? 1 : 0));
        top.set(n, new Set(ranked.slice(0, n).map(([lemma]) => lemma)));
      }
      return top.get(n);
    },
  };
}

async function insertBatches(client, sql, entries) {
  for (let i = 0; i < entries.length; i += SAVE_BATCH) {
    const batch = entries.slice(i, i + SAVE_BATCH);
    await client.query(sql, [batch.map(([a]) => a), batch.map(([, b]) => b)]);
  }
}

// Replaces word_forms and lemma_freq with `parsed` (from parseLexiqueForms).
export async function saveWordForms(pool, { forms, freq }) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('truncate word_forms, lemma_freq');
    await insertBatches(client, 'insert into word_forms (form, lemma) select * from unnest($1::text[], $2::text[])', [...forms]);
    await insertBatches(client, 'insert into lemma_freq (lemma, freq) select * from unnest($1::text[], $2::real[])', [...freq]);
    await client.query('commit');
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return { forms: forms.size, lemmas: freq.size };
}

let cache = new WeakMap();

// The lemmatizer of the word forms saved in `pool`, read on first use and kept in memory. An empty
// one (before npm run import:readings) is not kept, so the import is seen without a restart.
export function loadLemmatizer(pool) {
  if (!cache.has(pool)) {
    const lz = Promise.all([
      pool.query('select form, lemma from word_forms'),
      pool.query('select lemma, freq from lemma_freq'),
    ]).then(([forms, freq]) => {
      if (forms.rows.length === 0 && cache.get(pool) === lz) cache.delete(pool);
      return makeLemmatizer({
        forms: new Map(forms.rows.map((r) => [r.form, r.lemma])),
        freq: new Map(freq.rows.map((r) => [r.lemma, r.freq])),
      });
    });
    lz.catch(() => cache.delete(pool));
    cache.set(pool, lz);
  }
  return cache.get(pool);
}

// Forgets every loaded lemmatizer, so the next loadLemmatizer reads the tables again.
export function resetLemmatizer() {
  cache = new WeakMap();
}

// The base word of every word run of segment(text), in order; '' for names and numbers. A name is in
// `names`, or is capitalised and either in STOP_LIST (marie the verb is not Marie) or not the first
// word of its sentence.
export function textLemmas(text, lz, { names = [] } = {}) {
  const nameSet = new Set(names.map(wordKey));
  const lemmas = [];
  for (const sentence of splitSentences(segment(text))) {
    let first = true;
    for (const run of sentence.runs) {
      if (!run.isWord) continue;
      const key = wordKey(run.text);
      const isName = nameSet.has(key) || (isCapitalised(run.text)
        && (STOP_LIST.has(key) || (!first && !Object.hasOwn(ELISIONS, key))));
      lemmas.push(isName || isNumber(run.text) ? '' : lz.lemmaOf(run.text));
      first = false;
    }
  }
  return lemmas;
}

// The sentences of `text` as the reader groups them (index = sentence index), each with the offset
// in `text` where its trimmed text starts.
export function sentencesOf(text) {
  let at = 0;
  return splitSentences(segment(text)).map((sentence) => {
    const raw = sentence.runs.map((r) => r.text).join('');
    const start = at + raw.length - raw.trimStart().length;
    at += raw.length;
    return { text: sentence.text, start };
  });
}
