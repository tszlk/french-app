import { acceptedAnswers, nounAnswer } from './grade.js';
import { checkAnswer } from './grader.js';
import { LEVELS } from './seed.js';
import { getSettings } from './settings.js';
import { isMastered } from './srs.js';

const WARN_PCT = 0.7;
const COMPLETE_PCT = 0.85;
const PLACEMENT_SIZE = 30;
const PLACEMENT_PASS = 0.8;

// Items that count towards a level: anything with an English meaning, except the items of a
// lesson's later exercises (only Exercice 1 is introduced as drill cards).
const COUNTED = `cardinality(i.en) > 0 and coalesce((select e.position from exercises e where e.id = i.exercise_id), 1) = 1`;
// Placement asks recog/prod questions, so it draws words and phrases only.
const PLACEABLE = `${COUNTED} and i.kind <> 'grammar_drill'`;

export class BadRequestError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BadRequestError';
    this.status = 400;
    this.expose = true;
  }
}

export function nextLevel(level) {
  const i = LEVELS.indexOf(level);
  return i === -1 || i === LEVELS.length - 1 ? null : LEVELS[i + 1];
}

// An item is mastered when every one of its cards is; items without cards are not.
// Rows forced by the dev route keep their stored pct (see migrations/003_levels_forced.sql).
export async function computeMastery(pool, now = new Date()) {
  const { rows: totals } = await pool.query(
    `select i.cefr_level, count(*)::int as n from items i where ${COUNTED} group by i.cefr_level`,
  );
  const { rows: carded } = await pool.query(
    `select i.cefr_level, array_agg(c.stability) as stabilities
       from items i join cards c on c.item_id = i.id
      where ${COUNTED}
      group by i.id`,
  );
  const total = Object.fromEntries(totals.map((r) => [r.cefr_level, r.n]));
  const mastered = {};
  for (const r of carded) {
    if (isMastered(r.stabilities.map((stability) => ({ stability })))) {
      mastered[r.cefr_level] = (mastered[r.cefr_level] ?? 0) + 1;
    }
  }
  const levels = LEVELS.map((level) => {
    const t = total[level] ?? 0;
    const m = mastered[level] ?? 0;
    return { level, total: t, mastered: m, pct: t === 0 ? 0 : m / t };
  });

  await pool.query(
    `insert into levels_state (cefr_level, mastered_pct)
     select * from unnest($1::text[], $2::float8[])
     on conflict (cefr_level) do update set mastered_pct = excluded.mastered_pct
      where not levels_state.forced`,
    [levels.map((l) => l.level), levels.map((l) => l.pct)],
  );
  await pool.query(
    `update levels_state set completed_at = $1
      where cefr_level = any($2::text[]) and not forced
        and completed_at is null and placement_passed_at is not null`,
    [now, levels.filter((l) => l.pct >= COMPLETE_PCT).map((l) => l.level)],
  );

  const { rows: forced } = await pool.query('select cefr_level, mastered_pct from levels_state where forced');
  for (const row of forced) {
    const level = levels.find((l) => l.level === row.cefr_level);
    if (level) level.pct = row.mastered_pct;
  }
  return levels;
}

// `db` is a pool or a client. Rows keyed by level.
export async function getLevelsState(db) {
  const { rows } = await db.query('select * from levels_state');
  return Object.fromEntries(rows.map((r) => [r.cefr_level, r]));
}

// The lowest level not yet completed; A1 before any levels_state rows exist.
export async function currentLevel(db) {
  const state = await getLevelsState(db);
  return LEVELS.find((level) => !state[level]?.completed_at) ?? LEVELS.at(-1);
}

export function phaseStatus(levels, levelsState, settings, now) {
  const builtUpTo = settings.built_up_to;
  const { phase } = settings;
  const next = nextLevel(builtUpTo);
  const status = { builtUpTo, nextLevel: next, phase };
  const state = levelsState[builtUpTo] ?? {};

  if (state.completed_at) {
    const target = next ? ` (${next})` : '';
    const message = `You've finished all built content (${builtUpTo}). Build Phase ${phase + 1}${target} next.`;
    return { kind: 'complete', message, ...status };
  }
  const pct = levels.find((l) => l.level === builtUpTo)?.pct ?? 0;
  if (pct >= WARN_PCT && !state.warned_70_at) {
    const message = `You're 70% through the last level built (${builtUpTo}). Time to build Phase ${phase + 1} soon.`;
    return { kind: 'warn70', message, ...status };
  }
  return { kind: 'none', message: null, ...status };
}

