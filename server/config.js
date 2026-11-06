import { fileURLToPath } from 'node:url';

export const SEED_DIR = fileURLToPath(new URL('../seed/', import.meta.url));
export const REPORTS_DIR = fileURLToPath(new URL('../reports/', import.meta.url));

export const DEFAULTS = {
  host: '127.0.0.1',
  port: 3000,
  tz: 'Asia/Hong_Kong',
  llmBaseUrl: 'http://192.168.1.174:8000/v1',
  llmModel: 'Qwen3.6-27B-NVFP4',
  llmTimeoutMs: 30000,
};

function toInt(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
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
      baseUrl: env.LLM_BASE_URL || DEFAULTS.llmBaseUrl,
      model: env.LLM_MODEL || DEFAULTS.llmModel,
      apiKey: env.LLM_API_KEY || '',
      timeoutMs: toInt(env.LLM_TIMEOUT_MS, DEFAULTS.llmTimeoutMs),
    },
  };
}
