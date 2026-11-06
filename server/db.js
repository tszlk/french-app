import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';
import { loadConfig } from './config.js';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);

export function createPool(url, tz = loadConfig().tz) {
  // Throws RangeError on an unknown zone, before any connection is made.
  new Intl.DateTimeFormat('en-CA', { timeZone: tz });
  // Equivalent to `SET app.tz = '<tz>'` on every new connection, but applied by the server
  // at connection startup, so no query can run before it. IANA zone names contain no spaces.
  return new pg.Pool({ connectionString: url, options: `-c app.tz=${tz}` });
}

export function maskUrl(url) {
  try {
    const u = new URL(url);
    if (u.password) u.password = '***';
    return u.toString();
  } catch {
    return '<invalid DATABASE_URL>';
  }
}

export async function ensureDatabase(url) {
  const target = new URL(url);
  const dbName = decodeURIComponent(target.pathname.replace(/^\//, ''));
  if (!dbName) throw new Error(`No database name in ${maskUrl(url)}`);
  const admin = new URL(url);
  admin.pathname = '/postgres';
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    const { rowCount } = await client.query('select 1 from pg_database where datname = $1', [dbName]);
    if (rowCount === 0) {
      await client.query(`create database "${dbName.replaceAll('"', '""')}"`);
    }
  } catch (err) {
    // Another process may have created it between the check and the create.
    if (err.code !== '42P04') throw err;
  } finally {
    await client.end();
  }
}

export async function migrate(pool) {
  await pool.query(`create table if not exists schema_migrations (
    name text primary key,
    applied_at timestamptz not null default now()
  )`);
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  const { rows } = await pool.query('select name from schema_migrations');
  const done = new Set(rows.map((r) => r.name));
  const applied = [];
  for (const name of files) {
    if (done.has(name)) continue;
    const sql = await readFile(new URL(name, MIGRATIONS_DIR), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query(sql);
      await client.query('insert into schema_migrations (name) values ($1)', [name]);
      await client.query('commit');
    } catch (err) {
      await client.query('rollback').catch(() => {});
      err.message = `Migration ${name} failed: ${err.message}`;
      throw err;
    } finally {
      client.release();
    }
    applied.push(name);
  }
  return applied;
}
