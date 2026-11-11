import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createLlmClient, LlmError, LlmReplyError } from '../server/llm.js';

const BASE = { baseUrl: 'http://llm.test/v1', model: 'test-model', apiKey: 'k', timeoutMs: 1000 };

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function replyWith(message) {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, init, body: init.body ? JSON.parse(init.body) : null });
    return jsonResponse({ choices: [{ message }] });
  };
  return { fetchImpl, requests };
}

test('chatJson: strips <think> and parses the JSON object', async () => {
  const { fetchImpl } = replyWith({ content: '<think>x</think>{"correct":true,"hint":""}' });
  const llm = createLlmClient({ ...BASE, fetchImpl });
  assert.deepEqual(await llm.chatJson([{ role: 'user', content: 'q' }], ['correct', 'hint']), { correct: true, hint: '' });
});

test('chatJson: a reply without JSON rejects with LlmError', async () => {
  const { fetchImpl } = replyWith({ content: 'sorry' });
  const llm = createLlmClient({ ...BASE, fetchImpl });
  await assert.rejects(llm.chatJson([{ role: 'user', content: 'q' }], ['correct']), LlmError);
});

test('chatJson: a missing required key rejects with LlmError', async () => {
  const { fetchImpl } = replyWith({ content: '{"correct":true}' });
  const llm = createLlmClient({ ...BASE, fetchImpl });
  await assert.rejects(llm.chatJson([{ role: 'user', content: 'q' }], ['correct', 'hint']), LlmError);
});

test('chatJson: takes the first balanced object and ignores surrounding prose', async () => {
  const { fetchImpl } = replyWith({ content: 'Here: {"a":"}{","b":{"c":1}} and {"d":2}' });
  const llm = createLlmClient({ ...BASE, fetchImpl });
  assert.deepEqual(await llm.chatJson([{ role: 'user', content: 'q' }], ['a']), { a: '}{', b: { c: 1 } });
});

test('chatJson: asks the server to skip thinking', async () => {
  const { fetchImpl, requests } = replyWith({ content: '{"ok":true}' });
  const llm = createLlmClient({ ...BASE, fetchImpl });
  await llm.chatJson([{ role: 'user', content: 'q' }], ['ok'], { temperature: 0.2 });
  assert.deepEqual(requests[0].body.chat_template_kwargs, { enable_thinking: false });
  assert.equal(requests[0].body.temperature, 0.2);
});

test('chat: posts to /chat/completions with model and bearer key', async () => {
  const { fetchImpl, requests } = replyWith({ content: 'Bonjour' });
  const llm = createLlmClient({ ...BASE, fetchImpl });
  const messages = [{ role: 'user', content: 'hi' }];
  assert.equal(await llm.chat(messages, { temperature: 0.5, maxTokens: 50 }), 'Bonjour');
  const [req] = requests;
  assert.equal(req.url, 'http://llm.test/v1/chat/completions');
  assert.equal(req.init.method, 'POST');
  assert.equal(req.init.headers.authorization, 'Bearer k');
  assert.deepEqual(req.body, { model: 'test-model', messages, temperature: 0.5, max_tokens: 50 });
});

test('chat: strips think blocks and ignores reasoning_content', async () => {
  const { fetchImpl } = replyWith({ reasoning_content: 'pondering', content: '<think>a\nb</think>\n\nSalut !' });
  const llm = createLlmClient({ ...BASE, fetchImpl });
  assert.equal(await llm.chat([{ role: 'user', content: 'hi' }]), 'Salut !');
});

test('chat: drops reasoning before a lone closing </think>', async () => {
  const { fetchImpl } = replyWith({ content: 'reasoning here</think>Salut !' });
  const llm = createLlmClient({ ...BASE, fetchImpl });
  assert.equal(await llm.chat([{ role: 'user', content: 'hi' }]), 'Salut !');
});

test('chat: a fetch that never resolves rejects with LlmError after timeoutMs', async () => {
  const llm = createLlmClient({ ...BASE, timeoutMs: 50, fetchImpl: () => new Promise(() => {}) });
  await assert.rejects(llm.chat([{ role: 'user', content: 'q' }]), LlmError);
});

