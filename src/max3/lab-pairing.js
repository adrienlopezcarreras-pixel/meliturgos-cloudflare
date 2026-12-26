// MAX3 laboratory-only, offline-provisioned pairing protocol. This module
// owns no production route. The operator supplies a one-use 256-bit secret
// independently to the isolated worker and the isolated Windows account.
// No bearer or pairing secret is transmitted over HTTP.
import { LAB_DEVICE_ID } from './lab-device-identity.js';

const ORIGIN = 'http://127.0.0.1:17693';
const SCHEMA = 'mel.max3.lab-pairing/v1';
const STATUS_SCHEMA = 'mel.max3.lab-halted-status/v1';
const STATUS_TTL = 30_000;
const MAX_TTL = 600_000;
const HEX_32 = /^[a-f0-9]{32}$/;
const HEX_64 = /^[a-f0-9]{64}$/;
const SHA = /^[a-f0-9]{40}$/;
const enc = new TextEncoder();
const fields = ['pairing_id','device_id','source_sha','expires_at','nonce'];

function fail(code,status=400) { return Object.assign(new Error(code),{code,status}); }
function hex(bytes) { return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join(''); }
function bytes(value) { return Uint8Array.from(value.match(/../g),part=>parseInt(part,16)); }
function base64url(value) { return btoa(String.fromCharCode(...new Uint8Array(value))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/g,''); }

function validate(t,now) {
  if (!t || typeof t.pairing_id!=='string' || !HEX_32.test(t.pairing_id) ||
      typeof t.device_id!=='string' || !LAB_DEVICE_ID.test(t.device_id) ||
      typeof t.source_sha!=='string' || !SHA.test(t.source_sha) ||
      typeof t.nonce!=='string' || !HEX_64.test(t.nonce) ||
      !Number.isSafeInteger(t.expires_at) || !Number.isSafeInteger(now) ||
      t.expires_at<=now || t.expires_at-now>MAX_TTL) throw fail('MAX3_LAB_PAIRING_IDENTITY_OR_EXPIRY_INVALID',403);
  return t;
}

function transcript(t,purpose,challenge) {
  const values=[SCHEMA,ORIGIN,purpose,...fields.map(k=>t[k])];
  if(challenge!==undefined) values.push(challenge);
  return enc.encode(JSON.stringify(values));
}
function validateChallenge(challenge) {
  if(typeof challenge!=='string' || !HEX_64.test(challenge))
    throw fail('MAX3_LAB_PAIRING_RECONCILIATION_CHALLENGE_INVALID',403);
}

