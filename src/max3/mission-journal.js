const transitions = {
  RECEIVED: ['VALIDATING'],
  VALIDATING: ['PLANNING'],
  PLANNING: ['READING_CONTEXT', 'CONSULTING_GPT'],
  READING_CONTEXT: ['CODING', 'CONSULTING_GPT'],
  CODING: ['APPLYING', 'CONSULTING_GPT'],
  APPLYING: ['TESTING'],
  TESTING: ['REPAIRING', 'COMMITTING', 'CONSULTING_GPT'],
  REPAIRING: ['READING_CONTEXT', 'CODING', 'CONSULTING_GPT'],
  COMMITTING: ['REPORTING'],
  REPORTING: ['COMPLETED'],
  CONSULTING_GPT: [],
  BLOCKED: [],
  COMPLETED: [],
  FAILED: [],
  CANCELLED: []
};
const terminal = new Set(['COMPLETED', 'FAILED', 'CANCELLED']);
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,180}$/.test(value);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const fail = code => { throw Object.assign(new Error(code), { code }); };

export function prepareMax3Mission({ id, authority, goal, repository, branch, paths, successCriteria, maxAttempts, at = Date.now() } = {}) {
  if (!identifier(id) || !nonempty(authority) || !nonempty(goal) ||
      !nonempty(repository) || !nonempty(branch) || !Array.isArray(paths) ||
      !paths.length || !paths.every(nonempty) || !Array.isArray(successCriteria) ||
      !successCriteria.length || !successCriteria.every(nonempty) ||
      !Number.isSafeInteger(maxAttempts) || maxAttempts < 1 ||
      !Number.isSafeInteger(at) || at < 1) fail('MAX3_MISSION_INVALID');
  return {
    id, authority, goal, repository, branch, paths: [...paths],
    successCriteria: [...successCriteria], budget: { maxAttempts },
    state: 'RECEIVED', version: 0, createdAt: at,
    history: [], evidence: [], result: null, blockedReason: null,
    blockedResumeState: null, consultReturnState: null
  };
}

// This journal records claims; it neither grants authority nor performs actions.
export class Max3MissionJournal {
  constructor(db) {
    if (!db?.prepare) fail('MAX3_DATABASE_REQUIRED');
    this.db = db;
  }

  async initialize() {
    await this.db.prepare(`CREATE TABLE IF NOT EXISTS max3_missions (
      id TEXT PRIMARY KEY, version INTEGER NOT NULL, document TEXT NOT NULL
    )`).run();
  }

  async create(input = {}) {
    const mission = prepareMax3Mission(input);
    const written = await this.db.prepare(
      'INSERT OR IGNORE INTO max3_missions(id,version,document) VALUES(?,?,?)'
    ).bind(mission.id, 0, JSON.stringify(mission)).run();
    if (written?.meta?.changes !== 1) fail('MAX3_MISSION_ALREADY_EXISTS');
    return mission;
  }

  async get(id) {
    if (!identifier(id)) fail('MAX3_MISSION_ID_INVALID');
    const row = await this.db.prepare('SELECT version,document FROM max3_missions WHERE id=?').bind(id).first();
    if (!row) return null;
    let mission;
    try { mission = JSON.parse(row.document); } catch { fail('MAX3_JOURNAL_CORRUPT'); }
    if (!mission || typeof mission !== 'object' || mission.id !== id || mission.version !== row.version || !Object.hasOwn(transitions, mission.state) ||
        !Array.isArray(mission.history) || !Array.isArray(mission.evidence)) fail('MAX3_JOURNAL_CORRUPT');
    return mission;
  }

  async transition({ id, expectedVersion, eventId, to, reason, evidence = null, result = null, at = Date.now() } = {}) {
    if (!identifier(id) || !identifier(eventId) || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 ||
        !Object.hasOwn(transitions, to) || !nonempty(reason) || !Number.isSafeInteger(at) || at < 1 ||
        (evidence !== null && !nonempty(evidence)) || (result !== null && !nonempty(result)))
      fail('MAX3_TRANSITION_INVALID');
    const mission = await this.get(id);
    if (!mission) fail('MAX3_MISSION_NOT_FOUND');
    const previous = mission.history.find(event => event.id === eventId);
    if (previous) {
      if (previous.version !== expectedVersion + 1 || previous.to !== to || previous.reason !== reason ||
          previous.evidence !== evidence || previous.result !== result) fail('MAX3_EVENT_CONFLICT');
      return { mission, replayed: true };
    }
    if (mission.version !== expectedVersion) fail('MAX3_VERSION_CONFLICT');
    const from = mission.state;
    const resume = (from === 'BLOCKED' && mission.blockedResumeState === to) ||
      (from === 'CONSULTING_GPT' && mission.consultReturnState === to);
    if (terminal.has(from) || (from === 'BLOCKED' && to === 'BLOCKED') ||
        (!resume && !transitions[from].includes(to) &&
        !['BLOCKED', 'FAILED', 'CANCELLED'].includes(to))) fail('MAX3_TRANSITION_NOT_ALLOWED');
    if (to === 'COMPLETED' && (!result || !evidence)) fail('MAX3_COMPLETION_EVIDENCE_REQUIRED');
    const event = { id: eventId, from, to, reason, evidence, result, at, version: expectedVersion + 1 };
    const updated = {
      ...mission, state: to, version: event.version, history: [...mission.history, event],
      evidence: evidence ? [...mission.evidence, evidence] : mission.evidence,
      result: to === 'COMPLETED' ? result : mission.result,
      blockedReason: to === 'BLOCKED' ? reason : null,
      blockedResumeState: to === 'BLOCKED' ? from : null,
      consultReturnState: to === 'CONSULTING_GPT' && from !== 'BLOCKED' ? from :
        (from === 'CONSULTING_GPT' && to === 'BLOCKED' ? mission.consultReturnState :
          (from === 'BLOCKED' && to === 'CONSULTING_GPT' ? mission.consultReturnState : null))
    };
    const written = await this.db.prepare(
      'UPDATE max3_missions SET version=?,document=? WHERE id=? AND version=?'
    ).bind(updated.version, JSON.stringify(updated), id, expectedVersion).run();
    if (written?.meta?.changes !== 1) fail('MAX3_VERSION_CONFLICT');
    return { mission: updated, replayed: false };
  }
}
