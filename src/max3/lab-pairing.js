// MAX3 laboratory-only, offline-provisioned pairing protocol. This module
// owns no production route. The operator supplies a one-use 256-bit secret
// independently to the isolated worker and the isolated Windows account.
// No bearer or pairing secret is transmitted over HTTP.
import { LAB_DEVICE_ID } from './lab-device-identity.js';

const ORIGIN = 'http://127.0.0.1:17693';
const SCHEMA = 'mel.max3.lab-pairing/v1';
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

function haltedMetadata(t) {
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
async function tokenHash(secret,t) {
  const token=base64url(await sign(secret,t,'device-token'));
  return hex(await crypto.subtle.digest('SHA-256',enc.encode(token)));
}

async function prepareTables(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS computer_devices(
    id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, name TEXT NOT NULL,
    platform TEXT NOT NULL, capabilities TEXT NOT NULL, allowed_apps TEXT NOT NULL,
    halted INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL, metadata TEXT NOT NULL DEFAULT "{}")`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS max3_lab_pairing_receipts(
    pairing_id TEXT PRIMARY KEY, device_id TEXT NOT NULL UNIQUE, source_sha TEXT NOT NULL,
    nonce TEXT NOT NULL, token_hash TEXT NOT NULL, confirmed_at INTEGER NOT NULL,
    attempt_id TEXT NOT NULL UNIQUE)`).run();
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
      const hash=await tokenHash(secret,t);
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
          SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM computer_devices WHERE id=?)
            AND ${identityFence}`)
          .bind(t.pairing_id,t.device_id,t.source_sha,t.nonce,hash,at,attempt,t.device_id,databaseIdentity,t.source_sha),
        labDb.prepare(`INSERT INTO computer_devices
          (id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata)
          SELECT device_id,token_hash,'MAX3 Lab','windows','[]','[]',1,confirmed_at,0,?
          FROM max3_lab_pairing_receipts WHERE attempt_id=?`)
          .bind(haltedMetadata(t),attempt),
      ]);
      if(results?.[0]?.meta?.changes!==1 || results?.[1]?.meta?.changes!==1) {
        await assertLabDatabaseIdentity(identityEnv);
        throw fail('MAX3_LAB_PAIRING_ALREADY_USED_OR_DEVICE_EXISTS',409);
      }
      return receipt(secret,t);
    },
    async reconcile(body) {
      const t=ticketFrom(body,configured,now(),['reconciliation_nonce','reconciliation']);
      const challenge=t.reconciliation_nonce;
      validateChallenge(challenge);
      if(!await verify(secret,t,'device-reconcile',t.reconciliation,challenge))
        throw fail('MAX3_LAB_PAIRING_RECONCILIATION_INVALID',403);
      const hash=await tokenHash(secret,t);
      const at=now();
      validate(t,at);
      // One consistent read, no table creation, INSERT, UPDATE, heartbeat or
      // grant. Missing/changed device or absent schema can never prove a
      // previous failure. No implicit new confirmation is allowed.
      const current=await labDb.prepare(`SELECT r.pairing_id FROM max3_lab_pairing_receipts r
        JOIN computer_devices d ON d.id=r.device_id
        WHERE r.pairing_id=? AND r.device_id=? AND r.source_sha=? AND r.nonce=?
          AND r.token_hash=? AND d.token_hash=r.token_hash
          AND r.confirmed_at>0 AND r.confirmed_at<=? AND r.confirmed_at<?
          AND d.created_at=r.confirmed_at AND d.halted=1 AND d.last_seen_at=0
          AND d.name='MAX3 Lab' AND d.platform='windows'
          AND d.capabilities='[]' AND d.allowed_apps='[]' AND d.metadata=? AND ${identityFence}`)
        .bind(t.pairing_id,t.device_id,t.source_sha,t.nonce,hash,at,t.expires_at,haltedMetadata(t),databaseIdentity,t.source_sha).first();
      validate(t,now());
      if(!current) throw fail('MAX3_LAB_PAIRING_RECONCILIATION_UNCONFIRMED',409);
      return receipt(secret,t,challenge);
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
  'MAX3_LAB_PAIRING_ENABLED','MAX3_LAB_PAIRING_ID','MAX3_LAB_PAIRING_DEVICE_ID',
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

// A dedicated pairing-only worker entrypoint, not imported by the main
// worker. Configure a separate local D1 binding LAB_DB on the isolated VM.
// The peer is pinned to the exact loopback origin. Running this module with
// a remote production binding is not qualified and must not be done.
export default {
  async fetch(request,env={}) {
    const reply=(value,status=200)=>Response.json(value,{status,headers:{'cache-control':'no-store'}});
    try {
      if(env.MAX3_LAB_PAIRING_ENABLED!=='true' ||
          Reflect.ownKeys(env).some(k=>!PAIRING_ENV_KEYS.has(k)) ||
          'DB' in env || 'MELITURGOS_USER' in env || 'MELITURGOS_PASSWORD' in env)
        throw fail('MAX3_LAB_PAIRING_ISOLATED_RUNTIME_REQUIRED',503);
      const url=new URL(request.url);
      if(url.origin!==ORIGIN || url.search || request.method!=='POST' ||
          !['/api/max3/lab/pairing/proof','/api/max3/lab/pairing/confirm','/api/max3/lab/pairing/reconcile'].includes(url.pathname))
        throw fail('MAX3_LAB_PAIRING_ROUTE_REFUSED',404);
      const configured={pairing_id:env.MAX3_LAB_PAIRING_ID,device_id:env.MAX3_LAB_PAIRING_DEVICE_ID,
        source_sha:env.MAX3_LAB_PAIRING_SOURCE_SHA,expires_at:Number(env.MAX3_LAB_PAIRING_EXPIRES_AT)};
      const svc=createLabPairingService({labDb:env.LAB_DB,configured,secret:env.MAX3_LAB_PAIRING_SECRET,databaseIdentity:env.MAX3_LAB_DB_ID});
      const body=await readJson(request);
      await assertLabDatabaseIdentity(env);
      return reply(await (url.pathname.endsWith('/proof')?svc.prove(body):
        url.pathname.endsWith('/confirm')?svc.confirm(body):svc.reconcile(body)));
    } catch (error) {
      return reply({ok:false,code:error?.code&&/^MAX3_LAB_PAIRING_[A-Z_]+$/.test(error.code)?error.code:'MAX3_LAB_PAIRING_FAILED'},
        Number.isInteger(error?.status)?error.status:503);
    }
  },
};
