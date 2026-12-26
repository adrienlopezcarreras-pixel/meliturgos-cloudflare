// Disposable fixture: real loopback HTTP, actual worker, in-memory SQL, no production credentials.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import worker from '../../src/max3/lab-pairing.js';
import {sqliteD1} from '../helpers/sqlite-d1.mjs';

const db=sqliteD1();
const recovery=process.argv[3]==='recover';
const hosted=process.env.GITHUB_ACTIONS==='true'&&process.env.RUNNER_ENVIRONMENT==='github-hosted'&&process.env.RUNNER_OS==='Windows';
if(process.env.MAX3_LAB_REQUIRE_CROSS_ACCOUNT==='1') assert.ok(hosted&&!recovery,'required disposable Windows account fixture unavailable');
const sourceSha='22'.repeat(20), pairingId='11'.repeat(16), deviceId='max3-lab-fixture';
const expires=Date.now()+240_000, secret='ab'.repeat(32);
const labId='fe'.repeat(32);
await db.prepare('CREATE TABLE max3_lab_database_identity(singleton INTEGER PRIMARY KEY CHECK(singleton=1),lab_id TEXT NOT NULL,scope TEXT NOT NULL,source_sha TEXT NOT NULL)').run();
await db.prepare('INSERT INTO max3_lab_database_identity VALUES(1,?,?,?)').bind(labId,'MAX3_LAB_PAIRING_ONLY',sourceSha).run();
const env={LAB_DB:db,MAX3_LAB_DB_ID:labId,MAX3_LAB_PAIRING_ENABLED:'true',MAX3_LAB_PAIRING_ID:pairingId,
  MAX3_LAB_PAIRING_DEVICE_ID:deviceId,MAX3_LAB_PAIRING_SOURCE_SHA:sourceSha,
  MAX3_LAB_PAIRING_EXPIRES_AT:String(expires),MAX3_LAB_PAIRING_SECRET:secret};
