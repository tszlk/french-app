import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../public/lib/markdown.js';

test('italics become tap-to-hear French', () => {
  assert.equal(renderMarkdown('*le livre*, _la table_'),
    '<p><em class="speakable" lang="fr" tabindex="0" role="button">le livre</em>, <em class="speakable" lang="fr" tabindex="0" role="button">la table</em></p>');
});

test('italics in lists and tables are speakable too', () => {
  assert.match(renderMarkdown('- *un/une*'), /<li><em class="speakable" lang="fr" tabindex="0" role="button">un\/une<\/em><\/li>/);
  assert.match(renderMarkdown('| a | b |\n|---|---|\n| *le* | x |'), /<td><em class="speakable" lang="fr" tabindex="0" role="button">le<\/em><\/td>/);
});

test('italics with nothing to say stay plain', () => {
  assert.equal(renderMarkdown('*—*'), '<p><em>—</em></p>');
});

test('bold, code and escaping are unchanged', () => {
  assert.equal(renderMarkdown('**le** `la` <b>'), '<p><strong>le</strong> <code>la</code> &lt;b&gt;</p>');
});

test('front matter is dropped and headings shift down a level', () => {
  assert.equal(renderMarkdown('---\ntitle: x\n---\n# Être'), '<h2>Être</h2>');
});
