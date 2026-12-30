import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { isReservedLabComputerId } from '../src/max3/lab-device-identity.js';

// This is a fail-closed source contract, not an end-to-end Worker deployment test.
const source = readFileSync(new URL('../src/devices/computer-companion-api.js', import.meta.url), 'utf8');
const handler = source.slice(source.indexOf('export async function maybeHandleComputerApi('));

function evaluableSourceBetween(start, end) {
  return source.slice(start, end).replace(
    'export async function proposeSignedCompanionActionForVerifiedOwner',
    'async function proposeSignedCompanionActionForVerifiedOwner',
  );
}

test('proposal capability route is handled only after device authentication', () => {
  const auth = handler.indexOf('const a=await authDevice(request,env);if(!a.ok)return a.response;');
  const capabilities = handler.indexOf('url.pathname===COMPUTER_ROUTES.proposalCapabilities');
  assert.ok(auth >= 0 && capabilities > auth, 'device bearer must be verified first');
});

test('capability preflight requires explicit flag, derived signing key, active device and local consent', () => {
  const start = handler.indexOf('url.pathname===COMPUTER_ROUTES.proposalCapabilities');
  assert.ok(start >= 0);
  const body = handler.slice(start, handler.indexOf('if(url.pathname===COMPUTER_ROUTES.controlState', start));
  assert.match(body, /COMPANION_SIGNED_PROPOSALS_ENABLED==="true"/);
  assert.match(body, /proposalDeviceKey\(env,a\.device\.id\)/);
  assert.match(body, /deviceKeyReady/);
  assert.match(body, /!a.device.halted/);
  assert.match(body, /remote_access_enabled===true/);
  assert.match(body, /proposals_enabled:enabled/);
  assert.match(body, /COMPANION_SIGNED_PROPOSAL_PROTOCOL_NOT_DEPLOYED/);
  assert.match(body, /COMPANION_SIGNED_PROPOSAL_PROTOCOL_READY/);
  for (const route of ['/key', '/next', '/control-state', '/receipt']) {
    assert.ok(body.includes('/api/computer/v1/proposals' + route));
  }
});

