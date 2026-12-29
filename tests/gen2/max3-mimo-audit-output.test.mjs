import { preEditSource } from '../helpers/max3-pre-edit.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parse } from 'acorn';
import { auditEditContract, buildAuditPrompt, validAuditReplacement } from '../../src/max3/audit-edit-contracts.js';
import { admitContext } from '../../src/max3/context-budget.js';

// Exact prompt hashes and visible code output from the physical MiMo run.
// This is a regression fixture, not a physical qualification of dispatch.
const receipts = [
  {
    "id": "MEL-AUDIT-05",
    "context": "const time = value => {\n  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;\n  const text = String(value ?? '').trim();\n  const parsed = /^-?\\d+(?:\\.\\d+)?$/.test(text) ? Number(text) : Date.parse(text);\n  return Number.isFinite(parsed) ? parsed : 0;\n};",
    "answer_b64": "Y29uc3QgYmFja3VwID0gdGltZShsYXN0QmFja3VwQXQpIDw9IG5vdyA/IHRpbWUobGFzdEJhY2t1cEF0KSA6IDA7",
    "prompt_sha": "b5a9f8652a8acece148bd81baf085b260594ea6a66443bfbadaa5c00d8c7e10b"
  },
  {
    "id": "MEL-AUDIT-07",
    "context": "const validOutcomeFinding = row => typeof row?.code === 'string' && row.code.trim().length > 0\n  && !Object.hasOwn(Object.prototype, row.code);",
    "answer_b64": "Y29uc3QgYmxvY2tlZCA9IG5ldyBTZXQoZXNjYWxhdGVkLm1hcChyb3cgPT4gcm93LmNvZGUpKTsgZmluZGluZ3MgPSBBcnJheS5pc0FycmF5KGZpbmRpbmdzKSA/IGZpbmRpbmdzLmZpbHRlcih2YWxpZE91dGNvbWVGaW5kaW5nKSA6IFtdOw==",
    "prompt_sha": "f2bc6ef93fbe7178d05fb145d2d9c8ba074f708d9c9e080f429af2a8837946d7"
  },
  {
    "id": "MEL-AUDIT-04",
    "context": "const KEY = 'latest';",
    "answer_b64": "Y29uc3QgZXhpc3RpbmcgPSBhd2FpdCBkYi5wcmVwYXJlKCdTRUxFQ1Qgc291cmNlX3NoYSBGUk9NIG1lbF9hcmNoaXRlY3R1cmVfYXVkaXQgV0hFUkUgaWQgPSA/JykuYmluZChLRVkpLmZpcnN0KCk7",
    "prompt_sha": "f14da0a4e842ffdc9b2a228e7de763f76d44e63cf786a84bf22fd5d872eac5c4"
  }
];
for (const receipt of receipts) {
  test(receipt.id + ' retains the physically exercised prompt and strict AST admission', async () => {
    const contract = auditEditContract(receipt.id);
    const prompt = buildAuditPrompt(contract, receipt.context);
    assert.equal(createHash('sha256').update(prompt).digest('hex'), receipt.prompt_sha);
    const answer = Buffer.from(receipt.answer_b64, 'base64').toString('utf8');
    assert.equal(await validAuditReplacement(contract, answer), true);
    assert.equal(await validAuditReplacement(contract, receipt.context + '\n' + answer), false);
    assert.equal(await validAuditReplacement(contract, contract.before), false);
  });
}
test('orchestrated context footer is included in actual bytes, at the end, before admission', () => {
  const footer = auditEditContract('MEL-AUDIT-05').outputFooter;
  const admitted = admitContext({instruction:'Scoped', files:[{path:'a.js',content:'const a=1;'}], outputFooter:footer});
  assert.ok(admitted.content.endsWith(footer));
  assert.equal(Buffer.byteLength(admitted.content), admitted.total_bytes);
  assert.throws(() => admitContext({instruction:'Scoped', files:[], budgetBytes:1010, outputFooter:footer}), {code:'MAX3_CONTEXT_TOO_LARGE'});
});

