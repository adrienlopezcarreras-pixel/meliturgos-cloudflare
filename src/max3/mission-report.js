// A report states what was observed. It never declares a mission done: that
// needs CI on the exact commit and, for qualification, a real (non simulated) run.

export function buildMissionReport({ mission, attempts, outcome, commit = null, consultations = [], simulated = false, ci = null, at = Date.now() }) {
  const last = attempts[attempts.length - 1] || null;
  // An absent/malformed SHA must never compare equal to another absent SHA.
  const matchesCommit = typeof commit?.sha === 'string' && /^[a-f0-9]{40}$/.test(commit.sha) && ci?.sha === commit.sha;
  const qualification = simulated ? 'SIMULATED_NOT_QUALIFYING'
    : outcome === 'COMMITTED' && last?.result === 'COMMITTED' && last.tests_ok === true && ci?.conclusion === 'success' && matchesCommit ? 'REAL_CI_VERIFIED' : 'REAL_UNVERIFIED';
  return {
    schema: 'mel.max3-report.v1',
    mission_id: mission.id, goal: mission.goal, generated_at: at,
    outcome, // COMMITTED | WAITING | WAITING_CHATGPT | BLOCKED | ESCALATED | STOPPED
    model: 'mimo-v2.6:9b-q4_K_M',
    attempts: attempts.map((row, index) => ({ n: index + 1, strategy: row.strategy, result: row.result,
      failure_kind: row.failure_kind || null, tests_ok: row.tests_ok === true, context: row.context || null })),
    commit: commit ? { sha: commit.sha, paths: commit.paths } : null,
    consultations: consultations.map(row => ({ id: row.id, status: row.status, advisory: true })),
    verification: {
      tests: last?.tests_ok === true ? 'PASSED_BY_COMPANION' : 'NOT_PASSED',
      ci: ci ? { conclusion: ci.conclusion, sha: ci.sha, matches_commit: matchesCommit } : 'NOT_VERIFIED',
      physical: 'NOT_QUALIFIED',
    },
    qualification,
    done: false,
    next: outcome === 'COMMITTED' ? 'VERIFY_CI_ON_EXACT_SHA' : outcome === 'WAITING_CHATGPT' ? 'AWAIT_CHATGPT_ANSWER' : outcome === 'WAITING' ? 'AWAIT_COMPANION_RESULT' : 'OWNER_DECISION_REQUIRED',
  };
}
