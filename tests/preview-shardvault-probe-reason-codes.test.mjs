import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
test('live probe reports only allowlisted reasons and exact HTTP status codes',()=>{
 const workflow=readFileSync('.github/workflows/deploy-candidate-preview.yml','utf8');
 const start=workflow.lastIndexOf("          import json",workflow.indexOf("SHARDVAULT_SAFE_COUNTS:"));
 const end=workflow.indexOf('\n          PY',workflow.indexOf("SHARDVAULT_SAFE_REASON_CODES:"));
 assert.ok(start>=0&&end>start);
 const code=workflow.slice(start,end).split('\n').map(line=>line.replace(/^ {10}/,'')).join('\n');
 const root=mkdtempSync(join(tmpdir(),'mel-probe-safe-'));
 try{
  writeFileSync(join(root,'shardvault-live-probe.json'),JSON.stringify({probe_attempted:4,probe_failed:4,rejected:[
   {id:'secret-id',reason:'WRITE_HTTP_403'},{reason:'READ_HTTP_429'},
   {reason:'PROBE_CONTENT_MISMATCH'},{reason:'WRITE_HTTP_403 https://secret.example/token'},
   {reason:'PST_RS_RAW_CONTENT_INVALID'},{reason:'PASTERS_WRITE_HTTP_429'},
   {reason:'REPRESENTATIVE_PASTERS_RETENTION_UNPROVEN'},
   {reason:'REPRESENTATIVE_PASTERS_READ_HTTP_503'},
   {reason:'PASTERS_PROBE_CLEANUP_403'},
   {reason:'PASTERS_RAW_CONTENT_INVALID https://secret.example/token'},
   {reason:'REPRESENTATIVE_PASTERS_READ_HTTP_503 token'},
   {reason:'PASTERS_READ_HTTP_999'}
  ]}));
  const result=spawnSync('python3',['-c',code],{cwd:root,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const line=result.stdout.split('\n').find(x=>x.startsWith('SHARDVAULT_SAFE_REASON_CODES:'));
  assert.ok(line,result.stdout);
  assert.deepEqual(JSON.parse(line.slice('SHARDVAULT_SAFE_REASON_CODES:'.length).trim()),{PROBE_CONTENT_MISMATCH:1,READ_HTTP_429:1,UNCLASSIFIED:4,WRITE_HTTP_403:1,PST_RS_RAW_CONTENT_INVALID:1,PASTERS_WRITE_HTTP_429:1,PASTERS_RETENTION_UNPROVEN:1,PASTERS_READ_HTTP_503:1,PASTERS_PROBE_CLEANUP_403:1});
  assert.doesNotMatch(result.stdout,/secret-id|secret.example|token/);
  assert.match(result.stdout,/"probe_attempted": 4/);
 }finally{rmSync(root,{recursive:true,force:true});}
});
