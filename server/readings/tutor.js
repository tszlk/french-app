import { LlmOfflineError } from '../chat.js';
import { LlmError, LlmReplyError } from '../llm.js';
import { builtLevels, NEW_ORDER } from '../session.js';
import { getSettings } from '../settings.js';
import { BANDS } from './coverage.js';
import { TutorReplyError, validateLookup, validateQuestions, validateStory } from './validate.js';

export const GENRES = ['dialogue', 'diary entry', 'fable', 'mystery', 'news item', 'letter', 'recipe story', 'travel story'];
const TARGET_COUNT = { easy: 5, comfortable: 5, stretch: 6, hard: 7, deep: 8 };
const NARRATORS = [
  'a curious eight-year-old', 'a retired baker', 'a village cat', 'a nervous student', 'a lighthouse keeper',
  'a grandmother who loves gossip', 'a night-bus driver', 'a young detective',
];

const STORY_JSON = 'Reply ONLY with JSON {"title": a short French title, "body_fr": the text in French, '
  + '"sentences_en": [one English translation per French sentence, in order]}.';

const STORY_PROMPT = 'You write short stories in natural French for an English-speaking learner. '
  + 'Write mostly with the learner\'s known words and their forms, and bring in the target words so they are learnt '
  + `from context. ${STORY_JSON}`;

const ADAPT_PROMPT = 'You adapt French texts for an English-speaking learner. Elaborate, do not simplify: restate '
  + 'hard ideas in easier words, explain unfamiliar words in passing, and split long sentences. Keep every event and '
  + 'as much of the original wording as the level allows. Do not summarise and do not leave anything out. '
  + STORY_JSON;

const LOOKUP_PROMPT = 'You explain French to an English-speaking learner. Given a sentence and a word or phrase from it, '
  + 'reply ONLY with JSON {"meaning_en": the meaning of the selection in this sentence (a short English translation), '
  + '"lemma": the base form(s), "pos": part of speech, "gender": "m" | "f" | null, '
  + '"note_en": one short note on usage or grammar, or null, '
  + '"dictionary_en": [1–2 common general meanings of the base word]}.';

const TRANSLATE_PROMPT = 'You translate French for an English-speaking learner. '
  + 'Reply ONLY with JSON {"en": a natural English translation of the sentence}.';

const QUESTIONS_PROMPT = 'You write reading-comprehension questions for an English-speaking learner of French. '
  + 'Given a French text as numbered sentences, write 4 multiple-choice questions about what happens in it, '
  + 'in story order. Each question has an English and a French version, each with 4 different options in the same '
  + 'order, exactly one of them correct. Reply ONLY with JSON {"questions": [{"question_en": string, '
  + '"options_en": [4 strings], "question_fr": string, "options_fr": [4 strings], '
  + '"answer": the 0-based index of the correct option, '
  + '"evidence_sentence": the 0-based number of the sentence that holds the answer}]}.';

function nonEmpty(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

// As askJson in server/chat.js, except that a reply that is not the JSON asked for (no JSON object,
// invalid JSON, missing keys) is passed on as an LlmReplyError, an invalid reply. Any other LLM
// failure (down, timeout) reads as offline.
export async function askTutorJson(llm, messages, keys, opts) {
  if (!(await llm.health())) throw new LlmOfflineError();
  try {
    return await llm.chatJson(messages, keys, opts);
  } catch (err) {
    if (err instanceof LlmError && !(err instanceof LlmReplyError)) throw new LlmOfflineError({ cause: err });
    throw err;
  }
}

// The reply as `validate` accepts it; a rejected or unparseable reply is asked for once more, then a
// TutorReplyError.
async function askValid(llm, messages, validate, opts) {
  let unparseable = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const value = validate(await askTutorJson(llm, messages, [], opts));
      if (value) return value;
      unparseable = null;
    } catch (err) {
      if (!(err instanceof LlmReplyError)) throw err;
      unparseable = err;
    }
  }
  throw new TutorReplyError(unparseable ? { cause: unparseable } : undefined);
}

