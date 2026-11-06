const PASS_PCT = 80;
const COMPLETE_PCT = 85;

// What the results screen shows. `questions` come from GET /api/placement/:level, `answers`
// are the typed strings in the same order, `result` is the POST reply.
export function summarisePlacement(level, questions, answers, result) {
  const rows = questions.map((q, i) => ({
    prompt: q.prompt,
    direction: q.direction,
    answerLang: q.answerLang,
    answer: answers[i] ?? '',
    correct: result.results[i]?.correct ?? false,
    expected: (result.results[i]?.expected ?? []).join(' / '),
  }));
  const correct = rows.filter((r) => r.correct).length;
  const pct = Math.round(result.score * 100);
  let note;
  if (!result.passed) note = `You need ${PASS_PCT}% to pass. Keep reviewing and try again later.`;
  else if (result.completed) note = `${level} is complete.`;
  else note = `${level} completes once ${COMPLETE_PCT}% of it is mastered.`;
  return {
    rows,
    correct,
    total: rows.length,
    pct,
    passed: result.passed,
    completed: result.completed,
    title: result.passed ? 'Passed' : 'Not passed yet',
    note,
    scoreLine: `${correct} of ${rows.length} correct (${pct}%) · pass mark ${PASS_PCT}%`,
  };
}
