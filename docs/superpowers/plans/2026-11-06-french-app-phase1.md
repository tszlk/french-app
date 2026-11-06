# French Learning App — Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A local, single-user French learning web app (A1–A2 content, FSRS reviews, grammar, ear training, shadowing, reading, Qwen role-play, phase-completion warning and learner report), started with `npm start` on `http://localhost:3000`, data in local Postgres 18.

**Architecture:**
- Express (Node 24, ESM) serves a no-build static frontend and a JSON API.
- Pure modules hold the logic: `grader`, `srs`, `levels` and `report-aggregate`. They are unit tested with no DB.
- DB-backed services take a `pg` Pool, and are tested against the `french_app_test` database.
- The LLM client is injected everywhere, so tests can use a fake.

**Tech Stack:** Node 24, Express 5, `pg`, `ts-fsrs`, `dotenv`, `node:test` + `node:assert/strict`, plain HTML/CSS/JS (ES modules), Web Speech API, MediaRecorder, PostgreSQL 18, Qwen3.6-27B-NVFP4 via OpenAI-compatible API.

**Spec:** `docs/superpowers/specs/2026-11-06-french-app-design.md`

## Global Constraints

- Node ≥ 24, `"type": "module"` (ESM everywhere), no frontend build step, no TypeScript.
- Runtime dependencies are limited to `express`, `pg`, `ts-fsrs` and `dotenv`. The importers add one more for bz2 decompression (`unbzip2-stream`). No test framework beyond `node:test`.
- Port is `3000`, set by `PORT`.
- DB names are `french_app`, and `french_app_test` for tests.
- LLM defaults: `LLM_BASE_URL=http://192.168.1.174:8000/v1`, `LLM_MODEL=Qwen3.6-27B-NVFP4`. `LLM_API_KEY` lives only in `.env`, which is gitignored and never committed.
- FSRS target retention is `0.90`. An item is "mastered" when every one of its cards has stability ≥ `21` days.
- Default settings:

  | Setting | Value |
  |---|---|
  | `new_per_day` | `12` |
  | `retention` | `0.9` |
  | `slow_rate` | `0.75` |
  | `session_minutes` | `25` |
  | `built_up_to` | `'A2'` |
  | `phase` | `1` |

- Level thresholds: warning banner at `mastered_pct ≥ 0.70` of the top built level. Level complete at `mastered_pct ≥ 0.85` **and** a passed placement check (30 items, ≥ `0.80` correct).
- Phase copy (exact):
  - 70% banner: `You're 70% through the last level built (A2). Time to build Phase 2 soon.`
  - Completion modal: `You've finished all built content (A2). Build Phase 2 (B1) next.`

  The level code and phase number come from settings. The next level is the CEFR successor of `built_up_to`.
- LLM grading request: temperature `0.2`, timeout `30000` ms, health poll every `60` s.
- Every "day" calculation (new_per_day count, streak, daily stats) uses the **local timezone** `TZ` from `.env` (default `Asia/Hong_Kong`), not UTC.
- Error types (closed set): `gender, agreement, conjugation, word_order, vocab, spelling, accent, other`.

## Review Focus

1. **Real typing variations.** Capitals, trailing `.`/`!`/`?`, curly apostrophes (`J’ai`), double spaces and a leading article on English glosses (`the cat`) must all grade as correct. Tested in Task 2.
2. **Empty or whitespace-only answers.** These must count as a wrong attempt, show the hint/answer flow, never be sent to the LLM, and never crash. Tested in Tasks 2 and 6.
3. **LLM misbehaviour mid-session.** Non-JSON replies, `<think>…</think>` preambles, timeouts or HTTP 500 must fall back to `verdict: 'self'` so the session continues. Tested in Tasks 5 and 6.
4. **Reopening the app or re-requesting a session on the same day.** Must not introduce more than `new_per_day` new items per local day, and must not duplicate cards. Tested in Task 6.
5. **Day boundary.** A review at 00:30 HKT (16:30 UTC the previous day) counts for the local day in streak and new-count. Tested in Tasks 6 and 9.

---

## File Map

```
french-app/
  package.json  .env.example  .gitignore  README.md
  server/
    config.js          loadConfig()
    db.js              createPool(), migrate(), ensureDatabase()
    time.js            localDay(date, tz) -> 'YYYY-MM-DD'
    grader.js          normalize(), checkAnswer()          (pure)
    srs.js             newCardState(), review(), isMastered()  (pure, wraps ts-fsrs)
    llm.js             createLlmClient()
    grade.js           gradeAnswer()                         (rules + LLM fallback)
    seed.js            loadSeed(), validateSeed(), applySeed()
    session.js         buildSession(), introduceItems(), recordAnswer(), recordSelfRating()
    levels.js          computeMastery(), phaseStatus(), placement helpers
    report.js          aggregateReport(), renderReportMarkdown(), writeReport()
    chat.js            roleplayTurn(), explainError()
    app.js             createApp({pool, llm, config}) -> express app
    index.js           entry: config → ensureDatabase → migrate → seed-if-empty → listen
    routes/*.js        one file per area (session, lessons, pairs, reading, chat, levels, feedback, report, settings, health)
  migrations/001_init.sql
  seed/a1/*.json  seed/a2/*.json  seed/lessons/*.md  seed/lessons/*.drills.json
  seed/minimal_pairs.json  seed/readings/*.json  seed/scenarios.json
  scripts/setup.js  scripts/migrate.js  scripts/seed.js  scripts/import-lexique.js  scripts/import-tatoeba.js  scripts/report.js
  public/index.html  public/styles.css  public/app.js  public/api.js  public/audio.js
  public/lib/voices.js public/lib/diff.js
  public/views/dashboard.js session.js review-card.js new-item.js lesson.js pairs.js shadow.js reading.js chat.js settings.js feedback.js phase.js
  test/*.test.js  test/helpers/db.js  test/fixtures/*
```

---

### Task 1: Scaffold, config, database, migrations

**Files:**
- Create: `package.json`, `.env.example`, `.gitignore` (add `node_modules/ .env data/ reports/`), `server/config.js`, `server/db.js`, `server/time.js`, `migrations/001_init.sql`, `scripts/setup.js`, `scripts/migrate.js`, `test/helpers/db.js`, `test/db.test.js`, `test/time.test.js`

