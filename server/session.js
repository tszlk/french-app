import { gradeAnswer } from './grade.js';
import { levelsAndPhase } from './levels.js';
import { LEVELS } from './seed.js';
import { getSettings } from './settings.js';
import { fromRow, newCardState, review, toRow } from './srs.js';
import { localDay } from './time.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const REVIEW_CAP = 150;
const PAIR_TRIALS = 8;
const PAIR_SETS = 4;
const SHADOW_COUNT = 3;
const FORECAST_DAYS = 7;
const INTRODUCE_LOCK = 4_242_001;
const CARD_FIELDS = ['due', 'stability', 'difficulty', 'scheduled_days', 'learning_steps', 'reps', 'lapses', 'state', 'last_review'];
// Order of new items (alias i; $1 = built levels): words queued from a reading recap first, then words
// the learner added, then the built levels unit by unit, most frequent first.
export const NEW_ORDER = `(i.queued_at is not null) desc, i.queued_at, (i.source = 'user') desc,
  not (i.cefr_level = any($1::text[])), i.cefr_level, i.unit, i.freq_rank nulls last, i.id`;

export class NotFoundError extends Error {
  constructor(message) {
    super(message);
    this.name = 'NotFoundError';
    this.status = 404;
    this.expose = true;
  }
}

export function builtLevels(settings) {
  const top = LEVELS.indexOf(settings.built_up_to);
  return LEVELS.slice(0, top === -1 ? LEVELS.length : top + 1);
}

function epochDay(day) {
  const [y, m, d] = day.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / DAY_MS;
}

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

export async function withTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Resolves to false when the card already exists.
async function insertCard(client, itemId, direction, state, introducedAt, { fromExercise = false } = {}) {
  const row = toRow(state);
  const placeholders = CARD_FIELDS.map((_, i) => `$${i + 5}`).join(', ');
  const { rowCount } = await client.query(
    `insert into cards (item_id, direction, introduced_at, from_exercise, ${CARD_FIELDS.join(', ')})
     values ($1, $2, $3, $4, ${placeholders})
     on conflict (item_id, direction) do nothing`,
    [itemId, direction, introducedAt, fromExercise, ...CARD_FIELDS.map((f) => row[f])],
  );
  return rowCount > 0;
}

// ---------- introducing new items ----------

export async function introduceItems(pool, now, tz) {
  const today = localDay(now, tz);
  return withTransaction(pool, async (client) => {
    // Serializes concurrent session requests so the daily quota holds.
    await client.query('select pg_advisory_xact_lock($1)', [INTRODUCE_LOCK]);
    const settings = await getSettings(client);
    const { rows: [{ n: introducedToday }] } = await client.query(
      `select count(*)::int as n from cards
        where direction in ('recog', 'drill') and (introduced_at at time zone $1)::date = $2::date
          and not from_exercise`,
      [tz, today],
    );
    // Words introduced but never tested stay in the new block, which never grows past new_per_day.
    const { rows: [{ n: pending }] } = await client.query(
      `select count(*)::int as n from cards where direction = 'recog' and reps = 0`,
    );
    const quota = Math.min(settings.new_per_day - introducedToday, settings.new_per_day - pending);
    if (quota <= 0) return [];

    const { rows: items } = await client.query(
      `select i.* from items i
        where cardinality(i.en) > 0 and i.kind <> 'grammar_drill'
          and not exists (select 1 from cards c where c.item_id = i.id)
        order by ${NEW_ORDER}
        limit $2`,
      [builtLevels(settings), quota],
    );
    for (const item of items) {
      await insertCard(client, item.id, 'recog', newCardState(now), now);
      await insertCard(client, item.id, 'prod', newCardState(now, { delayDays: 1 }), now);
    }

    const units = items.filter((i) => i.unit !== null);
    const { rows: drills } = await client.query(
      `select d.id from items d join lessons l on l.slug = d.lesson_slug
         join exercises e on e.id = d.exercise_id and e.position = 1
        where d.kind = 'grammar_drill'
          and (l.cefr_level, l.unit) in (select * from unnest($1::text[], $2::int[]))
          and not exists (select 1 from cards c where c.item_id = d.id)
        order by l.sort_order, d.id`,
      [units.map((i) => i.cefr_level), units.map((i) => i.unit)],
    );
    for (const drill of drills) {
      await insertCard(client, drill.id, 'drill', newCardState(now), now);
    }
    return items;
  });
}

