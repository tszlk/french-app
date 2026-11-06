import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { isTextField, shouldHandleKey } from '../public/lib/keys.js';

const input = { tagName: 'INPUT', type: 'text' };
const textarea = { tagName: 'TEXTAREA' };
const body = { tagName: 'BODY' };
const article = { tagName: 'ARTICLE' };
const checkBtn = { tagName: 'BUTTON' };
const continueBtn = { tagName: 'BUTTON' };
const whyBtn = { tagName: 'BUTTON' };
const link = { tagName: 'A' };

const key = (target, k, extra = {}) => ({
  target, key: k, code: k === ' ' ? 'Space' : `Key${k.toUpperCase()}`, ctrlKey: false, ...extra,
});
const owned = [input, checkBtn, continueBtn];

describe('shouldHandleKey', () => {
  test('typing in the answer field: Space, S, 1 and 2 are text, not shortcuts', () => {
    for (const k of [' ', 's', 'S', '1', '2']) {
      assert.equal(shouldHandleKey(key(input, k), { owned }), false, `"${k}" in the input`);
    }
  });

  test('typing in the answer field: Enter checks, Ctrl+Space plays', () => {
    assert.equal(shouldHandleKey(key(input, 'Enter'), { owned }), true);
    assert.equal(shouldHandleKey(key(input, ' ', { ctrlKey: true }), { owned }), true);
  });

  test('a text field the screen does not own keeps Enter too', () => {
    assert.equal(shouldHandleKey(key(textarea, 'Enter'), { owned }), false);
    assert.equal(shouldHandleKey(key({ tagName: 'INPUT', type: 'number' }, 'Enter'), { owned }), false);
  });

  test('a focused button or link that is not the primary one keeps Enter and Space', () => {
    for (const target of [whyBtn, link]) {
      assert.equal(shouldHandleKey(key(target, 'Enter'), { owned }), false);
      assert.equal(shouldHandleKey(key(target, ' '), { owned }), false);
    }
  });

  test('other shortcuts still work on a focused button (S plays slow, 1/2 rate)', () => {
    for (const k of ['s', '1', '2']) assert.equal(shouldHandleKey(key(whyBtn, k), { owned }), true);
  });

  test('the primary Check/Continue button: Enter and Space go to the screen', () => {
    for (const target of [checkBtn, continueBtn]) {
      assert.equal(shouldHandleKey(key(target, 'Enter'), { owned }), true);
      assert.equal(shouldHandleKey(key(target, ' '), { owned }), true);
    }
  });

  test('focus on the page body or a non-control element: every shortcut applies', () => {
    for (const target of [body, article, null]) {
      for (const k of ['Enter', ' ', 's', '1', '2']) assert.equal(shouldHandleKey(key(target, k), { owned }), true);
    }
  });

  test('owned defaults to none', () => {
    assert.equal(shouldHandleKey(key(continueBtn, 'Enter')), false);
    assert.equal(shouldHandleKey(key(body, 'Enter')), true);
  });
});

describe('isTextField', () => {
  test('text-like inputs, textareas, selects and contenteditable are text fields; checkboxes are not', () => {
    assert.equal(isTextField(input), true);
    assert.equal(isTextField({ tagName: 'INPUT' }), true);
    assert.equal(isTextField(textarea), true);
    assert.equal(isTextField({ tagName: 'SELECT' }), true);
    assert.equal(isTextField({ tagName: 'DIV', isContentEditable: true }), true);
    assert.equal(isTextField({ tagName: 'INPUT', type: 'checkbox' }), false);
    assert.equal(isTextField(whyBtn), false);
    assert.equal(isTextField(null), false);
  });
});
