import { Router } from 'express';
import { glossWord, MAX_TEXT } from '../chat.js';
import { SEED_DIR } from '../config.js';
import { loadKnownWords, segment, wordKey } from '../known-words.js';
import { currentLevel } from '../levels.js';

export { segment, wordKey };

const MAX_INT = 2 ** 31 - 1;

// Drill items hold a drill's answer in fr, not a word to gloss.
const VOCAB = `i.kind <> 'grammar_drill'`;

function parseId(param) {
  const id = /^\d+$/.test(param) ? Number(param) : NaN;
  return Number.isInteger(id) && id > 0 && id <= MAX_INT ? id : null;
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

// Every run of the text. A word run that is an item carries it, known when it has a card;
// any other word is known when the seed text uses it (a form such as "suis" of être).
async function readingWords(pool, text, seedDir) {
  const known = await loadKnownWords(seedDir);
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
  return runs.map(({ text, isWord }) => {
    if (!isWord) return { text, isWord, known: false, itemId: null };
    const item = match.get(wordKey(text));
    if (item) return { text, isWord, known: item.known, itemId: item.id };
    return { text, isWord, known: known.has(wordKey(text)), itemId: null };
  });
}

export function readingRoutes({ pool, llm, config }) {
  const router = Router();
  const seedDir = config?.seedDir ?? SEED_DIR;

  router.param('id', (req, res, next, param) => {
    const id = parseId(param);
    if (id === null) return res.status(400).json({ error: 'id must be a positive integer' });
    req.id = id;
    next();
  });

  router.get('/readings/:id', async (req, res) => {
    const { rows: [r] } = await pool.query('select * from readings where id = $1', [req.id]);
    if (!r) return res.status(404).json({ error: 'reading not found' });
    res.json({
      id: r.id, level: r.cefr_level, title: r.title, bodyFr: r.body_fr, bodyEn: r.body_en, readAt: r.read_at,
      words: await readingWords(pool, r.body_fr, seedDir),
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

    const findItem = async () => (await pool.query(
      `select i.* from items i where lower(i.fr) = $1 and ${VOCAB}
        order by exists (select 1 from cards c where c.item_id = i.id) desc, i.id limit 1`,
      [text],
    )).rows[0];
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

  // Words the learner saved without a meaning; they cannot become cards until they get one.
  router.get('/items/unglossed', async (req, res) => {
    const { rows } = await pool.query(
      `select id, fr, cefr_level, source from items
        where source = 'user' and cardinality(en) = 0
        order by id`,
    );
    res.json(rows.map((r) => ({ id: r.id, fr: r.fr, cefrLevel: r.cefr_level, source: r.source })));
  });

  router.put('/items/:id', async (req, res) => {
    const en = req.body?.en;
    const error = glossError(en);
    if (error) return res.status(400).json({ error });
    const { rows: [item] } = await pool.query('select source from items where id = $1', [req.id]);
    if (!item) return res.status(404).json({ error: 'item not found' });
    if (item.source !== 'user') return res.status(400).json({ error: 'only user-added items can be edited' });
    const { rows: [updated] } = await pool.query(
      'update items set en = $2 where id = $1 returning *',
      [req.id, en.map((g) => g.trim())],
    );
    res.json(itemDto(updated));
  });

  return router;
}
