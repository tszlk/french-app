import { checkAnswer } from './grader.js';
import { LlmError } from './llm.js';

export const ERROR_TYPES = ['gender', 'agreement', 'conjugation', 'word_order', 'vocab', 'spelling', 'accent', 'other'];

const TYPO_HINT = 'Almost — check your spelling.';
const LLM_MIN_WORDS = 3;

const SYSTEM_PROMPT = `You grade a beginner's French. Reply ONLY with JSON {"correct":bool,"error_span":string,"error_type":one of [${ERROR_TYPES.join(',')}],"hint":string}. Accept any natural, grammatical answer that means the same as the English. The hint must not reveal the full answer; max 20 words.`;

export function acceptedAnswers(item, direction) {
  return direction === 'recog' ? item.en : [item.fr, ...(item.alt_fr ?? [])];
}

function expectedAnswer(item, direction) {
  return (direction === 'recog' ? item.en[0] : item.fr) ?? null;
}

function ruleHint(item, direction, expected) {
  if (direction !== 'recog' && item.pos === 'noun' && (item.gender === 'm' || item.gender === 'f')) {
    return item.gender === 'f' ? "Hint: it's a feminine noun — la …" : "Hint: it's a masculine noun — le …";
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
      { role: 'system', content: SYSTEM_PROMPT },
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
  const { verdict, diff } = checkAnswer(answer, acceptedAnswers(item, direction), { lang });
  const result = {
    verdict, final: true, rating: null, expected, hint: null,
    errorType: null, errorSpan: null, diff, gradedBy: 'rule',
  };

  if (verdict === 'correct' || verdict === 'accent') {
    return { ...result, rating: 'good', errorType: verdict === 'accent' ? 'accent' : null };
  }
  if (verdict === 'typo') {
    if (attempt >= 2) return { ...result, rating: 'hard', errorType: 'spelling' };
    return { ...result, final: false, expected: null, hint: TYPO_HINT, errorType: 'spelling' };
  }

  const wrong = { ...result, verdict: 'wrong' };
  let llmVerdict = null;
  if (verdict === 'wrong' && (expected ?? '').trim().split(/\s+/).length >= LLM_MIN_WORDS) {
    const self = { ...result, verdict: 'self', gradedBy: 'self' };
    if (!(await llm.health())) return self;
    try {
      llmVerdict = await llmGrade(llm, item, direction, answer, expected);
    } catch (err) {
      if (err instanceof LlmError) return self;
      throw err;
    }
    if (llmVerdict.correct) return { ...result, verdict: 'correct', rating: 'good', diff: null, gradedBy: 'llm' };
    Object.assign(wrong, { errorType: llmVerdict.errorType, errorSpan: llmVerdict.errorSpan, gradedBy: 'llm' });
  }

  if (attempt === 1) {
    return {
      ...wrong, final: false, expected: null,
      hint: llmVerdict?.hint ?? ruleHint(item, direction, expected),
    };
  }
  return { ...wrong, rating: 'again' };
}
