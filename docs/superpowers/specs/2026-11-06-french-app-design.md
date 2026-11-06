# French Learning App — Phase 1 Design

Date: 2026-11-06
Status: Draft for review

## 1. Goal and context

A local, single-user web app for learning French from zero, progressing through CEFR levels A1 → C2, built in phases. It runs from a terminal (`npm start`), is served on `http://localhost:3000`, and saves progress in the local PostgreSQL 18 server.

**What the user stated:**
- Learn French from scratch; balanced goal (vocabulary, grammar, listening, speaking); 20–30 min/day.
- Methods should follow the best available evidence, including research papers.
- Use the `qwen-gb10` / `Qwen3.6-27B-NVFP4` model from the OpenCode config if an LLM is needed. The user wrote "qwen3.6-28b"; the config entry is 27B.
- Use local Postgres for persistent data.
- Pronunciation audio is required; TTS is optional if an easier route exists.
- Progression A1 → C2, built in phases.
- After Phase 1, once the user finishes the last built level, the app warns them to build the next phase. Aggregated logs and feedback are used to tailor future phases.

**Assumptions (not stated by the user):**
- One user, no authentication, localhost only.
- Desktop Chrome or Edge as the main browser, since their fr-FR voices are the best.
- The app must stay fully usable when the LLM server is unreachable.

**Success criteria for Phase 1:**
- A daily session of about 25 min (reviews, new material, ear training, speaking or reading) runs end to end from `npm start`.
- Complete A1–A2 curated content, plus imported frequency vocabulary up to about B2.
- Every French item can be heard (🔊, plus 0.75× slow mode).
- Progress survives restarts (Postgres).
- When A2 is mastered, the next-phase warning appears and a learner report can be generated.

## 2. Evidence → design principles

| # | Principle | Evidence | Mechanic |
|---|-----------|----------|----------|
| 1 | Retrieval before reveal, spaced by FSRS | Roediger & Karpicke 2006; Karpicke & Roediger 2008; Cepeda et al. 2006, 2008; open-spaced-repetition srs-benchmark (FSRS beats SM-2 for about 99.6% of users) | `ts-fsrs` at 0.90 target retention. The user types or says the answer first. Ratings are Again/Good (Hard/Easy optional). Full review log kept. |
| 2 | Frequency-ordered vocabulary | Nation 2006; Cobb & Horst 2004 (top 2k French ≈ 89% coverage); Cobb, Lindqvist & Ramnäs 2026 | New items introduced in frequency order within themed units. 10–15 new per day by default. |
| 3 | Practise both directions, weighted toward production | Swain 1985 (French immersion); Webb, Yanagisawa & Uchihara 2020 | Each word gets an FR→EN recognition card and an EN→FR typed production card. Production unlocks one day after recognition. |
| 4 | Brief explicit grammar instruction, then practice | Norris & Ortega 2000 (d = 1.13 explicit vs 0.54 implicit); Spada & Tomita 2010 | A 1–2 screen lesson card, then scheduled cloze and conjugation drills. |
| 5 | Prompt self-correction before giving the answer | Lyster & Ranta 1997; Li 2010 | First miss: highlight the error span and give a hint. Second miss: show the answer. The error type is logged. |
| 6 | High-variability phonetic training | Uchihara, Karas & Thomson 2025 (g ≈ 0.67–0.92); Barcroft & Sommers 2005 | Minimal-pair identification with multiple voices, many words, and immediate feedback. Vocabulary audio voices are rotated too. |
| 7 | Block new words, interleave grammar practice | Brunmair & Richter 2019; Pan et al. 2019 | New words in small themed blocks. Grammar drills mixed across verbs and tenses during reviews. |
| 8 | Comprehensible input | Nation 2006 (≥95% coverage) | From A2: short readings with ≥95% known words. Unknown words can be tapped to add them as cards. |
| 9 | Speaking output and shadowing | Foote & McDonough 2017; Uchihara et al. 2024 | Play, record, then compare playback. Optional speech recognition as a rough check of intelligibility. |
| 10 | Light gamification only | Sailer & Homner 2020 (small effects) | Streak, due forecast, and words-per-level. No XP and no leaderboards. |

