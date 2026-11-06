import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getTestPool } from './helpers/db.js';
import { fakeLlm } from './helpers/fake-llm.js';
import {
  assignLevel, attachExamples, downloadOnce, glossLemmas, importLexique, parseAudioIds, parseLexique, parseTatoebaPairs, readLines,
  restoreLigature,
} from '../server/importers.js';

const fixture = (name) => readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

// Replies with a gloss for every lemma listed in the request.
function glossingLlm(gloss = (lemma) => [`${lemma} (en)`]) {
  return fakeLlm({
    reply: (messages) => {
      const list = JSON.parse(messages.at(-1).content.match(/\[[\s\S]*\]/)[0]);
      return { glosses: list.map(({ lemma }) => ({ lemma, en: gloss(lemma) })) };
    },
  });
}

describe('parseLexique', () => {
  test('sums être across its rows, so it outranks chat', async () => {
    const entries = parseLexique(await fixture('lexique-sample.tsv'));
    const etre = entries.find((e) => e.lemma === 'être');
    const chat = entries.find((e) => e.lemma === 'chat');
    assert.equal(etre.freq, 110);
    assert.equal(chat.freq, 100);
    assert.ok(entries.indexOf(etre) < entries.indexOf(chat));
    assert.equal(entries[0], etre);
  });

  test('maps cgram to pos, takes the dominant noun gender and skips ONO, proper nouns, unmapped tags and elided forms', async () => {
    const entries = parseLexique(await fixture('lexique-sample.tsv'));
    assert.deepEqual(entries.map((e) => [e.lemma, e.pos, e.gender, e.freq]), [
      ['être', 'verb', null, 110],
      ['chat', 'noun', 'm', 100],
      ['livre', 'noun', 'm', 82],
      ['il', 'pron', null, 80],
      ['avec', 'prep', null, 30],
      ['mais', 'conj', null, 25],
      ['vite', 'adv', null, 20],
      ['souris', 'noun', null, 18],
      ['rouge', 'adj', null, 16],
      ['cœur', 'noun', 'm', 14],
      ['celui', 'pron', null, 9],
    ]);
  });
});

test('restoreLigature spells Lexique’s "oe" as œ where French does, and leaves real "oe" alone', () => {
  const words = ['coeur', 'oeil', 'soeur', 'boeuf', 'noeud', 'oeuvre', "chef-d'oeuvre", 'clin-d\'oeil', 'oesophage',
    'foetus', 'coelacanthe', 'coefficient', 'coexister', 'moelle', 'groenlandais', 'poète'];
  assert.deepEqual(words.map(restoreLigature), ['cœur', 'œil', 'sœur', 'bœuf', 'nœud', 'œuvre', "chef-d'œuvre",
    "clin-d'œil", 'œsophage', 'fœtus', 'cœlacanthe', 'coefficient', 'coexister', 'moelle', 'groenlandais', 'poète']);
});

test('assignLevel: rank ≤ 3000 is B1, ≤ 5000 is B2, beyond is skipped', () => {
  assert.equal(assignLevel(2000), 'B1');
  assert.equal(assignLevel(3000), 'B1');
  assert.equal(assignLevel(3001), 'B2');
  assert.equal(assignLevel(5000), 'B2');
  assert.equal(assignLevel(6000), null);
});

describe('parseTatoebaPairs', () => {
  let pairs;
  before(async () => {
    const audioIds = parseAudioIds(await fixture('tatoeba-audio.tsv'));
    assert.deepEqual([...audioIds], ['1', '3', '5', '9']);
    pairs = parseTatoebaPairs(
      await fixture('tatoeba-fra.tsv'), await fixture('tatoeba-eng.tsv'), await fixture('tatoeba-links.tsv'), audioIds,
    );
  });

  test('maps a French sentence to its English translation, with an audio URL only for ids that have audio', () => {
    assert.deepEqual(pairs.get('Le chat dort sur le lit.'), {
      en: 'The cat is sleeping on the bed.',
      audioUrl: 'https://audio.tatoeba.org/sentences/fra/1.mp3',
    });
    assert.deepEqual(pairs.get('Le chat noir dort dans la cuisine ce matin.'), {
      en: 'The black cat is sleeping in the kitchen this morning.',
      audioUrl: null,
    });
  });

  test('keeps audio-only sentences, drops sentences with neither, and skips links to missing English ids', () => {
    assert.deepEqual(pairs.get('Merci beaucoup.'), { en: null, audioUrl: 'https://audio.tatoeba.org/sentences/fra/5.mp3' });
    assert.equal(pairs.has('Je ne parle pas anglais.'), false);
    assert.equal(pairs.get('Je vais à l’école à pied.').en, 'I walk to school.');
  });
});