**Interfaces:**
- Produces:
  - `loadConfig(env = process.env) -> { port, databaseUrl, testDatabaseUrl, tz, llm: { baseUrl, model, apiKey, timeoutMs } }`
  - `createPool(url) -> pg.Pool`
  - `ensureDatabase(url) -> Promise<void>`: connects to the `postgres` DB on the same server and runs `CREATE DATABASE` if the target is missing.
  - `migrate(pool) -> Promise<string[]>`: applies `migrations/*.sql` in name order, records them in `schema_migrations(name text primary key, applied_at timestamptz)`, returns the names newly applied, and is idempotent.
  - `localDay(date: Date, tz: string) -> 'YYYY-MM-DD'`
  - Test helper `getTestPool() -> Promise<Pool>`: ensures DB, drops and recreates schema `public`, migrates, and returns the pool.
- `package.json` scripts:
  - `start`: `node server/index.js`
  - `dev`: `node --watch server/index.js`
  - `setup`: `node scripts/setup.js`
  - `migrate`, `seed`, `import`: `node scripts/import-lexique.js && node scripts/import-tatoeba.js`
  - `report`: `node scripts/report.js`
  - `test`: `node --test --test-concurrency=1 test/`

**Schema (`001_init.sql`)** follows spec §4. Items:
- `items`:
  - `id serial pk`
  - `kind text check (kind in ('word','phrase','grammar_drill'))`
  - `fr text not null`, `alt_fr text[] not null default '{}'` (other accepted French answers; for drills, `answer[1..]`), `en text[] not null`
  - `prompt text` (drills only)
  - `lesson_slug text`, `cefr_level text not null`, `unit int`, `freq_rank int`
  - `pos text`, `gender text`
  - `example_fr text`, `example_en text`, `audio_url text`
  - `source text not null`, `tags text[] default '{}'`
  - unique `(fr, kind, cefr_level, coalesce(prompt,''))` as a unique index
- `cards.direction`: `check in ('recog','prod','drill')`, unique `(item_id, direction)`. FSRS columns use the names of the `ts-fsrs` `Card` fields in snake_case.
- `levels_state`: pk `cefr_level`; columns `mastered_pct real default 0`, `warned_70_at timestamptz`, `placement_passed_at timestamptz`, `completed_at timestamptz`.
- `settings`: `key text pk, value jsonb`. Defaults from Global Constraints are inserted with `on conflict do nothing`.
- `daily_stats`: a view grouped by `(ts at time zone current_setting('app.tz'))::date`. The pool sets `app.tz` on connect via `SET app.tz = '<tz>'`.

- [ ] **Step 1: Ask the user for the Postgres password** (openchamber_secret). Write `.env` from `.env.example` with:
  - `DATABASE_URL=postgres://postgres:<pw>@localhost:5432/french_app`
  - `TEST_DATABASE_URL=…/french_app_test`
  - `TZ=Asia/Hong_Kong`
  - the LLM values from `~/.config/opencode/opencode.jsonc` `qwen-gb10`

  `scripts/setup.js` does the same interactively for future use. If `.env` exists, it skips the step.
- [ ] **Step 2: `npm install express pg ts-fsrs dotenv`**
- [ ] **Step 3: Write failing tests**
  - `test/time.test.js`: `localDay(new Date('2026-11-05T16:30:00Z'), 'Asia/Hong_Kong') === '2026-11-06'` and `localDay(new Date('2026-11-05T15:59:00Z'), 'Asia/Hong_Kong') === '2026-11-05'`.
  - `test/db.test.js`:
    - after `getTestPool()`, the tables `items, lessons, minimal_pairs, readings, cards, review_log, pair_log, chat_sessions, chat_messages, feedback, levels_state, settings` exist
    - a second `migrate(pool)` returns `[]`
    - `settings` row `new_per_day` has value `12`
- [ ] **Step 4: Run `npm test`** → FAIL (modules missing).
- [ ] **Step 5: Implement** config, time (use `Intl.DateTimeFormat('en-CA', {timeZone})`), db, migration, setup and migrate scripts.
- [ ] **Step 6: Run `npm test`** → PASS.
- [ ] **Step 7: Commit** `feat: scaffold, config, db and migrations`.

---

### Task 2: Rule-based answer checker (pure)

**Files:** Create `server/grader.js`, `test/grader.test.js`

**Interfaces:**
- Produces:
  - `normalize(s: string, { stripArticles?: boolean, lang?: 'fr'|'en' }) -> string`. Behaviour:
    - trim and lowercase
    - `’‘ʼ` → `'`
    - collapse whitespace
    - strip trailing `.!?…`
    - with `stripArticles` and `lang:'en'`, remove a leading `the |a |an |to `
  - `stripAccents(s) -> string` (NFD, remove combining marks; `œ`→`oe`, `æ`→`ae`)
  - `checkAnswer(answer: string, accepted: string[], { lang: 'fr'|'en' }) -> { verdict: 'empty'|'correct'|'accent'|'typo'|'wrong', matched: string|null, diff: Array<{text, kind:'same'|'wrong'|'missing'}>|null }`
    - The steps follow spec §7, in order: empty → exact → accent-insensitive → Levenshtein ≤ 1 when the matched target length ≥ 5 → wrong.
    - `diff` compares the answer to the closest accepted string, character by character, for `accent`, `typo` and `wrong`.

- [ ] **Step 1: Write failing tests**, one assertion block each:
  - `checkAnswer('J’ai faim.', ["j'ai faim"], {lang:'fr'}).verdict === 'correct'`
  - `checkAnswer('  The cat ', ['cat'], {lang:'en'}).verdict === 'correct'`
  - `checkAnswer('to eat', ['eat'], {lang:'en'}).verdict === 'correct'`
  - `checkAnswer('etre', ['être'], {lang:'fr'}).verdict === 'accent'` and `.matched === 'être'`
  - `checkAnswer('bonjuor', ['bonjour'], {lang:'fr'}).verdict === 'wrong'` (two edits)
  - `checkAnswer('bonjor', ['bonjour'], {lang:'fr'}).verdict === 'typo'`
  - `checkAnswer('lit', ['lot'], {lang:'fr'}).verdict === 'wrong'` (short word, no typo leniency)
  - `checkAnswer('   ', ['oui'], {lang:'fr'}).verdict === 'empty'`
  - `checkAnswer('house', ['home','house'], {lang:'en'}).matched === 'house'`
  - `checkAnswer('le chat', ['chat'], {lang:'fr'}).verdict === 'wrong'` (French articles are never stripped: gender matters)
  - `checkAnswer('coeur', ['cœur'], {lang:'fr'}).verdict === 'correct'` (ligature folded in `normalize` for fr)