// Recomputes mastery, then the phase status for the top built level.
export async function levelsAndPhase(pool, now) {
  const levels = await computeMastery(pool, now);
  const [settings, levelsState] = await Promise.all([getSettings(pool), getLevelsState(pool)]);
  return { levels, phase: phaseStatus(levels, levelsState, settings, now) };
}

export async function dismissWarning(pool, now) {
  const { built_up_to: level } = await getSettings(pool);
  await pool.query(
    `insert into levels_state (cefr_level, warned_70_at) values ($1, $2)
     on conflict (cefr_level) do update set warned_70_at = coalesce(levels_state.warned_70_at, excluded.warned_70_at)`,
    [level, now],
  );
}

// ---------- placement ----------

// Up to 30 random items at the level, alternating recog and prod.
export async function drawPlacement(pool, level) {
  const { rows } = await pool.query(
    `select i.* from items i where i.cefr_level = $1 and ${PLACEABLE} order by random() limit $2`,
    [level, PLACEMENT_SIZE],
  );
  return rows.map((row, i) => ({ ...row, direction: i % 2 === 0 ? 'recog' : 'prod' }));
}

// `answers` is a non-empty array of { itemId, direction: 'recog'|'prod', answer }.
export async function gradePlacement(pool, level, answers, now) {
  const ids = [...new Set(answers.map((a) => a.itemId))];
  const { rows } = await pool.query(
    `select i.* from items i where i.id = any($1::int[]) and i.cefr_level = $2 and ${PLACEABLE}`,
    [ids, level],
  );
  const items = new Map(rows.map((r) => [r.id, r]));
  const unknown = ids.find((id) => !items.has(id));
  if (unknown !== undefined) throw new BadRequestError(`item ${unknown} is not a placement item at ${level}`);

  const results = answers.map(({ itemId, direction, answer }) => {
    const lang = direction === 'recog' ? 'en' : 'fr';
    const item = items.get(itemId);
    const expected = acceptedAnswers(item, direction);
    const noun = nounAnswer(item, direction, answer);
    const { verdict } = checkAnswer(noun.answer, expected, { lang });
    return { itemId, direction, correct: !noun.genderClash && (verdict === 'correct' || verdict === 'accent'), expected };
  });
  const score = results.filter((r) => r.correct).length / answers.length;
  const passed = score >= PLACEMENT_PASS;

  let completed = false;
  if (passed) {
    const levels = await computeMastery(pool, now);
    const { pct } = levels.find((l) => l.level === level);
    const { rows: [state] } = await pool.query(
      `insert into levels_state (cefr_level, placement_passed_at, completed_at) values ($1, $2, $3)
       on conflict (cefr_level) do update set
         placement_passed_at = excluded.placement_passed_at,
         completed_at = coalesce(levels_state.completed_at, excluded.completed_at)
       returning completed_at`,
      [level, now, pct >= COMPLETE_PCT ? now : null],
    );
    completed = state.completed_at !== null;
  }
  return { score, passed, completed, results };
}

// ---------- dev only ----------

// Pins a level's pct (and completion) so computeMastery leaves it alone; also re-arms
// the 70% banner. `clear` unpins it and drops the completion and placement pass.
export async function forceLevel(pool, { level, pct, completed = false, clear = false }, now) {
  if (clear) {
    await pool.query(
      `update levels_state set forced = false, completed_at = null, placement_passed_at = null
        where cefr_level = $1`,
      [level],
    );
    return;
  }
  const at = completed ? now : null;
  await pool.query(
    `insert into levels_state (cefr_level, mastered_pct, forced, warned_70_at, placement_passed_at, completed_at)
     values ($1, coalesce($2::float8, 0), true, null, $3, $3)
     on conflict (cefr_level) do update set
       mastered_pct = coalesce($2::float8, levels_state.mastered_pct),
       forced = true,
       warned_70_at = null,
       placement_passed_at = coalesce($3, levels_state.placement_passed_at),
       completed_at = $3`,
    [level, pct ?? null, at],
  );
}
