import { Router } from 'express';
import { glossWord, MAX_TEXT } from '../chat.js';
import { currentLevel } from '../levels.js';

const MAX_INT = 2 ** 31 - 1;
const WORD = /[\p{L}\p{M}\p{N}]+(?:'[\p{L}\p{M}\p{N}]+)*/gu;
// l'école → l' + école; aujourd'hui stays whole.
const ELISION = /^(jusqu|lorsqu|puisqu|quoiqu|qu|[cdjlmnst])'(.+)$/u;

// Drill items hold a drill's answer in fr, not a word to gloss.
const VOCAB = `i.kind <> 'grammar_drill'`;

const toApostrophe = (text) => text.replace(/[’ʼ]/g, "'");

function splitElision(word) {
  const m = word.match(ELISION);
  return m ? [`${m[1]}'`, ...splitElision(m[2])] : [word];
}

export function tokenize(text) {
  return (toApostrophe(text.toLowerCase()).match(WORD) ?? []).flatMap(splitElision);
}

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

// Each token with the item it matches; known when that item has a card.
async function readingWords(pool, text) {
  const tokens = tokenize(text);
  const { rows } = await pool.query(
    `select lower(i.fr) as fr, i.id, exists (select 1 from cards c where c.item_id = i.id) as known
       from items i where lower(i.fr) = any($1::text[]) and ${VOCAB}
      order by known desc, i.id`,
    [[...new Set(tokens)]],
  );
  const match = new Map();
  for (const row of rows) if (!match.has(row.fr)) match.set(row.fr, row);
  return tokens.map((text) => {
    const item = match.get(text);
    return { text, known: item?.known ?? false, itemId: item?.id ?? null };
  });
}

export function readingRoutes({ pool, llm }) {
  const router = Router();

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
      words: await readingWords(pool, r.body_fr),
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
    const text = toApostrophe(raw.trim().toLowerCase());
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