- [ ] **Step 2: Run `node --test test/grader.test.js`** → FAIL.
- [ ] **Step 3: Implement** `grader.js`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: rule-based answer checker`.

---

### Task 3: FSRS wrapper (pure)

**Files:** Create `server/srs.js`, `test/srs.test.js`

**Interfaces:**
- Produces:
  - `newCardState(now: Date, { delayDays = 0 } = {}) -> CardState`. `CardState` is the ts-fsrs `Card` with `due` shifted by `delayDays` (used for production cards, which unlock 1 day later).
  - `review(state: CardState, rating: 'again'|'good'|'hard'|'easy', now: Date, retention = 0.9) -> { state: CardState, log: object }`
  - `isMastered(states: CardState[]) -> boolean`: true iff `states.length > 0` and every `stability ≥ 21`.
  - `toRow(state) / fromRow(row)`: snake_case DB mapping.

- [ ] **Step 1: Failing tests:**
  - `newCardState(now, {delayDays:1}).due` equals `now + 24h`
  - after `review(new,'good',now)`, `state.reps === 1` and `due > now`
  - after `'again'`, due is within 1 day
  - once a card reaches Review state (`state === State.Review`), 4 more `'good'` reviews, each at the due date, produce strictly increasing `scheduled_days`. Learning-step reviews before that point are excluded.
  - `isMastered([])===false`
  - `isMastered([{stability:21},{stability:30}])===true`
  - `isMastered([{stability:20.9},{stability:30}])===false`
  - `fromRow(toRow(s))` deep-equals `s`
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** with `fsrs(generatorParameters({ request_retention: retention, enable_fuzz: false }))`. **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: FSRS wrapper`.

---

### Task 4: Seed format, validator, loader + sample content

**Files:**
- Create: `server/seed.js`, `scripts/seed.js`, `test/seed.test.js`, `test/fixtures/seed/**`
- Create the first real content files: `seed/a1/unit-01-greetings.json`, `seed/lessons/a1-01-etre.md` + `.drills.json`, `seed/minimal_pairs.json` (with 1 set), `seed/readings/` (empty), `seed/scenarios.json` (3 scenarios)

**Seed formats (contract for Tasks 10–13):**
- **Unit file** `seed/<level>/unit-NN-<slug>.json`:
  ```json
  { "level": "A1", "unit": 1, "title": "Greetings", "lesson": "a1-01-etre",
    "items": [ { "fr": "bonjour", "en": ["hello","good morning"], "kind": "phrase", "pos": "interj",
                 "gender": null, "freq_rank": 120, "example_fr": "Bonjour, madame !", "example_en": "Hello, madam!" } ] }
  ```
- **Lesson** `seed/lessons/<slug>.md`:
  - frontmatter lines `level:`, `unit:`, `order:`, `title:` between `---` lines, then the markdown body (≤ 2 screens)
  - `<slug>.drills.json`: `[{ "prompt": "Je ___ étudiant. (être)", "answer": ["suis"], "en": "I am a student." }]`
- **Minimal pairs:** `[{ "contrast": "u/ou", "level": "A1", "words": [{"fr":"tu","en":"you"},{"fr":"tout","en":"all"}] }]`. A set may hold several pairs: `words` is grouped into options of 2–3 by `"groups": [[0,1],[2,3]]`.
- **Reading:** `{ "level": "A2", "title": "…", "body_fr": "…", "body_en": "…" }`
- **Scenario:** `{ "id": "cafe", "level": "A1", "title": "Ordering at a café", "setup_en": "…", "bot_role_fr": "serveur" }`

**Interfaces:**
- Produces:
  - `loadSeed(dir) -> { units, lessons, pairs, readings, scenarios }`
  - `validateSeed(seed) -> string[]` (error messages, empty when valid). It checks:
    - each item has non-empty `fr`, `en` (≥ 1 entry), `kind`, and `pos`
    - nouns have gender `m|f`
    - no duplicate `(fr, pos)` within a level
    - each unit's `lesson` exists
    - each lesson has ≥ 10 drills, and each drill's `prompt` contains `___`
    - each pair set has ≥ 2 words, and groups index valid words
    - unit numbers are unique and contiguous per level
  - `applySeed(pool, seed) -> { items, lessons, pairs, readings }` counts upserted. It is idempotent: upsert on the unique keys, never touching `cards`.
  - Drill mapping: each drill becomes an `items` row with `kind 'grammar_drill'`, `prompt = drill.prompt`, `fr = drill.answer[0]`, `alt_fr = drill.answer.slice(1)`, `en = [drill.en]`, `lesson_slug`, `cefr_level` and `unit` from the lesson frontmatter, and `pos 'drill'`. Unit items may also carry an optional `alt_fr` array.