// ---------- DTOs ----------

export function cardPrompt(row) {
  if (row.direction === 'recog') return row.fr;
  if (row.direction === 'drill') return row.prompt;
  const cue = row.pos === 'noun' && row.gender ? `noun, ${row.gender}` : row.pos;
  return cue ? `${row.en[0]} (${cue})` : row.en[0];
}

function cardDto(row) {
  return {
    cardId: row.card_id,
    itemId: row.item_id,
    direction: row.direction,
    kind: row.kind,
    prompt: cardPrompt(row),
    answerLang: row.direction === 'recog' ? 'en' : 'fr',
    audioUrl: row.audio_url,
    exampleFr: row.example_fr,
    exampleEn: row.example_en,
    exampleAudioUrl: row.example_audio_url,
    gender: row.gender,
    pos: row.pos,
    lessonSlug: row.lesson_slug,
    exerciseType: row.exercise_type,
    instruction: row.instruction,
    options: row.options,
  };
}

function itemDto(row) {
  return {
    itemId: row.id,
    cardId: row.card_id ?? null,
    fr: row.fr,
    en: row.en,
    kind: row.kind,
    pos: row.pos,
    gender: row.gender,
    exampleFr: row.example_fr,
    exampleEn: row.example_en,
    exampleAudioUrl: row.example_audio_url,
    audioUrl: row.audio_url,
    level: row.cefr_level,
    unit: row.unit,
  };
}

// ---------- session parts ----------

// Pending new words: every item whose recog card is still untested, whatever day it was
// introduced, with that card's id.
async function newItemRows(pool, levels) {
  const { rows } = await pool.query(
    `select i.*, c.id as card_id from items i
       join cards c on c.item_id = i.id and c.direction = 'recog'
      where c.reps = 0
      order by c.introduced_at, ${NEW_ORDER}`,
    [levels],
  );
  return rows;
}

// Cards kept out of the reviews and the forecast (alias c for cards, i for items): the recog
// and prod cards of pending words ($a), and the drills of lessons not yet shown ($b). A drill card
// made by an exercise Check is never held: the learner has already done that exercise.
const HELD_BACK = (a, b) => `not (c.direction <> 'drill' and c.item_id = any($${a}::int[]))
  and not (c.direction = 'drill' and not c.from_exercise and coalesce(i.lesson_slug = any($${b}::text[]), false))`;

async function dueReviews(pool, now, tz, held) {
  const { rows } = await pool.query(
    `select c.id as card_id, c.item_id, c.direction, i.*, e.type as exercise_type, e.instruction
       from cards c join items i on i.id = c.item_id left join exercises e on e.id = i.exercise_id
      where c.due <= $1 and ${HELD_BACK(2, 3)}
      order by (c.due at time zone $4)::date, random()
      limit $5`,
    [now, held.itemIds, held.lessonSlugs, tz, REVIEW_CAP],
  );
  return rows.map(cardDto);
}

// Unseen lessons of the pending words' units, in teaching order. The session shows the first.
async function unseenLessons(pool, rows) {
  const units = rows.filter((r) => r.unit !== null);
  if (units.length === 0) return [];
  const { rows: lessons } = await pool.query(
    `select slug, title, cefr_level, unit, body_md from lessons
      where seen_at is null and (cefr_level, unit) in (select * from unnest($1::text[], $2::int[]))
      order by cefr_level, unit, sort_order, slug`,
    [units.map((r) => r.cefr_level), units.map((r) => r.unit)],
  );
  return lessons.map((l) => ({ slug: l.slug, title: l.title, level: l.cefr_level, unit: l.unit, bodyMd: l.body_md }));
}

