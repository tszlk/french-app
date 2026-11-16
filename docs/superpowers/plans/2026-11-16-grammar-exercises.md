# Graded Grammar Exercises Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each lesson gets 5–6 textbook exercises, ordered easy → hard, marked on **Check** with a score and rule notes. Their items feed the daily reviews, and the tutor can write fresh **More practice** exercises.

**Architecture:**
- Exercise items stay `items` rows (`kind 'grammar_drill'`) linked to a new `exercises` table. Today's drills become Exercice 1.
- Marking is pure code in `server/exercises/mark.js`, shared by the lesson Check, More practice and the daily reviews. Saving attempts and scheduling live in `server/exercises/store.js`, and the tutor practice in `server/exercises/practice.js`.
- The lesson page gains `public/views/exercises.js`. The review card shows each item's instruction and options.

**Tech Stack:** Node 24 ESM, Express 5, `pg`, `ts-fsrs`, `node:test`, plain browser JS, PostgreSQL. Qwen through the existing OpenAI-compatible client.

**Spec:** `docs/superpowers/specs/2026-11-16-grammar-exercises-design.md`

## Global Constraints

- Node ≥ 24, ESM, no frontend build step, no TypeScript, tests with `node:test`, **no new dependencies**.
- Types (in this order) and their labels:

  | type | label |
  |---|---|
  | `fill` | Fill in the blank |
  | `choice` | Multiple choice |
  | `conjugate` | Conjugate |
  | `transform` | Transform |
  | `fix` | Spot and fix the mistake |
  | `order` | Put the words in order |
  | `translate` | Translate into French |

- Difficulty `level` is 1–3, shown as ★, ★★, ★★★.
- A lesson has 5–6 exercises:
  - Exercice 1 is `fill`, level 1, with ≥ 10 items (`MIN_DRILLS`). Exercises 2+ have 6–10 items.
  - Levels never go down, and the lesson uses ≥ 4 distinct types.
  - `choice` items have 2–4 options.
- `order` items: `prompt` is the tiles in their scrambled order joined with `' / '`, and `options` is that same tile list.
- A prompt is unique **within its CEFR level**, across lessons (the existing rule, required by `items_natural_key`).
- **Never change the prompt or `answer[0]` of an Exercice 1 item.** They are the item's natural key, and changing them orphans the learner's cards.
- The tutor marks a typed answer only when it matches none of the accepted answers and `answers[0]` has ≥ 3 words (`LLM_MIN_WORDS = 3`).
- More practice asks the tutor for 6 items. At least 4 must survive the checks.
- UI copy (exact):
  - heading `Exercice {position} · {stars} · {label}`, score `{score}/{total}`, `Best {best}/{total}`
  - buttons `Check`, `Retry wrong ones`, `Start again`, `I was right`, `I was wrong`, `More practice`
  - disabled button text `Tutor offline`; practice label `Tutor practice — not saved`
  - lesson list badge `{done}/{total} exercises`
- API error copy:
  - tutor offline: the existing 503 `LlmOfflineError`
  - fewer than 4 items survive: 422 `{ "error": "Couldn't make a good exercise — try again." }`
- Seed French uses the straight apostrophe `'`.

## Review Focus

1. **Reseeding over real progress.** After the change, a learner who already has drill cards keeps every card on the same item id. Their items gain `exercise_id`, `note` and `options`. Test in Task 2.
2. **Checking the same exercise twice in a row** (double click, or redoing it). Each Check is its own attempt, but cards that aren't due get no second review. Test in Task 5.
3. **Malformed Check bodies.** Error rules:
   - an `itemId` from another exercise, or the same `itemId` twice → 400
   - items left out → marked as blank (wrong)
   - an `attemptId` belonging to another exercise → 400

   Test in Task 5.
4. **Tutor offline mid-Check, and the page left before self-marking.** The attempt keeps `score = null`, and last/best/done ignore it. Self-marking an item that isn't pending → 400. Test in Task 5.
5. **Typographic input.** All of these must be accepted:
   - a curly apostrophe (`n’ai`), NBSP or NNBSP before `?`
   - a capitalised first word, a final period
   - `oe` for `œ`

   This applies to typed answers and to order tiles. Test in Task 3.

---

## File Map

