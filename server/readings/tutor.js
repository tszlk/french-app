import { LlmOfflineError } from '../chat.js';
import { LlmError } from '../llm.js';
import { TutorReplyError, validateLookup } from './validate.js';

const LOOKUP_PROMPT = 'You explain French to an English-speaking learner. Given a sentence and a word or phrase from it, '
  + 'reply ONLY with JSON {"meaning_en": the meaning of the selection in this sentence (a short English translation), '
  + '"lemma": the base form(s), "pos": part of speech, "gender": "m" | "f" | null, '
  + '"note_en": one short note on usage or grammar, or null, '
  + '"dictionary_en": [1–2 common general meanings of the base word]}.';

const TRANSLATE_PROMPT = 'You translate French for an English-speaking learner. '
  + 'Reply ONLY with JSON {"en": a natural English translation of the sentence}.';

function nonEmpty(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

// As askJson in server/chat.js: any LLM failure (down, timeout, unparseable reply) reads as offline.
export async function askTutorJson(llm, messages, keys, opts) {
  if (!(await llm.health())) throw new LlmOfflineError();
  try {
    return await llm.chatJson(messages, keys, opts);
  } catch (err) {
    if (err instanceof LlmError) throw new LlmOfflineError({ cause: err });
    throw err;
  }
}

// The reply as `validate` accepts it; a rejected reply is asked for once more, then a TutorReplyError.
async function askValid(llm, messages, validate, opts) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const value = validate(await askTutorJson(llm, messages, [], opts));
    if (value) return value;
  }
  throw new TutorReplyError();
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
