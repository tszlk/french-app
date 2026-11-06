import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { REPORTS_DIR } from './config.js';
import { computeMastery } from './levels.js';
import { LlmError } from './llm.js';
import { getSettings } from './settings.js';
import { localDay } from './time.js';

const REVIEW_CAP_MS = 60_000;
const PAIR_TRIAL_MS = 3000;
const WEAK_GRAMMAR_MIN_REVIEWS = 5;
const WEAK_GRAMMAR_LIMIT = 10;
const LEECH_LIMIT = 50;
const ROLEPLAY_EXAMPLES = 3;
const NARRATIVE_MAX_WORDS = 250;
// "For the next phase" spec section: only points that are actually weak, on enough data.
const SPEC_GRAMMAR = 5;
const SPEC_CONTRASTS = 3;
const SPEC_ERROR_TYPES = 3;
const SPEC_LEECHES = 10;
const WEAK_ACCURACY = 0.9;
const CONTRAST_MIN_TRIALS = 5;
const SKILL_GAP = 0.15;
const SKILL_MIN_COUNT = 20;

const ERROR_FOCUS = {
  gender: 'show gender colour-coding and the article with every noun; add le/la choice drills.',
  agreement: 'add adjective and past-participle agreement drills; highlight endings in examples.',
  conjugation: 'add conjugation tables and drills for the verbs and tenses missed.',
  word_order: 'add sentence-building drills (pronoun and adjective placement, questions).',
  vocab: 'reintroduce missed words with example sentences and more production practice.',
  spelling: 'add dictation and typing practice for the misspelled words.',
  accent: 'add accent buttons or shortcuts and accent-focused typing drills.',
  other: 'review these answers by hand to find the pattern.',
};

// review_log rows: a completed card review is the one row with a rating. Non-final attempts
// and the attempt half of a self-graded answer (graded_by 'self') have rating null, so a
// self-graded answer is two rows. Accuracy, retention and review counts use rated rows only;
// minutes use every row (each attempt took time) and error types every row with an
// error_type (each mistaken attempt is a mistake made).
const RATED = 'rating is not null';
const RATE = (column) => `avg(case when ${column} then 1.0 when not (${column}) then 0.0 end)::float8`;

const DAY_MS = 86_400_000;
const epochDay = (isoDate) => Date.parse(`${isoDate}T00:00:00Z`) / DAY_MS;
const round1 = (n) => Math.round(n * 10) / 10;

// Days with any review or pair trial up to `now`, in local days.
async function timeStats(pool, now, tz) {
  const { rows } = await pool.query(
    `with r as (
       select (ts at time zone $1)::date as day,
              sum(least(coalesce(ms_taken, 0), $3))::float8 as ms,
              count(rating)::int as reviews
         from review_log where ts <= $2 group by 1
     ), p as (
       select (ts at time zone $1)::date as day, count(*)::int as trials
         from pair_log where ts <= $2 group by 1
     )
     select day::text as date,
            coalesce(r.ms, 0) + coalesce(p.trials, 0) * $4::float8 as ms,
            coalesce(r.reviews, 0) as reviews
       from r full join p using (day)
      order by day`,
    [tz, now, REVIEW_CAP_MS, PAIR_TRIAL_MS],
  );
  const days = rows.map((r) => ({ date: r.date, minutes: round1(r.ms / 60_000), reviews: r.reviews }));
  const totalMs = rows.reduce((sum, r) => sum + r.ms, 0);
  const avgMinutes = rows.length ? round1(totalMs / rows.length / 60_000) : 0;
  return { days, streak: streak(days.map((d) => d.date), localDay(now, tz)), avgMinutes };
}

// Consecutive active days ending today or, if today has no activity yet, yesterday.
function streak(dates, today) {
  const active = new Set(dates.map(epochDay));
  let day = epochDay(today);
  if (!active.has(day)) day--;
  let count = 0;
  while (active.has(day)) {
    count++;
    day--;
  }
  return count;
}

// Pass rate (anything but 'again') of rated reviews of cards already reviewed before,
// i.e. reviews that test retention rather than a first encounter. The target is the FSRS setting.
async function retention(pool, target) {
  const { rows: [row] } = await pool.query(
    `select ${RATE("rating <> 'again'")} as actual
       from (select rating, row_number() over (partition by card_id order by ts, id) as n
               from review_log where ${RATED}) r
      where n > 1`,
  );
  return { target, actual: row.actual };
}

