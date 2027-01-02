/** Browser runtime for the canonical MEL normal page. Kept external so
 * browser security policies and HTML templating cannot disable all controls.
 */
import { AVATAR_MOTION_SOURCE } from './avatar-motion-runtime.js';
import { WAKE_WORD_RUNTIME_SOURCE } from './wake-word-runtime.js';
import { CHAT_RICH_RENDERER_SOURCE } from './chat-rich-renderer.js';
import { LOCAL_PHOTO_PREVIEW_SOURCE } from './local-photo-preview.js';
import { MEL_PAGE_NAME_SHIM } from './page-name-shim.js';
import { MEL_CHAT_STREAM_SOURCE } from './mel-chat-stream.js';
import { CHAT_COMPUTE_SOURCE } from './chat-compute-choice.js';
import { CHAT_SESSION_SOURCE, CHAT_HISTORY_SOURCE } from './chat-session.js';

const queueRuntime = `
let failedChatTurn=null;
function markCancelled(item, active=false) {
  const node=item?.node;
  if (!node) return;
  setPending(node,false);
  node.dataset.outcome='CANCELLED';
  const who=node.querySelector('.who');
  if (who) who.textContent=active?'Réponse interrompue':'Envoi annulé';
}
function stopQueuedTurns() {
  stopRequested=true;
  for (const queued of messageQueue) markCancelled(queued);
  messageQueue.length=0;
  chatAbort?.abort();
  melSetAvatarState('idle','interrupted');
  status.textContent=sending?'Réponse interrompue.':'Aucune réponse en cours.';
}
async function pumpQueue() {
  if (sending) return;
  // A manual retry belongs before any questions queued during the failure.
  // Keep the original bubble and its attachments, and use the fresh choice
  // of engine from the explicit submit. Never send a retry on our own.
  if (failedChatTurn) {
    const index=messageQueue.findIndex(row=>row.client_message_id===failedChatTurn.client_message_id && row.text===failedChatTurn.text);
    if (index!==-1) {
      const [retry]=messageQueue.splice(index,1);
      const node=failedChatTurn.node;
      if (node?.isConnected) {
        retry.node?.remove();
        node.classList.remove('failed');
        node.querySelector('[data-chat-error]')?.remove();
        retry.node=node;
      }
      messageQueue.unshift(retry);
    }
    failedChatTurn=null;
  }
  sending=true;
  send.textContent='Ajouter';
  try {
    while (messageQueue.length) {
      const item=messageQueue.shift();
      setPending(item.node,false);
      melSetAvatarState('thinking','chat-request');
      status.textContent=item.text.length>LEGACY_INPUT?'Lecture du prompt long par Gen2…':'MEL réfléchit…';
      chatAbort=new AbortController();
      stopRequested=false;
      try {
        const theme=currentTheme();
        const d=await melChatFetch({
          text:item.text, conversation_id:conversationId, device_id:deviceId,
          client_message_id:item.client_message_id, ui_theme:theme, input_source:item.source||'text',
          ...item.compute,
          intent_context:{ui_theme:theme,surface:'mel-normal'}
        }, {
          signal:chatAbort.signal,
          view:{status,log:messages,createBubble:()=>add('mel','')},
          onProgress:step=>{ if(step.status==='running')status.textContent=step.label; }
        });
        if (stopRequested) { markCancelled(item,true); break; }
        if (!d.text && !d.media?.length && !d.proof_url && !d.agent_steps) throw Error('Réponse vide.');
        if (!d.streamed) add('mel',d.text,true,d);
        if (d.outcome==='PARTIAL_ERROR') {
          status.textContent='Réponse interrompue.';
          continue;
        }
        if (d.outcome==='ERROR') {
          status.textContent=melReceiptNotice(d)||'Échec de la demande.';
          continue;
        }
        melSetAvatarState('speaking','reply');
        speakUntil=Date.now()+Math.min(8000,Math.max(1200,String(d.text||'').length*24));
        status.textContent=melReceiptNotice(d)||(d.development_job?'Développement enregistré.':d.long_input?'Prompt long traité.':d.archive_saved===false?'Réponse reçue, historique non sauvegardé.':'');
      } catch(e) {
        if (stopRequested) { markCancelled(item,true); status.textContent='Réponse interrompue.'; break; }
        failedChatTurn=item;
        retryTurnId=item.client_message_id||'';
        retryTurnText=item.text||'';
        item.node?.classList.add('failed');
        const w=item.node?.querySelector('.who');
        if(w)w.textContent='Adrien · à réessayer';
        if(!input.value.trim())input.value=item.text;
        updateCount();
        const why=['TimeoutError','AbortError'].includes(e.name)?'Délai dépassé, tu peux réessayer.':e.message;
        const notice=document.createElement('div');
        notice.dataset.chatError='true';
        notice.setAttribute('role','alert');
        notice.style.cssText='margin-top:.65rem;line-height:1.45;overflow-wrap:anywhere';
        const count=messageQueue.length;
        notice.textContent=why+(count?' '+count+(count===1?' message en attente.':' messages en attente.'):'');
        item.node?.appendChild(notice);
        status.textContent=why;
        // Scroll the failed question, not the last dependent turn. Keep the
        // notice clear of the fixed theme button even in landscape.
        const area=messages.getBoundingClientRect();
        const rect=notice.getBoundingClientRect();
        if (rect.height && area.height) {
          messages.scrollTop+=rect.top-area.top-Math.max(8,(area.height-rect.height)/2);
          const visible=notice.getBoundingClientRect();
          if (visible.top<56) window.scrollBy(0,visible.top-56);
          else if (visible.bottom>window.innerHeight) window.scrollBy(0,visible.bottom-window.innerHeight+8);
        }
        break;
      } finally { chatAbort=null; }
    }
  } finally {
    sending=false;
    send.textContent='Envoyer';
    const wait=Math.max(0,speakUntil-Date.now());
    if(wait>0)setTimeout(()=>{if(melAvatarMotionState==='speaking')melSetAvatarState('idle','speech-complete')},wait);
    else melSetAvatarState('idle','chat-complete');
    input.focus({preventScroll:Boolean(failedChatTurn)});
  }
}
`;

