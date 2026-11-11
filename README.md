# Carnet — learn French, one short session a day

A local web app for learning French from zero, built in phases. Phase 1 covers **A1–A2**: 1,545 curated words and phrases, 30 grammar lessons with 496 fill-the-gap drills, 12 minimal-pair sound sets and 20 graded readings. Optional imported vocabulary adds about B1–B2.

It runs on your own computer: you start it from a terminal and use it in the browser at <http://localhost:3000>. Your progress is saved in your local PostgreSQL database. A local LLM (Qwen) helps with a few things, but the app works fully without it.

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

On the first `npm start`, the app creates the `french_app` database, sets up its tables and loads the A1–A2 content. Later starts just reuse it, and your progress is kept.

`npm run setup` asks for your Postgres user, password and host, your timezone (default `Asia/Hong_Kong`, used for "today", streaks and the daily new-word limit) and the LLM settings. It suggests the LLM settings from your OpenCode config. The password and API key are typed hidden and saved only in `.env`. That file is never committed to git.

### Optional: more vocabulary and native audio

```powershell
npm run import
```

This downloads two free datasets into `data/` (about a minute the first time) and:

- adds about 3,800 frequent **B1–B2 words** from the Lexique 3 frequency list;
- attaches **example sentences** and, where one exists, a **native speaker's recording** from Tatoeba.

Imported words need an English meaning before they can become cards, and the Qwen LLM writes those meanings. If the LLM is offline, the import still finishes and tells you `glossed 0 / … (LLM offline — rerun npm run import later)`. Run `npm run import` again when Qwen is online: it only fills in what is missing and never touches your progress. Running it again is always safe.

## 3. How a daily session works

Press **Start session** (or Enter) on the *Today* screen. The session runs these steps in order and skips any with nothing to do. If a unit brings a new grammar point, you first get a **short lesson** (one or two screens). Next come **new words** in a small themed block (12 a day by default): you see each word, hear it, see an example, and are tested at once. Then come your **reviews** for the day, scheduled by the FSRS algorithm. Reviews mix French→English recognition, English→French typing and grammar fill-the-gap drills. You always answer *before* you see the solution. A first miss gives you a hint and one more try; a second miss shows the answer. Then you do about 3 minutes of **ear training**: you hear a word and pick it from look-alikes such as *vent / vont / vin*. The session ends with either **shadowing** (listen, record yourself, compare) or, once you have started A2, a **graded reading** where you can tap any word. These alternate from day to day. A timer tracks the session length (25 min by default). When time is up, the app finishes the current card and moves on to ear training. A **Role-play** page (separate from the session) lets you chat in French with the tutor when the LLM is online.

### My words

In a reading, **Add to my cards** saves a word that the course doesn't have. The tutor writes its English meaning. If the tutor is offline, the word is saved without a meaning, and it can't become a card until it has one. The word popup then links to **My words** (`#/my-words`, opens in a new tab so your session keeps its place). *Today* also links there while any saved word needs a meaning. My words lists every such word with a box for its meanings: type one or more, separated by commas (e.g. `frog, toad`), and press Enter or **Save**. The word then joins your new words.

### Why it works

Each mechanic follows the research summarised in the [design spec](docs/superpowers/specs/2026-11-06-french-app-design.md):

