// Creates .env interactively on first run. Does nothing when .env already exists.
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { DEFAULTS } from '../server/config.js';

const ENV_PATH = new URL('../.env', import.meta.url);
const EXAMPLE_PATH = new URL('../.env.example', import.meta.url);
const OPENCODE_CONFIG = join(homedir(), '.config', 'opencode', 'opencode.jsonc');

if (existsSync(ENV_PATH)) {
  console.log('.env already exists; skipping setup.');
  process.exit(0);
}

// Removes // and /* */ comments outside strings, and trailing commas.
function parseJsonc(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      if (i === -1) break;
      i++;
    } else {
      out += c;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

async function qwenProviderDefaults() {
  try {
    const config = parseJsonc(await readFile(OPENCODE_CONFIG, 'utf8'));
    const provider = config.providers?.['qwen-gb10'] ?? config.provider?.['qwen-gb10'];
    if (!provider) return {};
    return {
      baseUrl: provider.settings?.baseURL ?? provider.options?.baseURL,
      apiKey: provider.settings?.apiKey ?? provider.options?.apiKey,
      model: Object.keys(provider.models ?? {})[0],
    };
  } catch {
    return {};
  }
}

const rl = createInterface({ input: process.stdin, output: process.stdout });

async function ask(question, fallback = '') {
  const answer = (await rl.question(fallback ? `${question} [${fallback}]: ` : `${question}: `)).trim();
  return answer || fallback;
}

// Prints the prompt itself, then mutes readline's echo so the typed secret never shows.
async function askSecret(question, { hasFallback = false } = {}) {
  process.stdout.write(hasFallback ? `${question} [press Enter to keep the found value]: ` : `${question}: `);
  const write = rl._writeToOutput;
  rl._writeToOutput = (s) => {
    if (s.includes('\n')) write.call(rl, '\n');
  };
  try {
    return (await rl.question('')).trim();
  } finally {
    rl._writeToOutput = write;
  }
}

try {
  const qwen = await qwenProviderDefaults();
  console.log('Creating .env (values in [brackets] are defaults).');
  const pgUser = await ask('Postgres user', 'postgres');
  const pgPassword = await askSecret('Postgres password');
  const pgHost = await ask('Postgres host:port', 'localhost:5432');
  const tz = await ask('Local timezone', DEFAULTS.tz);
  const baseUrl = await ask('LLM base URL', qwen.baseUrl || DEFAULTS.llmBaseUrl);
  const model = await ask('LLM model', qwen.model || DEFAULTS.llmModel);
  const apiKey = (await askSecret('LLM API key (optional)', { hasFallback: Boolean(qwen.apiKey) })) || qwen.apiKey || '';

  const auth = `${encodeURIComponent(pgUser)}${pgPassword ? `:${encodeURIComponent(pgPassword)}` : ''}`;
  const values = {
    PORT: String(DEFAULTS.port),
    DATABASE_URL: `postgres://${auth}@${pgHost}/french_app`,
    TEST_DATABASE_URL: `postgres://${auth}@${pgHost}/french_app_test`,
    TZ: tz,
    LLM_BASE_URL: baseUrl,
    LLM_MODEL: model,
    LLM_API_KEY: apiKey,
    LLM_TIMEOUT_MS: String(DEFAULTS.llmTimeoutMs),
  };
  const template = await readFile(EXAMPLE_PATH, 'utf8');
  const env = template.replace(/^([A-Z_]+)=.*$/gm, (line, key) => (key in values ? `${key}=${values[key]}` : line));
  await writeFile(ENV_PATH, env, { flag: 'wx' });
  console.log('Wrote .env. Next: npm run migrate');
} finally {
  rl.close();
}
