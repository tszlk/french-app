import { fileURLToPath } from 'node:url';

export const SEED_DIR = fileURLToPath(new URL('../seed/', import.meta.url));
export const REPORTS_DIR = fileURLToPath(new URL('../reports/', import.meta.url));

export const DEFAULTS = {
  host: '127.0.0.1',
  port: 3000,
  tz: 'Asia/Hong_Kong',
  // Qwen 3.8 (the `iconsystems` provider in OpenCode), then Qwen 3.6 (`qwen-gb10`) when it does not answer.
  llmBaseUrl: 'https://vllm.iconsystems.com.hk/v1',
  llmModel: 'qwen38-27b',
  llmFallbackBaseUrl: 'http://192.168.1.174:8000/v1',
  llmFallbackModel: 'Qwen3.6-27B-NVFP4',
  llmTimeoutMs: 30000,
  // Tutor stories, adaptations and comprehension questions: long replies.
  llmGenerationTimeoutMs: 180000,
};

function toInt(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

// The LLM servers to try, in order. An empty LLM_FALLBACK_BASE_URL turns the fallback off.
function llmEndpoints(env) {
  const main = {
    baseUrl: env.LLM_BASE_URL || DEFAULTS.llmBaseUrl,
    model: env.LLM_MODEL || DEFAULTS.llmModel,
    apiKey: env.LLM_API_KEY || '',
  };
  const fallbackUrl = env.LLM_FALLBACK_BASE_URL ?? DEFAULTS.llmFallbackBaseUrl;
  const fallback = fallbackUrl && {
    baseUrl: fallbackUrl,
    model: env.LLM_FALLBACK_MODEL || DEFAULTS.llmFallbackModel,
    apiKey: env.LLM_FALLBACK_API_KEY || '',
  };
  const same = (a, b) => a.baseUrl.replace(/\/+$/, '') === b.baseUrl.replace(/\/+$/, '') && a.model === b.model;
  return fallback && !same(main, fallback) ? [main, fallback] : [main];
}

export function loadConfig(env = process.env) {
  return {
    host: env.HOST || DEFAULTS.host,
    port: toInt(env.PORT, DEFAULTS.port),
    databaseUrl: env.DATABASE_URL || null,
    testDatabaseUrl: env.TEST_DATABASE_URL || null,
    tz: env.TZ || DEFAULTS.tz,
    seedDir: SEED_DIR,
    reportsDir: REPORTS_DIR,
    llm: {
      endpoints: llmEndpoints(env),
      timeoutMs: toInt(env.LLM_TIMEOUT_MS, DEFAULTS.llmTimeoutMs),
      generationTimeoutMs: toInt(env.LLM_GENERATION_TIMEOUT_MS, DEFAULTS.llmGenerationTimeoutMs),
    },
  };
}
