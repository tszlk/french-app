import { SEED_DIR } from './config.js';
import { ERROR_TYPES } from './grade.js';
import { BadRequestError, currentLevel } from './levels.js';
import { LlmError } from './llm.js';
import { loadScenarios } from './seed.js';
import { NotFoundError, withTransaction } from './session.js';

export const MAX_TEXT = 500;
const HISTORY_LIMIT = 20;
const MAX_GLOSSES = 3;

export class LlmOfflineError extends Error {
  constructor(options) {
    super('LLM offline', options);
    this.name = 'LlmOfflineError';
    this.status = 503;
  }
}

function nonEmpty(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

// Any LLM failure (down, timeout, unparseable reply) reads as offline to the caller.
async function askJson(llm, messages, requiredKeys, temperature) {
  if (!(await llm.health())) throw new LlmOfflineError();
  try {
    return await llm.chatJson(messages, requiredKeys, { temperature });
  } catch (err) {
    if (err instanceof LlmError) throw new LlmOfflineError({ cause: err });
    throw err;
  }
}

// ---------- role-play ----------

function roleplayPrompt(scenario, level) {
  return `You are ${scenario.bot_role_fr} in this scenario: ${scenario.setup_en} `
    + `Stay in character. Speak simple French at CEFR level ${level}, max 2 sentences. `
    + 'Reply ONLY with JSON {"reply_fr":string,"reply_en":string (English translation of reply_fr),'
    + '"correction":{"has_error":bool,"corrected":string|null,'
    + `"error_type":one of [${ERROR_TYPES.join(',')}] or null,"explanation_en":string|null}}. `
    + 'The correction is about the learner\'s latest message. Correct minimally; do not rewrite into native style. '
    + 'When the message has no error, has_error is false and the other correction fields are null.';
}

function normalizeCorrection(c) {
  if (!c || typeof c !== 'object' || c.has_error !== true) {
    return { has_error: false, corrected: null, error_type: null, explanation_en: null };
  }
  return {
    has_error: true,
    corrected: nonEmpty(c.corrected),
    error_type: ERROR_TYPES.includes(c.error_type) ? c.error_type : 'other',
    explanation_en: nonEmpty(c.explanation_en),
  };
}

export async function findScenario(seedDir, scenarioId) {
  const scenario = (await loadScenarios(seedDir)).find((s) => s.id === scenarioId);
  if (!scenario) throw new BadRequestError(`unknown scenario ${JSON.stringify(scenarioId)}`);
  return scenario;
}

async function chatHistory(pool, sessionId, scenarioId) {
  const { rows: [session] } = await pool.query('select scenario_id from chat_sessions where id = $1', [sessionId]);
  if (!session) throw new NotFoundError(`chat session ${sessionId} not found`);
  if (session.scenario_id !== scenarioId) throw new BadRequestError(`chat session ${sessionId} is not scenario ${scenarioId}`);
  const { rows } = await pool.query(
    'select role, content, content_en, correction from chat_messages where session_id = $1 order by id desc limit $2',
    [sessionId, HISTORY_LIMIT],
  );
  return toLlmHistory(rows.reverse());
}

// User turns go back as their text. Assistant turns go back as the JSON they returned,
// rebuilt with the correction stored on the user turn before them, so the model keeps
// answering in JSON rather than mimicking plain-French history.
function toLlmHistory(rows) {
  return rows.map((row, i) => {
    if (row.role === 'user') return { role: 'user', content: row.content };
    const before = rows[i - 1];
    const correction = before?.role === 'user' && before.correction ? before.correction : { has_error: false };
    return {
      role: 'assistant',
      content: JSON.stringify({ reply_fr: row.content, reply_en: row.content_en, correction }),
    };
  });
}

// Nothing is stored unless the LLM answers.
export async function roleplayTurn(pool, llm, { sessionId = null, scenarioId, userText }, { seedDir = SEED_DIR } = {}) {
  const scenario = await findScenario(seedDir, scenarioId);
  const history = sessionId === null ? [] : await chatHistory(pool, sessionId, scenarioId);
  const level = await currentLevel(pool);

  const reply = await askJson(llm, [
    { role: 'system', content: roleplayPrompt(scenario, level) },
    ...history,
    { role: 'user', content: userText },
  ], ['reply_fr'], 0.5);
  const replyFr = nonEmpty(reply.reply_fr);
  if (!replyFr) throw new LlmOfflineError({ cause: new LlmError('LLM reply has no reply_fr') });
  const replyEn = nonEmpty(reply.reply_en);
  const correction = normalizeCorrection(reply.correction);

  const id = await withTransaction(pool, async (client) => {
    let sid = sessionId;
    if (sid === null) {
      ({ rows: [{ id: sid }] } = await client.query(
        'insert into chat_sessions (scenario_id) values ($1) returning id', [scenarioId],
      ));
    }
    await client.query(
      `insert into chat_messages (session_id, role, content, correction) values ($1, 'user', $2, $3)`,
      [sid, userText, correction],
    );
    await client.query(
      `insert into chat_messages (session_id, role, content, content_en) values ($1, 'assistant', $2, $3)`,
      [sid, replyFr, replyEn],
    );
    return sid;
  });
  return { sessionId: id, reply_fr: replyFr, reply_en: replyEn, correction };
}

export async function chatMessages(pool, sessionId) {
  const { rows: [session] } = await pool.query('select 1 from chat_sessions where id = $1', [sessionId]);
  if (!session) throw new NotFoundError(`chat session ${sessionId} not found`);
  const { rows } = await pool.query(
    'select id, ts, role, content, content_en, correction from chat_messages where session_id = $1 order by id',
    [sessionId],
  );
  return rows.map((m) => ({
    id: Number(m.id), ts: m.ts, role: m.role, content: m.content, contentEn: m.content_en, correction: m.correction,
  }));
}

// ---------- one-shot helpers ----------

export async function explainError(llm, { prompt, expected, answer, level = 'A1' }) {
  const reply = await askJson(llm, [
    {
      role: 'system',
      content: `You explain mistakes to a French learner at CEFR level ${level}. Reply ONLY with JSON `
        + '{"explanation_en":string}: at most 3 short English sentences saying what is wrong in the answer and the rule behind it.',
    },
    { role: 'user', content: JSON.stringify({ prompt, expected, learner_answer: answer }) },
  ], ['explanation_en'], 0.2);
  const explanation = nonEmpty(reply.explanation_en);
  if (!explanation) throw new LlmOfflineError({ cause: new LlmError('LLM reply has no explanation_en') });
  return { explanation_en: explanation };
}

// English glosses for a French word, or [] when the LLM cannot give any.
export async function glossWord(llm, { text, level }) {
  try {
    const reply = await askJson(llm, [
      {
        role: 'system',
        content: `You gloss French words for a learner at CEFR level ${level}. `
          + `Reply ONLY with JSON {"en":[1 to ${MAX_GLOSSES} short English meanings]}.`,
      },
      { role: 'user', content: text },
    ], ['en'], 0.2);
    if (!Array.isArray(reply.en)) return [];
    return reply.en.map(nonEmpty).filter(Boolean).slice(0, MAX_GLOSSES);
  } catch (err) {
    if (err instanceof LlmOfflineError) return [];
    throw err;
  }
}
