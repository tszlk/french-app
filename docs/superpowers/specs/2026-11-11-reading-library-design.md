# Reading library — design

Date: 2026-11-11. Status: approved in brainstorming, awaiting spec review.

## 1. Goal

Give the learner a **Reading** page they can open any time: a large library of French texts from varied sources (real texts written by people, plus tutor-written stories), at a difficulty they choose from easy to hard. Every word or phrase can be highlighted for its meaning *in that sentence*. Each reading ends with comprehension questions and a recap that turns looked-up words into cards.

The aim is immersion-style learning from context, made efficient by the research below: reading supplies meaning, usage and repetition; glosses and the recap turn that into retained vocabulary; the existing FSRS reviews keep it.

### What the learner asked for

- Short stories from the tutor **and** from online sources, because one small model writes every story in the same style.
- Texts with **new** words, not only known ones: immersion, since a beginner cannot be expected to know many words.
- Highlight words and phrases for a translation.
- A difficulty choice in the app covering everything from easy to hard.
- On the harder difficulties, some questions in French.

### Out of scope

- Paste-your-own-text or arbitrary URLs (not chosen).
- Wikinews / Wikipedia (not chosen).
- Changes to the existing 20 seeded readings, or to when the session's reading step happens (every other day, from A2).

## 2. Research basis

| Finding | Source | Consequence in this design |
|---|---|---|
| Reading alone teaches few new words: ~1 of 25 new meanings kept after 3 months; words met < 8 times almost never kept. | Waring & Takaki 2003 | Reading feeds the cards; it does not replace them (§6.3 recap). |
| Reading for meaning teaches 9–18% of a text's new words; reading, listening and reading-while-listening are similar. | Webb, Uchihara & Yanagisawa 2023 (meta-analysis, *Language Teaching*) | Keep audio (native recordings, sentence 🔊). |
| Glossed reading: 33% of new words kept on delayed tests vs 20% without. L1 (English) glosses beat L2 glosses. | Yanagisawa, Webb & Uchihara 2020 (42 studies) | Highlight-to-translate in English (§6.2). |
| Computer glosses: medium effect on comprehension, large on word learning. | Abraham 2008 (meta-analysis) | Glosses make the harder bands workable. |
| Reading + word-focused follow-up beats reading alone, even when words occur 6–7 times in the text. | Laufer & Rozovski-Roitblat 2011, 2015 | The recap after each reading (§6.3). |
| Inferring then checking a meaning keeps no more than being given it, and takes ~25% longer. | Mondria 2003 | Meaning is shown on tap; no forced guessing while reading. Recall happens in the recap. |
| ≥ 95% known words for minimal comprehension, 98% for comfortable reading; at 80% no reader understood. | Hu & Nation 2000; Laufer & Ravenhorst-Kalovski 2010 | Coverage-based bands (§5). |
| Repetition helps (r = .34), with little extra gain beyond ~20 encounters. | Uchihara, Webb & Yanagisawa 2019 | Sort by repeated new words; tutor stories repeat target words (§5.4). |
| Extensive reading improves reading proficiency (d = 0.57); vocabulary gains are larger when comprehension questions are asked. | Jeon & Day 2016; Liu & Zhang 2018 | Library for volume; questions after each reading (§6.3). |
| LLM texts often miss their target level (A1 texts come out at A2+). | Several 2023–2026 studies (e.g. lexical profiles of ChatGPT CEFR texts, *IJTS* 2026) | Every generated text is coverage-checked (§5.4). |
| Elaborated texts are about as comprehensible as simplified ones and keep native-like language. | Yano, Long & Ross 1994; Oh 2001; 2025 network meta-analysis | Adaptations elaborate rather than strip (§4.3). |

The README's *Why it works* section gains a bullet citing the reading-specific findings.

## 3. Sources

