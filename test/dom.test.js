import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setChildren } from '../public/lib/dom.js';

// Native replaceChildren turns null into a "null" text node; setChildren skips it as el() does.
test('setChildren skips null, undefined and false, and flattens arrays', () => {
  const calls = [];
  const node = { replaceChildren: (...children) => calls.push(children) };
  const note = { tagName: 'P' };
  setChildren(node, null, note, undefined, [false, 'text']);
  assert.deepEqual(calls, [[note, 'text']]);
});
