import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeLemmatizer, parseLexiqueForms, sentencesOf } from '../server/readings/lemmas.js';
import {
  FUNCTION_WORDS, TutorReplyError, validateLookup, validateQuestions, validateStory,
} from '../server/readings/validate.js';

const TSV = [
  'ortho\tlemme\tcgram\tfreqlivres\tfreqfilms2',
  'le\tle\tART:def\t9000\t9000',
  'la\tle\tART:def\t8000\t8000',
  'une\tun\tART:ind\t5000\t5000',
  'chat\tchat\tNOM\t30\t20',
  'mange\tmanger\tVER\t20\t30',
  'pomme\tpomme\tNOM\t5\t3',
  'dans\tdans\tPRE\t3000\t3000',
  'cuisine\tcuisine\tNOM\t10\t10',
  'chien\tchien\tNOM\t30\t30',
  'dort\tdormir\tVER\t20\t20',
  'jardin\tjardin\tNOM\t15\t10',
  'pleut\tpleuvoir\tVER\t5\t5',
  'il\til\tPRO:per\t9000\t8000',
].join('\n');

const lz = makeLemmatizer(parseLexiqueForms(TSV));

test('validateLookup requires a non-empty meaning of at most 200 characters', () => {
  assert.equal(validateLookup({ meaning_en: '' }), null);
  assert.equal(validateLookup({ meaning_en: '   ' }), null);
  assert.equal(validateLookup({ meaning_en: 42 }), null);
  assert.equal(validateLookup({}), null);
  assert.equal(validateLookup(null), null);
  assert.equal(validateLookup({ meaning_en: 'x'.repeat(201) }), null);
  assert.equal(validateLookup({ meaning_en: 'x'.repeat(200) }).meaningEn, 'x'.repeat(200));
});

test('validateLookup trims, normalises gender and keeps up to two dictionary meanings', () => {
  assert.deepEqual(validateLookup({
    meaning_en: ' the apple ', lemma: ' pomme ', pos: 'noun', gender: 'Feminine', note_en: '',
    dictionary_en: ['apple', '', 7, ' apple tree ', 'pome'],
  }), {
    meaningEn: 'the apple', lemma: 'pomme', pos: 'noun', gender: 'f', noteEn: null, dictionaryEn: ['apple', 'apple tree'],
  });
  const bare = validateLookup({ meaning_en: 'eats' });
  assert.deepEqual(bare, { meaningEn: 'eats', lemma: null, pos: null, gender: null, noteEn: null, dictionaryEn: [] });
  assert.equal(validateLookup({ meaning_en: 'x', gender: 'm' }).gender, 'm');
  assert.equal(validateLookup({ meaning_en: 'x', gender: 'masculin' }).gender, 'm');
  assert.equal(validateLookup({ meaning_en: 'x', gender: 'f' }).gender, 'f');
  assert.equal(validateLookup({ meaning_en: 'x', gender: 'n/a' }).gender, null);
  assert.equal(validateLookup({ meaning_en: 'x', gender: null }).gender, null);
});

const TEXT = 'Marie mange une pomme. Le chien dort dans le jardin. Il pleut sur la ville.';
const SENTENCES = sentencesOf(TEXT);

const question = (fields = {}) => ({
  question_en: 'What does Marie eat?',
  options_en: ['an apple', 'a cake', 'some bread', 'nothing'],
  question_fr: 'Que mange Marie ?',
  options_fr: ['une pomme', 'un gâteau', 'du pain', 'rien'],
  answer: 0,
  evidence_sentence: 0,
  ...fields,
});
const DOG = question({
  question_en: 'Where does the dog sleep?',
  options_en: ['on the bed', 'in the garden', 'in the kitchen', 'at the park'],
  question_fr: 'Où dort le chien ?',
  options_fr: ['sur le lit', 'dans le jardin', 'dans la cuisine', 'au parc'],
  answer: 1,
  evidence_sentence: 1,
});
const RAIN = question({
  question_en: 'What is the weather like?',
  options_en: ['It is sunny', 'It is snowing', 'It is raining', 'It is windy'],
  question_fr: 'Quel temps fait-il ?',
  options_fr: ['Il fait beau', 'Il neige', 'Il pleut', 'Il y a du vent'],
  answer: 2,
  evidence_sentence: 2,
});

test('validateQuestions returns trimmed camelCase questions', () => {
  const qs = validateQuestions({ questions: [question({ question_fr: ' Que mange Marie ? ' }), DOG, RAIN] }, SENTENCES, lz);
  assert.equal(qs.length, 3);
  assert.deepEqual(qs[0], {
    questionEn: 'What does Marie eat?',
    optionsEn: ['an apple', 'a cake', 'some bread', 'nothing'],
    questionFr: 'Que mange Marie ?',
    optionsFr: ['une pomme', 'un gâteau', 'du pain', 'rien'],
    answer: 0,
    evidenceSentence: 0,
  });
  assert.deepEqual(qs.map((q) => q.evidenceSentence), [0, 1, 2]);
});

