import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { EXERCISE_TYPES, itemShapeErrors } from './exercises/shape.js';

export const LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];
export const ITEM_KINDS = ['word', 'phrase'];
export const POS = ['noun', 'verb', 'adj', 'adv', 'pron', 'det', 'prep', 'conj', 'interj', 'num', 'expr'];
export const MIN_DRILLS = 10;
const EXERCISE_LEVELS = [1, 2, 3];
const MIN_EXERCISES = 5;
const MAX_EXERCISES = 6;
const MIN_TYPES = 4;
const MIN_ITEMS = 6;
const MAX_ITEMS = 10;
const TYPES_WITH_OPTIONS = ['choice', 'order'];

const LEVEL_DIR = /^[abc][12]$/i;
const UNIT_FILE = /^unit-.+\.json$/;

// ---------- loading ----------

async function readText(file) {
  return (await readFile(file, 'utf8')).replace(/^\uFEFF/, '');
}

async function readJson(file, fallback) {
  let text;
  try {
    text = await readText(file);
  } catch (err) {
    if (err.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`${file}: invalid JSON: ${err.message}`);
  }
}

async function listDir(dir) {
  try {
    return (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

function unquote(value) {
  const m = value.match(/^(["'])(.*)\1$/);
  return m ? m[2] : value;
}

function toInt(value) {
  if (value === undefined || value === '') return null;
  return /^-?\d+$/.test(value) ? Number(value) : value;
}

// Frontmatter is `key: value` lines between two `---` lines at the top of the file.
export function parseLesson(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return { meta: {}, body: text.trim() };
  const end = lines.findIndex((line, i) => i > 0 && line.trim() === '---');
  if (end === -1) return { meta: {}, body: text.trim() };
  const meta = {};
  for (const line of lines.slice(1, end)) {
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    meta[line.slice(0, colon).trim()] = unquote(line.slice(colon + 1).trim());
  }
  return { meta, body: lines.slice(end + 1).join('\n').trim() };
}

async function loadUnits(dir) {
  const units = [];
  for (const levelDir of await listDir(dir)) {
    if (!levelDir.isDirectory() || !LEVEL_DIR.test(levelDir.name)) continue;
    for (const entry of await listDir(path.join(dir, levelDir.name))) {
      if (!entry.isFile() || !UNIT_FILE.test(entry.name)) continue;
      const unit = await readJson(path.join(dir, levelDir.name, entry.name));
      units.push({ ...unit, file: `${levelDir.name}/${entry.name}`, dir_level: levelDir.name.toUpperCase() });
    }
  }
  return units;
}

async function loadLessons(dir) {
  const lessonsDir = path.join(dir, 'lessons');
  const lessons = [];
  for (const entry of await listDir(lessonsDir)) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    const slug = entry.name.slice(0, -'.md'.length);
    const { meta, body } = parseLesson(await readText(path.join(lessonsDir, entry.name)));
    lessons.push({
      slug,
      file: `lessons/${entry.name}`,
      level: meta.level,
      unit: toInt(meta.unit),
      order: toInt(meta.order) ?? 0,
      title: meta.title,
      body_md: body,
      exercises: await readJson(path.join(lessonsDir, `${slug}.exercises.json`), []),
    });
  }
  return lessons;
}

async function loadReadings(dir) {
  const readings = [];
  for (const entry of await listDir(path.join(dir, 'readings'))) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    readings.push({ ...(await readJson(path.join(dir, 'readings', entry.name))), file: `readings/${entry.name}` });
  }
  return readings;
}

async function readList(file) {
  const list = await readJson(file, []);
  if (!Array.isArray(list)) throw new Error(`${file}: must contain a JSON array`);
  return list;
}

export function loadScenarios(dir) {
  return readList(path.join(dir, 'scenarios.json'));
}

export async function loadSeed(dir) {
  return {
    units: await loadUnits(dir),
    lessons: await loadLessons(dir),
    pairs: await readList(path.join(dir, 'minimal_pairs.json')),
    readings: await loadReadings(dir),
    scenarios: await loadScenarios(dir),
  };
}

// ---------- validation ----------

const nonEmpty = (s) => typeof s === 'string' && s.trim() !== '';
const isStringList = (list) => Array.isArray(list) && list.every(nonEmpty);
const isPositiveInt = (n) => Number.isInteger(n) && n > 0;
const label = (fr) => JSON.stringify(fr ?? null);

function checkLevel(errors, where, level) {
  if (!LEVELS.includes(level)) errors.push(`${where}: level must be one of ${LEVELS.join(', ')} (got ${label(level)})`);
}

function checkItem(errors, where, item) {
  const at = `${where}: item ${label(item?.fr)}`;
  if (!nonEmpty(item?.fr)) errors.push(`${at}: fr must be a non-empty string`);
  if (!isStringList(item?.en) || item.en.length === 0) errors.push(`${at}: en must list at least one gloss`);
  if (!ITEM_KINDS.includes(item?.kind)) errors.push(`${at}: kind must be one of ${ITEM_KINDS.join(', ')} (got ${label(item?.kind)})`);
  if (!POS.includes(item?.pos)) errors.push(`${at}: pos must be one of ${POS.join(', ')} (got ${label(item?.pos)})`);
  if (item?.pos === 'noun' && !['m', 'f'].includes(item.gender)) errors.push(`${at}: a noun needs gender "m" or "f"`);
  if (item?.alt_fr !== undefined && !isStringList(item.alt_fr)) errors.push(`${at}: alt_fr must be a list of non-empty strings`);
}

function validateUnits(errors, seed, lessonsBySlug) {
  const unitsByLevel = new Map();
  const itemsByLevel = new Map();
  for (const unit of seed.units) {
    const where = unit.file ?? `unit ${unit.unit}`;
    checkLevel(errors, where, unit.level);
    if (unit.dir_level && unit.level !== unit.dir_level) errors.push(`${where}: level ${label(unit.level)} does not match its folder`);
    if (!isPositiveInt(unit.unit)) errors.push(`${where}: unit must be a positive integer`);
    if (!nonEmpty(unit.title)) errors.push(`${where}: title is required`);

    if (unit.lesson !== undefined && unit.lesson !== null) {
      const lesson = lessonsBySlug.get(unit.lesson);
      if (!lesson) errors.push(`${where}: lesson ${label(unit.lesson)} does not exist`);
      else if (lesson.level !== unit.level || lesson.unit !== unit.unit) {
        errors.push(`${where}: lesson ${label(unit.lesson)} belongs to ${lesson.level} unit ${lesson.unit}, not ${unit.level} unit ${unit.unit}`);
      }
    }

    if (!unitsByLevel.has(unit.level)) unitsByLevel.set(unit.level, []);
    unitsByLevel.get(unit.level).push(unit.unit);

    if (!Array.isArray(unit.items) || unit.items.length === 0) {
      errors.push(`${where}: items must be a non-empty list`);
      continue;
    }
    if (!itemsByLevel.has(unit.level)) itemsByLevel.set(unit.level, new Map());
    const seen = itemsByLevel.get(unit.level);
    for (const item of unit.items) {
      checkItem(errors, where, item);
      if (!nonEmpty(item?.fr)) continue;
      const key = `${item.fr}\u0000${item.pos}`;
      if (seen.has(key)) {
        errors.push(`${where}: duplicate item ${label(item.fr)} (${item.pos}) in ${unit.level}, already in ${seen.get(key)}`);
      } else {
        seen.set(key, where);
      }
    }
  }

  for (const [level, numbers] of unitsByLevel) {
    const valid = numbers.filter(isPositiveInt).sort((a, b) => a - b);
    const repeated = [...new Set(valid.filter((n, i) => valid.indexOf(n) !== i))];
    for (const n of repeated) errors.push(`${level}: unit ${n} is used more than once`);
    const distinct = [...new Set(valid)];
    if (distinct.length && distinct.at(-1) - distinct[0] + 1 !== distinct.length) {
      errors.push(`${level}: unit numbers must be contiguous (got ${distinct.join(', ')})`);
    }
  }
}

function validateLessons(errors, seed) {
  const promptsByLevel = new Map();
  for (const lesson of seed.lessons) {
    const where = lesson.file ?? `lesson ${lesson.slug}`;
    checkLevel(errors, where, lesson.level);
    if (!nonEmpty(lesson.title)) errors.push(`${where}: frontmatter title is required`);
    if (lesson.unit !== null && !isPositiveInt(lesson.unit)) errors.push(`${where}: frontmatter unit must be a positive integer`);
    if (!Number.isInteger(lesson.order)) errors.push(`${where}: frontmatter order must be an integer`);
    if (!nonEmpty(lesson.body_md)) errors.push(`${where}: body is empty`);

    if (!promptsByLevel.has(lesson.level)) promptsByLevel.set(lesson.level, new Map());
    validateExercises(errors, where, lesson, promptsByLevel.get(lesson.level));
  }
}

// `seen` maps the prompts of the lesson's CEFR level to where they first appear.
function validateExercises(errors, where, lesson, seen) {
  const exercises = Array.isArray(lesson.exercises) ? lesson.exercises : [];
  if (exercises.length < MIN_EXERCISES || exercises.length > MAX_EXERCISES) {
    errors.push(`${where}: needs ${MIN_EXERCISES}–${MAX_EXERCISES} exercises in ${lesson.slug}.exercises.json (has ${exercises.length})`);
  }
  const [first] = exercises;
  if (first && (first.type !== 'fill' || first.level !== 1)) {
    errors.push(`${where}: Exercice 1 must be fill at level 1 (got ${label(first.type)} at level ${label(first.level)})`);
  }
  const types = new Set(exercises.map((e) => e?.type).filter((t) => EXERCISE_TYPES.includes(t)));
  if (exercises.length && types.size < MIN_TYPES) {
    errors.push(`${where}: needs at least ${MIN_TYPES} types of exercise (has ${types.size}: ${[...types].join(', ')})`);
  }

  let lastLevel = 0;
  exercises.forEach((exercise, i) => {
    const at = `${where}: Exercice ${i + 1}`;
    const typeKnown = EXERCISE_TYPES.includes(exercise?.type);
    if (!typeKnown) errors.push(`${at}: type must be one of ${EXERCISE_TYPES.join(', ')} (got ${label(exercise?.type)})`);
    if (!EXERCISE_LEVELS.includes(exercise?.level)) {
      errors.push(`${at}: level must be one of ${EXERCISE_LEVELS.join(', ')} (got ${label(exercise?.level)})`);
    } else {
      if (exercise.level < lastLevel) errors.push(`${at}: level must not go down (${lastLevel} before it, ${exercise.level} here)`);
      lastLevel = exercise.level;
    }
    if (!nonEmpty(exercise?.instruction)) errors.push(`${at}: instruction is required`);

    const items = Array.isArray(exercise?.items) ? exercise.items : [];
    if (i === 0 && items.length < MIN_DRILLS) errors.push(`${at}: needs at least ${MIN_DRILLS} items (has ${items.length})`);
    if (i > 0 && (items.length < MIN_ITEMS || items.length > MAX_ITEMS)) {
      errors.push(`${at}: needs ${MIN_ITEMS}–${MAX_ITEMS} items (has ${items.length})`);
    }
    items.forEach((item, j) => {
      const atItem = `${at} item ${j + 1}`;
      if (typeKnown) for (const error of itemShapeErrors(exercise.type, item)) errors.push(`${atItem}: ${error}`);
      if (item?.en !== undefined && !nonEmpty(item.en)) errors.push(`${atItem}: en must be text when given`);
      if (!nonEmpty(item?.prompt)) return;
      if (seen.has(item.prompt)) {
        errors.push(`${atItem}: duplicate prompt ${label(item.prompt)} in ${lesson.level}, already in ${seen.get(item.prompt)}`);
      } else {
        seen.set(item.prompt, atItem);
      }
    });
  });
}

function validatePairs(errors, seed) {
  const seen = new Set();
  seed.pairs.forEach((set, i) => {
    const where = `minimal_pairs.json: set ${i + 1} (${set?.contrast})`;
    if (!nonEmpty(set?.contrast)) errors.push(`${where}: contrast is required`);
    checkLevel(errors, where, set?.level);
    const key = `${set?.contrast}\u0000${set?.level}`;
    if (seen.has(key)) errors.push(`${where}: duplicate contrast ${label(set.contrast)} in ${set.level}`);
    seen.add(key);

    const words = Array.isArray(set?.words) ? set.words : [];
    if (words.length < 2) errors.push(`${where}: needs at least 2 words`);
    words.forEach((w, j) => {
      if (!nonEmpty(w?.fr) || !nonEmpty(w?.en)) errors.push(`${where}: word ${j} needs fr and en`);
    });
    if (set?.groups === undefined || set.groups === null) return;
    if (!Array.isArray(set.groups)) {
      errors.push(`${where}: groups must be a list of index lists`);
      return;
    }
    set.groups.forEach((group, g) => {
      const ok = Array.isArray(group)
        && group.length >= 2 && group.length <= 3
        && new Set(group).size === group.length
        && group.every((n) => Number.isInteger(n) && n >= 0 && n < words.length);
      if (!ok) errors.push(`${where}: group ${g} must hold 2–3 distinct indexes of words (got ${JSON.stringify(group)})`);
    });
  });
}

function validateReadings(errors, seed) {
  const seen = new Set();
  for (const reading of seed.readings) {
    const where = reading.file ?? `reading ${label(reading.title)}`;
    checkLevel(errors, where, reading.level);
    if (!nonEmpty(reading.title)) errors.push(`${where}: title is required`);
    if (!nonEmpty(reading.body_fr)) errors.push(`${where}: body_fr is required`);
    const key = `${reading.level}\u0000${reading.title}`;
    if (seen.has(key)) errors.push(`${where}: duplicate reading title ${label(reading.title)} in ${reading.level}`);
    seen.add(key);
  }
}

function validateScenarios(errors, seed) {
  const seen = new Set();
  seed.scenarios.forEach((scenario, i) => {
    const where = `scenarios.json: scenario ${i + 1} (${scenario?.id})`;
    for (const field of ['id', 'title', 'setup_en', 'bot_role_fr']) {
      if (!nonEmpty(scenario?.[field])) errors.push(`${where}: ${field} is required`);
    }
    checkLevel(errors, where, scenario?.level);
    if (seen.has(scenario?.id)) errors.push(`${where}: duplicate scenario id ${label(scenario.id)}`);
    seen.add(scenario?.id);
  });
}

export function validateSeed(seed) {
  const errors = [];
  const lessonsBySlug = new Map(seed.lessons.map((l) => [l.slug, l]));
  validateUnits(errors, seed, lessonsBySlug);
  validateLessons(errors, seed);
  validatePairs(errors, seed);
  validateReadings(errors, seed);
  validateScenarios(errors, seed);
  return errors;
}

// ---------- applying ----------

// Why startup should apply the seed: 'empty' for a new database, 'exercises' when the
// lessons were seeded before exercises existed (an upgrade), or null when nothing is missing.
export async function needsSeed(pool) {
  const { rows: [counts] } = await pool.query(
    `select (select count(*) from items)::int as items,
            (select count(*) from lessons)::int as lessons,
            (select count(*) from exercises)::int as exercises`,
  );
  if (counts.items === 0) return 'empty';
  if (counts.lessons > 0 && counts.exercises === 0) return 'exercises';
  return null;
}

// Upsert on the natural key (migrations/002). Columns other importers fill
// (audio_url, and examples the seed leaves out) are kept.
const UPSERT_ITEM = `
  insert into items (kind, fr, alt_fr, en, prompt, lesson_slug, cefr_level, unit, freq_rank, pos, gender,
                     example_fr, example_en, source, exercise_id, options, note)
  values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'curated', $14, $15, $16)
  on conflict (fr, kind, cefr_level, (coalesce(pos, '')), (coalesce(prompt, ''))) do update set
    alt_fr = excluded.alt_fr,
    en = excluded.en,
    lesson_slug = excluded.lesson_slug,
    unit = excluded.unit,
    freq_rank = excluded.freq_rank,
    gender = excluded.gender,
    example_fr = coalesce(excluded.example_fr, items.example_fr),
    example_en = coalesce(excluded.example_en, items.example_en),
    exercise_id = excluded.exercise_id,
    options = excluded.options,
    note = excluded.note
  returning id`;

const UPSERT_EXERCISE = `
  insert into exercises (lesson_slug, position, type, level, instruction)
  values ($1, $2, $3, $4, $5)
  on conflict (lesson_slug, position) do update set
    type = excluded.type, level = excluded.level, instruction = excluded.instruction
  returning id`;

const UPSERT_LESSON = `
  insert into lessons (slug, cefr_level, unit, sort_order, title, body_md)
  values ($1, $2, $3, $4, $5, $6)
  on conflict (slug) do update set
    cefr_level = excluded.cefr_level, unit = excluded.unit, sort_order = excluded.sort_order,
    title = excluded.title, body_md = excluded.body_md`;

const UPSERT_PAIR = `
  insert into minimal_pairs (contrast, cefr_level, words, groups)
  values ($1, $2, $3, $4)
  on conflict (contrast, cefr_level) do update set words = excluded.words, groups = excluded.groups`;

const UPSERT_READING = `
  insert into readings (cefr_level, title, body_fr, body_en)
  values ($1, $2, $3, $4)
  on conflict (cefr_level, title) where source = 'curated' do update set body_fr = excluded.body_fr, body_en = excluded.body_en`;

// Removes curated content the seed no longer has, unless the learner's progress refers to it:
// items with cards, exercises with carded items or attempts, lessons whose items or exercises remain,
// pair sets with trials and readings already read.
async function pruneSeed(client, seed, itemIds) {
  const rowCount = async (sql, params) => (await client.query(sql, params)).rowCount;
  const exerciseKeys = seed.lessons.flatMap((l) => l.exercises.map((_, i) => [l.slug, i + 1]));
  return {
    items: await rowCount(
      `delete from items i
        where i.source = 'curated' and i.kind in ('word', 'phrase', 'grammar_drill')
          and not (i.id = any($1::int[]))
          and not exists (select 1 from cards c where c.item_id = i.id)`,
      [itemIds],
    ),
    // Before lessons: a pruned lesson's exercises would otherwise go by cascade, uncounted.
    exercises: await rowCount(
      `delete from exercises e
        where (e.lesson_slug, e.position) not in (select * from unnest($1::text[], $2::int[]))
          and not exists (select 1 from items i join cards c on c.item_id = i.id where i.exercise_id = e.id)
          and not exists (select 1 from exercise_attempts a where a.exercise_id = e.id)`,
      [exerciseKeys.map(([slug]) => slug), exerciseKeys.map(([, position]) => position)],
    ),
    lessons: await rowCount(
      `delete from lessons l
        where not (l.slug = any($1::text[]))
          and not exists (select 1 from items i where i.lesson_slug = l.slug)
          and not exists (select 1 from exercises e where e.lesson_slug = l.slug)`,
      [seed.lessons.map((l) => l.slug)],
    ),
    pairs: await rowCount(
      `delete from minimal_pairs p
        where (p.contrast, p.cefr_level) not in (select * from unnest($1::text[], $2::text[]))
          and not exists (select 1 from pair_log pl where pl.pair_id = p.id)`,
      [seed.pairs.map((s) => s.contrast), seed.pairs.map((s) => s.level)],
    ),
    readings: await rowCount(
      `delete from readings r
        where r.source = 'curated' and r.read_at is null
          and (r.cefr_level, r.title) not in (select * from unnest($1::text[], $2::text[]))`,
      [seed.readings.map((r) => r.level), seed.readings.map((r) => r.title)],
    ),
  };
}

export async function applySeed(pool, seed) {
  const counts = { items: 0, lessons: 0, exercises: 0, pairs: 0, readings: 0 };
  const itemIds = [];
  const client = await pool.connect();
  try {
    await client.query('begin');
    const upsertItem = async (params) => {
      itemIds.push((await client.query(UPSERT_ITEM, params)).rows[0].id);
      counts.items++;
    };
    for (const unit of seed.units) {
      for (const item of unit.items) {
        await upsertItem([
          item.kind, item.fr, item.alt_fr ?? [], item.en, null, null, unit.level, unit.unit,
          item.freq_rank ?? null, item.pos, item.gender ?? null, item.example_fr ?? null, item.example_en ?? null,
          null, null, null,
        ]);
      }
    }
    for (const lesson of seed.lessons) {
      await client.query(UPSERT_LESSON, [lesson.slug, lesson.level, lesson.unit, lesson.order, lesson.title, lesson.body_md]);
      counts.lessons++;
      for (const [i, exercise] of lesson.exercises.entries()) {
        const { rows: [{ id: exerciseId }] } = await client.query(
          UPSERT_EXERCISE, [lesson.slug, i + 1, exercise.type, exercise.level, exercise.instruction],
        );
        counts.exercises++;
        const withOptions = TYPES_WITH_OPTIONS.includes(exercise.type);
        for (const item of exercise.items) {
          await upsertItem([
            'grammar_drill', item.answer[0], item.answer.slice(1), item.en ? [item.en] : [], item.prompt, lesson.slug,
            lesson.level, lesson.unit, null, 'drill', null, null, null,
            exerciseId, withOptions ? item.options : null, item.note,
          ]);
        }
      }
    }
    for (const set of seed.pairs) {
      await client.query(UPSERT_PAIR, [set.contrast, set.level, JSON.stringify(set.words), set.groups ? JSON.stringify(set.groups) : null]);
      counts.pairs++;
    }
    for (const reading of seed.readings) {
      await client.query(UPSERT_READING, [reading.level, reading.title, reading.body_fr, reading.body_en ?? null]);
      counts.readings++;
    }
    counts.removed = await pruneSeed(client, seed, itemIds);
    await client.query('commit');
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return counts;
}
