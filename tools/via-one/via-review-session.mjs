// Advisory exchange only. The worker never supplies an identity, policy, key or verdict.
// The independent operator can verify a separate status notice in its own application.
import { createHash, randomBytes, verify } from 'node:crypto';

const sha = data => createHash('sha256').update(data).digest('hex');
const digest = value => sha(JSON.stringify(value));
const lifetime = 15 * 60 * 1000;
const statuses = ['DEFERRED', 'DECLINED', 'REVOKED', 'REVIEW_ON_FILE'];

const topics = Object.freeze({
  VERIFY_HOST: 'Comparer séparément les octets de l’hôte et ses 33 ressources.',
  DEFENDER_SCOPE: 'Examiner les trois protections désactivées sur la seconde VM et les définitions communes.',
  WINDOWS_TRUST: 'Faire vérifier la validité Authenticode du moteur sur le poste destinataire.',
  SERVER_SCOPE: 'Limiter les conclusions aux chemins serveur et aux deux révisions testés.',
  NATIVE_ACCEPTANCE: 'Conserver la recette physique et les contrôles du fichier signé pour leur étape dédiée.',
  INDEPENDENT_REVIEW: 'Obtenir la décision séparée du réviseur habilité et vérifier le canal de révocation.',
});

function requireThat(ok, code = 'VIA_INVALID_MESSAGE') {
  if (!ok) throw new Error(code);
}

// A compact protocol with a single representation. Only enumerated values can leave the service.
function decode(line, fields) {
  requireThat(typeof line === 'string' && Buffer.byteLength(line) <= 2048);
  let value;
  try { value = JSON.parse(line); } catch { throw new Error('VIA_INVALID_MESSAGE'); }
  requireThat(value && typeof value === 'object' && !Array.isArray(value) &&
    JSON.stringify(value) === line && Object.keys(value).length === fields.length &&
    fields.every(k => Object.hasOwn(value, k)));
  return value;
}

function readWorker(line, task) {
  const x = decode(line, ['schema', 'case_id', 'facts_sha256', 'priorities']);
  requireThat(x.schema === 'via.gpt.observations.v1' && x.case_id === task.case_id &&
    x.facts_sha256 === task.facts_sha256, 'VIA_WORKER_SCOPE');
  requireThat(Array.isArray(x.priorities) && x.priorities.length >= 1 && x.priorities.length <= 3 &&
    new Set(x.priorities).size === x.priorities.length &&
    x.priorities.every(k => typeof k === 'string' && task.topics.includes(k)));
  return x.priorities;
}

// lookup() belongs to an independently administered host, never to the worker or the CLI.
// It returns null on absence/withdrawal, or the current public identity and validity bounds.
// REVIEW_ON_FILE only reports that the reviewer holds a record. Its content is not imported.
function checkNotice(line, challenge, lookup, now) {
  const n = decode(line, ['schema', 'challenge_sha256', 'reference', 'status', 'issued_ms', 'expires_ms', 'signature']);
  const { signature, ...body } = n;
  requireThat(n.schema === 'via.external.review-status.v1' && n.challenge_sha256 === digest(challenge) &&
    typeof n.reference === 'string' && /^[A-Z0-9][A-Z0-9.-]{0,62}$/.test(n.reference) &&
    statuses.includes(n.status) && typeof signature === 'string' && /^[a-f0-9]{128}$/.test(signature));
  const issuer = lookup();
  requireThat(issuer?.key?.type === 'public' && issuer.key.asymmetricKeyType === 'ed25519' &&
    issuer.scope === 'VIA_ONE_6013_REVIEW_STATUS' && issuer.revoked === false &&
    sha(issuer.key.export({ type: 'spki', format: 'der' })) === issuer.fingerprint &&
    issuer.fingerprint === challenge.issuer_sha256, 'VIA_AUTHORITY_UNAVAILABLE');
  requireThat([issuer.validFrom, issuer.validUntil, n.issued_ms, n.expires_ms].every(Number.isSafeInteger) &&
    issuer.validFrom <= n.issued_ms && n.issued_ms >= challenge.created_ms && n.issued_ms <= now &&
    n.expires_ms > now && n.expires_ms <= issuer.validUntil && n.expires_ms <= challenge.deadline_ms,
  'VIA_NOTICE_TIME');
  requireThat(verify(null, Buffer.from(JSON.stringify(body)), issuer.key, Buffer.from(signature, 'hex')),
    'VIA_NOTICE_SIGNATURE');
  return { reference: n.reference, status: n.status, observed_ms: now, valid_until_ms: n.expires_ms,
    notice_sha256: sha(line) };
}