async function pairTrials(pool, levels) {
  const { rows: sets } = await pool.query(
    `select p.id, p.contrast, p.words, p.groups,
            avg(case when l.correct then 1.0 else 0.0 end)::float8 as accuracy
       from minimal_pairs p left join pair_log l on l.pair_id = p.id
      where p.cefr_level = any($1::text[])
      group by p.id
      order by count(l.id) > 0, accuracy, random()
      limit $2`,
    [levels, PAIR_SETS],
  );
  if (sets.length === 0) return [];
  return Array.from({ length: PAIR_TRIALS }, (_, k) => {
    const set = sets[k % sets.length];
    const options = set.groups?.length ? pick(set.groups).map((i) => set.words[i]) : set.words;
    return {
      pairId: set.id,
      contrast: set.contrast,
      options: options.map((w) => ({ fr: w.fr, en: w.en })),
      played: pick(options).fr,
    };
  });
}

async function unreadReading(pool, levels) {
  const { rows: [started] } = await pool.query(
    `select 1 from cards c join items i on i.id = c.item_id
      where i.cefr_level = 'A2' and i.kind <> 'grammar_drill' limit 1`,
  );
  if (!started) return null;
  const { rows: [reading] } = await pool.query(
    `select id, cefr_level, title, body_fr, body_en from readings
      where read_at is null and cefr_level = any($1::text[]) and source = 'curated'
      order by cefr_level, id
      limit 1`,
    [levels],
  );
  return reading
    ? { id: reading.id, level: reading.cefr_level, title: reading.title, bodyFr: reading.body_fr, bodyEn: reading.body_en }
    : null;
}

async function shadowItems(pool) {
  const { rows } = await pool.query(
    `select i.* from items i
      where i.example_fr is not null and i.kind <> 'grammar_drill'
        and exists (select 1 from cards c where c.item_id = i.id and c.reps > 0)
      order by random()
      limit $1`,
    [SHADOW_COUNT],
  );
  return rows.map(itemDto);
}

// Cards due on each of the next FORECAST_DAYS local days, starting today; today also
// takes everything overdue. Cards held back from the reviews are left out here too.
async function dueForecast(pool, tz, today, held) {
  const { rows } = await pool.query(
    `select greatest((c.due at time zone $1)::date, $2::date)::text as day, count(*)::int as n
       from cards c join items i on i.id = c.item_id
      where (c.due at time zone $1)::date < $2::date + $3::int and ${HELD_BACK(4, 5)}
      group by 1`,
    [tz, today, FORECAST_DAYS, held.itemIds, held.lessonSlugs],
  );
  const counts = new Map(rows.map((r) => [r.day, r.n]));
  return Array.from({ length: FORECAST_DAYS }, (_, i) => {
    const day = new Date((epochDay(today) + i) * DAY_MS).toISOString().slice(0, 10);
    return { day, due: counts.get(day) ?? 0 };
  });
}

// Consecutive local days with a review, ending today or, if today has none yet, yesterday.
async function streak(pool, now, tz, today) {
  const { rows } = await pool.query(
    `select distinct (ts at time zone $1)::date::text as day from review_log where ts <= $2`,
    [tz, now],
  );
  const days = new Set(rows.map((r) => epochDay(r.day)));
  let day = epochDay(today);
  if (!days.has(day)) day--;
  let count = 0;
  while (days.has(day)) {
    count++;
    day--;
  }
  return count;
}

export async function buildSession(pool, llm, now, config) {
  const { tz } = config;
  await introduceItems(pool, now, tz);
  const settings = await getSettings(pool);
  const levels = builtLevels(settings);
  const today = localDay(now, tz);

  const newRows = await newItemRows(pool, levels);
  // The session's lesson comes before its reviews, so only the other unseen lessons hold their drills back.
  const [lesson = null, ...laterLessons] = await unseenLessons(pool, newRows);
  const held = { itemIds: newRows.map((r) => r.id), lessonSlugs: laterLessons.map((l) => l.slug) };
  const reading = epochDay(today) % 2 === 1 ? await unreadReading(pool, levels) : null;
  const activity = reading ? 'reading' : 'shadow';

  const [reviews, pairs, shadow, forecast, streakDays, { phase }] = await Promise.all([
    dueReviews(pool, now, tz, held),
    pairTrials(pool, levels),
    activity === 'shadow' ? shadowItems(pool) : [],
    dueForecast(pool, tz, today, held),
    streak(pool, now, tz, today),
    levelsAndPhase(pool, now),
  ]);
  // Never waits on the LLM: null while its first health probe is still running.
  const llmOnline = llm.cachedHealth();

  return {
    reviews,
    newItems: newRows.map(itemDto),
    lesson,
    pairs,
    activity,
    shadow,
    reading,
    phase,
    stats: { dueToday: forecast[0].due, forecast, streak: streakDays, llmOnline },
  };
}