- [ ] **Step 1: Failing tests** on fixtures:
  - a valid fixture yields `[]`
  - a fixture with a noun missing gender yields an error containing `gender`
  - a duplicate yields an error containing `duplicate`
  - a lesson with 9 drills yields an error containing `drills`
  - `applySeed` twice gives the same `count(*)` from items
  - an extra test validates the real `seed/` directory (`validateSeed(loadSeed('seed'))` deep-equals `[]`). This test guards every later content task.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: seed format, validator and loader`.

---

### Task 5: LLM client + grading with fallback

**Files:** Create `server/llm.js`, `server/grade.js`, `test/llm.test.js`, `test/grade.test.js`, `test/helpers/fake-llm.js`

**Interfaces:**
- Produces:
  - `createLlmClient({ baseUrl, model, apiKey, timeoutMs, fetchImpl = fetch }) -> { health(): Promise<boolean>, chat(messages, {temperature, maxTokens}): Promise<string>, chatJson(messages, requiredKeys: string[], opts): Promise<object> }`
    - `chat` strips any `<think>…</think>` block and `reasoning_content`.
    - `chatJson` extracts the first `{…}` block, `JSON.parse`s it, and throws `LlmError` if parsing fails or keys are missing.
    - Every call aborts after `timeoutMs` and throws `LlmError`.
    - `health()` caches its result for 60 s.
  - `gradeAnswer({ item, direction, answer, attempt: 1|2, llm }) -> Promise<{ verdict: 'correct'|'accent'|'typo'|'wrong'|'self', final: boolean, rating: 'good'|'again'|null, expected: string|null, hint: string|null, errorType: string|null, errorSpan: string|null, diff, gradedBy: 'rule'|'llm'|'self' }>`
    - Rules first (`checkAnswer` with `lang` = `'en'` for `recog`, else `'fr'`). Accepted answers: `item.en` for `recog`, and `[item.fr, ...item.alt_fr]` for `prod` and `drill`.
    - `empty` → treated as `wrong`.
    - `typo` → `final:false`, with hint `Almost — check your spelling.`
    - `correct`/`accent` → `final:true`, `rating:'good'`.
    - `wrong`:
      - If the expected answer has ≥ 3 words **and** `await llm.health()`, call `chatJson` with the prompt in step 3. A `correct:true` reply gives `verdict:'correct'`, `gradedBy:'llm'`. An `LlmError` or unhealthy LLM gives `verdict:'self'`, `final:true`, `rating:null` (the client asks the user to self-rate).
      - Otherwise attempt 1 → `final:false` with a rule hint. The hint is ``Hint: it's a {masculine|feminine} noun — {le|la} …`` for nouns, or else ``Hint: starts with "{first 2 letters}"``.
      - Attempt 2 → `final:true`, `rating:'again'`, `expected` set.
  - `test/helpers/fake-llm.js`: `fakeLlm({ healthy=true, reply })`, where `reply` is a string, an object, or a function that throws.

- [ ] **Step 1: Failing tests (llm):**
  - with a fake `fetchImpl` returning `{choices:[{message:{content:'<think>x</think>{"correct":true,"hint":""}'}}]}`, `chatJson(..., ['correct','hint'])` resolves `{correct:true, hint:''}`
  - content `'sorry'` rejects with `LlmError`
  - a fetch that never resolves with `timeoutMs: 50` rejects with `LlmError`
  - a 500 response rejects with `LlmError`
- [ ] **Step 2: Failing tests (grade):**
  - `answer:''` on attempt 1 → `final:false`, and the fake LLM receives zero calls
  - a 1-word item wrong on attempt 2 → `{final:true, rating:'again', expected:'chat'}`
  - a sentence item with LLM reply `{correct:true,…}` → `verdict:'correct', gradedBy:'llm'`
  - the same item with an LLM that throws → `verdict:'self', final:true`
  - the same with `healthy:false` → `verdict:'self'`
  - a noun hint contains `feminine` for `gender:'f'`
- [ ] **Step 3: Implement.** The LLM grading system prompt (exact intent):

  > You grade a beginner's French. Reply ONLY with JSON `{"correct":bool,"error_span":string,"error_type":one of [gender,agreement,conjugation,word_order,vocab,spelling,accent,other],"hint":string}`. Accept any natural, grammatical answer that means the same as the English. The hint must not reveal the full answer; max 20 words.

  The user message includes `english`, `expected`, and `learner_answer`.
- [ ] **Step 4: Run** → PASS. **Step 5: Commit** `feat: llm client and graded answer fallback`.

---

### Task 6: Session service + core API + server entry

**Files:**
- Create: `server/session.js`, `server/app.js`, `server/index.js`, `server/routes/session.js`, `server/routes/settings.js`, `server/routes/health.js`, `test/session.test.js`, `test/api.test.js`

**Interfaces:**
- Consumes: Tasks 1–5.
- Produces:
  - `introduceItems(pool, now, tz) -> Promise<Item[]>`
    - Introduces up to `new_per_day − introducedToday` items.
    - Items with `en` non-empty, `kind != 'grammar_drill'`, and no cards yet.
    - Order: built levels first, then `cefr_level, unit, freq_rank nulls last, id`.
    - Creates a `recog` card (due now) and a `prod` card (`delayDays:1`) per item.
    - When the item's unit has a lesson whose drills have no cards, also creates `drill` cards (due now) for those drills.
    - `introducedToday` is counted by `localDay(cards.introduced_at)` for `recog` and drill cards.
  - Until Task 7 replaces it, `phase` is the stub `{ kind: 'none', message: null }`. `stats.llmOnline` is `await llm.health()`, so `buildSession` takes `llm` too: `buildSession(pool, llm, now, config)`.
  - `buildSession(pool, llm, now, config) -> Promise<{ reviews: CardDTO[], newItems: ItemDTO[], lesson: LessonDTO|null, pairs: PairDTO[], activity: 'shadow'|'reading', shadow: ItemDTO[], reading: ReadingDTO|null, phase: PhaseStatus, stats: { dueToday, streak, llmOnline } }>`
    - `reviews`: due cards (excluding ones just introduced), ordered by due, capped at 150. Drill cards are interleaved by sorting on `(due, random)` within the day.
    - `pairs`: 8 trials from the lowest-accuracy sets (unseen sets first).
    - `activity` alternates by local day parity: on odd days it is `reading`, but only when an A2 unit's items have been introduced and an unread reading exists at level ≤ `built_up_to`. Otherwise it is `shadow`.
    - `shadow`: 3 items with `example_fr`, drawn from mastered-or-reviewed items.
  - `CardDTO = { cardId, itemId, direction, kind, prompt, answerLang, audioUrl, exampleFr, exampleEn, gender, pos, lessonSlug }`, where:
    - `prompt` for `recog` is `fr`
    - for `prod` it is `en[0]` plus `pos`/gender cue (`(noun)` …)
    - for `drill` it is the drill `prompt`
  - `recordAnswer(pool, { cardId, answer, attempt, msTaken }, llm, now) -> grade result + { nextDue }`. Writes `review_log` (with `hint_used = attempt > 1`) and updates the card only when `final && rating`.
  - `recordSelfRating(pool, { cardId, rating, answer, msTaken }, now)`: `graded_by:'self'`.
  - `createApp({ pool, llm, config }) -> express.Application`, with routes:
    - `GET /api/session`
    - `POST /api/answer {cardId, answer, attempt, msTaken}`
    - `POST /api/rate {cardId, rating, answer, msTaken}`
    - `GET/PUT /api/settings`
    - `GET /api/health` → `{ db: true, llm: bool }`
    - static `public/`
    - 400 JSON `{error}` on invalid bodies
    - unknown `cardId` → 404
  - `server/index.js`: loadConfig → ensureDatabase → migrate → applySeed when `items` is empty → listen. A DB failure prints `Cannot connect to Postgres at <url with password masked>` and exits 1.

- [ ] **Step 1: Failing tests (`session.test.js`, test DB + fixture seed).** The fixture seed must have ≥ 30 items across 3 units, one lesson with 10 drills, one pair set and one reading.
  - First `introduceItems` at `2026-11-06T01:00Z` returns 12 items and creates 24 recog/prod cards plus that unit's drill cards.
  - A second call the same local day returns `[]`. **Day-boundary case:** a call at `2026-11-06T16:30Z` (00:30 HKT 7 Nov) returns new items.
  - `prod` cards have `due` 24 h after introduction.
  - `recordAnswer` with a correct answer sets `reps=1` and inserts one `review_log` row.
  - A `typo` on attempt 1 inserts a log row but leaves the card unchanged.
  - `verdict:'self'` leaves the card unchanged until `recordSelfRating(...'good')`.
- [ ] **Step 2: Failing tests (`api.test.js`):**
  - Start `createApp(...).listen(0)` and use `fetch`.
  - `GET /api/session` → 200 with keys `reviews,newItems,lesson,pairs,activity,phase,stats`.
  - `POST /api/answer {}` → 400. `POST /api/answer {cardId:999999,…}` → 404.
  - `GET /api/health` with `fakeLlm({healthy:false})` → `{db:true, llm:false}`.
- [ ] **Step 3: Implement.** **Step 4: Run `npm test`** → PASS.
- [ ] **Step 5: Manual check:** `npm start`, then `curl http://localhost:3000/api/health` returns JSON.
- [ ] **Step 6: Commit** `feat: session service, core API, server entry`.

