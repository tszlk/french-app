import { Router } from 'express';
import { glossWord, MAX_TEXT } from '../chat.js';
import { SEED_DIR } from '../config.js';
import { loadKnownWords, segment, wordKey } from '../known-words.js';
import { currentLevel } from '../levels.js';
import { bandOf, coverage, loadKnown } from '../readings/coverage.js';
import { loadLemmatizer, textLemmas } from '../readings/lemmas.js';

export { segment, wordKey };

const MAX_INT = 2 ** 31 - 1;

// Drill items hold a drill's answer in fr, not a word to gloss.
const VOCAB = `i.kind <> 'grammar_drill'`;

function parseId(param) {
  const id = /^\d+$/.test(param) ? Number(param) : NaN;
  return Number.isInteger(id) && id > 0 && id <= MAX_INT ? id : null;
}

// router.param('id', idParam): req.id is the route's positive integer id, else a 400.
export function idParam(req, res, next, param) {
  const id = parseId(param);
  if (id === null) return res.status(400).json({ error: 'id must be a positive integer' });
  req.id = id;
  next();
}

// The course item whose fr is `key` (a wordKey), a carded one first.
export async function findCourseItem(pool, key) {
  const { rows: [item] } = await pool.query(
    `select i.* from items i where lower(i.fr) = $1 and ${VOCAB}
      order by exists (select 1 from cards c where c.item_id = i.id) desc, i.id limit 1`,
    [key],
  );
  return item;
}

function itemDto(row) {
  return {
    itemId: row.id, fr: row.fr, en: row.en, kind: row.kind, pos: row.pos, gender: row.gender,
    level: row.cefr_level, source: row.source,
  };
}

function glossError(en) {
  if (!Array.isArray(en) || en.length === 0) return 'en must be a non-empty array of strings';
  if (!en.every((g) => typeof g === 'string' && g.trim() !== '')) return 'en must hold non-empty strings';
  return null;
}

// Every run of the text. A word run that is an item carries its id (a carded item first);
// isKnown(word, item, n) says whether the n-th word run is known.
async function readingWords(pool, text, isKnown) {
  const runs = segment(text);
  const keys = [...new Set(runs.filter((r) => r.isWord).map((r) => wordKey(r.text)))];
  const { rows } = await pool.query(
    `select lower(i.fr) as fr, i.id, exists (select 1 from cards c where c.item_id = i.id) as known
       from items i where lower(i.fr) = any($1::text[]) and ${VOCAB}
      order by known desc, i.id`,
    [keys],
  );
  const match = new Map();
  for (const row of rows) if (!match.has(row.fr)) match.set(row.fr, row);
  let n = 0;
  return runs.map(({ text, isWord }) => {
    if (!isWord) return { text, isWord, known: false, itemId: null };
    const item = match.get(wordKey(text));
    return { text, isWord, known: isKnown(text, item, n++), itemId: item?.id ?? null };
  });
}

// Curated readings: an item is known when it has a card; any other word when the seed text uses it
// (a form such as "suis" of être).
async function seedKnown(seedDir) {
  const known = await loadKnownWords(seedDir);
  return (word, item) => (item ? item.known : known.has(wordKey(word)));
}

// Any other reading (spec §5.1): a word is known when its base word or the form itself is, or when it
// is a name or a number (lemma '').
function cardKnown(lemmas, known) {
  return (word, item, n) => lemmas[n] === '' || known.has(lemmas[n]) || known.has(wordKey(word));
}

// The stored lemmas, one per word run; recomputed when missing or out of step with the text.
function lemmasOf(row, lz) {
  const words = segment(row.body_fr).filter((r) => r.isWord).length;
  return row.lemmas?.length === words ? row.lemmas : textLemmas(row.body_fr, lz);
}

