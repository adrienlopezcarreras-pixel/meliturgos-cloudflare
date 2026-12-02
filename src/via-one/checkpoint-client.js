// VIA ONE — resumable checkpoint client. Développé par Adrien Lopez.
// Transport and local filesystem ports are trusted host adapters, not user input.
import { CHUNK_BYTES, MAX_CHUNKS, CHUNK_FORMAT, normalizeChunkManifest } from './chunked-checkpoint-sync.js';
import { sha256Bytes } from './checkpoint-sync.js';
import { normalizeProjectMutation } from './project-hub.js';

const HEX=/^[a-f0-9]{64}$/;
const ID=/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const check=(ok,code)=>{if(!ok)throw Object.assign(new Error(code),{code});};
const hex=x=>typeof x==='string'&&HEX.test(x);
function abort(signal){check(!signal?.aborted,'VIA_TRANSFER_CANCELLED');}
async function readVerified(source,offset,size,digest,expected){
  const value=await source.read(offset,size);
  check(value instanceof Uint8Array&&value.length===size,'VIA_TRANSFER_SOURCE_SIZE_CHANGED');
  const bytes=Uint8Array.from(value),hash=await digest(bytes);
  check(hex(hash)&&(expected===undefined||hash===expected),'VIA_TRANSFER_SOURCE_CHANGED');
  return {bytes,hash};
}
async function identify(input,digest){
  const manifest=normalizeChunkManifest(input);
  const root=await digest(Uint8Array.from(JSON.stringify(manifest),c=>c.charCodeAt(0)));
  check(hex(root),'VIA_TRANSFER_DIGEST_INVALID');
  return {manifest,root};
}
export function createCheckpointClient({transport,digest=sha256Bytes}={}){
  check(transport&&['status','uploadBlock','publish','restoreManifest','restoreBlock'].every(k=>typeof transport[k]==='function')&&typeof digest==='function','VIA_TRANSFER_CLIENT_CONFIG_INVALID');
  async function upload(mutation,source,format,{signal,onProgress=()=>{}}={}){
    const m=normalizeProjectMutation(mutation);
    check(m.draft.checkpoint===null&&source&&Number.isSafeInteger(source.size)&&source.size>0&&source.size<=CHUNK_BYTES*MAX_CHUNKS&&typeof source.read==='function'&&typeof source.assertUnchanged==='function'&&typeof format==='string'&&ID.test(format)&&format!==CHUNK_FORMAT,'VIA_TRANSFER_UPLOAD_INVALID');
    abort(signal);
    await source.assertUnchanged();
    const size=source.size,chunks=[];
    for(let offset=0;offset<size;offset+=CHUNK_BYTES){
      abort(signal);
      const n=Math.min(CHUNK_BYTES,size-offset),r=await readVerified(source,offset,n,digest);
      chunks.push({size:n,sha256:r.hash});
    }
    await source.assertUnchanged();
    const {manifest,root}=await identify({schema:CHUNK_FORMAT,format,size,chunks},digest);
    let receivedBytes=0,uploadedBytes=0;
    for(let offset=0;offset<chunks.length;offset+=32){
      abort(signal);
      const end=Math.min(offset+32,chunks.length);
      const page=await transport.status(m.project_id,manifest,{offset,limit:32});
      check(page&&page.root===root&&page.total===chunks.length&&page.next_offset===(end<chunks.length?end:null)&&Array.isArray(page.received)&&Array.isArray(page.missing),'VIA_TRANSFER_STATUS_INVALID');
      const indices=[...page.received,...page.missing];
      check(indices.length===end-offset&&new Set(indices).size===indices.length&&indices.every(i=>Number.isInteger(i)&&i>=offset&&i<end),'VIA_TRANSFER_STATUS_INVALID');
      for(const i of page.received)receivedBytes+=chunks[i].size;
      for(const i of page.missing){
        abort(signal);
        const c=chunks[i],r=await readVerified(source,i*CHUNK_BYTES,c.size,digest,c.sha256);
        await source.assertUnchanged();
        const ack=await transport.uploadBlock(m.project_id,manifest,i,r.bytes);
        check(ack&&ack.state==='block_verified'&&ack.root===root&&ack.index===i,'VIA_TRANSFER_ACK_INVALID');
        uploadedBytes+=c.size;receivedBytes+=c.size;
        onProgress({phase:'upload',verifiedBytes:receivedBytes,totalBytes:size});
      }
    }
    check(receivedBytes===size,'VIA_TRANSFER_INCOMPLETE');
    abort(signal);
    await source.assertUnchanged();
    const result=await transport.publish(m,manifest);
    check(result&&['saved','replayed','revision_conflict','operation_conflict'].includes(result.state),'VIA_TRANSFER_PUBLISH_INVALID');
    if(result.state==='saved'||result.state==='replayed'){
      const p=result.project,c=p?.draft?.checkpoint;
      check(p?.project_id===m.project_id&&p?.operation_id===m.operation_id&&p?.revision===m.expected_revision+1&&c?.sha256===root&&c?.object_id==='sha256-'+root&&c?.format===CHUNK_FORMAT,'VIA_TRANSFER_PUBLISH_INVALID');
    }
    return {state:result.state,root,uploadedBytes,totalBytes:size,result};
  }
  async function download(projectId,sink,{signal,onProgress=()=>{}}={}){
    check(typeof projectId==='string'&&ID.test(projectId)&&sink&&['begin','write','commit','abort'].every(k=>typeof sink[k]==='function'),'VIA_TRANSFER_DOWNLOAD_INVALID');
    abort(signal);
    const head=await transport.restoreManifest(projectId);
    check(head&&Number.isSafeInteger(head.revision)&&head.revision>0&&hex(head.root),'VIA_TRANSFER_HEAD_INVALID');
    const {manifest,root}=await identify(head.manifest,digest);
    check(root===head.root,'VIA_TRANSFER_MANIFEST_INTEGRITY_FAILED');
    const pin={revision:head.revision,root};
    let began=false,committed=false,received=0;
    try{
      abort(signal);
      // The sink must stage privately and atomically publish without overwriting.
      began=true;await sink.begin({projectId,...pin,size:manifest.size,format:manifest.format});
      for(let i=0;i<manifest.chunks.length;i++){
        abort(signal);
        const c=manifest.chunks[i],r=await transport.restoreBlock(projectId,pin,i);
        check(r&&r.revision===pin.revision&&r.root===root&&r.index===i&&r.bytes instanceof Uint8Array&&r.bytes.length===c.size,'VIA_TRANSFER_BLOCK_INVALID');
        const bytes=Uint8Array.from(r.bytes);
        check(await digest(bytes)===c.sha256,'VIA_TRANSFER_BLOCK_INTEGRITY_FAILED');
        await sink.write(received,bytes);
        received+=bytes.length;
        onProgress({phase:'download',verifiedBytes:received,totalBytes:manifest.size});
      }
      check(received===manifest.size,'VIA_TRANSFER_INCOMPLETE');
      abort(signal);
      const finalHead=await transport.restoreManifest(projectId);
      check(finalHead&&finalHead.revision===pin.revision&&finalHead.root===root,'VIA_TRANSFER_REVISION_CHANGED');
      abort(signal);
      await sink.commit();committed=true;
      return {state:'restored',root,revision:pin.revision,size:received,launchable:false};
    }finally{
      if(began&&!committed)await sink.abort();
    }
  }
  return Object.freeze({upload,download});
}
