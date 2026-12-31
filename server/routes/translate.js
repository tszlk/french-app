import { Router } from 'express';
import { LlmOfflineError } from '../chat.js';
import { courseWord, singleWord, wordGender } from '../genders.js';
import { wordKey } from '../known-words.js';
import { lookupMeaning, translateSentence } from '../readings/tutor.js';

// As the 🔊 Listen of a highlighted selection (public/lib/select-speak.js).
export const MAX_TRANSLATE = 400;
const MAX_CONTEXT = 1000;
const TEXT_ERROR = `text must be a non-empty string of at most ${MAX_TRANSLATE} characters`;

const oneSpace = (text) => text.replace(/[\s\u00a0\u202f]+/g, ' ').trim();

// The tutor's answer, or null when it is offline.
async function unlessOffline(ask) {
  try {
    return await ask();
  } catch (err) {
    if (err instanceof LlmOfflineError) return null;
    throw err;
  }
}

export function translateRoutes({ pool, llm }) {
  const router = Router();

  // The English of French highlighted outside a reading: nothing is saved. A single word is looked
  // up in `context` (the text around it) and has its gender, from Lexique even when the tutor is
  // offline; its English then comes from the course when it is a course word. en is null when the
  // tutor is offline and there is no other English.
  router.post('/translate', async (req, res) => {
    const raw = req.body?.text;
    const text = typeof raw === 'string' ? oneSpace(raw) : '';
    if (!text || text.length > MAX_TRANSLATE) return res.status(400).json({ error: TEXT_ERROR });

    const word = singleWord(text);
    if (!word) {
      const en = await unlessOffline(() => translateSentence(llm, { sentence: text }));
      return res.json({ text, en, gender: null, genderPos: null, offline: en === null });
    }

    const rawContext = req.body?.context;
    const context = typeof rawContext === 'string' ? oneSpace(rawContext).slice(0, MAX_CONTEXT) : '';
    const sentence = context && oneSpace(wordKey(context)).includes(wordKey(text)) ? context : text;
    const meaning = await unlessOffline(() => lookupMeaning(llm, { sentence, text }));
    const gender = await wordGender(pool, word, meaning ?? {});
    let en = meaning?.meaningEn ?? null;
    if (!meaning) {
      const item = await courseWord(pool, word);
      if (item?.en?.length) en = item.en.join(', ');
    }
    res.json({ text, en, gender: gender?.gender ?? null, genderPos: gender?.pos ?? null, offline: meaning === null });
  });

  return router;
}