test('opts.timeoutMs overrides the client timeout for one call, and is not sent to the server', async () => {
  // Answers chats after 100 ms; health probes at once.
  const slow = (requests) => async (url, init) => {
    if (url.endsWith('/models')) return jsonResponse({ data: [] });
    requests.push(JSON.parse(init.body));
    await new Promise((resolve) => setTimeout(resolve, 100));
    return jsonResponse({ choices: [{ message: { content: '{"ok":true}' } }] });
  };
  const q = [{ role: 'user', content: 'q' }];

  const requests = [];
  const single = createLlmClient({ ...BASE, timeoutMs: 30, fetchImpl: slow(requests) });
  await assert.rejects(single.chatJson(q, ['ok']), /timed out after 30 ms/);
  assert.deepEqual(await single.chatJson(q, ['ok'], { timeoutMs: 1000, temperature: 0.8 }), { ok: true });
  assert.equal(await single.chat(q, { timeoutMs: 1000 }), '{"ok":true}');
  assert.ok(requests.every((body) => !Object.hasOwn(body, 'timeoutMs')), 'not in the request body');

  const patient = createLlmClient({ ...BASE, timeoutMs: 1000, fetchImpl: slow([]) });
  await assert.rejects(patient.chat(q, { timeoutMs: 30 }), /timed out after 30 ms/);

  const endpoints = [{ baseUrl: 'http://a/v1', model: 'model-a' }, { baseUrl: 'http://b/v1', model: 'model-b' }];
  const two = createLlmClient({ endpoints, timeoutMs: 30, fetchImpl: slow([]) });
  assert.deepEqual(await two.chatJson(q, ['ok'], { timeoutMs: 1000, rotate: true }), { ok: true });
  assert.deepEqual(await two.chatJson(q, ['ok'], { timeoutMs: 1000, rotate: true }), { ok: true });
  assert.deepEqual(await two.chatJson(q, ['ok'], { timeoutMs: 1000 }), { ok: true });
});

test('chat: a 500 response rejects with LlmError', async () => {
  const llm = createLlmClient({ ...BASE, fetchImpl: async () => jsonResponse({ error: 'boom' }, 500) });
  await assert.rejects(llm.chat([{ role: 'user', content: 'q' }]), LlmError);
});

