import { tokens } from '../known-words.js';

export { BANDS, bandIndex, bandOf } from '../../public/lib/bands.js';

const USEFUL_COUNT = 3;

// How many of a band's n questions are asked in French.
const FRENCH_QUESTIONS = {
  easy: () => 0,
  comfortable: () => 0,
  stretch: (n) => Math.min(1, n),
  hard: (n) => Math.ceil(n / 2),
  deep: (n) => n,
};

// The language of each of n questions at `band`: English first, French in the last positions.
export function questionLangs(band, n) {
  const french = FRENCH_QUESTIONS[band](n);
  return Array.from({ length: n }, (_, i) => (i < n - french ? 'en' : 'fr'));
}

const cache = new WeakMap();

async function buildKnown(pool, lz) {
  const { rows } = await pool.query(
    `select i.fr from items i
     where i.kind <> 'grammar_drill' and exists (select 1 from cards c where c.item_id = i.id)`,
  );
  const known = new Set();
  for (const { fr } of rows) {
    for (const token of tokens(fr)) {
      known.add(token);
      known.add(lz.lemmaOf(token));
    }
  }
  return known;
}

// The learner's known words: every token of a carded non-drill item, as written and as its base
// word. Kept per pool and rebuilt when the number of cards changes.
export async function loadKnown(pool, lz) {
  const { rows: [{ n }] } = await pool.query('select count(*)::int as n from cards');
  const hit = cache.get(pool);
  if (hit && hit.cards === n && hit.lz === lz) return hit.known;
  const known = buildKnown(pool, lz);
  cache.set(pool, { cards: n, lz, known });
  known.catch(() => {
    if (cache.get(pool)?.known === known) cache.delete(pool);
  });
  return known;
}

// Coverage of a text's lemmas (textLemmas: '' for names and numbers, which count as known), with
// each unknown lemma's number of occurrences.
export function coverage(lemmas, known) {
  const unknown = new Map();
  let knownCount = 0;
  for (const lemma of lemmas) {
    if (lemma === '' || known.has(lemma)) knownCount++;
    else unknown.set(lemma, (unknown.get(lemma) ?? 0) + 1);
  }
  return {
    total: lemmas.length,
    known: knownCount,
    pct: lemmas.length ? knownCount / lemmas.length : 1,
    unknown,
  };
}

// How much a text teaches: its unknown lemmas met at least USEFUL_COUNT times, weighted by how
// common each is.
export function usefulness(unknown, lz) {
  let score = 0;
  for (const [lemma, count] of unknown) {
    if (count >= USEFUL_COUNT) score += Math.log10(1 + lz.freqOf(lemma));
  }
  return score;
}
