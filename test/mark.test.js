import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { hintFromNote, markItem } from '../server/exercises/mark.js';
import { LlmError } from '../server/llm.js';
import { loadSeed } from '../server/seed.js';
import { fakeLlm } from './helpers/fake-llm.js';

const REAL_SEED = fileURLToPath(new URL('../seed/', import.meta.url));

const fill = { prompt: 'Je ne mange ___ de viande.', answers: ['pas'], note: 'ne … pas goes around the verb.' };
const conjugate = { prompt: 'Il ___ une pomme. (manger)', answers: ['mange'], note: 'il mange: present tense, -e ending.' };
const negate = { prompt: "J'ai un chien.", answers: ["Je n'ai pas de chien."], note: 'un becomes de after a negation.' };
const choice = { prompt: "J'ai ___ chien. (un / de)", answers: ['un'], note: 'Affirmative: un.' };
const order = { prompt: 'pas / ne / je / travaille', answers: ['je ne travaille pas'], note: 'ne before the verb, pas after.' };
const translate = { prompt: "I don't work.", answers: ['Je ne travaille pas.'], note: 'ne … pas goes around the verb.' };

const mark = (type, item, answer, llm = fakeLlm(), instruction = 'Write the answer.') =>
  markItem({ type, instruction, item, answer, llm });
const untouched = (llm) => llm.calls + llm.healthCalls === 0;

test('a fill answer that matches is correct/good without the tutor', async () => {
  const llm = fakeLlm();
  const m = await mark('fill', fill, 'pas', llm);
  assert.deepEqual(m, { verdict: 'correct', rating: 'good', diff: null, errorType: null, errorSpan: null, gradedBy: 'rule' });
  assert.ok(untouched(llm));
});

test('a wrong accent is wrong/again with the accent highlighted', async () => {
  const llm = fakeLlm();
  const m = await mark('conjugate', conjugate, 'mangé', llm);
  assert.deepEqual(
    { verdict: m.verdict, rating: m.rating, errorType: m.errorType, gradedBy: m.gradedBy },
    { verdict: 'wrong', rating: 'again', errorType: 'accent', gradedBy: 'rule' },
  );
  assert.ok(Array.isArray(m.diff) && m.diff.some((s) => s.kind === 'wrong'));
  assert.ok(untouched(llm));
});

test('a fill with a wrong accent is wrong too', async () => {
  const m = await mark('fill', { ...fill, prompt: 'Il ___ une pomme.', answers: ['mange'] }, 'mangé');
  assert.deepEqual({ verdict: m.verdict, rating: m.rating, errorType: m.errorType }, { verdict: 'wrong', rating: 'again', errorType: 'accent' });
});

const voiture = { ...negate, answers: ["Je n'ai pas de voiture."] };
const spellingWrong = (m) => ({ verdict: m.verdict, rating: m.rating, errorType: m.errorType, gradedBy: m.gradedBy });
const SPELLING_WRONG = { verdict: 'wrong', rating: 'again', errorType: 'spelling', gradedBy: 'rule' };

test('a one-edit slip in the stem of a sentence word is correct/hard with the diff, without the tutor', async () => {
  const llm = fakeLlm();
  for (const type of ['transform', 'fix', 'translate']) {
    const m = await mark(type, voiture, "Je n'ai pas de voeture.", llm);
    assert.deepEqual(
      { verdict: m.verdict, rating: m.rating, errorType: m.errorType, gradedBy: m.gradedBy },
      { verdict: 'correct', rating: 'hard', errorType: 'spelling', gradedBy: 'rule' },
      type,
    );
    assert.ok(m.diff);
  }
  const inserted = await mark('transform', voiture, "Je n'ai pas de voitture.", llm);
  assert.equal(inserted.rating, 'hard');
  assert.ok(untouched(llm));
});

test('a one-edit slip in a word ending is wrong/again with the diff, without the tutor', async () => {
  const llm = fakeLlm({ reply: { correct: true } });
  const cases = [
    ['transform', negate, "Je n'ai pas de chiem."],
    ['transform', { ...negate, answers: ['Vous mangez.'] }, 'Vous manger.'],
    ['translate', { ...translate, answers: ['Tu parles français.'] }, 'Tu parle français.'],
    ['transform', { ...negate, answers: ['Il finit son travail.'] }, 'Il finis son travail.'],
  ];
  for (const [type, item, answer] of cases) {
    const m = await mark(type, item, answer, llm);
    assert.deepEqual(spellingWrong(m), SPELLING_WRONG, answer);
    assert.ok(m.diff, answer);
  }
  assert.ok(untouched(llm));
});

