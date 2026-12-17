import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createLocalCheckpointStore} from '../scripts/core-local-checkpoint.mjs';
import {createWorkDag} from '../src/work/work-dag.js';
test('local checkpoint survives new store instance and rejects corrupt data',async()=>{const root=await fs.mkdtemp(path.join(os.tmpdir(),'core-checkpoint-'));try{const s=createLocalCheckpointStore(root,'job');assert.equal(await s.load(),null);await s.save(createWorkDag({jobId:'job',goal:'local',nodes:[{id:'one',kind:'TASK',idempotent:true}]}));assert.equal((await createLocalCheckpointStore(root,'job').load()).job_id,'job');await fs.writeFile(path.join(root,'job.json'),'broken');await assert.rejects(s.load());assert.throws(()=>createLocalCheckpointStore(root,'../bad'));}finally{await fs.rm(root,{recursive:true,force:true})}});