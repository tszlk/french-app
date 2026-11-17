import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gradeAnswer } from '../server/grade.js';
import { LlmError } from '../server/llm.js';
import { fakeLlm } from './helpers/fake-llm.js';

const chat = { fr: 'chat', alt_fr: [], en: ['cat'], prompt: null, kind: 'word', pos: 'noun', gender: 'm' };
const maison = { fr: 'maison', alt_fr: [], en: ['house', 'home'], prompt: null, kind: 'word', pos: 'noun', gender: 'f' };
const manger = { fr: 'manger', alt_fr: [], en: ['to eat'], prompt: null, kind: 'word', pos: 'verb', gender: null };
const sentence = {
  fr: 'je voudrais un café', alt_fr: ["j'aimerais un café"], en: ["I'd like a coffee"],
  prompt: null, kind: 'phrase', pos: 'expr', gender: null,
};
const llmCorrect = { correct: true, error_span: '', error_type: 'other', hint: '' };
const llmWrong = { correct: false, error_span: 'une', error_type: 'gender', hint: 'Café is masculine.' };
const thrower = () => { throw new LlmError('LLM down'); };

test('empty answer on attempt 1 is a non-final wrong and never touches the LLM', async () => {
  const llm = fakeLlm({ reply: llmCorrect });
  const r = await gradeAnswer({ item: sentence, direction: 'prod', answer: '', attempt: 1, llm });
  assert.equal(r.verdict, 'wrong');
  assert.equal(r.final, false);
  assert.equal(r.expected, null);
  assert.equal(llm.calls, 0);
  assert.equal(llm.healthCalls, 0);
});

test('1-word item wrong on attempt 2 is final Again with the expected answer', async () => {
  const llm = fakeLlm({ reply: llmCorrect });
  const r = await gradeAnswer({ item: chat, direction: 'prod', answer: 'chien', attempt: 2, llm });
  assert.equal(r.verdict, 'wrong');
  assert.equal(r.final, true);
  assert.equal(r.rating, 'again');
  assert.equal(r.expected, 'chat');
  assert.equal(r.gradedBy, 'rule');
  assert.equal(llm.calls, 0);
});

test('sentence item the LLM accepts is correct, graded by llm', async () => {
  const llm = fakeLlm({ reply: llmCorrect });
  const r = await gradeAnswer({ item: sentence, direction: 'prod', answer: 'je veux un café', attempt: 1, llm });
  assert.equal(r.verdict, 'correct');
  assert.equal(r.gradedBy, 'llm');
  assert.equal(r.final, true);
  assert.equal(r.rating, 'good');
  assert.equal(r.expected, 'je voudrais un café');
  assert.equal(llm.calls, 1);
});