- **Recall before you see the answer, spaced over time.** Testing yourself beats rereading, and spacing beats cramming: [Roediger & Karpicke 2006](https://doi.org/10.1111/j.1467-9280.2006.01693.x), [Karpicke & Roediger 2008](https://doi.org/10.1126/science.1152408), [Cepeda et al. 2006](https://doi.org/10.1037/0033-2909.132.3.354), [Cepeda et al. 2008](https://doi.org/10.1111/j.1467-9280.2008.02209.x). The schedule uses FSRS, which beats the classic SM-2 algorithm for nearly every user in the open [srs-benchmark](https://github.com/open-spaced-repetition/srs-benchmark). It targets 90% recall.
- **The most frequent words first.** A few thousand words cover most of everyday French: [Nation 2006](https://doi.org/10.3138/cmlr.63.1.59), Cobb & Horst 2004, [Cobb, Lindqvist & Ramnäs 2026](https://doi.org/10.1111/modl.70021).
- **Both directions, with weight on production.** Producing French matters, not just recognising it: Swain 1985, [Webb, Yanagisawa & Uchihara 2020](https://doi.org/10.1111/modl.12671). The English→French card unlocks the day after the recognition card.
- **Short explicit grammar, then practice.** [Norris & Ortega 2000](https://doi.org/10.1111/0023-8333.00136), [Spada & Tomita 2010](https://doi.org/10.1111/j.1467-9922.2010.00562.x).
- **A hint and a second try before the answer.** Prompting self-correction helps: [Lyster & Ranta 1997](https://doi.org/10.1017/S0272263197001034), [Li 2010](https://doi.org/10.1111/j.1467-9922.2010.00561.x).
- **Ear training with many voices and words.** [Uchihara, Karas & Thomson 2025](https://www.cambridge.org/core/journals/studies-in-second-language-acquisition/article/high-variability-phonetic-training-hvpt-a-metaanalysis-of-l2-perceptual-training-studies/6ABB8C1F32D88D53EA8D05A4565E76F6), [Barcroft & Sommers 2005](https://doi.org/10.1017/S0272263105050175).
- **New words in themed blocks, grammar drills mixed together.** [Brunmair & Richter 2019](https://doi.org/10.1037/bul0000209), [Pan et al. 2019](https://doi.org/10.1037/edu0000336).
- **Readings you can understand.** Readings use ≥ 95% known words: [Nation 2006](https://doi.org/10.3138/cmlr.63.1.59).
- **Speaking and shadowing.** [Foote & McDonough 2017](https://doi.org/10.1075/jslp.3.1.02foo), [Uchihara et al. 2024](https://www.researchgate.net/publication/384135101_Does_perceptual_high_variability_phonetic_training_improve_L2_speech_production_A_meta-analysis_of_perception-production_connection).
- **Light gamification only:** a streak, a due forecast and mastery bars, with no points or leaderboards. Gamification effects are small: [Sailer & Homner 2020](https://doi.org/10.1007/s10648-019-09498-w).

## 4. The LLM tutor (Qwen)

**What it does:**

- judges typed sentence answers that don't match the expected answer word for word;
- explains mistakes with the **Why?** button;
- runs the **Role-play** chat, correcting your messages lightly;
- writes English meanings for imported words (`npm run import`);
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
- The **Role-play** page is disabled and explains why.
- Imported words wait for their meanings, and so do words you add from a reading (give them one in [My words](#my-words)).
- The report has no written summary, but all the numbers are still there.
- Everything else still works.

## 5. Audio

Every French word, example and reading sentence can be played with 🔊. **Slow** plays it at 0.75× (adjustable in *Settings*). The app uses the browser's French voices and rotates between them, so your ear meets several speakers. Where Tatoeba has a native speaker's recording of a word or example, that recording plays instead.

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
| Ear training | `1`–`9` | choose a word |
| Ear training | `Space` / `Enter` | play again / continue |
| Shadowing | `Space` | play the model (normal, then slow) |
| Shadowing | `R` | start / stop recording |
| Shadowing | `M` | play my recording, then the model |
| Shadowing | `Enter` | next sentence |
| Reading | `Esc` | close the word popup |
| Reading | `Enter` | "I've read it" |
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

This runs the automated tests against a separate database, `french_app_test`, set by `TEST_DATABASE_URL` in `.env`. That database is wiped and rebuilt on every run; your real progress in `french_app` is never touched. One extra test talks to the real LLM and only runs when you ask for it: `$env:LLM_LIVE=1; npm test`.

For manual testing of the level banners there is a dev-only route, `POST /api/dev/force-level` (body `{"level":"A2","pct":0.7}`, add `"completed":true` to complete the level, or `"clear":true` to undo). It changes your real progress, so it is off by default. To turn it on for one run, start the app with `$env:DEV_ROUTES=1; npm start`.

### Not yet verified

Two parts of the app were only checked with fakes or offline, never end to end on real hardware:

- **The online LLM features:** judging sentence answers, **Why?**, role-play, meanings for imported and reading words, and the report summary. The tests use a fake LLM, and the app was run with the tutor offline.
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

**"Server offline" in the top bar**: the `npm start` window was closed or stopped. Start it again.

## 13. Data and licences

- **Lexique 3** (New, Pallier et al.), French word frequencies, [lexique.org](http://www.lexique.org/): licensed **CC BY-SA 4.0**.
- **Tatoeba** French–English sentences, [tatoeba.org](https://tatoeba.org/): licensed **CC BY 2.0 FR**.
- **Tatoeba audio recordings:** the licence **varies per contributor** and is listed for each recording in the downloaded `data/fra_sentences_with_audio.tsv` (columns `username`, `license`, `attribution_url`). Recordings are streamed from `audio.tatoeba.org`, not copied into the app.
- Downloaded datasets stay in `data/`, which is not committed to git. The curated A1–A2 content is in `seed/`.