```
migrations/006_exercises.sql             exercises, attempts, item/card columns (Task 1)
server/exercises/shape.js                types, per-item shape rules (Task 1)
server/seed.js                           load/validate/apply exercises (Task 2)
server/known-words.js                    known words from exercise items (Task 2)
scripts/validate-seed.js                 validate seed/ without a database (Task 2)
server/exercises/mark.js                 marking one item (Task 3)
server/grade.js                          drill cards: strict accents, tutor check, rule-note hint (Task 3)
server/session.js                        Exercice 1 only, quota, card DTO, rateDrillItem (Task 4)
server/levels.js                         mastery ignores Exercises 2+ (Task 4)
server/exercises/store.js                lesson exercises, Check, self marks (Task 5)
server/routes/lessons.js, exercises.js   API (Tasks 5, 6)
server/exercises/practice.js             More practice (Task 6)
scripts/check-exercises.js               blind tutor check of curated items (Task 7)
public/lib/exercises.js                  pure UI helpers (Task 8)
public/views/exercises.js, lesson.js     lesson page (Task 8)
public/views/review-card.js              instruction and options in reviews (Task 8)
seed/lessons/*.exercises.json            content (Tasks 2, 9–14)
```

---

### Task 1: Schema and item shape rules

**Files:**
- Create: `migrations/006_exercises.sql`, `server/exercises/shape.js`, `test/shape.test.js`

**Interfaces:**
- Produces:
  - `EXERCISE_TYPES: string[]` (Global Constraints order)
  - `itemShapeErrors(type: string, item: { prompt, answer, note, options? }): string[]`: short messages without a location, empty when valid.
  - `wordsOf(text: string): string[]`: `normalize(text, { lang: 'fr' })` from `server/grader.js`, split on spaces. It's used to compare `order` tiles with an answer.

- [ ] **Step 1: Write the migration**

The `exercises` table, the `exercise_attempts` table and the `items` columns are exactly as in spec §3.2, with these changes:
- `exercise_attempts` has `correct int not null default 0` and `pending int[] not null default '{}'`. These are the item ids still awaiting a self mark.
- `alter table cards add column from_exercise boolean not null default false`.

- [ ] **Step 2: Write failing tests in `test/shape.test.js`**

One test per rule, each asserting `itemShapeErrors(...)` matches a regex, and a valid item of every type returns `[]`:
- missing prompt, answer `[]`, missing `note` → `/prompt/`, `/answer/`, `/note/`
- `fill` or `conjugate` without `___` → `/___/`
- `choice` with 1 or 5 options → `/2–4 options/`; with an answer not among the options → `/one of its options/`; with 2 answers → `/exactly one answer/`
- `order` with tiles `['ne','je','travaille']` and answer `Je ne travaille pas.` → `/tiles/`
- `order` whose prompt isn't `options.join(' / ')` → `/prompt/`
- `order` with tiles `['pas','ne','Je','travaille']` and answer `je ne travaille pas` → `[]` (case and end punctuation ignored)
- `fix` whose prompt equals an answer after normalising → `/mistake/`

- [ ] **Step 3: Run** `node --test test/shape.test.js`. Expected: FAIL (module not found).

- [ ] **Step 4: Implement `server/exercises/shape.js`.** Every answer of an `order` item must have the same multiset of `wordsOf` as the tiles.

- [ ] **Step 5: Run** `npm test`. Expected: all pass, and the migration applies to the test database.

- [ ] **Step 6: Commit** `feat: exercises schema and item shape rules`

---

### Task 2: Seed format `.exercises.json`

**Files:**
- Modify: `server/seed.js`, `server/known-words.js`, `test/seed.test.js`, `test/known-words.test.js`, `test/check-readings.test.js` (fixture shape only), `test/content-api.test.js` (drill assertions → exercises; finished in Task 5)
- Create: `scripts/validate-seed.js`
- Replace in `test/fixtures/seed/lessons/` and `test/fixtures/seed-few-drills/lessons/`: `*.drills.json` → `*.exercises.json`
- Replace all 30 `seed/lessons/*.drills.json` → `*.exercises.json` (mechanical, Exercice 1 only)

