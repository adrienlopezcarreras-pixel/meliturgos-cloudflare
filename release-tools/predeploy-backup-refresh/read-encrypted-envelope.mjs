// Independent reader for compact V1 envelopes emitted by both backup writers.
// Plaintext stays in a private temporary file until both hashes and GCM agree.
// The consumer must still verify parsed snapshot identity and canonical manifest.
import { createDecipheriv, createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stableStringify } from '../../src/resilience/recovery-bundle.js';
import { ENCRYPTED_BACKUP_SCHEMA, ENCRYPTED_BACKUP_ALGORITHM } from '../../src/backup/encrypted-backup-storage.js';
const META_LIMIT=64*1024, CHUNK=256*1024, MAX_BYTES=4*1024**3;
const marker=Buffer.from(',"ciphertext_b64":"');
const fail=code=>{throw Object.assign(Error(code),{code});};
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
async function writeAll(handle,buffer){
 for(let offset=0;offset<buffer.length;){
  const {bytesWritten}=await handle.write(buffer,offset,buffer.length-offset,null);
  if(!bytesWritten)fail('ISOLATED_DECRYPT_SHORT_WRITE');offset+=bytesWritten;
 }
}
function parseMeta(prefix,suffix,keyId){
 let header,tail;
 try{
  const decoder=new TextDecoder('utf-8',{fatal:true});
  header=JSON.parse(decoder.decode(prefix)+'}');
  tail=JSON.parse('{'+decoder.decode(suffix));
 }catch{fail('ISOLATED_ENVELOPE_INVALID');}
 const expectedHeader={schema:ENCRYPTED_BACKUP_SCHEMA,algorithm:ENCRYPTED_BACKUP_ALGORITHM,key_id:keyId,iv_b64:header?.iv_b64};
 const aad=tail?.aad;
 const expectedAad={schema:ENCRYPTED_BACKUP_SCHEMA,algorithm:ENCRYPTED_BACKUP_ALGORITHM,key_id:keyId,snapshot_id:aad?.snapshot_id,snapshot_schema:aad?.snapshot_schema,integrity_sha256:aad?.integrity_sha256};
 const expectedTail={plaintext_sha256:tail?.plaintext_sha256,ciphertext_sha256:tail?.ciphertext_sha256,aad:expectedAad};
 if(!prefix.equals(Buffer.from(JSON.stringify(expectedHeader).slice(0,-1)))||
    !suffix.equals(Buffer.from(JSON.stringify(expectedTail).slice(1)))||
    typeof aad?.snapshot_id!=='string'||!aad.snapshot_id||aad.snapshot_id.length>160||
    typeof aad?.snapshot_schema!=='string'||!aad.snapshot_schema||aad.snapshot_schema.length>120||
    !hex(aad?.integrity_sha256)||!hex(tail?.plaintext_sha256)||!hex(tail?.ciphertext_sha256)||
    typeof header?.iv_b64!=='string'||!/^[A-Za-z0-9+/]{16}$/.test(header.iv_b64))fail('ISOLATED_ENVELOPE_INVALID');
 return {iv:Buffer.from(header.iv_b64,'base64'),aad:expectedAad,plainHash:tail.plaintext_sha256,cipherHash:tail.ciphertext_sha256};
}
export async function withAuthenticatedBackupPlaintext({filePath,keyBytes,keyId,maxBytes=MAX_BYTES,consume}={}){
 if(typeof filePath!=='string'||typeof consume!=='function'||!(keyBytes instanceof Uint8Array)||keyBytes.length!==32||
    typeof keyId!=='string'||!keyId||keyId.length>200||!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>MAX_BYTES)fail('ISOLATED_DECRYPT_ARGUMENT_INVALID');
 const directory=await mkdtemp(join(tmpdir(),'mel-authenticated-restore-'));
 const cipherPath=join(directory,'cipher.bin'),plainPath=join(directory,'plain.json');
 try{
  let phase='prefix',prefix=Buffer.alloc(0),suffix=Buffer.alloc(0),carry='',total=0,cipherBytes=0,padded=false;
  const cipherHash=createHash('sha256');
  const output=await open(cipherPath,'wx',0o600);
  async function decode(bytes,final=false){
   // latin1 preserves high bits: reject non-ASCII rather than masking them.
   const text=carry+bytes.toString('latin1');
   if(/[^A-Za-z0-9+/=]/.test(text)||padded&&text.length)fail('ISOLATED_ENVELOPE_BASE64_INVALID');
   const count=final?text.length:text.length-text.length%4;
   if(final&&count%4)fail('ISOLATED_ENVELOPE_BASE64_INVALID');
   const part=text.slice(0,count);carry=text.slice(count);
   if(part.includes('=')){
    if(!/^[A-Za-z0-9+/]*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)$/.test(part)||carry.length)fail('ISOLATED_ENVELOPE_BASE64_INVALID');
    padded=true;
   }
   if(part.length){
    const raw=Buffer.from(part,'base64');
    if(raw.toString('base64')!==part)fail('ISOLATED_ENVELOPE_BASE64_INVALID');
    cipherBytes+=raw.length;cipherHash.update(raw);await writeAll(output,raw);
   }
  }
  async function body(bytes){
   const end=bytes.indexOf(34);
   if(end<0){await decode(bytes);return;}
   await decode(bytes.subarray(0,end),true);phase='suffix';suffix=bytes.subarray(end+1);
   if(suffix.length>META_LIMIT)fail('ISOLATED_ENVELOPE_METADATA_LIMIT');
  }
  try{
   for await(const chunk of createReadStream(filePath,{highWaterMark:CHUNK})){
    total+=chunk.length;if(total>maxBytes)fail('ISOLATED_ENVELOPE_SIZE_LIMIT');
    if(phase==='prefix'){
     const combined=Buffer.concat([prefix,chunk]);const index=combined.indexOf(marker);
     if(index<0){if(combined.length>META_LIMIT)fail('ISOLATED_ENVELOPE_METADATA_LIMIT');prefix=combined;continue;}
     if(index>META_LIMIT)fail('ISOLATED_ENVELOPE_METADATA_LIMIT');
     prefix=combined.subarray(0,index);phase='body';await body(combined.subarray(index+marker.length));
    }else if(phase==='body'){await body(chunk);}
    else{if(suffix.length+chunk.length>META_LIMIT)fail('ISOLATED_ENVELOPE_METADATA_LIMIT');suffix=Buffer.concat([suffix,chunk]);}
   }
  }finally{await output.close();}
  if(phase!=='suffix'||carry||cipherBytes<16||suffix[0]!==44)fail('ISOLATED_ENVELOPE_TRUNCATED');
  const metadata=parseMeta(prefix,suffix.subarray(1),keyId);
  if(cipherHash.digest('hex')!==metadata.cipherHash)fail('ISOLATED_CIPHERTEXT_HASH_MISMATCH');
  const input=await open(cipherPath,'r');const tag=Buffer.alloc(16);
  try{const read=await input.read(tag,0,16,cipherBytes-16);if(read.bytesRead!==16)fail('ISOLATED_ENVELOPE_TRUNCATED');}finally{await input.close();}
  const decipher=createDecipheriv('aes-256-gcm',keyBytes,metadata.iv,{authTagLength:16});
  decipher.setAAD(Buffer.from(stableStringify(metadata.aad)));decipher.setAuthTag(tag);
  const plaintextHash=createHash('sha256');let plainBytes=0;
  const plain=await open(plainPath,'wx',0o600);
  async function writePlain(chunk){plaintextHash.update(chunk);plainBytes+=chunk.length;await writeAll(plain,chunk);}
  try{
   if(cipherBytes>16)for await(const chunk of createReadStream(cipherPath,{start:0,end:cipherBytes-17,highWaterMark:CHUNK}))await writePlain(decipher.update(chunk));
   let final;try{final=decipher.final();}catch{fail('ISOLATED_GCM_AUTHENTICATION_FAILED');}
   await writePlain(final);
  }finally{await plain.close();}
  if(plainBytes!==cipherBytes-16||plaintextHash.digest('hex')!==metadata.plainHash)fail('ISOLATED_PLAINTEXT_HASH_MISMATCH');
  await rm(cipherPath);
  return await consume({filePath:plainPath,bytes:plainBytes,authenticated:true,aad:metadata.aad,plaintext_sha256:metadata.plainHash,ciphertext_sha256:metadata.cipherHash});
 }finally{await rm(directory,{recursive:true,force:true});}
}
