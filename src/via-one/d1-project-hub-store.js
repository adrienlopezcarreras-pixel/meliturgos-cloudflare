// D1 append-only revision store. Composite keys enforce isolation even when
// two owners use identical project and operation IDs. A trusted Project Hub
// service must supply scope; do not expose this adapter directly to clients.
const where='tenant_id=? AND workspace_id=? AND owner_id=? AND project_id=?';
const scoped='tenant_id=? AND workspace_id=? AND owner_id=?';
const args=s=>[s.tenant_id,s.workspace_id,s.owner_id];
function unpack(row){
  return row?{project_id:row.project_id,revision:row.revision,operation_id:row.operation_id,saved_at:row.saved_at,draft:JSON.parse(row.draft_json)}:null;
}
export function createD1ProjectHubStore(db){
  if(!db||typeof db.prepare!=='function')throw new Error('VIA_PROJECT_DB_REQUIRED');
  let ready;
  function initialize(){
    if(!ready)ready=(async()=>{
      await db.prepare(`CREATE TABLE IF NOT EXISTS via_project_revisions (
        tenant_id TEXT NOT NULL, workspace_id TEXT NOT NULL, owner_id TEXT NOT NULL,
        project_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0),
        operation_id TEXT NOT NULL, saved_at INTEGER NOT NULL, draft_json TEXT NOT NULL,
        PRIMARY KEY(tenant_id,workspace_id,owner_id,project_id,revision),
        UNIQUE(tenant_id,workspace_id,owner_id,project_id,operation_id)
      )`).run();
      await db.prepare(`CREATE INDEX IF NOT EXISTS via_project_scope_time ON via_project_revisions(tenant_id,workspace_id,owner_id,saved_at)`).run();
    })().catch(e=>{ready=null;throw e;});
    return ready;
  }
  async function head(s,id){
    await initialize();
    return unpack(await db.prepare(`SELECT * FROM via_project_revisions WHERE ${where} ORDER BY revision DESC LIMIT 1`).bind(...args(s),id).first());
  }
  async function byOperation(s,id,op){
    return db.prepare(`SELECT * FROM via_project_revisions WHERE ${where} AND operation_id=?`).bind(...args(s),id,op).first();
  }
  async function list(s,limit){
    await initialize();
    const res=await db.prepare(`SELECT r.* FROM via_project_revisions r
      WHERE r.tenant_id=? AND r.workspace_id=? AND r.owner_id=?
      AND NOT EXISTS(SELECT 1 FROM via_project_revisions n
        WHERE n.tenant_id=r.tenant_id AND n.workspace_id=r.workspace_id AND n.owner_id=r.owner_id
        AND n.project_id=r.project_id AND n.revision>r.revision)
      ORDER BY r.saved_at DESC,r.project_id ASC LIMIT ?`).bind(...args(s),limit).all();
    return (res.results||[]).map(unpack);
  }
  async function append(s,m,at){
    await initialize();
    const draft=JSON.stringify(m.draft);
    function replay(row){
      if(row.revision!==m.expected_revision+1||row.draft_json!==draft)return {state:'operation_conflict',reason:'OPERATION_ID_REUSED'};
      return {state:'replayed',project:unpack(row)};
    }
    const previous=await byOperation(s,m.project_id,m.operation_id);
    if(previous)return replay(previous);
    // Compare and append in one SQL statement, so two competing saves cannot
    // both overwrite the same head. Retain the winning revision and all history.
    const result=await db.prepare(`INSERT INTO via_project_revisions
      (tenant_id,workspace_id,owner_id,project_id,revision,operation_id,saved_at,draft_json)
      SELECT ?,?,?,?,?,?,?,? WHERE (SELECT COALESCE(MAX(revision),0)
      FROM via_project_revisions WHERE ${where})=?
      ON CONFLICT DO NOTHING`).bind(...args(s),m.project_id,m.expected_revision+1,m.operation_id,at,draft,...args(s),m.project_id,m.expected_revision).run();
    const saved=await byOperation(s,m.project_id,m.operation_id);
    if(saved){
      if(result.meta?.changes===1)return {state:'saved',project:unpack(saved)};
      return replay(saved);
    }
    const current=await head(s,m.project_id);
    return {state:'revision_conflict',reason:'HEAD_REVISION_CHANGED',current_revision:current?.revision??0};
  }
  return Object.freeze({head,list,append});
}