| Source | Access | Content | Licence |
|---|---|---|---|
| **Storybooks Canada** | Markdown files in `github.com/global-asp/sbc-source` (`fr/` and the matching `en/` file); audio in `global-asp/gsn-audio`. No login. | 40 levelled stories (levels 1–5) with English text and native recordings. | CC BY 4.0 |
| **StoryWeaver** | `storyweaver.org.in` API: search is public; full text needs a free account. Log in, fetch each story's ePub, extract its text. | ~1,500 French stories, levels 1–4. Default import: the 300 most-read (setting `STORYWEAVER_LIMIT`). | Text CC BY 4.0. Read-along audio is CC BY-NC-ND: not used. |
| **Vikidia** | The site refuses scripted requests (403). Use the official Kiwix offline copy `vikidia_fr_all_nopic_<date>.zim` (~98 MB) from `download.kiwix.org/zim/vikidia/`. | Opening section of each article (children's encyclopedia, roughly A2–B1). | CC BY-SA 3.0 |
| **Classics (Wikisource)** | Wikimedia Action API with a descriptive User-Agent, per Wikimedia policy. A curated list ships in `seed/classics.json`. | 50–100 short texts: La Fontaine fables, Perrault tales, Daudet, short Maupassant. | Public domain |
| **Tutor stories** | Generated on request (§5.4). | Unlimited. | Generated locally |

Each reading displays a credit line under its title: author(s)/translator(s), source with a link to the original, licence with a link. This satisfies CC BY / CC BY-SA attribution.

## 4. Import and data

### 4.1 Command

`npm run import:readings` (`scripts/import-readings.js`). Like `npm run import`, it is safe to rerun.

- Downloads go to `data/` (not committed), as the existing importers do.
- Each source runs independently. A failure is reported and the next source still runs. The command ends with a per-source summary, e.g. `storybooks 40 · storyweaver 300 · vikidia 2,140 · classics 64 · failed: none`.
- Readings are upserted by `(source, source_id)`. A rerun updates text and metadata and never touches read status, look-ups, questions already answered, or cards.
- Texts are skipped when they have no open licence, are empty after extraction, or are under 40 words.
- If `data/` lacks the Lexique 3 file, the command downloads it (it is needed for base words, §5.1).
- **StoryWeaver login:** read from `STORYWEAVER_EMAIL` / `STORYWEAVER_PASSWORD` in `.env`. When missing, the command asks in the terminal, with the password typed hidden as in `npm run setup`, and saves them to `.env`. A login failure skips StoryWeaver with `StoryWeaver: login failed — check STORYWEAVER_EMAIL / STORYWEAVER_PASSWORD in .env`.
- **Vikidia:** reading the ZIM file needs a ZIM-reader library for Node. Its Windows support is the first thing the plan verifies. If no working reader is found, Vikidia is skipped with a clear message and the rest of the feature ships.
- Network requests send a descriptive User-Agent (`Carnet/0.1 (personal French learning app)`), are sequential, and have timeouts.

### 4.2 Schema (migration `005_reading_library.sql`)

`readings`, new columns:

| Column | Meaning |
|---|---|
| `source` | Widened check: `curated`, `storybooks`, `storyweaver`, `vikidia`, `wikisource`, `llm` |
| `source_id` | The source's own id (slug, file name, page title); unique with `source` |
| `source_url`, `credits`, `licence`, `licence_url` | Attribution (§3) |
| `source_level` | The source's own level label (e.g. "StoryWeaver 2"), shown as a hint |
| `audio_url` | Native recording, when one exists |
| `adapted_from` | `readings.id` of the original, for adaptations |
| `target_band` | For tutor stories and adaptations: the band it was written for |
| `lemmas` | `text[]`: base word of every word token, in order, computed at import or creation (§5.1) |
| `word_count` | Tokens, for length and minutes (≈ 100 words/min at A1–A2) |
| `genre` | Tutor stories only: the genre used (§5.4) |
| `sentences_en` | `jsonb`: per-sentence English, filled from the source or on demand (§6.2) |

The existing `unique (cefr_level, title)` constraint is replaced by `unique (source, source_id)` for non-curated rows. Curated rows keep their current key. `cefr_level` stays filled: the source level mapped to A1–B2, or the band's nearest level for generated texts.

New tables:

```sql
create table reading_lookups (
  id serial primary key,
  reading_id int not null references readings (id) on delete cascade,
  sentence_index int not null,
  text text not null,              -- the selection as written
  lemma text,                      -- base word(s), when known
  meaning_en text,                 -- meaning in this sentence; null until the tutor gives one
  note_en text,
  pos text, gender text,
  looked_up_at timestamptz not null default now(),
  recap_result text check (recap_result in ('knew', 'didnt')),
  added_item_id int references items (id) on delete set null,
  unique (reading_id, sentence_index, text)
);

create table reading_questions (
  id serial primary key,
  reading_id int not null references readings (id) on delete cascade,
  position int not null,
  lang text not null check (lang in ('en', 'fr')),
  question text not null,
  options text[] not null,         -- exactly 4
  answer int not null check (answer between 0 and 3),
  evidence_sentence int not null,  -- index of the sentence holding the answer
  question_en text,                -- English of a French question
  options_en text[],
  unique (reading_id, position)
);

create table reading_attempts (
  id serial primary key,
  reading_id int not null references readings (id) on delete cascade,
  band text not null,
  finished_at timestamptz not null default now(),
  correct_en int not null default 0, total_en int not null default 0,
  correct_fr int not null default 0, total_fr int not null default 0
);
```

`items` gains `queued_at timestamptz`. `NEW_ORDER` in `server/session.js` becomes: queued items first (by `queued_at`), then user-added items, then the existing order. This is how the recap moves course words forward (§6.3).

### 4.3 Adapted versions

When a text's coverage is more than one band harder than the selected band, the library offers **Read an adapted version**. The tutor rewrites it for the selected band by *elaborating*: restating, glossing in passing and splitting long sentences, while keeping the events and as much original wording as fits the band. The result is a new `readings` row with `adapted_from` set and the same credits plus "adapted by the tutor". It is coverage-checked like a tutor story (§5.4). **Show original** opens the source text.

## 5. Difficulty

### 5.1 Known words

- A token's **base word** comes from the Lexique 3 form list (`ortho` → `lemme`, choosing the most frequent lemma when a form is ambiguous). Elisions are split as in `segment()` today (`l'` → `le`, `j'` → `je`). Forms Lexique lacks map to themselves.
- A token is **known** when either:
  - its base word, or the form itself, is the `fr` of a non-drill item that has at least one card (any state); or
  - it is a name or a number.
- **Names** are a capitalised token not at a sentence start, a token in the existing `STOP_LIST`, or a source-supplied character name.
- **Phrase items** with cards make all their tokens count as known.
- The known set is one query plus a cached map, rebuilt when the card count changes.

This replaces the seed-wide `loadKnownWords` for library readings only. The session's seeded readings keep their current behaviour.

### 5.2 Coverage and bands

Coverage = known tokens / all tokens.

| Band | Coverage |
|---|---|
| Easy | ≥ 98% |
| Comfortable | 95% – < 98% |
| Stretch | 90% – < 95% |
| Hard | 85% – < 90% |
| Deep end | < 85% |

The library computes coverage for every reading on each request from the stored `lemmas`. About 2,000 readings × ~500 tokens is fast enough in memory. No coverage is stored, because it changes as the learner learns.

### 5.3 Library order

Within the chosen band, readings are ordered by a usefulness score: the number of distinct unknown base words that occur ≥ 3 times, weighted by Lexique frequency. Ties go to unread readings, then shorter ones. Read readings stay listed with ✓.

### 5.4 Tutor stories

**Write me a story** takes an optional topic and uses the selected band.

1. **Target words:** 5–8 of the most frequent Lexique lemmas (or built-level items) without cards. Fewer at Easy/Comfortable, more at Hard/Deep end.
2. **Prompt** (server/chat.js, new function): the learner's known base words (the full list; ~1–3k words fits the context), the target words with "use each at least 3 times", the band's coverage target, length 150–400 words, a genre rotated from `dialogue, diary entry, fable, mystery, news item, letter, recipe story, travel story`, a narrator persona, and the topic. Reply as JSON: `{title, body_fr, sentences_en[]}`.
3. **Variety:** calls alternate between the two configured models when both are online, and genres never repeat back to back.
4. **Check:** coverage is computed. Outside the band, one retry tells the tutor which words to replace or add. Still outside, the story is saved with the band it actually reached, and the learner sees "Came out as Hard (88%)".
5. **Saved** as a `readings` row with `source = 'llm'`.

## 6. Screens

### 6.1 Library — `#/reading`

- New nav link **Reading**.
- **Band selector:** five segmented buttons. The choice is saved in settings (`reading_band`, default `stretch`).
- **Source filter:** All · Stories · Articles · Classics · Tutor.
- **List rows:** title; source badge; length (words, ~minutes); % known; new-word count; source level; ✓ if read; 🎧 if a native recording exists.
- **Write me a story** button with an optional topic field. Disabled with "The tutor is offline" when it is.
- Empty band: "Nothing at this level yet". Offer the nearest band that has texts, and **Write me a story**.

### 6.2 Reader

This extends `readingStep` in `public/views/reading.js`, so the session step gets the same behaviour.

- **Header:** title, credit line, band chip (`Stretch · 93% known`), native audio player with speed control when `audio_url` exists. The per-sentence 🔊 stays.
- **Underlines:** unknown words per §5.1.
- **Tap a word or select a phrase** (mouse or touch, reusing `public/lib/select-speak.js` selection handling). Selections over 25 words get "Select a word, phrase or sentence". A selection across sentences is treated as one. The popup shows:
  - **Meaning in this sentence.** `POST /api/readings/:id/lookup {sentenceIndex, text}` → the tutor returns `{meaning_en, lemma, pos, gender, note_en}`. It is saved in `reading_lookups`, so repeat taps are free.
  - The course's dictionary meanings when the word is an item.
  - 🔊.
  - **EN**: the whole sentence in English, from `sentences_en`. Missing entries are filled by the tutor and saved.
- The whole-text **Show English** toggle stays when the source has full English.
- **Offline:** show a saved meaning, else the course meanings, else "Meaning needs the tutor". The look-up is saved either way, and its meaning is filled on a later tap when the tutor is back.

### 6.3 After "I've read it"

**Questions** (`GET /api/readings/:id/questions`; generated on first request and saved):

- 3–5 multiple-choice questions about the story, 4 options each.
- **Language by band:** Easy, Comfortable → all English. Stretch → 1 in French. Hard → half (rounded up) in French. Deep end → all French. When saved questions don't match the current band's language mix, the missing French or English versions are generated and saved.
- **French questions:** options are in French; text is tappable with the §6.2 popup; **EN** shows `question_en` / `options_en`. Look-ups there join the recap.
- **After answering:** show right or wrong and highlight the evidence sentence in the text.
- **Score:** saved in `reading_attempts`, split by language.
- **Offline with nothing saved:** the step is skipped.

**Recap** of this reading's look-ups:

1. Each look-up is shown in its sentence with the selection in bold.
2. **Reveal** shows the meaning. The learner marks **Knew it** or **Didn't** (saved to `recap_result`).
3. Everything starts ticked except items marked *Knew it*, and anything already added or already carded.
4. **Add to my cards** (`POST /api/readings/:id/recap/add`):
   - The **base word** is added, not the surface form. The form met becomes a note, e.g. "met as *irai*". When the base word is unknown, the form is added.
   - **Already a course item:** set `queued_at = now()` so it is introduced first, and keep its sentence as the item's example if it has none.
   - **Not an item:** create one with `source = 'user'`, `kind` `word` or `phrase`, `en` = the in-context meaning plus up to two dictionary meanings from the tutor, `example_fr` = the sentence, `example_en` = its English.
   - **No meaning (offline):** created like today's add-word, with empty `en`, so it appears in **My words**.
   - Cards are created by the session's existing new-word block, so `new_per_day` holds. The recap says "8 added — they come first among your new words (12 a day)".
5. **In the daily session:** the recap has **Skip** when the session timer has run out.

## 7. Checking tutor output

All tutor calls ask for JSON and are validated before saving. An invalid reply gets one retry, then the user sees a plain error and nothing partial is saved.

- **Look-up:** `meaning_en` non-empty, ≤ 200 characters.
- **Questions:**
  - exactly 4 non-empty, distinct options;
  - `answer` from 0 to 3;
  - `evidence_sentence` is a valid index whose sentence shares at least one content word with the correct option or the question;
  - French items have `question_en`.
  - Invalid questions are dropped. Fewer than 3 valid ones count as a failed reply.
- **Story or adaptation:**
  - `body_fr` 100–600 words;
  - it is French: at least 60% of tokens are in Lexique;
  - `sentences_en` has one entry per sentence (else it is regenerated on demand);
  - then the coverage check of §5.4.

## 8. API summary

| Method and path | Purpose |
|---|---|
| `GET /api/library?band=&source=` | List with coverage, new-word count, usefulness order |
| `GET /api/readings/:id` | Extended: credits, audio, band, per-token known flags from §5.1 |
| `POST /api/readings/:id/lookup` | In-context meaning (cached) |
| `POST /api/readings/:id/sentence-en` | English of one sentence (cached) |
| `GET /api/readings/:id/questions?band=` | Questions for the band's language mix |
| `POST /api/readings/:id/attempt` | Save score, mark read |
| `GET /api/readings/:id/recap` | This reading's look-ups |
| `POST /api/readings/:id/recap/add` | Add or queue the ticked look-ups |
| `POST /api/library/story` | Generate a tutor story `{band, topic?}` |
| `POST /api/readings/:id/adapt` | Adapted version `{band}` |

Generation endpoints return 503 with the existing offline message shape when the tutor is offline.

## 9. Testing

The existing `node --test` setup with `french_app_test` and `test/helpers/fake-llm.js`. Tests never use the network; parsers run on small fixtures in `test/fixtures/readings/`.

- **Unit:**
  - form → base word (incl. elisions, ambiguous forms)
  - name detection
  - coverage and band edges (exactly 98%, 95%, 90%, 85%)
  - usefulness order
  - question-language rule per band
  - parsers for Storybooks Canada markdown, StoryWeaver ePub, a Vikidia ZIM article (or its extracted HTML if the ZIM reader is mocked), Wikisource
  - every tutor-reply validator in §7.
- **API:**
  - library filter and sort
  - look-up caching and the offline path
  - sentence English caching
  - questions with a bad evidence index dropped
  - recap: base word added, course item queued (and introduced first by `introduceItems`), `new_per_day` respected, offline add lands in My words
  - story generation retry and honest band label
  - adaptation linkage
  - importer upsert keeps read status and look-ups
  - one source failing doesn't stop the others.
- **Live (opt-in, `LLM_LIVE=1`):** one real look-up and one real story generation, checking that the JSON validates.

## 10. Risks

| Risk | Mitigation |
|---|---|
| No ZIM reader works on Windows | Verified first in the plan; Vikidia drops out cleanly. |
| StoryWeaver API changes or rate-limits | Sequential requests, timeouts, per-source failure; the default cap of 300 keeps the download modest. |
| Qwen misjudges level or writes in one style | Coverage check with honest labels; genre and model rotation; real texts form most of the library. |
| Lexique lemma ambiguity (e.g. *est* = être / east) | Most-frequent lemma; slight coverage errors are acceptable for banding. |
| Recap floods the deck | Cards are still introduced through `new_per_day`. |
