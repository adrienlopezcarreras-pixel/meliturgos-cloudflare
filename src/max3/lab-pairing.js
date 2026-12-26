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

function transcript(t,purpose) {
  return enc.encode(JSON.stringify([SCHEMA,ORIGIN,purpose,...fields.map(k=>t[k])]));
}

async function key(secret) {
  if (typeof secret!=='string' || !HEX_64.test(secret) || /^0+$/.test(secret))
    throw fail('MAX3_LAB_PAIRING_SECRET_REQUIRED',503);
  return crypto.subtle.importKey('raw',bytes(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
}

async function sign(secret,t,purpose) {
  return crypto.subtle.sign('HMAC',await key(secret),transcript(t,purpose));
}
async function verify(secret,t,purpose,proof) {
  return typeof proof==='string' && HEX_64.test(proof) &&
    crypto.subtle.verify('HMAC',await key(secret),bytes(proof),transcript(t,purpose));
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
export async function verifyLabPairingReceipt({secret,ticket,receipt,now=Date.now()}={}) {
  validate(ticket,now);
  if(receipt?.ok!==true || receipt.schema!==SCHEMA ||
      receipt.pairing_id!==ticket.pairing_id || receipt.device_id!==ticket.device_id ||
      receipt.source_sha!==ticket.source_sha || receipt.status!=='PAIRED_HALTED' ||
      receipt.activation_allowed!==false ||
      !await verify(secret,ticket,'worker-confirmed-halted',receipt.receipt_proof))
    throw fail('MAX3_LAB_PAIRING_RECEIPT_INVALID',403);
  return true;
}

function ticketFrom(body,configured,now,confirm) {
  const keys=confirm?[...fields,'confirmation']:fields;
  if (!body || typeof body!=='object' || Array.isArray(body) ||
      Object.keys(body).length!==keys.length || keys.some(k=>!Object.hasOwn(body,k)))
    throw fail('MAX3_LAB_PAIRING_REQUEST_INVALID');
  validate(body,now);
  for(const name of fields.filter(k=>k!=='nonce')) {
    if(body[name]!==configured[name]) throw fail('MAX3_LAB_PAIRING_SCOPE_MISMATCH',403);
  }
  return body;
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

export function createLabPairingService({labDb,configured,secret,now=()=>Date.now()}={}) {
  // Trusted composition only; never take a database binding or secret from an
  // HTTP caller. No fallback to env.DB or to the production pair-code table.
  if (!labDb || typeof labDb.prepare!=='function' || typeof labDb.batch!=='function')
    throw fail('MAX3_LAB_PAIRING_DB_REQUIRED',503);
  return {
    async prove(body) {
      const t=ticketFrom(body,configured,now(),false);
      return {ok:true,schema:SCHEMA,proof:hex(await sign(secret,t,'worker-proof'))};
    },
    async confirm(body) {
      const t=ticketFrom(body,configured,now(),true);
      if(!await verify(secret,t,'device-confirmation',t.confirmation))
        throw fail('MAX3_LAB_PAIRING_CONFIRMATION_INVALID',403);
      const token=base64url(await sign(secret,t,'device-token'));
      const hash=hex(await crypto.subtle.digest('SHA-256',enc.encode(token)));
      const attempt=crypto.randomUUID();
      await prepareTables(labDb);
      const at=now();
      validate(t,at);
      // A receipt and a new halted device are committed together. Existing
      // device IDs, past tickets, including stopped devices, are immutable.
      // No upsert, no implicit unhalt, no permission grant or last heartbeat.
      const results=await labDb.batch([
        labDb.prepare(`INSERT OR IGNORE INTO max3_lab_pairing_receipts
          (pairing_id,device_id,source_sha,nonce,token_hash,confirmed_at,attempt_id)
          SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM computer_devices WHERE id=?)`)
          .bind(t.pairing_id,t.device_id,t.source_sha,t.nonce,hash,at,attempt,t.device_id),
        labDb.prepare(`INSERT INTO computer_devices
          (id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata)
          SELECT device_id,token_hash,'MAX3 Lab','windows','[]','[]',1,confirmed_at,0,?
          FROM max3_lab_pairing_receipts WHERE attempt_id=?`)
          .bind(JSON.stringify({scope:'MAX3_LAB',pairing_id:t.pairing_id,source_sha:t.source_sha,
            allowed_paths:[],remote_access_enabled:false,local_compute_enabled:false}),attempt),
      ]);
      if(results?.[0]?.meta?.changes!==1 || results?.[1]?.meta?.changes!==1)
        throw fail('MAX3_LAB_PAIRING_ALREADY_USED_OR_DEVICE_EXISTS',409);
      return {ok:true,schema:SCHEMA,pairing_id:t.pairing_id,device_id:t.device_id,source_sha:t.source_sha,
        status:'PAIRED_HALTED',activation_allowed:false,receipt_proof:hex(await sign(secret,t,'worker-confirmed-halted'))};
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

// A dedicated pairing-only worker entrypoint, not imported by the main
// worker. Configure a separate local D1 binding LAB_DB on the isolated VM.
// The peer is pinned to the exact loopback origin. Running this module with
// a remote production binding is not qualified and must not be done.
export default {
  async fetch(request,env={}) {
    const reply=(value,status=200)=>Response.json(value,{status,headers:{'cache-control':'no-store'}});
    try {
      if(env.MAX3_LAB_PAIRING_ENABLED!=='true' || 'DB' in env ||
          'MELITURGOS_USER' in env || 'MELITURGOS_PASSWORD' in env)
        throw fail('MAX3_LAB_PAIRING_ISOLATED_RUNTIME_REQUIRED',503);
      const url=new URL(request.url);
      if(url.origin!==ORIGIN || url.search || request.method!=='POST' ||
          !['/api/max3/lab/pairing/proof','/api/max3/lab/pairing/confirm'].includes(url.pathname))
        throw fail('MAX3_LAB_PAIRING_ROUTE_REFUSED',404);
      const configured={pairing_id:env.MAX3_LAB_PAIRING_ID,device_id:env.MAX3_LAB_PAIRING_DEVICE_ID,
        source_sha:env.MAX3_LAB_PAIRING_SOURCE_SHA,expires_at:Number(env.MAX3_LAB_PAIRING_EXPIRES_AT)};
      const svc=createLabPairingService({labDb:env.LAB_DB,configured,secret:env.MAX3_LAB_PAIRING_SECRET});
      const body=await readJson(request);
      return reply(await (url.pathname.endsWith('/proof')?svc.prove(body):svc.confirm(body)));
    } catch (error) {
      return reply({ok:false,code:error?.code&&/^MAX3_LAB_PAIRING_[A-Z_]+$/.test(error.code)?error.code:'MAX3_LAB_PAIRING_FAILED'},
        Number.isInteger(error?.status)?error.status:503);
    }
  },
};