// computeMastery's levels, each with the number of its items introduced (with at least one card).
async function levelStats(pool, now) {
  const levels = await computeMastery(pool, now);
  const { rows } = await pool.query(
    `select i.cefr_level, count(*)::int as n from items i
      where cardinality(i.en) > 0 and exists (select 1 from cards c where c.item_id = i.id)
      group by 1`,
  );
  const introduced = Object.fromEntries(rows.map((r) => [r.cefr_level, r.n]));
  return levels.map(({ level, total, mastered, pct }) => ({ level, total, introduced: introduced[level] ?? 0, mastered, pct }));
}

// Accuracy per skill and what it is measured on: rated reviews, pair trials or role-play turns.
async function skillStats(pool) {
  const { rows } = await pool.query(
    `select c.direction, ${RATE('rl.correct')} as accuracy, count(*)::int as n
       from review_log rl join cards c on c.id = rl.card_id
      where rl.${RATED}
      group by c.direction`,
  );
  const byDirection = Object.fromEntries(rows.map((r) => [r.direction, r]));
  const { rows: [pairs] } = await pool.query(`select ${RATE('correct')} as accuracy, count(*)::int as n from pair_log`);
  const { rows: [chat] } = await pool.query(
    `select ${RATE("not (correction->>'has_error')::boolean")} as accuracy, count(*)::int as n
       from chat_messages where role = 'user' and correction is not null`,
  );
  const skills = {
    recognition: byDirection.recog,
    production: byDirection.prod,
    drills: byDirection.drill,
    listening: pairs,
    roleplay: chat,
  };
  const pick = (key, fallback) => Object.fromEntries(
    Object.entries(skills).map(([skill, row]) => [skill, row?.[key] ?? fallback]),
  );
  return { accuracyBySkill: pick('accuracy', null), countsBySkill: pick('n', 0) };
}

async function errorTypes(pool) {
  const { rows } = await pool.query(
    `select error_type as type, count(*)::int as count from review_log
      where error_type is not null group by 1 order by 2 desc, 1`,
  );
  return rows;
}

// Grammar lessons by lapse rate (drill-card lapses per rated drill review).
async function weakGrammar(pool) {
  const { rows } = await pool.query(
    `with drill as (
       select c.id, c.lapses, i.lesson_slug from cards c join items i on i.id = c.item_id
        where c.direction = 'drill' and i.lesson_slug is not null
     ), r as (
       select d.lesson_slug, count(*)::int as reviews, ${RATE('rl.correct')} as accuracy
         from review_log rl join drill d on d.id = rl.card_id
        where rl.${RATED} group by 1
     ), l as (
       select lesson_slug, sum(lapses)::int as lapses from drill group by 1
     )
     select r.lesson_slug as "lessonSlug", coalesce(ls.title, r.lesson_slug) as title,
            l.lapses, r.reviews, r.accuracy
       from r join l using (lesson_slug) left join lessons ls on ls.slug = r.lesson_slug
      where r.reviews >= $1
      order by l.lapses::float8 / r.reviews desc, r.accuracy asc nulls last, r.lesson_slug
      limit $2`,
    [WEAK_GRAMMAR_MIN_REVIEWS, WEAK_GRAMMAR_LIMIT],
  );
  return rows;
}

async function leeches(pool) {
  const { rows } = await pool.query(
    `select i.fr, array_to_string(i.en, ' / ') as en, c.direction, c.lapses
       from cards c join items i on i.id = c.item_id
      where c.lapses > 0
      order by c.lapses desc, i.fr, c.direction
      limit $1`,
    [LEECH_LIMIT],
  );
  return rows;
}

async function pairStats(pool) {
  const { rows: pairContrasts } = await pool.query(
    `select mp.contrast, count(*)::int as trials, ${RATE('pl.correct')} as accuracy
       from pair_log pl join minimal_pairs mp on mp.id = pl.pair_id
      group by mp.contrast order by 3, 2 desc, 1`,
  );
  const { rows: voices } = await pool.query(
    `select voice, count(*)::int as trials, ${RATE('correct')} as accuracy
       from pair_log group by voice order by 3, 2 desc, 1`,
  );
  return { pairContrasts, voices };
}

async function roleplayCorrections(pool) {
  const { rows } = await pool.query(
    `select correction->>'error_type' as error_type, content as said, correction->>'corrected' as corrected
       from chat_messages
      where role = 'user' and (correction->>'has_error')::boolean
      order by ts, id`,
  );
  const groups = new Map();
  for (const row of rows) {
    const type = row.error_type ?? 'other';
    if (!groups.has(type)) groups.set(type, { error_type: type, count: 0, examples: [] });
    const group = groups.get(type);
    group.count++;
    if (group.examples.length < ROLEPLAY_EXAMPLES) group.examples.push({ said: row.said, corrected: row.corrected });
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.error_type.localeCompare(b.error_type));
}

