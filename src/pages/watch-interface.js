/** Dedicated ecosystem watch control surface. No chat coupling. */
export async function onRequestGet() {
  const body = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Veille MEL</title><style>
*{box-sizing:border-box}:root{color-scheme:dark;--bg:#07111f;--panel:#0f1d31;--line:rgba(255,255,255,.1);--text:#f8fafc;--muted:#94a3b8;--good:#34d399;--warn:#fbbf24;--bad:#fb7185}body{margin:0;min-height:100vh;background:radial-gradient(circle at 8% 5%,rgba(13,148,136,.18),transparent 34%),var(--bg);color:var(--text);font-family:Inter,ui-sans-serif,system-ui,-apple-system,Segoe UI,sans-serif}.wrap{width:min(1180px,100%);margin:auto;padding:24px 16px 60px}.top{display:flex;justify-content:space-between;gap:16px;align-items:flex-start;flex-wrap:wrap}.top h1{margin:0;font-size:clamp(30px,5vw,48px);letter-spacing:-.04em}.top p{color:var(--muted);margin:6px 0 0}.actions{display:flex;gap:9px;flex-wrap:wrap;margin:18px 0}.button,button{border:1px solid var(--line);border-radius:12px;background:#26384f;color:white;padding:11px 14px;cursor:pointer;text-decoration:none;font:inherit;font-weight:750;min-height:44px}.primary{background:linear-gradient(135deg,#0f766e,#155e75)}button:disabled{opacity:.55;cursor:wait}.grid{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:14px}.card{grid-column:span 4;border:1px solid var(--line);border-radius:18px;padding:16px;background:linear-gradient(180deg,rgba(20,32,52,.94),rgba(9,18,32,.9))}.card.wide{grid-column:1/-1}.metric{font-size:2rem;font-weight:800;margin-top:8px}.muted{color:var(--muted)}.tag{display:inline-flex;border:1px solid var(--line);border-radius:999px;padding:4px 8px;font-size:.80rem}.tag.good{color:#a7f3d0}.tag.warn{color:#fde68a}.tag.bad{color:#fecdd3}.targets{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.target{border:1px solid var(--line);border-radius:14px;padding:12px;background:rgba(255,255,255,.025)}.target-head{display:flex;justify-content:space-between;gap:10px;align-items:flex-start}.target small{display:block;color:var(--muted);margin-top:5px;line-height:1.4}.sources{margin-top:8px;font-size:.80rem;color:#cbd5e1;overflow-wrap:anywhere}.proposal{border:1px solid var(--line);border-radius:14px;padding:12px;margin-top:10px;background:rgba(255,255,255,.025)}.why{margin:4px 0 0;padding-left:18px;color:#cbd5e1;font-size:.86rem}.block{margin-top:8px}.verdict{margin-top:6px;font-weight:600;color:#e0f2fe}.money{color:#6ee7b7}.proposal-actions{display:flex;gap:7px;flex-wrap:wrap;margin-top:10px}.proposal-actions button{min-height:34px;padding:7px 9px;font-size:.82rem}.output{white-space:pre-wrap;overflow-wrap:anywhere;max-height:420px;overflow:auto;background:#030914;border:1px solid var(--line);border-radius:12px;padding:12px;color:#dbeafe;font:12px ui-monospace,SFMono-Regular,Menlo,monospace}.statusline{margin:8px 0 0;color:#cbd5e1}.spinner{display:none}.running .spinner{display:inline}.running .idle{display:none}@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.001ms!important;animation-iteration-count:1!important;transition-duration:.001ms!important}}@media(max-width:820px){.card{grid-column:1/-1}.targets{grid-template-columns:1fr}.actions>*{flex:1 1 100%}}</style></head><body><main class="wrap">
<header class="top"><div><h1>Veille MEL</h1><p>Interface dédiée à la veille IA, outils, plugins, Kaggle, communautés et création. Rien n'est injecté dans le chat.</p></div><a class="button" href="/professor">← Mode complet</a></header>
<div class="actions"><button class="primary" id="testAll"><span class="idle">Tester toutes les options de la veille</span><span class="spinner">Test complet en cours…</span></button><button id="runReal">Lancer une veille réelle</button><button id="approveAll" disabled title="Approuve les options proposées ; la transmission reste soumise aux gardes de MEL">Tout approuver</button><button id="refresh">Actualiser</button></div>
<div id="actionState" class="statusline" role="status" aria-live="polite">Prête.</div><div id="watchDates" class="muted"></div>
<section class="grid" style="margin-top:16px"><article class="card"><div class="muted">Cibles configurées</div><div class="metric" id="targetCount">—</div></article><article class="card"><div class="muted">Derniers passages</div><div class="metric" id="runCount">—</div></article><article class="card"><div class="muted">Découvertes sourcées</div><div class="metric" id="discoveryCount">—</div></article>
<article class="card wide"><h2>Options de veille</h2><p class="muted">Le test global interroge toutes les cibles. Comme une veille réelle, il peut transmettre des découvertes au Mentor. La transmission reste à confirmer.</p><div id="targets" class="targets"></div></article>
<article class="card wide"><h2>Propositions issues de la veille</h2><p class="muted">Chaque proposition dit pourquoi elle compte (sources, missions payées manquées) et la compare à ce que MEL a déjà. Les manques qui coûtent des missions rémunérées passent en premier. Les tests et les approbations restent supervisés. Ils ne déclenchent aucune activation directe en production.</p><div id="proposals"></div></article>
<article class="card wide"><h2>Résultat brut du dernier test</h2><pre id="raw" class="output">Aucun test manuel lancé sur cette page.</pre></article></section>
</main><script>
const q=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function followRun(){let n=0;const t=setInterval(()=>{n+=1;load().catch(()=>{});if(n>=12)clearInterval(t)},15000)}
async function jf(url,opts){const r=await fetch(url,{cache:'no-store',credentials:'same-origin',...opts});const t=await r.text();let d;try{d=JSON.parse(t)}catch{throw Error('Réponse serveur invalide (HTTP '+r.status+')')}if(!r.ok||d?.ok===false)throw Error(d?.detail||d?.error||d?.code||('HTTP '+r.status));return d}
function tag(status){const s=String(status||'JAMAIS TESTÉ').toUpperCase();const kind=['OBSERVED','RAN','COMPLETE','ONLINE','HEALTHY'].includes(s)?'good':s.includes('DEGRADED')||s.includes('FAILED')||s.includes('ERROR')?'bad':'warn';return '<span class="tag '+kind+'">'+esc(s)+'</span>'}
function render(data){
 const catalog=data?.catalog||{}, state=data?.state||{}, discoveries=data?.discoveries||{};
 const targets=Array.isArray(catalog.targets)?catalog.targets:[], obs=state.last_observations||{}, items=Array.isArray(discoveries.items)?discoveries.items:[];
 q('#targetCount').textContent=targets.length;q('#runCount').textContent=Number(state.run_count||0);q('#discoveryCount').textContent=items.filter(x=>x?.evidence_status==='SOURCED_OBSERVATION').length;
 q('#targets').innerHTML=targets.map(t=>{const o=obs[t.id]||{};const src=Array.isArray(t?.metadata?.sources)?t.metadata.sources:[];const caps=Array.isArray(o.detected_capabilities)?o.detected_capabilities:[];return '<div class="target"><div class="target-head"><div><strong>'+esc(t?.metadata?.label||t.id)+'</strong><small>'+esc(t?.metadata?.category||'')+' · '+esc(t?.metadata?.source_class||'')+'</small></div>'+tag(o.status)+'</div><small>'+esc(o.summary||'Aucune observation enregistrée.')+'</small><div class="sources">Sources configurées : '+esc(src.length)+' · citations observées : '+esc(o.citations_count||0)+(caps.length?' · capacités détectées : '+esc(caps.join(', ')):'')+'</div></div>'}).join('')||'<div class="muted">Aucune cible configurée.</div>';
 const ACTION={REUSE_EXISTING:'Réutiliser l’existant',UNBLOCK_EXISTING:'Débloquer l’existant',REVIEW_EXISTING:'Comparer avec l’existant',PROPOSE_EXTENSION:'Nouvelle extension'};
 const ordered=[...items].sort((a,b)=>(Number(b?.work_demand?.reward_usdc)||0)-(Number(a?.work_demand?.reward_usdc)||0));
 const list=xs=>'<ul class="why">'+xs.map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul>';
 q('#proposals').innerHTML=ordered.map(item=>{const decision=String(item?.owner_decision?.status||'EN_ATTENTE');const sources=Array.isArray(item?.sources)?item.sources:[];const r=item?.rationale||{};const d=item?.work_demand;
  return '<div class="proposal"><div class="target-head"><div><strong>'+esc(item?.capability_hint||item?.fingerprint||'Proposition')+'</strong><small>'+esc(ACTION[item?.action]||item?.action||'')+(d&&d.offers?' · <span class="money">'+esc(d.offers)+' offre(s) payée(s) · '+esc(Number(d.reward_usdc||0).toFixed(2))+' USDC</span>':'')+'</small></div>'+tag(decision)+'</div>'
  +(r.verdict?'<div class="verdict">'+esc(r.verdict)+'</div>':'')
  +(Array.isArray(r.why)&&r.why.length?'<div class="block"><b>Pourquoi</b>'+list(r.why)+'</div>':'')
  +(Array.isArray(r.comparison)&&r.comparison.length?'<div class="block"><b>Comparé à ce qu’on a déjà</b>'+list(r.comparison)+'</div>':'')
  +'<div class="sources">'+'Sources : '+sources.slice(0,4).map(x=>esc(x?.title||x?.url||x)).join(' · ')+'</div><div class="proposal-actions"><button data-act="TEST" data-fp="'+esc(item.fingerprint)+'">Tester</button><button data-act="APPROVE" data-fp="'+esc(item.fingerprint)+'">Approuver</button><button data-act="DEFER" data-fp="'+esc(item.fingerprint)+'">Reporter</button><button data-act="REJECT" data-fp="'+esc(item.fingerprint)+'">Rejeter</button></div></div>'}).join('')||'<div class="muted">Aucune proposition enregistrée.</div>';
 document.querySelectorAll('[data-act]').forEach(b=>b.onclick=()=>act(b));
}
let watchReadPending=null,watchApprovalPending=false,watchReadVerified=false;
function clearWatchView(message){
 for(const id of ['targetCount','runCount','discoveryCount'])q('#'+id).textContent='—';
 for(const id of ['targets','proposals'])q('#'+id).textContent=message;
 q('#watchDates').textContent='';q('#approveAll').disabled=true;watchReadVerified=false;
}
function load(){
 if(watchReadPending)return watchReadPending;
 q('#refresh').disabled=true;clearWatchView('Lecture en cours…');
 q('#actionState').textContent='Lecture de la veille…';
 watchReadPending=(async()=>{try{
  const d=await jf('/api/mel/capability-watch');
  if(d?.ok!==true||!Array.isArray(d.catalog?.targets)||!Number.isSafeInteger(d.state?.run_count)||d.state.run_count<0||
    (d.discoveries!==null&&!Array.isArray(d.discoveries?.items)&&!(d.discoveries&&typeof d.discoveries==='object'&&!Array.isArray(d.discoveries)&&Object.keys(d.discoveries).length===0)))throw Error('État de veille non vérifié');
  render(d);watchReadVerified=true;q('#approveAll').disabled=watchApprovalPending;const at=d.state.last_run_at;
  q('#actionState').textContent='Veille actualisée.';q('#watchDates').textContent='Lecture à '+new Date().toLocaleTimeString('fr-FR')+' · Dernière exécution : '+(Number.isSafeInteger(at)&&at>0&&at<=Date.now()?new Date(at).toLocaleString('fr-FR'):'date non vérifiée');return d;
 }catch(e){clearWatchView('État de la veille indisponible.');q('#actionState').textContent='Erreur : '+e.message;throw e}
 finally{q('#refresh').disabled=false;watchReadPending=null}})();
 return watchReadPending;
}
function handoffMessage(result){
 const reason=result?.handoff_deferred;
 if(reason==='AUTONOMY_PAUSED')return 'Autonomie en pause. Aucun nouveau travail lancé.';
 if(reason==='ROADMAP_MISSION_AVAILABLE')return 'Une mission de la feuille de route est prioritaire.';
 if(reason)return 'Transmission différée. Vérification du planificateur nécessaire.';
 const row=result?.handoff;
 if(row?.status==='FAILED')return 'Échec de la transmission.';
 if(row?.job_id&&row?.teacher_request_id)return 'Demande transmise à Teacher.';
 return row?.job_id?'Demande enregistrée dans la file.':'Aucune nouvelle transmission confirmée.';
}
async function testAll(){const b=q('#testAll');b.disabled=true;b.classList.add('running');q('#actionState').textContent='Test de toutes les options de veille…';try{const d=await jf('/api/mel/capability-watch/test-all',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});if(d.ok!==true||(d.started!==true&&(!d.result||typeof d.result!=='object'||d.result.ok===false)))throw Error('Exécution non confirmée');if(d.started===true){q('#raw').textContent='En attente du résultat.';q('#actionState').textContent='Test lancé en arrière-plan. Les résultats apparaîtront ci-dessous.';followRun();return}q('#raw').textContent=JSON.stringify(d.result,null,2);const n=Array.isArray(d?.result?.results)?d.result.results.length:0;await load();q('#actionState').textContent='Test terminé. '+n+' contrôles. '+handoffMessage(d?.result?.discoveries)}catch(e){q('#actionState').textContent='Échec du test : '+e.message}finally{b.disabled=false;b.classList.remove('running')}}
async function runReal(){const b=q('#runReal');b.disabled=true;q('#actionState').textContent='Veille réelle en cours…';try{const d=await jf('/api/mel/capability-watch/run',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({force:true})});if(d.ok!==true||(d.started!==true&&(!d.result||typeof d.result!=='object'||d.result.ok===false)))throw Error('Exécution non confirmée');if(d.started===true){q('#raw').textContent='En attente du résultat.';q('#actionState').textContent='Veille réelle lancée en arrière-plan : la page se met à jour seule.';followRun();return}q('#raw').textContent=JSON.stringify(d.result,null,2);q('#actionState').textContent='Veille réelle terminée.';await load()}catch(e){q('#actionState').textContent='Échec : '+e.message}finally{b.disabled=false}}
function watchDecisionReceipt(result,fingerprint,action){
 const expected={APPROVE:'APPROVED',TEST:'TEST_REQUESTED',DEFER:'DEFERRED',REJECT:'REJECTED'};
 return Object.hasOwn(expected,action)&&result?.ok===true&&result.fingerprint===fingerprint&&result.action===action&&result.owner_decision?.status===expected[action];
}
async function act(button){
 if(!watchReadVerified||watchApprovalPending||!button.isConnected||button.disabled)return;
 const fingerprint=button.dataset.fp,action=button.dataset.act;
 watchApprovalPending=true;button.disabled=true;q('#approveAll').disabled=true;
 try{
  const result=await jf('/api/mel/capability-watch/proposal',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({fingerprint,action})});
  if(!watchDecisionReceipt(result,fingerprint,action))throw Error('DECISION_RECEIPT_UNVERIFIED');
  let refreshed=true;try{await load()}catch{refreshed=false}
  q('#actionState').textContent='Décision confirmée. '+(['APPROVE','TEST'].includes(action)?handoffMessage(result):'')+(refreshed?'':' Actualisation indisponible.');
 }catch(e){q('#actionState').textContent='Décision non confirmée : '+e.message}
 finally{watchApprovalPending=false;button.disabled=false;q('#approveAll').disabled=!watchReadVerified}
}
async function approveAll(){
 const b=q('#approveAll');if(!watchReadVerified||watchApprovalPending)return;
 const pending=[...document.querySelectorAll('[data-act="APPROVE"]')].filter(x=>!x.disabled);
 if(!pending.length){q('#actionState').textContent='Aucune option à approuver.';return}
 watchApprovalPending=true;b.disabled=true;let approved=0,transmitted=0,deferred=0,failed=0,skipped=0;
 try{
  for(const x of pending){
   // A concurrent refresh invalidates the previously displayed list.
   if(!watchReadVerified||!x.isConnected){skipped=pending.length-approved-failed;break}
   q('#actionState').textContent='Approbation '+(approved+failed+1)+'/'+pending.length+'…';
   try{
    const result=await jf('/api/mel/capability-watch/proposal',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({fingerprint:x.dataset.fp,action:'APPROVE'})});
    if(!watchDecisionReceipt(result,x.dataset.fp,'APPROVE'))throw Error('APPROVAL_RECEIPT_UNVERIFIED');
    approved++;
    if(result.handoff_deferred)deferred++;
    if(!result.handoff_deferred&&result.handoff?.status!=='FAILED'&&result.handoff?.job_id&&result.handoff?.teacher_request_id)transmitted++;
   }catch{failed++}
  }
  let refreshed=true;try{await load()}catch{refreshed=false}
  q('#actionState').textContent=approved+' approbation(s) confirmée(s) · '+transmitted+' transmission(s) Teacher confirmée(s) · '+failed+' en échec ou non vérifiées · '+skipped+' non traitées · '+deferred+' transmission(s) différée(s).'+(refreshed?'':' Actualisation indisponible.');
 }finally{watchApprovalPending=false;b.disabled=!watchReadVerified}
}
q('#approveAll').onclick=approveAll;q('#testAll').onclick=testAll;q('#runReal').onclick=runReal;q('#refresh').onclick=()=>load().catch(()=>{});load().catch(()=>{});
</script></body></html>`;
  return new Response(body,{headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store, no-cache, must-revalidate'}});
}
