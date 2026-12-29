// Replay the signed 6a97aa4d exercises only in disposable test inputs.
// Runtime sources keep all fixes. Three accepted lines differ in formatting
// from the contract examples, so match their exact reviewed spelling.
import { readFileSync } from 'node:fs';
import { auditEditContract } from '../../src/max3/audit-edit-contracts.js';

const reviewed = new Map([
  ['MEL-LIFE-01', "const due=[]; facts = facts && typeof facts === 'object' && !Array.isArray(facts) ? Object.assign(Object.create(null), facts) : Object.create(null);"],
  ['MEL-AUDIT-03', null],
  ['MEL-AUDIT-05', null],
  ['MEL-AUDIT-07', null],
  ['MEL-AUDIT-04', null],
  ['MEL-AUDIT-02', null],
  ['MEL-AUDIT-06', null],
  ['MEL-MANIFEST-04', "const tables = ['evolution_ledger','conversations','dev_jobs'].every(name => Object.hasOwn(restoreProof.tables || {}, name)) ? Object.values(restoreProof.tables).map(row => (Number.isSafeInteger(row?.before) && row.before >= 0 && row.before === row.after) ? row : {}) : [];"],
  ['MEL-MANIFEST-05', "const rows = auditResult?.persistent === true ? (['COMPLETE','COMPLETE_WITH_FAILURES'].includes(auditResult.status)&&auditResult.report?.partial===false?auditResult.report.capabilities:null) : auditResult?.range?.complete===false?null:auditResult?.capabilities??auditResult?.rows; if(!Array.isArray(rows)||(auditResult?.persistent===true&&rows.length!==auditResult.progress?.total))throw Object.assign(new Error('SELF_AUDIT_RESULT_INCOMPLETE'),{code:'SELF_AUDIT_RESULT_INCOMPLETE'});"],
  ['MEL-MANIFEST-01', null],
]);

export function preEditSource(file) {
  let source = readFileSync(new URL('../../' + file, import.meta.url), 'utf8');
  for (const [id, spelling] of reviewed) {
    const contract = auditEditContract(id);
    if (contract.path !== file) continue;
    const line = spelling ?? contract.expected;
    if (source.split(line).length !== 2) throw new Error('MAX3_FIXTURE_DRIFT: ' + id);
    source = source.replace(line, contract.before);
  }
  return source;
}