// The meaning of `text` in `sentence`: validateLookup's shape.
export function lookupMeaning(llm, { sentence, text }) {
  return askValid(llm, [
    { role: 'system', content: LOOKUP_PROMPT },
    { role: 'user', content: JSON.stringify({ sentence, selection: text }) },
  ], validateLookup, { temperature: 0.2 });
}

// The English of one French sentence.
export async function translateSentence(llm, { sentence }) {
  const { en } = await askValid(llm, [
    { role: 'system', content: TRANSLATE_PROMPT },
    { role: 'user', content: sentence },
  ], (reply) => {
    const english = nonEmpty(reply?.en);
    return english && { en: english };
  }, { temperature: 0.2 });
  return en;
}

// 3–5 comprehension questions on a reading, both languages each: validateQuestions' shape.
// `sentences` is readingSentences(reading); `lz` checks each question against its evidence sentence.
// `timeoutMs` (here and for stories and adaptations) is the generation timeout, for long replies.
export function generateQuestions(llm, { title, sentences, lz, timeoutMs }) {
  const numbered = sentences.map((s, i) => `${i}. ${s.text}`).join('\n');
  return askValid(llm, [
    { role: 'system', content: QUESTIONS_PROMPT },
    { role: 'user', content: `Title: ${title}\n\n${numbered}` },
  ], (reply) => validateQuestions(reply, sentences, lz), { temperature: 0.3, timeoutMs });
}

// The learner's next course words (words without cards, in the order they would be introduced),
// as many as `band` asks a story to teach.
export async function targetWords(pool, band) {
  const levels = builtLevels(await getSettings(pool));
  const { rows } = await pool.query(
    `select i.fr, i.en from items i
      where i.kind = 'word' and cardinality(i.en) > 0
        and not exists (select 1 from cards c where c.item_id = i.id)
      order by ${NEW_ORDER}
      limit $2`,
    [levels, TARGET_COUNT[band]],
  );
  return rows.map((r) => ({ fr: r.fr, en: r.en[0] }));
}

// The genre after the newest tutor story's, so two stories in a row never share one.
export async function nextGenre(pool) {
  const { rows: [last] } = await pool.query(
    `select genre from readings where source = 'llm' and genre is not null order by id desc limit 1`,
  );
  return GENRES[(GENRES.indexOf(last?.genre) + 1) % GENRES.length];
}

function levelLines(band, known) {
  const { range } = BANDS.find((b) => b.id === band);
  return [
    `Known words: ${known.length ? known.join(', ') : '(none yet)'}`,
    `Coverage target: ${range} of the words in the text should be known words or forms of them `
      + '(names and numbers count as known).',
  ];
}

const withFeedback = (lines, feedback) => (feedback ? [...lines, '', `Your last attempt missed the target. ${feedback}`] : lines);

// A new story: validateStory's shape. `known` is the learner's known base words, `targets` targetWords().
export function writeStory(llm, { band, topic, known, targets, genre, lz, timeoutMs, feedback }) {
  const narrator = NARRATORS[Math.floor(Math.random() * NARRATORS.length)];
  const lines = [
    ...levelLines(band, known),
    `Target words (use each at least 3 times): ${targets.map((t) => `${t.fr} (${t.en})`).join(', ')}`,
    'Length: 150–400 words.',
    `Genre: ${genre}`,
    `Narrator: ${narrator}`,
    `Topic: ${topic ?? 'any everyday topic you like'}`,
  ];
  return askValid(llm, [
    { role: 'system', content: STORY_PROMPT },
    { role: 'user', content: withFeedback(lines, feedback).join('\n') },
  ], (reply) => validateStory(reply, lz), { temperature: 0.8, rotate: true, timeoutMs });
}

// An elaborated version of a text for `band`: validateStory's shape.
export function adaptText(llm, { band, title, bodyFr, known, lz, timeoutMs, feedback }) {
  const lines = [...levelLines(band, known), '', `Title: ${title}`, '', bodyFr];
  return askValid(llm, [
    { role: 'system', content: ADAPT_PROMPT },
    { role: 'user', content: withFeedback(lines, feedback).join('\n') },
  ], (reply) => validateStory(reply, lz), { temperature: 0.5, rotate: true, timeoutMs });
}
