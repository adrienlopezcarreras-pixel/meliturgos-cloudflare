// VIA ONE — explicit browser transfer, never an authenticated session. Developed by Adrien Lopez.
const path='/via-one/device-binding';
export function mountDeviceBinding(document,window){
 const input=document.getElementById('binding'),button=document.getElementById('exchange'),status=document.getElementById('status'),login=document.getElementById('login');
 let active=true,busy=false,finished=false,generation=0;
 function render(){input.disabled=button.disabled=!active||busy||finished;}
 input.value='';login.hidden=true;render();
 button.addEventListener('click',async()=>{
  if(!active||busy||finished)return;
  if(!/^[a-f0-9]{64}$/.test(input.value)){input.value='';status.textContent='Liaison invalide. Préparez une nouvelle liaison dans VIA.';return;}
  if(!window.confirm('Transférer la liaison temporaire de VIA vers ce navigateur ? Vous devrez ensuite vous authentifier sur le site officiel.')){input.value='';return;}
  const body=JSON.stringify({binding_token:input.value});input.value='';busy=true;const attempt=generation;render();status.textContent='Vérification de la liaison…';
  try{
   const response=await window.fetch('/api/via-one/identity/v1/device-binding/exchange',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'Content-Type':'application/json'},body});
   if(!active||attempt!==generation)return;
   if(response.status!==200)throw Error('DENIED');
   const data=await response.json();
   if(!active||attempt!==generation)return;
   if(!data||Object.keys(data).length!==3||data.ok!==true||data.session_issued!==false||data.execution_authorized!==false)throw Error('INVALID_RECEIPT');
   finished=true;login.hidden=false;status.textContent='Liaison transférée. Vous devez encore vous authentifier.';
  }catch{if(active&&attempt===generation)status.textContent='Liaison refusée ou résultat incertain. Vérifiez la connexion officielle ou préparez une nouvelle liaison dans VIA. Ne réutilisez pas le code.';}
  finally{if(attempt===generation){busy=false;render();}}
 });
 window.addEventListener('pagehide',()=>{active=false;generation++;busy=false;finished=false;input.value='';login.hidden=true;render();});
 window.addEventListener('pageshow',event=>{if(event.persisted){active=true;input.value='';status.textContent='Préparez une nouvelle liaison dans VIA.';render();}});
}
const html='<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Liaison de VIA — VIA ONE</title><link rel="stylesheet" href="/via-one/login.css"><script defer src="/via-one/device-binding.js"></script></head><body><main><h1>Relier VIA à ce navigateur</h1><p>Sur ce PC, préparez une liaison temporaire dans VIA. Collez-la uniquement sur cette page officielle. Ce code est confidentiel, à usage unique et ne remplace pas votre authentification.</p><label for="binding">Liaison temporaire</label><input id="binding" type="password" maxlength="64" autocomplete="off" spellcheck="false" autocapitalize="off" disabled><button id="exchange" type="button" disabled>Transférer la liaison</button><p id="status" role="status" aria-live="polite">En attente de la liaison.</p><p id="login" hidden><a href="/via-one/login">Continuer vers la connexion officielle</a></p><p><a href="/via-one/login">Retour à la connexion</a></p><footer>VIA ONE — Développé par Adrien Lopez</footer></main></body></html>';
export function createDeviceBindingPage({origin}){
 const u=new URL(origin);if(u.protocol!=='https:'||u.origin!==origin)throw Error('INVALID_ORIGIN');
 const assets=new Map([[path,['text/html; charset=utf-8',html]],[path+'.js',['application/javascript; charset=utf-8','('+mountDeviceBinding.toString()+')(document,window);']]]);
 return request=>{const url=new URL(request.url),asset=assets.get(url.pathname);if(!asset)return null;const headers={'cache-control':'no-store','content-security-policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",'x-content-type-options':'nosniff','referrer-policy':'no-referrer'};if(url.origin!==origin||url.search||url.hash)return new Response('Forbidden',{status:403,headers});if(request.method!=='GET')return new Response('Method not allowed',{status:405,headers:{...headers,allow:'GET'}});return new Response(asset[1],{headers:{...headers,'content-type':asset[0]}});};
}
