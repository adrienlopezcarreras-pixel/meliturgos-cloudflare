// VIA ONE — local staged artifact inspection. Développé par Adrien Lopez.
import { createHash } from 'node:crypto';
import { openCheckpointSource } from './node-checkpoint-files.js';

// Path must be selected by the trusted host in its private staging directory.
// This port does not download, extract, install or execute any file.
export function createStagedArtifactInspector(path){
 return Object.freeze({
  async inspect(){
   const source=await openCheckpointSource(path);
   try{
    const hash=createHash('sha256');
    for(let offset=0;offset<source.size;offset+=4194304){
     hash.update(await source.read(offset,Math.min(4194304,source.size-offset)));
    }
    await source.assertUnchanged();
    return {size:source.size,sha256:hash.digest('hex')};
   }finally{await source.close();}
  }
 });
}