---

### Task 7: Levels, phase warning, placement check

**Files:** Create `server/levels.js`, `server/routes/levels.js`, `test/levels.test.js`. Modify `server/session.js` (fill `phase`) and `server/app.js` (mount).

**Interfaces:**
- Produces:
  - `computeMastery(pool) -> Promise<Array<{ level, total, mastered, pct }>>` for levels A1–C2. Only items with `en` non-empty count; levels with `total 0` give `pct 0`. Upserts `levels_state.mastered_pct`.
  - `phaseStatus(levels, levelsState, settings, now) -> { kind: 'none'|'warn70'|'complete', message: string|null, builtUpTo, nextLevel, phase }` (pure).
    - `complete` when `levelsState[builtUpTo].completed_at`.
    - Otherwise `warn70` when `pct ≥ 0.70` and not dismissed.
    - Messages are the exact copy from Global Constraints.
  - `nextLevel('A2') === 'B1'`; `nextLevel('C2') === null`.
  - Routes:
    - `GET /api/levels` → `{ levels, phase }`
    - `POST /api/phase/dismiss` sets `warned_70_at` and hides the banner. The completion modal can't be dismissed permanently: it reappears on each `GET /api/session` until `settings.phase` changes.
    - `GET /api/placement/:level` → 30 random items at the level, with an even split of `recog`/`prod`, as CardDTO-like objects without answers.
    - `POST /api/placement/:level {answers:[{itemId,direction,answer}]}` grades with `checkAnswer` (accent counts correct) → `{ score, passed }`.
      - When `passed && pct ≥ 0.85`, set `placement_passed_at` and `completed_at`.
      - When `passed` but `pct < 0.85`, set only `placement_passed_at`. `computeMastery` later sets `completed_at` once pct reaches 0.85.
  - Dev only: `POST /api/dev/force-level {level, pct, completed}` is mounted only when `NODE_ENV !== 'production'`, for manual testing.

- [ ] **Step 1: Failing tests:**
  - `phaseStatus` with A2 pct `0.69` → `none`
  - pct `0.70` → `warn70` with message exactly `You're 70% through the last level built (A2). Time to build Phase 2 soon.`
  - after dismiss → `none`
  - `completed_at` set → `complete` with `You've finished all built content (A2). Build Phase 2 (B1) next.`
  - `computeMastery` on a fixture where 2 of 4 A1 items have all cards at stability 25 → A1 pct `0.5`
  - placement with 24/30 correct → `passed:true`; 23/30 → `false`
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS. **Step 5: Commit** `feat: level mastery, phase warnings, placement check`.

---

### Task 8: Lessons, minimal pairs, readings, feedback, chat endpoints

**Files:**
- Create: `server/chat.js`, `server/routes/lessons.js`, `server/routes/pairs.js`, `server/routes/reading.js`, `server/routes/chat.js`, `server/routes/feedback.js`, `test/content-api.test.js`, `test/chat.test.js`

**Interfaces:**
- Produces:
  - `GET /api/lessons` (list with `seen` flag) and `GET /api/lessons/:slug` → `{slug,title,level,bodyMd,drills}`
  - `POST /api/pairs/log {pairId, played, chosen, voice}` → `{correct}`
  - `GET /api/readings/:id` → `{…, words: [{text, known: bool, itemId|null}]}`. Tokenization: split on whitespace/punctuation and match lowercase against `items.fr` that have cards.
  - `POST /api/readings/:id/add-word {text}` creates a `user`-source item when it doesn't exist. The gloss comes from the LLM if online, else `en: []`, so the word is not introduced until a gloss is set via `PUT /api/items/:id`. Returns the item.
  - `POST /api/feedback {screen, context, text}` → 201, rejecting empty text with 400. `GET /api/feedback` lists notes.
  - `roleplayTurn(pool, llm, { sessionId|null, scenarioId, userText }) -> { sessionId, reply_fr, reply_en, correction: { has_error, corrected, error_type, explanation_en } }`. Persists both messages and stores `correction` jsonb on the user message.

    System prompt intent:

    > You are {bot_role_fr} in scenario {setup_en}. Speak simple French at level {user_level}, max 2 sentences. Return JSON `{reply_fr, reply_en, correction:{has_error, corrected, error_type (closed set), explanation_en}}`. Correct minimally; do not rewrite into native style.

    When the LLM is offline → HTTP 503 `{error:'LLM offline'}`.
  - `explainError(llm, { prompt, expected, answer }) -> { explanation_en }` via `POST /api/explain`. Offline → 503.
  - `GET /api/scenarios` reads `seed/scenarios.json` filtered to levels ≤ the user's current level. The current level is the lowest CEFR level whose `levels_state.completed_at` is null, or `A1` when there are no rows.
  - Chat route: `POST /api/chat {sessionId|null, scenarioId, text}` → the `roleplayTurn` result. `GET /api/chat/:sessionId` → `{ messages }`.
  - `PUT /api/items/:id {en: string[]}` sets the gloss of a user-added item (400 when `en` is empty).

- [ ] **Step 1: Failing tests:**
  - `GET /api/lessons/a1-01-etre` returns ≥ 10 drills
  - logging a pair answer where `chosen === played` returns `{correct:true}` and inserts a `pair_log` row
  - reading tokenization marks `bonjour` known after it has cards
  - feedback with empty text → 400
  - `roleplayTurn` with a fake LLM reply stores 2 `chat_messages`, the user one with `correction.error_type === 'gender'`
  - roleplay with an offline LLM → route 503
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS. **Step 5: Commit** `feat: lessons, pairs, readings, feedback, roleplay APIs`.

