import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DevJobWorkDagStore } from '../src/work/work-dag.js';
// Single authorized host writer; never use this adapter for concurrent workers.
export function createLocalCheckpointStore(root, jobId) {
 if (!path.isAbsolute(root) || !/^[a-zA-Z0-9_-]{1,128}$/.test(jobId)) throw new Error('LOCAL_CHECKPOINT_CONFIG_INVALID');
 const file=path.join(root,jobId+'.json');
 const repo={async get(id){try{return {id,result_json:JSON.parse(await fs.readFile(file,'utf8'))}}catch(e){if(e.code==='ENOENT')return {id,result_json:{}};throw e}},async update(id,{result_json}){
 await fs.mkdir(root,{recursive:true}); const tmp=file+'.'+randomUUID()+'.tmp';
 try{const h=await fs.open(tmp,'wx',0o600);try{await h.writeFile(JSON.stringify(result_json));await h.sync()}finally{await h.close()}await fs.rename(tmp,file)}finally{await fs.rm(tmp,{force:true})}
 }};
 return new DevJobWorkDagStore(repo,jobId);
}