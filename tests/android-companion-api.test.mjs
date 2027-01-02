import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { classifyHttpAuthSurface } from '../src/security/http-auth-policy.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { createConversationService } from '../src/conversations/conversation-service.js';

const ownerAuth='Basic '+Buffer.from('adrien:test').toString('base64');

function ownerRequest(path,method='GET',body=null){
  return new Request('https://mel.test'+path,{
    method,
    headers:{
      authorization:ownerAuth,
      ...(body?{'content-type':'application/json'}:{})
    },
    ...(body?{body:JSON.stringify(body)}:{})
  });
}

function deviceHeaders(deviceId,token,extra={}){
  return {authorization:'Bearer '+token,'x-mel-device-id':deviceId,...extra};
}

async function pair(env,deviceId='android-test-1'){
  const codeResponse=await worker.fetch(ownerRequest('/api/android/v1/pair-code','POST',{}),env);
  assert.equal(codeResponse.status,200);
  const code=(await codeResponse.json()).code;
  const pairResponse=await worker.fetch(new Request('https://mel.test/api/android/v1/pair',{
    method:'POST',
    headers:{'content-type':'application/json'},
    body:JSON.stringify({
      pair_code:code,
      device_id:deviceId,
      name:'Téléphone test',
      app_version:'0.1.0',
      protocol_version:'1.0'
    })
  }),env);
  assert.equal(pairResponse.status,200);
  return {code,...await pairResponse.json()};
}

test('Android companion API is delegated to device-token auth instead of global owner auth',()=>{
  const surface=classifyHttpAuthSurface(new Request('https://mel.test/api/android/v1/pair',{method:'POST'}));
  assert.equal(surface.kind,'DELEGATED_STRONG_AUTH');
});

