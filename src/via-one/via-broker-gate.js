// VIA ONE — read-only identity-to-Broker boundary. Developed by Adrien Lopez.
// A positive result is a permission observation, never execution authority.
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const tokenOK=x=>typeof x==='string'&&x.length===64&&!/[^a-f0-9]/.test(x);
const grantOK=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x)&&x.length===36;
const fields=['tenant_id','workspace_id','owner_id','device_id','edition'];
const scopes=new Set(['companion:powershell','mel:execute']);
const denied=()=>({permission_present:false,execution_authorized:false,code:'VIA_BROKER_DENIED'});
function snapshot(s,t){if(!s||!fields.slice(0,4).every(k=>id(s[k]))||s.edition!=='founder'||s.method!=='passkey'||s.temporary!==false||!id(s.session_id)||!Number.isSafeInteger(s.issued_at)||!Number.isSafeInteger(s.expires_at)||s.issued_at>t||s.expires_at<=t)return null;return Object.freeze(Object.fromEntries([...fields,'method','temporary','session_id','issued_at','expires_at'].map(k=>[k,s[k]])));}
function mapping(m,s,target,scope){if(!m||!fields.every(k=>m[k]===s[k])||m.target_device_id!==target||m.scope!==scope||!id(m.broker_owner)||!id(m.mapping_id))return null;return Object.freeze(Object.fromEntries([...fields,'target_device_id','scope','broker_owner','mapping_id'].map(k=>[k,m[k]])));}
const same=(a,b)=>a!==null&&b!==null&&JSON.stringify(a)===JSON.stringify(b);
export function createViaBrokerGate({resolveSession,resolveMapping,assertGrant,now=()=>Date.now()}={}){
 if(![resolveSession,resolveMapping,assertGrant,now].every(f=>typeof f==='function'))throw Error('VIA_BROKER_CONFIG_INVALID');
 const clock=()=>{const t=now();if(!Number.isSafeInteger(t)||t<0)throw Error('VIA_BROKER_CLOCK_INVALID');return t;};
 return Object.freeze({async check(token,input){
  if(!tokenOK(token)||!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==2||!Object.hasOwn(input,'scope')||!Object.hasOwn(input,'target_device_id')||!scopes.has(input.scope)||!id(input.target_device_id))return denied();
  const {scope,target_device_id:target}=input;
  try{
   const start=clock(),s=snapshot(await resolveSession(token),clock());if(!s)return denied();
   const m=mapping(await resolveMapping(s,{scope,target_device_id:target}),s,target,scope);if(!m)return denied();
   const args={owner:m.broker_owner,scope,resource:target,deviceId:target};
   const first=await assertGrant(Object.freeze({...args}),clock());if(first?.ok!==true||!grantOK(first.grant_id))return denied();
   const grant_id=first.grant_id;
   const second=await assertGrant(Object.freeze({...args,grantId:grant_id}),clock());if(second?.ok!==true||second.grant_id!==grant_id)return denied();
   const latest=snapshot(await resolveSession(token),clock());if(!same(s,latest))return denied();
   const last=mapping(await resolveMapping(latest,{scope,target_device_id:target}),latest,target,scope);if(!same(m,last))return denied();
   const end=clock();if(end<start||end>=s.expires_at)return denied();
   return {permission_present:true,execution_authorized:false,code:'VIA_BROKER_PERMISSION_PRESENT',checked_at:end};
  }catch{return denied();}
 }});
}
