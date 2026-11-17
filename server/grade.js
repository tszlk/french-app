import { checkAnswer } from './grader.js';
import { LlmError } from './llm.js';
import {
  ERROR_TYPES, LLM_MIN_WORDS, exerciseLlmGrade, forgivesTypo, hintFromNote, unchangedFix,
} from './exercises/mark.js';
import { wordsOf } from './exercises/shape.js';

export { ERROR_TYPES };

const TYPO_HINT = 'Almost — check your spelling.';

const REPLY_FORMAT = `Reply ONLY with JSON {"correct":bool,"error_span":string,"error_type":one of [${ERROR_TYPES.join(',')}],"hint":string}.`;
const HINT_RULE = 'The hint must not reveal the full answer; max 20 words.';
const SYSTEM_PROMPTS = {
  fr: `You grade a beginner's French. ${REPLY_FORMAT} Accept any natural, grammatical answer that means the same as the English. ${HINT_RULE}`,
  en: `You grade a beginner learning French who is translating French → English: grade the English answer for its meaning. ${REPLY_FORMAT} Accept any natural English answer that means the same as the French. ${HINT_RULE}`,
};

export function acceptedAnswers(item, direction) {
  return direction === 'recog' ? item.en : [item.fr, ...(item.alt_fr ?? [])];
}

function expectedAnswer(item, direction) {
  return (direction === 'recog' ? item.en[0] : item.fr) ?? null;
}