## 3. Architecture

```
Browser (plain HTML/CSS/JS, no build step)
  ├─ Web Speech API: speechSynthesis (fr-FR voices), optional SpeechRecognition
  └─ MediaRecorder for shadowing (recordings kept in memory only)
        │ fetch JSON
Express server (Node 24)
  ├─ routes   → session, cards, lessons, pairs, reading, chat, levels, feedback, report
  ├─ srs.js   → ts-fsrs wrapper
  ├─ grader.js→ rule-based checking → LLM fallback
  ├─ llm.js   → OpenAI-compatible client for Qwen (timeout, JSON-mode prompts)
  └─ db.js    → pg Pool, migrations runner
PostgreSQL 18 (database `french_app`)
Qwen3.6-27B-NVFP4 at http://192.168.1.174:8000/v1 (optional)
```

### Folder layout

```
french-app/
  package.json            scripts: start, dev, migrate, seed, import, report, test
  .env.example            DATABASE_URL, LLM_BASE_URL, LLM_MODEL, LLM_API_KEY, PORT
  server/
    index.js  db.js  srs.js  grader.js  llm.js  levels.js  report.js
    routes/*.js
  public/
    index.html  styles.css  app.js  views/*.js  audio.js
  migrations/*.sql
  seed/
    a1/*.json  a2/*.json  lessons/*.md  minimal_pairs.json  readings/*.json
  scripts/
    migrate.js  seed.js  import-lexique.js  import-tatoeba.js  report.js
  data/                   downloaded raw datasets (gitignored)
  reports/                generated learner reports
  test/*.test.js
  docs/superpowers/specs/
```

### Configuration

- Values are read from `.env`. On first run, `scripts/setup.js` creates `.env`, asking for the Postgres password if needed.
- The LLM defaults (base URL and model) match the `qwen-gb10` provider in `~/.config/opencode/opencode.jsonc`.
- The API key goes only into `.env`, which is gitignored. No secret is committed.

## 4. Data model

| Table | Key columns |
|-------|-------------|
| `items` | id, kind (`word`, `phrase`, `grammar_drill`), fr, en (array of accepted glosses), cefr_level, unit, freq_rank, pos, gender, example_fr, example_en, audio_url (nullable, e.g. Tatoeba), source (`curated`, `lexique`, `tatoeba`, `llm`, `user`), tags |
| `lessons` | id, cefr_level, unit, slug, title, body_md, order |
| `minimal_pairs` | id, contrast (e.g. `u/ou`), words (jsonb: [{fr, en}]), cefr_level |
| `readings` | id, cefr_level, title, body_fr, body_en, source |
| `cards` | id, item_id, direction (`recog`, `prod`), FSRS state (due, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state, last_review), introduced_at |
| `review_log` | id, card_id, ts, rating, answer_given, correct, error_type, hint_used, ms_taken, graded_by (`rule`, `llm`, `self`) |
| `pair_log` | id, pair_id, ts, played, chosen, correct, voice |
| `chat_sessions` / `chat_messages` | role-play transcripts, plus the corrections JSON on each user turn |
| `feedback` | id, ts, screen, context (jsonb), text |
| `levels_state` | cefr_level, mastered_pct, warned_70_at, completed_at |
| `settings` | key, value (new_per_day, retention, preferred_voices, slow_rate) |
| `daily_stats` (view) | date, minutes, reviews, new, accuracy |

"Mastered" for an item means every card for it has stability ≥ 21 days.

## 5. Content (Phase 1)

