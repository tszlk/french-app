import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localDay } from '../server/time.js';

test('localDay: 00:30 HKT counts as the next local day', () => {
  assert.equal(localDay(new Date('2026-11-05T16:30:00Z'), 'Asia/Hong_Kong'), '2026-11-06');
});

test('localDay: 23:59 HKT stays on the same local day', () => {
  assert.equal(localDay(new Date('2026-11-05T15:59:00Z'), 'Asia/Hong_Kong'), '2026-11-05');
});
