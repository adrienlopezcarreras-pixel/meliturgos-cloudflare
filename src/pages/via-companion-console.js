export function renderViaCompanionConsolePage() {
  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>VIA — console COMPANION</title>
<style>
:root{color-scheme:dark;--bg:#0c1420;--surface:#162437;--surface2:#1d3048;--line:#344a63;--text:#edf4fc;--muted:#b4c2d2;--accent:#8fc7ff;--good:#9cdbad;--warn:#f1cd80;--bad:#ffaaa7}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:900px;margin:0 auto;padding:24px 16px 56px}
header{display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap;margin-bottom:24px}
a{color:var(--accent)}
h1{font-size:clamp(1.5rem,4vw,2.15rem);line-height:1.15;margin:0}
h2{font-size:1.1rem;margin:0 0 9px}
p{margin:7px 0 12px}
.muted{color:var(--muted);font-size:.92rem}
.card{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:18px;margin:14px 0}
.notice{border:1px solid #826d3f;background:#302818;border-radius:11px;padding:13px 15px;margin:17px 0}
.notice strong{display:block;margin-bottom:4px}
.status{min-height:42px;border:1px solid var(--line);background:#111e2e;border-radius:10px;padding:10px 12px;margin:10px 0;overflow-wrap:anywhere}
.status.good{border-color:#426b50;color:var(--good)}
.status.bad{border-color:#824b4a;color:var(--bad)}
.status.warn{border-color:#826d3f;color:var(--warn)}
label{display:block;font-weight:650;margin:12px 0 5px}
input,select,button{font:inherit}
input,select{width:100%;min-height:44px;background:#0f1b2a;border:1px solid #526a83;border-radius:8px;color:var(--text);padding:9px 11px}
.row{display:grid;grid-template-columns:1fr 1fr;gap:12px}
button{min-height:44px;border:1px solid #6383a4;border-radius:9px;padding:9px 14px;background:#294765;color:white;font-weight:700;cursor:pointer}
button:hover{background:#355b80}
button:disabled{opacity:.45;cursor:not-allowed}
.primary{background:#24527c;border-color:#7eacd5}
.actions{display:flex;gap:10px;flex-wrap:wrap;margin-top:14px}
.device-meta{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.pill{border:1px solid #435b75;border-radius:999px;padding:3px 9px;font-size:.8rem;color:var(--muted)}
.pill.ok{color:var(--good);border-color:#426b50}
.pill.no{color:var(--warn);border-color:#826d3f}
footer{border-top:1px solid var(--line);margin-top:26px;padding-top:16px}
small{color:var(--muted)}
@media(max-width:560px){main{padding:16px 12px 36px}.row{grid-template-columns:1fr}.card{padding:14px}}
</style>
</head>
<body>
<main>
<header>
  <div><p class="muted">MEL / VIA / COMPANION</p><h1>Console de pilotage depuis Firefox</h1></div>
  <a href="/professor">Retour à MEL</a>
</header>

<aside class="notice" role="note">
  <strong>Console manuelle — aucun modèle IA, aucun coût API.</strong>
  Cette page peut mettre en file une seule proposition de clic ou de touche. Elle ne pilote pas ChatGPT et n'exécute jamais l'action elle-même. VIA doit recevoir la proposition et afficher sa confirmation native Windows.
</aside>

<section class="card" aria-labelledby="device-heading">
  <h2 id="device-heading">1. Ordinateur appairé</h2>
  <p class="muted">Choisis le PC Windows déjà appairé à MEL. L'état en ligne, le verrou propriétaire et l'autorisation distante sont revérifiés par le Worker à chaque demande.</p>
  <label for="device">Appareil</label>
  <select id="device" disabled><option>Chargement des appareils…</option></select>
  <div id="device-meta" class="device-meta" aria-live="polite"></div>
  <div class="actions"><button id="refresh" type="button">Actualiser l'état</button></div>
  <div id="status" class="status warn" role="status" aria-live="polite">Connexion non vérifiée.</div>
</section>

<section class="card" aria-labelledby="click-heading">
  <h2 id="click-heading">2. Proposer un clic</h2>
  <p class="muted">Les coordonnées sont relatives à la zone cliente de la fenêtre que tu as sélectionnée dans le menu natif COMPANION de VIA. Ne mets pas les coordonnées de l'écran entier.</p>
  <div class="row">
    <div><label for="x">Coordonnée X</label><input id="x" type="number" inputmode="numeric" min="0" max="30000" step="1" value="100"></div>
    <div><label for="y">Coordonnée Y</label><input id="y" type="number" inputmode="numeric" min="0" max="30000" step="1" value="100"></div>
  </div>
  <div class="actions"><button id="click" class="primary" type="button" disabled>Envoyer une proposition de clic</button></div>
</section>

<section class="card" aria-labelledby="key-heading">
  <h2 id="key-heading">3. Proposer une touche</h2>
  <p class="muted">Liste fermée, identique à celle acceptée par le relais : Échap, Tab, flèches et F5. Aucune saisie libre ni raccourci clavier arbitraire.</p>
  <label for="key">Touche</label>
  <select id="key">
    <option value="escape">Échap</option><option value="tab">Tab</option>
    <option value="up">Flèche haut</option><option value="down">Flèche bas</option>
    <option value="left">Flèche gauche</option><option value="right">Flèche droite</option>
    <option value="f5">F5</option>
  </select>
  <div class="actions"><button id="send-key" class="primary" type="button" disabled>Envoyer une proposition de touche</button></div>
</section>

<section class="card" aria-labelledby="result-heading">
  <h2 id="result-heading">4. Résultat</h2>
  <div id="result" class="status" role="status" aria-live="polite">Aucune proposition envoyée.</div>
  <div class="actions"><button id="check-result" type="button" disabled>Vérifier le résultat signé</button></div>
  <p class="muted">« En attente de confirmation » signifie que le Worker a placé la demande en file. Cela ne prouve pas qu'elle a été exécutée. Confirme ou refuse l'opération dans la fenêtre Windows de VIA. Pour interrompre le contrôle, utilise l'arrêt d'urgence du menu natif COMPANION dans VIA.</p>
</section>

<footer>
  <p><strong>Limites actuelles</strong></p>
  <small>Pas de conversation ChatGPT dans cette page. Pas d'accès au terminal, aux fichiers, au lancement de programmes, au presse-papiers ou à la capture d'écran. L'interface n'enregistre aucun jeton dans le navigateur et n'utilise aucun stockage local.</small>
</footer>
</main>
<script>
'use strict';
const $=id=>document.getElementById(id);
let devices=[];
let selectedId='';
let canPropose=false;
let busy=false;
let lastProposal=null;
const status=$('status'),result=$('result'),deviceSelect=$('device');
function show(node,text,kind=''){
 node.textContent=text;
 node.className='status'+(kind?' '+kind:'');
}
function esc(value){return String(value??'');}
function currentDevice(){return devices.find(d=>d.id===selectedId)||null;}
function refreshButtons(){
 const enabled=!!currentDevice()&&canPropose&&!busy;
 $('click').disabled=!enabled;
 $('send-key').disabled=!enabled;
 $('refresh').disabled=busy;
 $('check-result').disabled=busy||!lastProposal;
 deviceSelect.disabled=busy||devices.length===0;
}
function renderDevice(){
 const d=currentDevice();
 $('device-meta').replaceChildren();
 if(!d){canPropose=false;show(status,'Aucun appareil Windows appairé sélectionnable.','warn');refreshButtons();return;}
 const online=d.online===true;
 const halted=d.halted===true;
 const remote=d.metadata?.remote_access_enabled===true;
 for(const [label,ok] of [['Windows',String(d.platform||'').toLowerCase()==='windows'],['En ligne',online],['Arrêt propriétaire inactif',!halted],['Accès distant activé',remote]]){
  const tag=document.createElement('span');tag.className='pill '+(ok?'ok':'no');tag.textContent=label+': '+(ok?'oui':'non');$('device-meta').append(tag);
 }
 canPropose=String(d.platform||'').toLowerCase()==='windows'&&online&&!halted&&remote;
 show(status,canPropose
  ?'PC prêt à recevoir une proposition. La confirmation Windows reste obligatoire.'
  :'PC non prêt : vérifie la connexion du Companion, l’arrêt propriétaire et l’autorisation locale dans VIA.','warn');
 refreshButtons();
}
async function readJson(response){
 const raw=await response.text();
 let data=null;try{data=raw?JSON.parse(raw):{};}catch{}
 if(!response.ok||!data||data.ok===false){
  const code=data?.code||'HTTP_'+response.status;
  throw new Error(code);
 }
 return data;
}
async function loadDevices(){
 if(busy)return;
 busy=true;refreshButtons();show(status,'Lecture de l’état MEL…','warn');
 try{
  const response=await fetch('/api/computer/v1/status',{method:'GET',headers:{accept:'application/json'},credentials:'same-origin',cache:'no-store'});
  const data=await readJson(response);
  devices=Array.isArray(data.devices)?data.devices.filter(d=>String(d.platform||'').toLowerCase()==='windows'):[];
  selectedId=devices.some(d=>d.id===data.selected_id)?data.selected_id:(devices[0]?.id||'');
  deviceSelect.replaceChildren();
  if(!devices.length){
   const option=document.createElement('option');option.value='';option.textContent='Aucun PC Windows appairé';deviceSelect.append(option);
  }else{
   for(const d of devices){const option=document.createElement('option');option.value=d.id;option.textContent=(d.name||d.id)+' — '+d.id;deviceSelect.append(option);}
   deviceSelect.value=selectedId;
  }
  renderDevice();
 }catch(error){
  devices=[];selectedId='';canPropose=false;
  show(status,'État indisponible : '+esc(error.message),'bad');
  deviceSelect.replaceChildren();const option=document.createElement('option');option.textContent='Impossible de lire les appareils';deviceSelect.append(option);
  refreshButtons();
 }finally{busy=false;refreshButtons();}
}
async function submitProposal(action,payload){
 const d=currentDevice();
 if(!d||!canPropose||busy)return;
 busy=true;refreshButtons();show(result,'Transmission de la proposition…','warn');
 try{
  const body={computer_id:d.id,action,payload};
  const response=await fetch('/api/computer/v1/proposals',{method:'POST',headers:{'content-type':'application/json',accept:'application/json'},credentials:'same-origin',cache:'no-store',redirect:'error',body:JSON.stringify(body)});
  const data=await readJson(response);
  if(data.status!=='PENDING'||typeof data.request_id!=='string'||data.executed===true)throw new Error('REPONSE_PROPOSITION_INATTENDUE');
  const expires=Number(data.expires_at);
  const expiry=Number.isFinite(expires)?new Date(expires).toLocaleTimeString():'bientôt';
  lastProposal={computer_id:d.id,request_id:data.request_id};
  show(result,'Proposition mise en file — '+data.request_id+'. Expiration : '+expiry+'. Exécution non confirmée : attends la demande native Windows dans VIA.','good');
 }catch(error){
  show(result,'Proposition refusée ou indisponible : '+esc(error.message),'bad');
 }finally{
  busy=false;refreshButtons();
 }
}
async function checkResult(){
 if(!lastProposal||busy)return;
 busy=true;refreshButtons();show(result,'Vérification de l’accusé de réception signé…','warn');
 try{
  const query=new URLSearchParams(lastProposal);
  const response=await fetch('/api/computer/v1/proposals/status?'+query.toString(),{method:'GET',headers:{accept:'application/json'},credentials:'same-origin',cache:'no-store'});
  const data=await readJson(response);
  if(data.status==='RECEIVED'&&data.executed===true&&data.execution_verified===true&&data.receipt_status==='completed'){
   show(result,'COMPANION déclare une exécution terminée dans son accusé signé. Le mouvement réel de la souris n’est pas vérifié indépendamment.','good');
  }else if(data.status==='RECEIVED'){
   show(result,'Accusé de réception reçu : '+esc(data.receipt_status)+'. Exécution non confirmée.','warn');
  }else{
   show(result,'Proposition : '+esc(data.status)+'. Aucun accusé de réception d’exécution vérifiée.','warn');
  }
 }catch(error){show(result,'Vérification impossible : '+esc(error.message),'bad');}
 finally{busy=false;refreshButtons();}
}
$('check-result').addEventListener('click',checkResult);
deviceSelect.addEventListener('change',()=>{selectedId=deviceSelect.value;renderDevice();});
$('refresh').addEventListener('click',loadDevices);
$('click').addEventListener('click',()=>{
 const x=Number($('x').value),y=Number($('y').value);
 if(!Number.isSafeInteger(x)||!Number.isSafeInteger(y)||x<0||y<0||x>30000||y>30000){
  show(result,'Coordonnées invalides : nombres entiers entre 0 et 30000.','bad');return;
 }
 submitProposal('windows.input.click',{x,y});
});
$('send-key').addEventListener('click',()=>submitProposal('windows.input.key',{key:$('key').value}));
loadDevices();
</script>
</body>
</html>`;
}
