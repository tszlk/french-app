import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { createInterface } from 'node:readline';
import { ask, askSecret } from '../scripts/prompt.js';

// A terminal-mode readline on fake TTY streams, recording every write to the output.
function fakeTerminal() {
  const input = new PassThrough();
  input.isTTY = true;
  input.setRawMode = () => {};
  const writes = [];
  const output = new Writable({
    write(chunk, _enc, cb) {
      writes.push(chunk.toString());
      cb();
    },
  });
  output.isTTY = true;
  output.columns = 80;
  output.rows = 24;
  const rl = createInterface({ input, output, terminal: true });
  return { input, writes, rl };
}

test('askSecret keeps the prompt visible after readline clears the line', async () => {
  const { input, writes, rl } = fakeTerminal();
  const prompt = 'StoryWeaver password (typing is hidden): ';
  const answer = askSecret(rl, prompt);
  input.write('qzq');
  input.write('zq  \r');
  assert.equal(await answer, 'qzqzq');
  rl.close();

  const lastErase = writes.findLastIndex((w) => w.includes('\u001b[0J'));
  assert.ok(lastErase >= 0, 'readline cleared the line');
  assert.ok(writes.slice(lastErase + 1).some((w) => w.includes(prompt)), `prompt written after the last erase: ${JSON.stringify(writes)}`);
  assert.ok(!/[qz]/.test(writes.join('')), `typed characters never shown: ${JSON.stringify(writes)}`);
});

test('askSecret restores readline output afterwards', async () => {
  const { input, rl } = fakeTerminal();
  const original = rl._writeToOutput;
  const answer = askSecret(rl, 'Password: ');
  input.write('pw\r');
  assert.equal(await answer, 'pw');
  assert.equal(rl._writeToOutput, original);
  rl.close();
});

test('ask returns the trimmed answer and rejects when input closes first', async () => {
  const { input, rl } = fakeTerminal();
  const answer = ask(rl, 'Email: ');
  input.write('  me@example.org \r');
  assert.equal(await answer, 'me@example.org');
  const pending = ask(rl, 'Again: ');
  rl.close();
  await assert.rejects(pending, /Input closed/);
});

test('Ctrl+C at a question rejects it', async () => {
  const { input, rl } = fakeTerminal();
  const pending = askSecret(rl, 'Password: ');
  input.write('\u0003');
  await assert.rejects(pending, /Input closed/);
});