test('chat: a network failure rejects with LlmError', async () => {
  const llm = createLlmClient({ ...BASE, fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  await assert.rejects(llm.chat([{ role: 'user', content: 'q' }]), LlmError);
});

test('chat: a response without content rejects with LlmError', async () => {
  const llm = createLlmClient({ ...BASE, fetchImpl: async () => jsonResponse({ choices: [] }) });
  await assert.rejects(llm.chat([{ role: 'user', content: 'q' }]), LlmError);
});

test('health: GET /models with bearer key, true on 2xx', async () => {
  const requests = [];
  const fetchImpl = async (url, init) => { requests.push({ url, init }); return jsonResponse({ data: [] }); };
  const llm = createLlmClient({ ...BASE, fetchImpl });
  assert.equal(await llm.health(), true);
  assert.equal(requests[0].url, 'http://llm.test/v1/models');
  assert.equal(requests[0].init.headers.authorization, 'Bearer k');
});

test('health: false on non-2xx, network error or timeout', async () => {
  const statuses = createLlmClient({ ...BASE, fetchImpl: async () => jsonResponse({}, 401) });
  assert.equal(await statuses.health(), false);
  const down = createLlmClient({ ...BASE, fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  assert.equal(await down.health(), false);
  const hung = createLlmClient({ ...BASE, healthTimeoutMs: 50, fetchImpl: () => new Promise(() => {}) });
  assert.equal(await hung.health(), false);
});

test('health: caches the result for 60 s', async () => {
  let calls = 0;
  let now = 1_000_000;
  const fetchImpl = async () => { calls++; return jsonResponse({ data: [] }); };
  const llm = createLlmClient({ ...BASE, fetchImpl, now: () => now });
  await llm.health();
  now += 59_999;
  await llm.health();
  assert.equal(calls, 1);
  now += 1;
  await llm.health();
  assert.equal(calls, 2);
});

test('health: probe uses its own healthTimeoutMs, not the grading timeout', async () => {
  const llm = createLlmClient({ ...BASE, timeoutMs: 30_000, healthTimeoutMs: 50, fetchImpl: () => new Promise(() => {}) });
  const started = Date.now();
  assert.equal(await llm.health(), false);
  assert.ok(Date.now() - started < 1000);
});

test('health: probe timeout defaults to 3000 ms', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const llm = createLlmClient({ ...BASE, timeoutMs: 30_000, fetchImpl: () => new Promise(() => {}) });
  let settled = false;
  const result = llm.health().then((value) => { settled = true; return value; });
  t.mock.timers.tick(2999);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  t.mock.timers.tick(1);
  assert.equal(await result, false);
});

test('cachedHealth: null while cold, starting a probe without waiting for it', async () => {
  let fetches = 0;
  let answer;
  const fetchImpl = () => { fetches++; return new Promise((resolve) => { answer = resolve; }); };
  const llm = createLlmClient({ ...BASE, fetchImpl });
  assert.equal(llm.cachedHealth(), null);
  assert.equal(fetches, 1);
  assert.equal(llm.cachedHealth(), null, 'still probing');
  assert.equal(fetches, 1, 'one probe at a time');
  answer(jsonResponse({ data: [] }));
  assert.equal(await llm.health(), true);
  assert.equal(llm.cachedHealth(), true);
  assert.equal(fetches, 1);
});

test('cachedHealth: a stale value is reported while a fresh probe runs', async () => {
  let now = 1_000_000;
  let up = true;
  const llm = createLlmClient({ ...BASE, now: () => now, fetchImpl: async () => jsonResponse({}, up ? 200 : 500) });
  assert.equal(await llm.health(), true);
  now += 60_000;
  up = false;
  assert.equal(llm.cachedHealth(), true, 'last known value');
  assert.equal(await llm.health(), false, 'the probe it started');
  assert.equal(llm.cachedHealth(), false);
});

test('health: a chat failure marks the LLM unhealthy for a fresh 60 s without probing', async () => {
  let fetches = 0;
  let failing = false;
  let now = 1_000_000;
  const fetchImpl = async () => {
    fetches++;
    return failing ? jsonResponse({ error: 'boom' }, 500) : jsonResponse({ data: [] });
  };
  const llm = createLlmClient({ ...BASE, fetchImpl, now: () => now });
  assert.equal(await llm.health(), true);
  now += 30_000;
  failing = true;
  await assert.rejects(llm.chatJson([{ role: 'user', content: 'q' }], ['correct']), LlmError);
  const fetchesAfterChat = fetches;
  assert.equal(await llm.health(), false);
  now += 59_999;
  assert.equal(await llm.health(), false);
  assert.equal(fetches, fetchesAfterChat);
  now += 1;
  failing = false;
  assert.equal(await llm.health(), true);
  assert.equal(fetches, fetchesAfterChat + 1);
});

test('health: an unparseable chatJson reply is an LlmReplyError and leaves the LLM healthy', async () => {
  let fetches = 0;
  let content;
  const fetchImpl = async (url) => {
    fetches++;
    return url.endsWith('/models') ? jsonResponse({ data: [] }) : jsonResponse({ choices: [{ message: { content } }] });
  };
  const llm = createLlmClient({ ...BASE, fetchImpl });
  assert.equal(await llm.health(), true);
  // No JSON object, invalid JSON, a missing key.
  for (content of ['sorry', '{correct: true}', '{"hint":""}']) {
    await assert.rejects(llm.chatJson([{ role: 'user', content: 'q' }], ['correct']), LlmReplyError, content);
  }
  assert.equal(await llm.health(), true);
  assert.equal(llm.cachedHealth(), true);
  assert.equal(fetches, 4, 'no new probe');
});

test('health: a timed-out call still marks the LLM unhealthy', async () => {
  let fetches = 0;
  const fetchImpl = (url) => {
    fetches++;
    return url.endsWith('/models') ? Promise.resolve(jsonResponse({ data: [] })) : new Promise(() => {});
  };
  const llm = createLlmClient({ ...BASE, timeoutMs: 50, fetchImpl });
  assert.equal(await llm.health(), true);
  await assert.rejects(
    llm.chatJson([{ role: 'user', content: 'q' }], ['correct']),
    (err) => err instanceof LlmError && !(err instanceof LlmReplyError),
  );
  assert.equal(await llm.health(), false);
  assert.equal(llm.cachedHealth(), false);
  assert.equal(fetches, 2, 'no new probe');
});

// Two servers, A then B; `up` says which answer. Records every request's URL, key and body.
function twoServers(up, content = (server) => `from ${server}`) {
  const requests = [];
  const fetchImpl = async (url, init) => {
    const server = url.startsWith('http://a') ? 'a' : 'b';
    requests.push({ server, url, auth: init.headers?.authorization, body: init.body ? JSON.parse(init.body) : null });
    if (!up[server]) throw new TypeError('fetch failed');
    return url.endsWith('/models') ? jsonResponse({ data: [] }) : jsonResponse({ choices: [{ message: { content: content(server) } }] });
  };
  return { fetchImpl, requests };
}
const ENDPOINTS = {
  endpoints: [
    { baseUrl: 'http://a/v1', model: 'model-a', apiKey: 'ka' },
    { baseUrl: 'http://b/v1', model: 'model-b', apiKey: 'kb' },
  ],
  timeoutMs: 1000,
};

test('endpoints: the first reachable one answers, with its own model and key', async () => {
  const { fetchImpl, requests } = twoServers({ a: false, b: true });
  const llm = createLlmClient({ ...ENDPOINTS, fetchImpl });
  assert.equal(await llm.health(), true);
  assert.equal(await llm.chat([{ role: 'user', content: 'q' }]), 'from b');
  const chat = requests.find((r) => r.url.endsWith('/chat/completions'));
  assert.deepEqual([chat.url, chat.auth, chat.body.model], ['http://b/v1/chat/completions', 'Bearer kb', 'model-b']);
  assert.equal(llm.activeModel(), 'model-b');
});

test('endpoints: when both are reachable the first one in the list is used', async () => {
  const { fetchImpl } = twoServers({ a: true, b: true });
  const llm = createLlmClient({ ...ENDPOINTS, fetchImpl });
  assert.equal(await llm.chat([{ role: 'user', content: 'q' }]), 'from a');
  assert.equal(llm.activeModel(), 'model-a');
});

test('endpoints: a failed call moves the next call to the other endpoint at once', async () => {
  const up = { a: true, b: true };
  const { fetchImpl } = twoServers(up);
  const llm = createLlmClient({ ...ENDPOINTS, fetchImpl });
  assert.equal(await llm.health(), true);
  up.a = false;
  await assert.rejects(llm.chat([{ role: 'user', content: 'q' }]), LlmError);
  assert.equal(await llm.health(), true, 'b still answers');
  assert.equal(await llm.chat([{ role: 'user', content: 'q' }]), 'from b');
});

test('endpoints: offline only when none answers', async () => {
  const { fetchImpl } = twoServers({ a: false, b: false });
  const llm = createLlmClient({ ...ENDPOINTS, fetchImpl });
  assert.equal(await llm.health(), false);
  assert.equal(llm.cachedHealth(), false);
  assert.equal(llm.activeModel(), null);
  await assert.rejects(llm.chat([{ role: 'user', content: 'q' }]), LlmError);
});

test('endpoints: cachedHealth is true as soon as any endpoint is known to answer', async () => {
  const { fetchImpl } = twoServers({ a: false, b: true });
  const llm = createLlmClient({ ...ENDPOINTS, fetchImpl });
  await llm.health();
  assert.equal(llm.cachedHealth(), true);
});

const jsonFrom = (server) => JSON.stringify({ from: server });
const ask = (llm, opts) => llm.chatJson([{ role: 'user', content: 'q' }], ['from'], opts);

test('rotate alternates between two healthy servers', async () => {
  const { fetchImpl, requests } = twoServers({ a: true, b: true }, jsonFrom);
  const llm = createLlmClient({ ...ENDPOINTS, fetchImpl });
  const replies = [];
  for (let i = 0; i < 3; i++) replies.push((await ask(llm, { rotate: true, temperature: 0.7 })).from);
  assert.deepEqual(replies, ['a', 'b', 'a']);
  const chats = requests.filter((r) => r.url.endsWith('/chat/completions'));
  assert.deepEqual(chats.map((r) => r.body.model), ['model-a', 'model-b', 'model-a']);
  assert.equal(chats[0].body.temperature, 0.7);
  assert.equal(chats[0].body.rotate, undefined, 'not sent to the server');
});

test('rotate with one healthy server always uses it', async () => {
  const { fetchImpl } = twoServers({ a: false, b: true }, jsonFrom);
  const llm = createLlmClient({ ...ENDPOINTS, fetchImpl });
  const replies = [];
  for (let i = 0; i < 3; i++) replies.push((await ask(llm, { rotate: true })).from);
  assert.deepEqual(replies, ['b', 'b', 'b']);
});

test('rotate with a single configured server uses it without probing', async () => {
  const { fetchImpl, requests } = replyWith({ content: '{"from":"x"}' });
  const llm = createLlmClient({ ...BASE, fetchImpl });
  assert.deepEqual(await ask(llm, { rotate: true }), { from: 'x' });
  assert.deepEqual(requests.map((r) => r.url), ['http://llm.test/v1/chat/completions']);
});

test('without rotate, calls keep going to the first healthy server', async () => {
  const { fetchImpl } = twoServers({ a: true, b: true }, jsonFrom);
  const llm = createLlmClient({ ...ENDPOINTS, fetchImpl });
  const replies = [];
  for (let i = 0; i < 2; i++) replies.push((await ask(llm, {})).from);
  for (let i = 0; i < 2; i++) replies.push((await ask(llm, { rotate: false })).from);
  assert.deepEqual(replies, ['a', 'a', 'a', 'a']);
});

test('activeModel: the single endpoint\'s model once it answers', async () => {
  const { fetchImpl } = replyWith({ content: 'x' });
  const llm = createLlmClient({ ...BASE, fetchImpl });
  assert.equal(llm.activeModel(), null);
  await llm.health();
  assert.equal(llm.activeModel(), 'test-model');
});

test('live: real endpoint returns parseable JSON', { skip: process.env.LLM_LIVE !== '1' }, async () => {
  await import('dotenv/config');
  const { loadConfig } = await import('../server/config.js');
  const llm = createLlmClient(loadConfig().llm);
  assert.equal(await llm.health(), true);
  const reply = await llm.chatJson(
    [{ role: 'user', content: 'Reply ONLY with JSON {"ok":true,"word":"<the French word for cat>"}' }],
    ['ok', 'word'],
    { temperature: 0.2 },
  );
  assert.equal(reply.ok, true);
  assert.equal(typeof reply.word, 'string');
});

// Neither touches the database: the client comes from .env, the base words from data/Lexique383.tsv.
async function liveTutor() {
  await import('dotenv/config');
  const { loadConfig } = await import('../server/config.js');
  const { llm: config } = loadConfig();
  return { llm: createLlmClient(config), generationTimeoutMs: config.generationTimeoutMs };
}

test('live: a real look-up returns a validated meaning', { skip: process.env.LLM_LIVE !== '1' }, async () => {
  const { lookupMeaning } = await import('../server/readings/tutor.js');
  const { llm } = await liveTutor();
  const meaning = await lookupMeaning(llm, { sentence: 'Il lui fait goûter son huile.', text: 'fait goûter' });
  assert.equal(typeof meaning.meaningEn, 'string');
  assert.ok(meaning.meaningEn.length > 0 && meaning.meaningEn.length <= 200, meaning.meaningEn);
  assert.ok(Array.isArray(meaning.dictionaryEn) && meaning.dictionaryEn.length <= 2);
});

test('live: a real Stretch story passes validateStory', { skip: process.env.LLM_LIVE !== '1' }, async (t) => {
  const lexique = new URL('../data/Lexique383.tsv', import.meta.url);
  if (!existsSync(lexique)) return t.skip('data/Lexique383.tsv is missing: run npm run import:readings');
  const { GENRES, writeStory } = await import('../server/readings/tutor.js');
  const { validateStory } = await import('../server/readings/validate.js');
  const { makeLemmatizer, parseLexiqueForms } = await import('../server/readings/lemmas.js');
  const lz = makeLemmatizer(parseLexiqueForms(await readFile(lexique, 'utf8')));
  const { llm, generationTimeoutMs } = await liveTutor();

  const story = await writeStory(llm, {
    band: 'stretch',
    topic: null,
    known: [...lz.topLemmas(1000)],
    targets: [
      { fr: 'jardin', en: 'garden' }, { fr: 'voisin', en: 'neighbour' }, { fr: 'pluie', en: 'rain' },
      { fr: 'cuisine', en: 'kitchen' }, { fr: 'clé', en: 'key' }, { fr: 'chercher', en: 'to look for' },
    ],
    genre: GENRES[0],
    lz,
    timeoutMs: generationTimeoutMs,
  });
  assert.ok(story.title && story.bodyFr);
  const reply = { title: story.title, body_fr: story.bodyFr, sentences_en: story.sentencesEn };
  assert.deepEqual(validateStory(reply, lz), story);
});
