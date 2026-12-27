// Independent owner approval, distinct from Authenticode and the native RSA
// challenge. Verifier only: never generates an owner key, enables a grant or
// updates a mission. The public pin must be distributed independently.
import {createHash,createPublicKey,verify} from 'node:crypto';
import {nativeAdmissionScope} from './max3-native-supervisor-admission.mjs';

export const LAB_LAUNCH_APPROVAL_SCHEMA='mel.max3.lab-launch-approval/v1';
export const LAB_LAUNCH_APPROVAL_TABLE_SQL=`CREATE TABLE max3_lab_launch_approvals(
 nonce TEXT PRIMARY KEY, approval_sha256 TEXT NOT NULL UNIQUE, command_id TEXT NOT NULL UNIQUE,
 plan_sha256 TEXT NOT NULL, expires_at INTEGER NOT NULL
) STRICT`;
const fields=['schema','scope_sha256','supervisor_public_key_sha256','owner_public_key_sha256','owner_id',
 'repository','base_ref','model_digest','transport_key_sha256','command_id','plan_sha256','nonce','issued_at','expires_at'];
const hex=(s,n)=>typeof s==='string'&&s.length===n&&!/[^a-f0-9]/.test(s)&&!/^0+$/.test(s);
const bounded=(s,n)=>typeof s==='string'&&s.length>0&&s.length<=n&&!/[^\x21-\x7e]/.test(s);
const fail=()=>{throw new Error('MAX3_LAB_OWNER_APPROVAL_REFUSED');};
const hash=s=>createHash('sha256').update(s).digest('hex');
export const labLaunchApprovalTranscript=a=>Buffer.from(JSON.stringify(fields.map(k=>a[k])),'utf8');

export function verifyLabLaunchApproval({approval,binding,configuration,supervisorPin,ownerPublicKeyPem,ownerPublicKeySha256,transportKeySha256}={}){
 const a=approval;
 if(!a||![Object.prototype,null].includes(Object.getPrototypeOf(a))||
    Reflect.ownKeys(a).length!==fields.length+1||
    [...fields,'signature'].some(k=>!Object.hasOwn(a,k)||!Object.hasOwn(Object.getOwnPropertyDescriptor(a,k),'value'))||
    a.schema!==LAB_LAUNCH_APPROVAL_SCHEMA||a.scope_sha256!==nativeAdmissionScope(binding).toString('hex')||
    !hex(supervisorPin,64)||a.supervisor_public_key_sha256!==supervisorPin||
    !hex(ownerPublicKeySha256,64)||a.owner_public_key_sha256!==ownerPublicKeySha256||
    !bounded(a.owner_id,80)||a.owner_id!==configuration?.MEL_PERMISSION_OWNER_ID||
    !bounded(a.repository,256)||a.repository!==configuration?.MEL_GITHUB_REPOSITORY||
    !bounded(a.base_ref,256)||a.base_ref!==configuration?.MEL_GITHUB_BRANCH||
    !hex(a.model_digest,64)||a.model_digest!==configuration?.MAX3_MIMO_MODEL_DIGEST||
    !hex(transportKeySha256,64)||a.transport_key_sha256!==transportKeySha256||
    typeof a.command_id!=='string'||a.command_id.length>128||!a.command_id.length||/[^A-Za-z0-9._~-]/.test(a.command_id)||
    !hex(a.plan_sha256,64)||!hex(a.nonce,64)||!hex(a.signature,128)||
    !Number.isSafeInteger(a.issued_at)||!Number.isSafeInteger(a.expires_at)||
    a.issued_at<=0||a.expires_at<=a.issued_at||a.expires_at-a.issued_at>180000||
    typeof ownerPublicKeyPem!=='string'||ownerPublicKeyPem.length>1024||
    !ownerPublicKeyPem.startsWith('-----BEGIN PUBLIC KEY-----'))fail();
 const now=Date.now(), mono=performance.now();
 if(a.issued_at>now||a.expires_at<=now)fail();
 const key=createPublicKey(ownerPublicKeyPem);
 const transcript=labLaunchApprovalTranscript(a);
 if(key.asymmetricKeyType!=='ed25519'||hash(key.export({type:'spki',format:'der'}))!==ownerPublicKeySha256||
    !verify(null,transcript,key,Buffer.from(a.signature,'hex')))fail();
 // Never extend admission after a wall clock rollback.
 const issuedAt=a.issued_at, expiresAt=a.expires_at, deadline=mono+(expiresAt-now);
 return Object.freeze({id:hash(transcript),nonce:a.nonce,commandId:a.command_id,planSha256:a.plan_sha256,
  scopeSha256:a.scope_sha256,ownerId:a.owner_id,expiresAt,isLive:()=>Date.now()>=issuedAt&&Date.now()<expiresAt&&performance.now()<deadline});
}

// Pre-existing authority and an exact pending plan are required; this write
// only consumes the signed approval and cannot enable the existing authority.
export async function reserveLabLaunchApproval({db,proof,binding,configuration,planJson}){
 if(!proof.isLive()||proof.scopeSha256!==nativeAdmissionScope(binding).toString('hex')||
    proof.ownerId!==configuration.MEL_PERMISSION_OWNER_ID||hash(planJson)!==proof.planSha256)return false;
 const nowSql="(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";
 const result=await db.prepare(`INSERT INTO max3_lab_launch_approvals(nonce,approval_sha256,command_id,plan_sha256,expires_at)
 SELECT ?,?,?,?,? WHERE ?>${nowSql}
 AND EXISTS(SELECT 1 FROM computer_commands WHERE id=? AND device_id=? AND status='PENDING' AND plan_json=?)
 AND EXISTS(SELECT 1 FROM max3_lab_command_admission WHERE singleton=1 AND lab_id=? AND pairing_id=?
 AND device_id=? AND source_sha=? AND key_id=? AND owner_id=? AND enabled=1 AND expires_at>${nowSql}
 AND expires_at>=?)
 ON CONFLICT DO NOTHING`).bind(proof.nonce,proof.id,proof.commandId,proof.planSha256,proof.expiresAt,proof.expiresAt,
 proof.commandId,binding.device_id,planJson,binding.lab_id,binding.pairing_id,binding.device_id,binding.source_sha,binding.key_id,
 configuration.MEL_PERMISSION_OWNER_ID,proof.expiresAt).run();
 return result?.success!==false&&result?.meta?.changes===1&&proof.isLive();
}