test('validateQuestions drops bad items and fails under 3 valid ones', () => {
  const duplicate = question({ options_fr: ['une pomme', 'Une pomme', 'du pain', 'rien'] });
  const farEvidence = question({ evidence_sentence: 99 });
  assert.equal(validateQuestions({ questions: [question(), DOG, duplicate, farEvidence] }, SENTENCES, lz), null);

  const bad = [
    question({ options_en: ['an apple', 'a cake', 'an apple', 'nothing'] }),
    question({ options_fr: ['une pomme', 'un gâteau', 'du pain'] }),
    question({ options_en: ['an apple', 'a cake', '', 'nothing'] }),
    question({ answer: 4 }),
    question({ answer: '0' }),
    question({ answer: 1.5 }),
    question({ evidence_sentence: -1 }),
    question({ evidence_sentence: 3 }),
    question({ question_en: '' }),
    question({ question_fr: undefined }),
    'not a question',
    null,
  ];
  assert.deepEqual(validateQuestions({ questions: [...bad, question(), DOG, RAIN] }, SENTENCES, lz).map((q) => q.questionFr),
    ['Que mange Marie ?', 'Où dort le chien ?', 'Quel temps fait-il ?']);
  assert.equal(validateQuestions({ questions: bad }, SENTENCES, lz), null);
  assert.equal(validateQuestions({}, SENTENCES, lz), null);
  assert.equal(validateQuestions(null, SENTENCES, lz), null);
});

test('validateQuestions keeps at most 5 questions', () => {
  const qs = validateQuestions({ questions: [question(), DOG, RAIN, question(), DOG, RAIN, question()] }, SENTENCES, lz);
  assert.equal(qs.length, 5);
});

test('validateQuestions rejects evidence that shares no content word with the question or correct option', () => {
  // Sentence 2 (Il pleut sur la ville.) shares only "le" with the dog question.
  const wrongSentence = { ...DOG, evidence_sentence: 2 };
  assert.equal(validateQuestions({ questions: [question(), RAIN, wrongSentence] }, SENTENCES, lz), null);
  // The French correct option alone can carry the match (jardin), as can the question alone (dormir, chien).
  const byOption = { ...DOG, question_fr: 'Où est-ce ?' };
  const byQuestion = { ...DOG, answer: 0 };
  assert.equal(validateQuestions({ questions: [question(), byOption, byQuestion] }, SENTENCES, lz).length, 3);
  // The English text does not count.
  const englishOnly = { ...RAIN, question_fr: 'Quel temps fait-il ?', options_fr: ['Il fait beau', 'Il neige', 'Il gèle', 'Il y a du vent'] };
  assert.equal(validateQuestions({ questions: [question(), DOG, englishOnly] }, SENTENCES, lz), null);
  // A name shared with the sentence counts.
  const byName = question({ question_fr: 'Qui a faim ?', options_fr: ['Marie', 'Paul', 'Luc', 'Anne'], answer: 0 });
  assert.equal(validateQuestions({ questions: [byName, DOG, RAIN] }, SENTENCES, lz).length, 3);
});

test('FUNCTION_WORDS holds the brief\'s list', () => {
  for (const word of ['le', 'à', 'être', 'avoir', 'faire', 'leurs', 'tes']) assert.ok(FUNCTION_WORDS.has(word), word);
  assert.equal(FUNCTION_WORDS.has('chien'), false);
});

const SENTENCE = 'Le chat mange une pomme dans la cuisine.'; // 8 words, all in Lexique
const body = (n, sentence = SENTENCE) => Array(n).fill(sentence).join(' ');

test('validateStory: 100–600 words, ≥ 60% of tokens in Lexique, sentencesEn kept only when lengths match', () => {
  const ok = validateStory({ title: ' Le chat ', body_fr: body(13), sentences_en: Array(13).fill('The cat eats an apple in the kitchen.') }, lz);
  assert.deepEqual(ok, { title: 'Le chat', bodyFr: body(13), sentencesEn: Array(13).fill('The cat eats an apple in the kitchen.') });

  assert.equal(validateStory({ title: 'T', body_fr: body(12), sentences_en: [] }, lz), null, '96 words');
  assert.ok(validateStory({ title: 'T', body_fr: body(75), sentences_en: [] }, lz), '600 words');
  assert.equal(validateStory({ title: 'T', body_fr: body(76), sentences_en: [] }, lz), null, '608 words');

  // 5 of 8 tokens in Lexique (62.5%) passes; 4 of 8 (50%) fails.
  assert.ok(validateStory({ title: 'T', body_fr: body(13, 'Le chat mange une pomme zorb blik frap.') }, lz));
  assert.equal(validateStory({ title: 'T', body_fr: body(13, 'Le chat mange une zorb blik frap glup.') }, lz), null);
  assert.equal(validateStory({ title: 'T', body_fr: body(15, 'The cat eats an apple in the kitchen.') }, lz), null);

  assert.equal(validateStory({ title: 'T', body_fr: body(13), sentences_en: Array(12).fill('x') }, lz).sentencesEn, null);
  assert.equal(validateStory({ title: 'T', body_fr: body(13), sentences_en: [...Array(12).fill('x'), ''] }, lz).sentencesEn, null);
  assert.equal(validateStory({ title: 'T', body_fr: body(13), sentences_en: 'x' }, lz).sentencesEn, null);
  assert.equal(validateStory({ title: 'T', body_fr: body(13) }, lz).sentencesEn, null);

  assert.equal(validateStory({ title: '', body_fr: body(13) }, lz), null);
  assert.equal(validateStory({ title: 'T' }, lz), null);
  assert.equal(validateStory(null, lz), null);
});

test('TutorReplyError is a 502 the app shows as is', () => {
  const err = new TutorReplyError();
  assert.ok(err instanceof Error);
  assert.equal(err.status, 502);
  assert.equal(err.expose, true);
  assert.equal(err.message, 'The tutor sent back something unusable. Try again.');
});