export function readingRoutes({ pool, llm, config }) {
  const router = Router();
  const seedDir = config?.seedDir ?? SEED_DIR;

  router.param('id', idParam);

  router.get('/readings/:id', async (req, res) => {
    const { rows: [r] } = await pool.query('select * from readings where id = $1', [req.id]);
    if (!r) return res.status(404).json({ error: 'reading not found' });
    const lz = await loadLemmatizer(pool);
    const known = await loadKnown(pool, lz);
    const lemmas = lemmasOf(r, lz);
    const { pct } = coverage(lemmas, known);
    const isKnown = r.source === 'curated' ? await seedKnown(seedDir) : cardKnown(lemmas, known);
    res.json({
      id: r.id, level: r.cefr_level, title: r.title, bodyFr: r.body_fr, bodyEn: r.body_en, readAt: r.read_at,
      source: r.source, credits: r.credits, licence: r.licence, licenceUrl: r.licence_url, sourceUrl: r.source_url,
      audioUrl: r.audio_url, adaptedFrom: r.adapted_from, targetBand: r.target_band, pct, band: bandOf(pct),
      sentencesEn: r.sentences_en,
      words: await readingWords(pool, r.body_fr, isKnown),
    });
  });

  router.post('/readings/:id/read', async (req, res) => {
    const { rows: [r] } = await pool.query(
      'update readings set read_at = coalesce(read_at, now()) where id = $1 returning id, read_at',
      [req.id],
    );
    if (!r) return res.status(404).json({ error: 'reading not found' });
    res.json({ id: r.id, readAt: r.read_at });
  });

  router.post('/readings/:id/add-word', async (req, res) => {
    const raw = req.body?.text;
    if (typeof raw !== 'string' || raw.trim() === '' || raw.trim().length > MAX_TEXT) {
      return res.status(400).json({ error: `text must be a non-empty string of at most ${MAX_TEXT} characters` });
    }
    const text = wordKey(raw.trim());
    const { rows: [reading] } = await pool.query('select cefr_level from readings where id = $1', [req.id]);
    if (!reading) return res.status(404).json({ error: 'reading not found' });

    const findItem = () => findCourseItem(pool, text);
    const existing = await findItem();
    if (existing) return res.json(itemDto(existing));

    const en = await glossWord(llm, { text, level: await currentLevel(pool) });
    const { rows: [created] } = await pool.query(
      `insert into items (kind, fr, en, cefr_level, source) values ($1, $2, $3, $4, 'user')
       on conflict do nothing returning *`,
      [/\s/.test(text) ? 'phrase' : 'word', text, en, reading.cefr_level],
    );
    if (!created) return res.json(itemDto(await findItem()));
    res.status(201).json(itemDto(created));
  });

  // Words the learner saved or queued without a meaning; they cannot become cards until they get one.
  router.get('/items/unglossed', async (req, res) => {
    const { rows } = await pool.query(
      `select id, fr, cefr_level, source from items
        where cardinality(en) = 0 and (source = 'user' or queued_at is not null)
        order by id`,
    );
    res.json(rows.map((r) => ({ id: r.id, fr: r.fr, cefrLevel: r.cefr_level, source: r.source })));
  });

  // User-added items, and queued course items still without a meaning.
  router.put('/items/:id', async (req, res) => {
    const en = req.body?.en;
    const error = glossError(en);
    if (error) return res.status(400).json({ error });
    const { rows: [item] } = await pool.query(
      `select source, queued_at is not null and cardinality(en) = 0 as unglossed from items where id = $1`, [req.id],
    );
    if (!item) return res.status(404).json({ error: 'item not found' });
    if (item.source !== 'user' && !item.unglossed) {
      return res.status(400).json({ error: 'only user-added items and queued words without a meaning can be edited' });
    }
    const { rows: [updated] } = await pool.query(
      'update items set en = $2 where id = $1 returning *',
      [req.id, en.map((g) => g.trim())],
    );
    res.json(itemDto(updated));
  });

  return router;
}
