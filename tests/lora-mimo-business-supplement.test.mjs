import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const dir=new URL('../docs/lora-mimo-business/',import.meta.url);
const bytes=readFileSync(new URL('candidate-supplement.jsonl',dir));
const manifest=JSON.parse(readFileSync(new URL('candidate-supplement-manifest.json',dir)));
const rows=bytes.toString('utf8').trimEnd().split('\n').map(JSON.parse);
const normalize=s=>s.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu,' ').replace(/\d+/g,'<n>');

test('proposed business corpus is pinned, structurally unique and cannot claim training approval',()=>{
  assert.equal(manifest.status,'DRAFT_PENDING_INDEPENDENT_REVIEW');
  for(const key of ['license_review_passed','training_authorized','independent_review_passed'])assert.equal(manifest[key],false);
  assert.equal(manifest.dataset_sha256,'sha256:'+createHash('sha256').update(bytes).digest('hex'));
  assert.equal(rows.length,44);
  assert.equal(manifest.examples,rows.length);
  assert.equal(new Set(rows.map(r=>r.id)).size,rows.length);
  assert.equal(new Set(rows.map(r=>normalize(r.messages[0].content))).size,rows.length);
  assert.equal(new Set(rows.map(r=>r.messages[1].content)).size,rows.length);
  const domains=new Map(manifest.sources.map(s=>[s.id,s]));
  assert.equal(domains.size,10);
  const counts=Object.fromEntries([...domains.keys()].map(k=>[k,rows.filter(r=>r.domain===k).length]));
  assert.deepEqual(counts,{transport:7,mission:6,lab:5,teacher:4,oauth:4,"release-recovery":4,vault:3,interface:4,"local-only":3,core:4});
  assert.equal(manifest.comparison.train_examples,384);
  assert.equal(manifest.comparison.eval_examples,48);
  assert.equal(manifest.comparison.external_holdout_examples,48);
  for(const key of ["normalized_exact_overlap_train","normalized_exact_overlap_eval","normalized_exact_overlap_external_holdout"])assert.equal(manifest.comparison[key],0);
  for(const row of rows){
    const src=domains.get(row.domain);
    assert.ok(src);
    assert.match(src.git_blob,/^[a-f0-9]{40}$/);
    assert.match(src.revision,/^[a-f0-9]{40}$/);
    assert.equal(src.revision,src.id==='transport'?'f1cae6943986dcb490813ffc7f6775b9e3c225cc':manifest.source_snapshot);
    assert.equal(row.source,src.revision+':'+src.path);
    assert.deepEqual(row.messages.map(m=>m.role),['user','assistant']);
    assert.ok(row.messages.every(m=>m.content.trim().length>0 && m.content.length<2000));
  }
  assert.equal(manifest.original_corpus_unchanged,true);
});

test('independent feedback exclusions and safety clarifications stay enforced',()=>{
  const ids=new Map(rows.map(r=>[r.id,r]));
  assert.deepEqual(manifest.revision_review.excluded_ids,['mel-business-v1-02','mel-business-v1-11','mel-business-v1-33','mel-business-v1-42']);
  for(const id of manifest.revision_review.excluded_ids)assert.equal(ids.has(id),false);
  assert.equal(manifest.revision_review.status,'CORRECTED_PENDING_INDEPENDENT_RE_REVIEW');
  const answer=n=>ids.get('mel-business-v1-'+n).messages[1].content;
  for(const [id,patterns] of Object.entries({'01':[/clé partagée/,/non l'identité individuelle/,/STOP/],'04':[/Ed25519/,/RSA/,/180 s/,/atomiquement/,/plan/,/STOP/],'29':[/MAX2 retiré/],'41':[/booléen littéral true/,/preuve indépendante/,/Aucun fallback/],'46':[/n'établissent pas la vérité/,/non vérifié/]}))for(const pattern of patterns)assert.match(answer(id),pattern);
  assert.equal(manifest.sources.find(s=>s.id==='transport').git_blob,'adce870f36437560af9984cb52cd1d28701d5191');
});
