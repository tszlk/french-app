import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { getTestPool } from './helpers/db.js';
import { fakeLlm } from './helpers/fake-llm.js';
import { createApp } from '../server/app.js';
import { LlmError } from '../server/llm.js';
import { aggregateReport, renderReportMarkdown, writeReport } from '../server/report.js';

const TZ = 'Asia/Hong_Kong';
const NOW = new Date('2026-11-06T20:00:00+08:00');
const FIXTURE = new URL('./fixtures/review-log.sql', import.meta.url);

let pool;
let data;
const tempDirs = [];

function specOf(report) {
  const md = renderReportMarkdown(report, null);
  return md.slice(md.indexOf(`## For the Phase ${report.phase + 1} spec`));
}

// The bullet lines under a ### heading.
function section(markdown, heading) {
  const lines = markdown.split('\n');
  const start = lines.indexOf(heading);
  assert.notEqual(start, -1, `missing ${heading}`);
  const out = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('#')) break;
    if (line.startsWith('- ')) out.push(line);
  }
  return out;
}

async function tempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'french-report-'));
  tempDirs.push(dir);
  return dir;
}

before(async () => {
  pool = await getTestPool();
  await pool.query(await readFile(FIXTURE, 'utf8'));
  data = await aggregateReport(pool, { now: NOW, tz: TZ });
});

