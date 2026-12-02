// VIA ONE — local file ports for desktop hosts. Développé par Adrien Lopez.
// Paths must be selected by the authenticated host/user, never by a remote manifest.
import { open, mkdtemp, link, rm, realpath, stat } from 'node:fs/promises';
import { dirname, basename, join, resolve } from 'node:path';

const check=(ok,code)=>{if(!ok)throw Object.assign(new Error(code),{code});};
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
export async function openCheckpointSource(path){
  const h=await open(path,'r');
  try{
    const initial=await h.stat({bigint:true});
    check(initial.isFile()&&initial.size>0n&&initial.size<=1073741824n,'VIA_LOCAL_SOURCE_INVALID');
    let closed=false;
    const size=Number(initial.size);
    async function unchanged(){
      check(!closed&&same(initial,await h.stat({bigint:true})),'VIA_LOCAL_SOURCE_CHANGED');
    }
    return Object.freeze({
      size,
      assertUnchanged:unchanged,
      async read(offset,length){
        check(Number.isSafeInteger(offset)&&Number.isSafeInteger(length)&&offset>=0&&length>0&&length<=4194304&&offset+length<=size,'VIA_LOCAL_READ_RANGE_INVALID');
        await unchanged();
        const bytes=new Uint8Array(length);let done=0;
        while(done<length){
          const r=await h.read(bytes,done,length-done,offset+done);
          check(r.bytesRead>0,'VIA_LOCAL_SOURCE_CHANGED');done+=r.bytesRead;
        }
        await unchanged();return bytes;
      },
      async close(){if(!closed){closed=true;await h.close();}}
    });
  }catch(e){await h.close();throw e;}
}
export function createAtomicCheckpointSink(destination){
  check(typeof destination==='string'&&destination.length>0&&basename(destination)!=='.'&&basename(destination)!=='..','VIA_LOCAL_DESTINATION_INVALID');
  const target=resolve(destination);let directory,handle,temp,expected=0,written=0,phase='new',finalPath;
  async function cleanup(){
    if(handle){await handle.close();handle=null;}
    if(directory){await rm(directory,{recursive:true,force:true});directory=null;}
  }
  return Object.freeze({
    async begin({size}){
      check(phase==='new'&&Number.isSafeInteger(size)&&size>0&&size<=1073741824,'VIA_LOCAL_SINK_INVALID');
      phase='staging';expected=size;
      const parent=await realpath(dirname(target));
      check((await stat(parent)).isDirectory(),'VIA_LOCAL_DESTINATION_INVALID');
      finalPath=join(parent,basename(target));
      directory=await mkdtemp(join(parent,'.via-stage-'));
      temp=join(directory,'checkpoint.part');
      handle=await open(temp,'wx',0o600);
    },
    async write(offset,bytes){
      check(phase==='staging'&&handle&&offset===written&&bytes instanceof Uint8Array&&bytes.length>0&&bytes.length<=4194304&&written+bytes.length<=expected,'VIA_LOCAL_WRITE_INVALID');
      let done=0;
      while(done<bytes.length){
        const r=await handle.write(bytes,done,bytes.length-done,written+done);
        check(r.bytesWritten>0,'VIA_LOCAL_WRITE_FAILED');done+=r.bytesWritten;
      }
      written+=done;
    },
    async commit(){
      check(phase==='staging'&&handle&&written===expected,'VIA_LOCAL_INCOMPLETE');
      await handle.sync();await handle.close();handle=null;
      // Same-filesystem hard-link publishes atomically and fails if target exists.
      // No rename fallback: some platforms overwrite on rename.
      await link(temp,finalPath);
      phase='committed';
      try{await cleanup();}catch{ /* published file remains valid; host must sweep staging remnants */ }
    },
    async abort(){
      if(phase==='committed')return;
      phase='aborted';await cleanup();
    }
  });
}