test('typo leniency measures letters only, on the accepted word', async () => {
  const llm = fakeLlm({ reply: { correct: true } });
  const lire = await mark('transform', { ...negate, answers: ['Je lis un livre.'] }, 'Je lis un lvre.', llm);
  assert.deepEqual({ verdict: lire.verdict, rating: lire.rating }, { verdict: 'correct', rating: 'hard' });
  const comma = await mark('transform', { ...negate, answers: ['Oui, la voiture, elle est rouge.'] }, 'Oui, la voeture, elle est rouge.', llm);
  assert.deepEqual({ verdict: comma.verdict, rating: comma.rating }, { verdict: 'correct', rating: 'hard' });
  const ending = await mark('transform', { ...negate, answers: ['Oui, nous parlons, puis nous mangeons.'] }, 'Oui, nous parlens, puis nous mangeons.', llm);
  assert.deepEqual(spellingWrong(ending), SPELLING_WRONG);
  assert.ok(untouched(llm));
});

test('a swapped elided clitic is never a forgiven typo', async () => {
  const llm = fakeLlm({ reply: { correct: true } });
  const cases = [
    [["Je ne bois pas d'eau."], "Je ne bois pas l'eau."],
    [["Je n'ai pas d'argent."], "Je n'ai pas l'argent."],
  ];
  for (const [answers, answer] of cases) {
    assert.deepEqual(spellingWrong(await mark('transform', { ...negate, answers }, answer, llm)), SPELLING_WRONG, answer);
  }
  assert.ok(untouched(llm));
});

test('an accent slip that looks like a typo once accents are stripped is wrong', async () => {
  const llm = fakeLlm({ reply: { correct: true } });
  const ate = { ...negate, answers: ["J'ai mangé."] };
  assert.deepEqual(spellingWrong(await mark('transform', ate, "J'ai manger.", llm)), SPELLING_WRONG);
  const plural = { ...negate, answers: ['Les étudiant arrivent.'] };
  assert.equal((await mark('transform', plural, 'Les etudiants arrivent.', llm)).verdict, 'wrong');
  const accent = await mark('transform', ate, "J'ai mange.", llm);
  assert.deepEqual({ verdict: accent.verdict, errorType: accent.errorType }, { verdict: 'wrong', errorType: 'accent' });
  assert.ok(untouched(llm));
});

test('a typo in a fill or conjugate answer is wrong/again, even in the stem', async () => {
  const llm = fakeLlm();
  for (const type of ['fill', 'conjugate']) {
    assert.deepEqual(spellingWrong(await mark(type, { ...conjugate, answers: ['manger'] }, 'mangez', llm)), SPELLING_WRONG, type);
    assert.deepEqual(spellingWrong(await mark(type, { ...conjugate, answers: ['parlons'] }, 'porlons', llm)), SPELLING_WRONG, type);
  }
  assert.ok(untouched(llm));
});

test('typographic input is accepted without the tutor', async () => {
  const llm = fakeLlm();
  const cases = [
    [negate, 'je n’ai pas de chien'],
    [negate, "Je n'ai pas de chien"],
    [{ ...negate, answers: ["Tu n'as pas de chien ?"] }, 'Tu n\'as pas de chien\u202F?'],
    [{ ...negate, answers: ["Tu n'as pas de chien ?"] }, 'Tu n\'as pas de chien\u00A0?'],
    [{ ...negate, answers: ['Il a un cœur.'] }, 'Il a un coeur'],
  ];
  for (const [item, answer] of cases) {
    const m = await mark('transform', item, answer, llm);
    assert.deepEqual({ verdict: m.verdict, rating: m.rating }, { verdict: 'correct', rating: 'good' }, answer);
  }
  assert.ok(untouched(llm));
});

test('choice counts only the right option, whatever its case', async () => {
  const llm = fakeLlm();
  const wrong = await mark('choice', choice, 'de', llm);
  assert.deepEqual({ verdict: wrong.verdict, rating: wrong.rating, gradedBy: wrong.gradedBy }, { verdict: 'wrong', rating: 'again', gradedBy: 'rule' });
  const right = await mark('choice', choice, 'Un', llm);
  assert.deepEqual({ verdict: right.verdict, rating: right.rating }, { verdict: 'correct', rating: 'good' });
  assert.ok(untouched(llm));
});

test('tapped answers get no accent or typo leniency', async () => {
  const llm = fakeLlm();
  const accent = await mark('choice', { ...choice, prompt: 'Il va ___ Paris. (a / à)', answers: ['à'] }, 'a', llm);
  assert.deepEqual({ verdict: accent.verdict, rating: accent.rating }, { verdict: 'wrong', rating: 'again' });
  const typo = await mark('order', { ...order, answers: ['je ne travaille jamais'] }, 'je ne travaile jamais', llm);
  assert.deepEqual({ verdict: typo.verdict, rating: typo.rating }, { verdict: 'wrong', rating: 'again' });
  assert.ok(untouched(llm));
});

