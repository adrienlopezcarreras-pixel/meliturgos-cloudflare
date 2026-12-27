// Read-only observation of an independently pinned reconciliation packet.
// A hash/shape match is NOT an authenticated Companion attestation or admission.
const MAX_BYTES = 16 * 1024;
const SHA = /^sha256:[0-9a-f]{64}$/;
const REVISION = '1f09ddcc1a0ea45751ae0dfe2af20d533168c46f';
const HOLDOUT = 'sha256:3b0e49c08c7c6879abe09f25123662aba5da80d040c57783f2e51159d632e492';
const GATES = [
  'activation_qualified','activated','benchmark_verified','gpu_qualified','independent_review_verified',
  'merged_runtime_benchmark_verified','ollama_compatibility_verified','physical_training_verified',
  'registry_admitted','reviewer_independence_attested','semantic_separation_verified',
];
const BINDINGS = [
  'expected_plan_sha256','snapshot_manifest_sha256','adapter_sha256','training_evidence_sha256',
  'trainer_sha256','benchmark_runner_sha256','benchmark_entry_sha256','dataset_sha256','eval_dataset_sha256',
  'merge_evidence_sha256','conversion_evidence_sha256','gguf_sha256','ollama_evidence_sha256',
  'ollama_sha256','manifest_sha256','holdout_sha256','paired_sha256','blind_sha256','scorecard_sha256','summary_sha256',
];
const GGUF_BINDINGS = [
  'baseline_evidence_sha256','baseline_gguf_sha256','gguf_paired_sha256',
  'gguf_blind_sha256','gguf_scorecard_sha256','gguf_summary_sha256',
  'baseline_pair_manifest_sha256','candidate_pair_manifest_sha256',
];
const COUNTS = [
  'cases','baseline_pass','baseline_fail','baseline_unscorable','candidate_pass','candidate_fail',
  'candidate_unscorable','unscorable_pairs','ties','improvements','regressions',
];
const exactKeys = (value, names) => !!value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === names.length && names.every(k => Object.hasOwn(value,k));
const isSha = value => typeof value === 'string' && value.length === 71 && SHA.test(value);
const count = value => Number.isInteger(value) && value >= 0 && value <= 48;

// Python producer R.encode uses recursively sorted keys, two-space indentation,
// newline and UTF-8. All accepted data is ASCII, bool or bounded integers.
// Comparing the entire encoding also rejects duplicate keys in JSON.
function canonical(value) {
  function sorted(v) {
    if (v !== null && typeof v === 'object') {
      return Object.fromEntries(Object.keys(v).sort().map(k => [k,sorted(v[k])]));
    }
    return v;
  }
  return JSON.stringify(sorted(value),null,2)+'\n';
}
function validCounts(c) {
  if (!exactKeys(c,COUNTS)) return false;
  if (!(COUNTS.every(k => count(c[k])) && c.cases===48 &&
    c.baseline_pass+c.baseline_fail+c.baseline_unscorable===48 &&
    c.candidate_pass+c.candidate_fail+c.candidate_unscorable===48 &&
    c.ties+c.improvements+c.regressions+c.unscorable_pairs===48 &&
    c.unscorable_pairs>=Math.max(c.baseline_unscorable,c.candidate_unscorable) &&
    c.unscorable_pairs<=c.baseline_unscorable+c.candidate_unscorable)) return false;
  // Require existence of a 3x3 contingency table, with explicit PASS/FAIL
  // transitions and the observed union of unscorable cases. Marginal sums
  // alone can admit impossible improvements/regressions.
  const both=c.baseline_unscorable+c.candidate_unscorable-c.unscorable_pairs;
  for(let pp=0;pp<=c.ties;pp++) {
    const ff=c.ties-pp;
    const pu=c.baseline_pass-pp-c.regressions,fu=c.baseline_fail-ff-c.improvements;
    const up=c.candidate_pass-pp-c.improvements,uf=c.candidate_fail-ff-c.regressions;
    if ([pu,fu,up,uf].every(n=>n>=0) &&
        pu+fu+both===c.candidate_unscorable && up+uf+both===c.baseline_unscorable) return true;
  }
  return false;
}
function validPacket(p) {
  const full=p?.schema==='mel.mimo-candidate-reconciliation/v2';
  const fields=full?[...BINDINGS,...GGUF_BINDINGS]:BINDINGS;
  if (!exactKeys(p,['schema','status','source_revision','bindings','nf4_review_counts','gguf_smoke_exact_ok',...GATES,
        ...(full?['gguf_review_counts']:[])]) ||
      (!full && p.schema !== 'mel.mimo-candidate-reconciliation/v1') ||
      p.status !== 'MIMO_CANDIDATE_CONSISTENT_UNATTESTED' ||
      p.source_revision !== REVISION || GATES.some(k => p[k] !== false) || typeof p.gguf_smoke_exact_ok !== 'boolean' ||
      !exactKeys(p.bindings,fields) || fields.some(k => !isSha(p.bindings[k])) ||
      p.bindings.holdout_sha256 !== HOLDOUT || !validCounts(p.nf4_review_counts)) return false;
  return !full || (p.bindings.baseline_gguf_sha256!==p.bindings.gguf_sha256 &&
    p.bindings.baseline_pair_manifest_sha256!==p.bindings.candidate_pair_manifest_sha256 &&
    p.bindings.gguf_paired_sha256!==p.bindings.paired_sha256 &&
    p.bindings.gguf_summary_sha256!==p.bindings.summary_sha256 &&
    validCounts(p.gguf_review_counts));
}
const gates = () => Object.fromEntries(GATES.map(k => [k,false]));
const refusal = status => ({status,...gates()});