test('readLines streams a .bz2 export line by line, the same lines as the plain file', async () => {
  const lines = [];
  for await (const line of readLines(fileURLToPath(new URL('./fixtures/tatoeba-fra.tsv.bz2', import.meta.url)))) {
    lines.push(line);
  }
  assert.deepEqual(lines, (await fixture('tatoeba-fra.tsv')).trimEnd().split(/\r?\n/));
});

describe('with the test database', () => {
  let pool;
  before(async () => {
    pool = await getTestPool();
  });
  after(async () => {
    await pool?.end();
  });
  beforeEach(async () => {
    await pool.query('truncate items cascade');
  });

  async function insertItem(fields) {
    const item = { kind: 'word', en: ['x'], cefr_level: 'A1', pos: 'noun', gender: 'm', source: 'curated', ...fields };
    const { rows: [{ id }] } = await pool.query(
      `insert into items (kind, fr, en, cefr_level, pos, gender, source, example_fr, example_en, audio_url)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
      [item.kind, item.fr, item.en, item.cefr_level, item.pos, item.gender, item.source,
        item.example_fr ?? null, item.example_en ?? null, item.audio_url ?? null],
    );
    return id;
  }

  const row = async (id) => (await pool.query('select * from items where id = $1', [id])).rows[0];

  describe('attachExamples', () => {
    let pairs;
    before(async () => {
      pairs = parseTatoebaPairs(
        await fixture('tatoeba-fra.tsv'), await fixture('tatoeba-eng.tsv'), await fixture('tatoeba-links.tsv'),
        parseAudioIds(await fixture('tatoeba-audio.tsv')),
      );
    });

    test('picks the shorter of two candidate sentences (4–12 words, whole word) and keeps the word’s own audio empty', async () => {
      const id = await insertItem({ fr: 'chat' });
      const counts = await attachExamples(pool, pairs);
      const item = await row(id);
      assert.equal(item.example_fr, 'Le chat dort sur le lit.');
      assert.equal(item.example_en, 'The cat is sleeping on the bed.');
      assert.equal(item.example_audio_url, 'https://audio.tatoeba.org/sentences/fra/1.mp3');
      assert.equal(item.audio_url, null);
      assert.deepEqual(counts, { examples: 1, audio: 0, exampleAudio: 1 });
    });

    test('matches across elision and curly apostrophes', async () => {
      const id = await insertItem({ fr: 'école', gender: 'f' });
      await attachExamples(pool, pairs);
      assert.equal((await row(id)).example_fr, 'Je vais à l’école à pied.');
    });

    test('sets audio_url on items whose fr is a sentence with audio, and example audio on matching curated examples', async () => {
      const bonjour = await insertItem({ kind: 'phrase', fr: 'Bonjour !', pos: 'expr', gender: null });
      const merci = await insertItem({ kind: 'phrase', fr: 'Merci  beaucoup.', pos: 'expr', gender: null });
      const lit = await insertItem({
        fr: 'lit', example_fr: 'Le chat dort sur le lit.', example_en: 'The cat sleeps on the bed.',
      });
      const kept = await insertItem({ kind: 'phrase', fr: 'Bonjour !', pos: 'interj', gender: null, audio_url: '/mine.mp3' });
      const counts = await attachExamples(pool, pairs);

      assert.equal((await row(bonjour)).audio_url, 'https://audio.tatoeba.org/sentences/fra/3.mp3');
      assert.equal((await row(merci)).audio_url, 'https://audio.tatoeba.org/sentences/fra/5.mp3');
      const litRow = await row(lit);
      assert.equal(litRow.example_fr, 'Le chat dort sur le lit.');
      assert.equal(litRow.example_en, 'The cat sleeps on the bed.');
      assert.equal(litRow.example_audio_url, 'https://audio.tatoeba.org/sentences/fra/1.mp3');
      assert.equal((await row(kept)).audio_url, '/mine.mp3');
      assert.deepEqual(counts, { examples: 0, audio: 2, exampleAudio: 1 });
    });

    test('word audio matches ignoring case and outer punctuation, but only the whole sentence', async () => {
      const bientot = await insertItem({ kind: 'phrase', fr: 'à bientôt', pos: 'expr', gender: null });
      const part = await insertItem({ fr: 'bientôt', pos: 'adv', gender: null });
      const counts = await attachExamples(pool, pairs);
      assert.equal((await row(bientot)).audio_url, 'https://audio.tatoeba.org/sentences/fra/9.mp3');
      assert.equal((await row(part)).audio_url, null);
      assert.equal(counts.audio, 1);
    });

    test('a second run changes nothing', async () => {
      await insertItem({ fr: 'chat' });
      await attachExamples(pool, pairs);
      assert.deepEqual(await attachExamples(pool, pairs), { examples: 0, audio: 0, exampleAudio: 0 });
    });
  });

  describe('importLexique', () => {
    let entries;
    before(async () => {
      entries = parseLexique(await fixture('lexique-sample.tsv'));
    });

    test('inserts uncurated lemmas with en [] while the LLM is offline, skipping curated lemmas and genderless nouns', async () => {
      await insertItem({ fr: 'Chat' });
      const llm = fakeLlm({ healthy: false });
      const result = await importLexique(pool, entries, llm);
      assert.equal(llm.calls, 0);
      assert.deepEqual(result, {
        parsed: 11, candidates: 9, inserted: { B1: 9, B2: 0 }, updated: 0, removed: 0, toGloss: 9, glossed: 0, failedBatches: 0,
        offline: true,
      });
      const { rows } = await pool.query(
        `select fr, pos, gender, en, cefr_level, freq_rank, kind from items where source = 'lexique' order by freq_rank`,
      );
      assert.deepEqual(rows.map((r) => [r.fr, r.pos, r.gender, r.freq_rank]), [
        ['être', 'verb', null, 1],
        ['livre', 'noun', 'm', 3],
        ['il', 'pron', null, 4],
        ['avec', 'prep', null, 5],
        ['mais', 'conj', null, 6],
        ['vite', 'adv', null, 7],
        ['rouge', 'adj', null, 9],
        ['cœur', 'noun', 'm', 10],
        ['celui', 'pron', null, 11],
      ]);
      assert.ok(rows.every((r) => r.en.length === 0 && r.cefr_level === 'B1' && r.kind === 'word'));
    });

    test('a rerun with the LLM online fills the empty glosses, and a third run asks for nothing', async () => {
      await importLexique(pool, entries, fakeLlm({ healthy: false }));
      const llm = glossingLlm();
      const second = await importLexique(pool, entries, llm);
      assert.equal(llm.calls, 1);
      assert.equal(llm.log[0].method, 'chatJson');
      assert.deepEqual(second, {
        parsed: 11, candidates: 10, inserted: { B1: 0, B2: 0 }, updated: 10, removed: 0, toGloss: 10, glossed: 10,
        failedBatches: 0, offline: false,
      });
      const { rows } = await pool.query(`select fr, en from items where source = 'lexique' and fr = 'livre'`);
      assert.deepEqual(rows, [{ fr: 'livre', en: ['livre (en)'] }]);

      const third = glossingLlm(() => ['changed']);
      const result = await importLexique(pool, entries, third);
      assert.equal(third.calls, 0);
      assert.equal(result.glossed, 0);
      assert.deepEqual((await pool.query(`select en from items where fr = 'livre'`)).rows[0].en, ['livre (en)']);
    });

    test('a rerun removes imported items whose lemma has since been curated, unless they have cards', async () => {
      await importLexique(pool, entries, fakeLlm({ healthy: false }));
      await insertItem({ fr: 'livre', cefr_level: 'A2' });
      await insertItem({ fr: 'avec', pos: 'prep', gender: null, cefr_level: 'A2' });
      const { rows: [card] } = await pool.query(
        `insert into cards (item_id, direction) select id, 'recog' from items where source = 'lexique' and fr = 'avec'
         returning id`,
      );
      await pool.query(
        `insert into review_log (card_id, rating, answer_given, correct, graded_by) values ($1, 'good', 'with', true, 'rule')`,
        [card.id],
      );
      const result = await importLexique(pool, entries, fakeLlm({ healthy: false }));
      assert.equal(result.removed, 1);
      assert.equal(result.candidates, 8);
      const { rows } = await pool.query(
        `select fr, source from items where fr in ('livre', 'avec') order by source, fr`,
      );
      assert.deepEqual(rows, [
        { fr: 'avec', source: 'curated' }, { fr: 'livre', source: 'curated' }, { fr: 'avec', source: 'lexique' },
      ]);
      const { rows: log } = await pool.query('select card_id from review_log');
      assert.deepEqual(log, [{ card_id: card.id }]);
    });
  });
});

describe('glossLemmas', () => {
  const lemmas = Array.from({ length: 120 }, (_, i) => ({ lemma: `mot${i}`, pos: 'noun' }));

  test('asks in batches of 50 and maps each reply to its lemma', async () => {
    const llm = glossingLlm();
    const { glosses, offline } = await glossLemmas(llm, lemmas);
    assert.equal(llm.calls, 3);
    assert.equal(offline, false);
    assert.equal(glosses.size, 120);
    assert.deepEqual(glosses.get('mot119\tnoun'), ['mot119 (en)']);
    assert.deepEqual(llm.log[0].requiredKeys, ['glosses']);
  });

  // Batch 2 of 3 fails; the others gloss every lemma they are given.
  function failingSecondBatch(failure) {
    let n = 0;
    return fakeLlm({
      reply: (messages) => {
        if (++n === 2) return failure();
        const list = JSON.parse(messages.at(-1).content.match(/\[[\s\S]*\]/)[0]);
        return { glosses: list.map(({ lemma }) => ({ lemma, en: ['g'] })) };
      },
    });
  }

  test('skips a batch with a malformed reply and still glosses the batches after it', async () => {
    const llm = failingSecondBatch(() => 'Sorry, here are the glosses: glosses = [mot50 …');
    const { glosses, offline, failedBatches } = await glossLemmas(llm, lemmas);
    assert.equal(llm.calls, 3);
    assert.equal(failedBatches, 1);
    assert.equal(offline, false);
    assert.equal(glosses.size, 70);
    assert.ok(glosses.has('mot49\tnoun') && !glosses.has('mot50\tnoun') && glosses.has('mot100\tnoun'));
  });

  test('stops after a failed batch only when the LLM is then found offline', async () => {
    const llm = failingSecondBatch(() => { throw new Error('connection refused'); });
    let probes = 0;
    const { glosses, offline, failedBatches } = await glossLemmas(llm, lemmas, {
      checkOnline: async () => ++probes === 1,
    });
    assert.equal(probes, 2, 'probed before starting and after the failure');
    assert.equal(llm.calls, 2);
    assert.equal(failedBatches, 1);
    assert.equal(offline, true);
    assert.equal(glosses.size, 50);
  });
});

describe('downloadOnce', () => {
  let dir;
  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'importers-'));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test('downloads once, then reuses the file', async () => {
    let fetches = 0;
    const fetchImpl = async () => { fetches++; return new Response('a\tb\n'); };
    const first = await downloadOnce('https://example.test/x/data.tsv', dir, { fetchImpl });
    const second = await downloadOnce('https://example.test/x/data.tsv', dir, { fetchImpl });
    assert.deepEqual([first.downloaded, second.downloaded, fetches], [true, false, 1]);
    assert.equal(await readFile(first.file, 'utf8'), 'a\tb\n');
  });

  test('fails on a stalled download and leaves no file behind', async () => {
    const fetchImpl = async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('partial')); },
    }));
    await assert.rejects(
      downloadOnce('https://example.test/x/stalled.tsv', dir, { fetchImpl, stallMs: 50 }),
      /stalled/,
    );
    assert.deepEqual((await readdir(dir)).filter((f) => f.startsWith('stalled')), []);
  });

  test('fails when the server never answers within the timeout', async () => {
    const fetchImpl = () => new Promise(() => {});
    await assert.rejects(
      downloadOnce('https://example.test/x/silent.tsv', dir, { fetchImpl, timeoutMs: 50 }),
      /took longer than/,
    );
  });
});
