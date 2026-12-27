// Laboratory command wire proof. Separate from pairing/status credentials and
// from the owner/command authority fence. This module never starts a listener,
// dispatches a command, reads a secret store, or enables the laboratory.
import { LAB_DEVICE_ID } from './lab-device-identity.js';

export const LAB_COMMAND_ORIGIN = 'http://127.0.0.1:17693';
export const LAB_COMMAND_SCHEMA = 'mel.max3.lab-command-transport/v1';
export const LAB_COMMAND_TTL_MS = 30_000;
const HEX64 = /^[a-f0-9]{64}$/;
const HEX32 = /^[a-f0-9]{32}$/;
const SHA = /^[a-f0-9]{40}$/;
const enc = new TextEncoder();
const fields = ['lab_id','pairing_id','device_id','source_sha','key_id'];
const readRoutes = new Set(['/api/computer/v1/commands','/api/computer/v1/lab-ready']);
const writeRoutes = new Set(['/api/computer/v1/heartbeat','/api/computer/v1/result']);
const controlRoute = /^\/api\/computer\/v1\/control-state\?command_id=[A-Za-z0-9._~-]{1,128}$/;
const LIMIT = 2_097_152;
const matches = (v, pattern) => typeof v === 'string' && pattern.exec(v)?.[0]===v;
const nonzero = (v, pattern) => matches(v,pattern) && !/^0+$/.test(v);
function refuse(code) { throw Object.assign(new Error(code),{code}); }
function exact(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype,null].includes(Object.getPrototypeOf(value)) &&
    Reflect.ownKeys(value).length === keys.length && keys.every(k=>Object.hasOwn(value,k) &&
      Object.hasOwn(Object.getOwnPropertyDescriptor(value,k),'value'));
}
function scope(binding) {
  if (!exact(binding,fields) || !nonzero(binding.lab_id,HEX64) || !nonzero(binding.pairing_id,HEX32) ||
      !matches(binding.device_id,LAB_DEVICE_ID) ||
      !nonzero(binding.source_sha,SHA) || !nonzero(binding.key_id,HEX32))
    refuse('MAX3_LAB_COMMAND_SCOPE_INVALID');
  return fields.map(k=>binding[k]);
}
function pinScope(binding) { scope(binding); const pinned=Object.freeze({...binding}); scope(pinned); return pinned; }
function bytes(hex) { return Uint8Array.from(hex.match(/../g),part=>parseInt(part,16)); }
function hex(value) { return Array.from(new Uint8Array(value),b=>b.toString(16).padStart(2,'0')).join(''); }
function payload(value) {
  if (!(value instanceof Uint8Array) || value.byteLength>LIMIT) refuse('MAX3_LAB_COMMAND_BODY_INVALID');
  // Copy before asynchronous hashing: callers cannot mutate the verified bytes.
  return new Uint8Array(value);
}
async function digest(value) { return hex(await crypto.subtle.digest('SHA-256',value)); }
async function macKey(secret) {
  if (!nonzero(secret,HEX64)) refuse('MAX3_LAB_COMMAND_KEY_INVALID');
  return crypto.subtle.importKey('raw',bytes(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
}
function requestShape(request, now, body) {
  if (!exact(request,['nonce','issued_at','method','path','body_sha256','proof']) ||
      !nonzero(request.nonce,HEX64) || !Number.isSafeInteger(request.issued_at) ||
      !Number.isSafeInteger(now) || request.issued_at<=0 || request.issued_at>now ||
      now-request.issued_at>LAB_COMMAND_TTL_MS ||
      typeof request.path!=='string' || !matches(request.proof,HEX64) ||
      !matches(request.body_sha256,HEX64))
    refuse('MAX3_LAB_COMMAND_REQUEST_INVALID');
  const read = request.method==='GET' && (readRoutes.has(request.path)||matches(request.path,controlRoute));
  const write = request.method==='POST' && writeRoutes.has(request.path);
  if ((!read&&!write)||(read&&body.length!==0)||(write&&body.length===0))
    refuse('MAX3_LAB_COMMAND_ROUTE_INVALID');
}
function requestTranscript(binding,req) {
  return [LAB_COMMAND_SCHEMA, LAB_COMMAND_ORIGIN, 'request', ...scope(binding),req.nonce,
    req.issued_at,req.method,req.path,req.body_sha256];
}
function encoded(transcript) { return enc.encode(JSON.stringify(transcript)); }
async function sign(secret, transcript) {
  return hex(await crypto.subtle.sign('HMAC',await macKey(secret),encoded(transcript)));
}
async function verify(secret, transcript, proof) {
  return matches(proof,HEX64) &&
    crypto.subtle.verify('HMAC',await macKey(secret),bytes(proof),encoded(transcript));
}
export async function makeLabCommandRequest({binding,secret,nonce,method,path,body,now=Date.now()}={}) {
  const pinned=pinScope(binding), b=payload(body);
  const req={nonce,issued_at:now,method,path,body_sha256:await digest(b),proof:'0'.repeat(64)};
  requestShape(req,now,b);
  return {...req,proof:await sign(secret,requestTranscript(pinned,req))};
}
async function validateRequest({binding,secret,request,body,now}) {
  const b=payload(body);
  requestShape(request,now,b);
  const req={...request};
  requestShape(req,now,b);
  if (await digest(b)!==req.body_sha256 || !await verify(secret,requestTranscript(binding,req),req.proof))
    refuse('MAX3_LAB_COMMAND_REQUEST_PROOF_INVALID');
  return {request:req,body:b};
}
// A valid HMAC is not owner authorization. An independently provisioned
// persistent store MUST claim the nonce once, atomically, before dispatch.
// Its claim is scoped to the key-generation and must survive process restart.
// Never roll the claim back after uncertain execution; reconcile the command.
export async function authenticateLabCommandRequest({binding,secret,request,body,method,path,claimNonce,now,clock=now===undefined?Date.now:()=>now}={}) {
  const pinned=pinScope(binding);
  const checked=await validateRequest({binding:pinned,secret,request,body,now:clock()});
  if(method!==checked.request.method||path!==checked.request.path)
    refuse('MAX3_LAB_COMMAND_HTTP_CONTEXT_MISMATCH');
  requestShape(checked.request,clock(),checked.body);
  const nonce=Object.freeze({...pinned,nonce:checked.request.nonce,issued_at:checked.request.issued_at});
  if (typeof claimNonce!=='function' || await claimNonce(nonce)!==true)
    refuse('MAX3_LAB_COMMAND_NONCE_REFUSED');
  requestShape(checked.request,clock(),checked.body);
  return {request:Object.freeze(checked.request),body:checked.body,owner_authorized:false};
}
function responseShape(response) {
  if (!exact(response,['status','body_sha256','proof']) ||
      !Number.isSafeInteger(response.status)||response.status<200||response.status>599||
      response.status>=300&&response.status<400 ||
      !matches(response.body_sha256,HEX64) ||
      !matches(response.proof,HEX64))
    refuse('MAX3_LAB_COMMAND_RESPONSE_INVALID');
}
function responseTranscript(binding,req,res) {
  return [LAB_COMMAND_SCHEMA,LAB_COMMAND_ORIGIN,'response',...scope(binding),req.nonce,
    req.issued_at,req.method,req.path,req.body_sha256,req.proof,res.status,res.body_sha256];
}
export async function makeLabCommandResponse({binding,secret,request,requestBody,status,body,now=Date.now()}={}) {
  const pinned=pinScope(binding), b=payload(body);
  const verified=await validateRequest({binding:pinned,secret,request,body:requestBody,now});
  const res={status,body_sha256:await digest(b),proof:'0'.repeat(64)};
  responseShape(res);
  return {...res,proof:await sign(secret,responseTranscript(pinned,verified.request,res))};
}
export async function verifyLabCommandResponse({binding,secret,request,requestBody,response,status,body,now=Date.now()}={}) {
  const pinned=pinScope(binding), b=payload(body);
  responseShape(response); const res={...response}; responseShape(res);
  if(status!==res.status)refuse('MAX3_LAB_COMMAND_HTTP_CONTEXT_MISMATCH');
  const verified=await validateRequest({binding:pinned,secret,request,body:requestBody,now});
  if (await digest(b)!==res.body_sha256 || !await verify(secret,responseTranscript(pinned,verified.request,res),res.proof))
    refuse('MAX3_LAB_COMMAND_RESPONSE_PROOF_INVALID');
  return {status:res.status,body:b};
}

// Explicit schema for the future independently provisioned command database.
// There is no implicit DDL or fallback to the pairing/production databases.
export const LAB_COMMAND_NONCE_TABLE_SQL = `CREATE TABLE max3_lab_command_nonces(
  lab_id TEXT NOT NULL, pairing_id TEXT NOT NULL, device_id TEXT NOT NULL,
  source_sha TEXT NOT NULL, key_id TEXT NOT NULL, nonce TEXT NOT NULL, issued_at INTEGER NOT NULL,
  PRIMARY KEY(lab_id,pairing_id,device_id,source_sha,key_id,nonce)
) WITHOUT ROWID`;

// Only an already admitted command DB may be supplied. Require a separate
// identity marker and scope in the very INSERT, not only a preceding check.
export function createLabCommandNonceClaim({db,binding}={}) {
  const pinned=pinScope(binding);
  if (!db || typeof db.prepare!=='function') refuse('MAX3_LAB_COMMAND_DB_REQUIRED');
  return async function claim(record) {
    if (!exact(record,[...fields,'nonce','issued_at']) || fields.some(k=>record[k]!==pinned[k]) ||
        !nonzero(record.nonce,HEX64)||!Number.isSafeInteger(record.issued_at)||record.issued_at<=0)
      return false;
    const result=await db.prepare(`INSERT INTO max3_lab_command_nonces
      (lab_id,pairing_id,device_id,source_sha,key_id,nonce,issued_at)
      SELECT ?,?,?,?,?,?,? WHERE EXISTS (
        SELECT 1 FROM max3_lab_database_identity WHERE singleton=1 AND lab_id=? AND
        scope='MAX3_LAB_COMMAND_ONLY' AND source_sha=?
      ) ON CONFLICT DO NOTHING`).bind(...fields.map(k=>pinned[k]),record.nonce,record.issued_at,
        pinned.lab_id,pinned.source_sha).run();
    return result?.meta?.changes===1;
  };
}