- **A1–A2 curated, about 1,500 words and phrases** across about 40 themed units, ordered by frequency. Each has an English gloss (or several), gender for nouns, an example sentence with translation, and a part of speech. Unit 1 starts with survival phrases, then être/avoir, articles and gender, numbers, and so on.
- **About 30 grammar lessons (A1–A2).** Topics include:
  - articles and gender
  - être, avoir, aller and faire
  - present tense of -er, -ir and -re verbs
  - negation
  - questions
  - adjectives (agreement and placement)
  - possessives
  - futur proche
  - passé composé with avoir and with être
  - imparfait (intro)
  - direct and indirect object pronouns
  - y and en
  - partitive articles
  - comparatives
  - reflexive verbs
  - imperative
  - time and dates

  Each lesson ships with 10–20 drills.
- **About 12 minimal-pair sets:**
  - u/ou
  - the three nasal vowels (an/on/in)
  - é/è
  - e/é
  - le/les
  - silent final consonants
  - liaison
  - r
  - eu/œu
  - s/z
  - de/des/deux
- **About 20 A2 graded readings**, curated to use only A1–A2 vocabulary.
- **Importers** (run once with `npm run import`):
  - Lexique 3 frequency list (CC BY-SA 4.0). Adds frequency-ranked lemmas up to about rank 5,000, tagged B1 or B2 by rank band, with English glosses from the curated set or Qwen. Glosses from Qwen are marked `source=llm`.
  - Tatoeba French–English sentence pairs (CC BY 2.0 FR). Attaches example sentences and native-speaker audio URLs to items where available.
  - Importers are idempotent, and their failure never blocks the app.

## 6. Daily session flow

1. **Reviews due.** Cards are mixed: recognition and production, with grammar drills interleaved. The session is capped by a time budget (default 25 min total).
2. **New material.** Up to `new_per_day` items from the next unit, shown first in a small block (word, audio, example), then tested immediately. If the unit introduces a grammar point, its lesson card is shown first.
3. **Ear training** (about 3 min). Minimal-pair identification: play a word, the user chooses one of 2–3 options, and feedback is immediate. Voices rotate.
4. **Speak or read** (alternating days):
   - Shadowing: 3 sentences, each with play, record, play back mine, and replay.
   - From A2: a graded reading with tap-to-add.
   - Optional Qwen role-play scenario (café, directions, introductions).

UI is keyboard-first: Enter checks, 1 and 2 rate Again and Good, Space plays audio, S plays slow. The dashboard shows streak, due today, a 7-day forecast, mastery bars per CEFR level, and the LLM status.

## 7. Answer checking

1. Normalize: trim, lowercase, collapse spaces, unify apostrophes, and strip leading articles for gloss matching where allowed.
2. Exact match against the accepted answers → correct.
3. Match after removing accents → correct, flagged `accent`, with the accent difference shown.
4. Edit distance ≤ 1 on words of 5+ characters → treated as a typo; the user is prompted to retry, and the attempt counts as a hint.
5. Otherwise:
   - If the item is a full sentence and the LLM is available, ask Qwen for JSON `{correct, error_span, error_type, hint}`, where error_type is one of gender, agreement, conjugation, word_order, vocab, spelling, other.
   - Otherwise, mark it wrong and give a rule hint (e.g. gender) where one exists.
6. First wrong attempt → show hint and allow a retry. Second wrong attempt → show the answer and log it as Again.

## 8. LLM integration (Qwen)

- **Used for:**
  - fuzzy grading of sentence answers
  - error explanations ("Why?" button)
  - role-play chat with minimal corrections (JSON per user turn)
  - English glosses for imported lemmas
  - narrative sections of the learner report
- **Not used for:** scheduling, exact checks, or the core curriculum.
- **Client details:**
  - OpenAI-compatible `/chat/completions` with a 30 s timeout and low temperature (0.2) for grading.
  - Prompts demand compact JSON; replies are validated and an invalid reply counts as a failure.
  - Reasoning output, if present, is stripped.
- **Health check:** `/v1/models` is polled every 60 s. When the LLM is offline, a banner shows, fuzzy grading falls back to self-grading (show the answer, user rates themselves), and role-play is disabled.

