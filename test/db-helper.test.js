import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertTestDatabase } from './helpers/db.js';

const url = (db) => `postgres://u:p@localhost:5432/${db}`;

test('the test database must end with _test and differ from the real one', () => {
  assert.doesNotThrow(() => assertTestDatabase(url('french_app_test'), url('french_app')));
  assert.doesNotThrow(() => assertTestDatabase(url('french_app_test'), null));
  assert.throws(() => assertTestDatabase(url('french_app'), url('french_app')), /must end with _test/);
  assert.throws(() => assertTestDatabase(url('french_app_testing'), url('french_app')), /must end with _test/);
  assert.throws(() => assertTestDatabase(url('french_app_test'), url('french_app_test')), /same database as DATABASE_URL/);
  assert.throws(() => assertTestDatabase(url('french_app_test'), 'postgres://u:p@other:5432/french_app_test'), /same database/);
});

test('the error names the databases, never the password', () => {
  assert.throws(() => assertTestDatabase('postgres://u:secret@localhost/french_app', null), (err) => {
    assert.match(err.message, /french_app/);
    assert.doesNotMatch(err.message, /secret/);
    return true;
  });
});
