import { parseJsonReply } from '../../server/llm.js';

// Stand-in for createLlmClient(). `reply` is a string (raw model text), an
// object (the parsed JSON) or a function (messages, opts) => string|object
// that may throw. `calls` counts chat/chatJson calls; `healthCalls` counts
// health() checks (cachedHealth() answers `healthy` without counting); `log`
// records each chat/chatJson call.
export function fakeLlm({ healthy = true, reply } = {}) {
  const fake = {
    calls: 0,
    healthCalls: 0,
    log: [],
    async health() {
      fake.healthCalls++;
      return healthy;
    },
    cachedHealth() {
      return healthy;
    },
    activeModel() {
      return healthy ? 'fake-model' : null;
    },
    async chat(messages, opts = {}) {
      fake.calls++;
      fake.log.push({ method: 'chat', messages, opts });
      const value = produce(messages, opts);
      return typeof value === 'string' ? value : JSON.stringify(value);
    },
    async chatJson(messages, requiredKeys = [], opts = {}) {
      fake.calls++;
      fake.log.push({ method: 'chatJson', messages, requiredKeys, opts });
      const value = produce(messages, opts);
      return parseJsonReply(typeof value === 'string' ? value : JSON.stringify(value), requiredKeys);
    },
  };
  function produce(messages, opts) {
    return typeof reply === 'function' ? reply(messages, opts) : reply;
  }
  return fake;
}
