import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { LlmOfflineError, MAX_TEXT } from '../chat.js';
import { DEFAULTS } from '../config.js';
import { singleWord, wordGender } from '../genders.js';
import { segment, wordKey } from '../known-words.js';
import { currentLevel, nextLevel } from '../levels.js';
import {
  BANDS, bandIndex, bandOf, coverage, loadKnown, questionLangs, usefulness,
} from '../readings/coverage.js';
import { loadLemmatizer, sentencesOf, textLemmas } from '../readings/lemmas.js';
import {
  adaptText, generateQuestions, lookupMeaning, nextGenre, targetWords, translateSentence, writeStory,
} from '../readings/tutor.js';
import { TutorReplyError } from '../readings/validate.js';
import { withTransaction } from '../session.js';
import { getSettings } from '../settings.js';
import { findCourseItem, idParam } from './reading.js';

const WORDS_PER_MINUTE = 100;
const MAX_SELECTION_WORDS = 25;
const MAX_INT = 2 ** 31 - 1;
const SCORE_FIELDS = ['correctEn', 'totalEn', 'correctFr', 'totalFr'];

// An adaptation is grouped with its original's source.
const groupSource = (r) => (r.adapted_from !== null ? r.original_source : r.source);

// Which readings each source filter shows.
const SOURCE_GROUPS = {
  all: () => true,
  stories: (r) => ['storybooks', 'storyweaver', 'curated'].includes(groupSource(r)),
  articles: (r) => groupSource(r) === 'vikidia',
  classics: (r) => groupSource(r) === 'wikisource',
  tutor: (r) => r.source === 'llm' && r.adapted_from === null,
};

const BAND_ERROR = `band must be one of ${BANDS.map((b) => b.id).join(', ')}`;
const SOURCE_ERROR = `source must be one of ${Object.keys(SOURCE_GROUPS).join(', ')}`;
const INDEX_ERROR = 'sentenceIndex must be a non-negative integer';
const QUESTION_ID_ERROR = 'questionId must be a positive integer';
const SOURCE_ONE_ERROR = 'give exactly one of sentenceIndex and questionId';
const TEXT_ERROR = `text must be a non-empty string of at most ${MAX_TEXT} characters`;
const SCORE_ERROR = `${SCORE_FIELDS.join(', ')} must be non-negative integers`;
const CORRECT_ERROR = 'correctEn and correctFr must not exceed totalEn and totalFr';
const RECAP_RESULTS = ['knew', 'didnt'];
const MAX_GLOSSES = 3;
const MAX_TOPIC = 80;
const TOPIC_ERROR = `topic must be a string of at most ${MAX_TOPIC} characters`;
const MAX_REPLACED = 15;
const MAX_ADAPTED_WORDS = 400;
const OPENING_SUFFIX = ' (début)';
const NOT_IMPORTED = 'Run npm run import:readings first: the word list it downloads is needed to check difficulty.';

// The word list comes from npm run import:readings; without it every text would count as unknown.
const wordListImported = async (db) => (await db.query('select exists (select 1 from word_forms) as imported')).rows[0].imported;

const isBand = (band) => typeof band === 'string' && bandIndex(band) !== -1;

// The reading's sentences as the reader groups them (index = sentence index), with where each starts.
export function readingSentences(row) {
  return sentencesOf(row.body_fr);
}

const oneSpace = (text) => text.replace(/[\s\u00a0\u202f]+/g, ' ');
// The form a selection is matched on: case, apostrophes and kinds of space don't matter.
const matchKey = (text) => oneSpace(wordKey(text));

// The sentences `text` spans, joined with a space, when it starts in sentence `index`; else null.
// A selection of at most MAX_SELECTION_WORDS words spans at most that many sentences.
function selectedSentences(sentences, index, text) {
  const wanted = matchKey(text);
  const firstLength = matchKey(sentences[index].text).length;
  for (let end = index + 1; end <= sentences.length && end - index <= MAX_SELECTION_WORDS; end++) {
    const joined = sentences.slice(index, end).map((s) => s.text).join(' ');
    const at = matchKey(joined).indexOf(wanted);
    if (at !== -1) return at < firstLength ? joined : null;
  }
  return null;
}

