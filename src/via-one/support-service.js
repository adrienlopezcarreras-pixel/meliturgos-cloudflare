// VIA ONE — support ticket workflow. Développé par Adrien Lopez.
// Only the trusted host may supply authorize and store. No HTTP routes or email.
const ID=/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const VERSION=/^[0-9]{1,8}\.[0-9]{1,8}\.[0-9]{1,8}$/;
const CATEGORIES=['installation','update','account','sync','module','billing','security','other'];
const HEALTH=['healthy','degraded','unavailable','unknown'];
const PLATFORMS=['windows-x64','windows-arm64','linux-x64','macos-x64','macos-arm64','web'];
const check=(ok,code)=>{if(!ok)throw Object.assign(new Error(code),{code});};
const id=x=>typeof x==='string'&&ID.test(x);
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).every(k=>keys.includes(k));
function plain(x,max){check(typeof x==='string'&&x.trim().length>0&&x.length<=max&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(x),'VIA_SUPPORT_TEXT_INVALID');return x.trim();}
export function normalizeSupportDiagnostic(x){
 if(x===null||x===undefined)return null;
 check(exact(x,['version','platform','channel','module_id','health','failure_kind'])&&typeof x.version==='string'&&VERSION.test(x.version)&&PLATFORMS.includes(x.platform)&&['stable','lab'].includes(x.channel)&&id(x.module_id)&&HEALTH.includes(x.health)&&['none','network','permission','integrity','compatibility','storage','unknown'].includes(x.failure_kind),'VIA_SUPPORT_DIAGNOSTIC_INVALID');
 return {version:x.version,platform:x.platform,channel:x.channel,module_id:x.module_id,health:x.health,failure_kind:x.failure_kind};
}
const transitions={open:{agent:['in_progress'],customer:['closed']},in_progress:{agent:['waiting_customer','resolved'],customer:['closed']},waiting_customer:{agent:['in_progress','resolved'],customer:['in_progress','closed']},resolved:{agent:['in_progress'],customer:['closed','open']},closed:{agent:[],customer:['open']}};
export function createSupportService({store,authorize,now=()=>Date.now()}={}){
 check(store&&['head','list','history','operation','append'].every(k=>typeof store[k]==='function')&&typeof authorize==='function'&&typeof now==='function','VIA_SUPPORT_CONFIG_INVALID');
 async function scope(context,action,ticketId=null){
  const s=await authorize(context,{action,ticket_id:ticketId});
  check(s&&[s.tenant_id,s.workspace_id,s.owner_id,s.actor_id].every(id)&&['customer','agent'].includes(s.role),'VIA_SUPPORT_ACCESS_DENIED');
  // Agent access must be scoped by the real authorization port to assigned tickets.
  if(s.role==='customer')check(s.actor_id===s.owner_id,'VIA_SUPPORT_ACCESS_DENIED');
  return {tenant_id:s.tenant_id,workspace_id:s.workspace_id,owner_id:s.owner_id,actor_id:s.actor_id,role:s.role};
 }
 const same=(a,b)=>['tenant_id','workspace_id','owner_id','actor_id','role'].every(k=>a[k]===b[k]);
 function publicEvent(e){if(!e)return null;const {fingerprint,...rest}=e;return rest;}
 async function mutate(context,input,kind){
  const fields=kind==='create'?['ticket_id','operation_id','expected_revision','title','category','message','diagnostic','diagnostic_consent']:kind==='reply'?['ticket_id','operation_id','expected_revision','message']:['ticket_id','operation_id','expected_revision','status'];
  check(exact(input,fields)&&id(input.ticket_id)&&id(input.operation_id)&&Number.isSafeInteger(input.expected_revision)&&input.expected_revision>=0&&input.expected_revision<Number.MAX_SAFE_INTEGER,'VIA_SUPPORT_MUTATION_INVALID');
  const ticketId=input.ticket_id,operationId=input.operation_id,expected=input.expected_revision;
  let payload;
  if(kind==='create'){
   check(expected===0&&CATEGORIES.includes(input.category),'VIA_SUPPORT_CREATE_INVALID');
   const diagnostic=normalizeSupportDiagnostic(input.diagnostic);
   check(diagnostic===null||input.diagnostic_consent===true,'VIA_SUPPORT_DIAGNOSTIC_CONSENT_REQUIRED');
   payload={title:plain(input.title,160),category:input.category,message:plain(input.message,4000),diagnostic};
  }else if(kind==='reply')payload={message:plain(input.message,4000)};
  else{check(['open','in_progress','waiting_customer','resolved','closed'].includes(input.status),'VIA_SUPPORT_STATUS_INVALID');payload={status:input.status};}
  const action='support.ticket.'+kind,s=await scope(context,action,ticketId);
  check(kind!=='create'||s.role==='customer','VIA_SUPPORT_ACCESS_DENIED');
  const fingerprint=JSON.stringify({kind,expected,actor_id:s.actor_id,role:s.role,payload});
  const old=await store.operation(s,ticketId,operationId);
  if(old){check(same(s,await scope(context,action,ticketId)),'VIA_SUPPORT_ACCESS_DENIED');return old.fingerprint===fingerprint?{state:'replayed',event:publicEvent(old)}:{state:'operation_conflict'};}
  const head=await store.head(s,ticketId);
  if((head?.revision??0)!==expected)return {state:'revision_conflict'};
  check(kind==='create'?!head:!!head,'VIA_SUPPORT_TICKET_STATE_INVALID');
  if(kind==='reply')check(head.status!=='closed','VIA_SUPPORT_TICKET_CLOSED');
  if(kind==='transition')check(transitions[head.status]?.[s.role]?.includes(payload.status),'VIA_SUPPORT_TRANSITION_DENIED');
  const at=now();check(Number.isSafeInteger(at)&&at>=0,'VIA_SUPPORT_CLOCK_INVALID');
  const event={ticket_id:ticketId,operation_id:operationId,revision:expected+1,actor_id:s.actor_id,role:s.role,kind,at,title:head?.title??payload.title,category:head?.category??payload.category,status:kind==='create'?'open':kind==='transition'?payload.status:head.status,body:payload.message??null,diagnostic:kind==='create'?payload.diagnostic:null,fingerprint};
  check(same(s,await scope(context,action,ticketId)),'VIA_SUPPORT_ACCESS_DENIED');
  const result=await store.append(s,event,expected);
  return {...result,...(result.event?{event:publicEvent(result.event)}:{})};
 }
 return Object.freeze({
  create:(context,input)=>mutate(context,input,'create'),
  reply:(context,input)=>mutate(context,input,'reply'),
  transition:(context,input)=>mutate(context,input,'transition'),
  async get(context,ticketId,{after=0,limit=50}={}){
   check(id(ticketId)&&Number.isSafeInteger(after)&&after>=0&&Number.isInteger(limit)&&limit>=1&&limit<=100,'VIA_SUPPORT_QUERY_INVALID');
   const action='support.ticket.read',s=await scope(context,action,ticketId);
   const head=await store.head(s,ticketId);
   const events=head?await store.history(s,ticketId,after,limit):[];
   check(same(s,await scope(context,action,ticketId)),'VIA_SUPPORT_ACCESS_DENIED');
   return head?{ticket:publicEvent(head),events:events.map(publicEvent)}:null;
  },
  async list(context,{limit=50}={}){
   check(Number.isInteger(limit)&&limit>=1&&limit<=100,'VIA_SUPPORT_QUERY_INVALID');
   const action='support.ticket.list',s=await scope(context,action);
   // No global agent listing; a separate assignment-aware queue is required.
   check(s.role==='customer','VIA_SUPPORT_ACCESS_DENIED');
   const rows=await store.list(s,limit);
   check(same(s,await scope(context,action)),'VIA_SUPPORT_ACCESS_DENIED');
   return rows.map(({ticket_id,title,category,status,revision,at})=>({ticket_id,title,category,status,revision,at}));
  }
 });
}
