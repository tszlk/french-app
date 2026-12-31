# Carnet — learn French, one short session a day

Carnet is a local-first French study app. It combines guided daily practice for beginners with a grammar reference and exercises that go all the way to C2. Start a session to see what to learn next, or jump straight into a lesson, a reading or a conversation.

## What you can do

- **Build and retain vocabulary.** Learn 1,545 curated A1–A2 words and phrases, then review them in both directions with FSRS spaced repetition. Follow your progress with mastery bars and placement checks.
- **Practise grammar from A1 to C2.** Work through 112 lessons with graded exercises, see where your answers went wrong, retry missed items and revisit them in daily reviews.
- **Train your ear and practise speaking.** Work through 12 minimal-pair sets, listen at normal or reduced speed, and record yourself shadowing a French sentence so you can compare your delivery.
- **Read at your level.** Start with 20 graded readings or import a larger library that ranks texts by how much of the vocabulary you already know. Look up words in context, answer comprehension questions and turn useful lookups into review cards.
- **Get optional tutor help.** An OpenAI-compatible model can assess free-form answers, explain mistakes, generate extra practice and run role-play conversations. Core lessons, reviews and progress tracking work without it.

## Shaped by real learner feedback

Carnet has been used by real learners, and their feedback has shaped the app. Review hints were revised to give learners a second chance without revealing the answer. Grammar exercises gained a way to retry just the items they missed, and readers can highlight a phrase to hear it or look up its meaning in context. The feedback button on every screen lets learners leave a note tied to the exercise, card or reading they were using.

The app runs in your browser at <http://localhost:3000> and stores your progress in your local PostgreSQL database.

---

## 1. Prerequisites