async function courseMeanings(pool, text) {
  const item = await findCourseItem(pool, wordKey(text));
  return item?.en?.length ? item.en : null;
}

// gender, genderPos: a single word's, from wordGender (the tutor's gender is only its last resort).
async function lookupDto(pool, row, meanings) {
  const word = singleWord(row.text);
  const gender = word ? await wordGender(pool, word, { pos: row.pos, gender: row.gender }) : null;
  return {
    id: row.id, text: row.text, lemma: row.lemma, meaningEn: row.meaning_en, noteEn: row.note_en, pos: row.pos,
    gender: gender?.gender ?? null, genderPos: gender?.pos ?? null, dictionary: row.dictionary_en,
    courseMeanings: meanings, offline: row.meaning_en === null,
  };
}

// The tutor's answer, or null when it is offline.
async function unlessOffline(ask) {
  try {
    return await ask();
  } catch (err) {
    if (err instanceof LlmOfflineError) return null;
    throw err;
  }
}

const isSentenceIndex = (value) => Number.isInteger(value) && value >= 0;
const isCount = (value) => Number.isInteger(value) && value >= 0 && value <= MAX_INT;
const isId = (value) => isCount(value) && value > 0;

// One word, possibly with an inner apostrophe or hyphen (aujourd'hui, porte-monnaie).
const SINGLE_WORD = /^[\p{L}\p{M}\p{N}]+(?:['’ʼ-][\p{L}\p{M}\p{N}]+)*$/u;

// The fr a look-up adds: the tutor's base word when it is a single word, else the form met.
function recapTarget(row) {
  const lemma = row.lemma?.trim();
  return wordKey(lemma && SINGLE_WORD.test(lemma) ? lemma : row.text);
}

// The in-context meaning, then the dictionary ones, without repeats; none without a meaning.
function recapGlosses(row) {
  if (!row.meaning_en?.trim()) return [];
  const glosses = new Map();
  for (const gloss of [row.meaning_en, ...row.dictionary_en].map((g) => g.trim())) {
    if (gloss && !glosses.has(gloss.toLowerCase())) glosses.set(gloss.toLowerCase(), gloss);
  }
  return [...glosses.values()].slice(0, MAX_GLOSSES);
}

// A look-up in a French question is saved at a negative sentence_index: -(position + 1).
const questionIndex = (position) => -(position + 1);

// The English of a look-up's sentence_fr: the question's English for a look-up in a question, else
// the saved English of the sentences it covers, when every one of them has it.
async function lookupExampleEn(db, reading, row) {
  if (row.sentence_index >= 0) return lookupSentenceEn(reading, row);
  const { rows: [question] } = await db.query(
    'select question_en from reading_questions where reading_id = $1 and position = $2',
    [reading.id, -row.sentence_index - 1],
  );
  return question?.question_en ?? null;
}

function lookupSentenceEn(reading, row) {
  const parts = [];
  for (let i = row.sentence_index; i < reading.sentences.length && i - row.sentence_index < MAX_SELECTION_WORDS; i++) {
    const en = reading.sentences_en?.[String(i)];
    if (typeof en !== 'string' || !en.trim()) return null;
    parts.push(en);
    const fr = reading.sentences.slice(row.sentence_index, i + 1).map((s) => s.text).join(' ');
    if (fr === row.sentence_fr) return parts.join(' ');
  }
  return null;
}

// The targets (lower-case fr) that are a non-drill item with cards.
async function cardedTargets(db, targets) {
  const { rows } = await db.query(
    `select distinct lower(i.fr) as fr from items i
      where lower(i.fr) = any($1::text[]) and i.kind <> 'grammar_drill'
        and exists (select 1 from cards c where c.item_id = i.id)`,
    [targets],
  );
  return new Set(rows.map((r) => r.fr));
}

function recapDto(row, alreadyCarded) {
  const added = row.added_item_id !== null;
  return {
    id: row.id, text: row.text, sentenceFr: row.sentence_fr, meaningEn: row.meaning_en, noteEn: row.note_en,
    lemma: row.lemma, recapResult: row.recap_result, added, alreadyCarded,
    preselected: row.recap_result !== 'knew' && !added && !alreadyCarded,
  };
}

const ITEM_INSERT = `
  insert into items (kind, fr, en, cefr_level, source, example_fr, example_en, tags, queued_at)
  values ($1, $2, $3, $4, 'user', $5, $6, $7, now())
  on conflict do nothing
  returning *`;

// An example English is only filled beside the example it translates; en only when the item has none.
const ITEM_QUEUE = `
  update items set queued_at = coalesce(queued_at, now()), example_fr = coalesce(example_fr, $2),
                   example_en = case when example_fr is null then coalesce(example_en, $3) else example_en end,
                   en = case when cardinality(en) = 0 then $4 else en end
   where id = $1
   returning cardinality(en) = 0 as unglossed`;

// An existing item: reported when it has cards, else moved to the front of the new words. One without
// a meaning takes the look-up's, as it cannot become a card without one.
async function queueItem(client, item, reading, row) {
  const { rows: [{ carded }] } = await client.query(
    'select exists (select 1 from cards where item_id = $1) as carded', [item.id],
  );
  if (carded) return { item, result: 'alreadyCarded' };
  const { rows: [{ unglossed }] } = await client.query(ITEM_QUEUE, [
    item.id, row.sentence_fr, await lookupExampleEn(client, reading, row), recapGlosses(row),
  ]);
  return { item, result: 'queued', withoutMeaning: unglossed };
}

async function addLookupItem(client, reading, row) {
  const fr = recapTarget(row);
  const existing = await findCourseItem(client, fr);
  if (existing) return queueItem(client, existing, reading, row);
  const en = recapGlosses(row);
  const tags = fr === wordKey(row.text) ? ['reading'] : ['reading', `met as ${row.text}`];
  const { rows: [created] } = await client.query(ITEM_INSERT, [
    /\s/.test(fr) ? 'phrase' : 'word', fr, en, reading.cefr_level, row.sentence_fr,
    await lookupExampleEn(client, reading, row), tags,
  ]);
  if (created) return { item: created, result: 'added', withoutMeaning: en.length === 0 };
  // Another recap inserted it since the look-up above.
  return queueItem(client, await findCourseItem(client, fr), reading, row);
}

// Adds or queues the look-ups `ids` of `reading`; null when one is not this reading's. The rows are
// locked, so a second request for the same look-ups waits and then skips the ones this one added.
async function addLookups(client, reading, ids) {
  const { rows } = await client.query(
    'select * from reading_lookups where reading_id = $1 and id = any($2::int[]) order by id for update',
    [reading.id, ids],
  );
  if (rows.length !== ids.length) return null;
  const counts = { added: 0, queued: 0, withoutMeaning: 0, alreadyCarded: 0 };
  const counted = new Set();
  for (const row of rows) {
    if (row.added_item_id !== null) continue;
    const { item, result, withoutMeaning } = await addLookupItem(client, reading, row);
    if (result !== 'alreadyCarded') {
      await client.query('update reading_lookups set added_item_id = $2 where id = $1', [row.id, item.id]);
    }
    // Two look-ups of one word (irai, allons) count once.
    if (counted.has(item.id)) continue;
    counted.add(item.id);
    counts[result]++;
    if (withoutMeaning) counts.withoutMeaning++;
  }
  return counts;
}

const LOOKUP_UPSERT = `
  insert into reading_lookups (reading_id, sentence_index, sentence_fr, text, lemma, meaning_en, note_en, pos, gender,
                               dictionary_en)
  values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
  on conflict (reading_id, sentence_index, text) do update set sentence_fr = excluded.sentence_fr`;
const LOOKUP_MEANING = `, lemma = excluded.lemma, meaning_en = excluded.meaning_en, note_en = excluded.note_en,
  pos = excluded.pos, gender = excluded.gender, dictionary_en = excluded.dictionary_en`;

const QUESTION_INSERT = `
  insert into reading_questions (reading_id, position, question_en, options_en, question_fr, options_fr, answer,
                                 evidence_sentence)
  values ($1, $2, $3, $4, $5, $6, $7, $8)
  on conflict (reading_id, position) do nothing`;

const ATTEMPT_INSERT = `
  with reading as (
    update readings set read_at = coalesce(read_at, now()) where id = $1 returning id, read_at
  )
  insert into reading_attempts (reading_id, band, correct_en, total_en, correct_fr, total_fr)
  select id, $2, $3, $4, $5, $6 from reading
  returning id, (select read_at from reading) as read_at`;

// Concurrent first requests may each generate a set; the first to lock the reading saves its set and
// the others keep it, so a reading never mixes questions from two replies.
async function saveQuestions(pool, readingId, questions) {
  await withTransaction(pool, async (client) => {
    const { rowCount } = await client.query('select 1 from readings where id = $1 for update', [readingId]);
    if (rowCount === 0) return;
    const { rows: [{ saved }] } = await client.query(
      'select exists (select 1 from reading_questions where reading_id = $1) as saved', [readingId],
    );
    if (saved) return;
    for (const [position, q] of questions.entries()) {
      await client.query(QUESTION_INSERT, [
        readingId, position, q.questionEn, q.optionsEn, q.questionFr, q.optionsFr, q.answer, q.evidenceSentence,
      ]);
    }
  });
}

// A saved question in `lang`; a French one carries its English too.
function questionDto(row, lang) {
  const text = lang === 'fr'
    ? { question: row.question_fr, options: row.options_fr, questionEn: row.question_en, optionsEn: row.options_en }
    : { question: row.question_en, options: row.options_en };
  return { id: row.id, position: row.position, lang, ...text, answer: row.answer, evidenceSentence: row.evidence_sentence };
}

function libraryRow(r, cov, band) {
  const words = r.word_count ?? r.lemmas.length;
  return {
    id: r.id, title: r.title, source: r.source, sourceLevel: r.source_level, words,
    minutes: Math.max(1, Math.ceil(words / WORDS_PER_MINUTE)), pct: cov.pct, band, newWords: cov.unknown.size,
    read: r.read_at !== null, hasAudio: Boolean(r.audio_url), adaptedFrom: r.adapted_from,
  };
}

// The band with texts closest to `band`; a tie goes to the easier one.
function nearestBand(counts, band) {
  const at = bandIndex(band);
  let best = null;
  BANDS.forEach(({ id }, i) => {
    const count = counts.get(id);
    if (count > 0 && (best === null || Math.abs(i - at) < best.distance)) best = { distance: Math.abs(i - at), band: id, count };
  });
  return best && { band: best.band, count: best.count };
}

// A tutor text's coverage, the band it landed in and how many bands that is from `band`.
function landed(text, { band, lz, known }) {
  const lemmas = textLemmas(text.bodyFr, lz);
  const cov = coverage(lemmas, known);
  const landedBand = bandOf(cov.pct);
  return { ...text, lemmas, cov, landedBand, distance: Math.abs(bandIndex(landedBand) - bandIndex(band)) };
}

// What the retry is told: the most frequent unknown words to replace, or the target words to add.
function bandFeedback(attempt, band, targets) {
  if (bandIndex(attempt.landedBand) > bandIndex(band)) {
    const words = [...attempt.cov.unknown].sort((a, b) => b[1] - a[1]).slice(0, MAX_REPLACED).map(([lemma]) => lemma);
    return `Replace these words: ${words.join(', ')}`;
  }
  return `Use more new words, including: ${targets.map((t) => t.fr).join(', ')}`;
}

// `write(feedback?)` once, and once more with feedback when it lands outside `context.band`. The
// attempt closer to the band is kept (the first on a tie, or when the second fails).
async function writeInBand(write, context) {
  const first = landed(await write(), context);
  if (first.distance === 0) return first;
  let second;
  try {
    second = landed(await write(bandFeedback(first, context.band, context.targets)), context);
  } catch (err) {
    if (err instanceof TutorReplyError || err instanceof LlmOfflineError) return first;
    throw err;
  }
  return second.distance < first.distance ? second : first;
}

// The learner's level for easy to stretch texts, the next CEFR level for hard and deep end ones.
async function levelFor(db, band) {
  const level = await currentLevel(db);
  return bandIndex(band) >= bandIndex('hard') ? nextLevel(level) ?? level : level;
}

const READING_INSERT = `
  insert into readings (source, source_id, cefr_level, title, body_fr, credits, licence, licence_url, source_url,
                        adapted_from, target_band, genre, lemmas, word_count, sentences_en)
  values ('llm', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
  returning id`;

// `fields`: credits, licence, licenceUrl, sourceUrl, adaptedFrom, targetBand, genre.
async function saveTutorText(db, attempt, fields) {
  const sentencesEn = Object.fromEntries((attempt.sentencesEn ?? []).map((en, i) => [String(i), en]));
  const { rows: [row] } = await db.query(READING_INSERT, [
    `llm-${randomUUID()}`, await levelFor(db, attempt.landedBand), attempt.title, attempt.bodyFr, fields.credits,
    fields.licence, fields.licenceUrl, fields.sourceUrl, fields.adaptedFrom, fields.targetBand, fields.genre,
    attempt.lemmas, attempt.lemmas.length, sentencesEn,
  ]);
  return row.id;
}

function tutorTextDto(id, title, band, cov) {
  return { id, title, band, landedBand: bandOf(cov.pct), pct: cov.pct };
}

const wordCount = (text) => segment(text).filter((run) => run.isWord).length;
const BLANK_LINE = /\n[^\S\n]*\n/;

// The end (offset in `text`) of the last paragraph that ends at or before word `max`; null if none.
function paragraphEnd(text, max) {
  let at = 0;
  let words = 0;
  let end = null;
  for (const run of segment(text)) {
    if (run.isWord && ++words > max) break;
    const blank = run.isWord || words === 0 ? null : BLANK_LINE.exec(run.text);
    if (blank) end = at + blank.index;
    at += run.text.length;
  }
  return end;
}

// The end of the last sentence that ends at or before word `max`; null if the first is longer.
function sentenceEnd(text, max) {
  let words = 0;
  let end = null;
  for (const sentence of sentencesOf(text)) {
    words += wordCount(sentence.text);
    if (words > max) break;
    end = sentence.start + sentence.text.length;
  }
  return end;
}

// The end of word `max`.
function wordEnd(text, max) {
  let at = 0;
  let words = 0;
  for (const run of segment(text)) {
    at += run.text.length;
    if (run.isWord && ++words === max) break;
  }
  return at;
}

// What an adaptation covers: the whole text up to MAX_ADAPTED_WORDS words, else its opening, cut at
// the last paragraph end, else sentence end, at or before that word, else at that word.
function adaptedOpening(text) {
  if (wordCount(text) <= MAX_ADAPTED_WORDS) return { bodyFr: text, cut: false };
  const end = paragraphEnd(text, MAX_ADAPTED_WORDS) ?? sentenceEnd(text, MAX_ADAPTED_WORDS)
    ?? wordEnd(text, MAX_ADAPTED_WORDS);
  return { bodyFr: text.slice(0, end).trimEnd(), cut: true };
}

// The tutor's text; null once a 503 is sent because it is offline.
async function orOffline(res, write) {
  try {
    return await write();
  } catch (err) {
    if (!(err instanceof LlmOfflineError)) throw err;
    res.status(503).json({ error: err.message });
    return null;
  }
}

export function libraryRoutes({ pool, llm, config }) {
  const router = Router();
  const timeoutMs = config?.llm?.generationTimeoutMs ?? DEFAULTS.llmGenerationTimeoutMs;
  router.param('id', idParam);

  const findReading = async (id) => (await pool.query(
    'select id, title, cefr_level, body_fr, sentences_en from readings where id = $1', [id],
  )).rows[0];
  const savedQuestions = async (id) => (await pool.query(
    'select * from reading_questions where reading_id = $1 order by position', [id],
  )).rows;
  const bandOrSaved = async (query) => query.band ?? (await getSettings(pool)).reading_band;

  router.get('/library', async (req, res) => {
    const band = await bandOrSaved(req.query);
    const source = req.query.source ?? 'all';
    if (!isBand(band)) return res.status(400).json({ error: BAND_ERROR });
    if (typeof source !== 'string' || !Object.hasOwn(SOURCE_GROUPS, source)) {
      return res.status(400).json({ error: SOURCE_ERROR });
    }

    const lz = await loadLemmatizer(pool);
    const known = await loadKnown(pool, lz);
    const { rows } = await pool.query(
      `select r.id, r.title, r.source, r.source_level, r.word_count, r.read_at, r.audio_url, r.adapted_from, r.lemmas,
              o.source as original_source
         from readings r left join readings o on o.id = r.adapted_from
        where r.lemmas is not null`,
    );

    const counts = new Map();
    const listed = [];
    for (const r of rows) {
      if (!SOURCE_GROUPS[source](r)) continue;
      const cov = coverage(r.lemmas, known);
      const rowBand = bandOf(cov.pct);
      counts.set(rowBand, (counts.get(rowBand) ?? 0) + 1);
      if (rowBand === band) listed.push({ row: libraryRow(r, cov, rowBand), score: usefulness(cov.unknown, lz) });
    }
    listed.sort((a, b) => b.score - a.score || Number(a.row.read) - Number(b.row.read)
      || a.row.words - b.row.words || a.row.id - b.row.id);

    res.json({
      band, readings: listed.map((x) => x.row), nearest: listed.length ? null : nearestBand(counts, band),
      imported: await wordListImported(pool),
    });
  });

  // Saved even when the tutor is offline; its meaning is filled on a later tap. `sentenceIndex` looks up
  // text in the reading; `questionId` in a French question (its text and options), saved at -(position + 1).
  router.post('/readings/:id/lookup', async (req, res) => {
    const { sentenceIndex, questionId, text: raw } = req.body ?? {};
    const inQuestion = questionId !== undefined;
    if (inQuestion === (sentenceIndex !== undefined)) return res.status(400).json({ error: SOURCE_ONE_ERROR });
    if (inQuestion ? !isId(questionId) : !isSentenceIndex(sentenceIndex)) {
      return res.status(400).json({ error: inQuestion ? QUESTION_ID_ERROR : INDEX_ERROR });
    }
    if (typeof raw !== 'string' || raw.trim() === '' || raw.length > MAX_TEXT) {
      return res.status(400).json({ error: TEXT_ERROR });
    }
    const text = oneSpace(raw).trim();
    const words = segment(text).filter((run) => run.isWord).length;
    if (words === 0) return res.status(400).json({ error: 'text must contain a word' });
    if (words > MAX_SELECTION_WORDS) {
      return res.status(400).json({ error: `text must be at most ${MAX_SELECTION_WORDS} words` });
    }

    const reading = await findReading(req.id);
    if (!reading) return res.status(404).json({ error: 'reading not found' });
    // Where the look-up is saved, the sentence(s) saved with it, and what the tutor reads as the sentence.
    let index;
    let sentenceFr;
    let context;
    if (inQuestion) {
      const { rows: [question] } = await pool.query(
        'select position, question_fr, options_fr from reading_questions where id = $1 and reading_id = $2',
        [questionId, req.id],
      );
      if (!question) return res.status(404).json({ error: 'question not found' });
      context = [question.question_fr, ...question.options_fr].join(' ');
      if (!matchKey(context).includes(matchKey(text))) return res.status(400).json({ error: 'text is not in the question' });
      index = questionIndex(question.position);
      sentenceFr = question.question_fr;
    } else {
      const sentences = readingSentences(reading);
      if (sentenceIndex >= sentences.length) return res.status(400).json({ error: 'sentenceIndex is out of range' });
      sentenceFr = selectedSentences(sentences, sentenceIndex, text);
      if (sentenceFr === null) return res.status(400).json({ error: 'text is not in the sentence' });
      index = sentenceIndex;
      context = sentenceFr;
    }

    const meanings = await courseMeanings(pool, text);
    const { rows: [saved] } = await pool.query(
      'select * from reading_lookups where reading_id = $1 and sentence_index = $2 and text = $3',
      [req.id, index, text],
    );
    if (saved?.meaning_en) return res.json(await lookupDto(pool, saved, meanings));

    const meaning = await unlessOffline(() => lookupMeaning(llm, { sentence: context, text }));
    const { rows: [row] } = await pool.query(`${LOOKUP_UPSERT}${meaning ? LOOKUP_MEANING : ''} returning *`, [
      req.id, index, sentenceFr, text, meaning?.lemma ?? null, meaning?.meaningEn ?? null,
      meaning?.noteEn ?? null, meaning?.pos ?? null, meaning?.gender ?? null, meaning?.dictionaryEn ?? [],
    ]);
    res.json(await lookupDto(pool, row, meanings));
  });

  router.post('/readings/:id/sentence-en', async (req, res) => {
    const sentenceIndex = req.body?.sentenceIndex;
    if (!isSentenceIndex(sentenceIndex)) return res.status(400).json({ error: INDEX_ERROR });
    const reading = await findReading(req.id);
    if (!reading) return res.status(404).json({ error: 'reading not found' });
    const sentences = readingSentences(reading);
    if (sentenceIndex >= sentences.length) return res.status(400).json({ error: 'sentenceIndex is out of range' });

    const key = String(sentenceIndex);
    const saved = reading.sentences_en?.[key];
    if (typeof saved === 'string' && saved.trim()) return res.json({ sentenceIndex, en: saved, offline: false });

    const en = await unlessOffline(() => translateSentence(llm, { sentence: sentences[sentenceIndex].text }));
    if (en === null) return res.json({ sentenceIndex, en: null, offline: true });
    await pool.query(
      'update readings set sentences_en = sentences_en || jsonb_build_object($2::text, $3::text) where id = $1',
      [req.id, key, en],
    );
    res.json({ sentenceIndex, en, offline: false });
  });

  // Generated on the first request and saved in both languages; each band asks its own mix.
  router.get('/readings/:id/questions', async (req, res) => {
    const band = await bandOrSaved(req.query);
    if (!isBand(band)) return res.status(400).json({ error: BAND_ERROR });
    const reading = await findReading(req.id);
    if (!reading) return res.status(404).json({ error: 'reading not found' });

    let rows = await savedQuestions(req.id);
    if (rows.length === 0) {
      const lz = await loadLemmatizer(pool);
      const questions = await unlessOffline(() => generateQuestions(llm, {
        title: reading.title, sentences: readingSentences(reading), lz, timeoutMs,
      }));
      if (questions === null) return res.json({ questions: [], offline: true });
      await saveQuestions(pool, req.id, questions);
      rows = await savedQuestions(req.id);
    }
    const langs = questionLangs(band, rows.length);
    res.json({ questions: rows.map((row, i) => questionDto(row, langs[i])) });
  });

  router.post('/readings/:id/attempt', async (req, res) => {
    const score = req.body ?? {};
    if (!isBand(score.band)) return res.status(400).json({ error: BAND_ERROR });
    if (!SCORE_FIELDS.every((field) => isCount(score[field]))) return res.status(400).json({ error: SCORE_ERROR });
    if (score.correctEn > score.totalEn || score.correctFr > score.totalFr) {
      return res.status(400).json({ error: CORRECT_ERROR });
    }
    const { rows: [attempt] } = await pool.query(ATTEMPT_INSERT, [
      req.id, score.band, score.correctEn, score.totalEn, score.correctFr, score.totalFr,
    ]);
    if (!attempt) return res.status(404).json({ error: 'reading not found' });
    res.json({ id: attempt.id, readAt: attempt.read_at });
  });

  router.get('/readings/:id/recap', async (req, res) => {
    if (!(await findReading(req.id))) return res.status(404).json({ error: 'reading not found' });
    const { rows } = await pool.query(
      // The text's look-ups in reading order, then the questions' in question order.
      `select * from reading_lookups where reading_id = $1
        order by sentence_index < 0, abs(sentence_index), id`, [req.id],
    );
    const carded = await cardedTargets(pool, rows.map(recapTarget));
    res.json({ lookups: rows.map((row) => recapDto(row, carded.has(recapTarget(row)))) });
  });

  router.post('/readings/:id/recap/result', async (req, res) => {
    const { lookupId, result } = req.body ?? {};
    if (!isId(lookupId)) return res.status(400).json({ error: 'lookupId must be a positive integer' });
    if (!RECAP_RESULTS.includes(result)) {
      return res.status(400).json({ error: `result must be one of ${RECAP_RESULTS.join(', ')}` });
    }
    const { rowCount } = await pool.query(
      'update reading_lookups set recap_result = $3 where id = $1 and reading_id = $2', [lookupId, req.id, result],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'look-up not found' });
    res.json({ ok: true });
  });

  // Cards are made later by the session's introduceItems, so new_per_day holds.
  router.post('/readings/:id/recap/add', async (req, res) => {
    const ids = req.body?.lookupIds;
    if (!Array.isArray(ids) || !ids.every(isId)) {
      return res.status(400).json({ error: 'lookupIds must be an array of positive integers' });
    }
    const reading = await findReading(req.id);
    if (!reading) return res.status(404).json({ error: 'reading not found' });
    reading.sentences = readingSentences(reading);
    const counts = await withTransaction(pool, (client) => addLookups(client, reading, [...new Set(ids)]));
    if (!counts) return res.status(400).json({ error: 'lookupIds must be look-ups of this reading' });
    res.json({ ...counts, newPerDay: (await getSettings(pool)).new_per_day });
  });

  // The learner's known words, sorted, for the tutor's prompt; and the band check's context.
  async function bandContext(band) {
    const lz = await loadLemmatizer(pool);
    const known = await loadKnown(pool, lz);
    return { band, lz, known, knownList: [...known].sort(), targets: await targetWords(pool, band) };
  }

  router.post('/library/story', async (req, res) => {
    const { band, topic } = req.body ?? {};
    if (!isBand(band)) return res.status(400).json({ error: BAND_ERROR });
    if (topic !== undefined && topic !== null && (typeof topic !== 'string' || topic.length > MAX_TOPIC)) {
      return res.status(400).json({ error: TOPIC_ERROR });
    }
    if (!(await wordListImported(pool))) return res.status(409).json({ error: NOT_IMPORTED });

    const context = await bandContext(band);
    const genre = await nextGenre(pool);
    const attempt = await orOffline(res, () => writeInBand((feedback) => writeStory(llm, {
      band, topic: topic?.trim() || null, known: context.knownList, targets: context.targets, genre, lz: context.lz,
      timeoutMs, feedback,
    }), context));
    if (!attempt) return;
    const id = await saveTutorText(pool, attempt, {
      credits: `Écrit par le tuteur (${llm.activeModel() ?? 'tuteur'})`, licence: 'Texte généré', licenceUrl: null,
      sourceUrl: null, adaptedFrom: null, targetBand: band, genre,
    });
    res.status(201).json(tutorTextDto(id, attempt.title, band, attempt.cov));
  });

  // An elaborated version of a reading for `band`, written once per band and reused after that.
  router.post('/readings/:id/adapt', async (req, res) => {
    const band = req.body?.band;
    if (!isBand(band)) return res.status(400).json({ error: BAND_ERROR });
    const { rows: [original] } = await pool.query('select * from readings where id = $1', [req.id]);
    if (!original) return res.status(404).json({ error: 'reading not found' });
    if (!(await wordListImported(pool))) return res.status(409).json({ error: NOT_IMPORTED });

    const context = await bandContext(band);
    const findAdaptation = async (db) => (await db.query(
      'select id, title, lemmas from readings where adapted_from = $1 and target_band = $2 order by id limit 1',
      [req.id, band],
    )).rows[0];
    const savedDto = (row) => tutorTextDto(row.id, row.title, band, coverage(row.lemmas, context.known));
    const saved = await findAdaptation(pool);
    if (saved) return res.json(savedDto(saved));

    // A long original is adapted from its opening, and the title says so.
    const { bodyFr, cut } = adaptedOpening(original.body_fr);
    const title = cut ? `${original.title}${OPENING_SUFFIX}` : original.title;
    const attempt = await orOffline(res, () => writeInBand((feedback) => adaptText(llm, {
      band, title, bodyFr, known: context.knownList, lz: context.lz, timeoutMs, feedback,
    }), context));
    if (!attempt) return;
    // The original is locked, so a concurrent request for the same band saves one adaptation.
    const result = await withTransaction(pool, async (client) => {
      const { rowCount } = await client.query('select 1 from readings where id = $1 for update', [req.id]);
      if (rowCount === 0) return null;
      const existing = await findAdaptation(client);
      if (existing) return { status: 200, body: savedDto(existing) };
      const id = await saveTutorText(client, { ...attempt, title }, {
        credits: original.credits ? `${original.credits} · adapté par le tuteur` : 'Adapté par le tuteur',
        licence: original.licence, licenceUrl: original.licence_url, sourceUrl: original.source_url,
        adaptedFrom: req.id, targetBand: band, genre: null,
      });
      return { status: 201, body: tutorTextDto(id, title, band, attempt.cov) };
    });
    if (!result) return res.status(404).json({ error: 'reading not found' });
    res.status(result.status).json(result.body);
  });

  return router;
}
