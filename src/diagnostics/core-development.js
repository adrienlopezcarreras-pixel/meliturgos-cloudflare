// One bounded observation of the owner's public repository per ten minutes.
// No credentials, browser sessions, prompts, source, issue text or model calls.
// A pull request is evidence of a proposal, not of execution by MAX2.
const repository='adrienlopezcarreras-pixel/meliturgos-cloudflare';
const sha=v=>typeof v==='string'&&/^[0-9a-f]{40}$/.test(v);
const pr=n=>Number.isSafeInteger(n)&&n>0&&n<100000000;
const interval=600000;

async function github(path,signal,read){
 const response=await read('https://api.github.com/repos/'+repository+'/'+path,
  {signal,redirect:'manual',headers:{accept:'application/vnd.github+json','user-agent':'mel-core-observer'}});
 if(response.redirected||response.status!==200||!response.ok||!response.body)throw Error('SOURCE_UNAVAILABLE');
 const reader=response.body.getReader(),decoder=new TextDecoder();
 let bytes=0,text='';
 try{
  while(true){
   const {done,value}=await reader.read();
   if(done)break;
   bytes+=value.byteLength;
   if(bytes>262144)throw Error('SOURCE_TOO_LARGE');
   text+=decoder.decode(value,{stream:true});
  }
  return JSON.parse(text+decoder.decode());
 }finally{await reader.cancel().catch(()=>{});}
}
export function deploymentObservation(raw,now){
 if(!sha(raw?.worker)||!Number.isSafeInteger(raw.at)||raw.at<=0||raw.at>now||now-raw.at>interval+180000)return null;
 const {worker,at}=raw;
 const uncertain={worker,at,main:null,open:[],merged:null};
 if(!sha(raw.main)||!Array.isArray(raw.open)||raw.open.length>3||
    !raw.open.every(p=>pr(p?.number)&&sha(p?.sha))||!(raw.merged===null||pr(raw.merged)))return uncertain;
 return {worker,at,main:raw.main,open:raw.open.map(({number,sha})=>({number,sha})),merged:raw.merged};
}
export async function observeDevelopment(env,previous,at,read=fetch){
 const worker=env.MEL_DEPLOYED_GIT_SHA||(typeof MEL_DEPLOYED_GIT_SHA!=='undefined'?MEL_DEPLOYED_GIT_SHA:'');
 if(!sha(worker)||env.MEL_AUTONOMY_ENGINE!=='MAX2_ONLY'||env.MEL_GITHUB_REPOSITORY!==repository)return null;
 const prior=deploymentObservation(previous,at);
 if(prior?.worker===worker&&at-prior.at<interval)return prior;
 const state={worker,at,main:null,open:[],merged:null};
 try{
  const signal=AbortSignal.timeout(4000);
  const [head,pulls]=await Promise.all([
   github('git/ref/heads/main',signal,read),
   github('pulls?state=all&base=main&sort=updated&direction=desc&per_page=5',signal,read)
  ]);
  if(head?.ref!=='refs/heads/main'||head.object?.type!=='commit'||!sha(head.object.sha)||
     !Array.isArray(pulls)||pulls.length>5)return state;
  const owned=pulls.filter(p=>pr(p?.number)&&p.base?.ref==='main'&&p.base.repo?.full_name===repository&&
    p.head?.repo?.full_name===repository&&sha(p.head.sha));
  state.main=head.object.sha;
  state.open=owned.filter(p=>p.state==='open'&&p.merged_at===null).slice(0,3)
    .map(p=>({number:p.number,sha:p.head.sha}));
  state.merged=owned.find(p=>p.state==='closed'&&Date.parse(p.merged_at)>0&&
    Date.parse(p.merged_at)<=at&&p.merge_commit_sha===worker)?.number??null;
 }catch{/* A failed observation never means there are no changes. */}
 return state;
}
export function developmentMessage(state){
 const {worker,main,open,merged,at}=state;
 const text=['Je fonctionne sur la version '+worker.slice(0,10)+(merged?' issue de la PR #'+merged:'')+'.'];
 if(main)text.push(main===worker?'La branche principale correspond à cette version.':
  'La branche principale est différente ('+main.slice(0,10)+'). Je ne considère pas ses changements comme déployés.');
 else text.push('Je n’ai pas pu vérifier le dépôt.');
 if(open.length)text.push('Propositions ouvertes observées sur GitHub · '+open.map(p=>'#'+p.number+' ('+p.sha.slice(0,8)+')').join(', ')+'.');
 text.push('Je ne vois pas les modifications locales non publiées.');
 return {at,key:['version',worker,main,...open.map(p=>p.number+'-'+p.sha)].join('-'),
  title:'Évolution de mon moteur',text:text.join(' ')};
}
