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

function validEvent(event) {
  return event && typeof event === 'object' && !Array.isArray(event) &&
    identifier(event.id) && Object.hasOwn(transitions,event.from) && Object.hasOwn(transitions,event.to) &&
    nonempty(event.reason) && Number.isSafeInteger(event.at) && event.at >= 1 &&
    Number.isSafeInteger(event.version) && event.version >= 1 &&
    (event.evidence === null || nonempty(event.evidence)) && (event.result === null || nonempty(event.result));
}

// One projection shared by both persisted-history validation and writes.
// The journal is an internally consistent claim ledger, not cryptographic
// attestation of the underlying evidence or owner authority.
function projectEvent(mission,event) {
  const {from,to,reason,result,evidence,version}=event;
  const resume = (from === 'BLOCKED' && mission.blockedResumeState === to) ||
    (from === 'CONSULTING_GPT' && mission.consultReturnState === to);
  if (from !== mission.state || version !== mission.version + 1 || terminal.has(from) ||
      (from === 'BLOCKED' && to === 'BLOCKED') ||
      (!resume && !transitions[from].includes(to) &&
      !['BLOCKED','FAILED','CANCELLED'].includes(to))) fail('MAX3_TRANSITION_NOT_ALLOWED');
  if (to === 'COMPLETED' && (!result || !evidence)) fail('MAX3_COMPLETION_EVIDENCE_REQUIRED');
  return {
    state:to,version,
    result:to === 'COMPLETED' ? result : mission.result,
    blockedReason:to === 'BLOCKED' ? reason : null,
    blockedResumeState:to === 'BLOCKED' ? from : null,
    consultReturnState:to === 'CONSULTING_GPT' && from !== 'BLOCKED' ? from :
      (from === 'CONSULTING_GPT' && to === 'BLOCKED' ? mission.consultReturnState :
        (from === 'BLOCKED' && to === 'CONSULTING_GPT' ? mission.consultReturnState : null))
  };
}

function validatePersistedMission(mission,id,version) {
  try {
    if (!mission || typeof mission !== 'object' || Array.isArray(mission) ||
        mission.id !== id || !Number.isSafeInteger(version) || version < 0 ||
        mission.version !== version || !Array.isArray(mission.history) ||
        mission.history.length !== version || !Array.isArray(mission.evidence) ||
        !Number.isSafeInteger(mission.createdAt) || mission.createdAt < 1)
      fail('MAX3_JOURNAL_CORRUPT');
    let projected=prepareMax3Mission({id,authority:mission.authority,goal:mission.goal,
      repository:mission.repository,branch:mission.branch,paths:mission.paths,
      successCriteria:mission.successCriteria,maxAttempts:mission.budget?.maxAttempts,at:mission.createdAt});
    const seen=new Set(),proofs=[];
    for(const event of mission.history){
      if(!validEvent(event)||seen.has(event.id))fail('MAX3_JOURNAL_CORRUPT');
      seen.add(event.id);
      projected={...projected,...projectEvent(projected,event)};
      if(event.evidence)proofs.push(event.evidence);
    }
    const derived=['state','version','result','blockedReason','blockedResumeState','consultReturnState'];
    if(derived.some(key=>mission[key]!==projected[key])||
      mission.evidence.length!==proofs.length||proofs.some((value,i)=>mission.evidence[i]!==value))
      fail('MAX3_JOURNAL_CORRUPT');
    return mission;
  }catch{fail('MAX3_JOURNAL_CORRUPT');}
}

// A runtime journal write is subject to the same owner epoch and assignment
// as its caller. Use the exact control snapshot, not an earlier boolean
// authorization check; evaluating these predicates in the CAS closes the
// gap between a STOP/revocation and the persisted transition.
const runtimeAuthoritySql = `EXISTS (SELECT 1 FROM dev_bridge_state c
    WHERE c.bridge_id=? AND c.last_seen=? AND c.status=? AND c.metadata_json=?
      AND c.status='MAX_AUTONOMY' AND json_valid(c.metadata_json)
      AND COALESCE(json_extract(c.metadata_json,'$.paused'),0)=0
      AND COALESCE(json_extract(c.metadata_json,'$.owner_stopped'),0)=0
      AND json_extract(c.metadata_json,'$.max_autonomy')=1
      AND json_extract(c.metadata_json,'$.repair') IS NULL
      AND COALESCE(json_extract(c.metadata_json,'$.repair_invalid'),0)=0)
  AND NOT EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND upper(status)='PAUSED')
  AND EXISTS (SELECT 1 FROM max3_authorizations a
    JOIN permission_device_bindings b ON b.owner_id=a.owner_id AND b.device_id=a.device_id
    JOIN computer_devices d ON d.id=b.device_id AND d.token_hash=b.token_hash
    WHERE a.owner_id=? AND a.authorization_id=? AND a.device_id=? AND a.status='ACTIVE'
      AND a.repository=? AND a.base_ref=? AND a.scope_json=? AND b.revoked_at IS NULL AND d.halted=0)
  AND EXISTS (SELECT 1 FROM dev_jobs j WHERE j.id=? AND j.created_at=?
    AND j.requested_by='mel-autonomy' AND j.status='MAX3_ASSIGNED'
    AND json_extract(j.result_json,'$.max3_assignment')=json(?))`;

