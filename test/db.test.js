import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { getTestPool } from './helpers/db.js';
import { migrate } from '../server/db.js';
import { loadConfig } from '../server/config.js';

let pool;

before(async () => {
  pool = await getTestPool();
});

after(async () => {
  await pool?.end();
});

test('all tables exist after migration', async () => {
  const expected = [
    'items', 'lessons', 'minimal_pairs', 'readings', 'cards', 'review_log', 'pair_log',
    'chat_sessions', 'chat_messages', 'feedback', 'levels_state', 'settings',
  ];
  const { rows } = await pool.query(
    `select table_name from information_schema.tables
      where table_schema = 'public' and table_type = 'BASE TABLE'`,
  );
  const names = rows.map((r) => r.table_name);
  for (const table of expected) assert.ok(names.includes(table), `missing table ${table}`);
});

test('migrate is idempotent', async () => {
  assert.deepEqual(await migrate(pool), []);
});

test('default settings are inserted', async () => {
  const { rows } = await pool.query(`select value from settings where key = 'new_per_day'`);
  assert.equal(rows[0]?.value, 12);
});

test('pool sets app.tz on every connection', async () => {
  const { rows } = await pool.query(`select current_setting('app.tz') as tz`);
  assert.equal(rows[0].tz, loadConfig().tz);
});

test('daily_stats groups reviews by local day (00:30 HKT is the next day)', async () => {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(`set local app.tz = 'Asia/Hong_Kong'`);
    const { rows: [item] } = await client.query(
      `insert into items (kind, fr, en, cefr_level, source)
       values ('word', 'chat', '{cat}', 'A1', 'curated') returning id`,
    );
    const { rows: [card] } = await client.query(
      `insert into cards (item_id, direction, introduced_at)
       values ($1, 'recog', '2026-11-05T16:30:00Z') returning id`,
      [item.id],
    );
    await client.query(
      `insert into review_log (card_id, ts, rating, correct, ms_taken, graded_by) values
         ($1, '2026-11-05T15:59:00Z', 'again', false, 4000, 'rule'),
         ($1, '2026-11-05T16:30:00Z', 'good', true, 5000, 'rule')`,
      [card.id],
    );
    const { rows } = await client.query(
      `select to_char(date, 'YYYY-MM-DD') as date, reviews, new, accuracy
         from daily_stats order by date`,
    );
    assert.deepEqual(rows, [
      { date: '2026-11-05', reviews: 1, new: 0, accuracy: 0 },
      { date: '2026-11-06', reviews: 1, new: 1, accuracy: 1 },
    ]);
  } finally {
    await client.query('rollback');
    client.release();
  }
});
