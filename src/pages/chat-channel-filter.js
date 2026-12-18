// Display only: no backend call, model routing, command or mission control.
export const CHAT_CHANNEL_MARKUP = `<div id="chatChannelFilter" class="actions chat-channel-filter" role="group" aria-label="Messages affichés">
<button type="button" class="ghost" data-chat-channel="mel" aria-controls="chatlog" aria-pressed="false">MEL <span data-channel-count="mel" hidden></span></button>
<button type="button" class="ghost" data-chat-channel="chat" aria-controls="chatlog" aria-pressed="false">Chat <span data-channel-count="chat" hidden></span></button>
<button type="button" class="primary" data-chat-channel="all" aria-controls="chatlog" aria-pressed="true">Tous</button>
</div>`;
export const CHAT_CHANNEL_CSS = `
#chatChannelFilter{margin:0 0 8px;gap:6px}
#chatChannelFilter button{min-height:36px;padding:6px 12px;gap:6px}
#chatChannelFilter [data-channel-count]{background:#334155;border-radius:999px;min-width:1.35em;padding:1px 5px;text-align:center;font-size:.78rem}
#chatChannelFilter [data-channel-count][hidden]{display:none}
#chatlog[data-channel-view="mel"]>:not([data-core-key]),#chatlog[data-channel-view="chat"]>[data-core-key]{display:none!important}
`;

// One log, one filter. Keep nodes (including media, streaming output and
// approval buttons) intact. CORE read state is owned by the existing notice
// feed; this controller never marks one of those notices as read.
export function mountChatChannelFilter({log,controls,storage,onChange=()=>{}}){
 const key='mel.chat.channel.v1',modes=['mel','chat','all'];
 let mode='all',unreadChat=0;
 try{const saved=storage?.getItem(key);if(modes.includes(saved))mode=saved;}catch{}
 const buttons=Array.from(controls.querySelectorAll('[data-chat-channel]'));
 const isCore=node=>Boolean(node?.dataset?.coreKey);
 const visible=node=>mode==='all'||(mode==='mel'?isCore(node):!isCore(node));
 const count=(channel,n)=>{
  const badge=controls.querySelector('[data-channel-count="'+channel+'"]');
  if(badge){badge.hidden=n===0;badge.textContent=String(n);}
 };
 const refresh=()=>{
  log.dataset.channelView=mode;
  for(const button of buttons){
   const active=button.dataset.chatChannel===mode;
   button.setAttribute('aria-pressed',String(active));
   button.classList.toggle('primary',active);
   button.classList.toggle('ghost',!active);
  }
  count('mel',Array.from(log.children).filter(isCore).length);
  count('chat',unreadChat);
 };
 const select=next=>{
  if(!modes.includes(next))return;
  mode=next;
  if(mode!=='mel')unreadChat=0;
  try{storage?.setItem(key,mode);}catch{}
  refresh();log.scrollTop=log.scrollHeight;onChange(mode);
 };
 for(const button of buttons)button.addEventListener('click',()=>select(button.dataset.chatChannel));
 refresh();
 return {
  get mode(){return mode;},
  select,refresh,
  incomingChat(){if(mode==='mel')unreadChat++;refresh();},
  resetChat(){unreadChat=0;refresh();},
  latestVisible(){return Array.from(log.children).reverse().find(visible)||null;},
  latestChat(){return Array.from(log.children).reverse().find(node=>!isCore(node))||null;}
 };
}
export const CHAT_CHANNEL_SOURCE=mountChatChannelFilter.toString();
