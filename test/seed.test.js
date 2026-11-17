import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { getTestPool } from './helpers/db.js';
import { loadSeed, validateSeed, applySeed, needsSeed } from '../server/seed.js';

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
  assert.equal(lesson.drills, undefined);
  assert.equal(lesson.exercises.length, 5);
  const [first] = lesson.exercises;
  assert.deepEqual([first.type, first.level, first.items.length], ['fill', 1, 10]);
  assert.equal(typeof first.instruction, 'string');
  assert.deepEqual(first.items[0], {
    prompt: 'Je ___ étudiant. (être)', answer: ['suis'], en: 'I am a student.', note: 'With je, être is suis.',
  });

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

test('a lesson whose Exercice 1 has 9 items is an error', async () => {
  const errors = validateSeed(await loadSeed(fixture('seed-few-drills')));
  assert.equal(errors.length, 1, errors.join('\n'));
  assert.match(errors[0], /Exercice 1.*at least 10 items/);
  assert.match(errors[0], /^lessons\/a1-01-avoir\.md: /);
});

test('structural checks: units, lessons, exercises and pair groups', async () => {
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
  expectOne(broken((s) => { s.lessons[0].exercises[0].items[3].prompt = 'Nous sommes amis.'; }), /Exercice 1 item 4: prompt needs ___/);
  expectOne(broken((s) => { s.pairs[0].groups.push([0, 99]); }), /group 2 must hold/);
  expectOne(broken((s) => { s.pairs[0].words = s.pairs[0].words.slice(0, 1); s.pairs[0].groups = null; }), /at least 2 words/);
  expectOne(broken((s) => { s.units[0].items[0].en = []; }), /"bonjour": en must list/);
  expectOne(broken((s) => { s.units[0].items[0].pos = ''; }), /"bonjour": pos must be one of/);
});

