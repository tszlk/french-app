import { segment } from '../known-words.js';
import { sentencesOf, textLemmas } from './lemmas.js';

const MAX_MEANING = 200;
const MAX_DICTIONARY = 2;
const MIN_QUESTIONS = 3;
const MAX_QUESTIONS = 5;
const MIN_STORY_WORDS = 100;
const MAX_STORY_WORDS = 600;
const MIN_LEXIQUE_SHARE = 0.6;

export const FUNCTION_WORDS = new Set((
  'le la les un une des de du et ou à au aux en ce cet cette ces il elle ils elles je tu nous vous on qui que quoi '
  + 'dans sur sous pour par avec sans pas ne plus est sont a ont être avoir faire son sa ses leur leurs mon ma mes ton ta tes'
).split(' '));

// A tutor reply that is still unusable after its retry.
export class TutorReplyError extends Error {
  constructor(options) {
    super('The tutor sent back something unusable. Try again.', options);
    this.name = 'TutorReplyError';
    this.status = 502;
    this.expose = true;
  }
}

const isObject = (value) => typeof value === 'object' && value !== null;

function nonEmpty(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function gender(value) {
  const g = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (g === 'm' || g.startsWith('masc')) return 'm';
  if (g === 'f' || g.startsWith('fem') || g.startsWith('fém')) return 'f';
  return null;
}

export function validateLookup(reply) {
  if (!isObject(reply)) return null;
  const meaningEn = nonEmpty(reply.meaning_en);
  if (!meaningEn || meaningEn.length > MAX_MEANING) return null;
  const dictionary = Array.isArray(reply.dictionary_en) ? reply.dictionary_en.map(nonEmpty).filter(Boolean) : [];
  return {
    meaningEn,
    lemma: nonEmpty(reply.lemma),
    pos: nonEmpty(reply.pos),
    gender: gender(reply.gender),
    noteEn: nonEmpty(reply.note_en),
    dictionaryEn: dictionary.slice(0, MAX_DICTIONARY),
  };
}

// Exactly 4 non-empty options that differ (ignoring case), trimmed; else null.
function fourOptions(value) {
  if (!Array.isArray(value) || value.length !== 4) return null;
  const options = value.map(nonEmpty);
  if (options.includes(null)) return null;
  return new Set(options.map((o) => o.toLowerCase())).size === 4 ? options : null;
}

// Base words of length ≥ 3 that are not function words. Names are kept, as they often carry the answer.
function contentWords(text, lz) {
  return segment(text).filter((run) => run.isWord).map((run) => lz.lemmaOf(run.text))
    .filter((lemma) => lemma.length >= 3 && !FUNCTION_WORDS.has(lemma));
}

function validateQuestion(item, sentences, lz) {
  if (!isObject(item)) return null;
  const questionEn = nonEmpty(item.question_en);
  const questionFr = nonEmpty(item.question_fr);
  const optionsEn = fourOptions(item.options_en);
  const optionsFr = fourOptions(item.options_fr);
  const { answer, evidence_sentence: evidenceSentence } = item;
  if (!questionEn || !questionFr || !optionsEn || !optionsFr) return null;
  if (!Number.isInteger(answer) || answer < 0 || answer > 3) return null;
  if (!Number.isInteger(evidenceSentence) || evidenceSentence < 0 || evidenceSentence >= sentences.length) return null;
  const evidence = new Set(contentWords(sentences[evidenceSentence].text, lz));
  const asked = contentWords(`${questionFr} ${optionsFr[answer]}`, lz);
  if (!asked.some((word) => evidence.has(word))) return null;
  return { questionEn, optionsEn, questionFr, optionsFr, answer, evidenceSentence };
}

// `sentences` is sentencesOf(the reading's text). Invalid questions are dropped; fewer than 3 left is a failed reply.
export function validateQuestions(reply, sentences, lz) {
  if (!isObject(reply) || !Array.isArray(reply.questions)) return null;
  const questions = reply.questions.map((item) => validateQuestion(item, sentences, lz)).filter(Boolean);
  return questions.length >= MIN_QUESTIONS ? questions.slice(0, MAX_QUESTIONS) : null;
}

// sentencesEn is null when it does not have one entry per sentence, so it is filled in on demand.
export function validateStory(reply, lz) {
  if (!isObject(reply)) return null;
  const title = nonEmpty(reply.title);
  const bodyFr = nonEmpty(reply.body_fr);
  if (!title || !bodyFr) return null;
  const lemmas = textLemmas(bodyFr, lz);
  if (lemmas.length < MIN_STORY_WORDS || lemmas.length > MAX_STORY_WORDS) return null;
  const inLexique = lemmas.filter((lemma) => lemma && lz.freqOf(lemma) > 0).length;
  if (inLexique < MIN_LEXIQUE_SHARE * lemmas.length) return null;
  const english = Array.isArray(reply.sentences_en) ? reply.sentences_en.map(nonEmpty) : null;
  const sentencesEn = english && !english.includes(null) && english.length === sentencesOf(bodyFr).length ? english : null;
  return { title, bodyFr, sentencesEn };
}