test('Android pair codes are one-use and issue revocable device tokens without retaining owner credentials',async()=>{
  const DB=sqliteD1();
  try{
    const env={DB,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test'};
    const paired=await pair(env);
    assert.equal(paired.protocol_version,'1.0');
    assert.equal(paired.token_storage,'ANDROID_KEYSTORE_REQUIRED');
    assert.ok(paired.token.length>=40);

    const replay=await worker.fetch(new Request('https://mel.test/api/android/v1/pair',{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({pair_code:paired.code,device_id:'android-replay',protocol_version:'1.0'})
    }),env);
    assert.equal(replay.status,401);

    const row=await DB.prepare('SELECT token_hash,name FROM android_device_tokens WHERE device_id=?').bind(paired.device_id).first();
    assert.ok(row.token_hash);
    assert.notEqual(row.token_hash,paired.token);
    assert.equal(row.name,'Téléphone test');
  }finally{DB.close();}
});

test('Android heartbeat, chat, sync ACK and revocation work end-to-end',async()=>{
  const DB=sqliteD1();
  try{
    const env={
      DB,
      MELITURGOS_USER:'adrien',
      MELITURGOS_PASSWORD:'test',
      AI:{async run(model){
        if(String(model).includes('whisper')) return {text:'transcription android'};
        return {response:'réponse MEL Android'};
      }}
    };
    const paired=await pair(env,'android-e2e');
    const headers=deviceHeaders(paired.device_id,paired.token,{'content-type':'application/json'});

    const heartbeat=await worker.fetch(new Request('https://mel.test/api/android/v1/heartbeat',{
      method:'POST',headers,body:JSON.stringify({app_version:'0.1.0',sdk_int:35,battery:82,charging:true,network:'wifi'})
    }),env);
    assert.equal(heartbeat.status,200);
    assert.equal((await heartbeat.json()).accepted.sdk_int,35);

    const unauthorized=await worker.fetch(new Request('https://mel.test/api/android/v1/sync?conversation_id=android-e2e-conv',{
      headers:deviceHeaders(paired.device_id,'wrong-token')
    }),env);
    assert.equal(unauthorized.status,401);

    const chat=await worker.fetch(new Request('https://mel.test/api/android/v1/chat',{
      method:'POST',headers,
      body:JSON.stringify({text:'bonjour depuis android',conversation_id:'android-e2e-conv',ui_mode:'complete',ui_theme:'futuristic'})
    }),env);
    assert.equal(chat.status,200);
    const chatBody=await chat.json();
    assert.equal(chatBody.text,'réponse MEL Android');
    assert.equal(chatBody.archive_saved,true);

    const userRow=await DB.prepare("SELECT device_id,provenance FROM archive_messages WHERE conversation_id=? AND role='user' LIMIT 1")
      .bind('android-e2e-conv').first();
    assert.equal(userRow.device_id,'android-e2e');
    assert.equal(userRow.provenance,'native-chat');

    // The direct chat response is already consumed by this phone and advances
    // its checkpoint. Sync is for messages that arrive later from another
    // surface/device.
    const service=createConversationService(env);
    await service.archiveMessage({
      conversationId:'android-e2e-conv',
      role:'assistant',
      content:'message externe à synchroniser',
      timestamp:Date.now()+1000,
      provenance:'test:external-surface'
    });

    const sync1=await worker.fetch(new Request('https://mel.test/api/android/v1/sync?conversation_id=android-e2e-conv',{
      headers:deviceHeaders(paired.device_id,paired.token)
    }),env);
    assert.equal(sync1.status,200);
    const syncBody=await sync1.json();
    assert.ok(syncBody.messages.length>=1);
    const last=syncBody.messages.at(-1);
    assert.equal(last.role,'assistant');

    const ack=await worker.fetch(new Request('https://mel.test/api/android/v1/sync/ack',{
      method:'POST',headers,
      body:JSON.stringify({
        conversation_id:'android-e2e-conv',
        last_message_id:last.id,
        last_message_timestamp:last.timestamp
      })
    }),env);
    assert.equal(ack.status,200);

    const sync2=await worker.fetch(new Request('https://mel.test/api/android/v1/sync?conversation_id=android-e2e-conv',{
      headers:deviceHeaders(paired.device_id,paired.token)
    }),env);
    assert.equal(sync2.status,200);
    assert.equal((await sync2.json()).messages.length,0);

    const status=await worker.fetch(ownerRequest('/api/android/v1/status'),env);
    assert.equal(status.status,200);
    assert.ok((await status.json()).devices.some(d=>d.device_id==='android-e2e'));

    const revoke=await worker.fetch(ownerRequest('/api/android/v1/revoke','POST',{device_id:'android-e2e'}),env);
    assert.equal(revoke.status,200);

    const afterRevoke=await worker.fetch(new Request('https://mel.test/api/android/v1/heartbeat',{
      method:'POST',headers,body:'{}'
    }),env);
    assert.equal(afterRevoke.status,401);
  }finally{DB.close();}
});

test('Android voice route uses the canonical Whisper endpoint and returns chat handoff provenance',async()=>{
  const DB=sqliteD1();
  try{
    const env={
      DB,
      MELITURGOS_USER:'adrien',
      MELITURGOS_PASSWORD:'test',
      AI:{async run(model){
        assert.equal(model,'@cf/openai/whisper-large-v3-turbo');
        return {text:'dictée android réelle'};
      }}
    };
    const paired=await pair(env,'android-voice');
    const form=new FormData();
    form.append('audio',new Blob(['fake-webm'],{type:'audio/webm'}),'voice.webm');
    const response=await worker.fetch(new Request('https://mel.test/api/android/v1/voice/transcribe',{
      method:'POST',
      headers:deviceHeaders(paired.device_id,paired.token),
      body:form
    }),env);
    assert.equal(response.status,200);
    const body=await response.json();
    assert.equal(body.text,'dictée android réelle');
    assert.equal(body.input_source,'voice-server-transcription');
    assert.equal(body.archive_via,'chat');
  }finally{DB.close();}
});


test('Android voice fallback accepts M4A audio multipart as well as WebM',async()=>{
  const DB=sqliteD1();
  try{
    const env={
      DB,
      MELITURGOS_USER:'adrien',
      MELITURGOS_PASSWORD:'test',
      AI:{async run(model,input){
        assert.equal(model,'@cf/openai/whisper-large-v3-turbo');
        assert.equal(typeof input.audio,'string');
        assert.ok(input.audio.length>0);
        return {text:'dictée m4a android'};
      }}
    };
    const paired=await pair(env,'android-voice-m4a');
    const form=new FormData();
    form.append('audio',new Blob(['fake-m4a'],{type:'audio/mp4'}),'voice.m4a');
    const response=await worker.fetch(new Request('https://mel.test/api/android/v1/voice/transcribe',{
      method:'POST',headers:deviceHeaders(paired.device_id,paired.token),body:form
    }),env);
    assert.equal(response.status,200);
    assert.equal((await response.json()).text,'dictée m4a android');
  }finally{DB.close();}
});


test('Android TTS route preserves legacy PCM and adds MP3 for reliable phone playback',async()=>{
  const DB=sqliteD1();
  try{
    const aiCalls=[];
    const env={
      DB,
      MELITURGOS_USER:'adrien',
      MELITURGOS_PASSWORD:'test',
      AI:{
        async run(model,input,options){
          aiCalls.push({model,input,options});
          return new Response(new Uint8Array([1,2,3,4,5,6]),{status:200});
        }
      }
    };
    const paired=await pair(env,'android-tts');
    const headers=deviceHeaders(paired.device_id,paired.token,{'content-type':'application/json'});

    const legacy=await worker.fetch(new Request('https://mel.test/api/android/v1/voice/tts',{
      method:'POST',headers,body:JSON.stringify({text:'Bonjour Adrien',speaker:'luna'})
    }),env);
    assert.equal(legacy.status,200);
    assert.equal(legacy.headers.get('x-mel-audio-format'),'pcm-s16le');
    assert.equal(legacy.headers.get('x-mel-audio-rate'),'48000');
    assert.equal(legacy.headers.get('x-mel-audio-channels'),'1');
    assert.deepEqual(aiCalls.at(-1).input,{text:'Bonjour Adrien',speaker:'luna',encoding:'linear16',container:'none',sample_rate:48000});

    const mp3=await worker.fetch(new Request('https://mel.test/api/android/v1/voice/tts',{
      method:'POST',headers,body:JSON.stringify({text:'Bonjour Adrien',speaker:'luna',format:'mp3'})
    }),env);
    assert.equal(mp3.status,200);
    assert.equal(mp3.headers.get('content-type'),'audio/mpeg');
    assert.equal(mp3.headers.get('x-mel-audio-format'),'mp3');
    assert.equal(mp3.headers.get('x-mel-speaker'),'luna');
    assert.equal(mp3.headers.get('x-mel-audio-rate'),null);
    assert.deepEqual([...new Uint8Array(await mp3.arrayBuffer())],[1,2,3,4,5,6]);
    assert.equal(aiCalls.at(-1).model,'@cf/deepgram/aura-1');
    assert.deepEqual(aiCalls.at(-1).input,{text:'Bonjour Adrien',speaker:'luna',encoding:'mp3'});
    assert.deepEqual(aiCalls.at(-1).options,{returnRawResponse:true});

    const denied=await worker.fetch(new Request('https://mel.test/api/android/v1/voice/tts',{
      method:'POST',
      headers:deviceHeaders(paired.device_id,'wrong-token',{'content-type':'application/json'}),
      body:JSON.stringify({text:'test',format:'mp3'})
    }),env);
    assert.equal(denied.status,401);
  }finally{DB.close();}
});


test('Android natural current-information question automatically uses public Internet research',async()=>{
  const DB=sqliteD1();
  try{
    const webCalls=[];
    const aiCalls=[];
    const env={
      DB,
      MELITURGOS_USER:'adrien',
      MELITURGOS_PASSWORD:'test',
      MEL_WEB_MIN_INTERVAL_MS:0,
      MEL_WEB_FETCH:async url=>{
        webCalls.push(String(url));
        if(String(url).startsWith('https://www.google.com/search?')){
          return new Response('<html><head><title>Météo Nîmes</title><meta name="description" content="Météo actuelle Nîmes 24 degrés"></head><body>24 degrés</body></html>',{status:200,headers:{'content-type':'text/html; charset=utf-8'}});
        }
        if(String(url).startsWith('https://duckduckgo.com/html/?q=')){
          return new Response('<html><head><title>Prévisions Nîmes</title><meta name="description" content="Prévisions actuelles Nîmes"></head><body>Prévisions</body></html>',{status:200,headers:{'content-type':'text/html; charset=utf-8'}});
        }
        return new Response('not found',{status:404,headers:{'content-type':'text/plain'}});
      },
      AI:{async run(model,input){
        aiCalls.push({model,input});
        return {response:'À Nîmes, les données web indiquent environ 24 °C.'};
      }}
    };
    const paired=await pair(env,'android-internet');
    const headers=deviceHeaders(paired.device_id,paired.token,{'content-type':'application/json'});
    const response=await worker.fetch(new Request('https://mel.test/api/android/v1/chat',{
      method:'POST',
      headers,
      body:JSON.stringify({text:'Quel temps fait-il à Nîmes ?',conversation_id:'android-internet-conv'})
    }),env);
    assert.equal(response.status,200);
    const body=await response.json();
    assert.equal(body.text,'À Nîmes, les données web indiquent environ 24 °C.');
    assert.equal(webCalls.length,2);
    assert.ok(webCalls.some(url=>url.startsWith('https://www.google.com/search?')));
    assert.ok(webCalls.some(url=>url.startsWith('https://duckduckgo.com/html/?q=')));
    const system=String(aiCalls.at(-1)?.input?.messages?.find(message=>message.role==='system')?.content||'');
    assert.match(system,/web\.research/);
    assert.match(system,/Météo actuelle Nîmes 24 degrés/);
  }finally{DB.close();}
});

test('Android nearby-information question uses web research and only an approximate network location hint',async()=>{
  const DB=sqliteD1();
  try{
    const webCalls=[];
    const env={
      DB,
      MELITURGOS_USER:'adrien',
      MELITURGOS_PASSWORD:'test',
      MEL_WEB_MIN_INTERVAL_MS:0,
      MEL_WEB_FETCH:async url=>{
        webCalls.push(String(url));
        return new Response(
          '<html><head><title>Pharmacie proche</title><meta name="description" content="Pharmacie ouverte à proximité"></head><body>ouverte</body></html>',
          {status:200,headers:{'content-type':'text/html; charset=utf-8'}}
        );
      },
      AI:{async run(){ return {response:'J’ai trouvé des pharmacies proches dans la zone approximative.'}; }}
    };
    const paired=await pair(env,'android-nearby');
    const headers=deviceHeaders(paired.device_id,paired.token,{'content-type':'application/json'});
    const request=new Request('https://mel.test/api/android/v1/chat',{
      method:'POST',
      headers,
      body:JSON.stringify({text:'Trouve une pharmacie près de moi',conversation_id:'android-nearby-conv'})
    });
    Object.defineProperty(request,'cf',{
      value:{city:'Nîmes',region:'Occitanie',country:'FR'},
      configurable:true
    });
    const response=await worker.fetch(request,env);
    assert.equal(response.status,200);
    const body=await response.json();
    assert.match(body.text,/pharmacies proches/i);
    assert.equal(webCalls.length,2);
    const combined=decodeURIComponent(webCalls.join('\n'));
    assert.match(combined,/pharmacie près de moi/i);
    assert.match(combined,/zone réseau approximative: Nîmes, Occitanie, FR/i);
  }finally{DB.close();}
});

test('Android companion route exposes paired MINI status to the phone without owner credentials',async()=>{
  const DB=sqliteD1();
  try{
    const env={DB,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test'};
    const paired=await pair(env,'android-companion-view');
    await DB.prepare(`CREATE TABLE IF NOT EXISTS device_tokens (
      device_id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, model TEXT NOT NULL,
      created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, revoked_at INTEGER
    )`).run();
    await DB.prepare(`CREATE TABLE IF NOT EXISTS device_status (
      device_id TEXT PRIMARY KEY, payload_json TEXT NOT NULL DEFAULT '{}', updated_at INTEGER NOT NULL
    )`).run();
    const now=Date.now();
    await DB.prepare('INSERT INTO device_tokens(device_id,token_hash,model,created_at,last_seen_at,revoked_at) VALUES(?,?,?,?,?,NULL)')
      .bind('mini-test','hash','waveshare-esp32-s3-touch-lcd-3.5-c',now,now).run();
    await DB.prepare('INSERT INTO device_status(device_id,payload_json,updated_at) VALUES(?,?,?)')
      .bind('mini-test',JSON.stringify({name:'MINI salon',phase:'ONLINE',battery:91,camera:true,microphone:true,wifi_rssi:-48}),now).run();

    const response=await worker.fetch(new Request('https://mel.test/api/android/v1/companions',{
      headers:deviceHeaders(paired.device_id,paired.token)
    }),env);
    assert.equal(response.status,200);
    const body=await response.json();
    assert.equal(body.devices.length,1);
    assert.equal(body.devices[0].name,'MINI salon');
    assert.equal(body.devices[0].online,true);
    assert.equal(body.devices[0].camera,true);
    assert.equal(body.devices[0].microphone,true);

    const denied=await worker.fetch(new Request('https://mel.test/api/android/v1/companions',{
      headers:deviceHeaders(paired.device_id,'wrong-token')
    }),env);
    assert.equal(denied.status,401);
  }finally{DB.close();}
});

test('Android file route accepts device-token uploads without owner credentials',async()=>{
  const DB=sqliteD1();
  try{
    const env={DB,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test'};
    const paired=await pair(env,'android-file');
    const form=new FormData();
    form.append('file',new Blob(['contenu texte android'],{type:'text/plain'}),'note.txt');
    const response=await worker.fetch(new Request('https://mel.test/api/android/v1/files/upload',{
      method:'POST',
      headers:deviceHeaders(paired.device_id,paired.token),
      body:form
    }),env);
    assert.equal(response.status,200);
    const body=await response.json();
    assert.equal(body.ok,true);
    assert.equal(body.name,'note.txt');
    assert.equal(body.preview_text,'contenu texte android');
    assert.equal(body.private,true);

    const deniedForm=new FormData();
    deniedForm.append('file',new Blob(['x'],{type:'text/plain'}),'x.txt');
    const denied=await worker.fetch(new Request('https://mel.test/api/android/v1/files/upload',{
      method:'POST',
      headers:deviceHeaders(paired.device_id,'wrong-token'),
      body:deniedForm
    }),env);
    assert.equal(denied.status,401);
  }finally{DB.close();}
});


test('Android Link V2 can sponsor and exclusively relay a paired MINI without a manual MINI code',async()=>{
  const DB=sqliteD1();
  try{
    const env={DB,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test'};
    const android=await pair(env,'android-link-v2-hotfix');
    const miniId='mini-link-v2-hotfix';
    const headers=deviceHeaders(android.device_id,android.token,{
      'content-type':'application/json',
      'x-mel-mini-device-id':miniId,
      'x-mel-link-protocol':'2'
    });

    const miniPair=await worker.fetch(new Request('https://mel.test/api/android/v1/mini/pair',{
      method:'POST',
      headers,
      body:JSON.stringify({
        device_id:miniId,
        name:'MINI',
        model:'waveshare-esp32-s3-touch-lcd-3.5-c',
        firmware:'0.5.0-link-v2',
        protocol_version:'1.0',
        pair_code:''
      })
    }),env);
    assert.equal(miniPair.status,200);
    const miniPairBody=await miniPair.json();
    assert.equal(miniPairBody.device_id,miniId);
    assert.ok(miniPairBody.token.length>=40);

    const heartbeat=await worker.fetch(new Request('https://mel.test/api/android/v1/mini/heartbeat',{
      method:'POST',
      headers,
      body:JSON.stringify({firmware:'0.5.0-link-v2',protocol_version:'2.0',phase:'BLE_V2_READY'})
    }),env);
    assert.equal(heartbeat.status,200);
    assert.equal((await heartbeat.json()).device_id,miniId);

    const link=await DB.prepare('SELECT android_device_id,mini_device_id FROM android_mini_links WHERE android_device_id=? AND mini_device_id=?')
      .bind(android.device_id,miniId).first();
    assert.equal(link.android_device_id,android.device_id);
    assert.equal(link.mini_device_id,miniId);

    const stranger=await pair(env,'android-link-v2-stranger');
    const denied=await worker.fetch(new Request('https://mel.test/api/android/v1/mini/heartbeat',{
      method:'POST',
      headers:deviceHeaders(stranger.device_id,stranger.token,{
        'content-type':'application/json',
        'x-mel-mini-device-id':miniId,
        'x-mel-link-protocol':'2'
      }),
      body:'{}'
    }),env);
    assert.equal(denied.status,403);
    assert.equal((await denied.json()).code,'ANDROID_MINI_LINK_REQUIRED');
  }finally{DB.close();}
});


test('Android accepts two unrelated consecutive questions and preserves their conversation history',async()=>{
  const DB=sqliteD1();
  try{
    const prompts=[];
    const env={
      DB,
      MELITURGOS_USER:'adrien',
      MELITURGOS_PASSWORD:'test',
      AI:{async run(model,payload){
        if(Array.isArray(payload?.messages)) prompts.push(payload.messages);
        return {response:prompts.length<=1 ? 'La photosynthèse transforme la lumière en énergie.' : 'Une recette de crêpes comporte farine, lait et œufs.'};
      }}
    };
    const paired=await pair(env,'android-two-turns');
    const headers=deviceHeaders(paired.device_id,paired.token,{'content-type':'application/json'});
    const conversation_id='android-two-turns-real-conversation';
    const send=text=>worker.fetch(new Request('https://mel.test/api/android/v1/chat',{
      method:'POST',headers,body:JSON.stringify({text,conversation_id,ui_mode:'normal'})
    }),env);
    const first=await send('Explique brièvement la photosynthèse.');
    assert.equal(first.status,200);
    assert.equal((await first.json()).archive_saved,true);
    const second=await send('Donne une recette simple de crêpes.');
    assert.equal(second.status,200);
    const secondBody=await second.json();
    assert.equal(secondBody.ok,true);
    assert.equal(secondBody.archive_saved,true);
    assert.ok(!/hors contexte/i.test(secondBody.text));
    const messages=await DB.prepare("SELECT role,content FROM archive_messages WHERE conversation_id=?")
      .bind(conversation_id).all();
    const values=messages.results||[];
    assert.ok(values.some(x=>x.role==='user'&&x.content.includes('photosynthèse')));
    assert.ok(values.some(x=>x.role==='user'&&x.content.includes('crêpes')));
    assert.ok(values.filter(x=>x.role==='assistant').length>=2);
    assert.ok(prompts.some(msgs=>msgs.some(m=>m.role==='user'&&String(m.content).includes('photosynthèse'))
      && msgs.some(m=>m.role==='user'&&String(m.content).includes('crêpes'))),'the second turn should reach inference with previous conversation history');
  } finally {DB.close();}
});

test('a local MINI answer is stored before the next Android question', async () => {
  const DB = sqliteD1();
  try {
    const prompts = [];
    const env = {
      DB,
      MELITURGOS_USER: 'adrien',
      MELITURGOS_PASSWORD: 'test',
      AI: { async run(_model, payload) {
        if (Array.isArray(payload?.messages)) prompts.push(payload.messages);
        return { response: 'La question suivante a bien le contexte local.' };
      } },
    };
    const paired = await pair(env, 'android-local-memory');
    const headers = deviceHeaders(paired.device_id, paired.token, { 'content-type': 'application/json' });
    const conversation_id = 'android-local-memory-conversation';
    const recorded = await worker.fetch(new Request('https://mel.test/api/android/v1/chat', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        record_context: true,
        conversation_id,
        context_messages: [
          { id: 'local-user-10000001', role: 'user', content: 'Tu vois la MINI ?' },
          { id: 'local-mel-10000001', role: 'assistant', content: 'Oui. Le canal Bluetooth réel de la MINI est actif.' },
        ],
      }),
    }), env);
    assert.equal(recorded.status, 200);
    assert.equal((await recorded.json()).recorded, 2);
    const next = await worker.fetch(new Request('https://mel.test/api/android/v1/chat', {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: 'Et Internet ?', conversation_id }),
    }), env);
    assert.equal(next.status, 200);
    const prompt = prompts.at(-1) || [];
    assert.ok(prompt.some(message => String(message.content || '').includes('Tu vois la MINI')));
    assert.ok(prompt.some(message => String(message.content || '').includes('canal Bluetooth')));
  } finally { DB.close(); }
});


