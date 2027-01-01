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

// Both history endpoints currently expose at most the latest 80 rows.
export function melHistoryWindow(data,log,render) {
  const rows=data.messages.filter(row=>['user','assistant','mel'].includes(String(row?.role).toLowerCase()));
  const earlier=rows.slice(0,-60);
  const marker=document.createElement('div');
  marker.className='history-window';
  log.appendChild(marker);
  const boundary=data.has_more===true||data.messages.length>=80&&data.has_more!==false;
  function refresh(){
    marker.replaceChildren();
    if(earlier.length){
      const button=document.createElement('button');
      button.type='button';
      button.textContent='Afficher les '+Math.min(20,earlier.length)+' messages précédents';
      button.onclick=()=>{
        const anchor=marker.nextElementSibling;
        const top=anchor?.getBoundingClientRect().top,scroll=log.scrollTop;
        for(const row of earlier.splice(-20))log.insertBefore(render(row),anchor);
        refresh();
        log.scrollTop=scroll+(anchor?anchor.getBoundingClientRect().top-top:0);
        (marker.querySelector('button')||marker).focus({preventScroll:true});
      };
      marker.appendChild(button);
    }
    if(boundary)marker.append(' Historique limité aux derniers messages reçus. Des échanges plus anciens peuvent manquer.');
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
