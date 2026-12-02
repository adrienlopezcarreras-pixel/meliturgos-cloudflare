// VIA ONE — persistent account password verification. Developed by Adrien Lopez.
// Internal port for password+TOTP only; no session or execution authority.
import {randomBytes} from 'node:crypto';
import {verifyPassword} from './node-password-verifier.js';
const fields=['tenant_id','workspace_id','owner_id','device_id'];
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
function context(c){if(!c||!fields.every(k=>id(c[k]))||!['founder','commercial'].includes(c.edition)||typeof c.temporary!=='boolean')return null;return Object.fromEntries([...fields,'edition','temporary'].map(k=>[k,c[k]]));}
export function createNodeAccountAuthentication({accounts,resolveContext,now=()=>Date.now()}={}){
 if(typeof accounts?.find!=='function'||typeof resolveContext!=='function'||typeof now!=='function')throw Error('VIA_ACCOUNT_AUTH_CONFIG_INVALID');
 // One expensive KDF per instance. Host must use a singleton and bound global load.
 let busy=false;
 return Object.freeze({async verifyPassword(request,password){
  if(busy)return null;busy=true;
  try{
   const start=now(),c=context(await resolveContext(request));
   if(!Number.isSafeInteger(start)||start<0)return null;
   const before=c?await accounts.find(c):null;
   if(!await verifyPassword(password,before?.record)||!before||!c)return null;
   const after=await accounts.find(c),latest=context(await resolveContext(request)),at=now();
   if(!after||after.revision!==before.revision||after.user_handle!==before.user_handle||JSON.stringify(after.record)!==JSON.stringify(before.record)||JSON.stringify(latest)!==JSON.stringify(c)||!Number.isSafeInteger(at)||at<start||at-start>60000)return null;
   return {...c,authentication_id:randomBytes(32).toString('hex'),verified_at:at,password_revision:after.revision};
  }catch{return null;}finally{busy=false;}
 }});
}