// Device-reported outputs from the later real CPU diagnostics, not mission evidence.
const rejectedPhysicalOutputs = [
  {
    "id": "MEL-AUDIT-02",
    "reason": "stop",
    "response": "const WEEK_MS = 7 * 24 * 60 * 60 * 1000;\nif (!Number.isFinite(at) || !Number.isSafeInteger(at) || at <= 0) throw Object.assign(new Error('DEVELOPMENT_AUDIT_TIME_INVALID'), { code: 'DEVELOPMENT_AUDIT_TIME_INVALID' });"
  },
  {
    "id": "MEL-AUDIT-06",
    "reason": "length",
    "response": "function catalogCandidates(catalog, registered, requireZeroPrice) {\n  const excluded = new Set(registered);\n  const candidates = new Set();\n  if (catalog?.success === false || !Array.isArray(catalog?.result)) return [];\n  for (const row of catalog.result) {\n    const name = row?.name;\n    if (typeof name !== 'string' || !/^@cf\\/[\\w.-]+\\/[\\w.-]+$/.test(name) || isRetiredWorkersAIModel(name)) continue;\n    const props = row.properties === undefined ? [] : row.properties;\n    if (!Array.isArray(props) || props.some(p => typeof p?.property_id !== 'string' || /deprecat|removed|retired/i.test(p.property_id))\n      || row.deprecated || row.removed || row.disabled || row.active === false || /removed|deprecated|retired|disabled/i.test(row.status)) {\n      excluded.add(name);\n      continue;\n    }\n    const prices = props.filter(p => /^price$/i.test(p.property_id.trim()));\n    if ((requireZeroPrice && !prices.length) || !prices.every(p => {\n      const values = Array.isArray"
  },
  {
    "id": "MEL-LIFE-01",
    "reason": "stop",
    "response": "function dueLifeEvents(facts = {}) {\n  const known = new Set(EVENTS.map(row => row[0]));\n  const due = [];\n  for (const [fact, id] of FACT_EVENTS) {\n    const snake = fact.replace(/[A-Z]/g, character => '_' + character.toLowerCase());\n    if ((facts[fact] === true || facts[snake] === true) && !due.includes(id)) due.push(id);\n  }\n  for (const id of Array.isArray(facts.detected) ? facts.detected : []) {\n    const name = String(id || '').trim().toUpperCase();\n    if (known.has(name) && !due.includes(name)) due.push(name);\n  }\n  return Object.freeze(due);\n}\nconst due = [];"
  },
  {
    "id": "MEL-MANIFEST-04",
    "reason": "length",
    "response": "function riskyChangeBackupGate({ binding = null, restoreProof = null, sha = '', now = Date.now(), maxAgeMs = DEFAULT_RELEASE_BACKUP_MAX_AGE_MS } = {}) {\n  const block = code => ({ ok: false, promotion_allowed: false, code });\n  if (!binding?.ok || !binding.snapshot_id) return block('BACKUP_RECEIPT_REQUIRED');\n  if (sha && binding.deployed_sha !== sha) return block('BACKUP_RECEIPT_SHA_MISMATCH');\n  const createdAt = Date.parse(String(binding.snapshot_created_at || ''));\n  if (!Number.isFinite(createdAt) || !Number.isFinite(now) || createdAt > now || now - createdAt > maxAgeMs) return block('BACKUP_RECEIPT_STALE');\n  if (!restoreProof || restoreProof.ok !== true || restoreProof.isolated !== true) return block('ISOLATED_RESTORE_PROOF_REQUIRED');\n  if (restoreProof.production_written !== false) return block('RESTORE_WROTE_PRODUCTION');\n  const tables = Object.values(restoreProof.tables || {});\n  if (restoreProof.identical !== true || !tables.length || tables.some(row => row.same !== true || row.fingerprint_match !=="
  }
];

