import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { getTestPool } from './helpers/db.js';
import {
  fillWordGenders, parseLexiqueGenders, posClass, saveWordGenders, singleWord, wordGender,
} from '../server/genders.js';
import { parseLexiqueForms, saveWordForms } from '../server/readings/lemmas.js';
import { genderLabel } from '../public/lib/gender.js';

const TSV = [
  'ortho\tlemme\tcgram\tgenre\tnombre\tfreqlivres\tfreqfilms2',
  'canapé\tcanapé\tNOM\tm\ts\t5\t5',
  // Lexique leaves maison blank; its plural says feminine.
  'maison\tmaison\tNOM\t\ts\t500\t400',
  'maisons\tmaison\tNOM\tf\tp\t100\t80',
  // No form of tour has a gender: it is not saved.
  'tour\ttour\tNOM\t\ts\t90\t90',
  'tours\ttour\tNOM\t\tp\t20\t20',
  // chéri is blank, its forms are both genders: either.
  'chéri\tchéri\tNOM\t\ts\t30\t60',
  'chérie\tchéri\tNOM\tf\ts\t40\t80',
  'chéris\tchéri\tNOM\tm\tp\t1\t1',
  // porte is a noun more often than a verb; ferme a verb more often than a noun.
  'porte\tporte\tNOM\tf\ts\t200\t100',
  'porte\tporter\tVER\t\t\t50\t50',
  'ferme\tferme\tNOM\tf\ts\t10\t10',
  'ferme\tfermer\tVER\t\t\t60\t60',
  'petite\tpetit\tADJ\tf\ts\t300\t200',
  'petite\tpetit\tNOM\tf\ts\t20\t20',
  'mange\tmanger\tVER\t\t\t20\t30',
  'oeuvre\toeuvre\tNOM\tf\ts\t40\t20',
  'fin\tfin\tNOM\t\ts\t200\t200',
  'fins\tfin\tNOM\t\tp\t10\t10',
].join('\n');

const sorted = (entries) => [...entries].sort((a, b) => (a.form + a.pos).localeCompare(b.form + b.pos));

test('parseLexiqueGenders: each noun and adjective form with its gender, from the form or else its other forms', () => {
  assert.deepEqual(sorted(parseLexiqueGenders(TSV)), sorted([
    { form: 'canapé', pos: 'noun', gender: 'm', top: true },
    { form: 'maison', pos: 'noun', gender: 'f', top: true },
    { form: 'maisons', pos: 'noun', gender: 'f', top: true },
    { form: 'chéri', pos: 'noun', gender: 'mf', top: true },
    { form: 'chérie', pos: 'noun', gender: 'f', top: true },
    { form: 'chéris', pos: 'noun', gender: 'm', top: true },
    { form: 'porte', pos: 'noun', gender: 'f', top: true },
    { form: 'ferme', pos: 'noun', gender: 'f', top: false },
    { form: 'petite', pos: 'adj', gender: 'f', top: true },
    { form: 'petite', pos: 'noun', gender: 'f', top: false },
    { form: 'œuvre', pos: 'noun', gender: 'f', top: true },
  ]));
});

test('singleWord: the one word of a selection, an elided article left out', () => {
  assert.equal(singleWord('chat'), 'chat');
  assert.equal(singleWord('  Maisons. '), 'Maisons');
  assert.equal(singleWord("l'eau"), 'eau');
  assert.equal(singleWord('aujourd’hui'), 'aujourd’hui');
  assert.equal(singleWord('le chat'), null);
  assert.equal(singleWord('?!'), null);
});

test('posClass: a tutor part of speech as noun, adj or other', () => {
  for (const pos of ['noun', 'Noun (feminine)', 'nom', 'common noun']) assert.equal(posClass(pos), 'noun', pos);
  for (const pos of ['adjective', 'adj.']) assert.equal(posClass(pos), 'adj', pos);
  for (const pos of ['verb', 'pronoun', 'proper noun', 'adverb']) assert.equal(posClass(pos), 'other', pos);
  assert.equal(posClass(null), null);
});

