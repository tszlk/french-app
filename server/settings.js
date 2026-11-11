import { LEVELS } from './seed.js';

// Mirrors the rows migrations/001_init.sql inserts (reading_band has no row until it is set);
// used when a row is missing.
export const DEFAULT_SETTINGS = {
  new_per_day: 12,
  retention: 0.9,
  slow_rate: 0.75,
  session_minutes: 25,
  built_up_to: 'A2',
  phase: 1,
  reading_band: 'stretch',
};

// The reading library's bands, easiest first.
const BAND_IDS = ['easy', 'comfortable', 'stretch', 'hard', 'deep'];

const isNumberIn = (min, max) => (v) => typeof v === 'number' && v >= min && v <= max;
const isIntIn = (min, max) => (v) => Number.isInteger(v) && v >= min && v <= max;

const VALID = {
  new_per_day: isIntIn(0, 100),
  retention: isNumberIn(0.7, 0.99),
  slow_rate: isNumberIn(0.5, 1),
  session_minutes: isIntIn(5, 180),
  built_up_to: (v) => LEVELS.includes(v),
  phase: isIntIn(1, 100),
  reading_band: (v) => BAND_IDS.includes(v),
};

// `db` is a pool or a client.
export async function getSettings(db) {
  const { rows } = await db.query('select key, value from settings');
  return { ...DEFAULT_SETTINGS, ...Object.fromEntries(rows.map((r) => [r.key, r.value])) };
}

// Returns an error message, or null when every key is known and valid.
export function validateSettingsPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || Object.keys(patch).length === 0) {
    return 'body must be an object of settings';
  }
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(VALID, key)) return `unknown setting: ${key}`;
    if (!VALID[key](value)) return `invalid value for ${key}`;
  }
  return null;
}

export async function saveSettings(pool, patch) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    for (const [key, value] of Object.entries(patch)) {
      await client.query(
        'insert into settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value',
        [key, JSON.stringify(value)],
      );
    }
    await client.query('commit');
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