---

### Task 9: Learner report

**Files:** Create `server/report.js`, `server/routes/report.js`, `scripts/report.js`, `test/report.test.js`, `test/fixtures/review-log.sql`

**Interfaces:**
- Produces:
  - `aggregateReport(pool, { now, tz }) -> ReportData`, where `ReportData` is:
    ```
    { generatedAt, phase, builtUpTo,
      time: { days: [{date, minutes, reviews}], streak, avgMinutes },
      levels: [{level,total,mastered,pct}],
      retention: { target: 0.9, actual },            // share of review_log rows on cards with reps>1 rated good
      accuracyBySkill: { recognition, production, drills, listening, roleplay },
      errorTypes: [{type, count}],                   // desc
      weakGrammar: [{lessonSlug, title, lapses, accuracy}],   // top 10 by lapse rate, min 5 reviews
      leeches: [{fr, en, lapses}],                   // top 50 by lapses
      pairContrasts: [{contrast, trials, accuracy}], // asc accuracy
      voices: [{voice, trials, accuracy}],
      roleplayCorrections: [{error_type, count, examples:[{said, corrected}]}],
      feedback: [{screen, notes:[{ts, text}]}] }
    ```
    `minutes` per day = sum of `ms_taken` (capped at 60 s per review) plus pair trials × 3 s, in local days.
  - `renderReportMarkdown(data, narrative: string|null) -> string`: sections in the order above, with the heading `# Learner report — Phase {phase} ({builtUpTo})` and a final section `## For the Phase {phase+1} spec`. That final section lists the top 5 weak grammar points, the 3 weakest contrasts, and all feedback notes as actionable bullets.
  - `writeReport(pool, llm, { now, tz, dir = 'reports' }) -> { jsonPath, mdPath }`. The narrative comes from the LLM (≤ 250 words, numbers passed in as JSON) when it is online, else `null`.
  - Route: `POST /api/report` → `{ mdPath, jsonPath, markdown }`. Script `npm run report` prints the paths.

- [ ] **Step 1: Failing tests** with the fixture review log (3 local days including a 00:30 HKT review, 2 error types, one leech with 5 lapses, a pair set at 40%, 2 feedback notes):
  - `time.days.length === 3`
  - `streak === 3`
  - `errorTypes[0].type === 'gender'`
  - `leeches[0].lapses === 5`
  - `pairContrasts[0].contrast === 'u/ou'`
  - `feedback` holds both notes
  - the markdown contains `## For the Phase 2 spec`
  - `writeReport` with an offline LLM writes both files and the markdown has no narrative section
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS. **Step 5: Commit** `feat: learner report`.

---

### Task 10: Frontend shell, dashboard, review session

**Files:**
- Create: `public/index.html`, `public/styles.css`, `public/app.js`, `public/api.js`, `public/audio.js`, `public/lib/voices.js`, `public/lib/diff.js`, `public/views/dashboard.js`, `session.js`, `review-card.js`, `new-item.js`, `lesson.js`, `settings.js`, `feedback.js`, `phase.js`, `test/voices.test.js`

**Interfaces:**
- Consumes: the API from Tasks 6–9.
- Produces (frontend):
  - `pickFrenchVoices(voices: {name, lang, localService}[], preferred: string[]) -> voice[]` (pure, in `lib/voices.js`). Filters `lang` starting with `fr`, sorts preferred names first, then names containing `Natural|Google|Online`, then the rest.
  - `audio.js`:
    - `speak(text, { slow=false, voiceIndex })` rotates voices; the slow rate comes from settings.
    - `play(itemDto)` uses `audioUrl` when present, else `speak`.
    - `hasFrenchVoice()`.
  - Hash router views: `#/` dashboard, `#/session`, `#/lessons`, `#/lesson/:slug`, `#/chat`, `#/settings`, `#/feedback`.
  - Keyboard: Enter = check, `1`/`2` = Again/Good on self-rate, Space = play (when the input is not focused, otherwise Ctrl+Space), `S` = slow.
  - `phase.js`:
    - renders the `warn70` banner (dismiss → `POST /api/phase/dismiss`)
    - renders the `complete` modal with a "Generate learner report" button that calls `POST /api/report` and shows the markdown path
    - the modal comes back on every dashboard load while `phase.kind === 'complete'`
  - `feedback.js`: a floating 💬 button on every view; it posts the current hash and card/lesson id as `context`.
  - Dashboard shows the streak, due today, the 7-day forecast (`GET /api/session` stats plus `/api/levels`), mastery bars A1–C2, LLM status, and voice status ("No French voice installed — Settings → Time & language → Speech → Add voices → French").
  - Session runner, in order: lesson card (if any) → new items (show, listen, then test immediately as recog) → reviews → ear training → shadow or reading. A timer shows elapsed time against `session_minutes`. When time is up, the session finishes the current card and skips to ear training.
  - Review card:
    - shows the prompt and plays audio automatically for `recog`
    - on `typo`/`wrong` attempt 1: show the hint and the error span via `diff`, allow a retry
    - on final: show the expected answer, audio and example, with a "Why?" button calling `/api/explain` (hidden when the LLM is offline)
    - `verdict:'self'`: reveal the answer and show Again/Good buttons

- [ ] **Step 1: Failing test** `test/voices.test.js`: given `[{name:'Microsoft Denise Online (Natural)',lang:'fr-FR'},{name:'Microsoft Hortense',lang:'fr-FR'},{name:'Google US',lang:'en-US'}]`, `pickFrenchVoices(v, [])` returns names `['Microsoft Denise Online (Natural)','Microsoft Hortense']`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** `lib/voices.js`, then the remaining frontend files.
- [ ] **Step 4: Run `npm test`** → PASS.
- [ ] **Step 5: Manual browser check** (openchamber browser panel at `http://localhost:3000`):
  - the dashboard renders
  - a session shows a lesson, new items and reviews
  - a wrong answer shows the hint and allows a retry
  - the second miss reveals the answer
  - 🔊 plays
  - the feedback note saves
  - `POST /api/dev/force-level {level:'A2',pct:0.7}` shows the banner
  - `{completed:true}` shows the modal, and the report button writes files in `reports/`
- [ ] **Step 6: Commit** `feat: frontend shell, dashboard, review session, phase UI`.

---

### Task 11: Frontend — ear training, shadowing, reading, role-play

