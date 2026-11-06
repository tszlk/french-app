const HEALTH_TTL_MS = 60_000;

export class LlmError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'LlmError';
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
  if (!block) throw new LlmError('LLM reply contains no JSON object');
  let value;
  try {
    value = JSON.parse(block);
  } catch (err) {
    throw new LlmError('LLM reply is not valid JSON', { cause: err });
  }
  const missing = requiredKeys.filter((key) => !Object.hasOwn(value, key));
  if (missing.length) throw new LlmError(`LLM reply is missing keys: ${missing.join(', ')}`);
  return value;
}

export function createLlmClient({ baseUrl, model, apiKey, timeoutMs, fetchImpl = fetch, now = Date.now }) {
  const root = baseUrl.replace(/\/+$/, '');
  const headers = apiKey ? { authorization: `Bearer ${apiKey}` } : {};
  let healthCache = null;

  // Races the whole exchange (headers and body) against the timeout, so a
  // fetch that ignores the abort signal still fails on time.
  async function request(path, init, readBody) {
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new LlmError(`LLM request timed out after ${timeoutMs} ms`));
      }, timeoutMs);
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

  async function complete(messages, { temperature, maxTokens } = {}, extraBody = {}) {
    const body = { model, messages, ...extraBody };
    if (temperature !== undefined) body.temperature = temperature;
    if (maxTokens !== undefined) body.max_tokens = maxTokens;
    const data = await request('/chat/completions', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }, (res) => res.json());
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new LlmError('LLM reply has no message content');
    return stripThinking(content);
  }

  async function checkHealth() {
    try {
      await request('/models', { method: 'GET', headers }, (res) => res.body?.cancel());
      return true;
    } catch {
      return false;
    }
  }

  return {
    health() {
      if (!healthCache || now() - healthCache.at >= HEALTH_TTL_MS) {
        healthCache = { at: now(), result: checkHealth() };
      }
      return healthCache.result;
    },
    chat(messages, opts) {
      return complete(messages, opts);
    },
    async chatJson(messages, requiredKeys = [], opts) {
      const text = await complete(messages, opts, { chat_template_kwargs: { enable_thinking: false } });
      return parseJsonReply(text, requiredKeys);
    },
  };
}
