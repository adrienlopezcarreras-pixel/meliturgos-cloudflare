// Offline verification only: accepts no production credentials, changes no state.
// Evidence/key files must be independently acquired by the qualification operator.
import {open} from 'node:fs/promises';
import {verifyLegacyPromotionQualification} from '../src/evolution/legacy-promotion-proof.js';

async function readJson(path,limit=128*1024){
 const file=await open(path,'r');
 try{
  const {size,isFile}=await file.stat().then(s=>({size:s.size,isFile:s.isFile()}));
  if(!isFile||size>limit)throw new Error('QUALIFICATION_INPUT_INVALID');
  const bytes=Buffer.alloc(limit+1);let offset=0;
  while(offset<bytes.length){
   const {bytesRead}=await file.read(bytes,offset,bytes.length-offset,null);
   if(!bytesRead)break;offset+=bytesRead;
  }
  if(offset>limit)throw new Error('QUALIFICATION_INPUT_TOO_LARGE');
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,offset)));
 }finally{await file.close();}
}
try{
 const [evidencePath,trustAnchorPath]=process.argv.slice(2);
 if(process.argv.length!==4)throw new Error('USAGE: verify-legacy-promotion-qualification.mjs EVIDENCE_JSON TRUST_ANCHOR_JSON');
 const evidence=await readJson(evidencePath);
 const anchor=await readJson(trustAnchorPath,4096);
 const result=await verifyLegacyPromotionQualification({
  proof:evidence.proof,context:evidence.context,ci:evidence.ci,control:evidence.control,
  jwk:anchor.jwk,keySha256:anchor.keySha256
 });
 console.log(JSON.stringify(result));
}catch(error){
 console.error(JSON.stringify({status:'QUALIFICATION_REJECTED',code:error.code||'QUALIFICATION_INPUT_OR_VERIFICATION_FAILED',promotion_allowed:false,release_allowed:false}));
 process.exitCode=1;
}