**Files:** Create `public/views/pairs.js`, `shadow.js`, `reading.js`, `chat.js`. Modify `public/views/session.js`.

**Interfaces:**
- Consumes: `/api/pairs/log`, `/api/readings/:id`, `/api/readings/:id/add-word`, `/api/scenarios`, `/api/chat`, and `audio.js`.
- Produces:
  - **Pairs trial:**
    - pick a random word from a group and speak it with a voice different from the previous trial
    - offer the group's words as buttons, plus a replay button
    - log the answer and show ✓/✗, playing both words on ✗
  - **Shadow:** each of 3 sentences:
    - ▶ model (normal, then slow)
    - ● record (MediaRecorder, max 10 s)
    - ▶ mine, then ▶ model again
    - optional "Check what I said" with `SpeechRecognition` `lang='fr-FR'` showing the transcript. Labelled "rough check, not a pronunciation score". Hidden when the API is unavailable.
  - **Reading:** each word is clickable, with unknown words underlined; click → gloss popup + "Add to my cards". 🔊 reads each sentence, and there's a "Show English" toggle.
  - **Chat:** scenario picker, then a message list.
    - Each bot reply has 🔊 and a "Show English" option.
    - Each user message with `has_error` shows the inline correction (`corrected`, `explanation_en`).
    - When the LLM is offline: a disabled state with explanation text.

- [ ] **Step 1: Manual browser check:**
  - 8 pair trials log rows (`select count(*) from pair_log`)
  - recording plays back
  - reading tap-to-add creates an item
  - a role-play turn with a deliberate gender error (`le table`) shows a correction
  - with `LLM_BASE_URL` pointed at a dead port, chat shows the offline state and reviews still work
- [ ] **Step 2: Commit** `feat: ear training, shadowing, reading, roleplay UI`.

---

### Task 12: A1 curated content (units 1–18, ~700 items) + A1 lessons

**Files:** Create `seed/a1/unit-01…18-*.json`, `seed/lessons/a1-*.md` + `.drills.json` (15 lessons), and A1 sets in `seed/minimal_pairs.json`.

**Content requirements:**
- Items follow French frequency order within themes. Survival phrases come first, then function words and top verbs (être, avoir, aller, faire, dire, pouvoir, vouloir, savoir, venir, voir).
- Every noun has gender. Every item has a natural `example_fr` (≤ 10 words, A1 vocabulary) and `example_en`. `en` lists all common glosses.
- Units:

  | # | Unit |
  |---|---|
  | 1 | greetings & politeness |
  | 2 | être & identity |
  | 3 | articles & classroom nouns |
  | 4 | avoir & family |
  | 5 | numbers 0–100 |
  | 6 | -er verbs & daily routine |
  | 7 | negation & common adjectives |
  | 8 | questions |
  | 9 | food & drink |
  | 10 | aller, places & the city |
  | 11 | time, days, months, dates |
  | 12 | faire, weather & hobbies |
  | 13 | home & furniture |
  | 14 | clothes & colours (adjective agreement) |
  | 15 | body & health |
  | 16 | possessives & people |
  | 17 | futur proche & plans |
  | 18 | shopping & prices |

- The 15 A1 lessons are:
  - articles & gender
  - être
  - avoir
  - -er present
  - negation
  - questions
  - adjective agreement
  - adjective placement
  - aller + futur proche
  - faire
  - possessives
  - partitive articles
  - prepositions with cities and countries
  - -ir/-re verbs
  - time and dates

  Each has 10–20 drills.
- Minimal-pair sets at A1:
  - u/ou
  - an/on/in
  - é/è
  - le/les
  - de/des/deux
  - silent final consonants

  Each set has ≥ 6 groups.

- [ ] **Step 1: Write the content.**
- [ ] **Step 2: Run `node --test test/seed.test.js`** → PASS. The real-seed validation catches format errors.
- [ ] **Step 3: Spot-check** 30 random items. A separate reviewer subagent checks French accuracy (gender, accents, natural examples) and fixes issues.
- [ ] **Step 4: Commit** `content: A1 units, lessons, minimal pairs`.

### Task 13: A2 curated content (units 19–40, ~800 items), A2 lessons, readings, scenarios

**Files:** Create `seed/a2/unit-19…40-*.json`, 15 `seed/lessons/a2-*`, the A2 minimal-pair sets, `seed/readings/a2-01…20.json`, and the full `seed/scenarios.json` (8 scenarios).

**Content requirements:**
- A2 themes:
  - travel & transport
  - directions
  - restaurant
  - work & jobs
  - school & study
  - health & doctor
  - housing
  - nature & weather
  - feelings
  - past events
  - childhood (imparfait)
  - media & tech
  - sports
  - celebrations
  - shopping & services
  - environment
  - culture
  - relationships
  - money & bank
  - phone & email phrases
  - opinions
  - connectors
- The 15 A2 lessons are:
  - passé composé with avoir
  - passé composé with être
  - past participle agreement
  - imparfait intro
  - passé composé vs imparfait
  - direct object pronouns
  - indirect object pronouns
  - y
  - en
  - reflexive verbs
  - imperative
  - comparatives & superlatives
  - futur simple
  - relative pronouns qui/que
  - expressions of time (depuis, il y a, pendant)
