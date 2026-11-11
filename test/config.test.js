import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../server/config.js';

test('the server binds to 127.0.0.1 unless HOST says otherwise', () => {
  assert.equal(loadConfig({}).host, '127.0.0.1');
  assert.equal(loadConfig({ HOST: '0.0.0.0' }).host, '0.0.0.0');
});

test('the LLM defaults to Qwen 3.8, with the Qwen 3.6 server as a fallback', () => {
  const { llm } = loadConfig({});
  assert.deepEqual(llm.endpoints.map((e) => [e.baseUrl, e.model]), [
    ['https://vllm.iconsystems.com.hk/v1', 'qwen38-27b'],
    ['http://192.168.1.174:8000/v1', 'Qwen3.6-27B-NVFP4'],
  ]);
  assert.equal(llm.timeoutMs, 30000);
});

test('story, adaptation and question calls get their own generation timeout, 180 s by default', () => {
  assert.equal(loadConfig({}).llm.generationTimeoutMs, 180000);
  assert.equal(loadConfig({ LLM_GENERATION_TIMEOUT_MS: '240000' }).llm.generationTimeoutMs, 240000);
  assert.equal(loadConfig({ LLM_GENERATION_TIMEOUT_MS: 'soon' }).llm.generationTimeoutMs, 180000);
});

test('each LLM endpoint takes its URL, model and key from .env', () => {
  const { llm } = loadConfig({
    LLM_BASE_URL: 'http://a/v1', LLM_MODEL: 'ma', LLM_API_KEY: 'ka',
    LLM_FALLBACK_BASE_URL: 'http://b/v1', LLM_FALLBACK_MODEL: 'mb', LLM_FALLBACK_API_KEY: 'kb',
  });
  assert.deepEqual(llm.endpoints, [
    { baseUrl: 'http://a/v1', model: 'ma', apiKey: 'ka' },
    { baseUrl: 'http://b/v1', model: 'mb', apiKey: 'kb' },
  ]);
});

test('an empty LLM_FALLBACK_BASE_URL turns the fallback off', () => {
  assert.equal(loadConfig({ LLM_FALLBACK_BASE_URL: '' }).llm.endpoints.length, 1);
});

test('a fallback identical to the main endpoint is not listed twice', () => {
  const env = { LLM_BASE_URL: 'http://a/v1', LLM_MODEL: 'm', LLM_FALLBACK_BASE_URL: 'http://a/v1/', LLM_FALLBACK_MODEL: 'm' };
  assert.equal(loadConfig(env).llm.endpoints.length, 1);
});