test('order tiles in the wrong order are wrong without the tutor, even at 4 words', async () => {
  const llm = fakeLlm({ reply: { correct: true } });
  const m = await mark('order', order, 'je ne pas travaille', llm);
  assert.deepEqual({ verdict: m.verdict, rating: m.rating, gradedBy: m.gradedBy }, { verdict: 'wrong', rating: 'again', gradedBy: 'rule' });
  assert.ok(untouched(llm));
});

test('order tiles accept typographic input', async () => {
  const m = await mark('order', { ...order, answers: ["Je n'ai pas de chien."] }, 'je n’ai pas de chien');
  assert.equal(m.verdict, 'correct');
});

test('an unmatched sentence the tutor accepts is correct/good, graded by llm', async () => {
  const llm = fakeLlm({ reply: { correct: true } });
  const m = await mark('translate', translate, 'Je travaille pas.', llm);
  assert.deepEqual(m, { verdict: 'correct', rating: 'good', diff: null, errorType: null, errorSpan: null, gradedBy: 'llm' });
  assert.equal(llm.calls, 1);
});

test('an unmatched sentence the tutor rejects is wrong/again with its error', async () => {
  const llm = fakeLlm({ reply: { correct: false, error_type: 'word_order', error_span: 'pas ne' } });
  const m = await mark('translate', translate, 'Je pas ne travaille.', llm);
  assert.deepEqual(
    { verdict: m.verdict, rating: m.rating, errorType: m.errorType, errorSpan: m.errorSpan, gradedBy: m.gradedBy },
    { verdict: 'wrong', rating: 'again', errorType: 'word_order', errorSpan: 'pas ne', gradedBy: 'llm' },
  );
});

test('an unknown tutor error_type is other', async () => {
  const llm = fakeLlm({ reply: { correct: false, error_type: 'tense', error_span: 'travaillais' } });
  const m = await mark('translate', translate, 'Je ne travaillais pas.', llm);
  assert.equal(m.errorType, 'other');
});

test('an unhealthy tutor makes the item self, without calling it', async () => {
  const llm = fakeLlm({ healthy: false, reply: { correct: true } });
  const m = await mark('translate', translate, 'Je travaille pas.', llm);
  assert.deepEqual(
    { verdict: m.verdict, rating: m.rating, gradedBy: m.gradedBy, errorType: m.errorType },
    { verdict: 'self', rating: null, gradedBy: 'self', errorType: null },
  );
  assert.equal(llm.calls, 0);
});

test('a failing tutor makes the item self', async () => {
  const llm = fakeLlm({ reply: () => { throw new LlmError('LLM request timed out after 30000 ms'); } });
  const m = await mark('translate', translate, 'Je travaille pas.', llm);
  assert.deepEqual({ verdict: m.verdict, rating: m.rating, gradedBy: m.gradedBy }, { verdict: 'self', rating: null, gradedBy: 'self' });
});

test('a tutor reply without a boolean correct makes the item self', async () => {
  const m = await mark('translate', translate, 'Je travaille pas.', fakeLlm({ reply: { correct: 'yes' } }));
  assert.equal(m.verdict, 'self');
});

test('a non-tutor error still propagates', async () => {
  const llm = fakeLlm({ reply: () => { throw new TypeError('bug'); } });
  await assert.rejects(mark('translate', translate, 'Je travaille pas.', llm), TypeError);
});

test('the tutor gets the instruction, prompt, note, accepted answers and learner answer', async () => {
  const llm = fakeLlm({ reply: { correct: true } });
  const item = { ...translate, answers: ['Je ne travaille pas.', 'Moi, je ne travaille pas.'] };
  await mark('translate', item, 'Je travaille pas.', llm, 'Translate into French.');
  const [{ messages, requiredKeys, opts }] = llm.log;
  assert.equal(messages[0].role, 'system');
  assert.equal(
    messages[0].content,
    'You mark a beginner\'s French grammar exercise. Reply ONLY with JSON {"correct":bool,"error_span":string,"error_type":one of '
      + '[gender,agreement,conjugation,word_order,vocab,spelling,accent,other]}. correct is true only if the learner\'s answer is '
      + 'grammatical French that follows the instruction and the rule, and means the same as the accepted answers. Accents count.',
  );
  assert.deepEqual(JSON.parse(messages[1].content), {
    instruction: 'Translate into French.',
    prompt: "I don't work.",
    note: 'ne … pas goes around the verb.',
    accepted: ['Je ne travaille pas.', 'Moi, je ne travaille pas.'],
    learner_answer: 'Je travaille pas.',
  });
  assert.ok(requiredKeys.includes('correct'));
  assert.equal(opts.temperature, 0.2);
});

