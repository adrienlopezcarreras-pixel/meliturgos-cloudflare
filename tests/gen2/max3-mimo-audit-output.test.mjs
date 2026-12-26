import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