**Interfaces:**
- Consumes: `EXERCISE_TYPES`, `itemShapeErrors` (Task 1).
- Produces:
  - Loaded lessons have `exercises: [{ type, level, instruction, items: [{ prompt, answer: string[], note, en?, options? }] }]`, read from `<slug>.exercises.json` (missing file → `[]`). `lesson.drills` is gone.
  - `applySeed` counts gain `exercises`, and `removed` gains `exercises`.
  - Item rows: `exercise_id`, `options` (null unless `choice`/`order`), `note`, `en = item.en ? [item.en] : []`.
  - `knownWords(seed)` adds exercise item prompts (except `translate`), answers and options.

- [ ] **Step 1: Convert the fixtures and write failing tests**

`test/fixtures/seed/lessons/a1-01-etre.exercises.json` is a valid lesson:
- Exercice 1 is the current 10 drills as `fill` items, each with a `note`.
- Then add `choice`★ (6), `conjugate`★★ (6), `transform`★★ (6) and `translate`★★★ (6): 5 exercises, 4+ types.

`seed-few-drills` becomes a lesson valid in every way except that Exercice 1 has 9 items.

In `test/seed.test.js`:
- **Fixture shape:** the fixture loads 5 exercises. `exercises[0]` is `{ type: 'fill', level: 1 }` with 10 items.
- **`seed-few-drills`:** gives exactly one error, matching `/Exercice 1.*at least 10 items/`.
- **Structural checks:** each of these breaks the fixture and gives exactly one error:
  - 4 exercises → `/5–6 exercises/`
  - first exercise `choice` → `/Exercice 1 must be fill/`
  - levels 1,1,3,2,3 → `/level must not go down/`
  - only 3 distinct types → `/at least 4 types/`
  - an exercise 2 with 5 items → `/6–10 items/`
  - an item without note → `/Exercice 3 item 2: .*note/`
  - a prompt repeated across two lessons of the level → `/duplicate prompt/`
- **Natural key preserved:** apply the old-style seed (insert the 10 drill items as today, no `exercise_id`), add a `drill` card to one, then `applySeed` the new fixture. The card's `item_id` is unchanged, and that item now has `exercise_id`, `note` and `options` null.
- **Exercise rows:** `exercises` rows exist with positions 1–5. Applying the seed twice changes nothing.
- **Prune:** removing exercise 5 from the seed deletes it (`removed.exercises: 1`) unless one of its items has a card, in which case it stays.
- Update the existing count assertions to the fixture's item total.
- `the real seed/ directory is valid` gets `{ todo: 'until the content batches (Tasks 9–14) land' }`.

In `test/known-words.test.js`: lesson items contribute prompt and answer tokens, and a `translate` prompt's English words do not.

