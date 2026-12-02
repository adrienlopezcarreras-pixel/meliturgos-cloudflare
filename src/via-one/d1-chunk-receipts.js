// VIA ONE — durable verified block receipts. Développé par Adrien Lopez.
// Internal trusted adapter only: callers must not be able to issue receipts.
const ID=/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const HEX=/^[a-f0-9]{64}$/;
function check(ok){if(!ok)throw Object.assign(new Error('VIA_CHUNK_RECEIPT_INVALID'),{code:'VIA_CHUNK_RECEIPT_INVALID'});}
function key(s,p,root){
  check(s&&[s.tenant_id,s.workspace_id,s.owner_id,p].every(x=>typeof x==='string'&&ID.test(x))&&typeof root==='string'&&HEX.test(root));
  return [s.tenant_id,s.workspace_id,s.owner_id,p,root];
}
const validIndex=i=>Number.isInteger(i)&&i>=0&&i<256;
export function createD1ChunkReceipts(db){
  check(db&&typeof db.prepare==='function');
  let ready;
  function initialize(){
    if(!ready)ready=db.prepare(`CREATE TABLE IF NOT EXISTS via_chunk_receipts (
      tenant_id TEXT NOT NULL,workspace_id TEXT NOT NULL,owner_id TEXT NOT NULL,
      project_id TEXT NOT NULL,manifest_sha256 TEXT NOT NULL,
      block_index INTEGER NOT NULL CHECK(block_index>=0 AND block_index<256),
      PRIMARY KEY(tenant_id,workspace_id,owner_id,project_id,manifest_sha256,block_index)
    )`).run().catch(e=>{ready=null;throw e;});
    return ready;
  }
  const where='tenant_id=? AND workspace_id=? AND owner_id=? AND project_id=? AND manifest_sha256=?';
  return Object.freeze({
    async mark(s,p,root,i){
      const k=key(s,p,root);check(validIndex(i));await initialize();
      await db.prepare(`INSERT INTO via_chunk_receipts (tenant_id,workspace_id,owner_id,project_id,manifest_sha256,block_index) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING`).bind(...k,i).run();
    },
    async indices(s,p,root,start,end){
      const k=key(s,p,root);check(Number.isInteger(start)&&Number.isInteger(end)&&start>=0&&end>=start&&end<=256&&end-start<=32);await initialize();
      const r=await db.prepare(`SELECT block_index FROM via_chunk_receipts WHERE ${where} AND block_index>=? AND block_index<? ORDER BY block_index`).bind(...k,start,end).all();
      return (r.results||[]).map(x=>x.block_index);
    },
    async count(s,p,root,total){
      const k=key(s,p,root);check(Number.isInteger(total)&&total>=1&&total<=256);await initialize();
      const r=await db.prepare(`SELECT COUNT(*) AS n FROM via_chunk_receipts WHERE ${where} AND block_index>=0 AND block_index<?`).bind(...k,total).first();
      return r.n;
    }
  });
}