- A2 minimal pairs:
  - e/é
  - eu/œu
  - s/z
  - r
  - liaison
  - passé composé vs présent (*j'ai parlé/je parle*)
- Readings:
  - 20 texts of 80–200 words, using only A1–A2 vocabulary
  - a check script asserts ≥ 95% of tokens match seeded items or a stop list of inflected forms
- Scenarios:
  - café
  - asking directions
  - hotel check-in
  - introducing yourself
  - at the doctor
  - shopping for clothes
  - train station
  - weekend plans

- [ ] **Step 1: Write the content**, plus `scripts/check-readings.js`: it prints per-reading coverage and exits 1 when any reading is < 0.95.
- [ ] **Step 2: Run `node --test test/seed.test.js` and `node scripts/check-readings.js`** → PASS.
- [ ] **Step 3: French accuracy review** by a separate reviewer subagent, as in Task 12.
- [ ] **Step 4: Commit** `content: A2 units, lessons, readings, scenarios`.

---

### Task 14: Importers (Lexique, Tatoeba)

**Files:** Create `scripts/import-lexique.js`, `scripts/import-tatoeba.js`, `server/importers.js`, `test/importers.test.js`, `test/fixtures/lexique-sample.tsv`, `test/fixtures/tatoeba-*.tsv`

**Interfaces:**
- Produces:
  - `parseLexique(tsvText) -> Array<{ lemma, pos, gender, freq }>`
    - Groups by `lemme` + `cgram`, summing `freqlivres + freqfilms2`, then sorts by freq desc.
    - pos mapping: NOM→noun, VER→verb, ADJ→adj, ADV→adv, PRE→prep, CON→conj, PRO*→pron.
    - Rows where `cgram` is `ONO` or `NOM PROPRE`-like are skipped.
  - `assignLevel(rank) -> 'B1'|'B2'|null` for imported lemmas not already curated (a lemma counts as curated when any curated item has the same `fr`): rank ≤ 3000 → B1, ≤ 5000 → B2, else null (skip). Imported items never get A1/A2. That keeps the A2 mastery percentage (and the phase trigger) based on curated content only.
  - `parseTatoebaPairs(fraTsv, engTsv, linksTsv, audioIdsSet) -> Map<fraText, {en, audioUrl|null}>`. The audio URL format is `https://audio.tatoeba.org/sentences/fra/{id}.mp3`.
  - `attachExamples(pool, pairsMap)`:
    - For items without `example_fr`, pick the shortest Tatoeba sentence (4–12 words) that contains the item's `fr` as a whole word.
    - Set `audio_url` on items whose `fr` exactly equals a sentence that has audio.
    - Return the counts.
  - Scripts:
    - Download into `data/` and skip files that already exist.
    - The Lexique URL is `http://www.lexique.org/databases/Lexique383/Lexique383.tsv`.
    - Tatoeba per-language exports come from `https://downloads.tatoeba.org/exports/per_language/` (fra, eng, links, and `sentences_with_audio`).
    - Verify the URLs at implementation time. If one has moved, find the current URL on the site and record it in the README.
    - Glosses for imported lemmas use LLM batches of 50 (`chatJson` returning `{glosses:[{lemma, en:[…]}]}`). When offline, items are inserted with `en: []` and the next run fills them in.
    - Each script prints a summary, and its failure exits 1 without affecting the app.

- [ ] **Step 1: Failing tests on fixtures:**
  - `parseLexique` sums `être` across rows and outranks `chat`
  - `assignLevel(2000) === 'B1'`
  - `assignLevel(6000) === null`
  - `parseTatoebaPairs` maps a fra sentence to its English and builds the audio URL only for ids in the set
  - `attachExamples` picks the shorter of two candidate sentences
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Run `npm run import`** for real. Record the counts. Confirm in psql that `select cefr_level, count(*) from items group by 1` shows B1/B2 rows.
- [ ] **Step 6: Commit** `feat: Lexique and Tatoeba importers`.

---

### Task 15: README, end-to-end verification

**Files:** Create `README.md`. Modify anything the smoke test exposes.

**README contents:**
- Prerequisites: Node 24, Postgres 18, and Chrome or Edge with a French voice.
- `npm install`, `npm run setup`, `npm start`, then open http://localhost:3000. Optional: `npm run import`.
- How a daily session works, in one paragraph with links to the research.
- LLM: what it's used for, how to change `.env`, and what happens offline.
- Keyboard shortcuts.
- **Building the next phase:**
  1. Generate the learner report.
  2. Start a new brainstorming session for Phase N+1, passing the latest `reports/learner-report-*.md` as required input.
  3. Bump `built_up_to`/`phase` in settings once its content is seeded.
- Data licences: Lexique CC BY-SA 4.0, Tatoeba CC BY 2.0 FR.

- [ ] **Step 1: Run `npm test`** → all pass.
- [ ] **Step 2: Fresh-start check.** Drop `french_app`, run `npm start`, and confirm the DB is created, migrated and seeded, and the app serves.
- [ ] **Step 3: Full manual session in the browser,** covering the Task 10/11 checklists, both online and offline LLM.
- [ ] **Step 4: Commit** `docs: README and phase-building guide`.

---

### Task 16: Placement-check screen, gloss editing, README touch-ups (added during execution)

This task was added because spec §10 needs the learner to pass the placement check through the app. Without a screen for it, the A2 completion modal can never appear.

**Files:**
- Create: `public/views/placement.js`, `public/views/my-words.js`
- Modify: `public/app.js` (routes), `public/views/dashboard.js` (entry points), `public/views/reading.js` (link after a glossless add), `server/routes/reading.js` or a new route file (list items that have no gloss), `README.md`, `scripts/setup.js`, and tests as needed

**Interfaces:**
- Consumes:
  - `GET /api/placement/:level` (≤ 30 items without answers)
  - `POST /api/placement/:level {answers:[{itemId,direction,answer}]}` → `{score, passed}`
  - `GET /api/levels`
  - `PUT /api/items/:id {en}`
- Produces:
  - **`#/placement/:level`:** one item at a time, typed answers, no feedback until the end. Results show score %, passed/failed against the 80% threshold, and the per-item correct answers.
  - **Dashboard placement button:** shown for the current level once its `mastered_pct ≥ 0.85`, labelled e.g. "Take the A1 placement check".
  - **Level-complete flow:** after a pass, the level is marked complete. If that level is `built_up_to`, the dashboard shows the completion modal the next time it loads.
  - **`GET /api/items/unglossed`:** returns `[{id, fr, cefrLevel, source}]` for `source = 'user'` items with empty `en`. Imported B1–B2 lexique items are excluded, since the importer fills those.
  - **`#/my-words`:** lists those items. Each row has an input for comma-separated meanings and a Save button (`PUT /api/items/:id`). Once saved, the item becomes eligible for introduction.
  - **Reading view:** when a word is added with no meaning, it links to "My words".
- README fixes:
  - Shortcut row: "`Shift+Space` (`Ctrl+Shift+Space` while typing) or `S` when not typing".
  - "Everything else still works", not "Everything still works except role-play".
  - Document the placement screen and My words.
  - Add a "Not yet verified" note: the online-LLM features and microphone/real voice were only checked with fakes or offline.
- `scripts/setup.js` final message: `Next: npm start`.

- [ ] **Step 1:** Write failing tests:
  - API: `GET /api/items/unglossed` returns only glossless `user` items.
  - Pure helpers, if extracted, e.g. placement result summarising.
- [ ] **Step 2:** Implement, then run `npm test` → PASS.
- [ ] **Step 3:** Manual browser check against a throwaway DB: force A1 to 0.9, take the placement check, pass → A1 completed. Set `built_up_to = A1` in that DB to confirm the modal appears after passing. Then drop the throwaway DB.
- [ ] **Step 4:** Commit `feat: placement-check screen and gloss editing`.