function exactContext(contract) {
  const source=preEditSource(contract.path);
  assert.equal(source.split(contract.before).length,2);
  const defs=parse(source,{ecmaVersion:'latest',sourceType:'module'}).body
    .map(node=>node.type==='ExportNamedDeclaration'?node.declaration:node)
    .filter(node=>node?.type==='VariableDeclaration'&&node.declarations.some(decl=>decl.id?.name===contract.contextSymbol)||
      node?.type==='FunctionDeclaration'&&node.id?.name===contract.contextSymbol);
  assert.equal(defs.length,1);
  return source.slice(defs[0].start,defs[0].end);
}
test('MEL-AUDIT-03 keeps the fourth successful physical prompt byte-for-byte',()=>{
  const contract=auditEditContract('MEL-AUDIT-03');
  assert.equal(createHash('sha256').update(buildAuditPrompt(contract,exactContext(contract))).digest('hex'),
    '8e6c2c6c99160702ae1ded04b07e17402bfb9d582becbdefcbfac4d0b33cd314');
});
for(const id of ['MEL-AUDIT-02','MEL-AUDIT-06','MEL-LIFE-01','MEL-MANIFEST-04','MEL-MANIFEST-05','MEL-MANIFEST-01']){
  test(id+' separately labels a bounded read-only context and the last exact target',async()=>{
    const contract=auditEditContract(id);
    const context=exactContext(contract);
    const prompt=buildAuditPrompt(contract,context);
    assert.ok(prompt.startsWith('Contexte source en lecture seule (ne pas recopier) :'));
    assert.equal(prompt.split(contract.before).length,2,'target occurs exactly once');
    assert.ok(prompt.indexOf(contract.regression)<prompt.indexOf(contract.before));
    assert.ok(prompt.indexOf(contract.before)<prompt.lastIndexOf(contract.instruction));
    assert.ok(prompt.endsWith(contract.outputFooter));
    assert.ok(Buffer.byteLength(prompt)<3500);
    if(context.includes(contract.before)) assert.match(prompt,/ligne cible omise/);
    if(id==='MEL-AUDIT-02') assert.match(prompt,/variable originale now, et non at/);
    assert.equal(await validAuditReplacement(contract,contract.expected),true);
    assert.equal(await validAuditReplacement(contract,contract.before),false);
    assert.equal(await validAuditReplacement(contract,context+'\n'+contract.expected),false);
    const receipt=rejectedPhysicalOutputs.find(row=>row.id===id);
    if(receipt) assert.equal(await validAuditReplacement(contract,receipt.response),false);
  });
}

for (const id of ['MEL-AUDIT-03','MEL-AUDIT-05','MEL-AUDIT-07','MEL-AUDIT-04','MEL-AUDIT-02',
    'MEL-AUDIT-06','MEL-LIFE-01','MEL-MANIFEST-04','MEL-MANIFEST-05','MEL-MANIFEST-01']) {
  test(id+' uses the same bounded prompt for Windows and LF checkouts', () => {
    const contract = auditEditContract(id);
    const lf = exactContext(contract).replace(/\r\n/g, '\n');
    const prompt = buildAuditPrompt(contract, lf);
    assert.equal(buildAuditPrompt(contract, lf.replace(/\n/g, '\r\n')), prompt);
    assert.ok(!prompt.includes(contract.expected), 'do not supply the answer');
    assert.ok(Buffer.byteLength(prompt) < 3500);
  });
}

