// StoryWeaver needs a free account. Credentials are asked for in a terminal and saved to .env only
// once StoryWeaver has accepted them. Returns why StoryWeaver is skipped, or null when env holds
// working credentials.

export const MAX_TRIES = 3;

// signIn(email, password) → true/false, throwing when StoryWeaver cannot be reached;
// openPrompt() → { ask, askSecret, close }.
export async function storyweaverLogin({ env, interactive, openPrompt, signIn, save, log }) {
  const check = async (email, password) => {
    try {
      return { accepted: Boolean(await signIn(email, password)) };
    } catch (err) {
      return { unreachable: `could not reach StoryWeaver (${err.message})` };
    }
  };

  if (env.STORYWEAVER_EMAIL && env.STORYWEAVER_PASSWORD) {
    const result = await check(env.STORYWEAVER_EMAIL, env.STORYWEAVER_PASSWORD);
    if (result.unreachable) return result.unreachable;
    if (result.accepted) return null;
    if (!interactive) return 'login failed — check STORYWEAVER_EMAIL / STORYWEAVER_PASSWORD in .env';
    log('StoryWeaver turned down the email and password in .env. Type them again, or press Enter to skip.');
  } else {
    if (!interactive) return 'no STORYWEAVER_EMAIL / STORYWEAVER_PASSWORD in .env, and this is not a terminal to ask in';
    log('StoryWeaver needs a free account (https://storyweaver.org.in). Press Enter to skip it.');
  }

  const prompt = openPrompt();
  try {
    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      const email = await prompt.ask('StoryWeaver email: ');
      if (!email) return 'no account given';
      const password = await prompt.askSecret('StoryWeaver password (typing is hidden): ');
      if (!password) return 'no password given';
      const result = await check(email, password);
      if (result.unreachable) return result.unreachable;
      if (result.accepted) {
        await save({ STORYWEAVER_EMAIL: email, STORYWEAVER_PASSWORD: password });
        env.STORYWEAVER_EMAIL = email;
        env.STORYWEAVER_PASSWORD = password;
        log('Logged in. Saved STORYWEAVER_EMAIL / STORYWEAVER_PASSWORD to .env.');
        return null;
      }
      if (attempt < MAX_TRIES) log('StoryWeaver login failed — try again (Enter to skip).');
    }
    return `login failed ${MAX_TRIES} times`;
  } finally {
    prompt.close();
  }
}
