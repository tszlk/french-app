import { TYPE_LABELS } from '../../public/lib/exercises.js';
import { checkAnswer, normalize } from '../grader.js';
import { LlmReplyError } from '../llm.js';
import { askTutorJson } from '../readings/tutor.js';
import { NotFoundError } from '../session.js';
import { mapLimit } from './map-limit.js';
import { MARK_CONCURRENCY, markItem } from './mark.js';
import { itemShapeErrors } from './shape.js';
import { lessonExercises } from './store.js';

export const PRACTICE_SIZE = 6;
export const MIN_PRACTICE = 4;
const MODEL_ITEMS = 2;

const GENERATE_PROMPT = 'You write French grammar exercises for an English-speaking learner. Write 6 new items of the '
  + "given type that practise the lesson's rules, at the lesson's level. Reply ONLY with JSON "
  + '{"items":[{"prompt":string,"answer":[accepted answers, model first],"note":the rule in one sentence,'
  + '"options":[strings] or null,"en":English translation or null}]}.';

const BLIND_PROMPT = 'Answer each item of this French exercise. Reply ONLY with JSON {"answers":[one answer per item, in order]}. '
  + 'Give one complete answer per item: no brackets, slashes or alternative forms.';

export class PracticeError extends Error {
  constructor() {
    super("Couldn't make a good exercise — try again.");
    this.name = 'PracticeError';
    this.status = 422;
    this.expose = true;
  }
}

const ratio = (s) => s.best / s.total;

export function defaultPracticeType(stats) {
  const attempted = stats.filter((s) => s.best !== null && s.best !== undefined && s.total > 0);
  const byPosition = (a, b) => b.position - a.position;
  if (attempted.length === 0) return [...stats].sort(byPosition)[0]?.type ?? null;
  return [...attempted].sort((a, b) => ratio(a) - ratio(b) || b.level - a.level || byPosition(a, b))[0].type;
}

export async function answerBlind(llm, { type, instruction, items }, { timeoutMs } = {}) {
  let answers = [];
  try {
    const reply = await askTutorJson(llm, [
      { role: 'system', content: BLIND_PROMPT },
      { role: 'user', content: JSON.stringify({ type, instruction, items: items.map(({ prompt, options }) => ({ prompt, options })) }) },
    ], ['answers'], { temperature: 0, timeoutMs });
    if (Array.isArray(reply.answers)) answers = reply.answers;
  } catch (err) {
    if (!(err instanceof LlmReplyError)) throw err;
  }
  return items.map((_, i) => (typeof answers[i] === 'string' ? answers[i] : ''));
}

const text = (v) => (typeof v === 'string' ? v.trim() : v);

// A reply item in the seed format; the shape check decides whether it is usable.
function generatedItem(type, raw) {
  const item = raw && typeof raw === 'object' ? raw : {};
  const en = text(item.en);
  return {
    prompt: text(item.prompt),
    options: type === 'choice' || type === 'order' ? (Array.isArray(item.options) ? item.options.map(text) : item.options) : null,
    answer: Array.isArray(item.answer) ? item.answer.map(text) : item.answer,
    note: text(item.note),
    en: type !== 'translate' && typeof en === 'string' && en ? en : null,
  };
}

async function generate(llm, { bodyMd, type, instruction, models, timeoutMs }) {
  const user = [
    `Lesson:\n${bodyMd}`,
    `Type: ${type}`,
    `Instruction: ${instruction}`,
    `Model items: ${JSON.stringify(models)}`,
  ].join('\n\n');
  try {
    const reply = await askTutorJson(llm, [
      { role: 'system', content: GENERATE_PROMPT },
      { role: 'user', content: user },
    ], ['items'], { temperature: 0.7, timeoutMs });
    return Array.isArray(reply.items) ? reply.items : [];
  } catch (err) {
    if (err instanceof LlmReplyError) return [];
    throw err;
  }
}

export async function makePractice(pool, llm, { slug, type, timeoutMs }) {
  const { rows: [lesson] } = await pool.query('select slug, body_md from lessons where slug = $1', [slug]);
  if (!lesson) throw new NotFoundError(`lesson ${slug} not found`);
  const exercises = await lessonExercises(pool, slug);
  const practiceType = type ?? defaultPracticeType(exercises);
  if (!practiceType) throw new PracticeError();
  const ofType = exercises.filter((e) => e.type === practiceType);
  const instruction = ofType[0]?.instruction ?? TYPE_LABELS[practiceType];

  const { rows: curated } = await pool.query(
    `select i.prompt, i.fr, i.alt_fr, i.note, i.options, i.en, e.type
       from items i join exercises e on e.id = i.exercise_id
      where e.lesson_slug = $1 order by e.position, i.id`,
    [slug],
  );
  const models = curated.filter((i) => i.type === practiceType).slice(0, MODEL_ITEMS).map((i) => ({
    prompt: i.prompt,
    answer: [i.fr, ...i.alt_fr],
    note: i.note,
    options: i.options,
    en: practiceType === 'translate' ? null : (i.en[0] ?? null),
  }));

  const raw = await generate(llm, { bodyMd: lesson.body_md, type: practiceType, instruction, models, timeoutMs });
  const key = (prompt) => normalize(prompt, { lang: 'fr' });
  const seen = new Set(curated.map((i) => key(i.prompt)));
  const candidates = [];
  for (const item of raw.map((r) => generatedItem(practiceType, r))) {
    if (itemShapeErrors(practiceType, item).length || seen.has(key(item.prompt))) continue;
    seen.add(key(item.prompt));
    candidates.push(item);
  }
  if (candidates.length < MIN_PRACTICE) throw new PracticeError();

  const blind = await answerBlind(llm, { type: practiceType, instruction, items: candidates }, { timeoutMs });
  const items = candidates
    .filter((item, i) => checkAnswer(blind[i], item.answer, { lang: 'fr' }).verdict === 'correct')
    .slice(0, PRACTICE_SIZE);
  if (items.length < MIN_PRACTICE) throw new PracticeError();
  return { type: practiceType, instruction, items };
}

export async function checkPractice(llm, { type, instruction, items }) {
  const results = await mapLimit(items, MARK_CONCURRENCY, async ({ prompt, answer, note, given }) => {
    const mark = await markItem({ type, instruction, item: { prompt, answers: answer, note }, answer: given, llm });
    return {
      verdict: mark.verdict, expected: answer[0], accepted: answer, diff: mark.diff, errorType: mark.errorType, note: note || null,
    };
  });
  return { results };
}
