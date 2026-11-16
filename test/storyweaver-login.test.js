import { test } from 'node:test';
import assert from 'node:assert/strict';
import { storyweaverLogin } from '../scripts/storyweaver-login.js';

// answers: what the user types, in order; good: the one accepted [email, password].
function harness({ env = {}, interactive = true, answers = [], good = ['moi@example.com', 'pw'], signInError = null } = {}) {
  const typed = [...answers];
  const out = { asked: [], signIns: [], saved: [], logs: [], closed: 0 };
  const deps = {
    env,
    interactive,
    openPrompt: () => ({
      ask: async (q) => { out.asked.push(q); return typed.shift() ?? ''; },
      askSecret: async (q) => { out.asked.push(q); return typed.shift() ?? ''; },
      close: () => { out.closed++; },
    }),
    signIn: async (email, password) => {
      out.signIns.push(email);
      if (signInError) throw signInError;
      return email === good[0] && password === good[1];
    },
    save: async (values) => { out.saved.push(values); },
    log: (m) => out.logs.push(m),
  };
  return { deps, out };
}

test('typed credentials are checked before they are saved', async () => {
  const { deps, out } = harness({ answers: ['moi@example.com', 'pw'] });
  assert.equal(await storyweaverLogin(deps), null);
  assert.deepEqual(out.signIns, ['moi@example.com']);
  assert.deepEqual(out.saved, [{ STORYWEAVER_EMAIL: 'moi@example.com', STORYWEAVER_PASSWORD: 'pw' }]);
  assert.equal(deps.env.STORYWEAVER_EMAIL, 'moi@example.com');
  assert.equal(deps.env.STORYWEAVER_PASSWORD, 'pw');
  assert.ok(out.asked.includes('StoryWeaver password (typing is hidden): '));
  assert.equal(out.closed, 1);
});

test('a failed login asks again, up to 3 tries, and saves nothing', async () => {
  const { deps, out } = harness({ answers: ['a@x', '1', 'moi@example.com', 'pw'] });
  assert.equal(await storyweaverLogin(deps), null);
  assert.ok(out.logs.includes('StoryWeaver login failed — try again (Enter to skip).'));
  assert.equal(out.saved.length, 1);

  const three = harness({ answers: ['a@x', '1', 'b@x', '2', 'c@x', '3', 'moi@example.com', 'pw'] });
  assert.match(await storyweaverLogin(three.deps), /login failed/);
  assert.equal(three.out.signIns.length, 3);
  assert.deepEqual(three.out.saved, []);
  assert.equal(three.deps.env.STORYWEAVER_EMAIL, undefined);
});

test('Enter skips at the email or the password prompt', async () => {
  const atEmail = harness({ answers: [''] });
  assert.equal(await storyweaverLogin(atEmail.deps), 'no account given');
  const afterFailure = harness({ answers: ['a@x', '1', ''] });
  assert.equal(await storyweaverLogin(afterFailure.deps), 'no account given');
  const atPassword = harness({ answers: ['moi@example.com', ''] });
  assert.equal(await storyweaverLogin(atPassword.deps), 'no password given');
  for (const h of [atEmail, afterFailure, atPassword]) assert.deepEqual(h.out.saved, []);
});

test('working credentials in .env are used without asking', async () => {
  const { deps, out } = harness({ env: { STORYWEAVER_EMAIL: 'moi@example.com', STORYWEAVER_PASSWORD: 'pw' } });
  assert.equal(await storyweaverLogin(deps), null);
  assert.deepEqual(out.asked, []);
  assert.deepEqual(out.saved, []);
});

test('failing credentials in .env: retyped in a terminal, else StoryWeaver is skipped', async () => {
  const env = () => ({ STORYWEAVER_EMAIL: 'old@example.com', STORYWEAVER_PASSWORD: 'old' });
  const tty = harness({ env: env(), answers: ['moi@example.com', 'pw'] });
  assert.equal(await storyweaverLogin(tty.deps), null);
  assert.ok(tty.out.logs.some((m) => /\.env.*turned down|turned down.*\.env/.test(m)), tty.out.logs.join('\n'));
  assert.deepEqual(tty.out.saved, [{ STORYWEAVER_EMAIL: 'moi@example.com', STORYWEAVER_PASSWORD: 'pw' }]);

  const script = harness({ env: env(), interactive: false });
  assert.match(await storyweaverLogin(script.deps), /STORYWEAVER_EMAIL \/ STORYWEAVER_PASSWORD in \.env/);
  assert.deepEqual(script.out.asked, []);
});

test('no terminal and nothing in .env: skipped without asking', async () => {
  const { deps, out } = harness({ interactive: false });
  assert.match(await storyweaverLogin(deps), /not a terminal/);
  assert.deepEqual(out.signIns, []);
});

test('StoryWeaver unreachable: skipped with the reason, nothing saved', async () => {
  const { deps, out } = harness({ answers: ['moi@example.com', 'pw'], signInError: new Error('fetch failed') });
  assert.match(await storyweaverLogin(deps), /could not reach StoryWeaver \(fetch failed\)/);
  assert.deepEqual(out.saved, []);
  assert.equal(out.closed, 1);
});
