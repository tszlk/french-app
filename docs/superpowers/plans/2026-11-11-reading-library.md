# Reading Library Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A **Reading** page with a library of ~2,000 French texts from Storybooks Canada, StoryWeaver, Vikidia, Wikisource classics and tutor-written stories. Each text is banded easy → deep end by the learner's own cards. Readings have in-context highlight-to-translate, comprehension questions (some in French on harder bands) and a recap that queues looked-up words as cards.

**Architecture:**
- Pure modules under `server/readings/` handle lemmatising, coverage, file formats (ZIM, zip/ePub, HTML) and source parsing. They are unit-tested without a database.
- A rerunnable importer (`npm run import:readings`) fills `readings` with each text's lemma list.
- Express routes in `server/routes/library.js` compute coverage live, and call the tutor through `server/readings/tutor.js`.
- The front end adds `public/views/library.js` and extends the existing reader (`public/views/reading.js`) plus a new `public/views/reading-after.js` for questions and recap.

**Tech Stack:** Node 24 (ESM; `node:zlib` incl. `zstdDecompressSync`), Express 5, `pg`, `node:test`, plain browser JS. PostgreSQL 18. Qwen via the existing OpenAI-compatible client.

**Spec:** `docs/superpowers/specs/2026-11-11-reading-library-design.md`

**Prerequisite (before Task 1):** the working tree holds uncommitted work on the LLM fallback (`server/llm.js`, `server/config.js`, `scripts/setup.js`, `scripts/env-file.js`, tests…). This plan builds on it: `createLlmClient({ endpoints })` and `envLine()`. The user commits that work first, or confirms it should be committed as-is.

## Global Constraints

- Node ≥ 24, ESM, no frontend build step, no TypeScript, tests with `node:test` only.
- **No new runtime dependencies.** ZIM, zip/ePub and HTML handling use `node:zlib`, `node:fs` and code in this repo.
- Bands (inclusive lower bounds), ids and labels:

  | id | label | min coverage |
  |---|---|---|
  | `easy` | Easy | 0.98 |
  | `comfortable` | Comfortable | 0.95 |
  | `stretch` | Stretch | 0.90 |
  | `hard` | Hard | 0.85 |
  | `deep` | Deep end | 0 |

  Default band setting `reading_band = 'stretch'`.
- French questions per band: easy 0, comfortable 0, stretch 1, hard ⌈n/2⌉, deep n. French ones are the last positions.
- Tutor story target words by band: easy 5, comfortable 5, stretch 6, hard 7, deep 8. Requested length 150–400 words; accepted `body_fr` 100–600 words. Genres in rotation: `dialogue, diary entry, fable, mystery, news item, letter, recipe story, travel story`.
- Questions: 3–5 per reading, exactly 4 distinct options per language.
- Selection limit: 25 words. Skip imported texts under 40 words. Reading speed for "minutes": 100 words/min, rounded up, minimum 1.
- `STORYWEAVER_LIMIT` default 300. User-Agent on every outbound request: `Carnet/0.1 (personal French learning app)`.
- Tutor error copy: offline → existing 503 `LlmOfflineError` shape. Unusable reply after one retry → 502 `{ "error": "The tutor sent back something unusable. Try again." }`.
- Credit line text: `{credits} · {source name} · {licence}` with links to `source_url` and `licence_url`.
- New-word limit stays `new_per_day`. Cards are only created by `introduceItems`.

## Review Focus

1. **Typographic French in real texts:** curly apostrophes (`l’école`), NBSP/NNBSP before `! ? : ;` and inside `« »`, `œ`. Lemmas, look-ups and sentence indexes must all agree. Test in Task 1 (`textLemmas`) and Task 8 (look-up text matching).
2. **A learner with zero cards:**
   - every text is `deep`, and the library still lists them (nothing hidden);
   - `nearest` points to the band that has texts;
   - tutor stories get target words from the start of the course.

   Tests in Tasks 6 and 11.
3. **Re-import after a source changed its text:** existing look-ups keep their own `sentence_fr` and stay readable in the recap. Test in Task 5.
4. **Double-clicking Add in the recap, or re-adding a word:** no duplicate items, no double queueing. Test in Task 10.
5. **Tutor offline during a look-up, then back online:** the look-up row is kept without a meaning, and the next tap fills it. Test in Task 8.

---

## File Map

```
migrations/005_reading_library.sql          new tables/columns (Task 1)
server/readings/lemmas.js                    Lexique forms, lemmatizer, textLemmas (Task 1)
server/readings/coverage.js                  bands, known set, coverage, usefulness (Task 2)
server/readings/zim.js                       minimal ZIM reader (Task 3)
server/readings/zip.js                       minimal zip reader (Task 4)
server/readings/html-text.js                 HTML → plain text (Task 4)
server/readings/sources/storybooks.js        Storybooks Canada markdown (Task 4)
server/readings/sources/storyweaver.js       StoryWeaver ePub (Task 4)
server/readings/sources/vikidia.js           Vikidia article opening (Task 4)
server/readings/sources/wikisource.js        Wikisource page text (Task 4)
server/readings/import.js                    upsertReading, runSources, fetchers (Task 5)
scripts/import-readings.js                   CLI (Task 5)
seed/classics.json                           curated Wikisource titles (Task 5)
server/readings/validate.js                  tutor reply validators (Task 7)
server/readings/tutor.js                     look-up, sentence, questions, story, adapt prompts (Tasks 8, 9, 11)
server/routes/library.js                     all new endpoints (Tasks 6, 8–11)
public/views/library.js                      library screen (Task 12)
public/views/reading.js                      reader upgrade (Task 13)
public/views/reading-after.js                questions + recap (Task 13)
test/helpers/zim-builder.js, zip-builder.js  binary fixtures built in tests (Tasks 3, 4)
test/fixtures/readings/*                     trimmed real samples (Task 4)
```

---

### Task 1: Schema and lemmatizer

**Files:**
- Create: `migrations/005_reading_library.sql`, `server/readings/lemmas.js`, `test/lemmas.test.js`
- Modify: `server/seed.js` (`UPSERT_READING` conflict target), `server/settings.js` (`reading_band`)

**Interfaces:**
- Produces:
  - `parseLexiqueForms(tsvText: string): { forms: Map<string,string>, freq: Map<string,number> }`
  - `saveWordForms(pool, parsed): Promise<{ forms: number, lemmas: number }>`
  - `loadLemmatizer(pool): Promise<Lemmatizer>` and `resetLemmatizer(): void`
  - `Lemmatizer = { lemmaOf(token: string): string, freqOf(lemma: string): number }`
  - `textLemmas(text: string, lz: Lemmatizer, { names?: string[] }): string[]`: one entry per word run of `segment(text)`, in order; `''` for names and numbers.
  - `sentencesOf(text: string): { text: string, start: number }[]` (index = sentence index), built on `splitSentences(segment(text))` from `public/lib/sentences.js`, so server and client agree.

- [ ] **Step 1: Write the migration**