| You need | Check it with |
|---|---|
| **Node.js 24** or newer | `node -v` → `v24.x` |
| **PostgreSQL 18**, running on this computer, plus the password of its `postgres` user | the "postgresql-x64-18" service is *Running* in `services.msc` |
| **Chrome or Edge** with a **French voice** installed (see [Audio](#5-audio)) | the app's *Settings* page lists your French voices |

## 2. Install and run

Open PowerShell in the `french-app` folder and run:

```powershell
npm install        # once: downloads the libraries
npm run setup      # once: creates .env (asks for your Postgres password; skips if .env exists)
npm start          # every time you study
```

Then open **<http://localhost:3000>**. Leave the terminal window open while you study. Press `Ctrl+C` in it to stop the app. The app only accepts connections from this computer (it listens on `127.0.0.1`; `HOST` in `.env` changes that).

On the first `npm start`, the app creates the `french_app` database, sets up its tables and loads the curated course content. Later starts reuse it and keep your progress.

After updating the app, run `npm run seed` once to load its new content: startup only fills an empty database or a missing exercise set.

`npm run setup` asks for your Postgres user, password and host, your timezone (default `Asia/Hong_Kong`, used for "today", streaks and the daily new-word limit) and the LLM settings. It suggests the LLM settings from your OpenCode config. The password and API key are typed hidden and saved only in `.env`. That file is never committed to git.

### Optional: more vocabulary and native audio

```powershell
npm run import
```

This downloads two free datasets into `data/` (about a minute the first time) and:

- adds about 3,800 frequent **B1–B2 words** from the Lexique 3 frequency list;
- attaches **example sentences** and, where one exists, a **native speaker's recording** from Tatoeba.

Imported words need an English meaning before they can become cards, and the Qwen LLM writes those meanings. If the LLM is offline, the import still finishes and tells you `glossed 0 / … (LLM offline — rerun npm run import later)`. Run `npm run import` again when Qwen is online: it only fills in what is missing and never touches your progress. Running it again is always safe.

### Optional: the reading library

```powershell
npm run import:readings
```

This fills the [Reading library](#reading-library) (`scripts/import-readings.js`). It downloads into `data/`:

- the **Lexique 3** list, if `npm run import` hasn't fetched it yet (about 25 MB). The library uses it to find each word's base form.
- **Storybooks Canada**: 27 short stories licensed CC BY, with their English text and native recordings. Stories under CC BY-NC are skipped.
- **StoryWeaver**: the 300 most-read French stories. This needs a free account at [storyweaver.org.in](https://storyweaver.org.in). StoryWeaver's downloads aren't needed: the text is read from its online reader. The first run asks for your email and password in the terminal (typing the password is hidden) and logs in at once. If StoryWeaver turns them down, it says so and asks again, up to 3 times. Only a login that works is saved to `.env` (as `STORYWEAVER_EMAIL` and `STORYWEAVER_PASSWORD`), so it asks only once. Press Enter at the email prompt to skip StoryWeaver. Checked against the live site on 16 Nov 2026: the login, and the text and credits of the most-read stories.
- **Vikidia**, the French children's encyclopedia, from its Kiwix offline file (about 100 MB, downloaded once). Reading the file takes about 2 minutes. The opening sections of the 1,500 most accessible articles are kept, those with the highest share of common words.
- **60 classics** from Wikisource, in modern spelling: fables by La Fontaine, tales by Perrault, and short stories by Daudet and Maupassant. The list is in `seed/classics.json`.

Each source runs on its own: if one fails, the others still import, and the command ends with a count per source. Running it again is safe. It updates the texts and never touches what you've read, your look-ups or your cards.

Two settings in `.env` change how much is imported:

| Key | Default | Meaning |
|---|---|---|
| `STORYWEAVER_LIMIT` | `300` | how many StoryWeaver stories to import |
| `VIKIDIA_LIMIT` | `1500` | how many Vikidia articles to keep |

## 3. How a daily session works

Press **Start session** (or Enter) on the *Today* screen. The session runs these steps in order and skips any with nothing to do. If a unit brings a new grammar point, you first get a **short lesson** (one or two screens). Next come **new words** in a small themed block (12 a day by default): you see each word, hear it, see an example, and are tested at once. Then come your **reviews** for the day, scheduled by the FSRS algorithm. Reviews mix French→English recognition, English→French typing and grammar items from the [lesson exercises](#lessons-and-exercises). You always answer *before* you see the solution. A first miss gives you a hint and one more try; a second miss shows the answer. Then you do about 3 minutes of **ear training**: you hear a word and pick it from look-alikes such as *vent / vont / vin*. The session ends with either **shadowing** (listen, record yourself, compare) or, once you have started A2, a **graded reading** with the same word popup, questions and recap as the [Reading library](#reading-library). These alternate from day to day. A timer tracks the session length (25 min by default). When time is up, the app finishes the current card and moves on to ear training. A **Role-play** page (separate from the session) lets you chat in French with the tutor when the LLM is online.

### Lessons and exercises

The **Lessons** page (`#/lessons`) lists 112 grammar and language-rule lessons from A1 to C2, grouped by level and in teaching order within each level (buttons at the top jump to a level). Lessons tied to a vocabulary unit show the unit, and the session brings those in on their own; the rest you open from this page. Each lesson shows its progress, e.g. *4/6 exercises* (exercises you have finished at least once). Under each lesson's text come **5–6 exercises**, from easy to hard, like a school textbook's: *Exercice 1 · ★ · Fill in the blank* up to ★★★. The seven types are fill in the blank, multiple choice, conjugate, transform, spot and fix the mistake, put the words in order (tap the word tiles in order; tap a placed tile to take it back) and translate into French. Each item shows its English when that doesn't give the answer away. Once you scroll down a lesson or the list, a **↑** button at the bottom left takes you back to the top.

- **Check** marks the whole exercise at once and gives a score such as *6/8*; each exercise shows your last and best scores. In a typed answer, `Enter` moves to the next item and, on the last one, checks. Accents count: *mange* and *mangé* are different words in grammar. A wrong typed answer shows what you wrote with the mistakes marked, then the answer and the rule in one sentence; a wrong multiple-choice or word-order item shows the answer and the rule. A sentence answer that matches none of the accepted ones goes to the tutor; if the tutor is offline, you see the answer and mark yourself with **I was right** / **I was wrong**.
- **Retry wrong ones** clears only the wrong items so you can try them again. It is for practice: your score stays. **Start again** clears the whole exercise, and its next Check counts as a new score.
- **Check feeds your reviews.** Each item you check becomes a review card (or, if it is already due, gets reviewed), so the rules come back in your daily reviews, mixed across lessons. Cards made this way don't count against your daily new words, and checking the same exercise twice in a day doesn't count twice. In a review, a grammar card shows its exercise's instruction, and multiple-choice items list their options.
- **More practice**, after the last exercise, asks the tutor for 6 fresh items of the type you pick (by default your weakest one). They are checked before you see them and marked like the others, under *Tutor practice — not saved*: nothing goes into your scores or cards. It reads *Tutor offline* when the LLM is offline.

For authors: `npm run check:exercises` asks the tutor to answer every curated item without the key and lists each one where its answer differs, to fix the item or add an accepted answer. It changes no files.

A lesson's exercises are in `seed/lessons/<lesson>.exercises.json`, and saved scores are keyed by each exercise's place in that file. Add new exercises at the end of a lesson's file; never reorder or remove existing ones once you have practised them, or saved scores attach to the wrong exercise.

### Reading library

The **Reading** page (`#/reading`) is a library you can open any time, outside the session. Fill it with `npm run import:readings` (see [above](#optional-the-reading-library)). Until then the page says *The library is empty until you run npm run import:readings in the terminal*, and **Write me a story** is off, since the word list that command downloads is needed to check a text's difficulty. The library sorts every text into five **bands** by the share of its words you already know. This is worked out from your own cards: a word counts as known once you have a card for it or for its base word, and names and numbers always count. As your deck grows, texts move into easier bands.

| Band | Words you know |
|---|---|
| Easy | 98% or more |
| Comfortable | 95–98% |
| Stretch | 90–95% |
| Hard | 85–90% |
| Deep end | under 85% |

Stretch is the default, and the app remembers your choice. Within a band, the texts that teach the most useful new words (frequent words that come back several times in the text) are listed first. Each row shows the length, the % of words you know, the number of new words and the source's own level, with ✓ once you've read it and 🎧 when it has a native recording. The **source filter** narrows the list to Stories, Articles, Classics or the tutor's texts.

- **Write me a story** (with an optional topic): the tutor writes a new story for the band you picked. It builds the story on your known words and repeats 5–8 of your next new words. It can take a few minutes. If the story misses the band, it is kept anyway and listed under the band it reached. A short notice says so when the story opens, e.g. "Came out as Hard (88%)".
- **Read an adapted version**: on a text more than one band harder than yours, this button appears under the title. The tutor rewrites the text for your band by elaborating: it explains and splits rather than cuts. For a long text only the opening (up to 400 words) is adapted, and the title gets "(début)". **Show original** goes back to the source.

**While you read.** Tap a word, or highlight a phrase (up to 25 words) and press **🌐 Translate**, to see what it means *in that sentence*. The popup also shows the course's meanings when the course has the word, a 🔊 button, and **EN** for the whole sentence in English. Underlined words are new to you. Storybooks Canada stories have the native recording, with a speed control. Each text's credits (authors, source, licence) are under its title.

**After "I've read it".**

1. **Questions:** 3–5 multiple-choice questions on the text. On the harder bands some are in French: one on Stretch, half (rounded up) on Hard, all on Deep end. You can tap words in a French question like words in the text, and its **EN** button shows the question and answers in English. After each answer, the sentence that holds the answer is highlighted.
2. **Recap** of the words you looked up, each in its sentence. **Reveal** shows the meaning, then mark **Knew it** or **Didn't**. Every word is ticked except those you knew or already have. **Add to my cards** adds the ticked ones. The base word is added, not the form you met (*irai* → *aller*). These words come first among your new words, but still within your daily limit (`new_per_day`, 12 by default), so a long recap can't flood your deck.

In the **daily session** the reading step works the same way, with three differences: it uses one of the 20 graded readings, its questions always use the Stretch mix (one in French), and it has no **Read an adapted version** or **Show original**. Once the session time is up, the questions and the recap get a **Skip** button.

### My words

In a reading's recap, **Add to my cards** also saves words that the course doesn't have, with the meaning the tutor gave in context. A word the course has without a meaning (some imported words) takes the one from your look-up. A word looked up while the tutor was offline is saved without a meaning, and it can't become a card until it has one. The recap then links to **My words** (`#/my-words`, opens in a new tab so your session keeps its place). *Today* also links there while any saved word needs a meaning. My words lists every such word with a box for its meanings: type one or more, separated by commas (e.g. `frog, toad`), and press Enter or **Save**. The word then joins your new words.

### Why it works

Each mechanic follows the research summarised in the [design spec](docs/superpowers/specs/2026-11-06-french-app-design.md) and the [reading library spec](docs/superpowers/specs/2026-11-11-reading-library-design.md):

- **Recall before you see the answer, spaced over time.** Testing yourself beats rereading, and spacing beats cramming: [Roediger & Karpicke 2006](https://doi.org/10.1111/j.1467-9280.2006.01693.x), [Karpicke & Roediger 2008](https://doi.org/10.1126/science.1152408), [Cepeda et al. 2006](https://doi.org/10.1037/0033-2909.132.3.354), [Cepeda et al. 2008](https://doi.org/10.1111/j.1467-9280.2008.02209.x). The schedule uses FSRS, which beats the classic SM-2 algorithm for nearly every user in the open [srs-benchmark](https://github.com/open-spaced-repetition/srs-benchmark). It targets 90% recall.
- **The most frequent words first.** A few thousand words cover most of everyday French: [Nation 2006](https://doi.org/10.3138/cmlr.63.1.59), Cobb & Horst 2004, [Cobb, Lindqvist & Ramnäs 2026](https://doi.org/10.1111/modl.70021).
- **Both directions, with weight on production.** Producing French matters, not just recognising it: Swain 1985, [Webb, Yanagisawa & Uchihara 2020](https://doi.org/10.1111/modl.12671). The English→French card unlocks the day after the recognition card.
- **Short explicit grammar, then practice.** [Norris & Ortega 2000](https://doi.org/10.1111/0023-8333.00136), [Spada & Tomita 2010](https://doi.org/10.1111/j.1467-9922.2010.00562.x).
- **A hint and a second try before the answer.** Prompting self-correction helps: [Lyster & Ranta 1997](https://doi.org/10.1017/S0272263197001034), [Li 2010](https://doi.org/10.1111/j.1467-9922.2010.00561.x).
- **Ear training with many voices and words.** [Uchihara, Karas & Thomson 2025](https://www.cambridge.org/core/journals/studies-in-second-language-acquisition/article/high-variability-phonetic-training-hvpt-a-metaanalysis-of-l2-perceptual-training-studies/6ABB8C1F32D88D53EA8D05A4565E76F6), [Barcroft & Sommers 2005](https://doi.org/10.1017/S0272263105050175).
- **New words in themed blocks, grammar drills mixed together.** [Brunmair & Richter 2019](https://doi.org/10.1037/bul0000209), [Pan et al. 2019](https://doi.org/10.1037/edu0000336).
- **Readings you can understand.** Readings use ≥ 95% known words: [Nation 2006](https://doi.org/10.3138/cmlr.63.1.59). The library's bands follow the same thresholds: about 95% known words for basic understanding and 98% for comfortable reading, Hu & Nation 2000 (*Reading in a Foreign Language* 13(1)).
- **Meanings on tap, in English.** Glossed reading keeps about a third of the new words on delayed tests, against a fifth without glosses, and glosses in your own language work better than French ones: [Yanagisawa, Webb & Uchihara 2020](https://doi.org/10.1017/S0272263119000688).
- **Reading feeds the cards; it doesn't replace them.** Reading alone keeps few new words: about 1 in 25 new meanings after three months, Waring & Takaki 2003 (*Reading in a Foreign Language* 15(2)). Reading followed by word-focused practice beats reading alone: [Laufer & Rozovski-Roitblat 2011](https://doi.org/10.1177/1362168811412019). That is why each reading ends with a recap that turns your look-ups into cards.
- **Speaking and shadowing.** [Foote & McDonough 2017](https://doi.org/10.1075/jslp.3.1.02foo), [Uchihara et al. 2024](https://www.researchgate.net/publication/384135101_Does_perceptual_high_variability_phonetic_training_improve_L2_speech_production_A_meta-analysis_of_perception-production_connection).
- **Light gamification only:** a streak, a due forecast and mastery bars, with no points or leaderboards. Gamification effects are small: [Sailer & Homner 2020](https://doi.org/10.1007/s10648-019-09498-w).

## 4. The LLM tutor (Qwen)

**What it does:**

- judges typed sentence answers that don't match the expected answer word for word, in reviews and lesson exercises;
- writes **More practice** exercises on a lesson;
- explains mistakes with the **Why?** button;
- runs the **Role-play** chat, correcting your messages lightly;
- writes English meanings for imported words (`npm run import`);
- in the [Reading library](#reading-library), gives the meaning of a word or phrase in its sentence and a sentence's English, writes the comprehension questions, and writes stories and adapted versions;
- adds a short written summary to the learner report.

It never decides your schedule, and exact answer checks don't use it.

**Settings** live in `.env`:

| Key | Default | Meaning |
|---|---|---|
| `LLM_BASE_URL` | `https://vllm.iconsystems.com.hk/v1` | the first OpenAI-compatible server to try (Qwen 3.8) |
| `LLM_MODEL` | `qwen38-27b` | the model name on that server |
| `LLM_API_KEY` | *(empty)* | key for that server, if it needs one |
| `LLM_FALLBACK_BASE_URL` | `http://192.168.1.174:8000/v1` | the server used when the first does not answer (Qwen 3.6); empty for none |
| `LLM_FALLBACK_MODEL` | `Qwen3.6-27B-NVFP4` | the model name on the fallback server |
| `LLM_FALLBACK_API_KEY` | *(empty)* | key for the fallback server, if it needs one |
| `LLM_TIMEOUT_MS` | `30000` | how long to wait for one answer |
| `LLM_GENERATION_TIMEOUT_MS` | `180000` | how long to wait for a tutor story, adapted version or set of questions |

The app checks both servers and uses the first one that answers; Settings shows which model is in use. If the model in use fails a call, the next call goes to the other server. The defaults match the `iconsystems` and `qwen-gb10` providers in your OpenCode config (`~/.config/opencode/opencode.jsonc`); `npm run setup` also picks up the key OpenCode keeps for `iconsystems`. To change them, edit `.env` in a text editor (e.g. `notepad .env`), then restart `npm start`. Wrap a value that contains `#` or spaces in single quotes (`LLM_API_KEY='sk-a#b'`): unquoted, everything from ` #` on is dropped. Never share or commit `.env`: it holds your Postgres password and API key.

**When the LLM is offline:** the app checks it every 60 s and shows **Tutor offline** in the top bar.

- If a sentence answer can't be checked automatically, the app shows you the answer and you rate yourself: **Again** (1) or **Good** (2).
- The **Why?** button is hidden.
- In lesson exercises, sentence answers the rules can't settle are yours to mark (**I was right** / **I was wrong**), and **More practice** reads *Tutor offline*.
- The **Role-play** page is disabled and explains why.
- Imported words wait for their meanings, and so do words you add from a reading (give them one in [My words](#my-words)).
- In a reading, the text, its audio and the English that came with it still work. A word popup shows a saved meaning, else the course's meanings, else "Meaning needs the tutor". The look-up is saved anyway and gets its meaning on a later tap, once the tutor is back. Questions are skipped when none were saved for that text. **Write me a story** and **Read an adapted version** are disabled.
- The report has no written summary, but all the numbers are still there.
- Everything else still works.

## 5. Audio

Every French word, example and reading sentence can be played with 🔊. Highlight any French text and a **🔊 Listen | 🌐 Translate** pill appears under it: Listen reads it aloud, Translate shows its English (from the tutor; in a reading, its meaning in the sentence). A single noun or adjective also shows its gender, e.g. *Feminine noun*. Genders come from Lexique (`data/Lexique383.tsv`, loaded into the database on the first start after it is downloaded), so they show even when the tutor is offline; then a course word's English is shown too. **Slow** plays it at 0.75× (adjustable in *Settings*). The app uses the browser's French voices and rotates between them, so your ear meets several speakers. Where Tatoeba has a native speaker's recording of a word or example, that recording plays instead.

**Install a French voice on Windows:** go to **Settings → Time & language → Speech → Add voices → Français (France)**. Then restart the browser. The app's *Settings* page lists the voices it found and lets you star your favourites. The **Microsoft Edge "Natural" voices** (e.g. *Microsoft Denise Online (Natural)*) sound best and are available in Edge. Chrome offers *Google français*.

Shadowing records your voice with the microphone. The browser asks for permission the first time. Recordings stay in the browser and are never saved. *Check what I said* (Chrome/Edge) shows what speech recognition understood. It is a rough check, not a pronunciation score.

## 6. Keyboard shortcuts

| Where | Key | Action |
|---|---|---|
| Today | `Enter` | start the session |
| Any card | `Enter` | check your answer / continue |
| Any card | `Space` (`Ctrl+Space` while typing) | play the audio |
| Any card | `Shift+Space` (`Ctrl+Shift+Space` while typing) or `S` when not typing | play slowly |
| Self-rating | `1` / `2` | Again / Good |
| New word, lesson | `Enter` | next |
| Lesson exercise | `Enter` in an answer box | next item; on the last one, Check |
| Ear training | `1`–`9` | choose a word |
| Ear training | `Space` / `Enter` | play again / continue |
| Shadowing | `Space` | play the model (normal, then slow) |
| Shadowing | `R` | start / stop recording |
| Shadowing | `M` | play my recording, then the model |
| Shadowing | `Enter` | next sentence |
| Reading | `Tab` to a word, then `Enter` / `Space` | show its meaning |
| Reading | `Esc` | close the word popup |
| Reading | `Enter` (no popup open) | "I've read it" |
| Reading questions | `1`–`4` | choose an answer |
| Reading questions | `Enter` | next question / see my score / continue |
| Reading recap | `Enter` | add the ticked words to my cards, or continue |
| Placement check | `Enter` | start / next question / back to Today |
| Placement check | `Space` (`Ctrl+Space` while typing) | play the French word (French → English questions only) |
| My words | `Enter` | save the meanings you typed |
| Note box 💬 | `Ctrl+Enter` / `Esc` | save / close |

The French accent buttons under the answer box (é è ê à ç …) insert that letter where your cursor is.

## 7. Feedback notes 💬

The 💬 button in the bottom corner of every screen opens a short note box. Use it whenever something feels wrong, confusing, too easy or too hard. Each note is saved with the screen and the card or lesson you were on. You can read all your notes on the **Notes** page. They go into the learner report and shape the next phase.

## 8. Levels and the placement check

The *Today* screen shows a **mastery bar** for each CEFR level. A word counts as mastered when all its cards are stable for 21+ days. A level is **complete** when two things are true:

- at least **85%** of it is mastered;
- you pass a **placement check**: 30 random questions from that level, with at least **80%** correct.

Once 85% of your current level (the lowest one not yet complete) is mastered, the mastery panel on *Today* shows a **Take the A1 placement check** button (with your level's code). The check asks one question at a time. French → English questions show a French word to translate. English → French questions show an English word with a hint such as *(noun, f)*. Each question says which language to type, and accents don't count against you. There are no answers or scores until the end. Then you see your score, whether you passed the 80% mark, and the correct answers to every question. Passing completes the level. If you fail, keep reviewing and take it again later: each attempt draws a new set of questions.

When the last built level (A2) reaches **70%**, a banner says: *"You're 70% through the last level built (A2). Time to build Phase 2 soon."* When A2 is **complete**, a window says: *"You've finished all built content (A2). Build Phase 2 (B1) next."* It has a **Generate learner report** button and comes back on each visit until the next phase is installed. Your reviews, including imported B1–B2 words, keep going in the meantime.

## 9. Building the next phase

1. **Generate the learner report:** `npm run report`, or the **Generate learner report** button in the completion window.
2. **Start a new brainstorming session for Phase N+1**, passing the latest `reports/learner-report-*.md` as required input. The Phase N+1 spec must start from it. Its final section, *For the Phase N+1 spec*, lists your weakest grammar points and sound contrasts, your top error types, skill gaps, leeches and every feedback note. The new phase should reinforce those weak points, adjust `new_per_day` if needed and act on your notes.
3. **Bump `built_up_to`/`phase` in settings once its content is seeded.** Always change the two **together**: the completion window is keyed on `built_up_to`, and its text uses `phase`. With the app running:

   ```powershell
   Invoke-RestMethod -Method Put -Uri http://localhost:3000/api/settings -ContentType 'application/json' -Body '{"built_up_to":"B1","phase":2}'
   ```

   The *Settings* page then shows "Up to B1, phase 2", and the 70% banner and completion window follow B1.

## 10. Learner report

`npm run report`, or the button in the completion window, writes two files:

- `reports/learner-report-YYYY-MM-DD.md` — readable summary
- `reports/learner-report-YYYY-MM-DD.json` — the same data, for tools

The report covers:

- study time per day and your streak;
- words introduced and mastered per level;
- actual vs target retention;
- accuracy per skill;
- top error types and the weakest grammar lessons;
- your 50 hardest words;
- the weakest sound contrasts, and accuracy per voice;
- role-play corrections;
- all your notes;
- a written summary when the LLM is online.

Running it again on the same day replaces that day's files. The `reports/` folder is not committed to git.

## 11. Tests

```powershell
npm test
```

This runs the automated tests against a separate database, `french_app_test`, set by `TEST_DATABASE_URL` in `.env`. That database is wiped and rebuilt on every run; your real progress in `french_app` is never touched. Three extra tests talk to the real LLM and only run when you ask for them: `$env:LLM_LIVE=1; npm test`. They check one plain JSON reply, one reading look-up and one tutor story. The story test needs `data/Lexique383.tsv` (from `npm run import` or `npm run import:readings`) and can take a few minutes. The live tests don't use either database.

For manual testing of the level banners there is a dev-only route, `POST /api/dev/force-level` (body `{"level":"A2","pct":0.7}`, add `"completed":true` to complete the level, or `"clear":true` to undo). It changes your real progress, so it is off by default. To turn it on for one run, start the app with `$env:DEV_ROUTES=1; npm start`.

### Not yet verified

Two parts of the app were only checked with fakes or offline, never end to end on real hardware or services:

- **The online LLM features:** judging sentence answers, **Why?**, role-play, meanings for imported words, the report summary, and the reading library's look-ups, questions, stories and adapted versions. The tests use a fake LLM, and the app was run with the tutor offline. Only the opt-in live tests above (one look-up and one story) have run against the real tutor.
- **The microphone and real voices:** shadowing's recording and *Check what I said*, and the sound of real French voices. These were checked with stand-ins, not a real microphone or speaker.

If one of them misbehaves, leave a 💬 note on that screen.

## 12. Troubleshooting

**`Cannot connect to Postgres at postgres://postgres:***@localhost:5432/french_app` on `npm start`**
- Make sure PostgreSQL is running: open `services.msc` and start *postgresql-x64-18*.
- `password authentication failed`: the password in `DATABASE_URL` (and `TEST_DATABASE_URL`) in `.env` is wrong. Fix it in `notepad .env`. If the password contains special characters, URL-encode them (`@` → `%40`, `#` → `%23`, `/` → `%2F`).
- `ECONNREFUSED`: Postgres isn't listening at that host and port. Check the `localhost:5432` part.
- You can also delete `.env` and run `npm run setup` again.

**`Cannot listen on 127.0.0.1:3000`**: another copy of the app is probably already running. Close it, or set `PORT=3001` in `.env`.

**No sound, or "No French voice installed"**: install a French voice (see [Audio](#5-audio)), restart the browser, and check that the app's *Settings* page lists it. Use Chrome or Edge. Words with a native recording still play without a voice.

**"Tutor offline"**:
- The tutor is offline only when neither server answers. Check that `LLM_BASE_URL` and `LLM_FALLBACK_BASE_URL` in `.env` are right. From PowerShell, `Invoke-RestMethod https://vllm.iconsystems.com.hk/v1/models -Headers @{ Authorization = "Bearer <key>" }` (use your own URL and key) should list the model.
- A `401 Unauthorized` means the server needs a key: set `LLM_API_KEY` (or `LLM_FALLBACK_API_KEY`).
- After changing `.env`, restart `npm start`.
- The app keeps working offline (see [above](#4-the-llm-tutor-qwen)).

**StoryWeaver login failed** during `npm run import:readings`: in a terminal, the importer says StoryWeaver turned the email and password down and lets you type them again (Enter skips StoryWeaver for this run). Run another way, it prints `StoryWeaver: skipped — login failed — check STORYWEAVER_EMAIL / STORYWEAVER_PASSWORD in .env`: fix them in `notepad .env`, or empty both lines to be asked again, then rerun. The other sources import anyway.

**"Server offline" in the top bar**: the `npm start` window was closed or stopped. Start it again.

## 13. Data and licences

- **Lexique 3** (New, Pallier et al.), French word frequencies, [lexique.org](http://www.lexique.org/): licensed **CC BY-SA 4.0**.
- **Tatoeba** French–English sentences, [tatoeba.org](https://tatoeba.org/): licensed **CC BY 2.0 FR**.
- **Tatoeba audio recordings:** the licence **varies per contributor** and is listed for each recording in the downloaded `data/fra_sentences_with_audio.tsv` (columns `username`, `license`, `attribution_url`). Recordings are streamed from `audio.tatoeba.org`, not copied into the app.
- **Reading library** (`npm run import:readings`). Each reading shows its credits under its title: authors or translators, a link to the original and its licence.
  - **Storybooks Canada**, [storybookscanada.ca](https://www.storybookscanada.ca/), stories and native recordings: licensed **CC BY 4.0**. Only CC BY stories are imported.
  - **StoryWeaver** (Pratham Books), [storyweaver.org.in](https://storyweaver.org.in/): story texts licensed **CC BY 4.0**. Its read-along audio (CC BY-NC-ND) is not used.
  - **Vikidia**, [fr.vikidia.org](https://fr.vikidia.org/), read from the [Kiwix](https://download.kiwix.org/zim/vikidia/) offline copy: licensed **CC BY-SA 3.0**.
  - **Wikisource**, [fr.wikisource.org](https://fr.wikisource.org/): the classics are in the **public domain**.
- Downloaded datasets stay in `data/`, which is not committed to git. The curated course content is in `seed/`.
