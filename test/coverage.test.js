import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { getTestPool } from './helpers/db.js';
import { makeLemmatizer, parseLexiqueForms } from '../server/readings/lemmas.js';
import { BANDS, bandIndex, bandOf, coverage, loadKnown, usefulness } from '../server/readings/coverage.js';

const lz = makeLemmatizer(parseLexiqueForms([
  'ortho\tlemme\tcgram\tfreqlivres\tfreqfilms2',
  'pomme\tpomme\tNOM\t5\t3',
  'allons\taller\tVER\t40\t60',
  'mange\tmanger\tVER\t20\t30',
  'suis\têtre\tAUX\t300\t200',
].join('\n')));

test('bandOf uses inclusive lower bounds', () => {
  assert.equal(bandOf(1), 'easy'); assert.equal(bandOf(0.98), 'easy'); assert.equal(bandOf(0.9799), 'comfortable');
  assert.equal(bandOf(0.95), 'comfortable'); assert.equal(bandOf(0.90), 'stretch'); assert.equal(bandOf(0.85), 'hard');
  assert.equal(bandOf(0.8499), 'deep'); assert.equal(bandOf(0), 'deep');
  assert.equal(bandOf(49 / 50), 'easy', 'a computed 98% is easy');
});

test('BANDS run easy to deep with their labels and ranges; bandIndex finds a band', () => {
  assert.deepEqual(BANDS.map((b) => [b.id, b.label, b.min, b.range]), [
    ['easy', 'Easy', 0.98, '98%+'],
    ['comfortable', 'Comfortable', 0.95, '95–98%'],
    ['stretch', 'Stretch', 0.90, '90–95%'],
    ['hard', 'Hard', 0.85, '85–90%'],
    ['deep', 'Deep end', 0, 'under 85%'],
  ]);
  assert.equal(bandIndex('easy'), 0);
  assert.equal(bandIndex('deep'), 4);
  assert.equal(bandIndex('nope'), -1);
});

test('coverage counts names and numbers as known and tallies unknown lemmas', () => {
  const c = coverage(['', 'manger', 'pomme', 'pomme', 'chat'], new Set(['manger']));
  assert.deepEqual([c.total, c.known, c.pct], [5, 2, 0.4]);
  assert.equal(c.unknown.get('pomme'), 2);
  assert.equal(c.unknown.get('chat'), 1);
  assert.equal(c.unknown.has('manger'), false);
});

test('coverage of an empty text is 1', () => assert.equal(coverage([], new Set()).pct, 1));

test('usefulness rewards unknown lemmas seen three or more times, weighted by frequency', () => {
  assert.equal(usefulness(new Map([['pomme', 2]]), lz), 0);
  assert.ok(usefulness(new Map([['pomme', 3]]), lz) > 0);
  assert.equal(usefulness(new Map([['pomme', 3]]), lz), Math.log10(1 + 8));
  assert.ok(usefulness(new Map([['aller', 3]]), lz) > usefulness(new Map([['pomme', 3]]), lz), 'frequent words weigh more');
});

describe('loadKnown', () => {
  let pool;
  const addItem = async (kind, fr, { card = true, prompt = null } = {}) => {
    const { rows: [item] } = await pool.query(
      `insert into items (kind, fr, en, prompt, cefr_level, source) values ($1, $2, '{"x"}', $3, 'A1', 'curated') returning id`,
      [kind, fr, prompt],
    );
    if (card) {
      await pool.query('insert into cards (item_id, direction) values ($1, $2)', [item.id, kind === 'grammar_drill' ? 'drill' : 'recog']);
    }
    return item.id;
  };

  before(async () => {
    pool = await getTestPool();
    await addItem('word', 'aller');
    await addItem('word', 'mange');
    await addItem('phrase', 'tout à fait');
    await addItem('word', 'chat', { card: false });
    await addItem('grammar_drill', 'suis', { prompt: 'Je ___ là.' });
  });

  after(async () => {
    await pool.end();
  });

  test('carded words by lemma and form, phrase tokens, not drills or uncarded items', async () => {
    const known = await loadKnown(pool, lz);
    for (const word of ['aller', 'mange', 'manger', 'tout', 'à', 'fait']) assert.ok(known.has(word), word);
    assert.equal(known.has('chat'), false);
    assert.equal(known.has('suis'), false);
    assert.equal(known.has('être'), false);
    assert.equal(await loadKnown(pool, lz), known, 'cached while the card count is unchanged');
  });

  test('loadKnown refreshes after a new card', async () => {
    const before = await loadKnown(pool, lz);
    assert.equal(before.has('chat'), false);
    await pool.query(`insert into cards (item_id, direction) select id, 'recog' from items where fr = 'chat'`);
    const after = await loadKnown(pool, lz);
    assert.notEqual(after, before);
    assert.ok(after.has('chat'));
  });
});