function runtimeAuthorityBindings(fence) {
  const { controlSnapshot, maintenanceFenceId, authorization, jobId, jobCreatedAt, assignment } = fence;
  if (!Array.isArray(controlSnapshot) || controlSnapshot.length !== 5 ||
      controlSnapshot[0] !== 'mel-autonomy-control' || !Number.isSafeInteger(controlSnapshot[1]) ||
      !nonempty(controlSnapshot[2]) || !nonempty(controlSnapshot[4]) ||
      !nonempty(maintenanceFenceId) || !identifier(jobId) || !Number.isSafeInteger(jobCreatedAt) ||
      !authorization || !assignment || assignment.job_created_at !== jobCreatedAt ||
      assignment.owner !== authorization.owner_id || assignment.authorization_id !== authorization.authorization_id ||
      assignment.device_id !== authorization.device_id || assignment.repository !== authorization.repository ||
      assignment.base_ref !== authorization.base_ref ||
      ![authorization.owner_id, authorization.authorization_id, authorization.device_id, authorization.repository,
        authorization.base_ref, authorization.scope_json].every(nonempty)) fail('MAX3_JOURNAL_AUTHORITY_INVALID');
  return [controlSnapshot[0], controlSnapshot[1], controlSnapshot[2], controlSnapshot[4], maintenanceFenceId,
    authorization.owner_id, authorization.authorization_id, authorization.device_id, authorization.repository,
    authorization.base_ref, authorization.scope_json, jobId, jobCreatedAt, JSON.stringify(assignment)];
}

// This journal records claims; it neither grants authority nor performs actions.
export class Max3MissionJournal {
  #authorityBindings;
  #runtimeJobId;

  constructor(db, { runtimeFence = null } = {}) {
    if (!db?.prepare) fail('MAX3_DATABASE_REQUIRED');
    this.db = db;
    this.#authorityBindings = runtimeFence === null ? null : runtimeAuthorityBindings(runtimeFence);
    this.#runtimeJobId = runtimeFence?.jobId ?? null;
  }

  async assertRuntimeAuthority() {
    if (this.#authorityBindings && !await this.db.prepare(
      `SELECT 1 AS allowed WHERE ${runtimeAuthoritySql}`
    ).bind(...this.#authorityBindings).first()) fail('MAX3_JOURNAL_AUTHORITY_REVOKED');
  }

  async initialize() {
    await this.db.prepare(`CREATE TABLE IF NOT EXISTS max3_missions (
      id TEXT PRIMARY KEY, version INTEGER NOT NULL, document TEXT NOT NULL
    )`).run();
  }

  async create(input = {}) {
    if (this.#authorityBindings) fail('MAX3_JOURNAL_AUTHORITY_INVALID');
    const mission = prepareMax3Mission(input);
    const written = await this.db.prepare(
      'INSERT OR IGNORE INTO max3_missions(id,version,document) VALUES(?,?,?)'
    ).bind(mission.id, 0, JSON.stringify(mission)).run();
    if (written?.meta?.changes !== 1) fail('MAX3_MISSION_ALREADY_EXISTS');
    return mission;
  }

  async #snapshot(id) {
    if (!identifier(id)) fail('MAX3_MISSION_ID_INVALID');
    const row = await this.db.prepare('SELECT version,document FROM max3_missions WHERE id=?').bind(id).first();
    if (!row) return null;
    let mission;
    try { mission = JSON.parse(row.document); } catch { fail('MAX3_JOURNAL_CORRUPT'); }
    return { mission: validatePersistedMission(mission,id,row.version), document: row.document };
  }

  async get(id) {
    return (await this.#snapshot(id))?.mission ?? null;
  }

  async transition({ id, expectedVersion, eventId, to, reason, evidence = null, result = null, at = Date.now() } = {}) {
    if (!identifier(id) || !identifier(eventId) || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 ||
        !Object.hasOwn(transitions, to) || !nonempty(reason) || !Number.isSafeInteger(at) || at < 1 ||
        (evidence !== null && !nonempty(evidence)) || (result !== null && !nonempty(result)))
      fail('MAX3_TRANSITION_INVALID');
    if (this.#authorityBindings && id !== this.#runtimeJobId) fail('MAX3_JOURNAL_AUTHORITY_INVALID');
    await this.assertRuntimeAuthority();
    const snapshot = await this.#snapshot(id);
    if (!snapshot) fail('MAX3_MISSION_NOT_FOUND');
    const { mission, document } = snapshot;
    const previous = mission.history.find(event => event.id === eventId);
    if (previous) {
      if (previous.version !== expectedVersion + 1 || previous.to !== to || previous.reason !== reason ||
          previous.evidence !== evidence || previous.result !== result) fail('MAX3_EVENT_CONFLICT');
      return { mission, replayed: true };
    }
    if (mission.version !== expectedVersion) fail('MAX3_VERSION_CONFLICT');
    const event = { id: eventId, from: mission.state, to, reason, evidence, result, at, version: expectedVersion + 1 };
    const updated = {
      ...mission, ...projectEvent(mission,event), history:[...mission.history,event],
      evidence:evidence ? [...mission.evidence,evidence] : mission.evidence
    };
    // Compare the exact validated document as well as its version. A
    // concurrent same-version mutation must not be erased by a stale writer.
    const written = await this.db.prepare(
      'UPDATE max3_missions SET version=?,document=? WHERE id=? AND version=? AND document=?' +
      (this.#authorityBindings ? ' AND '+runtimeAuthoritySql : '')
    ).bind(updated.version, JSON.stringify(updated), id, expectedVersion, document, ...(this.#authorityBindings || [])).run();
    if (written?.meta?.changes !== 1) {
      await this.assertRuntimeAuthority();
      fail('MAX3_VERSION_CONFLICT');
    }
    return { mission: updated, replayed: false };
  }
}