// The Windows run rejected a second declaration, a values-first backup
// check, and a bare persistent identifier. Guard the instruction that
// addresses each failure while keeping the existing strict AST policy.
for (const [id, hint, invalid] of [
  ['MEL-LIFE-01', /facts = facts &&/, 'const due = []; const facts = Object.create(null);'],
  ['MEL-MANIFEST-04', /dev_jobs'\]\.every\(name =>/, 'const tables = Object.values(restoreProof.tables || {}).map(row => row);'],
  ['MEL-MANIFEST-05', /auditResult\?\.persistent === true/, 'const rows = persistent ? auditResult.report.capabilities : [];']
]) {
  test(id+' anchors the edit at the original variable and refuses the wrong expression',async()=>{
    const contract=auditEditContract(id);
    assert.match(contract.instruction,hint);
    assert.equal(await validAuditReplacement(contract,invalid),false);
  });
}

// Preserve qualified prompts across changes to the other tasks.
for (const [id,digest] of [
  ['MEL-AUDIT-02','7afc276718f6a8bc617c8cbb0d1cd455e8184a138c873755116d30508915ad18'],
  ['MEL-AUDIT-06','51717831b2fd5bfee946d04eeb7eb24fbc6da3d0a3ff3c2068459dcd11ec7b87'],
  ['MEL-MANIFEST-01','84da25b518479b0716ae45f91c1e568b67cdcfa17055593c5ff258deb3a78580'],
  ['MEL-MANIFEST-05','4a54de8c15628e439ff66c668c4345a071ef076777d098b137f60521f5098f89'],
  ['MEL-MANIFEST-04','dcbedb8df707ee56c6b7991569e54fdc25f8bc016fe090552c260f2ffcb8e1af']
]) {
  test(id+' preserves the previous pinned input',()=>{
    const contract=auditEditContract(id);
    assert.equal(createHash('sha256').update(buildAuditPrompt(contract,exactContext(contract))).digest('hex'),digest);
  });
}

test('MEL-MANIFEST-01 keeps the external status fallback inside the P4 branch', async()=>{
  const c=auditEditContract('MEL-MANIFEST-01');
  assert.match(c.instruction,/found\?\.external_acceptance\?\.status \|\| \(found \?/);
  const unsafe=c.expected.replace('found?.external_acceptance?.status || ', '');
  assert.notEqual(unsafe,c.expected);
  assert.equal(await validAuditReplacement(c,unsafe),false);
  assert.equal(await validAuditReplacement(c,c.before),false);
});
test('MEL-MANIFEST-05 requires an array of statuses and a compact throw', async()=>{
  const c=auditEditContract('MEL-MANIFEST-05');
  assert.match(c.instruction,/\['COMPLETE','COMPLETE_WITH_FAILURES'\]\.includes/);
  const invalid=c.expected.replace("['COMPLETE','COMPLETE_WITH_FAILURES']", "['COMPLETE','COMPLETE_WITH_FAILURES'");
  assert.notEqual(invalid,c.expected);
  for(const candidate of [invalid, c.expected.padEnd(501), c.expected.split(';')[0]])
    assert.equal(await validAuditReplacement(c,candidate),false);
});

test('MEL-LIFE-01 limits the replacement to a short reassignment of facts', async()=>{
  const c=auditEditContract('MEL-LIFE-01');
  assert.match(c.instruction,/160 caractères/);
  assert.ok(c.instruction.length < 340);
  assert.ok(c.expected.length <= 160);
  assert.equal(await validAuditReplacement(c,c.expected.replace('facts = facts', 'const facts = facts')),false);
});

// These are the normalized responses to 67200bd5, never executable input.
// A successful worker receipt by itself says nothing about the proposed edit.
const rejectedDecember29 = [
  {
    id: 'MEL-MANIFEST-01',
    answer: "const status = String((requirement.priority === 4 ? found?.external_acceptance?.status || (found ? found?.external_acceptance?.status : found?.status) : found?.status) || 'NOT_FOUND').trim().toUpperCase();",
    anchors: ["found?.external_acceptance?.status || (found ? ROADMAP_STATUSES.BLOCKED_HUMAN : 'NOT_FOUND')", 'une seule fois'],
  },
  {
    id: 'MEL-MANIFEST-05',
    answer: "const rows = auditResult?.persistent === true ? (['COMPLETE','COMPLETE_WITH_FAILURES'].includes(auditResult.status) && auditResult.report?.partial===false ? auditResult.report.capabilities : null) : (auditResult?.range?.complete===false ? null : auditResult?.capabilities??auditResult?.rows); if(typeof rows!=='object'||Array.isArray(rows)?false:Array.isArray(rows)&&rows.length!==auditResult.progress?.total)throw Object.assign(new Error('SELF_AUDIT_RESULT_INCOMPLETE'),{code:'SELF_AUDIT_RESULT_INCOMPLETE'}); if(!Array.isArray(rows)||rows.length!==auditResult.progress?.total)throw Object.assign(new Error('SELF_AUDIT_RESULT_INCOMPLETE'),{code:'SELF_AUDIT_RESULT_INCOMPLETE'});",
    anchors: ['un seul if', '!Array.isArray(rows)', 'rows.length!==auditResult.progress?.total', 'un seul throw'],
  },
  {
    id: 'MEL-LIFE-01',
    answer: "const due = [];\nconst facts = facts && typeof facts === 'object' && !Array.isArray(facts) ? Object.assign(Object.create(null), Object.fromEntries(Object.entries(facts).filter(([k, v]) => typeof v !== 'symbol' && v !== undefined))) : {};",
    anchors: ['; facts = facts &&', 'paramètre existant', 'sans filtrer', 'Object.create(null)'],
  },
];
for (const {id, answer, anchors} of rejectedDecember29) {
  test(id + ' rejects the observed answer and constrains the next local prompt', async () => {
    const contract = auditEditContract(id);
    const prompt = buildAuditPrompt(contract, exactContext(contract));
    assert.equal(await validAuditReplacement(contract, answer), false);
    assert.equal(await validAuditReplacement(contract, contract.expected), true);
    for (const fragment of anchors) assert.ok(contract.instruction.includes(fragment), fragment);
    assert.ok(!prompt.includes(answer));
    assert.ok(!prompt.replace(/\s/g, '').includes(contract.expected.replace(/\s/g, '')));
  });
}

test('MEL-MANIFEST-05 rejects an unguarded length check even below the output limit', async () => {
  const c = auditEditContract('MEL-MANIFEST-05');
  const unsafe = c.expected.replace('auditResult?.persistent===true&&rows.length', 'rows.length');
  assert.notEqual(unsafe, c.expected);
  assert.ok(unsafe.length < 500);
  assert.equal(await validAuditReplacement(c, unsafe), false);
});

// Physical output from 1bcbe5dd. The isolated fragment parses, but the
// declaration would redeclare an existing parameter in the same function.
test('MEL-LIFE-01 requires a single-line assignment and refuses the captured redeclaration', async () => {
  const c = auditEditContract('MEL-LIFE-01');
  const actual = "const due = [];\nconst facts = facts && typeof facts === 'object' && !Array.isArray(facts) ? Object.assign(Object.create(null), facts) : Object.create(null);";
  assert.equal(createHash('sha256').update(actual).digest('hex'),
    '52f7fdf670d2a191c75f3c8e9eb3f528f1331ffb7f99b547e084db6ae9c5e256');
  const context = exactContext(c);
  const parseWith = line => parse(context.replace(c.before, line), {ecmaVersion:'latest',sourceType:'module'});
  for (const bad of [actual, actual.replace('\n',' '), actual.replace('const facts', 'let facts')]) {
    assert.equal(await validAuditReplacement(c,bad), false);
    assert.throws(() => parseWith(bad), SyntaxError);
  }
  assert.doesNotThrow(() => parseWith(c.expected));
  const prompt = buildAuditPrompt(c,context);
  assert.match(prompt, /const due=\[\]; facts = facts &&/);
  assert.match(c.instruction, /sans retour à la ligne/);
  assert.match(c.instruction, /un seul `const`/);
  assert.ok(!prompt.includes(actual));
});
