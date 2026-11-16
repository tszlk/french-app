import { normalize } from '../grader.js';

export const EXERCISE_TYPES = ['fill', 'choice', 'conjugate', 'transform', 'fix', 'order', 'translate'];

const BLANK = '___';
const TILE_SEPARATOR = ' / ';

const isText = (s) => typeof s === 'string' && s.trim() !== '';
const norm = (s) => normalize(s, { lang: 'fr' });

export function wordsOf(text) {
  const out = norm(text);
  return out ? out.split(' ') : [];
}

const sameWords = (a, b) => {
  const key = (words) => [...words].sort().join(' ');
  return key(a) === key(b);
};

function choiceErrors({ answers, options }) {
  const errors = [];
  if (options.length < 2 || options.length > 4) errors.push('needs 2–4 options');
  if (answers.length !== 1) errors.push('needs exactly one answer');
  const normOptions = options.map(norm);
  if (answers.some((a) => !normOptions.includes(norm(a)))) errors.push('answer must be one of its options');
  return errors;
}

function orderErrors({ prompt, answers, options }) {
  const errors = [];
  if (options.length === 0) errors.push('needs its tiles as options');
  if (prompt !== options.join(TILE_SEPARATOR)) errors.push("prompt must be its tiles joined with ' / '");
  const tiles = wordsOf(options.join(' '));
  if (answers.some((a) => !sameWords(wordsOf(a), tiles))) errors.push("tiles don't match the answer's words");
  return errors;
}

export function itemShapeErrors(type, item) {
  if (!EXERCISE_TYPES.includes(type)) return [`unknown type ${type}`];
  const { prompt, answer, note, options } = item ?? {};
  const errors = [];
  if (!isText(prompt)) errors.push('needs a prompt');
  const answers = Array.isArray(answer) ? answer : [];
  if (answers.length === 0) errors.push('needs at least one answer');
  else if (!answers.every(isText)) errors.push('every answer must be text');
  const typeRulesApply = errors.length === 0;
  if (!isText(note)) errors.push('needs a note');
  if (!typeRulesApply) return errors;

  if ((type === 'fill' || type === 'conjugate') && !prompt.includes(BLANK)) {
    errors.push(`prompt needs ${BLANK}`);
  }
  if (type === 'choice' || type === 'order') {
    if (!Array.isArray(options) || !options.every(isText)) return [...errors, 'options must be a list of text'];
    const check = type === 'choice' ? choiceErrors : orderErrors;
    errors.push(...check({ prompt, answers, options }));
  }
  if (type === 'fix' && answers.some((a) => norm(a) === norm(prompt))) {
    errors.push('prompt has no mistake: it equals an answer');
  }
  return errors;
}
