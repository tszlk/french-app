// Creates .env interactively on first run. Does nothing when .env already exists.
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { DEFAULTS } from '../server/config.js';
import { envLine } from './env-file.js';

const ENV_PATH = new URL('../.env', import.meta.url);
const EXAMPLE_PATH = new URL('../.env.example', import.meta.url);
const OPENCODE_CONFIG = join(homedir(), '.config', 'opencode', 'opencode.jsonc');
// Keys OpenCode was given with /connect live here, not in its config.
const OPENCODE_AUTH = join(homedir(), '.local', 'share', 'opencode', 'auth.json');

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

async function readJson(path, parse = JSON.parse) {
  try {
    return parse(await readFile(path, 'utf8'));
  } catch {
    return {};
  }
}

// An OpenCode provider's URL, first model and key: the main LLM is `iconsystems` (Qwen 3.8),
// the fallback `qwen-gb10` (Qwen 3.6).
function providerDefaults(config, auth, id) {
  const provider = config.providers?.[id] ?? config.provider?.[id];
  if (!provider) return {};
  return {
    baseUrl: provider.settings?.baseURL ?? provider.options?.baseURL,
    apiKey: provider.settings?.apiKey ?? provider.options?.apiKey ?? (auth[id]?.type === 'api' ? auth[id].key : undefined),
    model: Object.keys(provider.models ?? {})[0],
  };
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
  const [opencode, opencodeKeys] = await Promise.all([readJson(OPENCODE_CONFIG, parseJsonc), readJson(OPENCODE_AUTH)]);
  const main = providerDefaults(opencode, opencodeKeys, 'iconsystems');
  const fallback = providerDefaults(opencode, opencodeKeys, 'qwen-gb10');
  console.log('Creating .env (values in [brackets] are defaults).');
  const pgUser = await ask('Postgres user', 'postgres');
  const pgPassword = await askSecret('Postgres password');
  const pgHost = await ask('Postgres host:port', 'localhost:5432');
  const tz = await ask('Local timezone', DEFAULTS.tz);
  const baseUrl = await ask('LLM base URL', main.baseUrl || DEFAULTS.llmBaseUrl);
  const model = await ask('LLM model', main.model || DEFAULTS.llmModel);
  const apiKey = (await askSecret('LLM API key (optional)', { hasFallback: Boolean(main.apiKey) })) || main.apiKey || '';
  console.log('A fallback LLM is used whenever the first one does not answer.');
  const fallbackUrl = await ask('Fallback LLM base URL (type - for none)', fallback.baseUrl || DEFAULTS.llmFallbackBaseUrl);
  const noFallback = fallbackUrl === '-';
  const fallbackModel = noFallback ? '' : await ask('Fallback LLM model', fallback.model || DEFAULTS.llmFallbackModel);
  const fallbackKey = noFallback ? ''
    : (await askSecret('Fallback LLM API key (optional)', { hasFallback: Boolean(fallback.apiKey) })) || fallback.apiKey || '';

  const auth = `${encodeURIComponent(pgUser)}${pgPassword ? `:${encodeURIComponent(pgPassword)}` : ''}`;
  const values = {
    PORT: String(DEFAULTS.port),
    DATABASE_URL: `postgres://${auth}@${pgHost}/french_app`,
    TEST_DATABASE_URL: `postgres://${auth}@${pgHost}/french_app_test`,
    TZ: tz,
    LLM_BASE_URL: baseUrl,
    LLM_MODEL: model,
    LLM_API_KEY: apiKey,
    LLM_FALLBACK_BASE_URL: noFallback ? '' : fallbackUrl,
    LLM_FALLBACK_MODEL: fallbackModel,
    LLM_FALLBACK_API_KEY: fallbackKey,
    LLM_TIMEOUT_MS: String(DEFAULTS.llmTimeoutMs),
  };
  const template = await readFile(EXAMPLE_PATH, 'utf8');
  const env = template.replace(/^([A-Z_]+)=.*$/gm, (line, key) => (key in values ? envLine(key, values[key]) : line));
  await writeFile(ENV_PATH, env, { flag: 'wx' });
  console.log('Wrote .env. Next: npm start');
} finally {
  rl.close();
}
