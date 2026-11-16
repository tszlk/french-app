# Graded grammar exercises — design

Date: 2026-11-16. Status: approved in brainstorming, awaiting spec review.

## 1. Goal

Turn each lesson's practice into **graded exercises like a school textbook's**. They train the lesson's grammar rules, not single words.

- **Graded** means two things: the exercises get harder through the lesson (Exercice 1 easy, the last one hardest), and every answer is marked, with a score per exercise.
- Mistakes feed the daily reviews through the existing scheduler. Grammar reviews then test rules, not one-word blanks.

### What the learner asked for

- Textbook-style exercises on the lesson page, focused on grammar and the rules of the language.
- All seven exercise types: fill in the blank, multiple choice, conjugate, transform, spot and fix the mistake, put the words in order, translate into French.
- Answers marked and scored, with exercises ordered easy → hard.
- The new exercises **replace** the one-blank drills everywhere, daily reviews included.
- Curated exercises in the seed, plus **More practice** written by the tutor.
- Marking for **the whole exercise at once**, after **Check**.

### Out of scope

- New lessons, B1–B2 grammar, or changes to the lesson texts (`seed/lessons/*.md`).
- Audio for exercise items.
- Saving tutor-written items, or putting them into reviews.
- Changes to how vocabulary cards (`recog`, `prod`) are graded or scheduled.

### Research basis

This extends rows 4 and 7 of the research table in `2026-11-06-french-app-design.md`:

- **Row 4:** explicit grammar instruction followed by practice (Norris & Ortega 2000; Spada & Tomita 2010).
- **Row 7:** interleaved grammar practice in reviews (Brunmair & Richter 2019; Pan et al. 2019).

Exercises practise one rule at a time. Reviews then mix the items across lessons.

## 2. Exercises in a lesson

Each of the 30 lessons gets **5–6 exercises**, ordered by difficulty. Each exercise has:

| Field | Meaning |
|---|---|
| `type` | `fill`, `choice`, `conjugate`, `transform`, `fix`, `order` or `translate` |
| `level` | difficulty: 1 (★), 2 (★★) or 3 (★★★). Never goes down through the lesson. |
| `instruction` | textbook instruction, in English: *Make each sentence negative.* |
| `items` | the questions. Exercise 1 keeps all of today's drills (10–20); later exercises have 6–10. |

Each item has a `prompt`, accepted `answer`s (first = model answer), a `note` (the rule, in one sentence, shown when the item is marked wrong), an optional `en` translation, and `options` for `choice` and `order`.

| Type | Prompt | Answer | Options |
|---|---|---|---|
| `fill` | `Je ne parle ___ allemand. (not)` | `pas` | — |
| `choice` | `Ce n'est pas ___ stylo.` | `un` | `un`, `de`, `du` (2–4, the answer among them) |
| `conjugate` | `Nous (ne pas / manger) ___ de viande.` | `ne mangeons pas` | — |
| `transform` | `J'ai un chien.` | `Je n'ai pas de chien.` | — |
| `fix` | `Je n'ai pas un chien.` (contains one mistake) | `Je n'ai pas de chien.` | — |
| `order` | the tiles joined with ` / `: `pas / ne / je / travaille` | `Je ne travaille pas.` | the same tiles, in that scrambled order |
| `translate` | `I never drink coffee.` | `Je ne bois jamais de café.` | — |

**Exercise 1** is always `fill`, level 1. Its items are today's drills with the same prompts and answers, so the database sees the same items and their review history is kept. Each one also gets a rule note.

The type sequence changes with the lesson. A typical ladder is fill ★ → choice ★ → conjugate ★★ → transform or order ★★ → fix ★★★ → translate ★★★.

## 3. Data

### 3.1 Seed files

`seed/lessons/<slug>.drills.json` is replaced by `seed/lessons/<slug>.exercises.json`:

```json
[
  { "type": "fill", "level": 1, "instruction": "Complete with the right negative word.",
    "items": [{ "prompt": "Je ne parle ___ allemand. (not)", "answer": ["pas"],
                "en": "I don't speak German.", "note": "ne goes before the verb, pas after it." }] },
  { "type": "transform", "level": 2, "instruction": "Make each sentence negative.",
    "items": [{ "prompt": "J'ai un chien.", "answer": ["Je n'ai pas de chien."],
                "note": "After a negative, un/une/des become de (d' before a vowel)." }] }
]
```

The test fixtures that use `.drills.json` move to the new format.

### 3.2 Migration `006_exercises.sql`

```sql
create table exercises (
  id serial primary key,
  lesson_slug text not null references lessons (slug) on delete cascade,
  position int not null,
  type text not null check (type in ('fill','choice','conjugate','transform','fix','order','translate')),
  level smallint not null check (level between 1 and 3),
  instruction text not null,
  unique (lesson_slug, position)
);

create table exercise_attempts (
  id serial primary key,
  exercise_id int not null references exercises (id) on delete cascade,
  ts timestamptz not null default now(),
  score int,            -- null until every self-marked item is marked
  total int not null,
  correct int not null default 0,          -- items marked right so far
  pending int[] not null default '{}'      -- item ids still awaiting a self mark
);
create index exercise_attempts_exercise_id on exercise_attempts (exercise_id);

alter table items
  add column exercise_id int references exercises (id) on delete set null,
  add column options text[],
  add column note text;

alter table cards add column from_exercise boolean not null default false;
```

`cards.from_exercise` marks the cards created by Check, which don't count towards `new_per_day` (§4.3).

- Exercise items stay `items` rows with `kind 'grammar_drill'` and `pos 'drill'`, as drills are now. `fr` holds the model answer, `alt_fr` the other accepted answers, and `en` the translation or `{}`. Their cards use direction `drill`.
- The seed upserts exercises on `(lesson_slug, position)`. Items upsert on the existing natural key, and the update also sets `exercise_id`, `options` and `note`.
- Pruning works like lessons do now. An exercise the seed no longer has is deleted, unless one of its items has a card. Exercise items without cards are pruned like other curated items.

### 3.3 Seed validation

`npm run seed` rejects a lesson unless:

- it has 5–6 exercises, the first is `fill` at level 1, and levels never go down;
- Exercice 1 has at least 10 items, and every later exercise has 6–10;
- it uses at least 4 different types;
- every item has a prompt, at least one answer and a note, and no prompt repeats within the CEFR level (the existing rule: the prompt is part of the items' natural key);
- every `order` prompt is its tiles joined with ` / `;
- every `fill` and `conjugate` prompt contains `___`;
- every `choice` item has 2–4 options and exactly one answer, which is one of them;
- every `order` item's tiles match the model answer's words exactly, ignoring case and end punctuation;
- every `fix` prompt differs from its answers.

It replaces the old "every lesson has drills" check.

## 4. Marking

Marking happens on the server. The lesson API never sends answers or notes before Check.

### 4.1 One item

Exercise items are marked with the existing `checkAnswer` (`server/grader.js`), with one difference: **accents count**. In grammar, *mange* vs *mangé* or *a* vs *à* is the point.

| `checkAnswer` verdict | Exercise verdict | Review rating |
|---|---|---|
| `correct` | correct | good |
| `typo`, in a `transform`, `fix` or `translate` answer, the one edit (accents counting) inside a word of 5+ letters and not in its last 3 letters. Letters only are counted, and an elided word (*d'*, *l'*, *qu'*) is a word of its own. | correct, with the diff shown | hard |
| any other `typo`: a `fill` or `conjugate` answer, an elided word swapped (*l'eau* / *d'eau*), or the edit in a word's ending, where French grammar lives (*mangez* / *manger*) | wrong, with the diff shown | again |
| `accent` | wrong, with the accent highlighted | again |
| `wrong`, model answer under 3 words | wrong | again |
| `wrong`, model answer of 3+ words | the tutor decides (below) | good / again |
| `empty` | wrong | again |

**Tutor check.** It runs for sentence answers that match none of the accepted ones. The tutor gets the instruction, prompt, rule note, accepted answers and the learner's answer. It replies `{"correct":bool,"error_type":…,"error_span":string}`. Correct means grammatical French that follows the instruction and the rule and means the same as the model answer, with accents counting. If the tutor is offline, fails or times out, the item becomes **self**: the learner sees the model answer and taps **I was right** or **I was wrong**.

`choice` answers are the tapped option. `order` answers are the tiles joined in the tapped order. Both are compared exactly after normalising.

This marking also applies to **drill cards in the daily reviews**. They get the strict accents and the exercise-aware tutor check. On a wrong first attempt, the hint is the item's rule note instead of "starts with …".

### 4.2 Check, score, retry

1. **Check** sends all answers. An item left blank is marked wrong.
2. The server marks every item and creates an attempt. It returns, for each item: verdict, model answer, other accepted answers, diff, error type and rule note. For a wrong item the note is shown.
3. The score is the number of correct items over the total, e.g. **6/8**. While self items are left, the score waits: it is saved when the last one is marked.
4. **Retry wrong ones** clears only the wrong items. Checking again marks them for practice. It saves nothing and doesn't change the score.
5. **Start again** clears the whole exercise. Its next Check is a new attempt.
6. The lesson page shows each exercise's last and best scores. The lesson list shows progress, e.g. *4/6 exercises* (exercises with at least one finished attempt).

### 4.3 Reviews

On an attempt's Check (not on a retry), each item is scheduled through the same FSRS code the review screen uses:

- If the item has no `drill` card, one is created and the rating from §4.1 is applied at once.
- If the card exists and is due, the rating is applied and logged in `review_log` (`graded_by` `rule`, `llm` or `self`).
- If the card exists and isn't due yet, nothing is logged. Repeating an exercise the same day can't inflate the schedule.

Self items are scheduled when the learner marks them.

**New-word quota.** `new_per_day` keeps counting `recog` cards and the drill cards of Exercice 1, as now. Cards created by Check don't count, so lesson exercises never block new words.

**Review card.** A drill card's DTO gains `instruction` and `options`. The review card shows the instruction above the prompt. Options appear as text: *(un / de / du)* for choice, *pas / ne / je / travaille* for order. The learner types the answer, so the review card's input stays as it is.

**Level mastery.** Items of Exercises 2–6 don't count towards a level's mastered % (`server/levels.js`). Otherwise the ~750 new items, which only get cards once you do them, would hold back level completion.

**Daily session.** When a unit opens, `introduceItems` creates drill cards only for the items of each lesson's **Exercice 1**, as it does now for drills. Items of Exercises 2–6 join the reviews once checked on the lesson page.

## 5. More practice

At the bottom of the lesson page, **More practice** writes a fresh exercise of 6 items.

- **Type picker:** the lesson's types. The default is the type with the lowest best-score ratio. Ties go to the higher level. With no attempts yet, the default is the last exercise's type.
- **Prompt:** the tutor gets the lesson's Markdown, the type, its instruction and two curated items of that type from the lesson as models. It returns items in the seed format (§3.1). It reuses `askTutorJson` and the generation timeout from the reading library.
- **Checks before showing:**
  1. **Shape:** each item must pass the §3.3 rules for its type. Items that fail are dropped.
  2. **Blind answer:** a second tutor call answers the surviving items without the answers. An item is dropped unless `checkAnswer` (strict accents) marks the blind answer correct against the item's answers.
  3. If fewer than 4 items survive: *Couldn't make a good exercise — try again.*
- **Marking** works as in §4.1, but nothing is saved: no attempt, no score, no cards.
- **Tutor offline:** the button is disabled and reads *Tutor offline*.

## 6. API

| Route | Change |
|---|---|
| `GET /lessons` | Each lesson gains `exercisesDone` and `exercisesTotal`. |
| `GET /lessons/:slug` | `drills` is replaced by `exercises: [{ id, position, type, level, instruction, last, best, total, items: [{ itemId, prompt, options, en }] }]`, with no answers or notes. `en` is left out for `translate` items, whose prompt is the English. |
| `POST /exercises/:id/check` | Body `{ answers: [{ itemId, answer }], attemptId? }`. Without `attemptId` it creates an attempt and schedules (§4.3). With `attemptId` it only marks (a retry). Returns `{ attemptId, score, total, best, results: [{ itemId, verdict, expected, accepted, diff, errorType, note }] }`, with `score` null while self items are left. |
| `POST /exercise-attempts/:id/self` | Body `{ marks: [{ itemId, right }] }`. Schedules those items and, once all are marked, saves the score. Returns `{ score, total, best }`. |
| `POST /lessons/:slug/practice` | Body `{ type? }`. Returns `{ type, instruction, items }` with answers and notes, since nothing is saved. Returns 503 if the tutor is offline and 422 if fewer than 4 items survive. |
| `POST /practice/check` | Body `{ type, instruction, items: [{ prompt, options, answer, note, given }] }`. Marks as in §4.1 and saves nothing. |

## 7. Lesson page

`public/views/lesson.js`: `drillList` is replaced by one section per exercise:

- **Heading:** *Exercice 3 · ★★ · Conjugate*, the instruction, and *Best 7/8* once attempted.
- **Items:** numbered, with an input for each typed type. `choice` uses option buttons (`aria-pressed`). `order` uses tiles: tap a tile to add it to the answer line, tap a placed tile to remove it.
- **Keys:** Enter in an input moves to the next item, and on the last item it presses Check.
- **After Check:** ✓ or ✗ beside each item, the diff for typos and accents, the model answer and the rule note on wrong items, the score, then **Retry wrong ones** and **Start again**. Self items show the model answer with **I was right** / **I was wrong**.
- **More practice** follows the last exercise: a type picker and a button. The generated exercise renders and marks like the others, labelled *Tutor practice — not saved*.

The lesson text, the session's lesson step and **Mark as read** are unchanged.

## 8. Content

About 1,000 items: 30 lessons with about 25 new items each on top of their current drills, plus a rule note on every drill. The items are written in batches of lessons, following the content rules (`.superpowers/sdd/2026-11-06-french-app-phase1/content-rules.md`): A1–A2 vocabulary from each lesson's level, natural sentences, and English that matches the French.

**Reading coverage.** `server/known-words.js` reads its words from the exercise items instead of the drills: prompts (except `translate`, which are English), answers and options. The coverage check for the seeded readings keeps working.

**Check script.** `npm run check:exercises` (a new `package.json` script running `scripts/check-exercises.js`, modelled on `scripts/check-readings.js`) asks the tutor to answer every curated item blind. It lists every item where its answer differs from the key, for the author to fix or to add as an accepted answer. It changes no files.

## 9. Errors

- **Check fails** (network or server): the answers stay in place and a toast says to try again. Nothing was saved.
- **The tutor fails while marking:** the affected items become self items (§4.1). The rest are marked as usual.
- **More practice fails:** a message with **Try again**. The curated exercises are unaffected.

## 10. Testing

The tests use the existing fake LLM (`test/helpers/fake-llm.js`) and test database helper.

- **Grading:** accent → wrong for exercise items; a typo counts correct with rating hard; 3+ word answers go to the tutor; tutor offline → self; drill cards in reviews get the strict accents and the rule-note hint.
- **Seed:** each rule in §3.3 rejects a bad lesson. Exercise 1 items keep their ids and cards across a reseed from the old drills. Pruning keeps exercises whose items have cards.
- **API:** `GET /lessons/:slug` returns exercises without answers. Check returns results and the score, creates missing cards, logs due cards and skips cards not due. A retry saves nothing. Self marks complete the score. `GET /lessons` reports progress.
- **Session:** a new unit creates drill cards only for Exercice 1. Cards created by Check don't count against `new_per_day`.
- **More practice:** shape failures and blind-answer mismatches are dropped; fewer than 4 survivors → 422; tutor offline → 503; the default type is the weakest one.
- **Check script:** reports mismatches and changes no files.

The README's lesson section is updated to describe the exercises, marking, and how they reach the reviews.
