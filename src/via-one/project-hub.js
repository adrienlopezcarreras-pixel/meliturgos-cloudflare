// Project Hub v1: scoped metadata and checkpoint references, not file contents.
// Host must authenticate each caller and resolve authorization through Broker.
// No route, migration or legacy import is activated by importing this module.
const ID=/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const DIGEST=/^[a-f0-9]{64}$/;
const TYPES=new Set(['document','media','game','development','publication','general']);
const STATES=new Set(['active','paused','completed','archived']);
const record=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const validId=x=>typeof x==='string'&&ID.test(x);
function check(ok,code){if(!ok)throw Object.assign(new Error(code),{code});}
function keysOnly(x,keys){return record(x)&&Object.keys(x).every(k=>keys.includes(k));}
export function normalizeProjectDraft(input){
  check(keysOnly(input,['title','type','state','checkpoint','module_id','capability_id']),'VIA_PROJECT_FIELDS_INVALID');
  check(typeof input.title==='string'&&input.title.trim().length>0&&input.title.trim().length<=240,'VIA_PROJECT_TITLE_INVALID');
  check(TYPES.has(input.type)&&STATES.has(input.state),'VIA_PROJECT_KIND_INVALID');
  check(validId(input.module_id)&&validId(input.capability_id),'VIA_PROJECT_CAPABILITY_INVALID');
  const c=input.checkpoint;
  check(c===null||(keysOnly(c,['object_id','sha256','size','format'])&&validId(c.object_id)&&typeof c.sha256==='string'&&DIGEST.test(c.sha256)&&Number.isSafeInteger(c.size)&&c.size>=0&&validId(c.format)),'VIA_PROJECT_CHECKPOINT_INVALID');
  return {title:input.title.trim(),type:input.type,state:input.state,module_id:input.module_id,capability_id:input.capability_id,checkpoint:c===null?null:{object_id:c.object_id,sha256:c.sha256,size:c.size,format:c.format}};
}
export function normalizeProjectMutation(input){
  check(keysOnly(input,['project_id','operation_id','expected_revision','draft'])&&validId(input.project_id)&&validId(input.operation_id)&&Number.isSafeInteger(input.expected_revision)&&input.expected_revision>=0&&input.expected_revision<Number.MAX_SAFE_INTEGER,'VIA_PROJECT_MUTATION_INVALID');
  return {project_id:input.project_id,operation_id:input.operation_id,expected_revision:input.expected_revision,draft:normalizeProjectDraft(input.draft)};
}
export function planProjectResume(project,{localDigest=null,baseRevision=null,dirty=false}={}){
  check(record(project)&&Number.isSafeInteger(project.revision)&&project.revision>0&&typeof dirty==='boolean'&&(localDigest===null||typeof localDigest==='string'&&DIGEST.test(localDigest))&&(baseRevision===null||Number.isSafeInteger(baseRevision)&&baseRevision>=0),'VIA_RESUME_CONTEXT_INVALID');
  const draft=normalizeProjectDraft(project.draft);
  // Never resolve conflicts by overwriting unsynchronized local changes.
  if(dirty&&(baseRevision===null||baseRevision!==project.revision))return {state:'conflict',reason:'LOCAL_CHANGES_AND_REMOTE_REVISION_DIVERGED',launchable:false};
  if(draft.state==='archived')return {state:'archived',reason:'PROJECT_ARCHIVED',launchable:false};
  if(dirty)return {state:'local_changes',reason:'SAVE_LOCAL_CHANGES_BEFORE_SYNC',launchable:false};
  if(draft.checkpoint===null)return {state:'no_checkpoint',reason:'NO_SAVED_CHECKPOINT',launchable:false};
  return {state:localDigest===draft.checkpoint.sha256?'verify_local':'fetch_checkpoint',reason:'ARTIFACT_INTEGRITY_AND_ENGINE_PERMISSION_CHECK_REQUIRED',checkpoint:draft.checkpoint,launchable:false};
}
export function createProjectHub({store,authorize,now=()=>Date.now()}={}){
  check(store&&['head','list','append'].every(k=>typeof store[k]==='function')&&typeof authorize==='function'&&typeof now==='function','VIA_PROJECT_HUB_CONFIG_INVALID');
  async function scope(context,action,projectId=null){
    // authorize is a trusted host port, never a request field. It must check
    // real membership and current permissions, including device revocation.
    const s=await authorize(context,{action,project_id:projectId});
    check(record(s)&&validId(s.tenant_id)&&validId(s.workspace_id)&&validId(s.owner_id),'VIA_PROJECT_ACCESS_DENIED');
    return {tenant_id:s.tenant_id,workspace_id:s.workspace_id,owner_id:s.owner_id};
  }
  return Object.freeze({
    async get(context,projectId){
      check(validId(projectId),'VIA_PROJECT_ID_INVALID');
      return store.head(await scope(context,'project.read',projectId),projectId);
    },
    async list(context,{limit=50}={}){
      check(Number.isInteger(limit)&&limit>=1&&limit<=100,'VIA_PROJECT_LIMIT_INVALID');
      return store.list(await scope(context,'project.list'),limit);
    },
    async save(context,input){
      const m=normalizeProjectMutation(input);
      const s=await scope(context,'project.write',m.project_id);
      const at=now();check(Number.isSafeInteger(at)&&at>=0,'VIA_PROJECT_CLOCK_INVALID');
      return store.append(s,m,at);
    }
  });
}
