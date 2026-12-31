import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { restoreLigature } from './importers.js';
import { segment, wordKey } from './known-words.js';
import { findCourseItem } from './routes/reading.js';

// Downloaded by npm run import / import:readings.
export const LEXIQUE_FILE = fileURLToPath(new URL('../data/Lexique383.tsv', import.meta.url));
const SAVE_BATCH = 5000;
const CLASSES = { NOM: 'noun', ADJ: 'adj' };
const ELIDED = /['’ʼ]$/;

const toNumber = (value) => {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : 0;
};
const key = (word) => restoreLigature(wordKey(word.trim()));
const genderOf = ({ m, f }) => (m && f ? 'mf' : m ? 'm' : f ? 'f' : null);

// Lexique 3 rows → [{ form, pos: 'noun' | 'adj', gender: 'm' | 'f' | 'mf', top }]. A form without a
// gender takes its base word's other forms' (Lexique leaves maison blank, maisons is feminine); one
// that has none is left out. top: noun (or adj) is the form's most frequent part of speech.
export function parseLexiqueGenders(tsvText) {
  const [headerLine, ...lines] = tsvText.replace(/^\uFEFF/, '').split(/\r?\n/);
  const header = headerLine.split('\t');
  const column = (name) => {
    const i = header.indexOf(name);
    if (i === -1) throw new Error(`Lexique file has no ${name} column`);
    return i;
  };
  const [iForm, iLemma, iCgram, iGenre, iBooks, iFilms] = ['ortho', 'lemme', 'cgram', 'genre', 'freqlivres', 'freqfilms2'].map(column);

  const usage = new Map(); // form → { noun, adj, other } frequency
  const forms = new Map(); // form|pos → { form, pos, lemma, m, f }
  const lemmas = new Map(); // lemma|pos → { m, f }
  for (const line of lines) {
    if (!line) continue;
    const cells = line.split('\t');
    const form = key(cells[iForm] ?? '');
    if (!form) continue;
    const pos = CLASSES[cells[iCgram]?.trim()] ?? 'other';
    const counts = usage.get(form) ?? { noun: 0, adj: 0, other: 0 };
    counts[pos] += toNumber(cells[iBooks]) + toNumber(cells[iFilms]);
    usage.set(form, counts);
    if (pos === 'other') continue;

    const lemma = key(cells[iLemma] ?? '');
    const genre = cells[iGenre]?.trim();
    const entry = forms.get(`${form}|${pos}`) ?? { form, pos, lemma, m: false, f: false };
    const ofLemma = lemmas.get(`${lemma}|${pos}`) ?? { m: false, f: false };
    if (genre === 'm' || genre === 'f') {
      entry[genre] = true;
      ofLemma[genre] = true;
    }
    forms.set(`${form}|${pos}`, entry);
    lemmas.set(`${lemma}|${pos}`, ofLemma);
  }

  const entries = [];
  for (const entry of forms.values()) {
    const gender = genderOf(entry) ?? genderOf(lemmas.get(`${entry.lemma}|${entry.pos}`));
    if (!gender) continue;
    const counts = usage.get(entry.form);
    const top = ['noun', 'adj', 'other'].reduce((best, pos) => (counts[pos] > counts[best] ? pos : best), 'noun');
    entries.push({ form: entry.form, pos: entry.pos, gender, top: top === entry.pos });
  }
  return entries;
}

// Replaces word_genders with `entries` (from parseLexiqueGenders); returns how many were saved.
export async function saveWordGenders(pool, entries) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('truncate word_genders');
    for (let i = 0; i < entries.length; i += SAVE_BATCH) {
      const batch = entries.slice(i, i + SAVE_BATCH);
      await client.query(
        'insert into word_genders (form, pos, gender, top) select * from unnest($1::text[], $2::text[], $3::text[], $4::bool[])',
        [batch.map((e) => e.form), batch.map((e) => e.pos), batch.map((e) => e.gender), batch.map((e) => e.top)],
      );
    }
    await client.query('commit');
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return entries.length;
}

// On start-up: fills an empty word_genders from the Lexique file when it is there. Returns how many
// forms were saved (0 when already filled or no file).
export async function fillWordGenders(pool, file = LEXIQUE_FILE) {
  const { rows: [{ filled }] } = await pool.query('select exists (select 1 from word_genders) as filled');
  if (filled || !existsSync(file)) return 0;
  return saveWordGenders(pool, parseLexiqueGenders(await readFile(file, 'utf8')));
}

// The one word of a selection (an elided l', d'… before it left out); null for none or several.
export function singleWord(text) {
  const words = segment(String(text ?? '')).filter((run) => run.isWord && !ELIDED.test(run.text));
  return words.length === 1 ? words[0].text : null;
}

// A tutor's part of speech as 'noun' | 'adj' | 'other'; null when it gave none.
export function posClass(pos) {
  if (typeof pos !== 'string' || !pos.trim()) return null;
  const p = pos.trim().toLowerCase();
  if (/pronoun|proper/.test(p)) return 'other';
  if (/noun|^nom\b|^substanti/.test(p)) return 'noun';
  if (/^adj/.test(p)) return 'adj';
  return 'other';
}

// The course word for `word`, by its form or else its base word.
export async function courseWord(pool, word) {
  const form = key(word);
  const item = await findCourseItem(pool, form);
  if (item) return item;
  const { rows: [base] } = await pool.query('select lemma from word_forms where form = $1', [form]);
  return base && base.lemma !== form ? findCourseItem(pool, base.lemma) : null;
}

// A single word's gender: { gender: 'm' | 'f' | 'mf', pos: 'noun' | 'adj' | null } or null. From
// Lexique, then the tutor's answer in context, then the course's noun. `pos` and `gender` are the
// tutor's: its part of speech decides which reading is meant (porte the noun or the verb), and its
// gender settles a word that is either (cette élève). Without the tutor, the form's most frequent
// reading counts.
export async function wordGender(pool, word, { pos = null, gender = null } = {}) {
  const wanted = posClass(pos);
  if (wanted === 'other') return null;
  const tutor = gender === 'm' || gender === 'f' ? gender : null;
  const { rows } = await pool.query('select pos, gender, top from word_genders where form = $1', [key(word)]);
  const row = wanted ? rows.find((r) => r.pos === wanted) : rows.find((r) => r.top);
  if (row) return { gender: row.gender === 'mf' && tutor ? tutor : row.gender, pos: row.pos };
  if (!wanted && rows.length) return null;
  if (tutor) return { gender: tutor, pos: wanted };
  if (wanted === 'adj') return null;
  const item = await courseWord(pool, word);
  return item?.pos === 'noun' && (item.gender === 'm' || item.gender === 'f') ? { gender: item.gender, pos: 'noun' } : null;
}