`migrations/005_reading_library.sql` contains:
- `word_forms (form text primary key, lemma text not null)` and `lemma_freq (lemma text primary key, freq real not null)`.
- `alter table readings`:
  - drop constraint `readings_cefr_level_title_key`;
  - widen the `source` check to `('curated','storybooks','storyweaver','vikidia','wikisource','llm')`;
  - add `source_id text, source_url text, credits text, licence text, licence_url text, source_level text, audio_url text, adapted_from int references readings(id) on delete set null, target_band text, lemmas text[], word_count int, genre text, sentences_en jsonb not null default '{}'`.
- `create unique index readings_curated_key on readings (cefr_level, title) where source = 'curated'` and `create unique index readings_source_key on readings (source, source_id) where source <> 'curated'`.
- `reading_lookups`: as in spec §4.2, plus `sentence_fr text not null` and `dictionary_en text[] not null default '{}'`.
- `reading_questions (id serial pk, reading_id int not null references readings on delete cascade, position int not null, question_en text not null, options_en text[] not null, question_fr text not null, options_fr text[] not null, answer int not null check (answer between 0 and 3), evidence_sentence int not null, unique (reading_id, position))`. This refines spec §4.2: both languages are stored, so any band mix is served without regenerating.
- `reading_attempts`: exactly as spec §4.2.
- `alter table items add column queued_at timestamptz`.

- [ ] **Step 2: Point the seed upsert at the partial index**

In `server/seed.js`, `UPSERT_READING` becomes `… on conflict (cefr_level, title) where source = 'curated' do update …`. Run `npm test`. Expected: all existing tests pass (migration and seed still work).

- [ ] **Step 3: Write failing tests in `test/lemmas.test.js`**

Use a 6-row TSV fixture string with the columns `ortho lemme cgram freqlivres freqfilms2`. Rows:
- `est` → `être` (freq 500) and `est` → `est` (freq 2);
- `allons` → `aller`;
- `pommes` → `pomme`;
- `coeur` → `coeur`;
- `mange` → `manger`.

```js
test('parseLexiqueForms keeps the most frequent lemma of an ambiguous form', () => {
  const { forms, freq } = parseLexiqueForms(TSV);
  assert.equal(forms.get('est'), 'être');
  assert.equal(forms.get('cœur'), 'cœur');          // restoreLigature on both columns
  assert.ok(freq.get('être') > freq.get('est'));
});
test('lemmaOf handles elisions, capitals and curly apostrophes', () => {
  assert.equal(lz.lemmaOf('l’'), 'le');
  assert.equal(lz.lemmaOf("J'"), 'je');
  assert.equal(lz.lemmaOf('Allons'), 'aller');
  assert.equal(lz.lemmaOf('inconnu'), 'inconnu');
});
test('textLemmas marks names mid-sentence and numbers with empty strings', () => {
  assert.deepEqual(textLemmas('Hier, Kofi mange 3 pommes.', lz), ['hier', '', 'manger', '', 'pomme']);
  assert.deepEqual(textLemmas('Kofi mange.', lz, { names: ['Kofi'] }), ['', 'manger']);
});
test('textLemmas reads guillemets and narrow spaces', () => {
  assert.deepEqual(textLemmas('« Bonjour\u202f! » dit-il.', lz), ['bonjour', 'dire', 'il']);
});
test('saveWordForms and loadLemmatizer round-trip through the database', async () => { /* getTestPool, save, resetLemmatizer, load, lemmaOf('allons') === 'aller', freqOf('être') > 0 */ });
```

`lz` in the pure tests is built from the parsed maps with `makeLemmatizer({ forms, freq })`, also exported. Add the rows `dit → dire` and `il → il` to the fixture for the guillemet test.

- [ ] **Step 4: Run** `node --test test/lemmas.test.js`. Expected: FAIL (module not found).

- [ ] **Step 5: Implement `server/readings/lemmas.js`**

- **Parsing:** columns are found by header name, as `parseLexique` does. Reuse `restoreLigature` from `server/importers.js`.
- **Elisions:** the map is `{ "l'": 'le', "j'": 'je', "d'": 'de', "qu'": 'que', "n'": 'ne', "s'": 'se', "c'": 'ce', "m'": 'me', "t'": 'te', "jusqu'": 'jusque', "lorsqu'": 'lorsque', "puisqu'": 'puisque', "quoiqu'": 'quoique' }`.
- **Names:** a word run is a name when it is in `names` (case-insensitive), or in `STOP_LIST` from `scripts/check-readings.js`, or when it starts with an uppercase letter and is not the first word of its sentence. Numbers match `/^\p{N}+$/u`.
- **Saving:** `saveWordForms` truncates both tables, then inserts in batches of 5,000 using `unnest`.
- **Loading:** `loadLemmatizer` caches one promise per pool in a `WeakMap`. `resetLemmatizer` clears it.

- [ ] **Step 6: Add `reading_band` to settings**

