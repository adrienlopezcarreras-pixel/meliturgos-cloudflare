import { CONNECTED_READ_PAGES } from '../chat/connected-read-summary.js';

// Render only fixed fields of the current authenticated response. Do not feed
// connector data into Markdown, links, media loading, storage or the archive.
export const CHAT_PRIVATE_READ_SOURCE = String.raw`
  const connectedPages=${JSON.stringify(CONNECTED_READ_PAGES)};
  function appendReadDetails(root,data){
    if(data?.replayed||data?.response_mode==='archived-connected-read'||!Array.isArray(data?.tool_results))return;
    const clean=value=>typeof value==='string'?value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g,' ').trim().slice(0,200):'';
    const when=value=>{
      const raw=clean(value);
      if(!/^\d{4}-\d{2}-\d{2}(?:$|T.*(?:Z|[+-]\d{2}:\d{2})$)/.test(raw))return '';
      const d=new Date(raw);
      if(!Number.isFinite(d.getTime()))return '';
      return new Intl.DateTimeFormat('fr-FR',{timeZone:'Europe/Paris',day:'2-digit',month:'2-digit',
        ...(raw.length===10?{year:'numeric'}:{hour:'2-digit',minute:'2-digit'})}).format(d);
    };
    function title(key,item){
      if(key==='events'){
        if(item.status==='cancelled')return 'Événement annulé';
        return [when(item.start?.dateTime||item.start?.date),clean(item.summary)||'Événement sans titre'].filter(Boolean).join(' · ');
      }
      if(key==='messages'&&item.metadata_error)return 'Objet indisponible'+
        (/^GMAIL_(?:AUTH_REQUIRED|METADATA_FAILED(?:_NETWORK|_TIMEOUT|_AUTH|_INVALID_RESPONSE|_RATE_LIMITED)?)$/.test(String(item.metadata_error))?' · '+item.metadata_error:'');
      if(key==='messages')return typeof item.subject!=='string'?'Objet indisponible':
        [when(item.received_at),clean(item.subject)||'Message sans objet'].filter(Boolean).join(' · ');
      if(key==='files')return clean(item.name)||'Nom indisponible';
      if(key==='contacts')return clean(item.names?.[0]?.displayName)||'Nom indisponible';
      return clean(item.title)||'Titre indisponible';
    }
    for(const row of data.tool_results.slice(0,10)){
      if(row?.status!=='SUCCEEDED'||row.status_only||typeof row.capability!=='string'||!Object.hasOwn(connectedPages,row.capability))continue;
      const [key,service]=connectedPages[row.capability],result=row.result;
      if(!result||result.ok===false||result.status&&result.status!=='SUCCEEDED')continue;
      const items=result[key];
      if(!Array.isArray(items)||!items.length||items.length!==result.count||items.some(item=>!item||typeof item!=='object'||Array.isArray(item)))continue;
      const partial=items.length>50||result.has_more===true||result.incomplete_search===true||result.content_truncated===true;
      const titles=items.slice(0,50).map(item=>title(key,item));
      const block=document.createElement('details'),summary=document.createElement('summary');
      block.className='mel-read-page';
      const subject={messages:'les objets',events:'les horaires et titres',files:'les noms de fichiers',contacts:'les noms'}[key]||'les titres';
      const label=()=>{summary.textContent=(block.open?'Masquer ':'Voir ')+subject+' · '+service+(partial?' · aperçu partiel':'')};
      label();
      block.appendChild(summary);
      block.addEventListener('toggle',()=>{
        label();
        block.querySelector('ol')?.remove();
        if(!block.open)return;
        const list=document.createElement('ol');
        for(const label of titles){
          const li=document.createElement('li');
          li.textContent=label;
          list.appendChild(li);
        }
        block.appendChild(list);
      });
      root.appendChild(block);
    }
  }
`;
