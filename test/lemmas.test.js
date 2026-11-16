import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getTestPool } from './helpers/db.js';
import {
  loadLemmatizer, makeLemmatizer, parseLexiqueForms, resetLemmatizer, saveWordForms, sentencesOf, textLemmas,
} from '../server/readings/lemmas.js';

const TSV = [
  'ortho\tlemme\tcgram\tfreqlivres\tfreqfilms2',
  'est\têtre\tAUX\t300\t200',
  'est\test\tNOM\t1\t1',
  'allons\taller\tVER\t40\t60',
  'pommes\tpomme\tNOM\t5\t3',
  'coeur\tcoeur\tNOM\t80\t70',
  'mange\tmanger\tVER\t20\t30',
  'dit\tdire\tVER\t400\t100',
  'il\til\tPRO:per\t9000\t8000',
].join('\n');

const lz = makeLemmatizer(parseLexiqueForms(TSV));

test('parseLexiqueForms keeps the most frequent lemma of an ambiguous form', () => {
  const { forms, freq } = parseLexiqueForms(TSV);
  assert.equal(forms.get('est'), 'être');
  assert.equal(forms.get('cœur'), 'cœur'); // restoreLigature on both columns
  assert.ok(freq.get('être') > freq.get('est'));
});

test('lemmaOf handles elisions, capitals and curly apostrophes', () => {
  assert.equal(lz.lemmaOf('l’'), 'le');
  assert.equal(lz.lemmaOf("J'"), 'je');
  assert.equal(lz.lemmaOf('Allons'), 'aller');
  assert.equal(lz.lemmaOf('inconnu'), 'inconnu');
});

test('lemmaOf finds Lexique’s œ spelling of a word written with oe', () => {
  assert.equal(lz.lemmaOf('coeur'), 'cœur');
  assert.equal(lz.lemmaOf('Soeur'), 'sœur');
  assert.equal(lz.lemmaOf('coefficient'), 'coefficient');
  assert.deepEqual(textLemmas('Ma soeur a bon coeur.', lz), ['ma', 'sœur', 'a', 'bon', 'cœur']);
});

test('freqOf is the lemma frequency, 0 when Lexique lacks it', () => {
  assert.equal(lz.freqOf('manger'), 50);
  assert.equal(lz.freqOf('inconnu'), 0);
});

test('topLemmas is the n most frequent lemmas', () => {
  assert.deepEqual([...lz.topLemmas(3)].sort(), ['dire', 'il', 'être']);
  assert.equal(lz.topLemmas(3), lz.topLemmas(3), 'kept per n');
  assert.equal(lz.topLemmas(100).size, 8);
});

test('textLemmas marks names mid-sentence and numbers with empty strings', () => {
  assert.deepEqual(textLemmas('Hier, Kofi mange 3 pommes.', lz), ['hier', '', 'manger', '', 'pomme']);
  assert.deepEqual(textLemmas('Kofi mange.', lz, { names: ['Kofi'] }), ['', 'manger']);
});

test('textLemmas treats STOP_LIST words as names, even at a sentence start', () => {
  assert.deepEqual(textLemmas('Paris mange. Il dit.', lz), ['', 'manger', 'il', 'dire']);
});

test('textLemmas treats a STOP_LIST word as a name only when it is capitalised', () => {
  const marry = makeLemmatizer({ forms: new Map([['marie', 'marier']]), freq: new Map() });
  assert.deepEqual(textLemmas('Il se marie.', marry), ['il', 'se', 'marier']);
  assert.deepEqual(textLemmas('Marie se marie.', marry), ['', 'se', 'marier']);
});

test('textLemmas reads guillemets and narrow spaces', () => {
  assert.deepEqual(textLemmas('« Bonjour\u202f! » dit-il.', lz), ['bonjour', 'dire', 'il']);
});

test('sentencesOf numbers the sentences and gives where each starts in the text', () => {
  const text = '« Salut ! » dit-il. Il mange.  Fin';
  const sentences = sentencesOf(text);
  assert.deepEqual(sentences.map((s) => s.text), ['« Salut ! » dit-il.', 'Il mange.', 'Fin']);
  for (const s of sentences) assert.equal(text.slice(s.start, s.start + s.text.length), s.text);
});

test('saveWordForms and loadLemmatizer round-trip through the database', async () => {
  const pool = await getTestPool();
  try {
    assert.deepEqual(await saveWordForms(pool, parseLexiqueForms(TSV)), { forms: 7, lemmas: 8 });
    resetLemmatizer();
    const loaded = await loadLemmatizer(pool);
    assert.equal(loaded.lemmaOf('allons'), 'aller');
    assert.ok(loaded.freqOf('être') > 0);
    assert.equal(await loadLemmatizer(pool), loaded, 'cached per pool');

    assert.deepEqual(await saveWordForms(pool, parseLexiqueForms(TSV)), { forms: 7, lemmas: 8 }, 'a rerun replaces the rows');
    resetLemmatizer();
    assert.notEqual(await loadLemmatizer(pool), loaded);

    // The server may start before npm run import:readings; an empty word list is not kept.
    await pool.query('truncate word_forms, lemma_freq');
    resetLemmatizer();
    assert.notEqual((await loadLemmatizer(pool)).lemmaOf('allons'), 'aller');
    await saveWordForms(pool, parseLexiqueForms(TSV));
    assert.equal((await loadLemmatizer(pool)).lemmaOf('allons'), 'aller', 'read again once imported');
  } finally {
    resetLemmatizer();
    await pool.end();
  }
});
