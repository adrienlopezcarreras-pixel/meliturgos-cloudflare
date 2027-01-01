import { MEL_WORK_SCHEDULE_HOURS, MEL_WORK_SCHEDULE_MINUTE } from '../revenue/work-schedule.js';
// MEL WORK — fully automatic: MEL finds a bounty, does it, publishes it if
// needed, hands it in from the PC and learns from the contracts she loses.
// Nothing here asks the owner to validate anything.

function page() {
return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MEL WORK</title><link rel="icon" href="/assets/avatars/mel-full.webp"><style>
:root{color-scheme:dark;--bg:#07111f;--panel:#101d31;--line:#24344d;--text:#f8fafc;--muted:#a7b5c9;--blue:#60a5fa;--good:#6ee7b7;--warn:#fbbf24;--bad:#fda4af}
*{box-sizing:border-box}html{background:var(--bg)}body{margin:0;min-height:100vh;background:radial-gradient(ellipse at top left,#172f50 0,transparent 42%),var(--bg);color:var(--text);font:15px/1.5 system-ui,"Segoe UI",sans-serif}
a{color:#93c5fd}.wrap{max-width:980px;margin:auto;padding:24px 16px 48px}
.top{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}.brand{display:flex;align-items:center;gap:12px}.brand img{width:52px;height:52px;border-radius:50%;object-fit:cover}
h1{margin:0;font-size:28px}h2{margin:0 0 10px;font-size:17px}.sub,.muted{color:var(--muted)}
.button,button{appearance:none;border:1px solid var(--line);background:#14233a;color:var(--text);border-radius:12px;padding:10px 16px;font:inherit;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;gap:8px}
button.primary{background:#2563eb;border-color:#2563eb;font-weight:600}button:disabled{opacity:.6;cursor:wait}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-top:18px}.card{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:16px}
.metric{font-size:28px;font-weight:700}.small{font-size:13px;color:var(--muted)}
section.card{margin-top:14px}.row{display:flex;justify-content:space-between;gap:12px;padding:9px 0;border-top:1px solid var(--line)}.row:first-child{border-top:0}
.tag{font-size:12px;border-radius:999px;padding:2px 9px;border:1px solid var(--line);white-space:nowrap}.good{color:var(--good)}.warn{color:var(--warn)}.bad{color:var(--bad)}
#live{white-space:pre-wrap;font:13px/1.5 ui-monospace,Consolas,monospace;color:#cbd5e1;max-height:320px;overflow:auto;margin-top:10px}
#live:empty{display:none}pre.doc{white-space:pre-wrap;background:#0b1626;border:1px solid var(--line);border-radius:12px;padding:12px;max-height:420px;overflow:auto}
.chan{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:10px}.chan input{flex:1 1 220px;padding:9px 11px;border-radius:10px;border:1px solid var(--line);background:#0b1626;color:var(--text);font:inherit}
@media(max-width:720px){.grid{grid-template-columns:1fr}.metric{font-size:24px}}
</style></head><body><main class="wrap">
<header class="top"><div class="brand"><img src="/assets/avatars/mel-full.webp" alt=""><div><h1>MEL WORK</h1><div class="sub">MEL travaille et remet ses missions toute seule.</div></div></div>
<div><a class="button" href="/professor">← MEL</a> <button id="workNow" class="primary" type="button">Travailler maintenant</button></div></header>
<div class="grid">
<article class="card"><h2>Ton PC</h2><div id="pcState" class="metric">…</div><div id="pcDetail" class="small">MEL remet les missions depuis ton PC.</div></article>
<article class="card"><h2>Missions remises</h2><div id="submitted" class="metric">…</div><div id="submittedDetail" class="small">Au plus 3 par jour.</div></article>
<article class="card"><h2>Prochain créneau prévu</h2><div id="next" class="metric">…</div><div class="small">Heure locale du navigateur. Exécution à confirmer dans le dernier cycle.</div></article>
</div>
<section class="card" id="liveSection"><h2>En ce moment</h2><div id="lastCycle" class="muted">Lecture…</div><div id="live" aria-live="polite"></div></section>
<section class="card"><h2>Dernières missions</h2><div id="submissionsList" class="muted">Lecture…</div></section>
<section class="card"><h2>Ce que MEL apprend</h2><p class="small">Quand elle ne gagne pas un contrat, MEL compare son livrable avec celui du gagnant et en tire des règles qu’elle applique ensuite.</p><div id="outcomes" class="small">Lecture…</div><div id="lessons" class="muted"></div></section>
<section class="card" id="taskmarketSection"><h2>Remise Taskmarket sans ton PC</h2><div id="tmWallet" class="small">Lecture…</div><div id="tmLegal"></div></section>
<section class="card" id="channelsSection"><h2>Comptes de publication de MEL</h2><p class="small">Avec ses propres comptes, MEL publie elle-même les missions « écris, illustre et publie ». Chaque publication indique qu’elle est rédigée par une IA. Les clés sont chiffrées dans son coffre.</p><div id="channelState" class="small">Lecture…</div>
<form id="devtoForm" class="chan"><strong>dev.to</strong> <input name="api_key" type="password" aria-label="Clé API dev.to" placeholder="Clé API dev.to (Settings → Extensions)" autocomplete="off" required> <button type="submit">Enregistrer</button><span id="devtoSaveStatus" class="small" role="status" aria-live="polite"></span></form>
<form id="blueskyForm" class="chan"><strong>Bluesky</strong> <input name="handle" aria-label="Identifiant Bluesky" placeholder="identifiant.bsky.social" autocomplete="off" required> <input name="app_password" type="password" aria-label="Mot de passe d’application Bluesky" placeholder="mot de passe d’application xxxx-xxxx-xxxx-xxxx" autocomplete="off" required> <button type="submit">Enregistrer</button><span id="blueskySaveStatus" class="small" role="status" aria-live="polite"></span></form></section>
<section class="card"><h2>Nouvelles sources de revenus (veille de la nuit)</h2><p class="small muted">Chaque nuit, MEL installe d’elle-même jusqu’à 3 nouvelles sources : MAX code leur connecteur, MEL vous demande seulement une connexion ou un texte.</p><button id="installAllRevenue" type="button">Tout installer</button> <span id="installState" class="small"></span><div id="watchList" class="muted">Lecture…</div></section>
<section class="card" id="docSection" hidden><h2 id="docTitle">Livrable</h2><pre class="doc" id="doc"></pre></section>
</main><script>
const $=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const when=v=>{const t=typeof v==='number'?v:Date.parse(v);return Number.isFinite(t)?new Date(t).toLocaleString('fr-FR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}):'—'};
const SUB={QUEUED:['Remise en cours','warn'],SUBMITTED:['Remise ✓','good'],WINDOW_CLOSED:['Fermée avant remise','bad'],REJECTED:['Refusée','bad'],FAILED:['Échec, réessai','bad']};
const NEXT_SUB={QUEUED:'Remise en cours depuis ton PC.',COMPANION_OFFLINE:'Terminé — sera remis quand ton PC sera allumé.',DAILY_LIMIT_REACHED:'Terminé — remis demain (limite du jour).'};
const OUT={WON:['Gagnée 🎉','good'],LOST:['Perdue · leçon tirée','bad'],NO_AWARD:['Sans gagnant','warn'],NOT_FOUND:['Non retrouvée','warn']};
async function getJson(url,opts){const r=await fetch(url,{cache:'no-store',...opts});const d=await r.json().catch(()=>null);if(!d||typeof d!=='object'||Array.isArray(d))throw Error('Réponse non vérifiée');if(!r.ok||d.ok===false)throw new Error(d.code||('HTTP '+r.status));return d}
function nextRun(){const n=new Date();for(let i=0;i<30;i++){const t=new Date(n.getTime()+i*3600e3);t.setUTCMinutes(${MEL_WORK_SCHEDULE_MINUTE},0,0);if(t>n&&${JSON.stringify(MEL_WORK_SCHEDULE_HOURS)}.includes(t.getUTCHours()))return t}return null}
async function loadPc(){try{const d=await getJson('/api/computer/v1/status');if(d.ok!==true||!Array.isArray(d.devices))throw Error();const pcs=d.devices.filter(x=>/^win/i.test(String(x.platform||''))).sort((a,b)=>Number(b.last_seen_at||0)-Number(a.last_seen_at||0));const pc=pcs[0];
 if(pc&&pc.online===true){$('pcState').innerHTML='<span class="good">Connecté</span>';$('pcDetail').textContent=(pc.name||'PC')+' · Companion connecté'}
 else{$('pcState').innerHTML='<span class="warn">Connexion non confirmée</span>';$('pcDetail').textContent=pc?(Number(pc.last_seen_at)>0?'Dernier contact le '+when(Number(pc.last_seen_at)):'Dernier contact inconnu.'):'Aucun PC Windows signalé.'}}
 catch{$('pcState').textContent='—';$('pcDetail').textContent='État du PC indisponible.'}}
async function loadSubmissions(){try{const d=await getJson('/api/revenue/submissions');if(d.ok!==true||!Array.isArray(d.submissions)||!d.outcomes||!Array.isArray(d.lessons))throw Error('Données incomplètes');const rows=d.submissions;const ok=rows.filter(r=>r.status==='SUBMITTED').length;
 $('submitted').textContent=String(ok);$('submittedDetail').textContent=rows.length?rows.length+' tentée(s) au total · au plus 3 par jour.':'Aucune pour le moment · au plus 3 par jour.';
 $('submissionsList').innerHTML=rows.length?rows.map(r=>{const s=OUT[r.outcome]||SUB[r.status]||[r.status,''];return '<div class="row"><span>'+when(r.created_at)+' · <a href="#" data-artifact="'+esc(r.artifact_id)+'">mission '+esc(String(r.task_id).slice(0,10))+'…</a></span><span class="tag '+s[1]+'">'+esc(s[0])+'</span></div>'}).join(''):'MEL n’a encore rien remis. Elle choisit seulement des missions qu’elle peut terminer seule.';
 const o=d.outcomes||{};$('outcomes').textContent='Gagnées : '+(o.WON||0)+' · perdues : '+(o.LOST||0)+' · sans gagnant : '+(o.NO_AWARD||0)+(Number(o.earned_usdc)>0?' · encaissé '+o.earned_usdc+' USDC, de quoi payer des neurones.':' · rien d’encaissé pour l’instant.')+'.';
 const l=d.lessons||[];$('lessons').innerHTML=l.length?l.map(x=>'<div class="row"><span>'+esc(x)+'</span></div>').join(''):'Pas encore de leçon : aucune mission remise n’a encore été départagée.'}
 catch(e){for(const id of ['submittedDetail','outcomes','lessons'])$(id).textContent='Données indisponibles.';$('submitted').textContent='—';$('submissionsList').textContent='Liste indisponible ('+e.message+').'}}
const STATE={INSTALL_QUEUED:['Installation par MAX en attente','warn'],INSTALLED:['Installée','good'],REJECTED_UNSAFE:['Écartée (spéculatif)','bad']};
async function installRevenue(body){
 const button=$('installAllRevenue'),state=$('installState');
 if(button.disabled)return;
 button.disabled=true;state.textContent='Envoi en cours…';
 const timer=setTimeout(()=>{state.textContent='Réponse toujours en attente. Installation non confirmée.'},20000);
 try{
  const d=await getJson('/api/revenue/watch/install',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  if(d.ok!==true||!Number.isSafeInteger(d.installed)||d.installed<0)throw Error('Reçu incomplet');
  clearTimeout(timer);
  state.textContent=d.installed+' source(s) en file MAX'+(d.rejected?' · '+d.rejected+' écartée(s)':'')+(d.queue_full?' · '+d.queue_full+' refusée(s), file pleine':'')+(d.unverified?' · '+d.unverified+' sans financement vérifié':'');
  await loadWatch();
 }catch(e){state.textContent='Installation non confirmée · '+e.message}
 finally{clearTimeout(timer);button.disabled=false}
}
$('installAllRevenue').onclick=()=>installRevenue({all:true});
async function loadWatch(){try{const d=await getJson('/api/revenue/watch');if(d.ok!==true||!Array.isArray(d.opportunities))throw Error();const rows=d.opportunities.slice(0,8);
 $('watchList').innerHTML=rows.length?rows.map(o=>'<div class="row"><span><a href="'+esc(o.url)+'" target="_blank" rel="noopener">'+esc(o.title||o.name||o.url)+'</a>'+(o.summary?'<br><span class="small">'+esc(String(o.summary).slice(0,220))+'</span>':'')+'</span>'+(STATE[o.status]?'<span class="tag '+STATE[o.status][1]+'">'+STATE[o.status][0]+'</span>':'<span class="tag warn">À installer</span>')+'</div>').join(''):'La veille tourne chaque nuit ; rien de nouveau pour l’instant.'}
 catch{$('watchList').textContent='Veille indisponible.'}}
async function loadCycle(){try{const d=await getJson('/api/revenue/direct-work?latest_cycle=1');if(d.ok!==true||!('cycle' in d))throw Error();const c=d.cycle;if(c===null){$('lastCycle').textContent='MEL n’a pas encore travaillé.';return}
 const r=c.result||{};let text='Dernier travail : '+when(c.updatedAt)+' — ';
 if(c.status==='RUNNING')text+='en cours…';else if(c.status==='FAILED')text+='interrompu ('+(r.code||'erreur')+'), elle réessaiera.';else if(c.status==='NO_ELIGIBLE_MISSION')text+='aucune mission faisable seule, elle réessaiera.';else if(c.status==='INTERRUPTED')text+='interrompu, elle reprendra au prochain cycle.';
 else if(c.status!=='COMPLETE')throw Error();else text+=(r.title?'« '+r.title+' »'+(r.reward?' · '+r.reward:'')+'. ':'')+(NEXT_SUB[r.submission]||'Terminé.');
 $('lastCycle').textContent=text}catch{$('lastCycle').textContent='État du dernier travail indisponible.'}}
async function showArtifact(id){try{$('docSection').hidden=true;$('doc').textContent='';const d=await getJson('/api/revenue/direct-work?artifact_id='+encodeURIComponent(id));$('docSection').hidden=false;$('docTitle').textContent='Livrable du '+when(d.artifact.created_at);$('doc').textContent=d.artifact.content;$('docSection').scrollIntoView({behavior:'smooth'})}catch(e){alert('Livrable indisponible ('+e.message+').')}}
document.addEventListener('click',async e=>{
 const a=e.target.closest('[data-artifact]');if(a){e.preventDefault();showArtifact(a.dataset.artifact)}
});
$('workNow').onclick=async()=>{const b=$('workNow');b.disabled=true;b.textContent='MEL travaille…';$('live').textContent='';
 try{const r=await fetch('/api/revenue/direct-work',{method:'POST'});if(!r.ok||!r.body)throw new Error('HTTP '+r.status);const reader=r.body.getReader();const dec=new TextDecoder();let buf='';let drafting=false,terminal=false;
  for(;;){const {value,done}=await reader.read();if(done)break;buf+=dec.decode(value,{stream:true});let i;while((i=buf.indexOf('\\n'))>=0){const line=buf.slice(0,i);buf=buf.slice(i+1);if(!line.trim())continue;let ev;try{ev=JSON.parse(line)}catch{continue}
   if(ev.type==='done'&&ev.cycleId&&ev.result){terminal=true;$('live').textContent+='\\nCycle enregistré · '+ev.cycleId+'\\n'}else if(ev.type==='step'){$('live').textContent+=(drafting?'\\n':'')+'• '+ev.text+'\\n';drafting=false}else if(ev.type==='delta'){drafting=true;$('live').textContent+=ev.text}else if(ev.type==='error'){terminal=true;$('live').textContent+='\\n⚠ Interrompu : '+ev.code+'\\n'}
   $('live').scrollTop=$('live').scrollHeight}}if(!terminal)throw Error('Flux interrompu, fin de cycle non confirmée.')}
 catch(e){$('live').textContent+='⚠ '+e.message+'\\n'}
 finally{b.disabled=false;b.textContent='Travailler maintenant';refresh()}};
async function loadTaskmarket(){try{const d=await getJson('/api/revenue/taskmarket');if(d.ok!==true||typeof d.wallet?.cloud!=='boolean')throw Error();const w=d.wallet;
 $('tmWallet').innerHTML=w.cloud?'<span class="good">Portefeuille dans le coffre de MEL</span> · '+esc(w.address||'')+(w.legal_accepted?' · conditions acceptées : MEL remet ses missions même PC éteint.':''):'<span class="warn">Copie en attente</span> : MEL copie son portefeuille Taskmarket depuis ton PC au prochain allumage (une seule fois).';
 const L=d.legal;if(w.cloud&&d.legal_pending_publication){$('tmLegal').innerHTML='<p class="small">Rien à accepter : les conditions de Taskmarket sont encore en brouillon chez eux. MEL remet ses missions sans attendre.</p>'}else if(w.cloud&&!w.legal_accepted&&L){const links=[];const walk=o=>{if(!o||typeof o!=='object')return;for(const v of Object.values(o)){if(typeof v==='string'&&v.startsWith('https://'))links.push(v);else if(typeof v==='object')walk(v)}};walk(L);
  $('tmLegal').innerHTML='<p class="small">Taskmarket exige que tu acceptes une fois ses conditions pour ce portefeuille. Lis-les :</p>'+[...new Set(links)].slice(0,8).map(u=>'<div class="small">• <a href="'+esc(u)+'" target="_blank" rel="noopener">'+esc(u)+'</a></div>').join('')+'<button id="tmAccept" type="button" class="primary" style="margin-top:8px">J’accepte les conditions Taskmarket</button>';
  $('tmAccept').onclick=async()=>{const b=$('tmAccept');b.disabled=true;try{await getJson('/api/revenue/taskmarket/legal-accept',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({accept:true})});loadTaskmarket()}catch(e){alert('Acceptation refusée ('+e.message+').');b.disabled=false}}}
 else $('tmLegal').textContent=''}catch{$('tmLegal').textContent='';$('tmWallet').textContent='État Taskmarket indisponible.'}}
let channelReadVersion=0;
function renderChannels(d){
 const c=d?.channels;
 if(d?.ok!==true||typeof c?.image!=='boolean'||typeof c.devto!=='boolean'||typeof c.bluesky!=='boolean')throw Error('État des identifiants non confirmé');
 $('channelState').innerHTML='Image : '+(c.image?'<span class="warn">liaisons disponibles, génération non vérifiée</span>':'<span class="warn">indisponible</span>')+' · dev.to : '+(c.devto?'<span class="good">identifiant enregistré (connexion non vérifiée)</span>':'<span class="warn">aucun identifiant lisible</span>')+' · Bluesky : '+(c.bluesky?'<span class="good">identifiant enregistré'+(typeof c.bluesky_handle==='string'?' ('+esc(c.bluesky_handle)+')':'')+' (connexion non vérifiée)</span>':'<span class="warn">aucun identifiant lisible</span>');
}
async function loadChannels(){
 const version=++channelReadVersion;
 try{const d=await getJson('/api/revenue/channels');if(version===channelReadVersion)renderChannels(d)}
 catch{if(version===channelReadVersion)$('channelState').textContent='État des identifiants indisponible.'}
}
async function saveChannel(e,channel){
 e.preventDefault();
 const f=e.target,b=f.querySelector('button'),status=$(channel+'SaveStatus');
 if(b.disabled)return;
 const inputs=[...f.querySelectorAll('input')],original=inputs.map(el=>el.value),body={channel};
 for(let i=0;i<inputs.length;i++)body[inputs[i].name]=original[i].trim();
 b.disabled=true;status.textContent='Enregistrement en cours…';
 try{
  const d=await getJson('/api/revenue/channels',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const expectedHandle=channel==='bluesky'?body.handle.replace(/^@/,'').toLowerCase():null;
  if(d?.ok!==true||d.channels?.[channel]!==true||(channel==='bluesky'&&d.channels.bluesky_handle!==expectedHandle))throw Error('Enregistrement non confirmé');
  ++channelReadVersion;
  renderChannels(d);
  const unchanged=inputs.every((el,i)=>el.value===original[i]);
  if(unchanged)f.reset();
  status.textContent='Identifiant enregistré dans le coffre ; connexion externe non vérifiée.'+(unchanged?'':' Nouveau brouillon conservé.');
  void loadChannels();
 }catch(err){
  // Never echo values or arbitrary upstream error text next to credentials.
  const reason=String(err?.message||'');
  status.textContent='Enregistrement non confirmé'+(['DEVTO_API_KEY_INVALID','BLUESKY_HANDLE_INVALID','BLUESKY_APP_PASSWORD_INVALID'].includes(reason)?' · format invalide':'')+'. Le brouillon est conservé.';
 }finally{b.disabled=false}
}
$('devtoForm').onsubmit=e=>saveChannel(e,'devto');$('blueskyForm').onsubmit=e=>saveChannel(e,'bluesky');
function refresh(){const n=nextRun();$('next').textContent=n?n.toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'}):'—';loadPc();loadSubmissions();loadWatch();loadTaskmarket();loadCycle();loadChannels()}
refresh();setInterval(refresh,60000);
</script></body></html>`;
}

export async function onRequestGet() { return new Response(page(), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } }); }
export { page as revenueInterfaceHtml };
