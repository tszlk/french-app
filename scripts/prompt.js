// Terminal questions for the setup scripts. They take a `node:readline` interface: readline/promises
// writes through a private method, so muting its `_writeToOutput` hides nothing.

// Resolves with the trimmed answer; rejects when the input closes first or on Ctrl+C.
export function ask(rl, question) {
  return new Promise((resolve, reject) => {
    const onClose = () => {
      rl.off('SIGINT', onInterrupt);
      reject(new Error('Input closed.'));
    };
    const onInterrupt = () => rl.close();
    rl.once('close', onClose);
    rl.once('SIGINT', onInterrupt);
    rl.question(question, (answer) => {
      rl.off('close', onClose);
      rl.off('SIGINT', onInterrupt);
      resolve(answer.trim());
    });
  });
}

// Like ask, but the typed characters never show. readline clears the line before it writes
// `prompt + line`, so the muted writer still writes the prompt itself, and the final newline.
export async function askSecret(rl, question) {
  const write = rl._writeToOutput;
  rl._writeToOutput = (s) => {
    if (s.startsWith(question)) write.call(rl, question);
    else if (s.includes('\n')) write.call(rl, '\n');
  };
  try {
    return await ask(rl, question);
  } finally {
    rl._writeToOutput = write;
  }
}