// Screens in the order of their first note.
async function feedbackNotes(pool) {
  const { rows } = await pool.query('select ts, screen, text from feedback order by ts, id');
  const screens = new Map();
  for (const row of rows) {
    if (!screens.has(row.screen)) screens.set(row.screen, { screen: row.screen, notes: [] });
    screens.get(row.screen).notes.push({ ts: row.ts.toISOString(), text: row.text });
  }
  return [...screens.values()];
}

export async function aggregateReport(pool, { now, tz }) {
  const settings = await getSettings(pool);
  const [time, levels, retentionStats, skills, errors, grammar, leechList, pairs, corrections, feedback] =
    await Promise.all([
      timeStats(pool, now, tz),
      levelStats(pool, now),
      retention(pool, settings.retention),
      skillStats(pool),
      errorTypes(pool),
      weakGrammar(pool),
      leeches(pool),
      pairStats(pool),
      roleplayCorrections(pool),
      feedbackNotes(pool),
    ]);
  return {
    generatedAt: now.toISOString(),
    phase: settings.phase,
    builtUpTo: settings.built_up_to,
    time,
    levels,
    retention: retentionStats,
    accuracyBySkill: skills.accuracyBySkill,
    countsBySkill: skills.countsBySkill,
    errorTypes: errors,
    weakGrammar: grammar,
    leeches: leechList,
    pairContrasts: pairs.pairContrasts,
    voices: pairs.voices,
    roleplayCorrections: corrections,
    feedback,
  };
}

// ---------- markdown ----------

const pct = (value) => (value === null || value === undefined ? '—' : `${Math.round(value * 100)}%`);
// Learner text can hold newlines; keep each list item and table row on one line.
const oneLine = (text) => String(text).replace(/\s*[\r\n]+\s*/g, ' ').trim();

