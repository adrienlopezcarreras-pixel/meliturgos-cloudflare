// Worker-compatible append-only plan storage. No network, owner approval or
// dispatch happens in this adapter. Only the owner release service may call CAS.
const ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const FINGERPRINT=/^[a-f0-9]{64}$/;
const STATES=new Set(['prepared','approved','revoked','submission_uncertain','submitted']);
const PREVIOUS={
  approved:['prepared'],
  revoked:['prepared','approved'],
  submission_uncertain:['approved','submission_uncertain'],
  submitted:['submission_uncertain','submitted'],
};
function fail(code){throw Object.assign(new Error(code),{code});}
function validId(id){if(typeof id!=='string'||!ID.test(id))fail('RELEASE_PLAN_ID_INVALID');}
function rowShape(row){
  validId(row?.plan?.id);
  if(typeof row.plan.fingerprint!=='string'||!FINGERPRINT.test(row.plan.fingerprint)||
     !Number.isSafeInteger(row.version)||row.version<0||!STATES.has(row.state)||
     !Number.isSafeInteger(row.updatedAt)||row.updatedAt<0)fail('RELEASE_JOURNAL_INVALID');
  return row;
}
function decode(record){
  if(!record)return null;
  let row;
  try{row=JSON.parse(record.row_json);}catch{fail('RELEASE_JOURNAL_INVALID');}
  rowShape(row);
  if(row.plan.id!==record.plan_id||row.plan.fingerprint!==record.fingerprint||
     row.version!==record.version||row.state!==record.state||row.updatedAt!==record.updated_at)fail('RELEASE_JOURNAL_INVALID');
  return row;
}
const COLUMNS='plan_id,version,fingerprint,state,updated_at,row_json';
export class D1CompanionOwnerReleaseJournal{
  constructor(db){
    if(!db||typeof db.prepare!=='function')fail('RELEASE_STORE_REQUIRED');
    this.db=db;
    this.ready=null;
  }
  async init(){
    if(!this.ready){
      this.ready=this.db.prepare('CREATE TABLE IF NOT EXISTS companion_owner_release_journal (plan_id TEXT NOT NULL, version INTEGER NOT NULL, fingerprint TEXT NOT NULL, state TEXT NOT NULL, updated_at INTEGER NOT NULL, row_json TEXT NOT NULL, PRIMARY KEY(plan_id,version))').run();
    }
    const result=await this.ready;
    if(result?.success!==true)fail('RELEASE_JOURNAL_INIT_FAILED');
  }
  // Explicit initialization belongs to setup/prepare; reads do not mutate D1.
  async get(id){
    validId(id);
    const record=await this.db.prepare('SELECT '+COLUMNS+' FROM companion_owner_release_journal WHERE plan_id=? ORDER BY version DESC LIMIT 1').bind(id).first();
    return decode(record);
  }
  async list(limit=30){
    if(!Number.isSafeInteger(limit)||limit<1||limit>50)fail('RELEASE_JOURNAL_LIMIT_INVALID');
    const result=await this.db.prepare('SELECT '+COLUMNS+' FROM companion_owner_release_journal AS j WHERE NOT EXISTS (SELECT 1 FROM companion_owner_release_journal AS newer WHERE newer.plan_id=j.plan_id AND newer.version>j.version) ORDER BY updated_at DESC, plan_id ASC LIMIT ?').bind(limit).all();
    if(!Array.isArray(result?.results))fail('RELEASE_JOURNAL_INVALID');
    return result.results.map(decode);
  }
  async create(row){
    rowShape(row);
    if(row.state!=='prepared'||row.version!==0)fail('RELEASE_JOURNAL_INVALID');
    await this.init();
    const result=await this.db.prepare('INSERT INTO companion_owner_release_journal ('+COLUMNS+') VALUES (?,?,?,?,?,?) ON CONFLICT(plan_id,version) DO NOTHING').bind(row.plan.id,0,row.plan.fingerprint,row.state,row.updatedAt,JSON.stringify(row)).run();
    if(result?.success!==true||Number(result?.meta?.changes)!==1)fail('RELEASE_PLAN_ALREADY_EXISTS');
  }
  async cas(id,version,next){
    validId(id);rowShape(next);
    if(!Number.isSafeInteger(version)||version<0||next.version!==version+1||next.plan.id!==id||!Object.hasOwn(PREVIOUS,next.state))fail('RELEASE_JOURNAL_INVALID');
    const previous=PREVIOUS[next.state];
    const placeholders=previous.map(()=>'?').join(',');
    // A single SQL statement atomically claims the next version. A competing
    // worker cannot append from an older version or from an invalid state.
    const sql='INSERT INTO companion_owner_release_journal ('+COLUMNS+') SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM companion_owner_release_journal WHERE plan_id=? AND version=? AND fingerprint=? AND state IN ('+placeholders+')) AND NOT EXISTS (SELECT 1 FROM companion_owner_release_journal WHERE plan_id=? AND version>?) ON CONFLICT(plan_id,version) DO NOTHING';
    const result=await this.db.prepare(sql).bind(id,next.version,next.plan.fingerprint,next.state,next.updatedAt,JSON.stringify(next),id,version,next.plan.fingerprint,...previous,id,version).run();
    if(result?.success!==true)fail('RELEASE_JOURNAL_WRITE_FAILED');
    return Number(result?.meta?.changes)===1;
  }
}
