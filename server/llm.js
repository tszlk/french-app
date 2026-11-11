const HEALTH_TTL_MS = 60_000;
const HEALTH_TIMEOUT_MS = 3000;

export class LlmError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'LlmError';
  }
}

// The server answered, but not with the JSON asked for.
export class LlmReplyError extends LlmError {
  constructor(message, options) {
    super(message, options);
    this.name = 'LlmReplyError';
  }
}

// Reasoning models put their thinking in <think>…</think>; some chat templates
// open the block in the prompt, so the reply only contains the closing tag.
function stripThinking(text) {
  const withoutBlocks = text.replace(/<think>[\s\S]*?<\/think>/g, '');
  const lone = withoutBlocks.lastIndexOf('</think>');
  return (lone === -1 ? withoutBlocks : withoutBlocks.slice(lone + '</think>'.length)).trim();
}

function firstJsonObject(text) {
  const start = text.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}' && --depth === 0) {
      return text.slice(start, i + 1);
    }
  }
  return null;
}

export function parseJsonReply(text, requiredKeys = []) {
  const block = firstJsonObject(stripThinking(text));
  if (!block) throw new LlmReplyError('LLM reply contains no JSON object');
  let value;
  try {
    value = JSON.parse(block);
  } catch (err) {
    throw new LlmReplyError('LLM reply is not valid JSON', { cause: err });
  }
  const missing = requiredKeys.filter((key) => !Object.hasOwn(value, key));
  if (missing.length) throw new LlmReplyError(`LLM reply is missing keys: ${missing.join(', ')}`);
  return value;
}

// One OpenAI-compatible server, with its own health cache.
function endpointClient({ baseUrl, model, apiKey, timeoutMs, healthTimeoutMs, fetchImpl, now }) {
  const root = baseUrl.replace(/\/+$/, '');
  const headers = apiKey ? { authorization: `Bearer ${apiKey}` } : {};
  let healthCache = null;
  // The last settled health (true/false), null before any.
  let last = null;

  // Races the whole exchange (headers and body) against the timeout, so a
  // fetch that ignores the abort signal still fails on time.
  async function request(path, init, readBody, ms = timeoutMs) {
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new LlmError(`LLM request timed out after ${ms} ms`));
      }, ms);
    });
    const exchange = (async () => {
      const res = await fetchImpl(`${root}${path}`, { ...init, signal: controller.signal });
      if (!res.ok) throw new LlmError(`LLM responded ${res.status}`);
      return readBody(res);
    })();
    try {
      return await Promise.race([exchange, timeout]);
    } catch (err) {
      if (err instanceof LlmError) throw err;
      throw new LlmError(`LLM request failed: ${err.message}`, { cause: err });
    } finally {
      clearTimeout(timer);
    }
  }

  // `opts.timeoutMs` replaces the client's timeout for this call only.
  async function complete(messages, { temperature, maxTokens, timeoutMs: ms } = {}, extraBody = {}) {
    const body = { model, messages, ...extraBody };
    if (temperature !== undefined) body.temperature = temperature;
    if (maxTokens !== undefined) body.max_tokens = maxTokens;
    const data = await request('/chat/completions', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }, (res) => res.json(), ms ?? timeoutMs);
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new LlmError('LLM reply has no message content');
    return stripThinking(content);
  }

  async function checkHealth() {
    try {
      await request('/models', { method: 'GET', headers }, (res) => res.body?.cancel(), healthTimeoutMs);
      return true;
    } catch {
      return false;
    }
  }

  // A failed call means the next callers should not wait on the LLM either. A reply that is not the
  // JSON asked for still came from a working server.
  async function markUnhealthyOnFailure(call) {
    try {
      return await call();
    } catch (err) {
      if (err instanceof LlmError && !(err instanceof LlmReplyError)) {
        healthCache = { at: now(), result: Promise.resolve(false), value: false };
        last = false;
      }
      throw err;
    }
  }

  // The current health entry, probing again once it is older than HEALTH_TTL_MS.
  // `value` is null until its probe settles.
  function healthEntry() {
    if (!healthCache || now() - healthCache.at >= HEALTH_TTL_MS) {
      const entry = { at: now(), value: null };
      entry.result = checkHealth().then((ok) => {
        entry.value = ok;
        if (healthCache === entry) last = ok;
        return ok;
      });
      healthCache = entry;
    }
    return healthCache;
  }

  return {
    model,
    lastHealth: () => last,
    health() {
      return healthEntry().result;
    },
    cachedHealth() {
      const previous = healthCache?.value ?? null;
      return healthEntry().value ?? previous;
    },
    chat(messages, opts) {
      return markUnhealthyOnFailure(() => complete(messages, opts));
    },
    chatJson(messages, requiredKeys = [], opts) {
      return markUnhealthyOnFailure(async () => {
        const text = await complete(messages, opts, { chat_template_kwargs: { enable_thinking: false } });
        return parseJsonReply(text, requiredKeys);
      });
    },
  };
}

// `endpoints` lists the servers to try, in order of preference ({ baseUrl, model, apiKey });
// a single server can be given as baseUrl, model and apiKey instead. Each call goes to the
// first server that answers its health probe; one that fails a call is skipped until it
// answers a probe again (60 s later). A call with `rotate: true` takes turns among the
// servers that answer instead.
export function createLlmClient({
  endpoints, baseUrl, model, apiKey, timeoutMs, healthTimeoutMs = HEALTH_TIMEOUT_MS, fetchImpl = fetch, now = Date.now,
}) {
  const servers = (endpoints ?? [{ baseUrl, model, apiKey }])
    .map((e) => endpointClient({ ...e, timeoutMs, healthTimeoutMs, fetchImpl, now }));
  let turn = 0;

  // Probes run side by side; the first server in the list that answers wins.
  async function firstReachable() {
    const probes = servers.map((s) => s.health());
    for (const [i, probe] of probes.entries()) if (await probe) return servers[i];
    return null;
  }

  async function nextReachable() {
    const up = await Promise.all(servers.map((s) => s.health()));
    const reachable = servers.filter((_, i) => up[i]);
    return reachable.length ? reachable[turn++ % reachable.length] : null;
  }

  // With one server there is nothing to choose, so a call never waits for a probe.
  // When none answers, the first one is tried anyway and the call fails as it would.
  async function server(rotate) {
    if (servers.length === 1) return servers[0];
    return (await (rotate ? nextReachable() : firstReachable())) ?? servers[0];
  }

  return {
    async health() {
      return (await firstReachable()) !== null;
    },
    // Without waiting: true when any server is known to answer, false when none does,
    // null before that is known. Starts probes where the cache is cold or stale.
    cachedHealth() {
      const values = servers.map((s) => s.cachedHealth());
      if (values.includes(true)) return true;
      return values.every((v) => v === false) ? false : null;
    },
    // The model calls go to now: the first server whose last probe or call succeeded.
    activeModel() {
      return servers.find((s) => s.lastHealth() === true)?.model ?? null;
    },
    async chat(messages, opts) {
      return (await server(opts?.rotate)).chat(messages, opts);
    },
    async chatJson(messages, requiredKeys = [], opts) {
      return (await server(opts?.rotate)).chatJson(messages, requiredKeys, opts);
    },
  };
}
