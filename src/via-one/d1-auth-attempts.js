// VIA ONE — atomic account and source attempt budgets. Developed by Adrien Lopez.
// Trusted host resolves normalized opaque account/source IDs; never trust request headers.
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&!/[^A-Za-z0-9._:-]/.test(x);
export function createD1AuthAttempts(db,{now=()=>Date.now(),windowMs=300000,accountLimit=5,sourceLimit=30}={}){
 if(!db?.prepare||typeof now!=='function'||!Number.isSafeInteger(windowMs)||windowMs<60000||windowMs>3600000||![accountLimit,sourceLimit].every(n=>Number.isSafeInteger(n)&&n>=1&&n<=1000))throw Error('VIA_AUTH_LIMIT_CONFIG_INVALID');
 let ready;
 function init(){if(!ready)ready=db.prepare(`CREATE TABLE IF NOT EXISTS via_auth_attempts (
  bucket_key TEXT PRIMARY KEY, window_start INTEGER NOT NULL, attempts INTEGER NOT NULL CHECK(attempts>0)
 )`).run().catch(e=>{ready=null;throw e;});return ready;}
 return Object.freeze({async reserve({tenant_id,edition,account_id,source_id}={}){
  if(![tenant_id,account_id,source_id].every(id)||!['founder','commercial'].includes(edition))return false;
  try{
   await init();const t=now();if(!Number.isSafeInteger(t)||t<0)return false;
   const start=Math.floor(t/windowMs)*windowMs;
   const account=JSON.stringify(['account',tenant_id,edition,account_id]),source=JSON.stringify(['source',source_id]);
   // Both counters admitted by one statement, including concurrent callers.
   const r=await db.prepare(`WITH wanted(bucket_key,cap) AS (VALUES (?,?),(?,?)),
    admission AS MATERIALIZED (SELECT NOT EXISTS(SELECT 1 FROM wanted w JOIN via_auth_attempts a USING(bucket_key)
      WHERE a.window_start>? OR (a.window_start=? AND a.attempts>=w.cap)) AS ok)
    INSERT INTO via_auth_attempts(bucket_key,window_start,attempts)
    SELECT bucket_key,?,1 FROM wanted WHERE (SELECT ok FROM admission)=1
    ON CONFLICT(bucket_key) DO UPDATE SET attempts=CASE WHEN window_start=excluded.window_start THEN attempts+1 ELSE 1 END,window_start=excluded.window_start`)
    .bind(account,accountLimit,source,sourceLimit,start,start,start).run();
   return r.meta?.changes===2;
  }catch{return false;}
 }});
}