test('Android consecutive questions can change subject and still support an elliptical third turn',async()=>{
  const DB=sqliteD1();
  try{
    const env={
      DB,
      MELITURGOS_USER:'adrien',
      MELITURGOS_PASSWORD:'test',
      AI:{async run(){ return {response:'Réponse de vérification MEL.'}; }},
    };
    const paired=await pair(env,'android-consecutive-questions');
    const headers=deviceHeaders(paired.device_id,paired.token,{'content-type':'application/json'});
    const conversation_id='android-subject-switch';
    const questions=[
      'Explique-moi comment fonctionne la pollinisation.',
      'Décris-moi les propriétés d’un rectangle.',
      'Pourquoi ?',
    ];
    const responses=[];
    for(const text of questions){
      const response=await worker.fetch(new Request('https://mel.test/api/android/v1/chat',{
        method:'POST',headers,body:JSON.stringify({text,conversation_id,ui_mode:'normal'}),
      }),env);
      assert.equal(response.status,200,text);
      const body=await response.json();
      assert.ok(body.text.trim(),text);
      assert.doesNotMatch(body.text,/hors contexte/i,text);
      responses.push(body);
    }
    assert.equal(responses[1].response_focus.elliptical,false);
    assert.equal(responses[2].response_focus.elliptical,true);
    assert.equal(responses[2].response_focus.anchor_from_recent,true);
    const rows=await DB.prepare("SELECT role, content FROM archive_messages WHERE conversation_id=? AND role='user' ORDER BY timestamp ASC").bind(conversation_id).all();
    const saved=(rows.results||[]).map(row=>row.content);
    for(const question of questions) assert.ok(saved.includes(question),question);
  }finally{DB.close();}
});

