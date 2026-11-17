import { checkAnswer, levenshtein, normalize, stripAccents } from '../grader.js';
import { LlmError } from '../llm.js';
import { wordsOf } from './shape.js';

export const ERROR_TYPES = ['gender', 'agreement', 'conjugation', 'word_order', 'vocab', 'spelling', 'accent', 'other'];
export const LLM_MIN_WORDS = 3;
// Items of one Check marked at once: the local tutor serves one request at a time.
export const MARK_CONCURRENCY = 2;

const TAPPED_TYPES = new Set(['choice', 'order']);
const TYPO_TYPES = new Set(['transform', 'fix', 'translate']);
const TYPO_MIN_LETTERS = 5;
const ENDING_LETTERS = 3;

// An elided clitic (d', l', qu', jusqu'…) is a word of its own, so d'eau/l'eau differ in a short word.
const typoWords = (text) => wordsOf(text).flatMap((w) => w.split(/(?<=\p{L}')/u)).filter(Boolean);
const lettersOf = (word) => Array.from(word.replace(/[^\p{L}]/gu, ''));

// checkAnswer's `typo` ignores accents and word endings, where French grammar lives
// (mangé/manger, mangez/manger). It is forgiven only for a sentence type, when one
// accent-counting edit sits in the stem of a single word of 5+ letters.
export function forgivesTypo(type, answer, matched) {
  if (!TYPO_TYPES.has(type)) return false;
  const given = typoWords(answer);
  const target = typoWords(matched);
  if (given.length !== target.length) return false;
  const differing = given.map((word, i) => [word, target[i]]).filter(([word, t]) => word !== t);
  if (differing.length !== 1) return false;
  const [word, accepted] = differing[0];
  if (levenshtein(word, accepted) !== 1) return false;
  const [a, b] = [lettersOf(word), lettersOf(accepted)];
  if (b.length < TYPO_MIN_LETTERS) return false;
  const ending = (w) => w.slice(-ENDING_LETTERS).join('');
  const stem = (w) => w.slice(0, -ENDING_LETTERS).join('');
  return ending(a) === ending(b) && levenshtein(stem(a), stem(b)) === 1;
}

// A fix prompt holds the mistake, so giving it back unchanged is never right.
export function unchangedFix(prompt, answer) {
  const given = normalize(answer ?? '', { lang: 'fr' });
  return given !== '' && given === normalize(prompt ?? '', { lang: 'fr' });
}

const MASK = '___';
const WORD_CHAR = /[\p{L}\p{N}]/u;
const foldChar = (ch) => (/\s/u.test(ch) ? ' ' : stripAccents(ch.normalize('NFC')).toLowerCase().replace(/[’‘ʼ]/g, "'"));
const foldAnswer = (answer) => Array.from(answer).map(foldChar).join('')
  .replace(/ +/g, ' ').trim().replace(/[.!?…]+$/u, '').trim();

// A rule note as a hint: every accepted answer in it, as a whole word or phrase (any case
// or accents), becomes ___. Null when nothing but the answer was there.
export function hintFromNote(note, answers) {
  if (typeof note !== 'string' || !note.trim()) return null;
  // folded[k] comes from the note's characters starting at from[k] and ending before to[k].
  let folded = '';
  const from = [];
  const to = [];
  let offset = 0;
  for (const ch of note) {
    for (const f of foldChar(ch)) {
      folded += f;
      from.push(offset);
      to.push(offset + ch.length);
    }
    offset += ch.length;
  }
  const spans = [];
  for (const key of answers.map(foldAnswer).filter(Boolean)) {
    for (let k = folded.indexOf(key); k !== -1; k = folded.indexOf(key, k + 1)) {
      const end = k + key.length;
      if (WORD_CHAR.test(folded[k - 1] ?? '') || WORD_CHAR.test(folded[end] ?? '')) continue;
      spans.push([from[k], to[end - 1]]);
    }
  }
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let hint = '';
  let at = 0;
  for (const [start, end] of spans) {
    if (end <= at) continue;
    hint += start >= at ? note.slice(at, start) + MASK : '';
    at = end;
  }
  hint = (hint + note.slice(at)).trim();
  return /\p{L}/u.test(hint.replaceAll(MASK, '')) ? hint : null;
}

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
  const { verdict, matched, diff } = checkAnswer(answer, item.answers, { lang: 'fr' });
  const mark = { verdict: 'wrong', rating: 'again', diff, errorType: null, errorSpan: null, gradedBy: 'rule' };

  if (verdict === 'correct') return { ...mark, verdict: 'correct', rating: 'good' };
  // A tapped answer is an option or the tiles in order: anything but an exact match is wrong.
  if (TAPPED_TYPES.has(type)) return mark;
  if (type === 'fix' && unchangedFix(item.prompt, answer)) return { ...mark, errorType: 'other' };
  if (verdict === 'typo') {
    const forgiven = forgivesTypo(type, answer, matched);
    return { ...mark, errorType: 'spelling', ...(forgiven && { verdict: 'correct', rating: 'hard' }) };
  }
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
