// Device identity is shared. The active conversation belongs to one tab.
// If storage is blocked, the page still has its own in-memory conversation.
export function melTabConversation(nextId) {
  const key = 'mel.tab.conversation';
  const valid = value => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(value);
  let current;
  try { current = sessionStorage.getItem(key); } catch {}
  if (nextId === undefined && valid(current)) return { id:current, restored:true };
  if (nextId !== undefined && !valid(nextId)) throw Error('INVALID_CONVERSATION_ID');
  const id = nextId || crypto.randomUUID();
  try { sessionStorage.setItem(key, id); } catch {}
  return { id, restored:false };
}
export const CHAT_SESSION_SOURCE = melTabConversation.toString();

// Each page is anchored to the oldest returned (timestamp, id) pair.
export function melHistoryWindow(data,log,render) {
  const rows=data.messages.filter(row=>['user','assistant','mel'].includes(String(row?.role).toLowerCase()));
  const earlier=rows.slice(0,-60);
  const marker=document.createElement('div');
  marker.className='history-window';
  log.appendChild(marker);
  const boundary=data.has_more===true||data.messages.length>=80&&data.has_more!==false;
  let before=data.has_more===true ? data.before : null;
  let error='';
  const seen=new Set(data.messages.map(row=>row.id));
  function refresh(){
    marker.replaceChildren();
    if(earlier.length||before){
      const button=document.createElement('button');
      button.type='button';
      button.textContent=!earlier.length?'Charger les messages précédents':'Afficher les '+Math.min(20,earlier.length)+' messages précédents';
      button.onclick=async()=>{
        if(button.disabled)return;
        if(!earlier.length && before){
          button.disabled=true;
          try{
            const query=new URLSearchParams({id:data.conversation.id,before_id:before.id,before_timestamp:String(before.timestamp)});
            const response=await fetch('/api/mel/conversations/by-id?'+query,{credentials:'same-origin',cache:'no-store'});
            if(!response.ok)throw Error('HTTP');
            const page=await response.json();
            if(marker.parentNode!==log)return;
            melCheckHistory(page);
            if(page.conversation?.id!==data.conversation.id || (page.has_more&&(!page.before||seen.has(page.before.id))))throw Error('PAGE');
            for(const row of page.messages){
              if(!row.id||seen.has(row.id))continue;
              seen.add(row.id);
              if(['user','assistant','mel'].includes(String(row.role).toLowerCase()))earlier.push(row);
            }
            before=page.has_more?page.before:null;
            error='';
          }catch{
            error=' Chargement impossible. Réessaie.';
            refresh();
            return;
          }
        }
        const anchor=marker.nextElementSibling;
        const top=anchor?.getBoundingClientRect().top,scroll=log.scrollTop;
        const visible=earlier.slice(-20);
        for(const row of visible)log.insertBefore(render(row),anchor);
        earlier.splice(-visible.length);
        refresh();
        log.scrollTop=scroll+(anchor?anchor.getBoundingClientRect().top-top:0);
        (marker.querySelector('button')||marker).focus({preventScroll:true});
      };
      marker.appendChild(button);
    }
    if(error)marker.append(error);
    if(boundary&&!data.before)marker.append(' Historique limité aux derniers messages reçus. Des échanges plus anciens peuvent manquer.');
    if(rows.length<data.messages.length)marker.append(' Certains messages ne sont pas affichables.');
    marker.tabIndex=-1;
    if(!marker.childNodes.length)marker.remove();
  }
  refresh();
  for(const row of rows.slice(-60))render(row);
  log.scrollTop=log.scrollHeight;
}
export function melCheckHistory(data) {
  if(data?.ok!==true||!Array.isArray(data.messages))throw Error('Historique incomplet ou indisponible.');
  if(String(data.conversation?.status).toLowerCase()==='archived')throw Error('Conversation archivée. Reprise active non confirmée.');
}
export const CHAT_HISTORY_SOURCE=[melCheckHistory,melHistoryWindow].map(fn=>fn.toString()).join('\n');