- [ ] **Step 2: Run** `node --test test/seed.test.js test/known-words.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement**

`loadLessons`, `validateLessons`:
- location strings `${file}: Exercice ${n}` and `${file}: Exercice ${n} item ${m}`
- item rules from `itemShapeErrors`
- the level-wide prompt map kept

`applySeed`:
- upsert exercises on `(lesson_slug, position)` returning `id`
- `UPSERT_ITEM` gains `exercise_id`, `options` and `note` (`$14–$16`, also set in `do update`); unit items pass nulls
- after `pruneSeed`'s item delete, delete exercises not in the seed whose items have no cards

`knownWords`: as in Interfaces.

`scripts/validate-seed.js [substring]`: loads `seed/`, prints the errors whose text contains the optional substring (or `ok`), and exits 1 on errors.

- [ ] **Step 4: Convert the real seed**

For every `seed/lessons/*.drills.json`, write `<slug>.exercises.json` as `[{ type: 'fill', level: 1, instruction: 'Complete each sentence.', items: drills.map(({ prompt, answer, en }) => ({ prompt, answer, en, note: '' })) }]`, then delete the `.drills.json`. Use a throwaway `node -e` snippet; don't commit a script.

Run `node scripts/validate-seed.js`. Expected: errors only about exercise counts, types and notes. No load errors and no duplicate-prompt errors.

- [ ] **Step 5: Run** `npm test`. Expected: all pass, with the real-seed test reported as todo, and `check-readings` coverage unchanged.

- [ ] **Step 6: Commit** `feat: lesson exercises in the seed`

---

### Task 3: Marking one item

**Files:**
- Create: `server/exercises/mark.js`, `test/mark.test.js`
- Modify: `server/grade.js`, `test/grade.test.js`

**Interfaces:**
- Consumes: `checkAnswer`, `normalize` (`server/grader.js`), `LlmError` (`server/llm.js`), `ERROR_TYPES` (`server/grade.js`; move it to `mark.js` and re-export it from `grade.js` to avoid a cycle).
- Produces:
  - `markItem({ type, instruction, item: { prompt, answers: string[], note }, answer: string, llm }): Promise<Mark>`
  - `Mark = { verdict: 'correct'|'wrong'|'self', rating: 'good'|'hard'|'again'|null, diff, errorType: string|null, errorSpan: string|null, gradedBy: 'rule'|'llm'|'self' }`. `rating` is null only for `self`.
  - `exerciseLlmGrade(llm, { instruction, prompt, note, answers, answer }): Promise<{ correct: boolean, errorType, errorSpan }>`. It throws `LlmError` when the tutor fails.

- [ ] **Step 1: Write failing tests in `test/mark.test.js`** (with `fakeLlm`)

- `fill` `pas` → correct/good, and no LLM call.
- `fill` `mangé` for `mange` → wrong/again, `errorType 'accent'`, with a diff.
- `transform` `Je n'ai pas de chein.` → correct/hard (typo), and no LLM call.
- `transform` with typographic input. All of these are correct with no LLM call (Review Focus 5):
  - `je n’ai pas de chien` (curly apostrophe, lowercase, no period)
  - `Tu n'as pas de chien\u202F?`
  - `Il a un coeur` for `Il a un cœur`
- `choice` `de` for `un` → wrong. `choice` `Un` → correct.
- `order` `je ne pas travaille` → wrong with no LLM call, even though it is 4 words.
- `translate` with an unmatched 3+ word answer:
  - the fake replies `{correct:true}` → correct/good, `gradedBy 'llm'`
  - the fake replies `{correct:false, error_type:'word_order', error_span:'pas ne'}` → wrong/again with those fields
  - `healthy:false` → self, `rating null`, `gradedBy 'self'`
  - the fake throws `LlmError` → self
- The LLM's user message JSON holds `instruction`, `prompt`, `note`, `accepted` and `learner_answer`.
- An empty answer → wrong/again, with no LLM call.

- [ ] **Step 2: Add failing tests to `test/grade.test.js`** (drill cards in reviews)

- A drill `{ kind:'grammar_drill', fr:'mange', note:'…' }` answered `mangé` on attempt 1 → `final:false`, `hint` equal to the note, `errorType:'accent'`.
- The same on attempt 2 → `final:true`, `rating:'again'`.
- A word card answered with only an accent wrong is still `good` (unchanged).
- A drill with 3+ word `fr` and an `instruction` routes to `exerciseLlmGrade`. Assert this through the fake's logged system prompt.

- [ ] **Step 3: Run** `node --test test/mark.test.js test/grade.test.js`. Expected: FAIL.

- [ ] **Step 4: Implement `server/exercises/mark.js`**

- **Typed types:**
  - `correct` → good
  - `typo` → `correct` with rating hard
  - `accent` → wrong/again with `errorType: 'accent'`
  - `empty` → wrong/again
  - `wrong` → the tutor when `answers[0]` has ≥ 3 words, otherwise wrong/again
- **`choice`/`order`:** only `correct` counts.
- **Tutor verdict:** correct → good with `diff: null`; incorrect → again.
- **System prompt (exact):**

  > You mark a beginner's French grammar exercise. Reply ONLY with JSON {"correct":bool,"error_span":string,"error_type":one of [${ERROR_TYPES}]}. correct is true only if the learner's answer is grammatical French that follows the instruction and the rule, and means the same as the accepted answers. Accents count.

  Call it with `temperature: 0.2`.

- [ ] **Step 5: Change `gradeAnswer` in `server/grade.js` for `item.kind === 'grammar_drill'`**

- `accent` takes the wrong path, with `errorType 'accent'`.
- With `item.instruction` set, the LLM step calls `exerciseLlmGrade(llm, { instruction: item.instruction, prompt: item.prompt, note: item.note, answers: [item.fr, ...item.alt_fr], answer })`.
- The attempt-1 hint is `item.note ?? ruleHint(...)`.

Everything else stays the same.

- [ ] **Step 6: Run** `npm test`. Expected: all pass.

- [ ] **Step 7: Commit** `feat: exercise marking with strict accents and rule notes`

---

### Task 4: Session and levels

**Files:**
- Modify: `server/session.js`, `server/levels.js`, `test/session.test.js`, `test/levels.test.js`

**Interfaces:**
- Consumes: migration columns (Task 1).
- Produces:
  - `rateDrillItem(client, { itemId, rating, answer, correct, errorType, gradedBy }, now): Promise<'created'|'reviewed'|'not_due'>`
    - no `drill` card → insert one (`from_exercise = true`, `newCardState(now)`), then review and log it: `'created'`
    - card `due <= now` → review and log: `'reviewed'`
    - otherwise nothing: `'not_due'`
    - logs with `hint_used false` and `ms_taken null`
  - The card DTO gains `exerciseType`, `instruction` and `options` (null for non-exercise cards). `loadCard` also returns `note`, `instruction` and `options`. Both join `exercises` on `items.exercise_id`.

- [ ] **Step 1: Write failing tests**

In `test/session.test.js`:
- **Exercice 1 only:** a unit whose lesson has exercises 1 and 2 → `introduceItems` creates `drill` cards only for exercise-1 items.
- **Quota:** with `new_per_day = 12` and 12 `from_exercise` drill cards introduced today, `introduceItems` still introduces new words.
- **`rateDrillItem`:**
  - creates and logs on the first call
  - returns `'not_due'` on an immediate second call, with no extra `review_log` row
  - returns `'reviewed'` for a card with `due` in the past
- **Review DTO:** a due drill card from a `choice` exercise carries `instruction` and `options`.

In `test/levels.test.js`: an exercise-2 item with `en` and no card doesn't change `computeMastery`'s `total`, but an exercise-1 item still counts.

- [ ] **Step 2: Run** `node --test test/session.test.js test/levels.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement**

`introduceItems`:
- The drill query adds `join exercises e on e.id = d.exercise_id and e.position = 1`.
- The introduced-today count adds `and not from_exercise`.

`insertCard` takes `{ fromExercise = false }`. Then `rateDrillItem`, the DTO fields and the `loadCard` join.

`levels.js`:
- ``COUNTED = `cardinality(i.en) > 0 and coalesce((select e.position from exercises e where e.id = i.exercise_id), 1) = 1` ``
- `PLACEABLE` builds on it as now.

- [ ] **Step 4: Run** `npm test`. Expected: all pass, including the existing session and report tests.

- [ ] **Step 5: Commit** `feat: exercise items in the session and level mastery`

---

### Task 5: Lesson exercises, Check and self marks

**Files:**
- Create: `server/exercises/store.js`, `server/routes/exercises.js`, `test/exercises-api.test.js`
- Modify: `server/routes/lessons.js`, `server/app.js` (mount `exercisesRoutes(deps)`), `test/content-api.test.js`

**Interfaces:**
- Consumes: `markItem` (Task 3), `rateDrillItem`, `withTransaction` and `NotFoundError` (`server/session.js`), `BadRequestError` (`server/levels.js`).
- Produces:
  - `lessonExercises(pool, slug): Promise<ExerciseDto[]>`, with `ExerciseDto = { id, position, type, level, instruction, last, best, total, items: [{ itemId, prompt, options, en }] }`.
    - `last` and `best` are scores of attempts with `score` not null (null if none), and `total` is the item count.
    - `en` is null for `translate` items.
  - `lessonProgress(pool): Promise<Map<slug, { done, total }>>`
  - `checkExercise(pool, llm, { exerciseId, answers, attemptId? }, now): Promise<{ attemptId, score, total, best, results: [{ itemId, verdict, expected, accepted, diff, errorType, note }] }>`
  - `markSelf(pool, { attemptId, marks: [{ itemId, right }] }, now): Promise<{ score, total, best }>`
  - Routes as in spec §6. `GET /lessons/:slug` also returns `llmOnline: llm.cachedHealth()`.

- [ ] **Step 1: Write failing tests in `test/exercises-api.test.js`** (pattern of `content-api.test.js`: fixture seed, `fakeLlm`, real server)

- **GET lesson:** `GET /api/lessons/a1-01-etre` returns 5 exercises in order, with no `answer`, `note` or `fr` anywhere in the JSON (`assert.doesNotMatch(JSON.stringify(body), /"note"|"answer"/)`), and `en` null on translate items.
- **Check:** all right but one → `score total-1`, one `wrong` result with its `note` and `expected`. Each item gets a `drill` card with `from_exercise`, and there is one `review_log` row per item.
- **Retry:** with the returned `attemptId` and corrected answers → results all correct, `score` unchanged, and no new `review_log` rows or attempts.
- **Twice in a row** (Review Focus 2): a second Check without `attemptId` → a new attempt, and no new `review_log` rows (cards not due).
- **Bad bodies** (Review Focus 3):
  - an `itemId` from exercise 2 → 400
  - a duplicated `itemId` → 400
  - an `attemptId` of another exercise → 400
  - an unknown exercise → 404
  - omitted items are marked wrong
- **Self** (Review Focus 4): with the tutor offline, a translate exercise with unmatched answers → `score: null` and those items `verdict 'self'`.
  - `GET` lesson shows `last: null`, and the list's `done` excludes it.
  - `POST /api/exercise-attempts/:id/self` with all marks → score saved, and those items scheduled.
  - Marking an item that isn't pending → 400.
- **Lesson list:** `GET /api/lessons` → `exercisesDone` / `exercisesTotal`.

In `test/content-api.test.js`, replace the drill assertions with `exercises.length === 5` and `exercises[0].items.length >= 10`.

- [ ] **Step 2: Run** `node --test test/exercises-api.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement**

Mark all items before opening the transaction, since tutor calls are slow, and run the marks with `Promise.all`. Then, in one transaction:
- insert the attempt with `correct`, `pending` (the self item ids), `total`, and `score = pending.length ? null : correct`
- call `rateDrillItem` for each non-self item

A retry runs `markItem` only and writes nothing.

`markSelf`:
- locks the attempt row
- applies `rateDrillItem` with `good`/`again` and `gradedBy 'self'`
- updates `correct` and `pending`, and sets `score` when `pending` is empty

- [ ] **Step 4: Run** `npm test`. Expected: all pass.

- [ ] **Step 5: Commit** `feat: exercise Check, scores and self marks`

---

### Task 6: More practice

**Files:**
- Create: `server/exercises/practice.js`, `test/practice.test.js`
- Modify: `server/routes/exercises.js`

**Interfaces:**
- Consumes: `askTutorJson` (`server/readings/tutor.js`), `itemShapeErrors`, `markItem`, `checkAnswer`, `config.llm.generationTimeoutMs`.
- Produces:
  - `defaultPracticeType(stats: { type, level, position, best, total }[]): string`
    - the type whose lowest `best/total` over its attempted exercises is smallest
    - ties go to the higher level, then the later position
    - with nothing attempted, the last exercise's type
  - `answerBlind(llm, { type, instruction, items: { prompt, options }[] }): Promise<string[]>`: one answer per item, `''` where missing.
  - `makePractice(pool, llm, { slug, type?, timeoutMs }): Promise<{ type, instruction, items: [{ prompt, options, answer, note, en }] }>`. It throws `PracticeError` (status 422, `expose`, exact copy) when fewer than 4 items survive, and `LlmOfflineError` when the tutor is offline.
  - `GET /lessons/:slug` gains `practiceType: defaultPracticeType(stats)`, used to preselect the type in the UI.
  - Routes `POST /lessons/:slug/practice` and `POST /practice/check`. The check marks each item with `markItem` and returns `{ results }` in the Task 5 result shape, without `itemId`.

- [ ] **Step 1: Write failing tests in `test/practice.test.js`**

- `defaultPracticeType` covers the three rules above, and `GET /api/lessons/a1-01-etre` returns its pick as `practiceType`.
- **Dropping items.** The fake returns 6 items, one malformed (`fill` without `___`), and the blind answers disagree on one more → 4 items returned.
- **Too few survive:** 3 survivors → 422 with the exact copy, through the route.
- **Offline:** tutor offline → 503.
- **Prompt content:** the generation prompt contains the lesson Markdown and two curated items of the requested type. The blind-answer message contains no `answer` or `note`.
- **Practice check:** `POST /api/practice/check` marks without writing any rows (counts of `exercise_attempts` and `review_log` unchanged).

- [ ] **Step 2: Run** `node --test test/practice.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement**

**Generation prompt.** System prompt, with `temperature 0.7` and `timeoutMs`:

> You write French grammar exercises for an English-speaking learner. Write 6 new items of the given type that practise the lesson's rules, at the lesson's level. Reply ONLY with JSON {"items":[{"prompt":string,"answer":[accepted answers, model first],"note":the rule in one sentence,"options":[strings] or null,"en":English translation or null}]}.

The user message holds the lesson Markdown, the type, its instruction, and the two model items as JSON.

**Blind answers.** System prompt, with `temperature 0`:

> Answer each item of this French exercise. Reply ONLY with JSON {"answers":[one answer per item, in order]}. Give one complete answer per item: no brackets, slashes or alternative forms.

**Choosing items.** An item is kept when `itemShapeErrors` is empty and `checkAnswer(blind, item.answer, { lang: 'fr' }).verdict === 'correct'`. Return the first 6 kept.

- [ ] **Step 4: Run** `npm test`. Expected: all pass.

- [ ] **Step 5: Commit** `feat: tutor More practice`

---

### Task 7: Exercise check script

**Files:**
- Create: `scripts/check-exercises.js`, `test/check-exercises.test.js`
- Modify: `package.json` (`"check:exercises": "node scripts/check-exercises.js"`)

**Interfaces:**
- Consumes: `answerBlind` (Task 6), `loadSeed`, `checkAnswer`, the LLM client built as in `server/index.js`.
- Produces: `checkExercises(seed, llm): Promise<{ file, exercise: number, prompt, expected: string[], tutor: string }[]>`, with one `answerBlind` call per exercise.

- [ ] **Step 1: Write failing tests.** With `fakeLlm` returning the right answers except one:
  - `checkExercises` on the fixture seed returns exactly that one mismatch, with its file and exercise number
  - no file under the fixture dir changes (compare `stat.mtimeMs` before and after)

- [ ] **Step 2: Run** `node --test test/check-exercises.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement.** `main` prints each mismatch as `{file} Ex {n}: {prompt} — key {expected} / tutor {tutor}`, then a summary line, and sets `process.exitCode = 1` on mismatches.

- [ ] **Step 4: Run** `npm test`. Expected: all pass.

- [ ] **Step 5: Commit** `feat: npm run check:exercises`

---

### Task 8: Lesson page and review card

**Files:**
- Create: `public/lib/exercises.js`, `public/views/exercises.js`, `test/exercises-lib.test.js`
- Modify: `public/views/lesson.js`, `public/views/review-card.js`, `public/styles.css`, `README.md`

**Interfaces:**
- Consumes: the API from Tasks 5–6.
- Produces (`public/lib/exercises.js`, pure):
  - `TYPE_LABELS`
  - `stars(level): string`
  - `exerciseHeading({ position, level, type }): string`
  - `tiles(options) → { tiles, placed: [] }`, `placeTile(state, i)`, `removeTile(state, k)`, `tileAnswer(state): string` (placed tiles joined with `' '`)
  - `reviewOptionsLine(card): string | null`: `(un / de / du)` for `choice`, the prompt is already the tiles for `order`, null otherwise.

- [ ] **Step 1: Write failing tests in `test/exercises-lib.test.js`**

- `exerciseHeading({position:3, level:2, type:'conjugate'}) === 'Exercice 3 · ★★ · Conjugate'`
- placing tiles 2 then 0 then removing the first placed tile leaves `[0]` placed, and a placed tile can't be placed twice
- `tileAnswer` joins in placed order
- `reviewOptionsLine` returns `(un / de / du)` for a choice card and null for the others

- [ ] **Step 2: Run** `node --test test/exercises-lib.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement the lib, then the views as in spec §7**

`exerciseSection`:
- Enter moves to the next input, and on the last one presses Check.
- Check is disabled while its request runs.
- On a failed request, the answers stay and a `toast(err.message, 'error')` appears.

After Check, each item shows:
- ✓ or ✗, with the diff rendered by `diffHtml`
- for a wrong item: `Answer` with the expected answer, and the rule note
- for a self item: `I was right` / `I was wrong`

`Retry wrong ones` re-enables only the wrong items and sends `attemptId`. `Start again` resets everything.

`practiceSection`:
- a type select defaulting to the server's pick
- `More practice`, disabled with the text `Tutor offline` when `lesson.llmOnline === false`
- a generated exercise is marked through `/practice/check`, under `Tutor practice — not saved`

`lessonListView` shows the `{done}/{total} exercises` badge.

`review-card.js` for drill cards:
- the eyebrow is `card.instruction ?? 'Fill the gap'`
- `reviewOptionsLine` appears under the prompt
- `frenchFor` returns `expected` itself for `transform`, `fix`, `order` and `translate`

README: replace the lesson-drills paragraph with the exercises, marking, Check → reviews, and `npm run check:exercises`.

- [ ] **Step 4: Run** `npm test`. Expected: all pass.

- [ ] **Step 5: Check by hand.**

  1. Run `npm run seed` on a scratch database copy, or the dev database with its progress backed up.
  2. Run `npm start`.
  3. Open `#/lesson/a1-01-etre` in the browser panel.
  4. Do one exercise of each type, including tiles and a wrong answer with its note. Retry, then Start again.
  5. Open a session and confirm a drill card shows its instruction.

  Expected: no console errors in `browser.snapshot`, at desktop and mobile widths.

- [ ] **Step 6: Commit** `feat: graded exercises on the lesson page`

---

### Tasks 9–14: Exercise content (one task per batch of 5 lessons)

| Task | Lessons |
|---|---|
| 9 | `a1-01` … `a1-05` |
| 10 | `a1-06` … `a1-10` |
| 11 | `a1-11` … `a1-15` |
| 12 | `a2-01` … `a2-05` |
| 13 | `a2-06` … `a2-10` |
| 14 | `a2-11` … `a2-15` |

**Files:** modify `seed/lessons/<slug>.exercises.json` for the batch's lessons. Task 14 also modifies `test/seed.test.js` (it removes the `todo`).

**Content rules:**
- **Read first:** each lesson's `.md`. Every item practises a rule that lesson teaches, and its `note` states that rule in one sentence (≤ 20 words, English, French examples in *italics* not needed).
- **Exercice 1:** add a `note` and a lesson-specific `instruction` to every item. Never change any `prompt` or `answer[0]`. You may add accepted alternatives to `answer`.
- **Exercises 2–6:**
  - pick 4–5 more exercises, 6–10 items each
  - levels never go down; ≥ 4 types per lesson; end with `fix` or `translate` at ★★★
  - fit the type to the rule: `conjugate` for verb lessons, `transform` for negation, questions, pronouns and tenses, `choice` for article and preposition contrasts
- **Item format:**
  - `conjugate` prompts give the cue as `Nous (ne pas / manger) ___ de viande.`
  - `fix` prompts contain exactly one mistake, of the kind the lesson warns about
  - `order` prompts are the tiles joined with `' / '`
  - `translate` prompts are natural English, with all natural French answers listed (at least the *tu*/*vous* and *on*/*nous* variants where the English allows them)
- **Vocabulary and language:**
  - vocabulary at or below the lesson's level
  - natural modern French (France), all accents, straight `'`
  - prompts unique within the level
- **Quality bar** (the learner memorises what you write):
  - correct agreement, conjugation and elision
  - the answer key lists every correct answer a learner could reasonably write

**Steps (per task):**

- [ ] **Step 1:** Write the batch's exercises.
- [ ] **Step 2:** Run `node scripts/validate-seed.js <slug-prefix>` for each lesson. Expected: `ok`. Then run `node scripts/validate-seed.js` and confirm no error names a lesson of this or an earlier batch.
- [ ] **Step 3:** Task 14 only: remove the `todo` from `the real seed/ directory is valid`.
- [ ] **Step 4:** Run `npm test`. Expected: all pass (`check-readings` coverage can only rise).
- [ ] **Step 5:** Commit `content: graded exercises for <first>–<last>`.

---

### Task 15: Tutor check of the curated content

**Files:** modify any `seed/lessons/*.exercises.json` the report flags.

- [ ] **Step 1:** Run `npm run check:exercises` against the live tutor. Save the output to `C:\Users\garyyim\AppData\Local\Temp\opencode\check-exercises.txt`.
- [ ] **Step 2:** For each mismatch, do one of three things:
  - the tutor is right and the key is wrong → fix the key
  - the tutor's answer is also correct → add it to `answer`
  - the tutor is wrong → leave it

  Never change Exercice 1 prompts or `answer[0]`.
- [ ] **Step 3:** Run `node scripts/validate-seed.js`, then `npm test`. Expected: `ok`, and all tests pass.
- [ ] **Step 4:** Commit `content: exercise keys checked against the tutor`. Report the mismatch counts (fixed / alternative added / tutor wrong) to the learner.
