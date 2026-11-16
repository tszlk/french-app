import { checkAnswer } from '../grader.js';
import { LlmError } from '../llm.js';
import { wordsOf } from './shape.js';

export const ERROR_TYPES = ['gender', 'agreement', 'conjugation', 'word_order', 'vocab', 'spelling', 'accent', 'other'];
export const LLM_MIN_WORDS = 3;

const TAPPED_TYPES = new Set(['choice', 'order']);

const SYSTEM_PROMPT = "You mark a beginner's French grammar exercise. "
  + `Reply ONLY with JSON {"correct":bool,"error_span":string,"error_type":one of [${ERROR_TYPES.join(',')}]}. `
  + "correct is true only if the learner's answer is grammatical French that follows the instruction and the rule, "
  + 'and means the same as the accepted answers. Accents count.';

function nonEmpty(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export async function exerciseLlmGrade(llm, { instruction, prompt, note, answers, answer }) {
  const reply = await llm.chatJson(
    [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: JSON.stringify({ instruction, prompt, note, accepted: answers, learner_answer: answer }) },
    ],
    ['correct'],
    { temperature: 0.2 },
  );
  if (typeof reply.correct !== 'boolean') throw new LlmError('LLM grade has no boolean "correct"');
  return {
    correct: reply.correct,
    errorType: ERROR_TYPES.includes(reply.error_type) ? reply.error_type : 'other',
    errorSpan: nonEmpty(reply.error_span),
  };
}

export async function markItem({ type, instruction, item, answer, llm }) {
  const { verdict, diff } = checkAnswer(answer, item.answers, { lang: 'fr' });
  const mark = { verdict: 'wrong', rating: 'again', diff, errorType: null, errorSpan: null, gradedBy: 'rule' };

  if (verdict === 'correct') return { ...mark, verdict: 'correct', rating: 'good' };
  // A tapped answer is an option or the tiles in order: anything but an exact match is wrong.
  if (TAPPED_TYPES.has(type)) return mark;
  if (verdict === 'typo') return { ...mark, verdict: 'correct', rating: 'hard', errorType: 'spelling' };
  if (verdict === 'accent') return { ...mark, errorType: 'accent' };
  if (verdict !== 'wrong' || wordsOf(item.answers[0]).length < LLM_MIN_WORDS) return mark;

  const self = { ...mark, verdict: 'self', rating: null, gradedBy: 'self' };
  if (!(await llm.health())) return self;
  let tutor;
  try {
    tutor = await exerciseLlmGrade(llm, { instruction, prompt: item.prompt, note: item.note, answers: item.answers, answer });
  } catch (err) {
    if (err instanceof LlmError) return self;
    throw err;
  }
  if (tutor.correct) return { ...mark, verdict: 'correct', rating: 'good', diff: null, gradedBy: 'llm' };
  return { ...mark, errorType: tutor.errorType, errorSpan: tutor.errorSpan, gradedBy: 'llm' };
}