function table(headers, rows, empty) {
  if (rows.length === 0) return [`_${empty}_`];
  return [
    `| ${headers.join(' | ')} |`,
    `|${headers.map(() => '---').join('|')}|`,
    ...rows.map((cells) => `| ${cells.map((c) => oneLine(c).replaceAll('|', '\\|')).join(' | ')} |`),
  ];
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const isBelow = (accuracy, ceiling) => accuracy !== null && accuracy !== undefined && accuracy < ceiling;

function specGrammar(data) {
  // weakGrammar already holds only lessons with enough drill reviews.
  if (data.weakGrammar.length === 0) {
    return [`- Not enough data yet (needs ${WEAK_GRAMMAR_MIN_REVIEWS}+ drill reviews per lesson).`];
  }
  const weak = data.weakGrammar.filter((g) => g.lapses > 0 || isBelow(g.accuracy, WEAK_ACCURACY)).slice(0, SPEC_GRAMMAR);
  if (weak.length === 0) return ['- No weak grammar points found.'];
  return weak.map((g) => `- Rework **${g.title}** (\`${g.lessonSlug}\`): ${pct(g.accuracy)} accuracy, `
    + `${plural(g.lapses, 'lapse')} over ${g.reviews} drill reviews. Revisit the lesson explanation, add drills for this point, `
    + 'and carry it into the next level\'s review mix.');
}

function specContrasts(data) {
  const measured = data.pairContrasts.filter((c) => c.trials >= CONTRAST_MIN_TRIALS);
  if (measured.length === 0) return [`- Not enough data yet (needs ${CONTRAST_MIN_TRIALS}+ trials per contrast).`];
  const weak = measured.filter((c) => isBelow(c.accuracy, WEAK_ACCURACY)).slice(0, SPEC_CONTRASTS);
  if (weak.length === 0) return ['- No weak sound contrasts found.'];
  return weak.map((c) => `- Train **${c.contrast}**: ${pct(c.accuracy)} correct over ${c.trials} trials. `
    + 'Add more minimal pairs and voices for this contrast and schedule it more often.');
}

// Review errors and role-play corrections together.
function specErrorTypes(data) {
  const types = new Map();
  const add = (type, field, count) => {
    if (!types.has(type)) types.set(type, { type, count: 0, reviews: 0, roleplay: 0 });
    const t = types.get(type);
    t.count += count;
    t[field] += count;
  };
  for (const e of data.errorTypes) add(e.type, 'reviews', e.count);
  for (const c of data.roleplayCorrections) add(c.error_type, 'roleplay', c.count);
  const top = [...types.values()].sort((a, b) => b.count - a.count || a.type.localeCompare(b.type)).slice(0, SPEC_ERROR_TYPES);
  if (top.length === 0) return ['- No errors logged yet.'];
  return top.map((t) => `- **${t.type}** × ${t.count}: ${ERROR_FOCUS[t.type] ?? ERROR_FOCUS.other} `
    + `(${t.reviews} in reviews, ${t.roleplay} in role-play)`);
}

function specSkillBalance(data) {
  const accuracy = data.accuracyBySkill;
  const counts = data.countsBySkill;
  const comparisons = [
    { skill: 'production', label: 'Production', unit: 'rated reviews',
      action: 'Add more French-typing (production) practice and introduce production cards sooner.' },
    { skill: 'listening', label: 'Listening', unit: 'trials',
      action: 'Add more listening work: minimal pairs, dictation and audio-first recognition cards.' },
  ];
  const lines = [];
  for (const { skill, label, unit, action } of comparisons) {
    const [rec, other] = [accuracy.recognition, accuracy[skill]];
    if (counts.recognition < SKILL_MIN_COUNT || counts[skill] < SKILL_MIN_COUNT || rec === null || other === null) continue;
    // Small epsilon: 0.9 - 0.75 must count as 15 points.
    if (rec - other < SKILL_GAP - 1e-9) continue;
    lines.push(`- ${label} accuracy ${pct(other)} (${counts[skill]} ${unit}) is ${Math.round((rec - other) * 100)} points `
      + `below recognition ${pct(rec)} (${counts.recognition} rated reviews). ${action}`);
  }
  if (lines.length === 0) {
    return [`- No gap of ${Math.round(SKILL_GAP * 100)}+ points between skills (each side needs ${SKILL_MIN_COUNT}+ rated reviews or trials).`];
  }
  return lines;
}

function specLeeches(data) {
  const top = data.leeches.slice(0, SPEC_LEECHES);
  if (top.length === 0) return ['- No lapses yet.'];
  return [
    'Rewrite these cards (clearer prompt, example sentence, mnemonic) or split them:',
    '',
    ...top.map((l) => `- **${l.fr}** (${l.en}), ${l.direction} card: ${plural(l.lapses, 'lapse')}`),
  ];
}

function specFeedback(data) {
  const notes = data.feedback.flatMap((f) => f.notes.map((n) => ({ ...n, screen: f.screen })));
  if (notes.length === 0) return ['- No feedback notes.'];
  return notes.map((n) => `- Address on the **${n.screen}** screen (noted ${n.ts}): ${oneLine(n.text)}`);
}

function specSection(data) {
  return [
    `## For the Phase ${data.phase + 1} spec`, '',
    `### Weak grammar (up to ${SPEC_GRAMMAR})`, '', ...specGrammar(data), '',
    `### Weak sound contrasts (up to ${SPEC_CONTRASTS})`, '', ...specContrasts(data), '',
    '### Top error types', '', ...specErrorTypes(data), '',
    '### Skill balance', '', ...specSkillBalance(data), '',
    `### Leeches (top ${SPEC_LEECHES})`, '', ...specLeeches(data), '',
    '### Learner feedback (all notes)', '', ...specFeedback(data),
  ];
}

export function renderReportMarkdown(data, narrative) {
  const a = data.accuracyBySkill;
  const n = data.countsBySkill;
  const lines = [
    `# Learner report — Phase ${data.phase} (${data.builtUpTo})`,
    '',
    `Generated ${data.generatedAt}.`,
    '',
  ];
  if (narrative) lines.push('## Narrative', '', narrative, '');

  lines.push(
    '## Time', '',
    `Streak: ${data.time.streak} day(s). Average: ${data.time.avgMinutes} min per active day.`, '',
    ...table(['Date', 'Minutes', 'Reviews'], data.time.days.map((d) => [d.date, d.minutes, d.reviews]), 'No activity yet.'),
    '',
    '## Levels', '',
    ...table(
      ['Level', 'Introduced', 'Mastered', 'Total', '%'],
      data.levels.filter((l) => l.total > 0).map((l) => [l.level, l.introduced, l.mastered, l.total, pct(l.pct)]),
      'No items yet.',
    ),
    '',
    '## Retention', '',
    `Actual ${pct(data.retention.actual)} vs target ${pct(data.retention.target)} (reviews of cards seen before, not rated "again").`,
    '',
    '## Accuracy by skill', '',
    ...table(['Skill', 'Accuracy', 'Measured on'], [
      ['Recognition', pct(a.recognition), `${n.recognition} rated reviews`],
      ['Production', pct(a.production), `${n.production} rated reviews`],
      ['Grammar drills', pct(a.drills), `${n.drills} rated reviews`],
      ['Listening (minimal pairs)', pct(a.listening), `${n.listening} trials`],
      ['Role-play (turns without error)', pct(a.roleplay), `${n.roleplay} turns`],
    ], ''),
    '',
    '## Error types', '',
    ...table(['Type', 'Count'], data.errorTypes.map((e) => [e.type, e.count]), 'No errors logged.'),
    '',
    '## Weak grammar', '',
    ...table(
      ['Lesson', 'Slug', 'Lapses', 'Reviews', 'Accuracy'],
      data.weakGrammar.map((g) => [g.title, g.lessonSlug, g.lapses, g.reviews, pct(g.accuracy)]),
      `No lesson has ${WEAK_GRAMMAR_MIN_REVIEWS}+ drill reviews yet.`,
    ),
    '',
    '## Leeches', '',
    ...table(
      ['French', 'English', 'Card', 'Lapses'],
      data.leeches.map((l) => [l.fr, l.en, l.direction, l.lapses]),
      'No lapses yet.',
    ),
    '',
    '## Minimal-pair contrasts', '',
    ...table(
      ['Contrast', 'Trials', 'Accuracy'],
      data.pairContrasts.map((c) => [c.contrast, c.trials, pct(c.accuracy)]),
      'No trials yet.',
    ),
    '',
    '## Voices', '',
    ...table(
      ['Voice', 'Trials', 'Accuracy'],
      data.voices.map((v) => [v.voice ?? '(default)', v.trials, pct(v.accuracy)]),
      'No trials yet.',
    ),
    '',
    '## Role-play corrections', '',
  );
  if (data.roleplayCorrections.length === 0) lines.push('_No corrections yet._');
  for (const c of data.roleplayCorrections) {
    lines.push(`- **${c.error_type}** × ${c.count}`);
    for (const e of c.examples) lines.push(`  - "${oneLine(e.said)}" → "${e.corrected ? oneLine(e.corrected) : '?'}"`);
  }
  lines.push('', '## Feedback', '');
  if (data.feedback.length === 0) lines.push('_No feedback notes._');
  for (const f of data.feedback) {
    lines.push(`- **${f.screen}**`);
    for (const note of f.notes) lines.push(`  - ${note.ts}: ${oneLine(note.text)}`);
  }
  lines.push('', ...specSection(data), '');
  return lines.join('\n');
}

// ---------- narrative and files ----------

function capWords(text, max) {
  const words = text.trim().split(/\s+/);
  return words.length <= max ? text.trim() : words.slice(0, max).join(' ');
}

// null when the LLM is offline or fails; the report never waits on it to succeed.
async function narrate(llm, data) {
  if (!(await llm.health())) return null;
  try {
    const reply = await llm.chatJson([
      {
        role: 'system',
        content: `You write a short progress note for an adult learning French. Reply ONLY with JSON {"narrative":string}: `
          + `plain English prose, at most ${NARRATIVE_MAX_WORDS} words, saying what went well, what is weak and what to focus on next. `
          + 'Use only the numbers in the report JSON; do not invent any.',
      },
      { role: 'user', content: JSON.stringify(data) },
    ], ['narrative'], { temperature: 0.4 });
    if (typeof reply.narrative !== 'string' || !reply.narrative.trim()) return null;
    return capWords(reply.narrative, NARRATIVE_MAX_WORDS);
  } catch (err) {
    if (err instanceof LlmError) return null;
    throw err;
  }
}

export async function writeReport(pool, llm, { now, tz, dir = REPORTS_DIR }) {
  const data = await aggregateReport(pool, { now, tz });
  const narrative = await narrate(llm, data);
  const markdown = renderReportMarkdown(data, narrative);
  const base = join(resolve(dir), `learner-report-${localDay(now, tz)}`);
  await mkdir(resolve(dir), { recursive: true });
  const jsonPath = `${base}.json`;
  const mdPath = `${base}.md`;
  await writeFile(jsonPath, `${JSON.stringify({ ...data, narrative }, null, 2)}\n`);
  await writeFile(mdPath, markdown);
  return { jsonPath, mdPath, markdown };
}