async function key(secret) {
  if (typeof secret!=='string' || !HEX_64.test(secret) || /^0+$/.test(secret))
    throw fail('MAX3_LAB_PAIRING_SECRET_REQUIRED',503);
  return crypto.subtle.importKey('raw',bytes(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
}

async function sign(secret,t,purpose,challenge) {
  return crypto.subtle.sign('HMAC',await key(secret),transcript(t,purpose,challenge));
}
async function verify(secret,t,purpose,proof,challenge) {
  return typeof proof==='string' && HEX_64.test(proof) &&
    crypto.subtle.verify('HMAC',await key(secret),bytes(proof),transcript(t,purpose,challenge));
}

// Client-side contract: accept a proof only for the exact operator-provided
// enrollment and fresh local nonce. The derived token is for protected local
// storage; only confirmation is put on the wire. This does not yet qualify
// authentication of subsequent command transport or the Windows DPAPI writer.
export async function acceptLabPairingProof({secret,ticket,proof,now=Date.now()}={}) {
  validate(ticket,now);
  if (!await verify(secret,ticket,'worker-proof',proof))
    throw fail('MAX3_LAB_PAIRING_WORKER_PROOF_INVALID',403);
  return {
    confirmation:hex(await sign(secret,ticket,'device-confirmation')),
    token:base64url(await sign(secret,ticket,'device-token')),
  };
}

// A success response itself needs worker authentication. Accepting a
// syntactically valid HTTP 200 without this proof would be false pairing.
export async function verifyLabPairingReceipt({secret,ticket,receipt,reconciliationNonce,now=Date.now()}={}) {
  validate(ticket,now);
  if(reconciliationNonce!==undefined) validateChallenge(reconciliationNonce);
  if(receipt?.ok!==true || receipt.schema!==SCHEMA ||
      receipt.pairing_id!==ticket.pairing_id || receipt.device_id!==ticket.device_id ||
      receipt.source_sha!==ticket.source_sha || receipt.status!=='PAIRED_HALTED' ||
      receipt.activation_allowed!==false || receipt.reconciliation_nonce!==reconciliationNonce ||
      !await verify(secret,ticket,reconciliationNonce===undefined?'worker-confirmed-halted':'worker-reconciled-halted',
        receipt.receipt_proof,reconciliationNonce))
    throw fail('MAX3_LAB_PAIRING_RECEIPT_INVALID',403);
  return true;
}

// Explicit read-only recovery of an uncertain confirmation. Its HMAC is
// independent of the confirmation; a captured confirm is not a read grant.
export async function makeLabPairingReconciliation({secret,ticket,challenge,now=Date.now()}={}) {
  validate(ticket,now);
  validateChallenge(challenge);
  return {...ticket,reconciliation_nonce:challenge,reconciliation:hex(await sign(secret,ticket,'device-reconcile',challenge))};
}

function ticketFrom(body,configured,now,extra) {
  const keys=extra?[...fields,...extra]:fields;
  if (!body || typeof body!=='object' || Array.isArray(body) ||
      Object.keys(body).length!==keys.length || keys.some(k=>!Object.hasOwn(body,k)))
    throw fail('MAX3_LAB_PAIRING_REQUEST_INVALID');
  validate(body,now);
  for(const name of fields.filter(k=>k!=='nonce')) {
    if(body[name]!==configured[name]) throw fail('MAX3_LAB_PAIRING_SCOPE_MISMATCH',403);
  }
  return body;
}

export function haltedMetadata(t) {
  return JSON.stringify({scope:'MAX3_LAB',pairing_id:t.pairing_id,source_sha:t.source_sha,
    allowed_paths:[],remote_access_enabled:false,local_compute_enabled:false});
}
async function receipt(secret,t,challenge) {
  const recovered=challenge!==undefined;
  return {ok:true,schema:SCHEMA,pairing_id:t.pairing_id,device_id:t.device_id,source_sha:t.source_sha,
    status:'PAIRED_HALTED',activation_allowed:false,
    ...(recovered?{reconciliation_nonce:challenge}:{}),
    receipt_proof:hex(await sign(secret,t,recovered?'worker-reconciled-halted':'worker-confirmed-halted',challenge))};
}
async function hmacBytes(raw,transcript) {
  const k=await crypto.subtle.importKey('raw',raw,{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC',k,enc.encode(JSON.stringify(transcript))));
}
function statusScope(t) {
  return [STATUS_SCHEMA,ORIGIN,t.pairing_id,t.device_id,t.source_sha];
}
async function statusKey(token,t) {
  if(typeof token!=='string' || !/^[A-Za-z0-9_-]{43}$/.test(token))
    throw fail('MAX3_LAB_PAIRING_STATUS_CREDENTIAL_INVALID',403);
  return hex(await hmacBytes(enc.encode(token),[...statusScope(t),'status-key']));
}
async function tokenCredentials(secret,t) {
  const token=base64url(await sign(secret,t,'device-token'));
  return {hash:hex(await crypto.subtle.digest('SHA-256',enc.encode(token))), statusKey:await statusKey(token,t)};
}
function statusShape(t,now) {
  if(!t || typeof t.pairing_id!=='string' || !HEX_32.test(t.pairing_id) ||
      typeof t.device_id!=='string' || !LAB_DEVICE_ID.test(t.device_id) ||
      typeof t.source_sha!=='string' || !SHA.test(t.source_sha) ||
      typeof t.challenge!=='string' || !HEX_64.test(t.challenge) ||
      !Number.isSafeInteger(t.requested_at) || !Number.isSafeInteger(now) ||
      t.requested_at>now || now-t.requested_at>STATUS_TTL)
    throw fail('MAX3_LAB_PAIRING_STATUS_SCOPE_OR_FRESHNESS_INVALID',403);
}
function statusTranscript(t,purpose) {
  return [...statusScope(t),purpose,t.challenge,t.requested_at,
    ...(purpose==='response'?['PAIRED_HALTED',false]:[])];
}
async function statusProof(keyHex,t,purpose) {
  return hex(await hmacBytes(bytes(keyHex),statusTranscript(t,purpose)));
}
async function validStatusProof(keyHex,t,purpose,proof) {
  return typeof proof==='string' && HEX_64.test(proof) &&
    crypto.subtle.verify('HMAC',await key(keyHex),bytes(proof),enc.encode(JSON.stringify(statusTranscript(t,purpose))));
}
// Read-only post-enrollment transport. The derived status key is distinct
// from the ordinary token hash; the raw bearer never crosses the wire.
export async function makeLabHaltedStatusRequest({token,ticket,challenge,now=Date.now()}={}) {
  const t={pairing_id:ticket?.pairing_id,device_id:ticket?.device_id,source_sha:ticket?.source_sha,
    challenge,requested_at:now};
  statusShape(t,now);
  return {...t,proof:await statusProof(await statusKey(token,t),t,'request')};
}
export async function verifyLabHaltedStatus({token,request,response,now=Date.now()}={}) {
  statusShape(request,now);
  if(response?.ok!==true || response.schema!==STATUS_SCHEMA ||
      ['pairing_id','device_id','source_sha','challenge','requested_at'].some(k=>response[k]!==request[k]) ||
      response.status!=='PAIRED_HALTED' || response.activation_allowed!==false ||
      !await validStatusProof(await statusKey(token,request),request,'response',response.proof))
    throw fail('MAX3_LAB_PAIRING_STATUS_PROOF_INVALID',403);
  return true;
}

export const LAB_DATABASE_IDENTITY_SQL = "CREATE TABLE max3_lab_database_identity(singleton INTEGER PRIMARY KEY CHECK(singleton=1),lab_id TEXT NOT NULL,scope TEXT NOT NULL,source_sha TEXT NOT NULL)";
export const LAB_PAIRING_TABLE_SQL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS computer_devices(
    id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, name TEXT NOT NULL,
    platform TEXT NOT NULL, capabilities TEXT NOT NULL, allowed_apps TEXT NOT NULL,
    halted INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL, metadata TEXT NOT NULL DEFAULT "{}")`,
  `CREATE TABLE IF NOT EXISTS max3_lab_pairing_receipts(
    pairing_id TEXT PRIMARY KEY, device_id TEXT NOT NULL UNIQUE, source_sha TEXT NOT NULL,
    nonce TEXT NOT NULL, token_hash TEXT NOT NULL, confirmed_at INTEGER NOT NULL,
    attempt_id TEXT NOT NULL UNIQUE)`,
  `CREATE TABLE IF NOT EXISTS max3_lab_status_keys(
    pairing_id TEXT PRIMARY KEY, credential TEXT NOT NULL)`,
]);
async function prepareTables(db) {
  for(const sql of LAB_PAIRING_TABLE_SQL) await db.prepare(sql).run();
}

export function createLabPairingService({labDb,configured,secret,databaseIdentity,now=()=>Date.now()}={}) {
  // Trusted composition only; never take a database binding or secret from an
  // HTTP caller. No fallback to env.DB or to the production pair-code table.
  if (!labDb || typeof labDb.prepare!=='function' || typeof labDb.batch!=='function')
    throw fail('MAX3_LAB_PAIRING_DB_REQUIRED',503);
  if(typeof databaseIdentity!=='string' || !HEX_64.test(databaseIdentity) || /^0+$/.test(databaseIdentity))
    throw fail('MAX3_LAB_PAIRING_DB_IDENTITY_REQUIRED',503);
  const identityEnv={LAB_DB:labDb,MAX3_LAB_DB_ID:databaseIdentity,MAX3_LAB_PAIRING_SOURCE_SHA:configured?.source_sha};
  // Recheck identity in the transaction's INSERT and reconciliation SELECT.
  // The earlier binding check alone is not a guard against a changed marker.
  const identityFence="EXISTS (SELECT 1 FROM max3_lab_database_identity WHERE singleton=1 AND lab_id=? AND scope='MAX3_LAB_PAIRING_ONLY' AND source_sha=?)";
  // A dedicated lab database may contain exactly one complete association.
  // Evaluate the cardinality fences in the same SQL snapshot as the write/read.
  const emptyAssociationFence=`NOT EXISTS (SELECT 1 FROM computer_devices)
    AND NOT EXISTS (SELECT 1 FROM max3_lab_pairing_receipts)
    AND NOT EXISTS (SELECT 1 FROM max3_lab_status_keys)`;
  const singleAssociationFence=`(SELECT COUNT(*) FROM computer_devices)=1
    AND (SELECT COUNT(*) FROM max3_lab_pairing_receipts)=1
    AND (SELECT COUNT(*) FROM max3_lab_status_keys)=1`;
  const readExactHalted=(t,credentials,at)=>labDb.prepare(`SELECT r.pairing_id,r.confirmed_at,r.attempt_id FROM max3_lab_pairing_receipts r
        JOIN computer_devices d ON d.id=r.device_id
        JOIN max3_lab_status_keys k ON k.pairing_id=r.pairing_id AND k.credential=?
        WHERE r.pairing_id=? AND r.device_id=? AND r.source_sha=? AND r.nonce=?
          AND r.token_hash=? AND d.token_hash=r.token_hash
          AND r.confirmed_at>0 AND r.confirmed_at<=? AND r.confirmed_at<?
          AND d.created_at=r.confirmed_at AND d.halted=1 AND d.last_seen_at=0
          AND d.name='MAX3 Lab' AND d.platform='windows'
          AND d.capabilities='[]' AND d.allowed_apps='[]' AND d.metadata=? AND ${singleAssociationFence} AND ${identityFence}`)
        .bind(credentials.statusKey,t.pairing_id,t.device_id,t.source_sha,t.nonce,credentials.hash,at,t.expires_at,haltedMetadata(t),databaseIdentity,t.source_sha).first();
  return {
    async prove(body) {
      const t=ticketFrom(body,configured,now(),null);
      await assertLabDatabaseIdentity(identityEnv);
      return {ok:true,schema:SCHEMA,proof:hex(await sign(secret,t,'worker-proof'))};
    },
    async confirm(body) {
      const t=ticketFrom(body,configured,now(),['confirmation']);
      if(!await verify(secret,t,'device-confirmation',t.confirmation))
        throw fail('MAX3_LAB_PAIRING_CONFIRMATION_INVALID',403);
      const credentials=await tokenCredentials(secret,t);
      const hash=credentials.hash;
      const attempt=crypto.randomUUID();
      await assertLabDatabaseIdentity(identityEnv);
      await prepareTables(labDb);
      const at=now();
      validate(t,at);
      // A receipt and a new halted device are committed together. Existing
      // device IDs, past tickets, including stopped devices, are immutable.
      // No upsert, no implicit unhalt, no permission grant or last heartbeat.
      const results=await labDb.batch([
        labDb.prepare(`INSERT OR IGNORE INTO max3_lab_pairing_receipts
          (pairing_id,device_id,source_sha,nonce,token_hash,confirmed_at,attempt_id)
          SELECT ?,?,?,?,?,?,? WHERE ${emptyAssociationFence}
            AND ${identityFence}`)
          .bind(t.pairing_id,t.device_id,t.source_sha,t.nonce,hash,at,attempt,databaseIdentity,t.source_sha),
        labDb.prepare(`INSERT INTO computer_devices
          (id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata)
          SELECT device_id,token_hash,'MAX3 Lab','windows','[]','[]',1,confirmed_at,0,?
          FROM max3_lab_pairing_receipts WHERE attempt_id=?`)
          .bind(haltedMetadata(t),attempt),
        labDb.prepare(`INSERT INTO max3_lab_status_keys(pairing_id,credential)
          SELECT pairing_id,? FROM max3_lab_pairing_receipts WHERE attempt_id=?`)
          .bind(credentials.statusKey,attempt),
      ]);
      if(results?.[0]?.meta?.changes!==1 || results?.[1]?.meta?.changes!==1 || results?.[2]?.meta?.changes!==1) {
        await assertLabDatabaseIdentity(identityEnv);
        throw fail('MAX3_LAB_PAIRING_ALREADY_USED_OR_DEVICE_EXISTS',409);
      }
      // Commit may already be durable even if response signing or the
      // final read fails. Never undo or resend it on that uncertainty.
      validate(t,now());
      const confirmed=await receipt(secret,t);
      const current=await readExactHalted(t,credentials,at);
      validate(t,now());
      if(!current||current.attempt_id!==attempt||current.confirmed_at!==at)
        throw fail('MAX3_LAB_PAIRING_CONFIRMATION_UNCONFIRMED',409);
      return confirmed;
    },
    async reconcile(body) {
      const t=ticketFrom(body,configured,now(),['reconciliation_nonce','reconciliation']);
      const challenge=t.reconciliation_nonce;
      validateChallenge(challenge);
      if(!await verify(secret,t,'device-reconcile',t.reconciliation,challenge))
        throw fail('MAX3_LAB_PAIRING_RECONCILIATION_INVALID',403);
      const credentials=await tokenCredentials(secret,t);
      const at=now();
      validate(t,at);
      // Read the exact halted generation in one consistent SQL snapshot.
      // Re-read after asynchronous signing before releasing the proof.
      // No table creation, writes, heartbeat, grant or implicit confirmation.
      const readHalted=()=>readExactHalted(t,credentials,at);
      const current=await readHalted();
      validate(t,now());
      if(!current) throw fail('MAX3_LAB_PAIRING_RECONCILIATION_UNCONFIRMED',409);
      const recovered=await receipt(secret,t,challenge);
      const latest=await readHalted();
      validate(t,now());
      if(!latest||JSON.stringify(latest)!==JSON.stringify(current))
        throw fail('MAX3_LAB_PAIRING_RECONCILIATION_UNCONFIRMED',409);
      return recovered;
    },
    async status(body) {
      const fields=['pairing_id','device_id','source_sha','challenge','requested_at','proof'];
      if(!body || typeof body!=='object' || Array.isArray(body) ||
          Object.keys(body).length!==fields.length || fields.some(k=>!Object.hasOwn(body,k)))
        throw fail('MAX3_LAB_PAIRING_STATUS_REQUEST_INVALID');
      statusShape(body,now());
      if(['pairing_id','device_id','source_sha'].some(k=>body[k]!==configured[k]))
        throw fail('MAX3_LAB_PAIRING_STATUS_SCOPE_OR_FRESHNESS_INVALID',403);
      // Read the exact halted record and database marker in a single query.
      // Crypto is asynchronous: re-read the same generation after HMAC
      // computation, before returning a signed status. No writes or dispatch.
      const readHalted=()=>labDb.prepare(`SELECT k.credential,r.token_hash,r.nonce,r.confirmed_at,r.attempt_id FROM max3_lab_pairing_receipts r
        JOIN max3_lab_status_keys k ON k.pairing_id=r.pairing_id
        JOIN computer_devices d ON d.id=r.device_id
        WHERE r.pairing_id=? AND r.device_id=? AND r.source_sha=?
          AND d.token_hash=r.token_hash AND d.created_at=r.confirmed_at
          AND r.confirmed_at>0 AND r.confirmed_at<=? AND d.halted=1 AND d.last_seen_at=0
          AND d.name='MAX3 Lab' AND d.platform='windows' AND d.capabilities='[]' AND d.allowed_apps='[]'
          AND d.metadata=? AND ${singleAssociationFence} AND ${identityFence}`)
        .bind(body.pairing_id,body.device_id,body.source_sha,now(),haltedMetadata(body),databaseIdentity,body.source_sha).first();
      const current=await readHalted();
      if(!current || typeof current.credential!=='string' || !HEX_64.test(current.credential) ||
          !await validStatusProof(current.credential,body,'request',body.proof))
        throw fail('MAX3_LAB_PAIRING_STATUS_UNCONFIRMED',403);
      const responseProof=await statusProof(current.credential,body,'response');
      const latest=await readHalted();
      if(!latest||JSON.stringify(latest)!==JSON.stringify(current))
        throw fail('MAX3_LAB_PAIRING_STATUS_UNCONFIRMED',403);
      statusShape(body,now());
      const {proof,...scope}=body;
      return {ok:true,schema:STATUS_SCHEMA,...scope,status:'PAIRED_HALTED',activation_allowed:false,
        proof:responseProof};
    },
  };
}

async function readJson(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||'') || !request.body)
    throw fail('MAX3_LAB_PAIRING_REQUEST_INVALID');
  const reader=request.body.getReader(), chunks=[];
  let total=0;
  try {
    for(;;) {
      const {done,value}=await reader.read();
      if(done)break;
      total+=value.byteLength;
      if(total>2048) { await reader.cancel(); throw fail('MAX3_LAB_PAIRING_REQUEST_TOO_LARGE',413); }
      chunks.push(value);
    }
    const raw=new Uint8Array(total);let offset=0;
    for(const chunk of chunks){raw.set(chunk,offset);offset+=chunk.byteLength;}
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
  } catch(error) { if(error?.code)throw error; throw fail('MAX3_LAB_PAIRING_REQUEST_INVALID'); }
  finally { reader.releaseLock(); }
}

// The marker is provisioned out of band in the isolated database. The HTTP
// worker never creates it. A binding name alone cannot identify a database.
// Reject every undeclared binding/secret rather than copying production env.
const PAIRING_ENV_KEYS = new Set(['LAB_DB','MAX3_LAB_DB_ID',
  'MAX3_LAB_PAIRING_ENABLED','MAX3_LAB_STATUS_ENABLED','MAX3_LAB_PAIRING_ID','MAX3_LAB_PAIRING_DEVICE_ID',
  'MAX3_LAB_PAIRING_SOURCE_SHA','MAX3_LAB_PAIRING_EXPIRES_AT','MAX3_LAB_PAIRING_SECRET']);
async function assertLabDatabaseIdentity(env) {
  if(typeof env.MAX3_LAB_DB_ID!=='string' || !HEX_64.test(env.MAX3_LAB_DB_ID) ||
      /^0+$/.test(env.MAX3_LAB_DB_ID) || !env.LAB_DB || typeof env.LAB_DB.prepare!=='function')
    throw fail('MAX3_LAB_PAIRING_DB_IDENTITY_REQUIRED',503);
  let row;
  try {
    row=await env.LAB_DB.prepare("SELECT lab_id,scope,source_sha FROM max3_lab_database_identity WHERE singleton=1").first();
  } catch { throw fail('MAX3_LAB_PAIRING_DB_IDENTITY_REQUIRED',503); }
  if(row?.lab_id!==env.MAX3_LAB_DB_ID || row.scope!=='MAX3_LAB_PAIRING_ONLY' ||
     row.source_sha!==env.MAX3_LAB_PAIRING_SOURCE_SHA)
    throw fail('MAX3_LAB_PAIRING_DB_IDENTITY_REQUIRED',503);
}

// A dedicated pairing and read-only halted-status worker entrypoint, not imported by the main
// worker. Configure a separate local D1 binding LAB_DB on the isolated VM.
// The peer is pinned to the exact loopback origin. Running this module with
// a remote production binding is not qualified and must not be done.
export default {
  async fetch(request,env={}) {
    const reply=(value,status=200)=>Response.json(value,{status,headers:{'cache-control':'no-store'}});
    try {
      if(Reflect.ownKeys(env).some(k=>!PAIRING_ENV_KEYS.has(k)) ||
          'DB' in env || 'MELITURGOS_USER' in env || 'MELITURGOS_PASSWORD' in env)
        throw fail('MAX3_LAB_PAIRING_ISOLATED_RUNTIME_REQUIRED',503);
      const url=new URL(request.url);
      const statusRoute=url.pathname==='/api/max3/lab/status';
      if(['authorization','cookie','forwarded','x-forwarded-host','x-forwarded-for','x-forwarded-proto'].some(k=>request.headers.has(k)))
        throw fail(statusRoute?'MAX3_LAB_PAIRING_STATUS_REQUEST_INVALID':'MAX3_LAB_PAIRING_REQUEST_INVALID',400);
      const pairing=env.MAX3_LAB_PAIRING_ENABLED==='true'&&
        (env.MAX3_LAB_STATUS_ENABLED===undefined||env.MAX3_LAB_STATUS_ENABLED==='false');
      const status=env.MAX3_LAB_PAIRING_ENABLED==='false'&&env.MAX3_LAB_STATUS_ENABLED==='true'&&
        !('MAX3_LAB_PAIRING_SECRET' in env)&&!('MAX3_LAB_PAIRING_EXPIRES_AT' in env);
      if(statusRoute?!status:!pairing)
        throw fail('MAX3_LAB_PAIRING_ISOLATED_RUNTIME_REQUIRED',503);
      if(url.origin!==ORIGIN || url.search || request.method!=='POST' ||
          (!statusRoute && !['/api/max3/lab/pairing/proof','/api/max3/lab/pairing/confirm','/api/max3/lab/pairing/reconcile'].includes(url.pathname)))
        throw fail('MAX3_LAB_PAIRING_ROUTE_REFUSED',404);
      const configured={pairing_id:env.MAX3_LAB_PAIRING_ID,device_id:env.MAX3_LAB_PAIRING_DEVICE_ID,
        source_sha:env.MAX3_LAB_PAIRING_SOURCE_SHA,expires_at:Number(env.MAX3_LAB_PAIRING_EXPIRES_AT)};
      const svc=createLabPairingService({labDb:env.LAB_DB,configured,secret:env.MAX3_LAB_PAIRING_SECRET,databaseIdentity:env.MAX3_LAB_DB_ID});
      const body=await readJson(request);
      await assertLabDatabaseIdentity(env);
      return reply(await (statusRoute?svc.status(body):url.pathname.endsWith('/proof')?svc.prove(body):
        url.pathname.endsWith('/confirm')?svc.confirm(body):svc.reconcile(body)));
    } catch (error) {
      return reply({ok:false,code:error?.code&&/^MAX3_LAB_PAIRING_[A-Z_]+$/.test(error.code)?error.code:'MAX3_LAB_PAIRING_FAILED'},
        Number.isInteger(error?.status)?error.status:503);
    }
  },
};
