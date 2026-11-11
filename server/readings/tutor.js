import { LlmOfflineError } from '../chat.js';
import { LlmError, LlmReplyError } from '../llm.js';
import { TutorReplyError, validateLookup, validateQuestions } from './validate.js';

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
export function generateQuestions(llm, { title, sentences, lz }) {
  const numbered = sentences.map((s, i) => `${i}. ${s.text}`).join('\n');
  return askValid(llm, [
    { role: 'system', content: QUESTIONS_PROMPT },
    { role: 'user', content: `Title: ${title}\n\n${numbered}` },
  ], (reply) => validateQuestions(reply, sentences, lz), { temperature: 0.3 });
}