export async function readMimoCandidateReceipt(env = {}) {
  const pin = env.MEL_MIMO_RECONCILIATION_SHA256;
  if (pin === undefined || pin === null || pin === '') return refusal('MIMO_RECEIPT_NOT_PINNED');
  if (!isSha(pin)) return refusal('MIMO_RECEIPT_PIN_INVALID');
  if (!env.MEDIA_BUCKET || typeof env.MEDIA_BUCKET.get !== 'function') return refusal('MIMO_RECEIPT_STORE_UNAVAILABLE');
  try {
    // No request-supplied path, pointer, write, external URL or registry mutation.
    const object=await env.MEDIA_BUCKET.get('lora/mimo/reconciled/'+pin.slice(7)+'.json');
    if (!object) return refusal('MIMO_RECEIPT_NOT_FOUND');
    if (!Number.isInteger(object.size) || object.size <= 0 || object.size > MAX_BYTES)
      return refusal('MIMO_RECEIPT_INVALID');
    const bytes=await object.arrayBuffer();
    if (!(bytes instanceof ArrayBuffer) || bytes.byteLength !== object.size)
      return refusal('MIMO_RECEIPT_INVALID');
    const digest='sha256:'+Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
      b=>b.toString(16).padStart(2,'0')).join('');
    if (digest !== pin) return refusal('MIMO_RECEIPT_DIGEST_MISMATCH');
    const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    const packet=JSON.parse(raw);
    if (!validPacket(packet) || canonical(packet)!==raw) return refusal('MIMO_RECEIPT_INVALID');
    // Do not forward the producer's internal bindings, raw text or gate claims.
    return {status:'MIMO_RECEIPT_BYTES_MATCH_UNATTESTED',receipt_sha256:digest,
      nf4_review_counts:{...packet.nf4_review_counts},gguf_smoke_exact_ok:packet.gguf_smoke_exact_ok,
      gguf_pair_reconciled:packet.schema==='mel.mimo-candidate-reconciliation/v2',
      ...(packet.schema==='mel.mimo-candidate-reconciliation/v2'?{gguf_review_counts:{...packet.gguf_review_counts}}:{}),
      ...gates()};
  } catch {
    // No sensitive storage errors, payload, configuration or local path.
    return refusal('MIMO_RECEIPT_UNAVAILABLE');
  }
}