In `server/settings.js`: `DEFAULT_SETTINGS.reading_band = 'stretch'`, and `VALID.reading_band = (v) => BANDS_IDS.includes(v)` with ids `['easy','comfortable','stretch','hard','deep']` (keep the literal here so this file doesn't import coverage.js). Add a case to `describe('/api/settings')` in `test/api.test.js`: `PUT {reading_band:'hard'}` is accepted and `'medium'` is rejected.

- [ ] **Step 7: Run** `npm test`. Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add migrations/005_reading_library.sql server/readings/lemmas.js server/seed.js server/settings.js test/lemmas.test.js test/api.test.js
git commit -m "feat: reading library schema and lemmatizer"
```

---

### Task 2: Known words, coverage and bands

**Files:** Create `public/lib/bands.js`, `server/readings/coverage.js`, `test/coverage.test.js`

**Interfaces:**
- Consumes: `Lemmatizer`, `textLemmas` (Task 1).
- Produces:
  - in `public/lib/bands.js` (pure, shared by server and browser like `public/lib/sentences.js`, re-exported by `coverage.js`):
    - `BANDS: { id: string, label: string, min: number, range: string }[]` (order easy → deep; `range` is the text from Task 12, e.g. `90–95%`);
    - `bandOf(pct: number): string`;
    - `bandIndex(id: string): number`;
  - `loadKnown(pool, lz): Promise<Set<string>>`;
  - `coverage(lemmas: string[], known: Set<string>): { total: number, known: number, pct: number, unknown: Map<string, number> }`;
  - `usefulness(unknown: Map<string,number>, lz): number`.

- [ ] **Step 1: Write failing tests**

```js
test('bandOf uses inclusive lower bounds', () => {
  assert.equal(bandOf(1), 'easy'); assert.equal(bandOf(0.98), 'easy'); assert.equal(bandOf(0.9799), 'comfortable');
  assert.equal(bandOf(0.95), 'comfortable'); assert.equal(bandOf(0.90), 'stretch'); assert.equal(bandOf(0.85), 'hard');
  assert.equal(bandOf(0.8499), 'deep'); assert.equal(bandOf(0), 'deep');
});
test('coverage counts names and numbers as known and tallies unknown lemmas', () => {
  const c = coverage(['', 'manger', 'pomme', 'pomme', 'chat'], new Set(['manger']));
  assert.deepEqual([c.total, c.known, c.pct], [5, 2, 0.4]);
  assert.equal(c.unknown.get('pomme'), 2);
});
test('coverage of an empty text is 1', () => assert.equal(coverage([], new Set()).pct, 1));
test('usefulness rewards unknown lemmas seen three or more times, weighted by frequency', () => {
  assert.equal(usefulness(new Map([['pomme', 2]]), lz), 0);
  assert.ok(usefulness(new Map([['pomme', 3]]), lz) > 0);
});
test('loadKnown: carded words by lemma and form, phrase tokens, not drills or uncarded items', async () => {
  // items: 'aller' (card), 'tout à fait' phrase (card), 'chat' (no card), a grammar_drill with fr 'suis' (card)
  // expect known ⊇ {aller, tout, à, fait}; not 'chat'; not 'suis'
});
test('loadKnown refreshes after a new card', async () => { /* add a card for 'chat', loadKnown again → has 'chat' */ });
```

- [ ] **Step 2: Run** `node --test test/coverage.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement**

- `loadKnown` queries `select i.fr from items i where i.kind <> 'grammar_drill' and exists (select 1 from cards c where c.item_id = i.id)`.
  - A single word adds both `wordKey(fr)` and `lz.lemmaOf(fr)`.
  - A multiword `fr` adds each token's `wordKey` and lemma.
  - The result is cached per pool, together with `select count(*) from cards`, and rebuilt when that count changes.
- `usefulness` = Σ over unknown lemmas with count ≥ 3 of `Math.log10(1 + lz.freqOf(lemma))`.

- [ ] **Step 4: Run** the tests. Expected: PASS.

- [ ] **Step 5: Commit** `feat: coverage bands from the learner's cards`

---

### Task 3: Minimal ZIM reader (the Vikidia risk)

**Files:** Create `server/readings/zim.js`, `test/helpers/zim-builder.js`, `test/zim.test.js`

**Interfaces:**
- Produces:
  - `openZim(file: string): Promise<{ articleCount: number, articles(): AsyncGenerator<{ url: string, title: string, html: string }>, close(): Promise<void> }>`;
  - test-only `buildZim(entries, { compression }): Buffer`.

Format reference: <https://wiki.openzim.org/wiki/ZIM_file_format>.
- Header: magic `72173914` (uint32 LE), major version, `entryCount`, `clusterCount`, `urlPtrPos`, `titlePtrPos`, `clusterPtrPos`, `mimeListPos`, `mainPage`, `layoutPage`, `checksumPos`.
- Directory entries: `mimetype` uint16 (0xffff = redirect), parameter length, namespace char, revision, then cluster+blob (or redirect index), url\0, title\0. An empty title means the title equals the url.
- Cluster: first byte, low 4 bits = compression (1 none, 4 xz, 5 zstd), bit 0x10 = 8-byte offsets.
- Articles are entries in namespace `C` (or `A` in old files) whose mime is `text/html`, excluding redirects.

- [ ] **Step 1: Write `test/helpers/zim-builder.js`**

`buildZim(entries: { ns: string, url: string, title?: string, mime: string, content?: string, redirectTo?: number }[], { compression = 1 } = {}): Buffer`:
- writes a valid v6 header, the mime list, URL pointers (entries sorted by ns+url), title pointers, dirents, and **one** cluster holding all blobs;
- compression 5 uses `zlib.zstdCompressSync`;
- the checksum is 16 zero bytes, and the reader ignores it.

- [ ] **Step 2: Write failing tests**

```js
test('lists html articles in URL order with titles, skipping redirects and other mime types', async () => {
  // entries: C/Chat (text/html "<p>Le chat…</p>"), C/Abeille (html), C/Minou (redirect to Chat), C/style.css (text/css)
  const zim = await openZim(file); const out = [];
  for await (const a of zim.articles()) out.push([a.title, a.html]);
  assert.deepEqual(out.map((a) => a[0]), ['Abeille', 'Chat']);
});
test('reads zstd clusters', async () => { /* compression: 5 → same html */ });
test('xz clusters fail with a clear message', async () => {
  /* build with compression 1, then patch the cluster byte to 4 */
  await assert.rejects(async () => { for await (const _ of zim.articles()); }, /xz-compressed ZIM files are not supported/);
});
test('rejects a file that is not ZIM', async () => assert.rejects(openZim(textFile), /not a ZIM file/));
```

- [ ] **Step 3: Run** `node --test test/zim.test.js`. Expected: FAIL.

- [ ] **Step 4: Implement `server/readings/zim.js`**

- Use `fs.promises.open` and positional `read`. Read the URL pointer list as a `BigUint64Array`.
- Keep the last decompressed cluster in memory, keyed by cluster number.
- Decompress with `zlib.zstdDecompressSync` for type 5.

- [ ] **Step 5: Run** the tests. Expected: PASS.

- [ ] **Step 6: Check the real file (decides whether Vikidia ships)**

```powershell
node -e "import('./server/importers.js').then(async ({downloadOnce}) => { const {file} = await downloadOnce('https://download.kiwix.org/zim/vikidia/vikidia_fr_all_nopic_2026-09.zim', 'data'); const {openZim} = await import('./server/readings/zim.js'); const z = await openZim(file); let n = 0; for await (const a of z.articles()) { if (n < 3) console.log(a.title, a.html.slice(0, 120)); n++; } console.log('articles', n); })"
```

- **Expected:** three French titles with HTML, then `articles` > 10000.
- **If it fails and can't be fixed in the reader:** stop and report to the user. Per the spec, Vikidia is then dropped: Task 5 leaves out the Vikidia source, and the rest proceeds.
- Use the newest `vikidia_fr_all_nopic_*.zim` in the Kiwix directory listing if 2026-09 has been replaced. Task 5 reads the listing and picks the newest.

- [ ] **Step 7: Commit** `feat: minimal ZIM reader`

---

### Task 4: Zip, HTML text and source parsers

**Files:**
- Create: `server/readings/zip.js`, `server/readings/html-text.js`, `server/readings/sources/{storybooks,storyweaver,vikidia,wikisource}.js`, `test/helpers/zip-builder.js`, `test/sources.test.js`
- Create fixtures: `test/fixtures/readings/storybooks-fr.md`, `storybooks-en.md`, `vikidia-chat.html`, `wikisource-fable.html`

**Interfaces:**
- Produces:
  - `readZip(buffer: Buffer): Map<string, Buffer>` (methods 0 and 8, via the central directory)
  - `htmlToText(html: string): string` (paragraphs separated by `\n\n`)
  - `parseStorybook(md: string): { title: string, text: string, credits: string, licence: string }`
  - `parseEpub(buffer: Buffer): { title: string, text: string, credits: string }`
  - `vikidiaArticle({ title, html }): { title: string, text: string } | null`
  - `wikisourceText(html: string): string`
  - `ParsedText = { title, text, credits?, licence? }`

Fixture sources:
- **Storybooks:** `https://raw.githubusercontent.com/global-asp/sbc-source/master/fr/0001_un-homme-tr%C3%A8s-grand.md` and `…/en/0001_a-very-tall-man.md`, saved verbatim.
- **Vikidia:** one article's HTML from the ZIM of Task 3, trimmed to the lead and the first `<h2>` section.
- **Wikisource:** `https://fr.wikisource.org/w/api.php?action=parse&page=Le_Corbeau_et_le_Renard&prop=text&format=json&formatversion=2`, with the `text` field saved.

- [ ] **Step 1: Write `test/helpers/zip-builder.js`**

`buildZip(files: Record<string, string|Buffer>, { deflate = true } = {}): Buffer` writes local headers, a central directory and the end record. Deflate uses `zlib.deflateRawSync`; CRC from `zlib.crc32`.

- [ ] **Step 2: Write failing tests**

```js
test('readZip reads stored and deflated entries', () => { /* buildZip({'a.txt':'x'},{deflate:false}) and deflate:true */ });
test('htmlToText keeps paragraphs, drops scripts, tables, references, and decodes entities', () => {
  assert.equal(htmlToText('<p>L&#8217;eau&nbsp;!</p><table><tr><td>x</td></tr></table><p>Il <b>pleut</b><sup class="reference">[1]</sup>.</p><script>x</script>'),
    'L’eau\u00a0!\n\nIl pleut.');
});
test('parseStorybook: title, pages as paragraphs, credits without the licence block', () => {
  const s = parseStorybook(read('storybooks-fr.md'));
  assert.equal(s.title, 'Un homme très grand');
  assert.ok(s.text.startsWith('Sa houe était trop courte.\n\nSa porte'));
  assert.ok(!s.text.includes('License'));
  assert.equal(s.credits, 'Texte : Cornelius Gulere · Illustrations : Catherine Groenewald · Traduction : Isabelle Duston, Véronique Biddau');
  assert.equal(s.licence, 'CC BY 4.0');
});
test('parseEpub follows the spine and drops attribution pages', () => {
  // buildZip: META-INF/container.xml → OEBPS/content.opf (dc:title, two dc:creator, spine p1,p2,attrib)
  // p1.xhtml "<p>Le roi court.</p>", p2.xhtml "<p>Le chien aussi.</p>", attrib.xhtml "… Creative Commons … StoryWeaver …"
  assert.deepEqual(parseEpub(buf), { title: 'Le gros roi', text: 'Le roi court.\n\nLe chien aussi.', credits: 'A, B' });
});
test('vikidiaArticle keeps the lead section, caps 400 words at a sentence end, null when under 40 words', () => {});
test('vikidiaArticle skips titles containing ":" and disambiguation pages', () => {});
test('wikisourceText drops page numbers, headers and notes', () => {});
```

- [ ] **Step 3: Run** `node --test test/sources.test.js`. Expected: FAIL.

- [ ] **Step 4: Implement**

- **`htmlToText`:**
  - remove `script, style, table, figure, sup.reference, .mw-editsection, .noprint` with their content;
  - block tags (`p, div, li, h1–h6, br, blockquote`) become paragraph breaks;
  - strip the remaining tags;
  - decode named entities (`amp lt gt quot apos nbsp laquo raquo rsquo lsquo ldquo rdquo hellip ndash mdash oelig eacute egrave agrave ccedil ecirc`) and numeric ones;
  - collapse runs of spaces and tabs (not NBSP), trim each paragraph, and drop empty ones.
- **`parseStorybook`:**
  - `# ` gives the title;
  - `##` separates pages;
  - the last block holds the `* Key: value` lines;
  - credits map Text→Texte, Illustration→Illustrations, Translation→Traduction, joined with ` · `;
  - `[CC-BY]` maps to `CC BY 4.0`.
- **`parseEpub`:** `container.xml` → OPF path → `dc:title`, `dc:creator` list, spine `idref`s → manifest hrefs (resolved relative to the OPF) → `htmlToText` on each. Drop pages matching `/Creative Commons|storyweaver\.org/i`.
- **`vikidiaArticle`:** take the HTML before the first `<h2`, convert with `htmlToText`, cut at the last sentence end at or before 400 words, return `null` under 40 words. Treat a page as disambiguation when the HTML contains `homonymie`.
- **`wikisourceText`:** remove `.ws-pagenum, .pagenum, .ws-noexport, .reference, .mw-headline`, then `htmlToText`.

- [ ] **Step 5: Run** the tests. Expected: PASS.

- [ ] **Step 6: Commit** `feat: parsers for reading sources`

---

### Task 5: Import pipeline and `npm run import:readings`

**Files:**
- Create: `server/readings/import.js`, `scripts/import-readings.js`, `seed/classics.json`, `test/import-readings.test.js`
- Modify: `package.json` (script `"import:readings": "node scripts/import-readings.js"`), `.env.example` (`STORYWEAVER_EMAIL=`, `STORYWEAVER_PASSWORD=`, `STORYWEAVER_LIMIT=300`)

**Interfaces:**
- Consumes: Tasks 1, 3, 4; `downloadOnce` from `server/importers.js`; `envLine` from `scripts/env-file.js`.
- Produces:
  - `ReadingInput = { source, sourceId, title, bodyFr, bodyEn?, sentencesEn?, sourceUrl, credits, licence, licenceUrl, sourceLevel?, audioUrl?, cefrLevel, names? }`
  - `upsertReading(pool, input: ReadingInput, lz): Promise<{ id: number, inserted: boolean } | null>` (null = skipped as under 40 words)
  - `runSources(pool, lz, sources: { name: string, run: (emit) => Promise<void> }[], log): Promise<{ name, count, error? }[]>`
  - `backfillCuratedLemmas(pool, lz): Promise<number>`
  - fetchers `storybooksSource(ctx)`, `storyweaverSource(ctx)`, `vikidiaSource(ctx)`, `wikisourceSource(ctx)` returning the `{ name, run }` shape, where `ctx = { fetchImpl, dataDir, env, userAgent }`.

- [ ] **Step 1: Write failing tests (database, with injected sources and no network)**

```js
test('upsertReading inserts with lemmas and word_count, then updates in place by (source, source_id)', async () => {});
test('a re-import keeps read_at, look-ups (with their sentence_fr) and questions', async () => {
  // insert, set read_at, insert a reading_lookups row with sentence_fr 'Il pleut.', upsert again with changed bodyFr
  // → same id, read_at unchanged, lookup still there with sentence_fr 'Il pleut.'
});
test('texts under 40 words are skipped', async () => {});
test('one failing source does not stop the others, and the summary names it', async () => {
  const summary = await runSources(pool, lz, [
    { name: 'a', run: async (emit) => { await emit(sample('a1')); } },
    { name: 'b', run: async () => { throw new Error('login failed'); } },
    { name: 'c', run: async (emit) => { await emit(sample('c1')); } },
  ], () => {});
  assert.deepEqual(summary.map((s) => [s.name, s.count, s.error ?? null]), [['a', 1, null], ['b', 0, 'login failed'], ['c', 1, null]]);
});
test('backfillCuratedLemmas fills lemmas for seeded readings', async () => {});
```

- [ ] **Step 2: Run** `node --test test/import-readings.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement `server/readings/import.js`**

- `upsertReading` computes `lemmas = textLemmas(bodyFr, lz, { names })` and `word_count = lemmas.length`. It inserts `on conflict (source, source_id) where source <> 'curated' do update` on text and metadata columns only.
- `sentences_en`, when given, is `{ "0": "…", … }`. For Storybooks Canada, pair page *i* of fr with page *i* of en and store `body_en` instead (the reader's **Show English** works then). Leave `sentences_en` empty.
- `cefrLevel` mapping:
  - Storybooks level 1–2 → A1, 3–5 → A2;
  - StoryWeaver 1–2 → A1, 3 → A2, 4 → B1;
  - Vikidia → B1;
  - Wikisource → B2.

- [ ] **Step 4: Implement the four fetchers**

Every request sends the User-Agent, runs one at a time, and has a 30 s timeout.

- **storybooks:**
  - list `https://api.github.com/repos/global-asp/sbc-source/contents/fr` and `…/en`; pair files by their 4-digit prefix;
  - get raw files from `download_url`; levels from `storybookscanada.ca/stories/fr/`, or leave null;
  - audio: list `https://gitlab.com/api/v4/projects/global-asp%2Fgsn-audio/repository/tree?path=fr/<NNNN>`, then `audio_url = https://gitlab.com/global-asp/gsn-audio/-/raw/master/fr/<NNNN>/<file>.mp3` for the non-folder mp3 entry;
  - `source_url = https://storybookscanada.ca/stories/fr/`, `licence_url = https://creativecommons.org/licenses/by/4.0/`.
- **storyweaver:**
  - POST `https://storyweaver.org.in/api/v1/users/sign_in` with form fields `api_v1_user[email]`, `api_v1_user[password]`, `api_v1_user[remember_me]=false`, keeping the cookies;
  - page through `GET /api/v1/books-search?languages[]=French&sort=Ratings&per_page=24&page=N` until `env.STORYWEAVER_LIMIT` (default 300) books;
  - per book: `GET /node/api/v1/stories/<slug>/translations_and_videos` → the `downloadLinks` entry of type `ePub` → download → `parseEpub`;
  - `source_level = 'StoryWeaver ' + level`, `source_url = https://storyweaver.org.in/en/stories/<slug>`, licence CC BY 4.0;
  - throw `StoryWeaver: login failed — check STORYWEAVER_EMAIL / STORYWEAVER_PASSWORD in .env` when the login response lacks the email.
- **vikidia:**
  - read the Kiwix listing `https://download.kiwix.org/zim/vikidia/`, pick the newest `vikidia_fr_all_nopic_*.zim`, `downloadOnce` into `data/`;
  - iterate `openZim(...).articles()` → `vikidiaArticle`;
  - `source_id = url`, `source_url = https://fr.vikidia.org/wiki/<url>`, licence `CC BY-SA 3.0` / `https://creativecommons.org/licenses/by-sa/3.0/`, `credits = 'Contributeurs de Vikidia'`.
- **wikisource:**
  - for each `{ title, author }` in `seed/classics.json`: `GET https://fr.wikisource.org/w/api.php?action=parse&page=<title>&prop=text&format=json&formatversion=2` → `wikisourceText`;
  - licence `Domaine public`, `licence_url = https://fr.wikisource.org/wiki/Wikisource:Droit_d%E2%80%99auteur`.

`seed/classics.json` lists 60 short public-domain texts:
- La Fontaine, Fables, livre I: about 20;
- Perrault, Contes: 8;
- Daudet, *Lettres de mon moulin*: about 12 chapters;
- Maupassant short stories under 3,000 words: about 20.

Use exact Wikisource page titles, each checked once with the API during this step.

- [ ] **Step 5: Implement `scripts/import-readings.js`**

1. Load config, `ensureDatabase`, `migrate`.
2. `downloadOnce` Lexique (same URL as `scripts/import-lexique.js`) → `parseLexiqueForms` → `saveWordForms` → `resetLemmatizer` → `loadLemmatizer`.
3. **StoryWeaver login:** when `STORYWEAVER_EMAIL` or `STORYWEAVER_PASSWORD` is missing and stdin is a TTY, ask (password hidden, same technique as `askSecret` in `scripts/setup.js`). Append both to `.env` with `envLine`. When it isn't a TTY, skip StoryWeaver with a message.
4. `runSources` with the four sources, then `backfillCuratedLemmas`.
5. Print `storybooks 40 · storyweaver 300 · vikidia 2140 · wikisource 60` and one line per failure. Exit code 1 only if every source failed.

- [ ] **Step 6: Run** `npm test`. Expected: PASS. Then run `npm run import:readings` against the dev database. Expected: a per-source summary, with storybooks ≈ 40 and wikisource ≈ 60. Fix parser issues found on real data, and add a fixture plus a test for each.

- [ ] **Step 7: Commit** `feat: npm run import:readings` (do not commit `.env` or `data/`)

---

### Task 6: Library API and reading detail

**Files:**
- Create: `server/routes/library.js`, `test/library-api.test.js`
- Modify: `server/app.js` (mount `libraryRoutes(deps)`), `server/routes/reading.js` (GET `/readings/:id` extended)

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces:
  - `GET /api/library?band=<id>&source=all|stories|articles|classics|tutor` → `{ band, readings: LibraryRow[], nearest: { band, count } | null }`
  - `LibraryRow = { id, title, source, sourceLevel, words, minutes, pct, band, newWords, read, hasAudio, adaptedFrom }`
  - `GET /api/readings/:id`: adds `source, credits, licence, licenceUrl, sourceUrl, audioUrl, adaptedFrom, targetBand, pct, band, sentencesEn`. For non-curated rows, each word run's `known` comes from `loadKnown`. Curated (seeded) readings keep today's seed-based `known` (spec §5.1), though they still get `pct`/`band` and appear in the library. Runs keep their current `itemId` matching.
  - Helper `readingSentences(row): { text, start }[]` (`sentencesOf(row.body_fr)`), shared by Tasks 8–11.

Source groups:

| Group | Sources |
|---|---|
| stories | storybooks, storyweaver, curated |
| articles | vikidia |
| classics | wikisource, plus adaptations whose original is wikisource |
| tutor | llm rows with `adapted_from` null |

- [ ] **Step 1: Write failing API tests** (same harness as `test/content-api.test.js`; build a lemmatizer with `saveWordForms` from a small TSV)

```js
test('lists only the requested band, ordered by usefulness then unread then shorter', async () => {});
test('a learner with no cards sees every text as deep end; other bands are empty and name the nearest band with texts', async () => {
  const { body } = await call('GET', '/api/library?band=stretch');
  assert.deepEqual(body.readings, []); assert.deepEqual(body.nearest, { band: 'deep', count: 3 });
});
test('source filter groups sources', async () => {});
test('unknown band or source is a 400', async () => {
  assert.equal((await call('GET', '/api/library?band=medium')).status, 400);
});
test('rows report words, minutes (100 wpm, at least 1), newWords and read', async () => {});
test('GET /api/readings/:id marks words known from cards for imported readings', async () => {});
test('GET /api/readings/:id keeps seed-based known flags for curated readings', async () => {});
```

- [ ] **Step 2: Run** `node --test test/library-api.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Load every reading with non-null `lemmas` once per request (`id, title, source, source_level, word_count, read_at, audio_url, adapted_from, lemmas`).
  - Compute `coverage` against `loadKnown`, then filter, score and sort in memory.
  - `newWords = unknown.size`.
  - The 400 message is `band must be one of easy, comfortable, stretch, hard, deep`.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat: reading library API`

---

### Task 7: Model rotation and tutor reply validators

**Files:**
- Create: `server/readings/validate.js`, `test/validate.test.js`
- Modify: `server/llm.js`, `test/llm.test.js`

**Interfaces:**
- Produces:
  - `llm.chatJson(messages, keys, { rotate: true })`: with ≥ 2 reachable servers, consecutive rotating calls alternate between them; otherwise the existing behaviour.
  - In `validate.js`:
    - `validateLookup(reply): { meaningEn, lemma, pos, gender, noteEn, dictionaryEn } | null`
    - `validateQuestions(reply, sentences, lz): Question[] | null`
    - `validateStory(reply, lz): { title, bodyFr, sentencesEn: string[] | null } | null`
    - `FUNCTION_WORDS: Set<string>`
    - `TutorReplyError` (status 502, `expose: true`, message `The tutor sent back something unusable. Try again.`)
  - `Question = { questionEn, optionsEn: string[4], questionFr, optionsFr: string[4], answer: 0..3, evidenceSentence: number }`

- [ ] **Step 1: Write failing tests**

```js
// test/llm.test.js
test('rotate alternates between two healthy servers', async () => { /* two fake endpoints; 3 rotating calls → models A, B, A */ });
test('rotate with one healthy server always uses it', async () => {});
// test/validate.test.js
test('validateLookup requires a non-empty meaning of at most 200 characters', () => {});
test('validateQuestions drops bad items and fails under 3 valid ones', () => {
  // 4 items: one with duplicate options, one with evidenceSentence 99 → 2 valid → null
});
test('validateQuestions rejects evidence that shares no content word with the question or correct option', () => {});
test('validateStory: 100–600 words, ≥ 60% of tokens in Lexique, sentencesEn kept only when lengths match', () => {});
```

- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **Rotation:** a counter in `createLlmClient`. On a rotating call, gather the reachable servers (same probes as `firstReachable`) and pick `reachable[counter++ % reachable.length]`.
  - **Content words:** lemmas of length ≥ 3 not in `FUNCTION_WORDS`. `FUNCTION_WORDS` = `le la les un une des de du et ou à au aux en ce cet cette ces il elle ils elles je tu nous vous on qui que quoi dans sur sous pour par avec sans pas ne plus est sont a ont être avoir faire son sa ses leur leurs mon ma mes ton ta tes`.
  - **"In Lexique":** `lz.freqOf(lemma) > 0` for non-empty lemmas.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: model rotation and tutor reply checks`

---

### Task 8: Look-ups and sentence English

**Files:**
- Create: `server/readings/tutor.js`, `test/lookup-api.test.js`
- Modify: `server/routes/library.js`

**Interfaces:**
- Consumes: Tasks 6–7, `askJson`-style health check (export a helper `askTutorJson(llm, messages, keys, opts)` from `tutor.js`, mirroring `askJson` in `server/chat.js`).
- Produces:
  - `POST /api/readings/:id/lookup { sentenceIndex, text }` → `{ id, text, lemma, meaningEn, noteEn, pos, gender, dictionary: string[], courseMeanings: string[] | null, offline: boolean }`. `text` may span consecutive sentences starting at `sentenceIndex`; it is then matched against those sentences joined with a space, and `sentence_fr` stores the joined sentences.
  - `POST /api/readings/:id/sentence-en { sentenceIndex }` → `{ sentenceIndex, en: string | null, offline: boolean }`
  - `lookupMeaning(llm, { sentence, text, level })` and `translateSentence(llm, { sentence })` in `tutor.js`.

Look-up prompt (system): `You explain French to an English-speaking learner. Given a sentence and a word or phrase from it, reply ONLY with JSON {"meaning_en": the meaning of the selection in this sentence (a short English translation), "lemma": the base form(s), "pos": part of speech, "gender": "m"|"f"|null, "note_en": one short note on usage or grammar, or null, "dictionary_en": [1–2 common general meanings of the base word]}.` User: JSON `{ sentence, selection }`. Temperature 0.2.

- [ ] **Step 1: Write failing tests**

```js
test('a look-up is answered by the tutor, saved, and a repeat tap does not call it again', async () => {});
test('selection matching ignores curly vs straight apostrophes and NBSP', async () => { /* text "l'école" in sentence "Il va à l’école." → 200 */ });
test('a selection spanning two sentences matches from sentenceIndex and stores both sentences', async () => {});
test('400 for a sentence index out of range, empty or punctuation-only text, more than 25 words, or text not in the sentence', async () => {});
test('offline: the look-up is saved without a meaning; course meanings are returned when the word is an item', async () => {});
test('offline then online: the next tap fills the saved look-up', async () => {});
test('sentence English: from sentences_en when present, else the tutor, then cached', async () => {});
```

- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **Matching:** normalise both strings with `wordKey` and collapse `[\s\u00a0\u202f]+` to one space.
  - **Storage:** upsert the look-up on `(reading_id, sentence_index, text)`, saving `sentence_fr`. `courseMeanings` uses the same item lookup as `/readings/:id/add-word`.
  - **Offline:** a `LlmOfflineError` from the tutor gives `offline: true`, never a 503.
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat: in-context look-ups and sentence translations`

---

### Task 9: Questions and attempts

**Files:**
- Create: `test/questions-api.test.js`
- Modify: `server/routes/library.js`, `server/readings/tutor.js`, `server/readings/coverage.js` (`questionLangs`)

**Interfaces:**
- Produces:
  - `questionLangs(band: string, n: number): ('en'|'fr')[]`
  - `GET /api/readings/:id/questions?band=<id>` → `{ questions: { id, position, lang, question, options, questionEn, optionsEn, answer, evidenceSentence }[], offline?: true }`. `questionEn`/`optionsEn` are present only for French items; answers are included (single-user app).
  - `POST /api/readings/:id/attempt { band, correctEn, totalEn, correctFr, totalFr }` → `{ id, readAt }`. Sets `read_at`.
  - `generateQuestions(llm, { title, sentences })` in `tutor.js`.

The prompt asks for 4 questions, each with English and French versions of the question and 4 options, `answer`, and `evidence_sentence` (the 0-based index into the numbered sentences supplied). Temperature 0.3, validated with `validateQuestions`, one retry, then `TutorReplyError`.

- [ ] **Step 1: Write failing tests**

```js
test('questionLangs follows the band rule', () => {
  assert.deepEqual(questionLangs('easy', 4), ['en','en','en','en']);
  assert.deepEqual(questionLangs('stretch', 4), ['en','en','en','fr']);
  assert.deepEqual(questionLangs('hard', 5), ['en','en','fr','fr','fr']);
  assert.deepEqual(questionLangs('deep', 3), ['fr','fr','fr']);
});
test('questions are generated once, saved, and served in the band\'s language mix', async () => {});
test('an invalid reply is retried once, then 502 with the tutor error message, and nothing is saved', async () => {});
test('offline with no saved questions → { questions: [], offline: true }', async () => {});
test('attempt saves the split score and marks the reading read', async () => {});
```

- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** them. Expected: PASS.
- [ ] **Step 5: Commit** `feat: comprehension questions with French on harder bands`

---

### Task 10: Recap and queueing

**Files:**
- Create: `test/recap-api.test.js`
- Modify: `server/routes/library.js`, `server/session.js` (`NEW_ORDER`)

**Interfaces:**
- Produces:
  - `GET /api/readings/:id/recap` → `{ lookups: { id, text, sentenceFr, meaningEn, noteEn, lemma, recapResult, added, alreadyCarded, preselected }[] }`
  - `POST /api/readings/:id/recap/result { lookupId, result: 'knew'|'didnt' }` → `{ ok: true }`
  - `POST /api/readings/:id/recap/add { lookupIds: number[] }` → `{ added, queued, withoutMeaning, alreadyCarded, newPerDay }`
  - `NEW_ORDER` = `(i.queued_at is not null) desc, i.queued_at, (i.source = 'user') desc, not (i.cefr_level = any($1::text[])), i.cefr_level, i.unit, i.freq_rank nulls last, i.id`

**Adding one look-up:**
1. **Target fr:** the look-up's single-word `lemma` when present and different from the text, else `wordKey(text)`.
2. **Existing non-drill item** with `lower(fr)` equal to the target:
   - with cards → `alreadyCarded`;
   - without → `queued_at = coalesce(queued_at, now())`, `example_fr = coalesce(example_fr, sentence_fr)`, `example_en = coalesce(example_en, <sentence English if cached>)` → `queued`.
3. **Otherwise insert an item:**
   - `kind` is `phrase` when the target contains a space, else `word`;
   - `en` is `[meaning_en, ...dictionary_en]` de-duplicated, at most 3; `[]` when there is no meaning, which counts as `withoutMeaning`;
   - `cefr_level` is the reading's; `source 'user'`; `example_fr` is the sentence; `example_en` the cached English;
   - `tags` include `'reading'`, plus `'met as <text>'` when the target differs from the text;
   - `queued_at` is now; `on conflict do nothing`, then re-select.
4. Set `reading_lookups.added_item_id`. Look-ups that already have one are skipped.

`preselected` is `recapResult !== 'knew' && !added && !alreadyCarded`.

- [ ] **Step 1: Write failing tests**

```js
test('adds the base word with the sentence as example and the met-as note', async () => { /* lookup 'irai' lemma 'aller' not an item → item fr 'aller', tags include 'met as irai' */ });
test('a course word without cards is queued, not duplicated, and introduceItems picks it first', async () => {});
test('a word already carded is reported, not changed', async () => {});
test('adding twice (double click) creates one item and counts it once', async () => {});
test('a look-up without meaning is added with empty en and shows in GET /api/items/unglossed', async () => {});
test('new_per_day still caps what introduceItems creates after a large recap', async () => {});
test('recap/result saves knew/didnt and preselected follows it', async () => {});
```

- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement.** Use `withTransaction` from `server/session.js`.
- [ ] **Step 4: Run** `npm test`. Expected: PASS, including the existing session tests.
- [ ] **Step 5: Commit** `feat: reading recap queues looked-up words`

---

### Task 11: Tutor stories and adapted versions

**Files:**
- Create: `test/story-api.test.js`
- Modify: `server/readings/tutor.js`, `server/routes/library.js`

**Interfaces:**
- Produces:
  - `POST /api/library/story { band, topic? }` (topic ≤ 80 chars) → 201 `{ id, title, band: <requested>, landedBand, pct }`
  - `POST /api/readings/:id/adapt { band }` → 201 (new) or 200 (existing `adapted_from = id and target_band = band`) with the same shape
  - `targetWords(pool, band): Promise<{ fr, en }[]>`: non-drill `word` items without cards, `cardinality(en) > 0`, ordered by `NEW_ORDER`, limited per band
  - `nextGenre(pool): Promise<string>`: the genre after the newest `llm` reading's, or the first
  - `writeStory(llm, { band, topic, known: string[], targets, genre, feedback? })` and `adaptText(llm, { band, title, bodyFr, known, feedback? })`

The story prompt carries the Global Constraints values:
- the known base words as a comma-separated list;
- the targets as `fr (en)`, each to be used at least 3 times;
- the band's coverage target as a percentage range;
- length 150–400 words, the genre, a narrator persona, and the topic.

It asks for `{ "title", "body_fr", "sentences_en": [one English sentence per French sentence] }`, at temperature 0.8 with `rotate: true`.

The adaptation prompt says: *elaborate* (restate, explain in passing, split long sentences), keep the events and as much original wording as the band allows, and don't summarise.

**Procedure:**
1. Generate and run `validateStory`. If invalid, retry once, then throw `TutorReplyError`.
2. Compute `coverage(textLemmas(body))` → `landedBand`.
3. If `landedBand ≠ band`, call again once with `feedback`:
   - too hard → "Replace these words: …" (up to 15 unknown lemmas, most frequent first);
   - too easy → "Use more new words, including: …" (the targets).
4. Keep the attempt whose band is closest to the request.
5. Insert:
   - `source 'llm'`, `source_id = 'llm-' + randomUUID()`, `credits 'Écrit par le tuteur (' + model + ')'`;
   - `licence 'Texte généré'` and `licence_url null`;
   - `target_band`, `genre`, `sentences_en`;
   - `cefr_level` from the band: easy/comfortable → the learner's `currentLevel`, stretch → the same level, hard/deep → the next CEFR level.
6. Adaptations copy `credits + ' · adapté par le tuteur'`, `source_url`, `licence`, `licence_url` and set `adapted_from`.

- [ ] **Step 1: Write failing tests**

```js
test('a story inside the band is saved with its genre, targets used and landedBand = band', async () => {});
test('a story outside the band is retried once with the unknown words, then saved honestly as landed', async () => {});
test('genres rotate: two stories never share a genre back to back', async () => {});
test('a learner with zero cards gets the first course words as targets', async () => {});
test('invalid JSON twice → 502 and no reading saved', async () => {});
test('offline → 503 for story and adapt', async () => {});
test('adapt reuses an existing adaptation for the same band and links adapted_from', async () => {});
test('the story call asks for rotation', async () => { /* fake llm log: opts.rotate === true */ });
```

- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: tutor stories and adapted versions`

---

### Task 12: Library screen

**Files:**
- Create: `public/views/library.js`
- Modify: `public/app.js` (route `{ pattern: /^\/reading$/, screen: 'library', nav: '#/reading', view: libraryView }` and `{ pattern: /^\/reading\/(\d+)$/, screen: 'reading', nav: '#/reading', view: readingPageView }`), `public/index.html` (nav link `Reading` after Lessons), `public/styles.css`

**Interfaces:**
- Consumes: `GET /api/library`, `PUT /api/settings { reading_band }`, `POST /api/library/story`, `/api/health`.
- Produces: `libraryView(root, { signal })`. Rows link to `#/reading/<id>`. `readingPageView` lives in Task 13.

Screen:
1. Band segmented control (`.segmented`, `aria-pressed`), the labels from Global Constraints with their coverage under each: `98%+`, `95–98%`, `90–95%`, `85–90%`, `under 85%`. Choosing one saves the setting and reloads the list.
2. Source chips: All · Stories · Articles · Classics · Tutor.
3. **Write me a story** with a topic input (maxlength 80). Disabled with the title `The tutor is offline` when `/api/health` says so. On success, navigate to the new reading and show a toast if `landedBand ≠ band`: `Came out as {Label} ({pct}%)`.
4. List rows: title (lang fr), source badge, `{words} words · ~{minutes} min`, `{pct}% known`, `{newWords} new words`, source level, 🎧 if audio, ✓ if read.
5. Empty band: `Nothing at this level yet.`, a button `Show {Nearest label} ({count})`, and the story button.

- [ ] **Step 1: Implement** following `public/views/my-words.js` patterns (`el`, `api`, `toast`, signal-aware fetches).
- [ ] **Step 2: Verify by hand.** Run `npm start`, open `http://localhost:3000/#/reading`:
  - switch bands, and check the setting persists after a reload;
  - filter by source;
  - generate a story (tutor online), and confirm the button is disabled with the offline title when `LLM_BASE_URL` points nowhere.
- [ ] **Step 3: Commit** `feat: reading library screen`

---

### Task 13: Reader upgrade, questions and recap screens

**Files:**
- Create: `public/views/reading-after.js`
- Modify: `public/views/reading.js`, `public/styles.css`, `public/lib/select-speak.js` (export `selectionIn(host)`)

**Interfaces:**
- Consumes: Tasks 6, 8–11 endpoints.
- Produces:
  - `readingPageView(root, { signal, params })` (exported from `reading.js`): loads `/readings/:id`, runs `readingStep(root, reading, { signal, band, after: 'full' })`;
  - `readingStep(root, reading, { signal, band?, after = 'full' | 'skippable' })`, which keeps resolving when done (the session uses `'skippable'` once its timer has run out);
  - `runAfterReading(root, reading, { signal, band, skippable }): Promise<void>` in `reading-after.js`.

Reader changes:

1. **Header:**
   - credit line per Global Constraints;
   - band chip `{Label} · {pct}% known` (when the reading has `band`);
   - `<audio controls>` when `audioUrl` is set, with a speed `<select>` 0.75/1/1.25;
   - **Show original** when `adaptedFrom`;
   - **Read an adapted version** when `bandIndex(reading.band) > bandIndex(selected) + 1`, which posts `/adapt` and navigates to the result.
2. `.reading-body { white-space: pre-line }` so `\n\n` shows as paragraph breaks.
3. **Tapping a word** posts `/lookup` for that word with its sentence index. Each sentence span gets `data-index`. The popup layout (spec §6.2):
   - the meaning in this sentence, plus the note;
   - `Course: …` when `courseMeanings`;
   - 🔊;
   - **EN** (posts `/sentence-en`, shows the sentence's English under it);
   - offline text `Meaning needs the tutor` when `offline` and nothing else.

   The current *Add to my cards* button is removed from the popup; adding happens in the recap.
4. **Selecting a phrase:** the selection inside one `.reading-body` opens the same popup for the selected text, using `selectionIn(host)` from `public/lib/select-speak.js` (returns `{ text, range } | null`, reusing `selectionInScope`'s checks). `sentenceIndex` is the `data-index` of the sentence where the selection starts; a multi-sentence selection sends that index and the full text (Task 8 handles it). Over 25 words → toast `Select a word, phrase or sentence`.
5. **Show English** stays for `bodyEn`.

`reading-after.js`:
1. **Questions:** fetch `?band=`.
   - Show one at a time with 4 option buttons. French questions are `lang="fr"`, tappable through the same popup, and have an **EN** toggle.
   - After a choice: mark it right or wrong, scroll to and highlight `.sentence[data-index=evidenceSentence]`, then **Next**.
   - At the end, post `/attempt` and show `English {a}/{b} · French {c}/{d}`.
   - If `offline` and no questions, skip.
2. **Recap:** fetch `/recap`. Each row shows the sentence with the selection in bold, then **Reveal** → meaning → **Knew it** / **Didn't** (posts `/recap/result` and updates the checkbox), plus a checkbox (`preselected`).
   - **Add to my cards** posts `/recap/add` with the ticked ids and shows `{added + queued} added — they come first among your new words ({newPerDay} a day)`, plus `{withoutMeaning} need a meaning in My words` with a link when > 0.
   - **Skip** when `skippable`. No look-ups → skip the recap.
3. `runReading(ctx)` in `reading.js` passes `band: 'stretch'` for questions and `after: ctx.timeUp() ? 'skippable' : 'full'`, using the `timeUp()` that `public/views/session.js` already puts on `ctx`.

- [ ] **Step 1: Implement** the reader changes.
- [ ] **Step 2: Implement** `reading-after.js`.
- [ ] **Step 3: Run** `npm test`. Expected: PASS.
- [ ] **Step 4: Verify by hand** with the tutor online:
  - open a Storybooks story and play its native audio;
  - tap a word, then select a phrase across a comma, and check the meanings fit the sentence;
  - use **EN**;
  - finish, answer the questions on Stretch (one in French) and on Deep end (all French);
  - in the recap, Reveal / Knew it, add, and check that the words appear first in the next session's new block;
  - do it again with the tutor offline and check every offline message in spec §6.2/§6.3;
  - run a daily session on a reading day: the new popup works and the recap has Skip once time is up.
- [ ] **Step 5: Commit** `feat: reader with in-context look-ups, questions and recap`

---

### Task 14: README and end-to-end check

**Files:** Modify `README.md`, `test/llm.test.js` (live tests behind `LLM_LIVE=1`)

- [ ] **Step 1: Add live tests**, skipped unless `process.env.LLM_LIVE === '1'`:
  - one `lookupMeaning` on `{ sentence: 'Il lui fait goûter son huile.', text: 'fait goûter' }` returns a validated meaning;
  - one `writeStory` at `stretch` returns a story that `validateStory` accepts.
- [ ] **Step 2: Update `README.md`:**
  - a **Reading library** subsection under §3: bands table, sources, the recap;
  - `npm run import:readings` under *Optional* (what it downloads, roughly how big — the Vikidia file is about 100 MB, StoryWeaver needs a free account and asks for it once, it's safe to rerun);
  - reading shortcuts in §6;
  - the reading-specific research bullets in *Why it works* (Yanagisawa et al. 2020; Laufer & Rozovski-Roitblat 2011; Waring & Takaki 2003; Hu & Nation 2000);
  - attribution and licences for Storybooks Canada (CC BY 4.0), StoryWeaver (CC BY 4.0), Vikidia (CC BY-SA 3.0) and Wikisource (public domain) in §13.
- [ ] **Step 3: Run** `npm test`. Expected: PASS. Then run `$env:LLM_LIVE=1; npm test` with the tutor online. Expected: PASS.
- [ ] **Step 4: Commit** `docs: reading library in README; live tutor tests`
