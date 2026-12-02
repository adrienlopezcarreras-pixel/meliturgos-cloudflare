// R2 storage adapter for VIA ONE checkpoints. No bucket provisioning,
// public links, deployment, or deletion. Développé par Adrien Lopez.
const KEY=/^via-one\/checkpoints\/v1\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\/[a-f0-9]{64}$/;
const MAX=8*1024*1024;
const check=(ok,code)=>{if(!ok)throw Object.assign(new Error(code),{code});};
export function createR2CheckpointStore(bucket){
  check(bucket&&typeof bucket.put==='function'&&typeof bucket.get==='function','VIA_SYNC_BUCKET_REQUIRED');
  return Object.freeze({
    async putIfAbsent(key,bytes,hash){
      check(typeof key==='string'&&KEY.test(key)&&key.endsWith('/'+hash)&&/^[a-f0-9]{64}$/.test(hash)&&bytes instanceof Uint8Array&&bytes.byteLength<=MAX,'VIA_SYNC_BUCKET_INPUT_INVALID');
      const result=await bucket.put(key,bytes,{
        onlyIf:new Headers({'If-None-Match':'*'}),
        sha256:hash,
        httpMetadata:{contentType:'application/octet-stream',cacheControl:'private, no-store'}
      });
      return {created:result!==null};
    },
    async get(key,size){
      check(typeof key==='string'&&KEY.test(key)&&Number.isSafeInteger(size)&&size>=0&&size<=MAX,'VIA_SYNC_BUCKET_INPUT_INVALID');
      const obj=await bucket.get(key);
      if(!obj)return null;
      if(obj.size!==size||typeof obj.arrayBuffer!=='function'){
        if(obj.body&&typeof obj.body.cancel==='function')await obj.body.cancel();
        return null;
      }
      return new Uint8Array(await obj.arrayBuffer());
    }
  });
}
