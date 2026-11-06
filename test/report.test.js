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
      { date: '2026-11-04', minutes: 1.8, reviews: 5 },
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

  test('levels come from computeMastery', () => {
    assert.deepEqual(data.levels.map((l) => l.level), ['A1', 'A2', 'B1', 'B2', 'C1', 'C2']);
    assert.deepEqual(data.levels[0], { level: 'A1', total: 6, mastered: 0, pct: 0 });
  });

  test('retention is the pass rate of rated reviews of already-reviewed cards', () => {
    assert.deepEqual(data.retention, { target: 0.9, actual: 0.5 });
  });

  test('accuracy by skill counts only rated reviews', () => {
    const a = data.accuracyBySkill;
    assert.equal(a.recognition, 4 / 5);
    assert.equal(a.production, 1 / 3);
    assert.equal(a.drills, 4 / 6);
    assert.equal(a.listening, 6 / 10);
    assert.equal(a.roleplay, 1 / 4);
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

  test('leeches are items ordered by lapses', () => {
    assert.equal(data.leeches[0].lapses, 5);
    assert.deepEqual(data.leeches, [
      { fr: 'le chat', en: 'cat', lapses: 5 },
      { fr: 'je suis', en: 'I am', lapses: 2 },
      { fr: 'ma maison est rouge', en: 'my house is red', lapses: 1 },
      { fr: 'tu es', en: 'you are', lapses: 1 },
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
      assert.deepEqual(report.feedback, []);
      const markdown = renderReportMarkdown(report, null);
      assert.match(markdown, /## For the Phase 2 spec/);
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

  test('the Phase 2 spec section lists weak grammar, weakest contrasts and every feedback note', () => {
    const md = renderReportMarkdown(data, null);
    const spec = md.slice(md.indexOf('## For the Phase 2 spec'));
    assert.match(spec, /Être — to be/);
    assert.match(spec, /a1-01-etre/);
    assert.match(spec, /u\/ou/);
    assert.match(spec, /é\/è/);
    assert.match(spec, /Prod cards for nouns should show the gender after a miss\./);
    assert.match(spec, /Henri's voice is hard to hear on u\/ou\./);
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