after(async () => {
  await pool.end();
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('aggregateReport', () => {
  test('header fields come from settings and now', () => {
    assert.equal(data.generatedAt, NOW.toISOString());
    assert.equal(data.phase, 1);
    assert.equal(data.builtUpTo, 'A2');
  });

  test('groups activity into local days, counting rated reviews and capped minutes', () => {
    assert.equal(data.time.days.length, 3);
    assert.deepEqual(data.time.days, [
      { date: '2026-11-04', minutes: 1.8, reviews: 37 },
      { date: '2026-11-05', minutes: 1, reviews: 6 },
      { date: '2026-11-06', minutes: 0.3, reviews: 3 },
    ]);
    assert.equal(data.time.avgMinutes, 1);
  });

  test('streak counts consecutive local days up to today', () => {
    assert.equal(data.time.streak, 3);
  });

  test('streak ends yesterday when nothing happened yet today, and is 0 after a missed day', async () => {
    const nextDay = await aggregateReport(pool, { now: new Date('2026-11-07T10:00:00+08:00'), tz: TZ });
    assert.equal(nextDay.time.streak, 3);
    const missed = await aggregateReport(pool, { now: new Date('2026-11-08T10:00:00+08:00'), tz: TZ });
    assert.equal(missed.time.streak, 0);
  });

  test('levels come from computeMastery, with the items introduced (with a card) per level', async () => {
    assert.deepEqual(data.levels.map((l) => l.level), ['A1', 'A2', 'B1', 'B2', 'C1', 'C2']);
    const { rows: [{ n }] } = await pool.query(
      `select count(distinct i.id)::int as n from items i join cards c on c.item_id = i.id
        where i.cefr_level = 'A1' and cardinality(i.en) > 0`,
    );
    assert.ok(n > 0);
    assert.deepEqual(data.levels[0], { level: 'A1', total: 6, introduced: n, mastered: 0, pct: 0 });
    assert.equal(data.levels[1].introduced, 0);

    const { rows: [fresh] } = await pool.query(
      // The fixture sets ids by hand, so the sequence is behind: pick an id past them.
      `insert into items (id, kind, fr, en, cefr_level, source)
       select max(id) + 1, 'word', 'neuf', '{new}', 'A1', 'curated' from items returning id`,
    );
    try {
      const [a1] = (await aggregateReport(pool, { now: NOW, tz: TZ })).levels;
      assert.deepEqual([a1.total, a1.introduced], [7, n], 'an item without cards counts in total only');
    } finally {
      await pool.query('delete from items where id = $1', [fresh.id]);
    }
  });

  test('retention is the pass rate of rated reviews of already-reviewed cards', () => {
    assert.deepEqual(data.retention, { target: 0.9, actual: 31 / 38 });
  });

  test('the target retention is the retention setting', async () => {
    await pool.query(`update settings set value = '0.85' where key = 'retention'`);
    try {
      assert.equal((await aggregateReport(pool, { now: NOW, tz: TZ })).retention.target, 0.85);
    } finally {
      await pool.query(`update settings set value = '0.9' where key = 'retention'`);
    }
  });

  test('accuracy by skill counts only rated reviews', () => {
    const a = data.accuracyBySkill;
    assert.equal(a.recognition, 19 / 20);
    assert.equal(a.production, 14 / 20);
    assert.equal(a.drills, 4 / 6);
    assert.equal(a.listening, 6 / 10);
    assert.equal(a.roleplay, 1 / 4);
    assert.deepEqual(data.countsBySkill, { recognition: 20, production: 20, drills: 6, listening: 10, roleplay: 4 });
  });

  test('error types are sorted by count, descending', () => {
    assert.equal(data.errorTypes[0].type, 'gender');
    assert.deepEqual(data.errorTypes, [{ type: 'gender', count: 5 }, { type: 'conjugation', count: 2 }]);
  });

  test('weak grammar lists lessons with at least 5 drill reviews', () => {
    assert.deepEqual(data.weakGrammar, [
      { lessonSlug: 'a1-01-etre', title: 'Être — to be', lapses: 3, reviews: 5, accuracy: 0.6 },
    ]);
  });

  test('leeches are cards ordered by lapses', () => {
    assert.equal(data.leeches[0].lapses, 5);
    assert.deepEqual(data.leeches, [
      { fr: 'le chat', en: 'cat', direction: 'prod', lapses: 5 },
      { fr: 'je suis', en: 'I am', direction: 'drill', lapses: 2 },
      { fr: 'ma maison est rouge', en: 'my house is red', direction: 'recog', lapses: 1 },
      { fr: 'tu es', en: 'you are', direction: 'drill', lapses: 1 },
    ]);
  });

  test('pair contrasts and voices are sorted by accuracy, ascending', () => {
    assert.equal(data.pairContrasts[0].contrast, 'u/ou');
    assert.deepEqual(data.pairContrasts, [
      { contrast: 'u/ou', trials: 5, accuracy: 0.4 },
      { contrast: 'é/è', trials: 5, accuracy: 0.8 },
    ]);
    assert.deepEqual(data.voices, [
      { voice: 'fr-FR-HenriNeural', trials: 5, accuracy: 0.4 },
      { voice: 'fr-FR-DeniseNeural', trials: 5, accuracy: 0.8 },
    ]);
  });

  test('role-play corrections are grouped by error type with examples', () => {
    assert.deepEqual(data.roleplayCorrections, [
      {
        error_type: 'gender',
        count: 2,
        examples: [
          { said: 'Je voudrais un baguette.', corrected: 'Je voudrais une baguette.' },
          { said: 'Le table est libre ?', corrected: 'La table est libre ?' },
        ],
      },
      {
        error_type: 'conjugation',
        count: 1,
        examples: [{ said: 'Nous avons allé au café hier.', corrected: 'Nous sommes allés au café hier.' }],
      },
    ]);
  });

  test('feedback holds both notes, grouped by screen', () => {
    assert.deepEqual(data.feedback, [
      {
        screen: 'review',
        notes: [{ ts: '2026-11-04T01:20:00.000Z', text: 'Prod cards for nouns should show the gender after a miss.' }],
      },
      { screen: 'pairs', notes: [{ ts: '2026-11-05T11:25:00.000Z', text: 'Henri\'s voice is hard to hear on u/ou.' }] },
    ]);
  });

  test('an empty history gives null rates and empty lists', async () => {
    const empty = await getTestPool();
    try {
      const report = await aggregateReport(empty, { now: NOW, tz: TZ });
      assert.deepEqual(report.time, { days: [], streak: 0, avgMinutes: 0 });
      assert.equal(report.retention.actual, null);
      assert.deepEqual(Object.values(report.accuracyBySkill), [null, null, null, null, null]);
      assert.deepEqual(Object.values(report.countsBySkill), [0, 0, 0, 0, 0]);
      assert.deepEqual(report.feedback, []);
      const spec = specOf(report);
      assert.match(spec, /^## For the Phase 2 spec/);
      assert.match(spec, /needs 5\+ drill reviews per lesson/);
      assert.match(spec, /needs 5\+ trials per contrast/);
    } finally {
      await empty.end();
      // The empty pool reset the shared test schema; restore the fixture for later tests.
      await pool.query(await readFile(FIXTURE, 'utf8'));
    }
  });
});

describe('renderReportMarkdown', () => {
  test('has the heading, the sections in order and the Phase 2 spec last', () => {
    const md = renderReportMarkdown(data, null);
    assert.ok(md.startsWith('# Learner report — Phase 1 (A2)\n'));
    const headings = md.split('\n').filter((line) => line.startsWith('## '));
    assert.deepEqual(headings, [
      '## Time',
      '## Levels',
      '## Retention',
      '## Accuracy by skill',
      '## Error types',
      '## Weak grammar',
      '## Leeches',
      '## Minimal-pair contrasts',
      '## Voices',
      '## Role-play corrections',
      '## Feedback',
      '## For the Phase 2 spec',
    ]);
  });

  test('the Levels table shows introduced next to mastered and total', () => {
    const md = renderReportMarkdown(data, null);
    const a1 = data.levels[0];
    assert.match(md, /\| Level \| Introduced \| Mastered \| Total \| % \|/);
    assert.ok(md.includes(`| A1 | ${a1.introduced} | 0 | 6 | 0% |`));
  });

  test('the Phase 2 spec section has its sub-lists in order', () => {
    const subheadings = specOf(data).split('\n').filter((line) => line.startsWith('### '));
    assert.deepEqual(subheadings, [
      '### Weak grammar (up to 5)',
      '### Weak sound contrasts (up to 3)',
      '### Top error types',
      '### Skill balance',
      '### Leeches (top 10)',
      '### Learner feedback (all notes)',
    ]);
  });

  test('the spec lists weak grammar and weak contrasts with their numbers', () => {
    const spec = specOf(data);
    assert.match(spec, /- Rework \*\*Être — to be\*\* \(`a1-01-etre`\): 60% accuracy, 3 lapses over 5 drill reviews\./);
    assert.match(spec, /- Train \*\*u\/ou\*\*: 40% correct over 5 trials\./);
    assert.match(spec, /- Train \*\*é\/è\*\*: 80% correct over 5 trials\./);
  });

  test('a lesson at 100% with no lapses and a contrast with 1 trial get no spec bullet', () => {
    const spec = specOf({
      ...data,
      weakGrammar: [
        ...data.weakGrammar,
        { lessonSlug: 'a1-02-avoir', title: 'Avoir — to have', lapses: 0, reviews: 6, accuracy: 1 },
      ],
      pairContrasts: [{ contrast: 'on/an', trials: 1, accuracy: 0 }, ...data.pairContrasts],
    });
    assert.match(spec, /Être — to be/);
    assert.doesNotMatch(spec, /Avoir/);
    assert.doesNotMatch(spec, /on\/an/);
    assert.match(spec, /u\/ou/);
  });

  test('a lesson with lapses but 90%+ accuracy, or under 90% with no lapses, is still weak', () => {
    const spec = specOf({
      ...data,
      weakGrammar: [
        { lessonSlug: 'a', title: 'Lapsed', lapses: 1, reviews: 10, accuracy: 0.95 },
        { lessonSlug: 'b', title: 'Inaccurate', lapses: 0, reviews: 10, accuracy: 0.8 },
      ],
    });
    assert.match(spec, /Lapsed/);
    assert.match(spec, /Inaccurate/);
  });

  test('empty grammar and contrast lists say whether data is missing or nothing is weak', () => {
    const noData = specOf({ ...data, weakGrammar: [], pairContrasts: [{ contrast: 'on/an', trials: 4, accuracy: 0 }] });
    assert.match(noData, /- Not enough data yet \(needs 5\+ drill reviews per lesson\)\./);
    assert.match(noData, /- Not enough data yet \(needs 5\+ trials per contrast\)\./);
    const strong = specOf({
      ...data,
      weakGrammar: [{ lessonSlug: 'a', title: 'Fine', lapses: 0, reviews: 9, accuracy: 0.9 }],
      pairContrasts: [{ contrast: 'u/ou', trials: 20, accuracy: 0.95 }, { contrast: 'on/an', trials: 2, accuracy: 0 }],
    });
    assert.match(strong, /- No weak grammar points found\./);
    assert.match(strong, /- No weak sound contrasts found\./);
    assert.doesNotMatch(strong, /Not enough data/);
  });

  test('top error types combine reviews and role-play, with a suggested focus', () => {
    const lines = section(specOf(data), '### Top error types');
    assert.equal(lines.length, 2);
    assert.match(lines[0], /^- \*\*gender\*\* × 7: .*article/);
    assert.match(lines[1], /^- \*\*conjugation\*\* × 3: /);
  });

  test('skill balance flags production 15+ points below recognition, not listening under 20 trials', () => {
    const lines = section(specOf(data), '### Skill balance');
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^- Production accuracy 70% \(20 rated reviews\) is 25 points below recognition 95% \(20 rated reviews\)\./);
  });

  test('skill balance flags listening with 20+ trials and skips gaps under 15 points or 20 reviews', () => {
    const balance = (accuracyBySkill, countsBySkill) => section(
      specOf({
        ...data,
        accuracyBySkill: { ...data.accuracyBySkill, ...accuracyBySkill },
        countsBySkill: { ...data.countsBySkill, ...countsBySkill },
      }),
      '### Skill balance',
    );
    const listening = balance({ recognition: 0.9, production: 0.8, listening: 0.7 }, { listening: 20 });
    assert.equal(listening.length, 1);
    assert.match(listening[0], /^- Listening accuracy 70% \(20 trials\) is 20 points below recognition 90% \(20 rated reviews\)\./);
    const boundary = balance({ recognition: 0.9, production: 0.75 }, {});
    assert.match(boundary[0], /Production accuracy 75% \(20 rated reviews\) is 15 points below/);
    const small = balance({ recognition: 0.9, production: 0.76 }, {});
    assert.deepEqual(small, ['- No gap of 15+ points between skills (each side needs 20+ rated reviews or trials).']);
    const few = balance({ recognition: 0.9, production: 0.5 }, { production: 19 });
    assert.deepEqual(few, ['- No gap of 15+ points between skills (each side needs 20+ rated reviews or trials).']);
  });

  test('the spec lists the top 10 leeches with direction', () => {
    const leechList = Array.from({ length: 12 }, (_, i) => ({ fr: `mot${i}`, en: `word${i}`, direction: 'prod', lapses: 20 - i }));
    const lines = section(specOf({ ...data, leeches: leechList }), '### Leeches (top 10)');
    assert.equal(lines.length, 10);
    assert.equal(lines[0], '- **mot0** (word0), prod card: 20 lapses');
    const fixtureLeeches = section(specOf(data), '### Leeches (top 10)');
    assert.equal(fixtureLeeches[0], '- **le chat** (cat), prod card: 5 lapses');
    assert.equal(fixtureLeeches[2], '- **ma maison est rouge** (my house is red), recog card: 1 lapse');
  });

  test('the spec lists every feedback note on one line', () => {
    const lines = section(specOf(data), '### Learner feedback (all notes)');
    assert.equal(lines.length, 2);
    assert.match(lines[0], /Prod cards for nouns should show the gender after a miss\./);
    assert.match(lines[1], /Henri's voice is hard to hear on u\/ou\./);
    const multiline = specOf({
      ...data,
      feedback: [{ screen: 'reading', notes: [{ ts: '2026-11-05T00:00:00.000Z', text: 'Line one.\r\nLine two.\n\nLine three.' }] }],
    });
    assert.deepEqual(section(multiline, '### Learner feedback (all notes)'), [
      '- Address on the **reading** screen (noted 2026-11-05T00:00:00.000Z): Line one. Line two. Line three.',
    ]);
  });

  test('a narrative gets its own section after the heading', () => {
    const md = renderReportMarkdown(data, 'You studied three days in a row.');
    const headings = md.split('\n').filter((line) => line.startsWith('## '));
    assert.equal(headings[0], '## Narrative');
    assert.match(md, /You studied three days in a row\./);
  });
});

describe('writeReport', () => {
  // 01:00 HKT on 2026-11-06 is still 2026-11-05 in UTC: the file name uses the local day.
  const EARLY = new Date('2026-11-06T01:00:00+08:00');

  test('with an offline LLM writes both files and no narrative section', async () => {
    const dir = await tempDir();
    const llm = fakeLlm({ healthy: false });
    const { jsonPath, mdPath } = await writeReport(pool, llm, { now: EARLY, tz: TZ, dir });
    assert.equal(basename(jsonPath), 'learner-report-2026-11-06.json');
    assert.equal(basename(mdPath), 'learner-report-2026-11-06.md');
    const json = JSON.parse(await readFile(jsonPath, 'utf8'));
    assert.equal(json.time.streak, 3);
    assert.equal(json.narrative, null);
    const md = await readFile(mdPath, 'utf8');
    assert.match(md, /## For the Phase 2 spec/);
    assert.doesNotMatch(md, /## Narrative/);
    assert.equal(llm.calls, 0);
  });

  test('with an online LLM adds a narrative written from the report numbers', async () => {
    const dir = await tempDir();
    const llm = fakeLlm({ reply: { narrative: 'Three days in a row — gender is your main error.' } });
    const { jsonPath, mdPath } = await writeReport(pool, llm, { now: NOW, tz: TZ, dir });
    assert.equal(llm.calls, 1);
    const sent = llm.log[0].messages.at(-1).content;
    assert.deepEqual(JSON.parse(sent).errorTypes, data.errorTypes);
    assert.match(llm.log[0].messages[0].content, /250 words/);
    const md = await readFile(mdPath, 'utf8');
    assert.match(md, /## Narrative\n\nThree days in a row — gender is your main error\./);
    assert.equal(JSON.parse(await readFile(jsonPath, 'utf8')).narrative, 'Three days in a row — gender is your main error.');
  });

  test('a narrative longer than 250 words is cut to 250', async () => {
    const dir = await tempDir();
    const llm = fakeLlm({ reply: { narrative: Array.from({ length: 300 }, (_, i) => `w${i}`).join(' ') } });
    const { jsonPath } = await writeReport(pool, llm, { now: NOW, tz: TZ, dir });
    const { narrative } = JSON.parse(await readFile(jsonPath, 'utf8'));
    assert.equal(narrative.split(/\s+/).length, 250);
  });

  test('an LLM failure leaves the narrative out instead of failing the report', async () => {
    const dir = await tempDir();
    const llm = fakeLlm({ reply: () => { throw new LlmError('LLM request timed out after 30000 ms'); } });
    const { mdPath } = await writeReport(pool, llm, { now: NOW, tz: TZ, dir });
    const md = await readFile(mdPath, 'utf8');
    assert.doesNotMatch(md, /## Narrative/);
    assert.match(md, /## For the Phase 2 spec/);
  });
});

describe('POST /api/report', () => {
  test('writes the report and returns the paths and markdown', async () => {
    const dir = await tempDir();
    const app = createApp({ pool, llm: fakeLlm({ healthy: false }), config: { tz: TZ, reportsDir: dir } });
    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api/report`, { method: 'POST' });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.deepEqual(Object.keys(body).sort(), ['jsonPath', 'markdown', 'mdPath']);
      assert.ok(body.mdPath.startsWith(dir));
      assert.equal(await readFile(body.mdPath, 'utf8'), body.markdown);
      assert.match(body.markdown, /^# Learner report — Phase 1 \(A2\)/);
      JSON.parse(await readFile(body.jsonPath, 'utf8'));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