test('LLM grading request carries the prompt, english, expected and learner answer', async () => {
  const llm = fakeLlm({ reply: llmCorrect });
  await gradeAnswer({ item: sentence, direction: 'prod', answer: 'je veux un café', attempt: 1, llm });
  const [{ method, messages, requiredKeys, opts }] = llm.log;
  assert.equal(method, 'chatJson');
  assert.equal(messages[0].role, 'system');
  assert.match(messages[0].content, /You grade a beginner's French/);
  assert.match(messages[0].content, /gender,agreement,conjugation,word_order,vocab,spelling,accent,other/);
  const user = JSON.parse(messages[1].content);
  assert.equal(user.english, "I'd like a coffee");
  assert.equal(user.expected, 'je voudrais un café');
  assert.equal(user.learner_answer, 'je veux un café');
  assert.ok(requiredKeys.includes('correct'));
  assert.equal(opts.temperature, 0.2);
});

test('the LLM grading prompt follows the direction: French typed, or English typed for a French prompt', async () => {
  const llm = fakeLlm({ reply: llmCorrect });
  const recogItem = { ...sentence, en: ['I would like a coffee'] };
  await gradeAnswer({ item: sentence, direction: 'prod', answer: 'je veux un café', attempt: 1, llm });
  await gradeAnswer({ item: recogItem, direction: 'recog', answer: 'I want one coffee', attempt: 1, llm });
  const [prod, recog] = llm.log.map((call) => call.messages[0].content);
  assert.notEqual(prod, recog);
  assert.match(prod, /You grade a beginner's French/);
  assert.match(recog, /translating French → English/);
  assert.match(recog, /grade the English/i);
  const user = JSON.parse(llm.log[1].messages[1].content);
  assert.deepEqual([user.french, user.learner_answer], ['je voudrais un café', 'I want one coffee']);
});

test('sentence item the LLM rejects on attempt 1 gives the LLM hint and error, not final', async () => {
  const llm = fakeLlm({ reply: llmWrong });
  const r = await gradeAnswer({ item: sentence, direction: 'prod', answer: 'je voudrais une café', attempt: 1, llm });
  assert.equal(r.verdict, 'wrong');
  assert.equal(r.final, false);
  assert.equal(r.gradedBy, 'llm');
  assert.equal(r.hint, 'Café is masculine.');
  assert.equal(r.errorType, 'gender');
  assert.equal(r.errorSpan, 'une');
  assert.equal(r.expected, null);
});

test('sentence item the LLM rejects on attempt 2 is final Again', async () => {
  const llm = fakeLlm({ reply: llmWrong });
  const r = await gradeAnswer({ item: sentence, direction: 'prod', answer: 'je voudrais une café', attempt: 2, llm });
  assert.equal(r.final, true);
  assert.equal(r.rating, 'again');
  assert.equal(r.expected, 'je voudrais un café');
  assert.equal(r.errorType, 'gender');
});

test('an unknown LLM error_type is logged as other', async () => {
  const llm = fakeLlm({ reply: { ...llmWrong, error_type: 'tense' } });
  const r = await gradeAnswer({ item: sentence, direction: 'prod', answer: 'je voulais un café', attempt: 1, llm });
  assert.equal(r.errorType, 'other');
});

test('sentence item with an LLM that throws falls back to self-grading', async () => {
  const llm = fakeLlm({ reply: thrower });
  const r = await gradeAnswer({ item: sentence, direction: 'prod', answer: 'je veux un café', attempt: 1, llm });
  assert.equal(r.verdict, 'self');
  assert.equal(r.final, true);
  assert.equal(r.rating, null);
  assert.equal(r.gradedBy, 'self');
  assert.equal(r.expected, 'je voudrais un café');
});

test('an LLM reply without a boolean correct falls back to self-grading', async () => {
  const llm = fakeLlm({ reply: { ...llmCorrect, correct: 'yes' } });
  const r = await gradeAnswer({ item: sentence, direction: 'prod', answer: 'je veux un café', attempt: 1, llm });
  assert.equal(r.verdict, 'self');
});

test('sentence item with an unhealthy LLM falls back to self-grading without calling it', async () => {
  const llm = fakeLlm({ healthy: false, reply: llmCorrect });
  const r = await gradeAnswer({ item: sentence, direction: 'prod', answer: 'je veux un café', attempt: 1, llm });
  assert.equal(r.verdict, 'self');
  assert.equal(r.final, true);
  assert.equal(llm.calls, 0);
});

test('wrong noun on attempt 1 hints its gender', async () => {
  const llm = fakeLlm();
  const f = await gradeAnswer({ item: maison, direction: 'prod', answer: 'chambre', attempt: 1, llm });
  assert.equal(f.final, false);
  assert.equal(f.hint, "Hint: it's a feminine noun (la …)");
  const m = await gradeAnswer({ item: chat, direction: 'prod', answer: 'chien', attempt: 1, llm });
  assert.equal(m.hint, "Hint: it's a masculine noun (le …)");
});

test('a noun answer may carry an article that agrees with its gender', async () => {
  const llm = fakeLlm();
  for (const answer of ['le chat', 'un chat', 'chat', 'Le chat.', 'les chat', 'des chat']) {
    const r = await gradeAnswer({ item: chat, direction: 'prod', answer, attempt: 1, llm });
    assert.deepEqual({ verdict: r.verdict, final: r.final, rating: r.rating }, { verdict: 'correct', final: true, rating: 'good' }, answer);
  }
  const ecole = { ...maison, fr: 'école', en: ['school'] };
  for (const answer of ["l'école", 'l’école', 'une école', 'la école']) {
    const r = await gradeAnswer({ item: ecole, direction: 'prod', answer, attempt: 1, llm });
    assert.equal(r.verdict, 'correct', answer);
  }
  const accent = await gradeAnswer({ item: ecole, direction: 'prod', answer: "l'ecole", attempt: 1, llm });
  assert.equal(accent.verdict, 'accent');
  assert.equal(llm.calls + llm.healthCalls, 0);
});

test('an article of the wrong gender is a gender error with a gender hint, then the normal second attempt', async () => {
  const llm = fakeLlm();
  const first = await gradeAnswer({ item: chat, direction: 'prod', answer: 'la chat', attempt: 1, llm });
  assert.deepEqual(
    { verdict: first.verdict, final: first.final, errorType: first.errorType, hint: first.hint, expected: first.expected },
    { verdict: 'wrong', final: false, errorType: 'gender', hint: 'chat is masculine (le chat)', expected: null },
  );
  const second = await gradeAnswer({ item: chat, direction: 'prod', answer: 'la chat', attempt: 2, llm });
  assert.deepEqual(
    { verdict: second.verdict, final: second.final, rating: second.rating, errorType: second.errorType, expected: second.expected },
    { verdict: 'wrong', final: true, rating: 'again', errorType: 'gender', expected: 'chat' },
  );
  const f = await gradeAnswer({ item: maison, direction: 'prod', answer: 'un maison', attempt: 1, llm });
  assert.equal(f.hint, 'maison is feminine (la maison)');
  const arbre = { ...chat, fr: 'arbre', en: ['tree'] };
  const vowel = await gradeAnswer({ item: arbre, direction: 'prod', answer: 'une arbre', attempt: 1, llm });
  assert.equal(vowel.hint, 'arbre is masculine (un arbre)');
});

test('a wrong-gender article on a wrong noun is a plain wrong answer, not a gender error', async () => {
  const llm = fakeLlm();
  const first = await gradeAnswer({ item: chat, direction: 'prod', answer: 'la chien', attempt: 1, llm });
  assert.deepEqual(
    { verdict: first.verdict, final: first.final, errorType: first.errorType, hint: first.hint },
    { verdict: 'wrong', final: false, errorType: null, hint: "Hint: it's a masculine noun (le …)" },
  );
  const second = await gradeAnswer({ item: chat, direction: 'prod', answer: 'la chien', attempt: 2, llm });
  assert.deepEqual(
    { verdict: second.verdict, final: second.final, rating: second.rating, errorType: second.errorType },
    { verdict: 'wrong', final: true, rating: 'again', errorType: null },
  );
});

test('a wrong-gender article on a misspelt or unaccented noun is still a gender error', async () => {
  const llm = fakeLlm();
  const typo = await gradeAnswer({ item: maison, direction: 'prod', answer: 'le maisn', attempt: 1, llm });
  assert.deepEqual({ verdict: typo.verdict, errorType: typo.errorType }, { verdict: 'wrong', errorType: 'gender' });
  const ecole = { ...maison, fr: 'école', en: ['school'] };
  const accent = await gradeAnswer({ item: ecole, direction: 'prod', answer: 'un ecole', attempt: 1, llm });
  assert.deepEqual({ verdict: accent.verdict, errorType: accent.errorType }, { verdict: 'wrong', errorType: 'gender' });
});

test('articles are not stripped from non-nouns or English answers', async () => {
  const llm = fakeLlm();
  const verb = await gradeAnswer({ item: manger, direction: 'prod', answer: 'le manger', attempt: 1, llm });
  assert.equal(verb.verdict, 'wrong');
  const recog = await gradeAnswer({ item: chat, direction: 'recog', answer: 'la cat', attempt: 1, llm });
  assert.equal(recog.verdict, 'wrong');
  assert.equal(recog.errorType, null);
});

test('wrong non-noun on attempt 1 hints the first two letters', async () => {
  const r = await gradeAnswer({ item: manger, direction: 'prod', answer: 'boire', attempt: 1, llm: fakeLlm() });
  assert.equal(r.final, false);
  assert.equal(r.hint, 'Hint: starts with "ma"');
});

test('recognition checks English glosses and hints in English', async () => {
  const llm = fakeLlm();
  const ok = await gradeAnswer({ item: maison, direction: 'recog', answer: 'the home', attempt: 1, llm });
  assert.equal(ok.verdict, 'correct');
  assert.equal(ok.expected, 'house');
  const miss = await gradeAnswer({ item: maison, direction: 'recog', answer: 'room', attempt: 1, llm });
  assert.equal(miss.hint, 'Hint: starts with "ho"');
});

test('correct and accent answers are final Good, graded by rule', async () => {
  const llm = fakeLlm();
  const exact = await gradeAnswer({ item: sentence, direction: 'prod', answer: "J'aimerais un café.", attempt: 1, llm });
  assert.deepEqual(
    { verdict: exact.verdict, final: exact.final, rating: exact.rating, gradedBy: exact.gradedBy },
    { verdict: 'correct', final: true, rating: 'good', gradedBy: 'rule' },
  );
  const accent = await gradeAnswer({ item: sentence, direction: 'prod', answer: 'je voudrais un cafe', attempt: 2, llm });
  assert.equal(accent.verdict, 'accent');
  assert.equal(accent.final, true);
  assert.equal(accent.rating, 'good');
  assert.equal(accent.errorType, 'accent');
  assert.ok(accent.diff);
  assert.equal(llm.calls + llm.healthCalls, 0);
});

test('typo is not final and asks to check spelling', async () => {
  const r = await gradeAnswer({ item: maison, direction: 'prod', answer: 'maisn', attempt: 1, llm: fakeLlm() });
  assert.equal(r.verdict, 'typo');
  assert.equal(r.final, false);
  assert.equal(r.rating, null);
  assert.equal(r.hint, 'Almost — check your spelling.');
  assert.equal(r.expected, null);
});

test('recognition of an item without glosses ends wrong instead of crashing', async () => {
  const bare = { ...manger, en: [] };
  const r1 = await gradeAnswer({ item: bare, direction: 'recog', answer: 'eat', attempt: 1, llm: fakeLlm() });
  assert.deepEqual({ final: r1.final, hint: r1.hint }, { final: false, hint: null });
  const r2 = await gradeAnswer({ item: bare, direction: 'recog', answer: 'eat', attempt: 2, llm: fakeLlm() });
  assert.deepEqual({ final: r2.final, rating: r2.rating, expected: r2.expected }, { final: true, rating: 'again', expected: null });
});

test('typo on attempt 2 is final Hard with the expected answer', async () => {
  const llm = fakeLlm();
  const r = await gradeAnswer({ item: maison, direction: 'prod', answer: 'maisn', attempt: 2, llm });
  assert.deepEqual(
    { verdict: r.verdict, final: r.final, rating: r.rating, expected: r.expected, gradedBy: r.gradedBy },
    { verdict: 'typo', final: true, rating: 'hard', expected: 'maison', gradedBy: 'rule' },
  );
  assert.equal(llm.calls + llm.healthCalls, 0);
});

test('drill accepts alt_fr answers', async () => {
  const drill = { fr: 'est', alt_fr: ["c'est"], en: ['He is in Paris.'], prompt: 'Il ___ à Paris. (être)', kind: 'grammar_drill', pos: null, gender: null };
  const r = await gradeAnswer({ item: drill, direction: 'drill', answer: "c'est", attempt: 1, llm: fakeLlm() });
  assert.equal(r.verdict, 'correct');
  assert.equal(r.expected, 'est');
});

const drill = {
  fr: 'mange', alt_fr: [], en: ['He eats an apple.'], prompt: 'Il ___ une pomme. (manger)',
  kind: 'grammar_drill', pos: null, gender: null, note: 'Present tense: il mange, no accent.',
};

test('a drill with only an accent wrong hints its note on attempt 1', async () => {
  const llm = fakeLlm();
  const r = await gradeAnswer({ item: drill, direction: 'drill', answer: 'mangé', attempt: 1, llm });
  assert.deepEqual(
    { verdict: r.verdict, final: r.final, rating: r.rating, hint: r.hint, errorType: r.errorType, expected: r.expected },
    { verdict: 'wrong', final: false, rating: null, hint: 'Present tense: il ___, no accent.', errorType: 'accent', expected: null },
  );
  assert.ok(r.diff);
  assert.equal(llm.calls + llm.healthCalls, 0);
});

test('a drill with only an accent wrong on attempt 2 is final Again', async () => {
  const r = await gradeAnswer({ item: drill, direction: 'drill', answer: 'mangé', attempt: 2, llm: fakeLlm() });
  assert.deepEqual(
    { verdict: r.verdict, final: r.final, rating: r.rating, errorType: r.errorType, expected: r.expected },
    { verdict: 'wrong', final: true, rating: 'again', errorType: 'accent', expected: 'mange' },
  );
});

test('a drill with an empty note falls back to the starts-with hint', async () => {
  const r = await gradeAnswer({ item: { ...drill, note: '' }, direction: 'drill', answer: 'boit', attempt: 1, llm: fakeLlm() });
  assert.equal(r.final, false);
  assert.equal(r.hint, 'Hint: starts with "ma"');
});

test('a word card with only an accent wrong is still Good', async () => {
  const ecole = { ...maison, fr: 'école', en: ['school'] };
  const r = await gradeAnswer({ item: ecole, direction: 'prod', answer: 'ecole', attempt: 1, llm: fakeLlm() });
  assert.deepEqual({ verdict: r.verdict, final: r.final, rating: r.rating }, { verdict: 'accent', final: true, rating: 'good' });
});

test('a sentence drill with an instruction is marked by the exercise tutor', async () => {
  const llm = fakeLlm({ reply: { correct: false, error_type: 'word_order', error_span: 'pas ne' } });
  const item = {
    ...drill, fr: 'Je ne travaille pas.', prompt: 'Je travaille.', en: ["I don't work."],
    instruction: 'Make it negative.', note: 'ne … pas goes around the verb.',
  };
  const first = await gradeAnswer({ item, direction: 'drill', answer: 'Je pas ne travaille.', attempt: 1, llm });
  assert.match(llm.log[0].messages[0].content, /^You mark a beginner's French grammar exercise/);
  assert.deepEqual(
    { verdict: first.verdict, final: first.final, hint: first.hint, errorType: first.errorType, errorSpan: first.errorSpan, gradedBy: first.gradedBy },
    { verdict: 'wrong', final: false, hint: 'ne … pas goes around the verb.', errorType: 'word_order', errorSpan: 'pas ne', gradedBy: 'llm' },
  );
  assert.deepEqual(JSON.parse(llm.log[0].messages[1].content), {
    instruction: 'Make it negative.', prompt: 'Je travaille.', note: 'ne … pas goes around the verb.',
    accepted: ['Je ne travaille pas.'], learner_answer: 'Je pas ne travaille.',
  });
  const second = await gradeAnswer({ item, direction: 'drill', answer: 'Je pas ne travaille.', attempt: 2, llm });
  assert.deepEqual({ final: second.final, rating: second.rating }, { final: true, rating: 'again' });
});

test('a sentence drill without an instruction keeps the review tutor', async () => {
  const llm = fakeLlm({ reply: llmCorrect });
  const item = { ...drill, fr: 'Je ne travaille pas.', prompt: 'Je travaille.', en: ["I don't work."] };
  const r = await gradeAnswer({ item, direction: 'drill', answer: 'Je travaille pas.', attempt: 1, llm });
  assert.match(llm.log[0].messages[0].content, /You grade a beginner's French/);
  assert.equal(r.verdict, 'correct');
});

const voitureDrill = { ...drill, fr: "Je n'ai pas de voiture.", prompt: "J'ai une voiture.", en: ["I don't have a car."], note: 'un/une becomes de after a negation.' };

test('a transform drill forgives a stem slip as a typo', async () => {
  const llm = fakeLlm();
  const item = { ...voitureDrill, exerciseType: 'transform' };
  const first = await gradeAnswer({ item, direction: 'drill', answer: "Je n'ai pas de voeture.", attempt: 1, llm });
  assert.deepEqual(
    { verdict: first.verdict, final: first.final, hint: first.hint, errorType: first.errorType },
    { verdict: 'typo', final: false, hint: 'Almost — check your spelling.', errorType: 'spelling' },
  );
  const second = await gradeAnswer({ item, direction: 'drill', answer: "Je n'ai pas de voeture.", attempt: 2, llm });
  assert.deepEqual({ verdict: second.verdict, final: second.final, rating: second.rating }, { verdict: 'typo', final: true, rating: 'hard' });
  assert.equal(llm.calls + llm.healthCalls, 0);
});

test('a drill without an exercise type is strict about typos', async () => {
  const llm = fakeLlm({ reply: llmCorrect });
  const first = await gradeAnswer({ item: voitureDrill, direction: 'drill', answer: "Je n'ai pas de voeture.", attempt: 1, llm });
  assert.deepEqual(
    { verdict: first.verdict, final: first.final, hint: first.hint, errorType: first.errorType },
    { verdict: 'wrong', final: false, hint: 'un/une becomes de after a negation.', errorType: 'spelling' },
  );
  assert.ok(first.diff);
  const second = await gradeAnswer({ item: voitureDrill, direction: 'drill', answer: "Je n'ai pas de voeture.", attempt: 2, llm });
  assert.deepEqual(
    { verdict: second.verdict, final: second.final, rating: second.rating, errorType: second.errorType },
    { verdict: 'wrong', final: true, rating: 'again', errorType: 'spelling' },
  );
  const ending = await gradeAnswer({ item: { ...drill, fr: 'manger' }, direction: 'drill', answer: 'mangez', attempt: 2, llm });
  assert.deepEqual({ verdict: ending.verdict, rating: ending.rating }, { verdict: 'wrong', rating: 'again' });
  assert.equal(llm.calls + llm.healthCalls, 0);
});

test('a drill counts its words like an exercise: a spaced question mark is no word', async () => {
  const llm = fakeLlm({ reply: llmCorrect });
  const item = { ...drill, fr: 'Ça va ?', prompt: 'How are you?', instruction: 'Translate into French.' };
  const r = await gradeAnswer({ item, direction: 'drill', answer: 'Tu vas bien', attempt: 2, llm });
  assert.deepEqual({ verdict: r.verdict, rating: r.rating, gradedBy: r.gradedBy }, { verdict: 'wrong', rating: 'again', gradedBy: 'rule' });
  assert.equal(llm.calls + llm.healthCalls, 0);
});

const etre = {
  fr: 'suis', alt_fr: [], en: ['I am a student.'], prompt: 'Je ___ étudiant. (être, present)',
  kind: 'grammar_drill', pos: 'drill', gender: null, note: 'With je, être is suis.', exerciseType: 'fill', instruction: 'Fill the gap.',
};

test('a drill hint masks the answer in its note', async () => {
  const r = await gradeAnswer({ item: etre, direction: 'drill', answer: 'es', attempt: 1, llm: fakeLlm() });
  assert.deepEqual({ final: r.final, hint: r.hint }, { final: false, hint: 'With je, être is ___.' });
});

test('a drill whose note is only its answer falls back to the starts-with hint', async () => {
  const r = await gradeAnswer({ item: { ...etre, note: 'Suis.' }, direction: 'drill', answer: 'es', attempt: 1, llm: fakeLlm() });
  assert.deepEqual({ final: r.final, hint: r.hint }, { final: false, hint: 'Hint: starts with "su"' });
});

test('a drill right on attempt 2, after the hint, is Hard', async () => {
  const r = await gradeAnswer({ item: etre, direction: 'drill', answer: 'suis', attempt: 2, llm: fakeLlm() });
  assert.deepEqual({ verdict: r.verdict, final: r.final, rating: r.rating }, { verdict: 'correct', final: true, rating: 'hard' });
  const first = await gradeAnswer({ item: etre, direction: 'drill', answer: 'suis', attempt: 1, llm: fakeLlm() });
  assert.equal(first.rating, 'good');

  const llm = fakeLlm({ reply: { correct: true } });
  const item = { ...drill, fr: 'Je ne travaille pas.', prompt: 'Je travaille.', instruction: 'Make it negative.' };
  const tutor = await gradeAnswer({ item, direction: 'drill', answer: 'Moi, je travaille pas.', attempt: 2, llm });
  assert.deepEqual({ verdict: tutor.verdict, rating: tutor.rating, gradedBy: tutor.gradedBy }, { verdict: 'correct', rating: 'hard', gradedBy: 'llm' });
});

test('a word card right on attempt 2 is still Good', async () => {
  const r = await gradeAnswer({ item: chat, direction: 'prod', answer: 'chat', attempt: 2, llm: fakeLlm() });
  assert.deepEqual({ verdict: r.verdict, final: r.final, rating: r.rating }, { verdict: 'correct', final: true, rating: 'good' });
  const recog = await gradeAnswer({ item: chat, direction: 'recog', answer: 'cat', attempt: 2, llm: fakeLlm() });
  assert.equal(recog.rating, 'good');
});

test('a fix drill fed back unchanged is wrong by rule, without the tutor', async () => {
  const llm = fakeLlm({ reply: llmCorrect });
  const cases = [
    { fr: 'Nous mangeons une pizza.', prompt: 'Nous mangons une pizza.', note: '-ger verbs keep an e before -ons: nous mangeons.' },
    { fr: 'Je mangeais souvent chez ma tante.', prompt: 'Je mangais souvent chez ma tante.', note: 'Manger keeps an e before a: je mangeais.' },
  ];
  for (const fields of cases) {
    const item = { ...drill, ...fields, exerciseType: 'fix', instruction: 'Each sentence has one mistake. Write the corrected sentence.' };
    const first = await gradeAnswer({ item, direction: 'drill', answer: item.prompt, attempt: 1, llm });
    assert.deepEqual(
      { verdict: first.verdict, final: first.final, errorType: first.errorType, gradedBy: first.gradedBy, hint: first.hint },
      { verdict: 'wrong', final: false, errorType: 'other', gradedBy: 'rule', hint: item.note },
      item.prompt,
    );
    const second = await gradeAnswer({ item, direction: 'drill', answer: item.prompt, attempt: 2, llm });
    assert.deepEqual(
      { verdict: second.verdict, final: second.final, rating: second.rating, errorType: second.errorType, gradedBy: second.gradedBy },
      { verdict: 'wrong', final: true, rating: 'again', errorType: 'other', gradedBy: 'rule' },
      item.prompt,
    );
  }
  assert.equal(llm.calls + llm.healthCalls, 0);
});