test('A01 A02 A03 A06 Android receipts retain rejections, newer writes cannot consume old incoming messages', async t=>{
  const DB=sqliteD1(),env={DB,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test'};
  t.after(()=>DB.close());
  const paired=await pair(env,'android-receipt');
  const headers=deviceHeaders(paired.device_id,paired.token,{'content-type':'application/json'});
  const service=createConversationService(env);
  await service.archiveMessage({id:'older',conversationId:'phone',role:'assistant',content:'older',timestamp:1});
  const context_messages=Array.from({length:10},(_,i)=>({id:'local-user-'+i,role:'user',content:String(i)}));
  const post=()=>worker.fetch(new Request('https://mel.test/api/android/v1/chat',{method:'POST',headers,
    body:JSON.stringify({record_context:true,conversation_id:'phone',context_messages})}),env);
  assert.deepEqual((await (await post()).json()).recorded_ids,context_messages.map(m=>m.id));
  context_messages[0].content='conflict';
  const partial=await post();
  assert.equal(partial.status,207);
  assert.equal((await partial.json()).recorded_ids.length,9);
  const page=await service.getSyncMessages(paired.device_id,'phone');
  assert.equal(page.messages[0].id,'older');
  await DB.prepare("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<10001) INSERT INTO archive_messages(id,conversation_id,role,content,timestamp) SELECT 'seq'||i,'phone','user','x',2 FROM n").run();
  const requestPage=limit=>worker.fetch(new Request('https://mel.test/api/android/v1/sync?conversation_id=phone&limit='+limit,{headers}),env);
  const small=await (await requestPage(100)).json();
  assert.equal(small.messages.length,100);
  assert.equal(small.has_more,true);
  assert.equal(small.conversationId,'phone');
  assert.equal((await requestPage(0)).status,400);
  const first=await service.getSyncMessages(paired.device_id,'phone');
  assert.equal(first.has_more,true);
  await service.updateSyncCheckpoint(paired.device_id,'phone',first.cursor.last_message_id,first.cursor.last_message_timestamp);
  const next=await service.getSyncMessages(paired.device_id,'phone');
  assert.equal(next.has_more,false);
  assert.equal(new Set([...first.messages,...next.messages].map(m=>m.id)).size,10012);
});