const requests=[];
let requestError, firstStatus, firstChallenge;
const server=createServer(async (req,res)=>{
  try {
    assert.equal(req.method,'POST');
    assert.equal(req.headers.host,'127.0.0.1:17693');
    assert.equal(req.headers.authorization,undefined);
    assert.equal(req.headers.cookie,undefined);
    const chunks=[]; let size=0;
    for await(const chunk of req) {
      size+=chunk.length;
      assert.ok(size<=2048);
      chunks.push(chunk);
    }
    const body=Buffer.concat(chunks).toString('utf8');
    assert.ok(!body.includes(secret));
    requests.push(req.url);
    const isStatus=req.url==='/api/max3/lab/status';
    const {MAX3_LAB_PAIRING_SECRET,MAX3_LAB_PAIRING_EXPIRES_AT,...withoutPairingSecret}=env;
    const response=await worker.fetch(new Request('http://127.0.0.1:17693'+req.url,{
      method:'POST',headers:{'content-type':req.headers['content-type']},body,
    }),isStatus?{...withoutPairingSecret,MAX3_LAB_PAIRING_ENABLED:'false',MAX3_LAB_STATUS_ENABLED:'true'}:env);
    if(isStatus) {
      assert.equal(response.status,200);
      const input=JSON.parse(body), result=await response.json();
      const key=await db.prepare('SELECT credential FROM max3_lab_status_keys').first();
      assert.ok(!body.includes(key.credential));
      assert.ok(!JSON.stringify(result).includes(key.credential));
      assert.equal(result.activation_allowed,false);
      if(!firstStatus) {
        firstStatus=result;firstChallenge=input.challenge;
        res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(result));
      } else {
        assert.notEqual(input.challenge,firstChallenge);
        // Replay a previously valid response to a new challenge.
        res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(firstStatus));
      }
      return;
    }
    if(recovery && req.url.endsWith('/confirm')) {
      // The worker has committed; simulate loss of the success response.
      // No new confirmation must be sent by the client.
      assert.equal(response.status,200);
      await response.text();
      res.writeHead(503,{'content-type':'application/json'});
      res.end('{"ok":false}');
      return;
    }
    res.writeHead(response.status,Object.fromEntries(response.headers));
    res.end(await response.text());
  } catch(error) {
    requestError=error;
    res.writeHead(500);
    res.end();
  }
});
let child;
try {
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(17693,'127.0.0.1',resolve);
  });
  const result=await new Promise((resolve,reject)=>{
    child=spawn(process.argv[2]||'powershell.exe',['-NoProfile','-NonInteractive','-File',
      fileURLToPath(new URL('./companion-lab-pairing-smoke.ps1',import.meta.url))],
      {env:{...process.env,MAX3_LAB_FIXTURE_EXPIRES_AT:String(expires),MAX3_LAB_FIXTURE_RECOVER:recovery?'1':'0'},windowsHide:true});
    let stdout='',stderr='';
    const timer=setTimeout(()=>{child.kill();reject(new Error('MAX3_LAB_WINDOWS_FIXTURE_TIMEOUT'));},120_000);
    child.once('error',error=>{clearTimeout(timer);reject(error);});
    child.stdout.on('data',data=>{stdout+=data.toString();if(stdout.length>16384)child.kill();});
    child.stderr.on('data',data=>{stderr+=data.toString();if(stderr.length>16384)child.kill();});
    child.once('close',code=>{clearTimeout(timer);resolve({code,stdout,stderr});});
  });
  if(requestError) throw requestError;
  assert.equal(result.code,0,'Windows pairing fixture failed: '+result.stderr.slice(0,2000));
  assert.match(result.stdout,/^MAX3_LAB_PAIRING_FIXTURE_OK\s*$/m);
  assert.match(result.stdout,/^MAX3_LAB_HISTORICAL_DPAPI_VALIDATION_OK\s*$/m);
  assert.match(result.stdout,/^MAX3_LAB_CREDENTIAL_STORE_NTFS_DPAPI_OK\s*$/m);
  assert.match(result.stdout,/^MAX3_LAB_STATUS_DPAPI_HTTP_OK\s*$/m);
  if(hosted&&!recovery){
    assert.match(result.stdout,/^MAX3_LAB_CROSS_ACCOUNT_WINDOWS_ACL_DPAPI_OK\s*$/m);
    console.log('MAX3_LAB_CROSS_ACCOUNT_WINDOWS_ACL_DPAPI_OK');
  }else assert.match(result.stdout,/^MAX3_LAB_CROSS_ACCOUNT_SKIPPED_NONHOSTED_OR_RECOVERY\s*$/m);
  const localHash=result.stdout.match(/^MAX3_LAB_PAIRING_TOKEN_HASH=([a-f0-9]{64})\s*$/m)?.[1];
  assert.ok(localHash,'DPAPI token hash missing');
  assert.deepEqual(requests,['/api/max3/lab/pairing/proof','/api/max3/lab/pairing/confirm',
    ...(recovery?['/api/max3/lab/pairing/reconcile']:[]),'/api/max3/lab/status','/api/max3/lab/status']);
  const row=await db.prepare('SELECT * FROM computer_devices').first();
  assert.equal(row.id,deviceId);
  assert.equal(row.token_hash,localHash);
  assert.equal(row.halted,1);
  assert.equal(row.last_seen_at,0);
  assert.deepEqual(JSON.parse(row.capabilities),[]);
  assert.deepEqual(JSON.parse(row.allowed_apps),[]);
  const metadata=JSON.parse(row.metadata);
  assert.equal(metadata.remote_access_enabled,false);
  assert.equal(metadata.local_compute_enabled,false);
  assert.deepEqual(metadata.allowed_paths,[]);
  const receipt=await db.prepare('SELECT * FROM max3_lab_pairing_receipts').first();
  assert.equal(receipt.token_hash,localHash);
  assert.equal(receipt.source_sha,sourceSha);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM max3_lab_pairing_receipts').first()).n,1);
  console.log('MAX3_LAB_STATUS_DPAPI_HTTP_OK');
  console.log(recovery?'MAX3_LAB_PAIRING_WINDOWS_RECONCILIATION_OK':'MAX3_LAB_PAIRING_WINDOWS_HTTP_DPAPI_OK');
} finally {
  if(child && child.exitCode===null) child.kill();
  if(server.listening) {
    const closed=new Promise(resolve=>server.close(resolve));
    server.closeAllConnections();
    await closed;
  }
  db.close();
}
