import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { getTestPool } from './helpers/db.js';
import { loadSeed, validateSeed, applySeed } from '../server/seed.js';

const fixture = (name) => fileURLToPath(new URL(`./fixtures/${name}/`, import.meta.url));
const REAL_SEED = fileURLToPath(new URL('../seed/', import.meta.url));

test('the valid fixture loads in the documented shape', async () => {
  const seed = await loadSeed(fixture('seed'));
  assert.deepEqual(seed.units.map((u) => [u.level, u.unit]), [['A1', 1], ['A1', 2], ['A1', 3]]);
  assert.ok(seed.units.flatMap((u) => u.items).length >= 30);
  assert.equal(seed.units[0].lesson, 'a1-01-etre');

  assert.equal(seed.lessons.length, 1);
  const [lesson] = seed.lessons;
  assert.equal(lesson.slug, 'a1-01-etre');
  assert.equal(lesson.level, 'A1');
  assert.equal(lesson.unit, 1);
  assert.equal(lesson.order, 1);
  assert.equal(lesson.title, 'Être — to be (present tense)');
  assert.match(lesson.body_md, /^# /);
  assert.equal(lesson.drills.length, 10);

  assert.equal(seed.pairs.length, 1);
  assert.ok(Array.isArray(seed.pairs[0].groups));
  assert.deepEqual(seed.readings.map((r) => r.level), ['A2']);
  assert.equal(seed.scenarios.length, 2);
});

test('a valid fixture yields no errors', async () => {
  assert.deepEqual(validateSeed(await loadSeed(fixture('seed'))), []);
});

test('a noun without gender is an error mentioning gender', async () => {
  const errors = validateSeed(await loadSeed(fixture('seed-bad-gender')));
  assert.equal(errors.length, 1, errors.join('\n'));
  assert.match(errors[0], /gender/);
  assert.match(errors[0], /maison/);
});

test('a duplicate (fr, pos) within a level is an error mentioning duplicate', async () => {
  const errors = validateSeed(await loadSeed(fixture('seed-duplicate')));
  assert.equal(errors.length, 1, errors.join('\n'));
  assert.match(errors[0], /duplicate/);
  assert.match(errors[0], /chat/);
});

test('a lesson with 9 drills is an error mentioning drills', async () => {
  const errors = validateSeed(await loadSeed(fixture('seed-few-drills')));
  assert.equal(errors.length, 1, errors.join('\n'));
  assert.match(errors[0], /drills/);
});

test('structural checks: units, lessons, drills and pair groups', async () => {
  const valid = await loadSeed(fixture('seed'));
  const broken = (mutate) => {
    const seed = structuredClone(valid);
    mutate(seed);
    return validateSeed(seed);
  };
  const expectOne = (errors, pattern) => {
    assert.equal(errors.length, 1, errors.join('\n'));
    assert.match(errors[0], pattern);
  };

  expectOne(broken((s) => { s.units[2].unit = 4; }), /contiguous/);
  expectOne(broken((s) => { s.units[1].unit = 1; s.units[2].unit = 2; }), /unit 1 is used more than once/);
  expectOne(broken((s) => { s.units[0].lesson = 'a1-99-missing'; }), /lesson "a1-99-missing" does not exist/);
  expectOne(broken((s) => { s.lessons[0].drills[3].prompt = 'Nous sommes amis.'; }), /drill 4: prompt must contain ___/);
  expectOne(broken((s) => { s.pairs[0].groups.push([0, 99]); }), /group 2 must hold/);
  expectOne(broken((s) => { s.pairs[0].words = s.pairs[0].words.slice(0, 1); s.pairs[0].groups = null; }), /at least 2 words/);
  expectOne(broken((s) => { s.units[0].items[0].en = []; }), /"bonjour": en must list/);
  expectOne(broken((s) => { s.units[0].items[0].pos = ''; }), /"bonjour": pos must be one of/);
});

test('loadSeed tolerates missing lessons, readings, pairs and scenarios', async () => {
  const seed = await loadSeed(fixture('seed-bad-gender'));
  assert.deepEqual([seed.lessons, seed.pairs, seed.readings, seed.scenarios], [[], [], [], []]);
});

test('the real seed/ directory is valid', async () => {
  assert.deepEqual(validateSeed(await loadSeed(REAL_SEED)), []);
});

describe('applySeed', () => {
  let pool;
  let seed;

  before(async () => {
    pool = await getTestPool();
    seed = await loadSeed(fixture('seed'));
  });

  after(async () => {
    await pool?.end();
  });

  test('is idempotent and never touches cards', async () => {
    const first = await applySeed(pool, seed);
    const unitItems = seed.units.flatMap((u) => u.items).length;
    assert.deepEqual(first, {
      items: unitItems + 10, lessons: 1, pairs: 1, readings: 1,
      removed: { items: 0, lessons: 0, pairs: 0, readings: 0 },
    });

    const count = async () => (await pool.query('select count(*)::int as n from items')).rows[0].n;
    const before = await count();
    assert.equal(before, unitItems + 10);

    const { rows: [card] } = await pool.query(
      `insert into cards (item_id, direction)
       select id, 'recog' from items where fr = 'bonjour' returning id, item_id`,
    );

    assert.deepEqual(await applySeed(pool, seed), first);
    assert.equal(await count(), before);
    const { rows } = await pool.query('select item_id from cards where id = $1', [card.id]);
    assert.deepEqual(rows, [{ item_id: card.item_id }]);
  });

  test('maps drills to grammar_drill items', async () => {
    const { rows } = await pool.query(
      `select fr, alt_fr, en, pos, lesson_slug, cefr_level, unit, source
         from items where prompt = $1`,
      ['On ___ à la maison. (être)'],
    );
    assert.deepEqual(rows, [{
      fr: 'est', alt_fr: [], en: ["We're at home."], pos: 'drill',
      lesson_slug: 'a1-01-etre', cefr_level: 'A1', unit: 1, source: 'curated',
    }]);
  });

  test('keeps unit item fields, alt_fr and homographs with different pos', async () => {
    const { rows: [item] } = await pool.query(
      `select kind, alt_fr, en, gender, cefr_level, unit, lesson_slug, prompt from items where fr = 'enchanté'`,
    );
    assert.deepEqual(item, {
      kind: 'phrase', alt_fr: ['enchantée'], en: ['nice to meet you', 'pleased to meet you'],
      gender: null, cefr_level: 'A1', unit: 1, lesson_slug: null, prompt: null,
    });
    const { rows } = await pool.query(`select pos from items where fr = 'la' order by pos`);
    assert.deepEqual(rows.map((r) => r.pos), ['det', 'pron']);
  });

  test('stores lesson, pair groups and reading', async () => {
    const { rows: [lesson] } = await pool.query(
      `select cefr_level, unit, sort_order, title from lessons where slug = 'a1-01-etre'`,
    );
    assert.deepEqual(lesson, { cefr_level: 'A1', unit: 1, sort_order: 1, title: 'Être — to be (present tense)' });
    const { rows: [pair] } = await pool.query(`select groups from minimal_pairs where contrast = 'u/ou'`);
    assert.deepEqual(pair.groups, seed.pairs[0].groups);
    const { rows: [reading] } = await pool.query('select cefr_level, source from readings');
    assert.deepEqual(reading, { cefr_level: 'A2', source: 'curated' });
  });

  test('an edited drill prompt replaces its old row instead of duplicating it', async () => {
    const edited = structuredClone(seed);
    const drill = edited.lessons[0].drills.at(-1);
    const oldPrompt = drill.prompt;
    drill.prompt = `${oldPrompt} (edited)`;
    const total = async () => (await pool.query('select count(*)::int as n from items')).rows[0].n;
    const before = await total();
    try {
      const counts = await applySeed(pool, edited);
      const { rows } = await pool.query(
        'select prompt from items where lesson_slug = $1 and prompt like $2',
        [edited.lessons[0].slug, `${oldPrompt}%`],
      );
      assert.deepEqual(rows, [{ prompt: drill.prompt }]);
      assert.equal(await total(), before);
      assert.deepEqual(counts.removed, { items: 1, lessons: 0, pairs: 0, readings: 0 });
    } finally {
      await applySeed(pool, seed);
    }
  });

  test('removes curated rows gone from the seed, keeping progress and other sources', async () => {
    const { rows: [carded] } = await pool.query(
      `insert into items (kind, fr, en, cefr_level, source) values ('word', 'vieux', '{old}', 'A1', 'curated') returning id`,
    );
    await pool.query(`insert into cards (item_id, direction) values ($1, 'recog')`, [carded.id]);
    await pool.query(
      `insert into items (kind, fr, en, cefr_level, source) values
         ('word', 'ancien', '{former}', 'A1', 'curated'), ('word', 'lexical', '{lexical}', 'B1', 'lexique'),
         ('word', 'mien', '{mine}', 'A2', 'user')`,
    );
    await pool.query(`insert into lessons (slug, cefr_level, title, body_md) values ('gone', 'A1', 'Gone', 'x')`);
    await pool.query(
      `insert into minimal_pairs (contrast, cefr_level, words) values
         ('gone', 'A1', '[]'), ('played', 'A1', '[{"fr":"a","en":"a"}]')`,
    );
    await pool.query(
      `insert into pair_log (pair_id, played, chosen, correct) select id, 'a', 'a', true from minimal_pairs where contrast = 'played'`,
    );
    await pool.query(
      `insert into readings (cefr_level, title, body_fr, read_at) values ('A2', 'Gone', 'x', null), ('A2', 'Read', 'x', now())`,
    );
    try {
      const counts = await applySeed(pool, seed);
      assert.deepEqual(counts.removed, { items: 1, lessons: 1, pairs: 1, readings: 1 });
      const { rows: items } = await pool.query(`select fr from items where fr in ('vieux', 'ancien', 'lexical', 'mien') order by fr`);
      assert.deepEqual(items.map((r) => r.fr), ['lexical', 'mien', 'vieux']);
      assert.equal((await pool.query(`select 1 from lessons where slug = 'gone'`)).rowCount, 0);
      const { rows: pairs } = await pool.query(`select contrast from minimal_pairs where contrast in ('gone', 'played')`);
      assert.deepEqual(pairs.map((r) => r.contrast), ['played']);
      const { rows: readings } = await pool.query(`select title from readings where title in ('Gone', 'Read')`);
      assert.deepEqual(readings.map((r) => r.title), ['Read']);
    } finally {
      await pool.query(`delete from items where fr in ('vieux', 'lexical', 'mien')`);
      await pool.query(`delete from minimal_pairs where contrast = 'played'`);
      await pool.query(`delete from readings where title = 'Read'`);
    }
  });
});
