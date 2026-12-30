import { receiptBytes,receiptSha256,sameReceiptKeys,verifyIndependentSignature,checkReceiptLifetime } from '../security/independent-signed-receipt.js';

const DOMAIN='mel.legacy-promotion.qualification/v1';
const SHA=/^[a-f0-9]{40}$/;const HEX=/^[a-f0-9]{64}$/;
const FIELDS=['schema','key_sha256','repository','branch','base_sha','candidate_sha','ci_run_id','ci_run_attempt','owner_control_version','owner_control_revision','review_sha256','security_sha256','provenance_sha256','rollback_sha256','issued_at','expires_at','signature'];
const fail=code=>{throw Object.assign(new Error(code),{code,status:409});};
export function legacyPromotionSigningTuple(p){
 return [DOMAIN,p.key_sha256,p.repository,p.branch,p.base_sha,p.candidate_sha,p.ci_run_id,p.ci_run_attempt,
   p.owner_control_version,p.owner_control_revision,p.review_sha256,p.security_sha256,p.provenance_sha256,p.rollback_sha256,p.issued_at,p.expires_at];
}
const positive=n=>Number.isSafeInteger(n)&&n>0;
// Qualification-only. A signature and CI identity are not a consumed owner
// grant or release receipt; production retirement and STOP are not altered.
export async function verifyLegacyPromotionQualification({proof,context,ci,control,jwk,keySha256,now=Date.now()}={}){
 if(!sameReceiptKeys(proof,FIELDS)||proof.schema!==DOMAIN||!HEX.test(keySha256||'')||proof.key_sha256!==keySha256||
    !context||proof.repository!==context.repository||proof.branch!==context.branch||proof.branch!=='candidate/mel-clean-autonomy'||
    !SHA.test(proof.base_sha||'')||!SHA.test(proof.candidate_sha||'')||proof.base_sha===proof.candidate_sha||
    proof.base_sha!==context.base_sha||proof.candidate_sha!==context.candidate_sha||
    ![proof.ci_run_id,proof.ci_run_attempt,proof.owner_control_version,proof.owner_control_revision].every(positive)||
    ![proof.review_sha256,proof.security_sha256,proof.provenance_sha256,proof.rollback_sha256].every(x=>HEX.test(x||'')))
   fail('LEGACY_PROMOTION_PROOF_MISMATCH');
 if(control?.max_autonomy!==true||control.paused!==false||control.owner_stopped!==false||
    control.max2_delivery!=='LEGACY'||control.owner_control_version!==proof.owner_control_version||
    control.updated_at!==proof.owner_control_revision)fail('LEGACY_PROMOTION_OWNER_CONTROL_BLOCKED');
 if(ci?.id!==proof.ci_run_id||ci.run_attempt!==proof.ci_run_attempt||
    ci.repository?.full_name!==proof.repository||ci.head_repository?.full_name!==proof.repository||
    ci.head_branch!==proof.branch||ci.head_sha!==proof.candidate_sha||ci.path!=='.github/workflows/full-candidate-ci.yml'||
    ci.status!=='completed'||ci.conclusion!=='success')fail('LEGACY_PROMOTION_CI_MISMATCH');
 checkReceiptLifetime(proof.issued_at,proof.expires_at,now,5*60_000);
 await verifyIndependentSignature({jwk,expectedKeySha256:keySha256,tuple:legacyPromotionSigningTuple(proof),signature:proof.signature});
 return {status:'QUALIFICATION_RECEIPT_VERIFIED',proof_sha256:await receiptSha256(receiptBytes([...legacyPromotionSigningTuple(proof),proof.signature])),
   candidate_sha:proof.candidate_sha,ci_run_id:proof.ci_run_id,promotion_allowed:false,release_allowed:false};
}