test('a short unmatched answer is wrong/again without the tutor', async () => {
  const llm = fakeLlm({ reply: { correct: true } });
  const m = await mark('transform', { ...negate, answers: ['Je mange.'] }, 'Tu manges.', llm);
  assert.deepEqual({ verdict: m.verdict, rating: m.rating, gradedBy: m.gradedBy }, { verdict: 'wrong', rating: 'again', gradedBy: 'rule' });
  assert.ok(m.diff);
  assert.ok(untouched(llm));
});

test('an empty answer is wrong/again without the tutor', async () => {
  const llm = fakeLlm({ reply: { correct: true } });
  for (const answer of ['', '   ', null, undefined]) {
    const m = await mark('translate', translate, answer, llm);
    assert.deepEqual({ verdict: m.verdict, rating: m.rating, gradedBy: m.gradedBy }, { verdict: 'wrong', rating: 'again', gradedBy: 'rule' }, String(answer));
  }
  assert.ok(untouched(llm));
});

test('hintFromNote masks the accepted answers in the note', () => {
  assert.equal(hintFromNote('With je, être is suis.', ['suis']), 'With je, être is ___.');
  assert.equal(hintFromNote('With il, elle and on, être is est.', ['est']), 'With il, elle and on, être is ___.');
  assert.equal(hintFromNote('Avoir with je is j’ai.', ["j'ai"]), 'Avoir with je is ___.');
});

test('hintFromNote masks every accepted answer, ignoring case and accents, on word boundaries only', () => {
  assert.equal(hintFromNote('Etre with vous: Êtes, or etes in speech.', ['êtes']), 'Etre with vous: ___, or ___ in speech.');
  assert.equal(hintFromNote('Use un or une: une pomme.', ['une', 'un']), 'Use ___ or ___: ___ pomme.');
  assert.equal(hintFromNote('Il reste à l’ouest.', ['est']), 'Il reste à l’ouest.');
  assert.equal(hintFromNote('A whole sentence: Je ne travaille pas!', ['Je ne travaille pas.']), 'A whole sentence: ___!');
});

test('hintFromNote gives null when the note is only the answer, or empty', () => {
  assert.equal(hintFromNote('suis.', ['suis']), null);
  assert.equal(hintFromNote('Nous mangeons !', ['Nous mangeons.']), null);
  assert.equal(hintFromNote('', ['suis']), null);
  assert.equal(hintFromNote(null, ['suis']), null);
});

const fixItem = (prompt, answers) => ({ prompt, answers, note: 'The rule.' });
const FIX_UNCHANGED = { verdict: 'wrong', rating: 'again', errorType: 'other', gradedBy: 'rule' };
const fixVerdict = (m) => ({ verdict: m.verdict, rating: m.rating, errorType: m.errorType, gradedBy: m.gradedBy });

test('a fix prompt fed back unchanged is wrong by rule, without the tutor', async () => {
  const llm = fakeLlm({ reply: { correct: true } });
  const pizza = fixItem('Nous mangons une pizza.', ['Nous mangeons une pizza.']);
  const tante = fixItem('Je mangais souvent chez ma tante.', ['Je mangeais souvent chez ma tante.']);
  const cases = [[pizza, 'Nous mangons une pizza.'], [pizza, 'nous mangons une pizza'], [tante, 'Je mangais souvent chez ma tante.']];
  for (const [item, answer] of cases) {
    assert.deepEqual(fixVerdict(await mark('fix', item, answer, llm)), FIX_UNCHANGED, answer);
  }
  assert.ok(untouched(llm));
});

test('every real fix prompt fed back unchanged is wrong, with no tutor call', async () => {
  const seed = await loadSeed(REAL_SEED);
  const llm = fakeLlm({ reply: { correct: true } });
  let count = 0;
  for (const lesson of seed.lessons) {
    for (const exercise of lesson.exercises.filter((e) => e.type === 'fix')) {
      for (const item of exercise.items) {
        const m = await markItem({
          type: 'fix', instruction: exercise.instruction,
          item: { prompt: item.prompt, answers: item.answer, note: item.note }, answer: item.prompt, llm,
        });
        assert.deepEqual(fixVerdict(m), FIX_UNCHANGED, `${lesson.slug}: ${item.prompt}`);
        count++;
      }
    }
  }
  assert.ok(count > 100, `only ${count} fix items`);
  assert.equal(llm.calls, 0);
});

test('a corrected fix item is still correct, and the unchanged rule is only for fix', async () => {
  const llm = fakeLlm();
  const pizza = fixItem('Nous mangons une pizza.', ['Nous mangeons une pizza.']);
  assert.equal((await mark('fix', pizza, 'Nous mangeons une pizza.', llm)).verdict, 'correct');
  const typo = await mark('transform', pizza, 'Nous mangons une pizza.', llm);
  assert.notEqual(typo.errorType, 'other');
});