## 9. Audio

- `audio.js` wraps `speechSynthesis`. It picks the fr-FR voices available (preferring "Natural"/online voices in Edge and Google français in Chrome) and rotates them per item to give speaker variability. Normal rate is 1.0 and slow mode is 0.75.
- If an item has a Tatoeba `audio_url`, that native recording plays first.
- Settings show the detected voices. If none exists, a warning explains how to install a French voice in Windows.
- Shadowing uses `MediaRecorder`, and nothing is stored server-side. Optional `SpeechRecognition` (fr-FR) shows a transcript of what was understood, labelled as a rough check rather than a pronunciation score.

## 10. Level progression, next-phase warning, learner report

- **Level mastery:** `levels.js` computes `mastered_pct` per CEFR level after each session, over curated and imported items at that level.
- **Level-up:** a level counts as completed at ≥ 85% mastered, plus a 30-item mixed placement check at ≥ 80% correct. The next level's new items are then prioritized.
- **Phase boundary:** `BUILT_UP_TO = 'A2'` is set in config, along with a phase number.
  - When the top built level reaches **70%**, a dismissible banner says: "You're 70% through the last level built (A2). Time to build Phase 2 soon." This is recorded in `warned_70_at`.
  - When the top built level is **completed**, a modal says: "You've finished all built content (A2). Build Phase 2 (B1) next," with a "Generate learner report" button. The modal comes back on each launch until the phase changes. Imported B1–B2 vocabulary stays available for review in the meantime.
- **Feedback:** a 💬 button on every screen opens a short note box. The note is saved to `feedback` with the screen name and the current item or lesson.
- **Learner report** (`npm run report` or the modal button) writes `reports/learner-report-YYYY-MM-DD.json` and `.md`, containing:
  - study time per day, streak, items introduced and mastered per level, FSRS retention (actual vs target)
  - accuracy by skill (recognition, production, grammar drills, listening pairs, role-play)
  - top error types, and the grammar points with the highest lapse rates
  - the 50 leeches (most lapses)
  - the minimal-pair contrasts with the lowest accuracy, and per-voice accuracy
  - recurring role-play corrections, grouped by error_type
  - every feedback note, grouped by screen
  - an LLM-written narrative summary and recommendations, if available (the raw numbers are always included)
- **Using the report for future phases:** the README's "Building the next phase" section says the Phase N+1 spec must start from the latest learner report. It should reinforce weak grammar points and contrasts, adjust `new_per_day`, and act on the feedback notes.

## 11. Error handling

- DB unreachable at startup → print a clear message with the connection string (password hidden) and exit non-zero.
- Migrations run on startup and are idempotent.
- LLM errors or timeouts → fall back as in section 8. They are never fatal and are logged to the console.
- API input is validated, with 400 errors carrying a message. The UI shows a toast and the session continues.
- Missing fr-FR voice → warning card in settings, and the app still works.

## 12. Testing

- `node:test` unit tests for:
  - grader normalization and the checking steps (accents, typos, articles, multiple accepted glosses)
  - the FSRS wrapper (state transitions, due dates)
  - level and mastery calculation, including the 70% and complete triggers
  - report aggregation over a fixture review log
  - seed validation (unique fr+pos per level, every item has en and level, every lesson has drills, minimal pairs have ≥ 2 words)
- API tests against a separate `french_app_test` database.
- LLM calls are mocked in tests. There is also an opt-in live smoke test (`LLM_LIVE=1`).
- A manual smoke test in the browser covers a full session, audio, the offline-LLM fallback, and a forced 70% / complete state via a dev endpoint.

## 13. Out of scope for Phase 1

- B1–B2 grammar lessons and curated readings (Phase 2).
- C1–C2 text mining, essays and debates (Phase 3).
- Pronunciation scoring at the phoneme level.
- Multi-user, auth, mobile app, deployment beyond localhost.
- Dedicated or neural TTS: Web Speech plus Tatoeba audio covers the need.