// Single-use in-memory conversation. Every new process has a new random case and challenge.
// No per-host policy, signer, writable storage or network is consulted by the CLI.
export function beginReview(readFacts, lookup = () => null) {
  const facts = structuredClone(readFacts());
  const opened = Date.now();
  const task = {
    schema: 'via.gpt.task.v1', case_id: randomBytes(24).toString('hex'),
    facts_sha256: digest(facts), facts,
    topics: Object.keys(topics).filter(k => k !== 'VERIFY_HOST' || !facts.host_bytes_checked),
    instructions: 'Classer 1 à 3 points à instruire. Répondre en JSON compact uniquement. Aucune décision.',
    response_fields: ['schema=via.gpt.observations.v1', 'case_id', 'facts_sha256', 'priorities'],
  };
  let phase = 'WORKER';
  let challenge;
  function advance(expected) {
    requireThat(phase === expected, 'VIA_SESSION_CLOSED');
    phase = 'CLOSED'; // An invalid reply consumes this exchange too.
    requireThat(digest(readFacts()) === task.facts_sha256, 'VIA_EVIDENCE_CHANGED');
    const now = Date.now();
    requireThat(now >= opened && now < opened + lifetime, 'VIA_SESSION_EXPIRED');
    return now;
  }
  function report(priorities, external = null) {
    return {
      schema: 'via.documentary.report.v1', case_id: task.case_id, facts_sha256: task.facts_sha256,
      review_progress: external ? 'EXTERNAL_STATUS_VERIFIED' : priorities.length ? 'WORKER_RESPONSE_RECEIVED' : 'EVIDENCE_CHECKED',
      status: 'HOLD', authority_record: external, signing_authorized: false, release_authorized: false,
      activation_authorized: false, windows_stop: 'NOT_OBSERVED',
      facts: structuredClone(facts), worker_priorities: [...priorities],
      checks: task.topics.map(code => ({ code, action: topics[code] })),
    };
  }
  let ranked = [];
  let external = null;
  return Object.freeze({
    task: structuredClone(task),
    snapshot: () => report(ranked, structuredClone(external)),
    submitWorker(line) {
      const now = advance('WORKER');
      ranked = readWorker(line, task);
      const review = report(ranked);
      const issuer = lookup();
      if (!issuer || issuer.revoked !== false || !/^[0-9a-f]{64}$/.test(issuer.fingerprint) ||
        !(issuer.validFrom <= now && now < issuer.validUntil)) return { review, challenge: null };
      challenge = {
        schema: 'via.external.status-request.v1', challenge_id: randomBytes(24).toString('hex'),
        report_sha256: digest(review), issuer_sha256: issuer.fingerprint,
        created_ms: now, deadline_ms: opened + lifetime,
      };
      phase = 'AUTHORITY';
      return { review, challenge: structuredClone(challenge) };
    },
    submitNotice(line) {
      const now = advance('AUTHORITY');
      external = checkNotice(line, challenge, lookup, now);
      return report(ranked, structuredClone(external));
    },
  });
}

// For the separate operator's application. These two transports are fixed by the host,
// never deserialized from a request. Only the bounded task is passed to the worker.
// The reviewer receives the facts and ALL reservations, including those omitted by GPT.
export async function collectReview(readFacts, requestWorker, authority = null) {
  const session = beginReview(readFacts, () => authority?.currentIdentity() ?? null);
  const { review, challenge } = session.submitWorker(await requestWorker(session.task));
  if (!challenge) return review;
  const notice = await authority.requestStatus({ challenge, review });
  return session.submitNotice(notice);
}