export const NORMAL_RUNTIME_SOURCE = [
  MEL_PAGE_NAME_SHIM, AVATAR_MOTION_SOURCE, CHAT_RICH_RENDERER_SOURCE, LOCAL_PHOTO_PREVIEW_SOURCE,
  MEL_CHAT_STREAM_SOURCE, CHAT_SESSION_SOURCE, CHAT_HISTORY_SOURCE,
  "\nif('serviceWorker' in navigator){window.addEventListener('load',()=>navigator.serviceWorker.register('/sw.js',{scope:'/'}).catch(()=>{}),{once:true})}\nconst MAX_INPUT=100000,LEGACY_INPUT=12000,themeButtons=[...document.querySelectorAll('[data-mel-theme-choice]')],THEMES=themeButtons.map(b=>b.dataset.melThemeChoice),AVATARS=Object.fromEntries(themeButtons.map(b=>[b.dataset.melThemeChoice,b.dataset.melAvatar]));\nconst input=document.getElementById('promptInput'),send=document.getElementById('send'),interrupt=document.getElementById('interrupt'),uncensored=document.getElementById('uncensored'),status=document.getElementById('status'),messages=document.getElementById('messages'),empty=document.getElementById('empty'),full=document.getElementById('full'),avatar=document.getElementById('melAvatar'),avatarImage=document.getElementById('melAvatarImage'),voiceStatus=document.getElementById('voiceStatus'),drop=document.getElementById('drop'),fileInput=document.getElementById('fileInput'),charCount=document.getElementById('charCount'),themeTrigger=document.getElementById('themeTrigger'),themePanel=document.getElementById('themePanelV3'),previousMessage=document.getElementById('previousMessage'),attachments=document.getElementById('attachments');let sending=false,chatAbort=null,stopRequested=false,speakUntil=0,recognition=null,listening=false,messageQueue=[],pendingFiles=[],retryTurnId='',retryTurnText='';melSetAvatarState('idle','runtime-ready');\nfunction stableId(key){try{let v=localStorage.getItem(key);if(!v){v=crypto.randomUUID();localStorage.setItem(key,v)}return v}catch{return crypto.randomUUID()}}let conversationId=melTabConversation().id;const deviceId=stableId('mel.device');\nfunction normalizeTheme(v){v=String(v||'');if(v==='religious')v='guadix';return THEMES.includes(v)?v:'classic'}function currentTheme(){return normalizeTheme(document.documentElement.dataset.theme)}function setTheme(value){const theme=normalizeTheme(value);document.documentElement.dataset.theme=theme;avatarImage.src=AVATARS[theme];themeButtons.forEach(b=>{const selected=b.dataset.melThemeChoice===theme;b.classList.toggle('active',selected);b.setAttribute('aria-pressed',String(selected))});try{localStorage.setItem('mel.theme.v4',theme);localStorage.setItem('mel.theme.v3',theme);localStorage.setItem('mel.theme.v2',theme);localStorage.setItem('mel.theme',theme)}catch{}closeThemeMenu()}function closeThemeMenu(restore=false){themePanel.classList.remove('open');themeTrigger.setAttribute('aria-expanded','false');if(restore)themeTrigger.focus({preventScroll:true})}\ntry{setTheme(localStorage.getItem('mel.theme.v4')||localStorage.getItem('mel.theme.v3')||localStorage.getItem('mel.theme.v2')||localStorage.getItem('mel.theme')||'classic')}catch{setTheme('classic')}\nthemeTrigger.addEventListener('click',()=>{const open=!themePanel.classList.contains('open');themePanel.classList.toggle('open',open);themeTrigger.setAttribute('aria-expanded',String(open))});themeButtons.forEach(b=>b.addEventListener('click',()=>{setTheme(b.dataset.melThemeChoice);themeTrigger.focus({preventScroll:true})}));document.addEventListener('click',e=>{if(!e.target.closest('.theme-switch'))closeThemeMenu()});document.addEventListener('keydown',e=>{if(e.key==='Escape'&&themePanel.classList.contains('open')&&e.target?.closest('.theme-switch')){e.preventDefault();closeThemeMenu(true)}});\nfunction updateCount(){charCount.textContent=input.value.length.toLocaleString('fr-FR')+' / '+MAX_INPUT.toLocaleString('fr-FR')}input.addEventListener('input',updateCount);updateCount();\nfunction add(role,text,scroll=true,metadata={}){empty?.remove();document.querySelector('.window')?.classList.remove('empty-chat');const d=document.createElement('div');d.className='msg '+(role==='user'?'user':'mel');if(role==='mel'&&(['RESULT','ERROR','PARTIAL_ERROR'].includes(metadata?.outcome)||metadata?.stream_error||metadata?.streamed&&metadata.truncated||metadata?.receipts?.length))d.dataset.outcome=melReplyOutcome(metadata);if(['normal','code','conversation'].includes(metadata?.mode))d.dataset.mode=metadata.mode;const w=document.createElement('span');w.className='who';w.textContent=role==='user'?'Adrien':'MEL';const c=document.createElement('div');if(role==='user'||typeof melRenderRichText!=='function')c.textContent=String(text??'');else melRenderRichText(c,String(text??''),metadata);d.append(w,c);messages.appendChild(d);if(scroll)messages.scrollTop=messages.scrollHeight;return d}function setPending(n,v){if(!n)return;n.classList.toggle('pending',v);const w=n.querySelector('.who');if(w)w.textContent=v?'Adrien · en attente':'Adrien'}\nconst localMediaObjectUrls=new Set();function localPlayableMedia(file){const type=String(file.type||'').toLowerCase(),name=String(file.name||'').toLowerCase(),generic=!type||type==='application/octet-stream';const isVideo=type.startsWith('video/')||(generic&&['.mp4','.mov','.mkv','.avi','.webm','.m4v'].some(ext=>name.endsWith(ext)));const isAudio=!isVideo&&(type.startsWith('audio/')||(generic&&['.mp3','.wav','.m4a','.ogg','.oga','.opus','.flac'].some(ext=>name.endsWith(ext))));let mediaUrl=null;if(isVideo||isAudio){try{mediaUrl=URL.createObjectURL(file);localMediaObjectUrls.add(mediaUrl)}catch{}}return {isVideo,isAudio,mediaUrl}}function appendLocalMedia(host,item,small=false){const url=item.mediaUrl||item.localUrl;if(!url||!host)return;const kind=item.isVideo?'video':item.isAudio?'audio':'img';const media=document.createElement(kind);media.src=url;media.setAttribute('aria-label','Fichier local : '+item.name);media.style.cssText='display:block;max-width:100%;width:'+(small?'150px':'min(360px,100%)')+';max-height:'+(small?'105px':'270px')+';object-fit:contain;border-radius:8px;margin-top:7px';if(kind==='video'||kind==='audio'){media.controls=true;media.preload='metadata';media.autoplay=false}else media.alt='Photo jointe : '+item.name;host.appendChild(media)}window.addEventListener('pagehide',()=>{for(const url of localMediaObjectUrls)URL.revokeObjectURL(url);localMediaObjectUrls.clear()},{once:true});function showSentPhotos(node,items){const host=node?.querySelector('div');if(!host)return;for(const item of items)appendLocalMedia(host,item)}\nfunction renderPendingFiles(){attachments.innerHTML='';pendingFiles.forEach((item,index)=>{const group=document.createElement('div');group.style.cssText='display:flex;align-items:center;gap:7px;flex-wrap:wrap;max-width:100%';if(item.localUrl||item.mediaUrl)appendLocalMedia(group,item,true);const b=document.createElement('button');b.type='button';b.className='attachment-chip';b.textContent=(item.isImage?'🖼️ ':item.isVideo?'🎞️ ':item.isAudio?'🎵 ':'📎 ')+item.name+(item.isImage&&item.analysisStatus!=='IMAGE_DESCRIBED'?' · analyse visuelle indisponible':'')+(item.partialPreview?' · extrait partiel':'')+' · retirer';b.setAttribute('aria-label','Retirer '+item.name+(item.partialPreview?' · extrait partiel':''));b.onclick=()=>{pendingFiles.splice(index,1);if(item.mediaUrl){URL.revokeObjectURL(item.mediaUrl);localMediaObjectUrls.delete(item.mediaUrl)}renderPendingFiles()};group.appendChild(b);attachments.appendChild(group)})}\nfunction queueMessage(text=input.value,source='text'){const raw=String(text||''),original=raw.trim(),staged=pendingFiles.slice();text=raw;for(const item of staged){const attachment=melAttachmentContext(item);text+=(text?'\\n\\n':'Analyse ce fichier en tenant compte de son contenu.\\n\\n')+attachment}if(!text.trim())return;if(text.length>MAX_INPUT){status.textContent='Message trop long : '+MAX_INPUT.toLocaleString('fr-FR')+' caractères maximum.';return}pendingFiles.splice(0,staged.length);renderPendingFiles();input.value='';updateCount();const node=add('user',(original||'Pièce jointe')+(staged.length?' · '+staged.map(x=>'📎 '+x.name).join(', '):''));showSentPhotos(node,staged);setPending(node,sending||messageQueue.length>0);messageQueue.push({text,node,source,compute:document.getElementById('melLocalChat')?.checked ? {use_companion_compute:true,lora_mode:'automatic'} : {lora_mode:uncensored?.getAttribute('aria-pressed')==='true'?'uncensored':'automatic'},client_message_id:(text===retryTurnText&&retryTurnId)?retryTurnId:(crypto.randomUUID?crypto.randomUUID():String(Date.now()))});retryTurnId='';retryTurnText='';if(sending)status.textContent='Message ajouté à la file.';pumpQueue();input.focus()}\n",
  queueRuntime,
  "send.addEventListener('click',()=>queueMessage());interrupt?.addEventListener('click',stopQueuedTurns);uncensored?.addEventListener('click',()=>{const on=uncensored.getAttribute('aria-pressed')!=='true';uncensored.setAttribute('aria-pressed',String(on));uncensored.classList.toggle('on',on);});input.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();queueMessage()}});full.addEventListener('click',()=>location.href='/professor');\nasync function resumePrevious(){if(previousMessage.getAttribute('aria-busy')==='true'||sending||messageQueue.length)return;const last=messages.lastChild;previousMessage.setAttribute('aria-busy','true');try{const r=await fetch('/api/mel/conversations/latest',{cache:'no-store',credentials:'same-origin'});const d=await r.json();if(!r.ok)throw new Error(d.error||('HTTP_'+r.status));if(!d?.conversation?.id)throw new Error('Aucune conversation précédente.');if(sending||messageQueue.length||last!==messages.lastChild)return;melCheckHistory(d);conversationId=melTabConversation(String(d.conversation.id)).id;messages.innerHTML='';melHistoryWindow(d,messages,row=>add(String(row.role).toLowerCase()==='user'?'user':'mel',row.content||row.text||'',false,row.metadata||{}));status.textContent='Échange précédent repris.'}catch(e){status.textContent='Reprise impossible : '+e.message}finally{previousMessage.setAttribute('aria-busy','false')}}previousMessage.addEventListener('click',resumePrevious);previousMessage.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();resumePrevious()}});\nlet mediaStream=null,recorder=null,voiceChunks=[];\nfunction voiceUi(active,text){listening=active;const message=String(text||'');const failed=!active&&/(erreur|indisponible|impossible|échec|failed)/i.test(message);melSetAvatarState(active?'listening':failed?'error':'idle','voice');voiceStatus.classList.toggle('active',active||!!text);voiceStatus.textContent=text||'Touchez son visage pour parler'}\nfunction releaseMic(){if(mediaStream){mediaStream.getTracks().forEach(track=>track.stop());mediaStream=null}}\nasync function transcribeRecordedAudio(blob){melSetAvatarState('thinking','voice-transcription');const form=new FormData();form.append('audio',blob,'voice.webm');const r=await fetch('/api/voice/transcribe',{method:'POST',body:form,credentials:'same-origin'});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||d.code||'TRANSCRIPTION_FAILED');if(!d.text)throw new Error('TRANSCRIPTION_EMPTY');input.value=String(d.text);updateCount();queueMessage(d.text,'voice-server-transcription')}\nasync function startMediaRecorderFallback(){if(!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined'){voiceUi(false,'Reconnaissance vocale et enregistrement micro indisponibles.');return false}try{mediaStream=await navigator.mediaDevices.getUserMedia({audio:true});voiceChunks=[];recorder=new MediaRecorder(mediaStream);recorder.addEventListener('dataavailable',e=>{if(e.data?.size)voiceChunks.push(e.data)});recorder.addEventListener('stop',async()=>{const type=recorder?.mimeType||'audio/webm';const blob=new Blob(voiceChunks,{type});releaseMic();voiceUi(false,'Transcription…');try{await transcribeRecordedAudio(blob);voiceUi(false,'Touchez son visage pour parler')}catch(e){voiceUi(false,'Micro : '+e.message)}});recorder.addEventListener('error',e=>{releaseMic();voiceUi(false,'Micro : '+(e.error?.message||'erreur enregistrement'))});recorder.start();voiceUi(true,'J’enregistre… Touchez à nouveau pour envoyer.');return true}catch(e){releaseMic();voiceUi(false,'Micro : '+e.message);return false}}\nfunction initVoice(){const SR=window.SpeechRecognition||window.webkitSpeechRecognition;if(!SR){voiceUi(false,'Micro du navigateur indisponible. L’enregistrement reste possible.');return}recognition=new SR();recognition.lang='fr-FR';recognition.interimResults=true;recognition.continuous=false;recognition.onstart=()=>voiceUi(true,'J’écoute…');recognition.onend=()=>{voiceUi(false,'Touchez son visage pour parler');window.melResumeWakeWord?.().catch?.(()=>{})};recognition.onerror=e=>voiceUi(false,'Micro : '+e.error);recognition.onresult=e=>{let final='',interim='';for(let i=e.resultIndex;i<e.results.length;i++){const t=e.results[i][0].transcript;e.results[i].isFinal?final+=t:interim+=t}input.value=final||interim;updateCount();if(final)queueMessage(final,'voice-browser-recognition')}}\nasync function toggleVoice(){window.melPauseWakeWord?.();if(recognition){listening?recognition.stop():recognition.start();return}const SR=window.SpeechRecognition||window.webkitSpeechRecognition;if(SR){initVoice();if(recognition)recognition.start();return}if(recorder?.state==='recording'){recorder.stop();return}await startMediaRecorderFallback()}\navatar.addEventListener('click',toggleVoice);avatar.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();toggleVoice()}});\nwindow.addEventListener('pagehide',releaseMic,{once:true});\nfunction filesFromTransfer(dt){const out=[],seen=new Set();const push=file=>{if(!file)return;const key=[file.name,file.size,file.type,file.lastModified].join('|');if(seen.has(key))return;seen.add(key);out.push(file)};for(const file of [...(dt?.files||[])])push(file);for(const item of [...(dt?.items||[])]){if(item?.kind==='file')push(item.getAsFile?.())}return out}\ninput.addEventListener('paste',e=>{const files=filesFromTransfer(e.clipboardData);if(!files.length)return;e.preventDefault();handleFiles(files,'clipboard')});\ndrop.addEventListener('click',()=>fileInput.click());drop.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();fileInput.click()}});drop.addEventListener('dragover',e=>{e.preventDefault();drop.classList.add('drag')});drop.addEventListener('dragleave',()=>drop.classList.remove('drag'));drop.addEventListener('drop',e=>{e.preventDefault();drop.classList.remove('drag');handleFiles(filesFromTransfer(e.dataTransfer),'drag-drop')});fileInput.addEventListener('change',e=>{const files=[...e.target.files];e.target.value='';handleFiles(files,'file-picker')});async function handleFiles(files,source='file-upload'){for(const file of files){status.textContent='Envoi de '+file.name+'…';const fd=new FormData();fd.append('file',file);try{const r=await fetch('/api/files/upload',{method:'POST',body:fd});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.code||'upload');if(d?.ok!==true||typeof d?.id!=='string'||!d.id.trim())throw new Error('FILE_UPLOAD_NOT_ACKNOWLEDGED');const localUrl=await melLocalPhotoPreview(file);const localMedia=localPlayableMedia(file);const partialPreview=d.truncated===true||String(d.preview_text||'').length>80000;const preview=String(d.preview_text||'').slice(0,80000);pendingFiles.push({...localMedia,name:file.name,source,stored:Boolean(d.stored),id:d.id||null,preview,partialPreview,isImage:/^image\\//i.test(file.type),analysisStatus:String(d.analysis_status||''),localUrl});renderPendingFiles();status.textContent=(source==='clipboard'?'Collé · ':'')+'pièce jointe prête : '+file.name+(partialPreview?' · extrait partiel, fin du fichier non transmise au modèle':'')+(localMedia.isVideo?' · vidéo non analysée':localMedia.isAudio&&!preview?' · audio non transcrit':/^image\\//i.test(file.type)&&d.analysis_status!=='IMAGE_DESCRIBED'?' · photo non analysée ('+(d.analysis_status||'inconnue')+')':'')}catch(e){status.textContent='Échec du fichier : '+file.name+' · '+(e.message||'erreur')}}}\ninitVoice();\n",
  // Tab can leave the popup without a click. Keep the newly focused control active.
  `document.addEventListener('focusin',event=>{
    if(themePanel.classList.contains('open')&&!event.target?.closest?.('.theme-switch'))
      closeThemeMenu();
  });`,
  CHAT_COMPUTE_SOURCE, WAKE_WORD_RUNTIME_SOURCE,
].join('\n');
