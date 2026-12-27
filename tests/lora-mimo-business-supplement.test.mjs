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
  assert.equal(rows.length,24);
  assert.equal(manifest.examples,rows.length);
  assert.equal(new Set(rows.map(r=>r.id)).size,rows.length);
  assert.equal(new Set(rows.map(r=>normalize(r.messages[0].content))).size,rows.length);
  assert.equal(new Set(rows.map(r=>r.messages[1].content)).size,rows.length);
  const domains=new Map(manifest.sources.map(s=>[s.id,s]));
  assert.equal(domains.size,4);
  for(const row of rows){
    const src=domains.get(row.domain);
    assert.ok(src);
    assert.match(src.git_blob,/^[a-f0-9]{40}$/);
    assert.match(src.revision,/^[a-f0-9]{40}$/);
    assert.equal(src.revision,manifest.source_snapshot);
    assert.equal(row.source,src.revision+':'+src.path);
    assert.deepEqual(row.messages.map(m=>m.role),['user','assistant']);
    assert.ok(row.messages.every(m=>m.content.trim().length>0 && m.content.length<2000));
  }
  assert.equal(manifest.original_corpus_unchanged,true);
});
