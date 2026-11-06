import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { getTestPool } from './helpers/db.js';
import { fakeLlm } from './helpers/fake-llm.js';
import { createApp } from '../server/app.js';
import { explainError, roleplayTurn } from '../server/chat.js';

const SEED = fileURLToPath(new URL('./fixtures/seed/', import.meta.url));

const GENDER_REPLY = {
  reply_fr: 'Bien sûr. Quelle table ?',
  reply_en: 'Of course. Which table?',
  correction: {
    has_error: true,
    corrected: 'Je voudrais la table près de la fenêtre.',
    error_type: 'gender',
    explanation_en: '"table" is feminine: la table.',
  },
};

let pool;

before(async () => {
  pool = await getTestPool();
});

after(async () => {
  await pool.end();
});

async function withApp(llm, fn) {
  const app = createApp({ pool, llm, config: { tz: 'Asia/Hong_Kong', seedDir: SEED } });
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, urlPath, body) => {
    const init = { method, headers: {} };
    if (body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const res = await fetch(`${base}${urlPath}`, init);
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  try {
    return await fn(call);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function messageCount() {
  const { rows: [{ n }] } = await pool.query('select count(*)::int as n from chat_messages');
  return n;
}

describe('roleplayTurn', () => {
  test('stores both messages, the user one with the correction', async () => {
    const llm = fakeLlm({ reply: GENDER_REPLY });
    const result = await roleplayTurn(
      pool, llm, { sessionId: null, scenarioId: 'cafe', userText: 'Je voudrais le table près de la fenêtre.' }, { seedDir: SEED },
    );
    assert.equal(typeof result.sessionId, 'number');
    assert.equal(result.reply_fr, GENDER_REPLY.reply_fr);
    assert.equal(result.reply_en, GENDER_REPLY.reply_en);
    assert.deepEqual(result.correction, GENDER_REPLY.correction);

    const { rows } = await pool.query(
      'select role, content, content_en, correction from chat_messages where session_id = $1 order by id',
      [result.sessionId],
    );
    assert.equal(rows.length, 2);
    assert.equal(rows[0].role, 'user');
    assert.equal(rows[0].content, 'Je voudrais le table près de la fenêtre.');
    assert.equal(rows[0].correction.error_type, 'gender');
    assert.deepEqual(rows[1], {
      role: 'assistant', content: GENDER_REPLY.reply_fr, content_en: GENDER_REPLY.reply_en, correction: null,
    });

    const [{ messages, opts }] = llm.log;
    assert.ok(opts.temperature <= 0.5);
    assert.match(messages[0].content, /serveur/);
    assert.match(messages[0].content, /café in Paris/);
    assert.match(messages[0].content, /level A1/);
  });

  test('a follow-up turn sends the history and reuses the session', async () => {
    const llm = fakeLlm({ reply: { reply_fr: 'Voilà.', reply_en: 'Here you go.', correction: { has_error: false } } });
    const first = await roleplayTurn(pool, llm, { sessionId: null, scenarioId: 'cafe', userText: 'Bonjour !' }, { seedDir: SEED });
    const second = await roleplayTurn(
      pool, llm, { sessionId: first.sessionId, scenarioId: 'cafe', userText: 'Un café, s’il vous plaît.' }, { seedDir: SEED },
    );
    assert.equal(second.sessionId, first.sessionId);
    assert.deepEqual(second.correction, { has_error: false, corrected: null, error_type: null, explanation_en: null });
    const sent = llm.log[1].messages.slice(1);
    assert.deepEqual(sent.map((m) => m.role), ['user', 'assistant', 'user']);
    assert.equal(sent[0].content, 'Bonjour !');
    assert.equal(sent[2].content, 'Un café, s’il vous plaît.');
    assert.deepEqual(JSON.parse(sent[1].content), {
      reply_fr: 'Voilà.', reply_en: 'Here you go.',
      correction: { has_error: false, corrected: null, error_type: null, explanation_en: null },
    });
  });

  test('history replays an assistant turn as the JSON it returned, with its correction', async () => {
    const llm = fakeLlm({ reply: GENDER_REPLY });
    const first = await roleplayTurn(pool, llm, { sessionId: null, scenarioId: 'cafe', userText: 'Le table.' });
    await roleplayTurn(pool, llm, { sessionId: first.sessionId, scenarioId: 'cafe', userText: 'Merci.' });
    const assistant = llm.log[1].messages.find((m) => m.role === 'assistant');
    assert.deepEqual(JSON.parse(assistant.content), {
      reply_fr: GENDER_REPLY.reply_fr, reply_en: GENDER_REPLY.reply_en, correction: GENDER_REPLY.correction,
    });
  });

  test('an unknown error type becomes other', async () => {
    const llm = fakeLlm({
      reply: { reply_fr: 'Oui.', reply_en: 'Yes.', correction: { has_error: true, corrected: 'x', error_type: 'tense', explanation_en: 'y' } },
    });
    const result = await roleplayTurn(pool, llm, { sessionId: null, scenarioId: 'cafe', userText: 'Je suis allé.' }, { seedDir: SEED });
    assert.equal(result.correction.error_type, 'other');
  });
});

describe('chat routes', () => {
  test('POST /api/chat with the LLM offline is 503 and stores nothing', async () => {
    const before = await messageCount();
    await withApp(fakeLlm({ healthy: false, reply: GENDER_REPLY }), async (call) => {
      const { status, body } = await call('POST', '/api/chat', { sessionId: null, scenarioId: 'cafe', text: 'Bonjour' });
      assert.equal(status, 503);
      assert.deepEqual(body, { error: 'LLM offline' });
    });
    assert.equal(await messageCount(), before);
  });

  test('a failing LLM call is 503', async () => {
    const llm = fakeLlm({ reply: 'not json at all' });
    await withApp(llm, async (call) => {
      const { status, body } = await call('POST', '/api/chat', { sessionId: null, scenarioId: 'cafe', text: 'Bonjour' });
      assert.equal(status, 503);
      assert.deepEqual(body, { error: 'LLM offline' });
    });
  });

  test('POST /api/chat runs a turn and GET /api/chat/:sessionId returns the messages', async () => {
    await withApp(fakeLlm({ reply: GENDER_REPLY }), async (call) => {
      const turn = await call('POST', '/api/chat', { sessionId: null, scenarioId: 'cafe', text: 'Le table, svp.' });
      assert.equal(turn.status, 200);
      assert.equal(turn.body.reply_fr, GENDER_REPLY.reply_fr);
      assert.equal(turn.body.correction.error_type, 'gender');

      const { status, body } = await call('GET', `/api/chat/${turn.body.sessionId}`);
      assert.equal(status, 200);
      assert.deepEqual(body.messages.map((m) => [m.role, m.content]), [
        ['user', 'Le table, svp.'],
        ['assistant', GENDER_REPLY.reply_fr],
      ]);
      assert.equal(body.messages[0].correction.error_type, 'gender');
      assert.equal(body.messages[1].contentEn, GENDER_REPLY.reply_en);
      assert.equal((await call('GET', '/api/chat/999999')).status, 404);
    });
  });

  test('POST /api/chat validates its body', async () => {
    await withApp(fakeLlm({ reply: GENDER_REPLY }), async (call) => {
      for (const body of [
        {},
        { scenarioId: 'cafe', text: '' },
        { scenarioId: 'cafe', text: 'x'.repeat(501) },
        { scenarioId: 'nope', text: 'Bonjour' },
        { sessionId: 'a', scenarioId: 'cafe', text: 'Bonjour' },
      ]) {
        const res = await call('POST', '/api/chat', body);
        assert.equal(res.status, 400, JSON.stringify(body));
        assert.equal(typeof res.body.error, 'string');
      }
      assert.equal((await call('POST', '/api/chat', { scenarioId: 'cafe', text: 'x'.repeat(500) })).status, 200);
      assert.equal((await call('POST', '/api/chat', { sessionId: 999999, scenarioId: 'cafe', text: 'Bonjour' })).status, 404);
    });
  });
});

describe('explain', () => {
  test('explainError returns the explanation', async () => {
    const llm = fakeLlm({ reply: { explanation_en: 'Use "la": table is feminine.' } });
    const result = await explainError(llm, { prompt: 'the table (noun, f)', expected: 'la table', answer: 'le table', level: 'A1' });
    assert.deepEqual(result, { explanation_en: 'Use "la": table is feminine.' });
    assert.ok(llm.log[0].opts.temperature <= 0.5);
    assert.match(llm.log[0].messages[1].content, /le table/);
  });

  test('POST /api/explain answers, and is 503 when the LLM is offline', async () => {
    const body = { prompt: 'the table (noun, f)', expected: 'la table', answer: 'le table' };
    await withApp(fakeLlm({ reply: { explanation_en: 'Feminine.' } }), async (call) => {
      const res = await call('POST', '/api/explain', body);
      assert.equal(res.status, 200);
      assert.deepEqual(res.body, { explanation_en: 'Feminine.' });
      assert.equal((await call('POST', '/api/explain', { prompt: 'x' })).status, 400);
    });
    await withApp(fakeLlm({ healthy: false }), async (call) => {
      const res = await call('POST', '/api/explain', body);
      assert.equal(res.status, 503);
      assert.deepEqual(res.body, { error: 'LLM offline' });
    });
  });
});