test('exercise rules: count, Exercice 1, levels, types, item counts, notes and prompts', async () => {
  const valid = await loadSeed(fixture('seed'));
  const broken = (mutate) => {
    const seed = structuredClone(valid);
    mutate(seed.lessons[0].exercises, seed);
    return validateSeed(seed);
  };
  const expectOne = (errors, pattern) => {
    assert.equal(errors.length, 1, errors.join('\n'));
    assert.match(errors[0], pattern);
  };

  expectOne(broken((ex) => { ex.pop(); }), /^lessons\/a1-01-etre\.md: .*5–6 exercises/);
  expectOne(broken((ex) => {
    ex[0].type = 'choice';
    for (const item of ex[0].items) item.options = [item.answer[0], 'x'];
  }), /Exercice 1 must be fill/);
  expectOne(broken((ex) => { ex[0].level = 2; ex[1].level = 2; }), /Exercice 1 must be fill at level 1/);
  expectOne(broken((ex) => { ex[2].level = 3; }), /Exercice 4: level must not go down/);
  expectOne(broken((ex) => { ex[1].type = 'fill'; ex[3].type = 'translate'; }), /at least 4 types/);
  expectOne(broken((ex) => { ex[1].items.pop(); }), /Exercice 2: .*6–10 items/);
  expectOne(broken((ex) => { delete ex[2].items[1].note; }), /^lessons\/a1-01-etre\.md: Exercice 3 item 2: .*note/);
  expectOne(broken((ex) => { ex[1].items[0].options = ['es', 'est']; }), /Exercice 2 item 1: answer must be one of its options/);
  expectOne(broken((ex) => { ex[4].type = 'nope'; }), /Exercice 5: type must be one of/);
  expectOne(broken((ex, seed) => {
    const copy = structuredClone(seed.lessons[0]);
    copy.slug = 'a1-02-copy';
    copy.file = 'lessons/a1-02-copy.md';
    for (const item of copy.exercises.flatMap((e) => e.items)) item.prompt += ' (bis)';
    copy.exercises[1].items[0].prompt = ex[1].items[0].prompt;
    seed.lessons.push(copy);
  }), /^lessons\/a1-02-copy\.md: Exercice 2 item 1: duplicate prompt "Je ___ content\." in A1, already in lessons\/a1-01-etre\.md/);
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

  test('a reseed from the old drills keeps the drill cards on the same items', async () => {
    const [lesson] = seed.lessons;
    await pool.query(
      `insert into lessons (slug, cefr_level, unit, sort_order, title, body_md) values ($1, $2, $3, $4, $5, $6)`,
      [lesson.slug, lesson.level, lesson.unit, lesson.order, lesson.title, lesson.body_md],
    );
    // As the drills seed inserted them, before exercises existed.
    for (const drill of lesson.exercises[0].items) {
      await pool.query(
        `insert into items (kind, fr, alt_fr, en, prompt, lesson_slug, cefr_level, unit, pos, source)
         values ('grammar_drill', $1, $2, $3, $4, $5, $6, $7, 'drill', 'curated')`,
        [drill.answer[0], drill.answer.slice(1), [drill.en], drill.prompt, lesson.slug, lesson.level, lesson.unit],
      );
    }
    const drill = lesson.exercises[0].items[2];
    const { rows: [card] } = await pool.query(
      `insert into cards (item_id, direction) select id, 'drill' from items where prompt = $1 returning id, item_id`,
      [drill.prompt],
    );

    await applySeed(pool, seed);

    const { rows } = await pool.query('select item_id from cards where id = $1', [card.id]);
    assert.deepEqual(rows, [{ item_id: card.item_id }]);
    const { rows: items } = await pool.query(
      `select i.id, e.position, i.note, i.options from items i left join exercises e on e.id = i.exercise_id
        where i.prompt = $1`,
      [drill.prompt],
    );
    assert.deepEqual(items, [{ id: card.item_id, position: 1, note: drill.note, options: null }]);
    await pool.query('delete from cards where id = $1', [card.id]);
  });

  test('is idempotent and never touches cards', async () => {
    const first = await applySeed(pool, seed);
    const unitItems = seed.units.flatMap((u) => u.items).length;
    const lessonItems = seed.lessons.flatMap((l) => l.exercises.flatMap((e) => e.items)).length;
    assert.equal(lessonItems, 34);
    assert.deepEqual(first, {
      items: unitItems + lessonItems, lessons: 1, exercises: 5, pairs: 1, readings: 1,
      removed: { items: 0, lessons: 0, exercises: 0, pairs: 0, readings: 0 },
    });

    const count = async () => (await pool.query('select count(*)::int as n from items')).rows[0].n;
    const before = await count();
    assert.equal(before, unitItems + lessonItems);

    const { rows: [card] } = await pool.query(
      `insert into cards (item_id, direction)
       select id, 'recog' from items where fr = 'bonjour' returning id, item_id`,
    );

    assert.deepEqual(await applySeed(pool, seed), first);
    assert.equal(await count(), before);
    const { rows } = await pool.query('select item_id from cards where id = $1', [card.id]);
    assert.deepEqual(rows, [{ item_id: card.item_id }]);
  });

  test('maps exercise items to grammar_drill items of their exercise', async () => {
    const byPrompt = async (prompt) => (await pool.query(
      `select i.kind, i.fr, i.alt_fr, i.en, i.pos, i.lesson_slug, i.cefr_level, i.unit, i.source, i.options, i.note,
              e.position
         from items i join exercises e on e.id = i.exercise_id where i.prompt = $1`,
      [prompt],
    )).rows;
    const drill = {
      kind: 'grammar_drill', pos: 'drill', lesson_slug: 'a1-01-etre', cefr_level: 'A1', unit: 1, source: 'curated',
    };
    assert.deepEqual(await byPrompt('On ___ à la maison. (être)'), [{
      ...drill, fr: 'est', alt_fr: [], en: ["We're at home."], options: null, note: 'On takes the il form: est.', position: 1,
    }]);
    assert.deepEqual(await byPrompt('Je ___ content.'), [{
      ...drill, fr: 'suis', alt_fr: [], en: ['I am happy.'], options: ['suis', 'es', 'est'], note: 'With je, être is suis.',
      position: 2,
    }]);
    assert.deepEqual(await byPrompt('I am tired.'), [{
      ...drill, fr: 'Je suis fatigué.', alt_fr: ['Je suis fatiguée.'], en: [], options: null, note: 'I am is je suis.',
      position: 5,
    }]);
  });

  test('stores the exercises in order, and a second apply changes nothing', async () => {
    const snapshot = async () => ({
      exercises: (await pool.query(
        'select id, lesson_slug, position, type, level, instruction from exercises order by position',
      )).rows,
      items: (await pool.query(
        `select id, exercise_id, options, note from items where kind = 'grammar_drill' order by id`,
      )).rows,
    });
    const before = await snapshot();
    assert.deepEqual(before.exercises.map((e) => [e.lesson_slug, e.position, e.type, e.level]), [
      ['a1-01-etre', 1, 'fill', 1], ['a1-01-etre', 2, 'choice', 1], ['a1-01-etre', 3, 'conjugate', 2],
      ['a1-01-etre', 4, 'transform', 2], ['a1-01-etre', 5, 'translate', 3],
    ]);
    assert.equal(before.exercises[3].instruction, 'Make each sentence plural.');
    assert.equal(before.items.length, 34);
    assert.ok(before.items.every((i) => i.exercise_id !== null));
    await applySeed(pool, seed);
    assert.deepEqual(await snapshot(), before);
  });

  test('an exercise gone from the seed is removed unless one of its items has a card', async () => {
    const without = structuredClone(seed);
    const gone = without.lessons[0].exercises.pop();
    const exercise5 = async () => (await pool.query(
      `select id from exercises where lesson_slug = 'a1-01-etre' and position = 5`,
    )).rows;
    try {
      const counts = await applySeed(pool, without);
      assert.deepEqual(counts.removed, { items: 6, lessons: 0, exercises: 1, pairs: 0, readings: 0 });
      assert.equal(counts.exercises, 4);
      assert.deepEqual(await exercise5(), []);

      await applySeed(pool, seed);
      const [kept] = await exercise5();
      await pool.query(
        `insert into cards (item_id, direction) select id, 'drill' from items where prompt = $1`,
        [gone.items[0].prompt],
      );
      const again = await applySeed(pool, without);
      assert.deepEqual(again.removed, { items: 5, lessons: 0, exercises: 0, pairs: 0, readings: 0 });
      assert.deepEqual(await exercise5(), [kept]);
      const { rows } = await pool.query('select exercise_id from items where prompt = $1', [gone.items[0].prompt]);
      assert.deepEqual(rows, [{ exercise_id: kept.id }]);
    } finally {
      await pool.query(`delete from cards where direction = 'drill'`);
      await applySeed(pool, seed);
    }
  });

  test('an exercise with attempts is kept, with its lesson, even when none of its items has a card', async () => {
    const exercise5 = async () => (await pool.query(
      `select id from exercises where lesson_slug = 'a1-01-etre' and position = 5`,
    )).rows;
    const [kept] = await exercise5();
    const { rows: [attempt] } = await pool.query(
      `insert into exercise_attempts (exercise_id, total, pending) values ($1, 6, '{1}') returning id`, [kept.id],
    );
    const without = structuredClone(seed);
    without.lessons[0].exercises.pop();
    const noLessons = { ...structuredClone(seed), lessons: [] };
    try {
      const counts = await applySeed(pool, without);
      assert.deepEqual(counts.removed, { items: 6, lessons: 0, exercises: 0, pairs: 0, readings: 0 });
      assert.deepEqual(await exercise5(), [kept]);

      const gone = await applySeed(pool, noLessons);
      assert.equal(gone.removed.exercises, 4, 'every exercise but the one with an attempt');
      assert.equal(gone.removed.lessons, 0, 'the lesson stays while one of its exercises does');
      assert.deepEqual(await exercise5(), [kept]);
      const { rows } = await pool.query('select id from exercise_attempts where id = $1', [attempt.id]);
      assert.deepEqual(rows, [{ id: attempt.id }]);
    } finally {
      await pool.query('truncate exercise_attempts restart identity');
      await applySeed(pool, seed);
    }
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
    const drill = edited.lessons[0].exercises[0].items.at(-1);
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
      assert.deepEqual(counts.removed, { items: 1, lessons: 0, exercises: 0, pairs: 0, readings: 0 });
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
      assert.deepEqual(counts.removed, { items: 1, lessons: 1, exercises: 0, pairs: 1, readings: 1 });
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

describe('needsSeed', () => {
  let pool;

  before(async () => {
    pool = await getTestPool();
  });

  after(async () => {
    await pool?.end();
  });

  test('an empty database needs the seed', async () => {
    assert.equal(await needsSeed(pool), 'empty');
  });

  test('lessons and items without exercises (an upgrade) need the exercises; after applySeed nothing does', async () => {
    const seed = await loadSeed(fixture('seed'));
    await applySeed(pool, seed);
    // As a database seeded before migration 006 looks once it has run.
    await pool.query("delete from items where kind = 'grammar_drill'");
    await pool.query('delete from exercises');
    const { rows: [counts] } = await pool.query(
      'select (select count(*) from lessons)::int as lessons, (select count(*) from items)::int as items',
    );
    assert.ok(counts.lessons > 0 && counts.items > 0);
    assert.equal(await needsSeed(pool), 'exercises');

    const applied = await applySeed(pool, seed);
    assert.equal(applied.exercises, 5);
    assert.equal(await needsSeed(pool), null);
  });
});