test('genderLabel', () => {
  assert.equal(genderLabel('f', 'noun'), 'Feminine noun');
  assert.equal(genderLabel('m', 'adj'), 'Masculine adjective');
  assert.equal(genderLabel('mf', 'noun'), 'Masculine or feminine noun');
  assert.equal(genderLabel('f', null), 'Feminine');
  assert.equal(genderLabel(null, 'noun'), null);
});

let pool;
let dir;

before(async () => {
  pool = await getTestPool();
  dir = await mkdtemp(path.join(tmpdir(), 'genders-'));
});

after(async () => {
  await pool.end();
  await rm(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  await pool.query('truncate word_genders, word_forms, lemma_freq, items restart identity cascade');
});

test('wordGender: Lexique, then the tutor\'s in context, then the course\'s noun (by form or base word)', async () => {
  await saveWordGenders(pool, parseLexiqueGenders(TSV));
  await saveWordForms(pool, parseLexiqueForms(TSV));
  await pool.query(`insert into items (kind, fr, en, cefr_level, source, pos, gender)
    values ('word', 'fin', '{"end"}', 'A1', 'curated', 'noun', 'f')`);

  assert.deepEqual(await wordGender(pool, 'Maison'), { gender: 'f', pos: 'noun' });
  assert.deepEqual(await wordGender(pool, 'oeuvre'), { gender: 'f', pos: 'noun' }, 'ligature as Lexique is saved');
  assert.deepEqual(await wordGender(pool, 'petite'), { gender: 'f', pos: 'adj' });
  assert.deepEqual(await wordGender(pool, 'petite', { pos: 'noun' }), { gender: 'f', pos: 'noun' });
  assert.equal(await wordGender(pool, 'ferme'), null, 'mostly a verb: no gender without the tutor');
  assert.deepEqual(await wordGender(pool, 'ferme', { pos: 'noun', gender: 'm' }), { gender: 'f', pos: 'noun' }, 'Lexique over the tutor');
  assert.equal(await wordGender(pool, 'porte', { pos: 'verb' }), null, 'the tutor says verb here');
  assert.equal(await wordGender(pool, 'mange'), null);

  assert.deepEqual(await wordGender(pool, 'fin'), { gender: 'f', pos: 'noun' }, 'the course fills a Lexique gap');
  assert.deepEqual(await wordGender(pool, 'fins'), { gender: 'f', pos: 'noun' }, '…through the base word');
  assert.deepEqual(await wordGender(pool, 'fin', { pos: 'noun', gender: 'm' }), { gender: 'm', pos: 'noun' },
    'the tutor in context over the course (élève is m in the course, f in "cette élève")');

  assert.equal(await wordGender(pool, 'tour'), null);
  assert.deepEqual(await wordGender(pool, 'tour', { pos: 'noun', gender: 'f' }), { gender: 'f', pos: 'noun' }, 'the tutor in context');
  assert.deepEqual(await wordGender(pool, 'chéri'), { gender: 'mf', pos: 'noun' });
  assert.deepEqual(await wordGender(pool, 'chéri', { pos: 'noun', gender: 'f' }), { gender: 'f', pos: 'noun' }, 'either: the tutor decides');
  assert.equal(await wordGender(pool, 'kasturba'), null);
});

test('fillWordGenders: fills an empty table from the Lexique file once; no file, nothing', async () => {
  const file = path.join(dir, 'Lexique383.tsv');
  assert.equal(await fillWordGenders(pool, file), 0, 'no file yet');
  await writeFile(file, TSV);
  assert.equal(await fillWordGenders(pool, file), 11);
  assert.equal(await fillWordGenders(pool, file), 0, 'already filled');
  const { rows: [{ n }] } = await pool.query('select count(*)::int as n from word_genders');
  assert.equal(n, 11);
});