test('device key provisioning is authenticated and fails closed', () => {
  const auth = handler.indexOf('const a=await authDevice(request,env);if(!a.ok)return a.response;');
  const route = handler.indexOf('url.pathname===COMPUTER_ROUTES.proposalKey');
  assert.ok(route > auth);
  const start = source.indexOf('async function proposalHmacMasterBytes(');
  const end = source.indexOf('export async function maybeHandleComputerApi(', start);
  assert.ok(start >= 0 && end > start);
  const body = source.slice(start,end);
  assert.match(body, /a\.device\.halted/);
  assert.match(body, /proposalDeviceKey\(env,a\.device\.id\)/);
  assert.match(body, /COMPANION_PROPOSAL_SIGNING_NOT_CONFIGURED/);
  assert.match(body, /token_hash FROM computer_devices/);
  assert.match(body, /crypto\.subtle\.sign\("HMAC"/);
  assert.match(body, /key_scope:"single_device"/);
  assert.match(body, /COMPANION_PROPOSAL_SIGNING_NOT_CONFIGURED/);
});

test('device HMAC key is stable per device and refuses STOP or missing key material', async () => {
  const start = source.indexOf('async function proposalHmacMasterBytes(');
  const end = source.indexOf('export async function maybeHandleComputerApi(', start);
  assert.ok(start >= 0 && end > start);
  const functionSource = evaluableSourceBetween(start, end);
  const json = (value, status=200) => ({status, value});
  const tokenHash = 'a'.repeat(64);
  const env = {
    COMPANION_PROPOSAL_HMAC_SECRET: 'test-secret-that-is-long-enough-for-hmac-derivation',
    DB: {prepare: () => ({bind: () => ({first: async () => ({token_hash:tokenHash})})})},
  };
  const derive = new Function('crypto','json','isReservedLabComputerId',functionSource+';return signedProposalDeviceKey;')(webcrypto,json,isReservedLabComputerId);
  const first = await derive(null,env,{device:{id:'device-1',halted:false}});
  const repeat = await derive(null,env,{device:{id:'device-1',halted:false}});
  const second = await derive(null,env,{device:{id:'device-2',halted:false}});
  assert.equal(first.status,200);
  assert.equal(first.value.schema,'vi.companion.device-key.v1');
  assert.match(first.value.key,/^[0-9a-f]{64}$/);
  assert.equal(first.value.key,repeat.value.key);
  assert.notEqual(first.value.key,second.value.key);
  const forbidden={...env,DB:{prepare:()=>assert.fail('lab key derivation must not access the ordinary registry')}};
  assert.equal((await derive(null,forbidden,{device:{id:'MAX3-LAB-01',halted:false}})).status,503);
  assert.equal((await derive(null,env,{device:{id:'device-1',halted:true}})).status,409);
  assert.equal((await derive(null,{...env,COMPANION_PROPOSAL_HMAC_SECRET:undefined,MEL_BACKUP_ENCRYPTION_KEY_B64:undefined},{device:{id:'device-1',halted:false}})).status,503);
});

test('proposal polling and receipt endpoints cannot authorize unimplemented remote input', () => {
  const auth = handler.indexOf('const a=await authDevice(request,env);if(!a.ok)return a.response;');
  for (const route of ['proposalNext','proposalControlState','proposalReceipt']) {
    assert.ok(handler.indexOf('url.pathname===COMPUTER_ROUTES.'+route) > auth);
  }
  assert.match(source, /status:204/);
  assert.match(source, /permitted:false,code:"OWNER_HALT_OR_DISABLED"/);
  assert.match(handler, /deviceProposalReceipt\(request,env,a\)/);
  assert.match(source, /status:204,headers:\{"cache-control":"no-store"\}/);
});

test('key derivation matches WebCrypto HMAC reference with LF domain separation', async () => {
  const start = source.indexOf('async function proposalHmacMasterBytes(');
  const end = source.indexOf('export async function maybeHandleComputerApi(', start);
  const json = (value, status=200) => ({status, value});
  const derive = new Function('crypto','json','isReservedLabComputerId',evaluableSourceBetween(start,end)+';return signedProposalDeviceKey;')(webcrypto,json,isReservedLabComputerId);
  const secret='this-is-a-long-random-looking-test-secret-123456789';
  const tokenHash='b'.repeat(64);
  const device='windows-session-1';
  const env={COMPANION_PROPOSAL_HMAC_SECRET:secret,DB:{prepare:()=>({bind:()=>({first:async()=>({token_hash:tokenHash})})})}};
  const result=await derive(null,env,{device:{id:device,halted:false}});
  const key=await webcrypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const signed=await webcrypto.subtle.sign('HMAC',key,new TextEncoder().encode('vi.companion.device-key.v1\n'+device+'\n'+tokenHash));
  assert.equal(result.value.key,Buffer.from(signed).toString('hex'));
});

test('proposal submission requires owner authentication and explicit server opt-in', () => {
 const auth = source.slice(source.indexOf('async function ownerSubmitProposal('),source.indexOf('async function deviceNextProposal('));
 assert.match(auth,/requireAuth\(request,env\)/);
 assert.match(auth,/COMPANION_SIGNED_PROPOSALS_ENABLED/);
 assert.match(auth,/COMPANION_DEVICE_NOT_READY/);
 assert.match(auth,/remote_access_enabled/);
 assert.match(auth,/PENDING/);
 assert.match(auth,/windows\.input\.click/);
 assert.match(auth,/windows\.input\.key/);
 assert.doesNotMatch(auth,/pointer\.click/);
});
test('proposal claim is atomic and state requires claimed, unexpired and owner-enabled', () => {
 const claim=source.slice(source.indexOf('async function deviceNextProposal('),source.indexOf('async function deviceProposalState('));
 assert.match(claim,/status='PENDING'/);
 assert.match(claim,/SET status='CLAIMED'/);
 assert.match(claim,/changes\)!==1/);
 assert.match(claim,/proposalSign\(/);
 const state=source.slice(source.indexOf('async function deviceProposalState('),source.indexOf('export async function maybeHandleComputerApi('));
 assert.match(state,/row\?\.status==="CLAIMED"/);
 assert.match(state,/expires_at/);
 assert.match(state,/remote_access_enabled/);
});

test('proposal signing and provisioning derive the same key', async () => {
 const json=(value,status=200)=>({value,status});
 const derive=new Function('crypto','json','isReservedLabComputerId',source.slice(source.indexOf('async function proposalHmacMasterBytes('),source.indexOf('async function proposalSign('))+';return signedProposalDeviceKey;')(webcrypto,json,isReservedLabComputerId);
 const getKey=new Function('crypto','isReservedLabComputerId',source.slice(source.indexOf('async function proposalHmacMasterBytes('),source.indexOf('async function proposalSign('))+';return proposalDeviceKey;')(webcrypto,isReservedLabComputerId);
 const token_hash='c'.repeat(64), id='pc-123';
 const env={COMPANION_PROPOSAL_HMAC_SECRET:'this-is-a-long-and-secret-test-only-value',DB:{prepare:()=>({bind:()=>({first:async()=>({token_hash})})})}};
 const provisioned=await derive(null,env,{device:{id,halted:false}});
 const signed=await getKey(env,id);
 assert.equal(provisioned.value.key,Buffer.from(signed).toString('hex'));
});

test('owner STOP and revoke invalidate pending and already claimed signed proposals', () => {
 const stop=source.slice(source.indexOf('async function ownerHalt('),source.indexOf('const PC_CONTROL_ACTIONS='));
 assert.match(stop,/revokeOpenCompanionProposals\(env,id\)/);
 assert.match(source,/status IN \('PENDING','CLAIMED','AUTHORIZED_ONCE'\)/);
 const revoke=source.slice(source.indexOf('async function ownerRevoke('),source.indexOf('async function asset('));
 assert.match(revoke,/DELETE FROM computer_signed_proposals WHERE device_id=\?/);
});

test('atomic claim and execution revalidation read persisted owner STOP state and fresh presence', () => {
 const claim=source.slice(source.indexOf('async function deviceNextProposal('),source.indexOf('async function deviceProposalState('));
 assert.ok(claim.includes("EXISTS (SELECT 1 FROM computer_devices WHERE id=? AND halted=0 AND json_extract(metadata,'$.remote_access_enabled')=1 AND json_extract(metadata,'$.windows_session_id')>0 AND json_extract(metadata,'$.windows_interactive')=1 AND last_seen_at>? AND last_seen_at<=?)"));
 const state=source.slice(source.indexOf('async function deviceProposalState('),source.indexOf('export async function maybeHandleComputerApi('));
 assert.ok(state.includes("SELECT halted,metadata,last_seen_at FROM computer_devices"));
 assert.ok(state.includes('Number(current?.halted)===0'));
 assert.ok(state.includes('settings.remote_access_enabled===true'));
 assert.ok(state.includes("EXISTS (SELECT 1 FROM computer_devices WHERE id=? AND halted=0 AND json_extract(metadata,'$.remote_access_enabled')=1 AND json_extract(metadata,'$.windows_session_id')>0 AND json_extract(metadata,'$.windows_interactive')=1 AND last_seen_at>? AND last_seen_at<=MAX(?,COALESCE(CAST(unixepoch('subsec')*1000 AS INTEGER),0)))"));
});

test('pre-input authorization is consumed exactly once', () => {
 const state=source.slice(source.indexOf('async function deviceProposalState('),source.indexOf('export async function maybeHandleComputerApi('));
 assert.match(state,/SET status='AUTHORIZED_ONCE'/);
 assert.match(state,/status='CLAIMED'/);
 assert.match(state,/Number\(used\?\.meta\?\.changes\)===1/);
 assert.match(state,/PROPOSAL_ALREADY_CONSUMED/);
});

test('native signed receipt v1 is verified before one-time acknowledgement', () => {
 const receipt=source.slice(source.indexOf('async function deviceProposalReceipt('),source.indexOf('async function deviceProposalState('));
 for (const expected of [
  'vi.companion.receipt.v1',
  'crypto.subtle.verify',
  'COMPANION_RECEIPT_BAD_SIGNATURE',
  'const prior=b.status==="completed"||b.status==="unverified"||b.status==="failed"',
  '?["AUTHORIZED_ONCE"]:["CLAIMED","AUTHORIZED_ONCE"]',
  'COMPANION_RECEIPT_REJECTED_OR_REPLAYED',
  'status:"acknowledged",request_id:b.request_id,executed:b.executed',
  '},202)'
 ]) assert.ok(receipt.includes(expected), 'receipt contract missing: '+expected);
});

test('execution receipts require one-use post-confirmation authorization', () => {
 const receipt=source.slice(source.indexOf('async function deviceProposalReceipt('),source.indexOf('async function deviceProposalState('));
 assert.ok(receipt.includes('const prior=b.status==="completed"||b.status==="unverified"||b.status==="failed"'));
 assert.ok(receipt.includes('?["AUTHORIZED_ONCE"]:["CLAIMED","AUTHORIZED_ONCE"]'));
 assert.ok(receipt.includes('...prior,a.device.id'));
});

test('signed receipt behavior rejects forgery and conflicting outcomes, acknowledges retries', async () => {
 const body=source.slice(source.indexOf('async function deviceProposalReceipt('),source.indexOf('async function deviceProposalState('));
 assert.ok(body.startsWith('async function deviceProposalReceipt('));
 const keyBytes=new Uint8Array(32).fill(17);
 const key=await webcrypto.subtle.importKey('raw',keyBytes,{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const now=Math.floor(Date.now()/1000);
 const nonce='d'.repeat(32);
 const canonical={computer_id:'pc-test',executed:false,execution_verified:false,issued_at:now,
   request_id:nonce,schema:'vi.companion.receipt.v1',status:'unverified'};
 const sign=async value=>Buffer.from(await webcrypto.subtle.sign('HMAC',key,new TextEncoder().encode(JSON.stringify(value)))).toString('hex');
 const receipt={...canonical,signature:await sign(canonical)};
 let current='AUTHORIZED_ONCE';
 const env={COMPANION_SIGNED_PROPOSALS_ENABLED:'true',DB:{
   prepare(sql){return {bind(...args){return {
   async first(){
     if(!sql.includes("SELECT status FROM computer_signed_proposals"))throw Error("unexpected read");
     return {status:current};
   },
   async run(){
     if(!sql.includes('UPDATE computer_signed_proposals'))throw Error('unexpected query');
     const expected=args.slice(3,-1);
     if(!expected.includes(current))return {meta:{changes:0}};
     current=args[0];
     return {meta:{changes:1}};
   }}}}}
 }};
 const json=(value,status=200)=>({value,status});
 const freshStart=source.indexOf('function hasFreshComputerDeviceHeartbeat(');
 const freshEnd=source.indexOf('function normalizeCommand(',freshStart);
 assert.ok(freshStart>=0&&freshEnd>freshStart);
 const freshness=new Function(source.slice(freshStart,freshEnd)+';return hasFreshComputerDeviceHeartbeat;')();
 const interactive = device => Number(device?.metadata?.windows_session_id) > 0 && device?.metadata?.windows_interactive === true;
 const handler=new Function('crypto','json','proposalDeviceKey','proposalTables','hasFreshComputerDeviceHeartbeat','hasInteractiveWindowsSession',
   body+';return deviceProposalReceipt;')(webcrypto,json,async()=>keyBytes,async()=>{},freshness,interactive);
 const auth={device:{id:'pc-test',halted:false,last_seen_at:Date.now(),metadata:{remote_access_enabled:true,windows_session_id:1,windows_interactive:true}}};
 const call=payload=>handler({json:async()=>payload},env,auth);
 const forged=await call({...receipt,signature:'0'.repeat(64)});
 assert.equal(forged.status,403);
 assert.equal(forged.value.code,'COMPANION_RECEIPT_BAD_SIGNATURE');
 const ok=await call(receipt);
 assert.equal(ok.status,202);
 assert.equal(ok.value.status,'acknowledged');
 assert.equal(ok.value.executed,false);
 const replay=await call(receipt);
 assert.equal(replay.status,202);
 assert.equal(replay.value.request_id,nonce);
 const conflict={...canonical,status:'completed',executed:true,execution_verified:true};
 const conflicting=await call({...conflict,signature:await sign(conflict)});
 assert.equal(conflicting.status,409);
 assert.equal(conflicting.value.code,'COMPANION_RECEIPT_REJECTED_OR_REPLAYED');
 current='CLAIMED';
 const beforeAuthorization=await call(receipt);
 assert.equal(beforeAuthorization.status,409);
 current='AUTHORIZED_ONCE';
 const stopped=await handler({json:async()=>receipt},{...env},{device:{...auth.device,halted:true}});
 assert.equal(stopped.status,409);
 const expiredPayload={...canonical,issued_at:now-301};
 const expired=await call({...expiredPayload,signature:await sign(expiredPayload)});
 assert.equal(expired.status,409);
 assert.equal(expired.value.code,'COMPANION_RECEIPT_EXPIRED');
 const futurePayload={...canonical,issued_at:now+10};
 const future=await call({...futurePayload,signature:await sign(futurePayload)});
 assert.equal(future.status,409);
 assert.equal(future.value.code,'COMPANION_RECEIPT_EXPIRED');
 const invalid=await call({...receipt,execution_verified:true});
 assert.equal(invalid.status,400);
 assert.equal(invalid.value.code,'INVALID_COMPANION_RECEIPT');
 current='CLAIMED';
 const declinedPayload={...canonical,status:'owner_declined'};
 const declined=await call({...declinedPayload,signature:await sign(declinedPayload)});
 assert.equal(declined.status,202);
 assert.equal(declined.value.status,'acknowledged');
 const declineReplay=await call({...declinedPayload,signature:await sign(declinedPayload)});
 assert.equal(declineReplay.status,202);
 assert.equal(declineReplay.value.executed,false);
});

test('proposal HKDF fallback derives a domain-separated 32-byte master from the existing MEL backup key', async () => {
  const start=source.indexOf('async function proposalHmacMasterBytes(');
  const end=source.indexOf('async function signedProposalDeviceKey(',start);
  assert.ok(start>=0&&end>start);
  const fn=new Function('crypto','TextEncoder','atob',
    source.slice(start,end)+';return proposalHmacMasterBytes;')(webcrypto,TextEncoder,atob);
  const raw=Buffer.alloc(32,7);
  const env={MEL_BACKUP_ENCRYPTION_KEY_B64:raw.toString('base64')};
  const first=await fn(env),repeat=await fn(env);
  assert.equal(first.length,32);
  assert.deepEqual(Buffer.from(first),Buffer.from(repeat));
  assert.notDeepEqual(Buffer.from(first),raw);
  const imported=await webcrypto.subtle.importKey('raw',raw,'HKDF',false,['deriveBits']);
  const expected=Buffer.from(await webcrypto.subtle.deriveBits({
    name:'HKDF',hash:'SHA-256',
    salt:new TextEncoder().encode('MEL-COMPANION-PROPOSAL-HMAC-SALT-V1'),
    info:new TextEncoder().encode('MEL-COMPANION-PROPOSAL-HMAC-MASTER-V1')
  },imported,256));
  assert.deepEqual(Buffer.from(first),expected);
  const direct=await fn({...env,COMPANION_PROPOSAL_HMAC_SECRET:'dedicated-test-only-secret-value-123456789'});
  assert.equal(Buffer.from(direct).toString(), 'dedicated-test-only-secret-value-123456789');
  assert.equal(await fn({MEL_BACKUP_ENCRYPTION_KEY_B64:'invalid'}),null);
});

test('device key endpoint can provision a per-device key from HKDF fallback', async () => {
  const start=source.indexOf('async function proposalHmacMasterBytes(');
  const end=source.indexOf('async function proposalSign(',start);
  assert.ok(start>=0&&end>start);
  const json=(value,status=200)=>({value,status});
  const fn=new Function('crypto','json','atob','isReservedLabComputerId',
    source.slice(start,end)+';return signedProposalDeviceKey;')(webcrypto,json,atob,isReservedLabComputerId);
  const tokenHash='e'.repeat(64);
  const env={MEL_BACKUP_ENCRYPTION_KEY_B64:Buffer.alloc(32,8).toString('base64'),
    DB:{prepare:()=>({bind:()=>({first:async()=>({token_hash:tokenHash})})})}};
  const result=await fn(null,env,{device:{id:'WIN-HKDF',halted:false}});
  assert.equal(result.status,200);
  assert.equal(result.value.computer_id,'WIN-HKDF');
  assert.match(result.value.key,/^[0-9a-f]{64}$/);
});

test('Wrangler and production release enable the signed-proposal gate only for production', () => {
  const wrangler=JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
  assert.equal(wrangler.vars?.COMPANION_SIGNED_PROPOSALS_ENABLED, 'true');
  assert.equal(wrangler.env?.preview?.vars?.COMPANION_SIGNED_PROPOSALS_ENABLED, 'false');
  const workflow=readFileSync(new URL('../.github/workflows/deploy-cloudflare-release.yml', import.meta.url), 'utf8');
  assert.match(workflow, /--var "COMPANION_SIGNED_PROPOSALS_ENABLED:true"/);
});


test('signed proposal routes require a fresh, non-future device heartbeat', () => {
  const start = source.indexOf('function hasFreshComputerDeviceHeartbeat(');
  const end = source.indexOf('function normalizeCommand(', start);
  assert.ok(start >= 0 && end > start);
  const fresh = new Function(source.slice(start, end) + ';return hasFreshComputerDeviceHeartbeat;')();
  const now = 1_800_000_000_000;
  assert.equal(fresh({last_seen_at: now}, now), true);
  assert.equal(fresh({last_seen_at: now - 34_999}, now), true);
  assert.equal(fresh({last_seen_at: now - 35_000}, now), false);
  assert.equal(fresh({last_seen_at: now - 35_001}, now), false);
  assert.equal(fresh({last_seen_at: now + 1}, now), false);
  assert.equal(fresh({last_seen_at: 0}, now), false);
  assert.equal(fresh({last_seen_at: NaN}, now), false);

  const next = source.slice(source.indexOf('async function deviceNextProposal('), source.indexOf('async function deviceProposalReceipt('));
  const receipt = source.slice(source.indexOf('async function deviceProposalReceipt('), source.indexOf('async function deviceProposalState('));
  const state = source.slice(source.indexOf('async function deviceProposalState('), source.indexOf('export async function maybeHandleComputerApi('));
  const submit = source.slice(source.indexOf('async function ownerSubmitProposal('), source.indexOf('async function deviceNextProposal('));
  for (const [name, body] of [['poll', next], ['receipt', receipt], ['pre-input authorization', state], ['owner submit', submit]]) {
    assert.match(body, /hasFreshComputerDeviceHeartbeat/ , name + ' must reject stale presence');
  }
  assert.match(next, /last_seen_at>\?/);
  assert.match(receipt, /last_seen_at>\?/);
  assert.match(state, /last_seen_at>\?/);
});


test('revoking local remote consent retires all in-flight signed proposals before re-enable', async () => {
  const start=source.indexOf('async function proposalTables(');
  const end=source.indexOf('async function ownerSubmitProposal(',start);
  assert.ok(start>=0&&end>start);
  const helperSource=source.slice(start,end);
  const helper=new Function(helperSource+';return revokeOpenCompanionProposals;')();
  const calls=[];
  const env={
    DB:{
      prepare(sql) {
        if(sql.startsWith("CREATE TABLE")) {
          return {run: async () => {
            calls.push({sql,args:[]});
            return {success:true,meta:{changes:0}};
          }};
        }
        return {
          bind: (...args) => ({
            run: async () => {
              calls.push({sql,args});
              return {success:true,meta:{changes:3}};
            }
          })
        };
      }
    }
  };
  assert.equal(await helper(env,'pc-consent-1'),true);
  assert.equal(calls.length,2);
  assert.match(calls[0].sql,/CREATE TABLE IF NOT EXISTS computer_signed_proposals/);
  assert.ok(calls[1].sql.includes("WHEN status='AUTHORIZED_ONCE' THEN 'REVOKED_AFTER_AUTHORIZATION' ELSE 'REVOKED' END"));
  assert.ok(calls[1].sql.includes("status IN ('PENDING','CLAIMED','AUTHORIZED_ONCE')"));
  assert.deepEqual(calls[1].args,['pc-consent-1']);

  const heartbeat=source.slice(source.indexOf('async function heartbeat(request,env,a){'),source.indexOf('async function controlState(request,env,a,url){'));
  assert.ok(heartbeat.includes('b.remote_access_enabled===false'));
  assert.ok(heartbeat.includes('b.remote_access_enabled===true&&!remoteAccessWasEnabled'));
  assert.ok(heartbeat.includes('revokeOpenCompanionProposals(env,a.device.id)'));
});

test('proposal claim, authorization and receipt atomically require current remote consent', () => {
  const next=source.slice(source.indexOf('async function deviceNextProposal('),source.indexOf('async function deviceProposalReceipt('));
  const receipt=source.slice(source.indexOf('async function deviceProposalReceipt('),source.indexOf('async function deviceProposalState('));
  const state=source.slice(source.indexOf('async function deviceProposalState('),source.indexOf('export async function maybeHandleComputerApi('));
  const predicate="json_extract(metadata,'$.remote_access_enabled')=1";
  for(const [name,body] of [['claim',next],['receipt',receipt],['authorization',state]]) {
    assert.ok(body.includes(predicate),name+' SQL must re-check live consent');
  }
});


test('OAuth-authorized proposal adapter reuses the native proposal validation path', () => {
  assert.match(source, /async function submitSignedProposalBody\(env,b,acceptedStatus="QUEUED",persistProposal\)/);
  assert.match(source, /export async function proposeSignedCompanionActionForVerifiedOwner\(env,proposal,persistProposal\)/);
  const adapter = source.slice(source.indexOf('export async function proposeSignedCompanionActionForVerifiedOwner('),
    source.indexOf('async function deviceNextProposal(', source.indexOf('export async function proposeSignedCompanionActionForVerifiedOwner(')));
  assert.match(adapter, /submitSignedProposalBody\(env,proposal,"QUEUED",persistProposal\)/);
  assert.match(adapter, /SIGNED_PROPOSAL_REJECTED/);
  assert.match(adapter, /QUEUED/);
});

test('OAuth proposal adapter reuses the same gated native validation path', () => {
 const submit=source.slice(source.indexOf('async function submitSignedProposalBody('),source.indexOf('async function deviceNextProposal('));
 const adapter=source.slice(source.indexOf('export async function proposeSignedCompanionActionForVerifiedOwner('),source.indexOf('async function deviceNextProposal('));
 assert.ok(submit.length>0);
 assert.match(submit,/COMPANION_SIGNED_PROPOSALS_ENABLED!=="true"/);
 assert.match(submit,/hasFreshComputerDeviceHeartbeat\(device\)/);
 assert.match(submit,/device\.metadata\?\.remote_access_enabled!==true/);
 assert.match(submit,/proposalDeviceKey\(env,id\)/);
 assert.match(adapter,/submitSignedProposalBody\(env,proposal,"QUEUED",persistProposal\)/);
 assert.match(adapter,/QUEUED/);
 assert.match(adapter,/SIGNED_PROPOSAL_REJECTED/);
 const ownerRoute=source.slice(source.indexOf('async function ownerSubmitProposal('),source.indexOf('async function submitSignedProposalBody('));
 assert.match(ownerRoute,/requireAuth\(request,env\)/);
});

test('shared proposal adapter independently enforces feature gate and initializes proposal tables', () => {
 const body=source.slice(source.indexOf('async function submitSignedProposalBody('),source.indexOf('// Call only after'));
 assert.match(body,/env\.COMPANION_SIGNED_PROPOSALS_ENABLED!=="true"/);
 assert.match(body,/await tables\(env\);await proposalTables\(env\)/);
 const owner=source.slice(source.indexOf('async function ownerSubmitProposal('),source.indexOf('async function submitSignedProposalBody('));
 assert.match(owner,/requireAuth\(request,env\)/);
 const adapter=source.slice(source.indexOf('export async function proposeSignedCompanionActionForVerifiedOwner('),source.indexOf('async function deviceNextProposal('));
 assert.match(adapter,/submitSignedProposalBody\(env,proposal,"QUEUED",persistProposal\)/);
});