const LEADING_ARTICLE = /^\s*(?:(le|la|les|un|une|des)\s+|(l)['’‘ʼ]\s*)(?=\S)/iu;
const ARTICLE_GENDER = { le: 'm', un: 'm', la: 'f', une: 'f' };
const hasGender = (item) => item.gender === 'm' || item.gender === 'f';
const NOUN_RIGHT = new Set(['correct', 'accent', 'typo']);

// A French noun answer may start with le/la/l'/les/un/une/des. Returns the answer without
// that article, and whether the article's gender contradicts the noun's (l', les, des never do).
export function nounAnswer(item, direction, answer) {
  const plain = { answer, genderClash: false };
  if (direction === 'recog' || item.pos !== 'noun' || typeof answer !== 'string') return plain;
  const m = answer.match(LEADING_ARTICLE);
  if (!m) return plain;
  const gender = ARTICLE_GENDER[(m[1] ?? m[2]).toLowerCase()] ?? null;
  return { answer: answer.slice(m[0].length), genderClash: gender !== null && hasGender(item) && gender !== item.gender };
}

function genderHint(item) {
  const feminine = item.gender === 'f';
  const elided = /^[aeiouyàâäéèêëîïôöùûüœæh]/iu.test(item.fr);
  const article = elided ? (feminine ? 'une' : 'un') : (feminine ? 'la' : 'le');
  return `${item.fr} is ${feminine ? 'feminine' : 'masculine'} (${article} ${item.fr})`;
}

function ruleHint(item, direction, expected) {
  if (direction !== 'recog' && item.pos === 'noun' && hasGender(item)) {
    return item.gender === 'f' ? "Hint: it's a feminine noun (la …)" : "Hint: it's a masculine noun (le …)";
  }
  if (!expected) return null;
  return `Hint: starts with "${Array.from(expected).slice(0, 2).join('')}"`;
}

function nonEmpty(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

async function llmGrade(llm, item, direction, answer, expected) {
  const question = { english: item.en.join(' / ') };
  if (direction === 'recog') question.french = item.fr;
  if (item.prompt) question.prompt = item.prompt;
  const reply = await llm.chatJson(
    [
      { role: 'system', content: SYSTEM_PROMPTS[direction === 'recog' ? 'en' : 'fr'] },
      { role: 'user', content: JSON.stringify({ ...question, expected, learner_answer: answer }) },
    ],
    ['correct'],
    { temperature: 0.2 },
  );
  if (typeof reply.correct !== 'boolean') throw new LlmError('LLM grade has no boolean "correct"');
  return {
    correct: reply.correct,
    hint: nonEmpty(reply.hint),
    errorSpan: nonEmpty(reply.error_span),
    errorType: ERROR_TYPES.includes(reply.error_type) ? reply.error_type : 'other',
  };
}

export async function gradeAnswer({ item, direction, answer, attempt, llm }) {
  const lang = direction === 'recog' ? 'en' : 'fr';
  const expected = expectedAnswer(item, direction);
  const noun = nounAnswer(item, direction, answer);
  const { verdict, matched, diff } = checkAnswer(noun.answer, acceptedAnswers(item, direction), { lang });
  // The article's gender only matters when the noun itself was (nearly) right.
  if (noun.genderClash && NOUN_RIGHT.has(verdict)) {
    const wrong = {
      verdict: 'wrong', final: true, rating: 'again', expected, hint: null,
      errorType: 'gender', errorSpan: null, diff: null, gradedBy: 'rule',
    };
    return attempt === 1 ? { ...wrong, final: false, rating: null, expected: null, hint: genderHint(item) } : wrong;
  }
  const result = {
    verdict, final: true, rating: null, expected, hint: null,
    errorType: null, errorSpan: null, diff, gradedBy: 'rule',
  };
  // Drill cards are grammar, marked like their exercise: a wrong accent is a wrong
  // answer, and a typo is forgiven only where the exercise forgives it.
  const drill = item.kind === 'grammar_drill';
  // A drill answered right only after its hint is Hard.
  const right = drill && attempt >= 2 ? 'hard' : 'good';
  const unchanged = drill && item.exerciseType === 'fix' && unchangedFix(item.prompt, noun.answer);
  const typoForgiven = verdict === 'typo' && !unchanged
    && (!drill || forgivesTypo(item.exerciseType ?? 'fill', noun.answer, matched));

  if (verdict === 'correct' || (verdict === 'accent' && !drill)) {
    return { ...result, rating: right, errorType: verdict === 'accent' ? 'accent' : null };
  }
  if (typoForgiven) {
    if (attempt >= 2) return { ...result, rating: 'hard', errorType: 'spelling' };
    return { ...result, final: false, expected: null, hint: TYPO_HINT, errorType: 'spelling' };
  }

  const wrong = {
    ...result, verdict: 'wrong', errorType: unchanged ? 'other' : ({ accent: 'accent', typo: 'spelling' }[verdict] ?? null),
  };
  const expectedWords = drill ? wordsOf(expected ?? '').length : (expected ?? '').trim().split(/\s+/).length;
  let llmVerdict = null;
  if (verdict === 'wrong' && !unchanged && expectedWords >= LLM_MIN_WORDS) {
    const self = { ...result, verdict: 'self', gradedBy: 'self' };
    if (!(await llm.health())) return self;
    try {
      llmVerdict = drill && item.instruction
        ? await exerciseLlmGrade(llm, {
          instruction: item.instruction, prompt: item.prompt, note: item.note,
          answers: acceptedAnswers(item, direction), answer,
        })
        : await llmGrade(llm, item, direction, answer, expected);
    } catch (err) {
      if (err instanceof LlmError) return self;
      throw err;
    }
    if (llmVerdict.correct) return { ...result, verdict: 'correct', rating: right, diff: null, gradedBy: 'llm' };
    Object.assign(wrong, { errorType: llmVerdict.errorType, errorSpan: llmVerdict.errorSpan, gradedBy: 'llm' });
  }

  if (attempt === 1) {
    return {
      ...wrong, final: false, expected: null,
      hint: llmVerdict?.hint
        ?? ((drill && hintFromNote(item.note, acceptedAnswers(item, direction))) || ruleHint(item, direction, expected)),
    };
  }
  return { ...wrong, rating: 'again' };
}