// ---------- answers ----------

async function loadCard(db, cardId, { lock = false } = {}) {
  const { rows: [card] } = await db.query(
    `select c.*, i.fr, i.alt_fr, i.en, i.prompt, i.kind, i.pos, i.gender, i.note, i.options,
            e.instruction, e.type as "exerciseType"
       from cards c join items i on i.id = c.item_id left join exercises e on e.id = i.exercise_id
      where c.id = $1 ${lock ? 'for update of c' : ''}`,
    [cardId],
  );
  if (!card) throw new NotFoundError(`card ${cardId} not found`);
  return card;
}

async function applyReview(client, cardId, rating, now) {
  const card = await loadCard(client, cardId, { lock: true });
  const { retention } = await getSettings(client);
  const row = toRow(review(fromRow(card), rating, now, retention).state);
  await client.query(
    `update cards set ${CARD_FIELDS.map((f, i) => `${f} = $${i + 2}`).join(', ')} where id = $1`,
    [cardId, ...CARD_FIELDS.map((f) => row[f])],
  );
  return row.due;
}

// rating is null for attempts that do not schedule the card (non-final, or awaiting a self rating).
async function logReview(client, { cardId, ts, rating, answer, correct, errorType, hintUsed, msTaken, gradedBy }) {
  await client.query(
    `insert into review_log (card_id, ts, rating, answer_given, correct, error_type, hint_used, ms_taken, graded_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [cardId, ts, rating, answer, correct, errorType, hintUsed, msTaken, gradedBy],
  );
}

async function lockDrillCard(client, itemId) {
  const { rows: [card] } = await client.query(
    `select id, due from cards where item_id = $1 and direction = 'drill' for update`,
    [itemId],
  );
  return card;
}

// Rates an exercise item's drill card inside the caller's transaction: creates the card if the
// item has none, reviews it if it is due, and otherwise leaves it alone.
export async function rateDrillItem(client, { itemId, rating, answer, correct, errorType, gradedBy }, now) {
  let card = await lockDrillCard(client, itemId);
  let created = false;
  if (!card) {
    created = await insertCard(client, itemId, 'drill', newCardState(now), now, { fromExercise: true });
    // When a concurrent Check created it first, this reads (and locks) that card once it commits.
    card = await lockDrillCard(client, itemId);
  }
  if (card.due > now) return 'not_due';
  await applyReview(client, card.id, rating, now);
  await logReview(client, {
    cardId: card.id, ts: now, rating, answer, correct, errorType, hintUsed: false, msTaken: null, gradedBy,
  });
  return created ? 'created' : 'reviewed';
}

const CORRECT = { correct: true, accent: true, typo: false, wrong: false, self: null };

export async function recordAnswer(pool, { cardId, answer, attempt, msTaken = null }, llm, now) {
  const card = await loadCard(pool, cardId);
  // Graded outside the transaction: an LLM call can take up to 30 s.
  const result = await gradeAnswer({ item: card, direction: card.direction, answer, attempt, llm });
  const rating = result.final ? result.rating : null;
  const nextDue = await withTransaction(pool, async (client) => {
    const due = rating ? await applyReview(client, cardId, rating, now) : card.due;
    await logReview(client, {
      cardId, ts: now, rating, answer, correct: CORRECT[result.verdict], errorType: result.errorType,
      hintUsed: attempt > 1, msTaken, gradedBy: result.gradedBy,
    });
    return due;
  });
  return { ...result, nextDue };
}

export async function recordSelfRating(pool, { cardId, rating, answer = null, msTaken = null }, now) {
  return withTransaction(pool, async (client) => {
    const nextDue = await applyReview(client, cardId, rating, now);
    await logReview(client, {
      cardId, ts: now, rating, answer, correct: rating !== 'again', errorType: null,
      hintUsed: false, msTaken, gradedBy: 'self',
    });
    return { rating, nextDue };
  });
}
