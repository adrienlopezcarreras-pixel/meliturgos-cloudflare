// Emitted inside the Professor runtime, sharing its authenticated request helpers.
export const OWNER_REQUESTS_SOURCE=String.raw`
let ownerReading=false,ownerSending=false,ownerSnapshot='';
async function loadOwnerRequests(){
  const box=qs('#ownerRequests');
  if(!box||ownerReading||ownerSending)return;
  ownerReading=true;
  box.querySelector('[data-owner-retry]')?.remove();
  const url='/api/mel/owner-requests';
  const el=(tag,props={},kids=[])=>{const n=Object.assign(document.createElement(tag),props);n.append(...kids);return n};
  const notice=box.querySelector('[role=status]')||el('small');
  notice.setAttribute('role','status');
  notice.textContent='Vérification des demandes…';
  box.prepend(notice);box.hidden=false;
  box.querySelectorAll('button').forEach(b=>b.disabled=true);
  try{
    const data=await jfetch(url,{cache:'no-store'});
    const rows=data?.requests;
    if(data?.ok!==true||!Array.isArray(rows)||rows.some(r=>!r?.id||r.status!=='PENDING'||!['AUTH','TEXT'].includes(r.kind)))throw Error('Liste invalide');
    const snapshot=JSON.stringify(rows);
    box.hidden=!rows.length;
    notice.textContent='';
    if(snapshot===ownerSnapshot){
      box.querySelectorAll('button').forEach(b=>b.disabled=false);
      return;
    }
    const drafts=new Map([...box.querySelectorAll('textarea')].map(t=>[t.dataset.request,t.value]));
    box.replaceChildren(notice);ownerSnapshot=snapshot;
    if(!rows.length)return;
    box.append(el('strong',{textContent:'MEL attend de vous'}));
    for(const r of rows){
      const note=el('small');
      const field=r.kind==='TEXT'?el('textarea',{rows:2,placeholder:'Votre réponse (jamais de mot de passe ni de clé)',style:'width:100%'}):null;
      if(field){field.dataset.request=r.id;field.value=drafts.get(r.id)||'';field.setAttribute('aria-label',r.question||r.title)}
      const send=el('button',{type:'button',className:'primary',id:'ownerRequestSend-'+r.id,textContent:field?'Envoyer à MEL':'C’est fait'});
      send.onclick=async()=>{
        if(ownerReading||ownerSending||send.disabled)return;
        if(field&&!field.value.trim()){note.textContent='Saisissez une réponse.';field.focus();return}
        ownerSending=true;
        box.querySelectorAll('button').forEach(b=>b.disabled=true);
        note.textContent='Envoi en cours…';
        try{
          const d=await jfetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:r.id,answer:field?.value||''})});
          if(d?.ok!==true||d.status!=='ANSWERED'||d.id!==r.id)throw Error(d?.error||'Reçu non confirmé');
          if(field)field.value='';
          notice.textContent='Réponse enregistrée. '+(d.mission?.ok===false?'Échec de la mise en file.':d.mission?.ok===true&&d.mission.job_id?'Mission '+d.mission.job_id+' · '+(d.mission.status||'état inconnu')+' · exécution non vérifiée.':'Aucune reprise confirmée.');
          note.textContent='';
        }catch(e){
          notice.textContent=/SECRET/.test(String(e?.message))?'Refusé : utilisez les Connecteurs pour les clés.':'Envoi non confirmé · '+e.message;
          note.textContent='';
        }finally{
          ownerSending=false;
          const receipt=notice.textContent;
          await loadOwnerRequests();
          if(!box.hidden&&notice.textContent)notice.textContent=receipt+' '+notice.textContent;
          else{notice.textContent=receipt;box.hidden=false}
        }
      };
      const link=r.link?el('a',{href:r.link,target:'_blank',rel:'noopener',textContent:'Ouvrir '}):null;
      box.append(el('div',{style:'margin-top:10px'},[el('b',{textContent:r.title}),el('p',{textContent:r.question,style:'margin:4px 0'}),...(link?[link]:[]),...(field?[field]:[]),send,' ',note]));
    }
  }catch(e){
    const denied=e.status===401||e.status===403;
    notice.textContent=denied?'Accès refusé aux demandes.':'Demandes indisponibles · données précédentes non vérifiées.';
    if(denied){box.replaceChildren(notice);ownerSnapshot=''}
    const retry=el('button',{type:'button',textContent:'Réessayer la lecture',onclick:loadOwnerRequests});
    retry.dataset.ownerRetry='1';box.append(retry);
  }finally{ownerReading=false}
}
`;
