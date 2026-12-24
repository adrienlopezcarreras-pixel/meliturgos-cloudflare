import { awaitCompanionProposalForMcp } from '../src/devices/companion-mcp-control.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { maybeHandleComputerApi, COMPUTER_API_BASE, CURRENT_COMPANION_ENGINE_VERSION, heartbeatMetadataUpdate, submitPowerShellForMcp, lookupPowerShellForMcp } from '../src/devices/computer-companion-api.js';
import { maybeHandlePermissionBroker } from '../src/security/permission-broker.js';
import { CompanionProposalWake } from '../src/devices/companion-proposal-wake.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';

test('computer companion API uses the canonical namespace',()=>assert.equal(COMPUTER_API_BASE,'/api/computer/v1'));

test('computer handler ignores unrelated requests',async()=>{
  const response=await maybeHandleComputerApi(new Request('https://mel.test/api/other'),{});
  assert.equal(response,null);
});

test('computer pairing stays protected by owner authentication',async()=>{
  const response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/pair',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({computer_id:'pc-test'})
  }),{MELITURGOS_USER:'owner',MELITURGOS_PASSWORD:'secret'});
  assert.equal(response.status,401);
  assert.equal((await response.json()).code,'AUTH_REQUIRED');
});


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

test('Windows one-use pairing code removes owner credentials from the device pairing request',async()=>{
  const DB=sqliteD1();
  try{
    const env={DB,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test'};
    const codeResponse=await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pair-code','POST',{}),env);
    assert.equal(codeResponse.status,200);
    const code=(await codeResponse.json()).code;
    assert.equal(typeof code,'string');
    assert.ok(code.length>=8);

    const pairResponse=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/pair',{
      method:'POST',
      headers:{'content-type':'application/json'},
      body:JSON.stringify({
        pair_code:code,
        computer_id:'pc-secure',
        name:'PC sécurisé',
        platform:'windows',
        version:'2.0.0'
      })
    }),env);
    assert.equal(pairResponse.status,200);
    const paired=await pairResponse.json();
    assert.equal(paired.computer.id,'pc-secure');
    assert.equal(paired.token_storage,'DPAPI_CURRENT_USER_REQUIRED');
    assert.ok(paired.token.length>=40);

    const replay=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/pair',{
      method:'POST',
      headers:{'content-type':'application/json'},
      body:JSON.stringify({pair_code:code,computer_id:'pc-replay'})
    }),env);
    assert.equal(replay.status,401);
    assert.equal((await replay.json()).code,'COMPUTER_PAIR_CODE_INVALID_OR_EXPIRED');
  }finally{DB.close();}
});

test('paired Windows device can fetch its companion with device auth and owner can revoke it',async()=>{
  const DB=sqliteD1();
  try{
    const env={
      DB,
      MELITURGOS_USER:'adrien',
      MELITURGOS_PASSWORD:'test',
      ASSETS:{
        async fetch(request){
          const url=new URL(request.url);
          if(url.pathname==='/MEL-Computer-Companion.ps1'){
            return new Response('Write-Host "MEL companion"',{status:200,headers:{'content-type':'text/plain'}});
          }
          return new Response('missing',{status:404});
        }
      }
    };
    const codeRes=await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pair-code','POST',{}),env);
    const code=(await codeRes.json()).code;
    const pairRes=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/pair',{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({pair_code:code,computer_id:'pc-device-auth'})
    }),env);
    const paired=await pairRes.json();
    const deviceHeaders={
      authorization:'Bearer '+paired.token,
      'x-mel-computer-id':'pc-device-auth'
    };

    const companion=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/companion',{headers:deviceHeaders}),env);
    assert.equal(companion.status,200);
    assert.match(await companion.text(),/MEL companion/);

    const revoke=await maybeHandleComputerApi(ownerRequest('/api/computer/v1/revoke','POST',{computer_id:'pc-device-auth'}),env);
    assert.equal(revoke.status,200);
    assert.equal((await revoke.json()).revoked,true);

    const heartbeat=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/heartbeat',{
      method:'POST',
      headers:{...deviceHeaders,'content-type':'application/json'},
      body:'{}'
    }),env);
    assert.equal(heartbeat.status,401);
  }finally{DB.close();}
});

test('Windows heartbeats merge telemetry instead of erasing richer engine metadata',async()=>{
  const DB=sqliteD1();
  try{
    const env={DB,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test'};
    const codeRes=await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pair-code','POST',{}),env);
    const code=(await codeRes.json()).code;
    const pairRes=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/pair',{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({pair_code:code,computer_id:'pc-heartbeat'})
    }),env);
    const paired=await pairRes.json();
    assert.deepEqual(paired.computer.allowed_apps,['notepad','calculator','explorer','msedge','firefox','chrome']);
    const headers={authorization:'Bearer '+paired.token,'x-mel-computer-id':'pc-heartbeat','content-type':'application/json'};

    // A supervisor heartbeat cannot self-grant PowerShell or expand the
    // allowlist. Only the authenticated Engine's full local snapshot may do so.
    let response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/heartbeat',{
      method:'POST',headers,
      body:JSON.stringify({version:'2.3.2',hostname:'PC',user:'adrien',allowed_apps:['powershell'],screen:{x:0,y:0,width:2560,height:1440}})
    }),env);
    assert.equal(response.status,200);
    let initialApps=await DB.prepare('SELECT allowed_apps FROM computer_devices WHERE id=?').bind('pc-heartbeat').first();
    assert.deepEqual(JSON.parse(initialApps.allowed_apps),['notepad','calculator','explorer','msedge','firefox','chrome']);

    response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/heartbeat',{
      method:'POST',headers,
      body:JSON.stringify({
        engine_version:'1.2.0',active_window:'MEL_INPUT_READY',
        allowed_apps:['notepad','calculator','explorer','msedge','firefox','chrome','powershell','unlisted-app']
      })
    }),env);
    assert.equal(response.status,200);

    let appRow=await DB.prepare('SELECT allowed_apps FROM computer_devices WHERE id=?').bind('pc-heartbeat').first();
    assert.deepEqual(JSON.parse(appRow.allowed_apps),['notepad','calculator','explorer','msedge','firefox','chrome','powershell']);

    // The next complete local snapshot revokes PowerShell; the server must not
    // preserve a stale opt-in after the owner unchecks the dedicated permission.
    response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/heartbeat',{
      method:'POST',headers,
      body:JSON.stringify({engine_version:'1.2.0',allowed_apps:['notepad']})
    }),env);
    assert.equal(response.status,200);
    appRow=await DB.prepare('SELECT allowed_apps FROM computer_devices WHERE id=?').bind('pc-heartbeat').first();
    assert.deepEqual(JSON.parse(appRow.allowed_apps),['notepad']);

    const row=await DB.prepare('SELECT metadata FROM computer_devices WHERE id=?').bind('pc-heartbeat').first();
    const metadata=JSON.parse(row.metadata);
    assert.equal(metadata.version,'2.3.2');
    assert.equal(metadata.engine_version,'1.2.0');
    assert.equal(metadata.hostname,'PC');
    assert.equal(metadata.screen.width,2560);
    assert.equal(metadata.screen.height,1440);
    assert.equal(metadata.active_window,'MEL_INPUT_READY');
  }finally{DB.close();}
});

test('paired Windows device can read MINI and Android companion status without owner password',async()=>{
  const DB=sqliteD1();
  try{
    const env={DB,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test'};
    await DB.prepare('CREATE TABLE device_tokens(device_id TEXT PRIMARY KEY,model TEXT,last_seen_at INTEGER,revoked_at INTEGER)').run();
    await DB.prepare('CREATE TABLE device_status(device_id TEXT PRIMARY KEY,payload_json TEXT,updated_at INTEGER)').run();
    await DB.prepare('CREATE TABLE android_device_tokens(device_id TEXT PRIMARY KEY,token_hash TEXT,name TEXT,app_version TEXT,created_at INTEGER,last_seen_at INTEGER,revoked_at INTEGER)').run();
    await DB.prepare('CREATE TABLE android_device_status(device_id TEXT PRIMARY KEY,payload_json TEXT,updated_at INTEGER)').run();
    const now=Date.now();
    await DB.prepare('INSERT INTO device_tokens(device_id,model,last_seen_at,revoked_at) VALUES(?,?,?,NULL)')
      .bind('mini-1','waveshare-terminal',now).run();
    await DB.prepare('INSERT INTO device_status(device_id,payload_json,updated_at) VALUES(?,?,?)')
      .bind('mini-1',JSON.stringify({name:'MEL MINI',phase:'ONLINE',camera:true,microphone:true,speaker:true,battery:82}),now).run();
    await DB.prepare('INSERT INTO android_device_tokens(device_id,token_hash,name,app_version,created_at,last_seen_at,revoked_at) VALUES(?,?,?,?,?,?,NULL)')
      .bind('android-1','hash','Téléphone MEL','0.6.24',now-20*60*1000,now-20*60*1000).run();
    await DB.prepare('INSERT INTO android_device_status(device_id,payload_json,updated_at) VALUES(?,?,?)')
      .bind('android-1',JSON.stringify({phase:'ONLINE',battery:61,charging:true,network:'wifi'}),now).run();
    await DB.prepare('INSERT INTO android_device_tokens(device_id,token_hash,name,app_version,created_at,last_seen_at,revoked_at) VALUES(?,?,?,?,?,?,NULL)')
      .bind('android-old','hash-old','Ancien Android','0.6.10',now-86400000,now-86400000).run();
    await DB.prepare('INSERT INTO android_device_status(device_id,payload_json,updated_at) VALUES(?,?,?)')
      .bind('android-old',JSON.stringify({phase:'ONLINE',battery:20}),now-86400000).run();

    const codeRes=await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pair-code','POST',{}),env);
    const code=(await codeRes.json()).code;
    const pairRes=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/pair',{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({pair_code:code,computer_id:'pc-device-list'})
    }),env);
    const paired=await pairRes.json();
    const response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/companions',{headers:{
      authorization:'Bearer '+paired.token,
      'x-mel-computer-id':'pc-device-list'
    }}),env);
    assert.equal(response.status,200);
    const payload=await response.json();
    assert.equal(payload.devices.length,2);
    const mini=payload.devices.find(device=>device.kind==='mini');
    const android=payload.devices.find(device=>device.kind==='android');
    assert.equal(mini.name,'MEL MINI');
    assert.equal(mini.camera,true);
    assert.equal(mini.live_stream,false);
    assert.equal(android.name,'Téléphone MEL');
    assert.equal(android.online,true);
    assert.equal(android.firmware,'0.6.24');
    assert.equal(android.battery,61);
    assert.equal(android.charging,true);
    assert.equal(android.live_stream,false);
    assert.equal(payload.devices.filter(device=>device.kind==='android').length,1);
    assert.equal(payload.devices.some(device=>device.device_id==='android-old'),false);
  }finally{DB.close();}
});

test('Windows desktop v2 keeps tray UI, headless engine, and packaged EXE contracts',async()=>{
  const desktop=await readFile(new URL('../windows-companion/MEL-Companion.cs',import.meta.url),'utf8');
  const companion=await readFile(new URL('../assets/MEL-Computer-Companion.ps1',import.meta.url),'utf8');
  const build=await readFile(new URL('../scripts/build-windows-release.ps1',import.meta.url),'utf8');
  const sign=await readFile(new URL('../scripts/sign-windows-release.ps1',import.meta.url),'utf8');
  const verify=await readFile(new URL('../scripts/verify-windows-release.ps1',import.meta.url),'utf8');

  assert.match(desktop,/NotifyIcon/);
  assert.match(desktop,/MEL-Companion\.exe/);
  assert.match(desktop,/MEL_COMPANION_NO_TRAY/);
  assert.match(desktop,/EnvironmentVariables\["MEL_COMPANION_HEADLESS"\]\s*=\s*"0"/);
  assert.match(desktop,/MEL_COMPANION_PARENT_PID/);
  assert.match(desktop,/SetProcessDpiAwarenessContext/);
  assert.match(desktop,/"screen",screen/);
  assert.match(desktop,/--self-test/);
  assert.match(desktop,/self-test\.json/);
  assert.match(desktop,/\/api\/computer\/v1\/companions/);
  assert.match(desktop,/Lancer MEL Companion avec Windows/);
  assert.match(desktop,/Réappairer/i);
  assert.match(desktop,/Désinstaller/i);
  assert.match(desktop,/RegisterHotKey/);
  assert.match(desktop,/UnregisterHotKey/);
  assert.match(desktop,/Ctrl\+Alt\+M/);
  assert.match(desktop,/WM_HOTKEY/);
  assert.match(desktop,/class PermissionsForm/);
  assert.match(desktop,/Autorisations locales/i);
  assert.match(desktop,/SavePermissions/);
  assert.match(desktop,/RestartCompanion/);
  assert.match(desktop,/allowed_app_count/);
  assert.match(desktop,/allowed_path_count/);
  assert.match(companion,/MEL_COMPANION_HEADLESS/);
  assert.match(companion,/MEL_COMPANION_NO_TRAY/);
  assert.match(companion,/\$NoTrayUi\s*=\s*\$Headless\s+-or\s+\$env:MEL_COMPANION_NO_TRAY\s+-eq\s+"1"/);
  assert.match(companion,/if \(\$ParentPid -gt 0 -and -not \(Get-Process -Id \$ParentPid -ErrorAction SilentlyContinue\)\) \{ break \}/);
  assert.match(companion,/windows_interactive\s*=\s*\(-not \$Headless -and \[Environment\]::UserInteractive\)/);
  assert.match(companion,/MEL_COMPANION_PARENT_PID/);
  assert.match(companion,/SetProcessDpiAwarenessContext/);
  assert.match(companion,/engine_version/);
  assert.match(companion,/function Ensure-ShutdownEnvironment/);
  assert.match(companion,/\[Environment\]::SetEnvironmentVariable/);
  assert.match(companion,/function Invoke-ShutdownCommand/);
  assert.match(companion,/POWER_SCHEDULE_FAILED/);
  assert.match(companion,/& \$exe @arguments/);
  assert.match(companion,/\$LASTEXITCODE/);
  assert.match(companion,/Close-ForegroundFile/);
  assert.match(companion,/FILE_NOT_FOREGROUND/);
  assert.match(companion,/SendKeys\]::SendWait\("\%\{F4\}"\)/);
  assert.match(build,/MEL-Companion\.exe/);
  assert.match(build,/unicodeEscape/);
  assert.match(build,/asciiDesktop/);
  assert.match(build,/Text\.Encoding\]::ASCII/);
  assert.match(build,/System\.Web\.Extensions\.dll/);
  assert.match(sign,/Filter \*\.exe/);
  assert.match(verify,/WINDOWS_DESKTOP_EXE_MISSING/);
});

test('Windows installer clears owner password before token-based companion download',async()=>{
  const setup=await readFile(new URL('../dist/MEL-Computer-Setup.ps1',import.meta.url),'utf8');
  assert.match(setup,/\/api\/computer\/v1\/pair-code/);
  assert.match(setup,/pair_code\s*=\s*\$pairCode/);
  assert.match(setup,/\$pass\s*=\s*\$null/);
  assert.match(setup,/Authorization\s*=\s*"Bearer \$\(\[string\]\$pair\.token\)"/);
  assert.match(setup,/X-MEL-Computer-ID/);
});


test('native supervisor heartbeat does not count as the PowerShell engine',async()=>{
  const DB=sqliteD1();
  try{
    const env={DB,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test'};
    const codeRes=await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pair-code','POST',{}),env);
    const code=(await codeRes.json()).code;
    const pairRes=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/pair',{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({pair_code:code,computer_id:'pc-native-supervisor'})
    }),env);
    const paired=await pairRes.json();
    const headers={authorization:'Bearer '+paired.token,'x-mel-computer-id':'pc-native-supervisor','content-type':'application/json'};
    const before=Date.now();
    const response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/heartbeat',{
      method:'POST',headers,
      body:JSON.stringify({
        version:'2.3.7',hostname:'PC',user:'adrien',screen:{x:0,y:0,width:1920,height:1080},
        engine_heartbeat_at:Date.now()+120000,
        heartbeat_diag:{last_error_code:'WebException',http_ms:40,engine_process_running:true,consecutive_failures:1}
      })
    }),env);
    const payload=await response.json();
    assert.equal(payload.ok,true);
    assert.equal(payload.presence.pc_online,true);
    assert.equal(payload.presence.engine_online,false);
    assert.equal(payload.presence.local_ai_ready,false);
    assert.equal(payload.engine_online,false);
    const source=await DB.prepare('SELECT last_seen_at,metadata FROM computer_devices WHERE id=?').bind('pc-native-supervisor').first();
    const metadata=JSON.parse(source.metadata);
    assert.equal(metadata.engine_direct_heartbeat_at,undefined);
    assert.equal(metadata.engine_heartbeat_at,undefined);
    assert.ok(Number(metadata.supervisor_heartbeat_at)>=before);
    assert.ok(Number(source.last_seen_at)>=before);
    assert.equal(metadata.heartbeat_diag.last_error_code,'WEBEXCEPTION');
    assert.equal(metadata.heartbeat_diag.source,'windows');
  }finally{DB.close();}
});

test('Windows command engine heartbeat is independently fresh from the desktop UI heartbeat',async()=>{
  const DB=sqliteD1();
  try{
    const env={DB,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test'};
    const codeRes=await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pair-code','POST',{}),env);
    const code=(await codeRes.json()).code;
    const pairRes=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/pair',{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({pair_code:code,computer_id:'pc-engine-heartbeat'})
    }),env);
    const paired=await pairRes.json();
    const headers={authorization:'Bearer '+paired.token,'x-mel-computer-id':'pc-engine-heartbeat','content-type':'application/json'};

    let response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/heartbeat',{
      method:'POST',headers,body:JSON.stringify({version:'2.3.7'})
    }),env);
    let payload=await response.json();
    assert.equal(payload.ok,true);
    assert.equal(payload.engine_online,false);

    const seenBefore=await DB.prepare('SELECT last_seen_at FROM computer_devices WHERE id=?').bind('pc-engine-heartbeat').first();
    const engineHeartbeatAt=Date.now()+60000;
    response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/heartbeat',{
      method:'POST',headers,
      body:JSON.stringify({engine_version:'1.3.0',engine_heartbeat_at:engineHeartbeatAt,command_queue_state:'journal_delivery_failed',active_window:'MEL_TEST',local_compute_enabled:false,dev_executor:{status:'RUNNING',heartbeat_at:Date.now()}})
    }),env);
    payload=await response.json();
    assert.equal(payload.engine_online,true);
    assert.equal(payload.presence.pc_online,true);
    assert.equal(payload.presence.local_ai_ready,false);
    assert.equal(payload.engine_version,'1.3.0');
    assert.ok(Number(payload.engine_last_seen_at)>=Date.now()-2000);
    assert.notEqual(payload.engine_last_seen_at,engineHeartbeatAt);
    const direct=await DB.prepare('SELECT last_seen_at,metadata FROM computer_devices WHERE id=?').bind('pc-engine-heartbeat').first();
    const directSeen=Number(JSON.parse(direct.metadata).engine_direct_heartbeat_at);
    assert.ok(directSeen>=Date.now()-2000 && directSeen<=Date.now(),
      'PowerShell heartbeat must be recorded independently from native supervisor');
    assert.equal(Number(direct.last_seen_at),Number(seenBefore.last_seen_at));
    assert.equal(JSON.parse(direct.metadata).dev_executor_status,'RUNNING');
    assert.equal(JSON.parse(direct.metadata).command_queue_diag.state,'journal_delivery_failed');
    assert.equal(JSON.parse(direct.metadata).command_queue_diag.received_at,directSeen);
    response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/heartbeat',{
      method:'POST',headers,body:JSON.stringify({version:'2.3.17',command_queue_state:'idle'})
    }),env);
    assert.equal(response.status,200);
    const afterUi=await DB.prepare('SELECT metadata FROM computer_devices WHERE id=?').bind('pc-engine-heartbeat').first();
    assert.equal(JSON.parse(afterUi.metadata).dev_executor_status,'RUNNING','native heartbeat cannot erase independent executor evidence');
    assert.deepEqual(JSON.parse(afterUi.metadata).command_queue_diag,JSON.parse(direct.metadata).command_queue_diag);
    for(const [engine_version,max2_observed_cpu_guard_contract,expected] of [
      ['1.5.44','v1',null],['1.5.45',undefined,null],['1.5.45','v1','v1'],['1.5.45','v2',null],['1.5.46','v2','v2'],['1.5.44','v1',null]
    ]){
      response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/heartbeat',{
        method:'POST',headers,body:JSON.stringify({engine_version,max2_observed_cpu_guard_contract})
      }),env);
      assert.equal(response.status,200);
      const stored=await DB.prepare('SELECT metadata FROM computer_devices WHERE id=?').bind('pc-engine-heartbeat').first();
      assert.equal(JSON.parse(stored.metadata).max2_observed_cpu_guard_contract,expected);
    }
    for (const state of ['execution_cycle_unavailable','execution_cycle_contention_retry_exhausted','receipt_pending','execution_intent_pending','local_slot_quarantined']) {
      response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/heartbeat',{
        method:'POST',headers,body:JSON.stringify({engine_version:'1.5.44',command_queue_state:state})
      }),env);
      assert.equal(response.status,200);
      const blocked=await DB.prepare('SELECT metadata FROM computer_devices WHERE id=?').bind('pc-engine-heartbeat').first();
      assert.equal(JSON.parse(blocked.metadata).command_queue_diag.state,state);
    }
    response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/heartbeat',{
      method:'POST',headers,body:JSON.stringify({engine_version:'1.5.2',command_queue_state:'PRIVATE_PATH_OR_COMMAND',dev_executor:{status:'RUNNING',heartbeat_at:Date.now()-120000}})
    }),env);
    assert.equal(response.status,200);
    const expired=await DB.prepare('SELECT metadata FROM computer_devices WHERE id=?').bind('pc-engine-heartbeat').first();
    assert.equal(JSON.parse(expired.metadata).dev_executor_status,'UNAVAILABLE','process alive is not a confirmed cloud heartbeat');
    assert.equal(JSON.parse(expired.metadata).command_queue_diag,null);
  }finally{DB.close();}
});

test('Windows Companion preserves interactive desktop geometry and engine self-refresh',async()=>{
  const desktop=await readFile(new URL('../windows-companion/MEL-Companion.cs',import.meta.url),'utf8');
  const companion=await readFile(new URL('../assets/MEL-Computer-Companion.ps1',import.meta.url),'utf8');
  assert.match(desktop,/Version = "\d+\.\d+\.\d+"/);
  assert.match(desktop,/EnsureCompanion/);
  assert.match(desktop,/CompanionRunning/);
  assert.match(desktop,/StartBackgroundSupervisor/);
  assert.match(desktop,/System\.Threading\.Timer/);
  assert.equal(companion.match(/\$Version = "(\d+\.\d+\.\d+)"/)?.[1],CURRENT_COMPANION_ENGINE_VERSION);
  // Heartbeat must report the current on-disk owner switch, not a cached startup flag.
  assert.match(companion,/remote_access_enabled\s*=\s*\$remoteEnabled/);
  assert.match(companion,/try \{ Assert-LocalRemoteAccess; \$remoteEnabled = \$true \} catch \{\}/);
  assert.match(companion,/engine_heartbeat_at/);
  assert.match(companion,/function Perform-SovereigntyRuntime/);
  assert.match(companion,/sovereignty\.runtime\./);
  assert.match(companion,/SOVEREIGNTY_RUNTIME_SOURCE_SHA_MISMATCH/);
});


test('scoped OIDC MINI USB inspection maps only serial.inspect to a fixed local system probe',async()=>{
  const api=await readFile(new URL('../src/devices/computer-companion-api.js',import.meta.url),'utf8');
  const relay=await readFile(new URL('../scripts/cloudflare-api-relay-runner.mjs',import.meta.url),'utf8');
  assert.ok(api.includes('"mini.readonly.discover","process.list","mini.readonly.backup.audit"'));
  assert.match(api,/action==="serial\.inspect"/);
  assert.match(api,/effectiveAction="system\.exec"/);
  assert.match(api,/Get-CimInstance Win32_PnPEntity/);
  assert.match(api,/Get-CimInstance Win32_SerialPort/);
  assert.match(api,/SERIAL_PORT_INVALID/);
  assert.match(relay,/MINI_USB_INSPECT=/);
  assert.match(relay,/action:'serial\.inspect'/);
});


test('scheduled OIDC diagnostics cannot reset MINI even with a legacy environment flag', async () => {
  const source = await readFile(new URL('../src/devices/computer-companion-api.js', import.meta.url), 'utf8');
  const relay = await readFile(new URL('../scripts/cloudflare-api-relay-runner.mjs', import.meta.url), 'utf8');
  const allowed = source.split('const PC_CONTROL_PROOF_ACTIONS=new Set(')[1]?.split(';')[0] || '';
  assert.ok(allowed.includes('"serial.inspect"'));
  assert.ok(allowed.includes('"mini.readonly.discover"'));
  assert.ok(!allowed.includes('"mini.readonly.security"'));
  assert.ok(!allowed.includes('"mini.readonly.backup"'));
  assert.ok(!allowed.includes('"serial.hard_reset"'));
  assert.ok(source.includes('device.metadata?.remote_access_enabled!==true&&a.kind!=="github-oidc"'));
  assert.ok(!relay.includes("action:'serial.hard_reset'"));
  assert.ok(!relay.includes("MEL_MINI_RESET_APPROVED"));
  assert.ok(relay.includes('automatic_reset_allowed:false'));
});


test('native Companion implements read-only serial.inspect for PC Control', () => {
  const companion = readFileSync(new URL('../dist/MEL-Computer-Companion.ps1', import.meta.url), 'utf8');
  assert.ok(companion.includes('function PcControl-SerialInspect($payload)'));
  assert.ok(companion.includes('"serial.inspect" { return PcControl-SerialInspect $payload }'));
  assert.ok(companion.includes('flash_performed=$false'));
  assert.ok(companion.includes('SERIAL_PORT_INVALID'));
});


test('PowerShell commands remain bound to the exact grant through queue, claim, execution and revocation',async()=>{
  const DB=sqliteD1();
  try{
    const computerId='pc-permission-exact-grant';
    const env={DB,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test'};
    const codeResponse=await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pair-code','POST',{}),env);
    assert.equal(codeResponse.status,200);
    const pairCode=(await codeResponse.json()).code;
    const pairResponse=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/pair',{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({pair_code:pairCode,computer_id:computerId,name:'Permission test PC',platform:'windows',version:'2.3.21',allowed_apps:['powershell']})
    }),env);
    assert.equal(pairResponse.status,200);
    const paired=await pairResponse.json();
    const deviceRequest=(path,method='GET',body=null)=>new Request('https://mel.test'+path,{
      method,
      headers:{
        authorization:'Bearer '+paired.token,
        'x-mel-computer-id':computerId,
        ...(body?{'content-type':'application/json'}:{})
      },
      ...(body?{body:JSON.stringify(body)}:{})
    });
    const beat=await maybeHandleComputerApi(deviceRequest('/api/computer/v1/heartbeat','POST',{
      engine_version:'1.5.31',engine_heartbeat_at:Date.now(),remote_access_enabled:true,windows_session_id:1,windows_interactive:true
    }),env);
    assert.equal(beat.status,200);
    assert.equal((await beat.json()).engine_online,true);

    let grantSequence=0;
    const createGrant=async()=>{
      grantSequence+=1;
      const response=await maybeHandlePermissionBroker(new Request('https://mel.test/api/permissions/v1/grants',{
        method:'POST',
        headers:{authorization:ownerAuth,'content-type':'application/json','idempotency-key':'powershell-exact-grant-'+String(grantSequence).padStart(4,'0')},
        body:JSON.stringify({scope:'companion:powershell',resource:computerId,device_id:computerId,ttl_seconds:3600})
      }),env);
      assert.ok([200,201].includes(response.status));
      const payload=await response.json();
      return payload.grant.id;
    };
    const revokeGrant=async(grantId)=>{
      const response=await maybeHandlePermissionBroker(ownerRequest('/api/permissions/v1/grants/'+grantId+'/revoke','POST',{}),env);
      assert.equal(response.status,200);
      assert.equal((await response.json()).grant.status,'REVOKED');
    };
    const queueSystemExec=async()=>{
      const response=await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pc-control','POST',{
        computer_id:computerId,action:'mini.maintenance.assess',permission_owner_id:'untrusted-owner'
      }),env);
      assert.equal(response.status,202);
      return (await response.json()).command_id;
    };
    const storedCommand=async(commandId)=>DB.prepare(
      'SELECT status,error_code,plan_json FROM computer_commands WHERE id=? AND device_id=?'
    ).bind(commandId,computerId).first();

    // A queued command must be irrevocably failed by revoking its original grant.
    const firstGrant=await createGrant();
    const auditRow=await DB.prepare(
      "SELECT event_id FROM permission_audit WHERE grant_id=? AND action='GRANT_CREATED' LIMIT 1"
    ).bind(firstGrant).first();
    assert.ok(auditRow?.event_id);
    await assert.rejects(
      () => DB.prepare("UPDATE permission_audit SET details_json='{}' WHERE event_id=?").bind(auditRow.event_id).run(),
      /PERMISSION_AUDIT_APPEND_ONLY/
    );
    await assert.rejects(
      () => DB.prepare("DELETE FROM permission_audit WHERE event_id=?").bind(auditRow.event_id).run(),
      /PERMISSION_AUDIT_APPEND_ONLY/
    );
    // Generic owner authentication must not substitute for a valid Broker
    // principal, and a secondary Broker credential must not enable execution.
    const malformedOwner=await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pc-control','POST',{
      computer_id:computerId,action:'mini.maintenance.assess'
    }),{...env,MEL_PERMISSION_OWNER_ID:' adrien '});
    assert.equal(malformedOwner.status,403);
    assert.equal((await malformedOwner.json()).code,'POWERSHELL_BROKER_OWNER_AUTH_REQUIRED');
    const secondaryPassword='secondary-test-password-'.repeat(2);
    const secondaryEnv={...env,MEL_PERMISSION_SECONDARY_USER:'secondary',MEL_PERMISSION_SECONDARY_OWNER_ID:'second-owner',
      MEL_PERMISSION_SECONDARY_PASSWORD:secondaryPassword,MEL_PERMISSION_SECONDARY_DEVICE_IDS:computerId};
    const secondaryAuth='Basic '+Buffer.from('secondary:'+secondaryPassword).toString('base64');
    const secondary=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/pc-control',{
      method:'POST',headers:{authorization:secondaryAuth,'content-type':'application/json'},
      body:JSON.stringify({computer_id:computerId,action:'mini.maintenance.assess',permission_owner_id:'adrien'})
    }),secondaryEnv);
    assert.equal(secondary.status,401);
    assert.equal(Number((await DB.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n),0);

    const firstCommand=await queueSystemExec();
    const firstRow=await storedCommand(firstCommand);
    assert.equal(JSON.parse(firstRow.plan_json).permission_grant_id,firstGrant);
    assert.equal(JSON.parse(firstRow.plan_json).permission_owner_id,'adrien');
    await revokeGrant(firstGrant);

    const blocked=await maybeHandleComputerApi(deviceRequest('/api/computer/v1/commands'),env);
    assert.equal(blocked.status,200);
    const blockedPayload=await blocked.json();
    assert.equal(blockedPayload.command,null);
    assert.equal(blockedPayload.blocked_command.id,firstCommand);
    assert.equal(blockedPayload.blocked_command.code,'PERMISSION_GRANT_REVOKED');
    const failed=await storedCommand(firstCommand);
    assert.equal(failed.status,'FAILED');
    assert.equal(failed.error_code,'PERMISSION_GRANT_REVOKED');

    // A new grant is a new authorization epoch; it cannot revive the old command.
    const secondGrant=await createGrant();
    const afterRegrant=await maybeHandleComputerApi(deviceRequest('/api/computer/v1/commands'),env);
    assert.equal(afterRegrant.status,200);
    assert.equal((await afterRegrant.json()).command,null);
    assert.equal((await storedCommand(firstCommand)).status,'FAILED');

    // A running command is stopped at the next control-state checkpoint after revocation.
    const secondCommand=await queueSystemExec();
    const claimed=await maybeHandleComputerApi(deviceRequest('/api/computer/v1/commands'),env);
    assert.equal(claimed.status,200);
    assert.equal((await claimed.json()).command.id,secondCommand);
    assert.equal((await storedCommand(secondCommand)).status,'RUNNING');
    await revokeGrant(secondGrant);

    // Even if the local agent misses a control-state poll, the result endpoint
    // must recheck the original grant and refuse a late success.
    const lateResult=await maybeHandleComputerApi(deviceRequest('/api/computer/v1/result','POST',{
      command_id:secondCommand,ok:true,result:{outputs:[]}
    }),env);
    assert.equal(lateResult.status,409);
    assert.equal((await lateResult.json()).code,'PERMISSION_GRANT_REVOKED');
    const resultStopped=await storedCommand(secondCommand);
    assert.equal(resultStopped.status,'FAILED');
    assert.equal(resultStopped.error_code,'PERMISSION_GRANT_REVOKED');

    // The local checkpoint independently denies execution and terminalizes
    // a running command as soon as the broker grant is revoked.
    const thirdGrant=await createGrant();
    const thirdCommand=await queueSystemExec();
    const thirdClaim=await maybeHandleComputerApi(deviceRequest('/api/computer/v1/commands'),env);
    assert.equal(thirdClaim.status,200);
    assert.equal((await thirdClaim.json()).command.id,thirdCommand);
    assert.equal((await storedCommand(thirdCommand)).status,'RUNNING');
    await revokeGrant(thirdGrant);

    const control=await maybeHandleComputerApi(deviceRequest('/api/computer/v1/control-state?command_id='+encodeURIComponent(thirdCommand)),env);
    assert.equal(control.status,200);
    const controlPayload=await control.json();
    assert.equal(controlPayload.permitted,false);
    assert.equal(controlPayload.code,'PERMISSION_GRANT_REVOKED');
    const stopped=await storedCommand(thirdCommand);
    assert.equal(stopped.status,'FAILED');
    assert.equal(stopped.error_code,'PERMISSION_GRANT_REVOKED');

    // Changing the configured owner cannot reinterpret a queued plan even
    // if its old grant still exists. Do not select a replacement grant.
    await createGrant();
    const fourthCommand=await queueSystemExec();
    const fourthPlan=JSON.parse((await storedCommand(fourthCommand)).plan_json);
    assert.equal(fourthPlan.permission_owner_id,'adrien');
    const changedOwner={...env,MEL_PERMISSION_OWNER_ID:'new-owner'};
    const changed=await maybeHandleComputerApi(deviceRequest('/api/computer/v1/commands'),changedOwner);
    assert.equal(changed.status,200);
    const changedPayload=await changed.json();
    assert.equal(changedPayload.command,null);
    assert.equal(changedPayload.blocked_command.id,fourthCommand);
    assert.equal(changedPayload.blocked_command.code,'PERMISSION_PLAN_OWNER_CHANGED');
    assert.equal((await storedCommand(fourthCommand)).status,'FAILED');

    // An older persisted plan without a trusted owner binding fails closed.
    const fifthCommand=await queueSystemExec();
    const legacy=JSON.parse((await storedCommand(fifthCommand)).plan_json);
    delete legacy.permission_owner_id;
    await DB.prepare('UPDATE computer_commands SET plan_json=? WHERE id=? AND device_id=?')
      .bind(JSON.stringify(legacy),fifthCommand,computerId).run();
    const old=await maybeHandleComputerApi(deviceRequest('/api/computer/v1/commands'),env);
    assert.equal(old.status,200);
    const oldPayload=await old.json();
    assert.equal(oldPayload.command,null);
    assert.equal(oldPayload.blocked_command.code,'PERMISSION_PLAN_OWNER_MISSING');
    assert.equal((await storedCommand(fifthCommand)).status,'FAILED');

    // Force revocation after the asynchronous grant read but immediately
    // before the final SQL write. A successful result must not win this race.
    const raceGrant=await createGrant();
    const raceCommand=await queueSystemExec();
    const raceClaim=await maybeHandleComputerApi(deviceRequest('/api/computer/v1/commands'),env);
    assert.equal((await raceClaim.json()).command.id,raceCommand);
    const originalPrepare=DB.prepare.bind(DB);
    let injected=false;
    DB.prepare=(sql)=>{
      const stmt=originalPrepare(sql);
      if(sql.startsWith('UPDATE computer_commands SET status=?,finished_at=?,result_json=?,error_code=?')){
        const run=stmt.run.bind(stmt);
        stmt.run=async()=>{
          if(!injected){injected=true;await revokeGrant(raceGrant)}
          return run();
        };
      }
      return stmt;
    };
    try{
      const raced=await maybeHandleComputerApi(deviceRequest('/api/computer/v1/result','POST',{
        command_id:raceCommand,ok:true,result:{outputs:[]}
      }),env);
      assert.equal(injected,true);
      assert.equal(raced.status,409);
      assert.equal((await raced.json()).code,'PERMISSION_GRANT_REVOKED');
      const finalRow=await storedCommand(raceCommand);
      assert.equal(finalRow.status,'FAILED');
      assert.equal(finalRow.error_code,'PERMISSION_GRANT_REVOKED');
    }finally{DB.prepare=originalPrepare}
  }finally{DB.close();}
});


test('signed COMPANION proposal lifecycle runs through authenticated API routes with isolated SQLite D1',async()=>{
  const { webcrypto }=await import('node:crypto');
  const DB=sqliteD1();
  try{
    const wakeCalls=[];
    const env={
      COMPANION_PROPOSAL_WAKE:{
        idFromName: name => name,
        get: id => ({fetch: async (url, init)=>{
          wakeCalls.push({id,path:new URL(url).pathname,init});
          return new Response(null,{status:204});
        }})
      },
      DB,
      MELITURGOS_USER:'adrien',
      MELITURGOS_PASSWORD:'test',
      COMPANION_PROPOSAL_HMAC_SECRET:'isolated-test-only-secret-value-at-least-32-bytes',
      COMPANION_SIGNED_PROPOSALS_ENABLED:'true'
    };
    const codeResponse=await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pair-code','POST',{}),env);
    assert.equal(codeResponse.status,200);
    const code=(await codeResponse.json()).code;
    const pairResponse=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/pair',{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({pair_code:code,computer_id:'pc-signed-route-test',platform:'windows'})
    }),env);
    assert.equal(pairResponse.status,200);
    const paired=await pairResponse.json();
    const deviceHeaders={
      authorization:'Bearer '+paired.token,
      'x-mel-computer-id':'pc-signed-route-test',
      'content-type':'application/json'
    };
    await DB.prepare('UPDATE computer_devices SET last_seen_at=?,metadata=? WHERE id=?')
      .bind(Date.now(),JSON.stringify({remote_access_enabled:true,windows_session_id:1,windows_interactive:true,screen:{x:0,y:0,width:1920,height:1080}}),'pc-signed-route-test').run();

    const wakeUrl='https://mel.test/api/computer/v1/proposals/wake';
    assert.equal((await maybeHandleComputerApi(new Request(wakeUrl,{headers:{upgrade:'websocket'}}),env)).status,401);
    assert.equal((await maybeHandleComputerApi(new Request(wakeUrl,{headers:deviceHeaders}),env)).status,426);
    assert.equal((await maybeHandleComputerApi(new Request(wakeUrl,{headers:{...deviceHeaders,upgrade:'websocket'}}),env)).status,204);
    assert.deepEqual(wakeCalls.map(({id,path})=>[id,path]),[['pc-signed-route-test','/connect']]);

    let response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/proposals/capabilities',{headers:deviceHeaders}),env);
    assert.equal(response.status,200);
    const capabilities=await response.json();
    assert.equal(capabilities.proposals_enabled,true);
    assert.equal(capabilities.code,'COMPANION_SIGNED_PROPOSAL_PROTOCOL_READY');

    response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/proposals/key',{headers:deviceHeaders}),env);
    assert.equal(response.status,200);
    const provisioned=await response.json();
    assert.equal(provisioned.schema,'vi.companion.device-key.v1');
    assert.equal(provisioned.computer_id,'pc-signed-route-test');
    assert.match(provisioned.key,/^[0-9a-f]{64}$/);

    response=await maybeHandleComputerApi(ownerRequest('/api/computer/v1/proposals/submit','POST',{
      computer_id:'pc-signed-route-test',action:'windows.input.click',payload:{x:40,y:60},expected_process:'explorer'
    }),env);
    assert.equal(response.status,200);
    const submitted=await response.json();
    assert.equal(submitted.status,'pending_native_confirmation');
    assert.equal(wakeCalls.at(-1).path,'/notify');
    assert.equal(wakeCalls.at(-1).id,'pc-signed-route-test');
    assert.equal(wakeCalls.at(-1).init.body,undefined);
    assert.match(submitted.request_id,/^[0-9a-f]{32}$/);

    response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/proposals/next?wait_ms=1201',{headers:deviceHeaders}),env);
    assert.equal(response.status,400);
    assert.equal((await response.json()).code,'INVALID_PROPOSAL_WAIT');
    response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/proposals/next?wait_ms=900',{headers:deviceHeaders}),env);
    assert.equal(response.status,200);
    const proposal=await response.json();
    assert.equal(proposal.nonce,submitted.request_id);
    assert.equal(proposal.action,'windows.input.click');
    assert.deepEqual(proposal.payload,{x:40,y:60,expected_process:'explorer'});
    assert.equal(proposal.computer_id,'pc-signed-route-test');
    assert.match(proposal.signature,/^[0-9a-f]{64}$/);

    response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/proposals/control-state?request_id='+submitted.request_id,{headers:deviceHeaders}),env);
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{ok:true,permitted:true,code:'AUTHORIZED'});
    response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/proposals/control-state?request_id='+submitted.request_id,{headers:deviceHeaders}),env);
    assert.equal(response.status,200);
    assert.equal((await response.json()).permitted,false,'a proposal must authorize input at most once');

    const canonical={
      computer_id:'pc-signed-route-test',
      executed:true,
      execution_verified:true,
      issued_at:Math.floor(Date.now()/1000),
      local_verification:'matched',
      request_id:submitted.request_id,
      schema:'vi.companion.receipt.v1',
      status:'completed'
    };
    const hmacKey=await webcrypto.subtle.importKey('raw',Buffer.from(provisioned.key,'hex'),{name:'HMAC',hash:'SHA-256'},false,['sign']);
    const signature=Buffer.from(await webcrypto.subtle.sign('HMAC',hmacKey,new TextEncoder().encode(JSON.stringify(canonical)))).toString('hex');
    const receipt={...canonical,signature};

    // Invalid signatures and expired receipts must be rejected without consuming
    // the valid one-time authorization or changing the proposal state.
    response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/proposals/receipt',{
      method:'POST',headers:deviceHeaders,body:JSON.stringify({...receipt,signature:'0'.repeat(64)})
    }),env);
    assert.equal(response.status,403);
    assert.equal((await response.json()).code,'COMPANION_RECEIPT_BAD_SIGNATURE');

    const expiredCanonical={...canonical,issued_at:canonical.issued_at-301};
    const expiredSignature=Buffer.from(await webcrypto.subtle.sign('HMAC',hmacKey,new TextEncoder().encode(JSON.stringify(expiredCanonical)))).toString('hex');
    response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/proposals/receipt',{
      method:'POST',headers:deviceHeaders,body:JSON.stringify({...expiredCanonical,signature:expiredSignature})
    }),env);
    assert.equal(response.status,409);
    assert.equal((await response.json()).code,'COMPANION_RECEIPT_EXPIRED');

    response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/proposals/receipt',{
      method:'POST',headers:deviceHeaders,body:JSON.stringify(receipt)
    }),env);
    assert.equal(response.status,202);
    assert.equal((await response.json()).status,'acknowledged');
    response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/proposals/receipt',{
      method:'POST',headers:deviceHeaders,body:JSON.stringify(receipt)
    }),env);
    assert.equal(response.status,202);
    assert.equal((await response.json()).request_id,receipt.request_id);

    // Unicode text entry uses the same signed, one-use proposal channel.
    const typedText='Bonjour, Jérusalem !\nVérité interdite — 2026';
    response=await maybeHandleComputerApi(ownerRequest('/api/computer/v1/proposals/submit','POST',{
      computer_id:'pc-signed-route-test',action:'windows.input.type',payload:{text:typedText}
    }),env);
    assert.equal(response.status,200);
    const typed=await response.json();
    assert.equal(typed.status,'pending_native_confirmation');
    response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/proposals/next',{headers:deviceHeaders}),env);
    assert.equal(response.status,200);
    const typedProposal=await response.json();
    assert.equal(typedProposal.action,'windows.input.type');
    assert.deepEqual(typedProposal.payload,{text:typedText});
    assert.match(typedProposal.signature,/^[0-9a-f]{64}$/);
    response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/proposals/control-state?request_id='+typed.request_id,{headers:deviceHeaders}),env);
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{ok:true,permitted:true,code:'AUTHORIZED'});

    // A second queued proposal is invalidated by owner STOP and cannot be claimed.
    response=await maybeHandleComputerApi(ownerRequest('/api/computer/v1/proposals/submit','POST',{
      computer_id:'pc-signed-route-test',action:'windows.input.key',payload:{key:'ENTER'}
    }),env);
    assert.equal(response.status,200);
    const pending=await response.json();
    response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/proposals/next',{headers:deviceHeaders}),env);
    assert.equal(response.status,204);
    const waiting=await DB.prepare('SELECT status FROM computer_signed_proposals WHERE nonce=?').bind(pending.request_id).first();
    assert.equal(waiting.status,'PENDING');
    const blockedReceipt = {
      computer_id: canonical.computer_id,
      executed: false,
      execution_verified: false,
      issued_at: Math.floor(Date.now()/1000),
      reason: 'SIGNED_PROPOSAL_FOREGROUND_CHANGED',
      request_id: typed.request_id,
      schema: canonical.schema,
      status: 'blocked'
    };
    const blockedSignature = Buffer.from(await webcrypto.subtle.sign(
      'HMAC', hmacKey, new TextEncoder().encode(JSON.stringify(blockedReceipt))
    )).toString('hex');
    for (const [reason, expected] of [
      ['remote file C:\\secret.txt', 400],
      ['NATIVE_ACTION_ERROR', 403],
      [blockedReceipt.reason, 202]
    ]) {
      response = await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/proposals/receipt', {
        method:'POST', headers:deviceHeaders,
        body:JSON.stringify({...blockedReceipt, reason, signature:blockedSignature})
      }), env);
      assert.equal(response.status, expected);
    }
    const reported = await awaitCompanionProposalForMcp(env, blockedReceipt);
    assert.equal(reported.status, 'REPORTED_BLOCKED');
    assert.equal(reported.reason, blockedReceipt.reason);

    response=await maybeHandleComputerApi(ownerRequest('/api/computer/v1/halt','POST',{computer_id:'pc-signed-route-test'}),env);
    assert.equal(response.status,200);
    const halted=await DB.prepare('SELECT status FROM computer_signed_proposals WHERE nonce=?').bind(pending.request_id).first();
    assert.equal(halted.status,'REVOKED');
    response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/proposals/next',{headers:deviceHeaders}),env);
    assert.equal(response.status,204);
    response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/proposals/control-state?request_id='+pending.request_id,{headers:deviceHeaders}),env);
    assert.equal(response.status,200);
    assert.equal((await response.json()).permitted,false);

    // RESUME reopens the device, but must not resurrect the proposal revoked by STOP.
    response=await maybeHandleComputerApi(ownerRequest('/api/computer/v1/resume','POST',{computer_id:'pc-signed-route-test'}),env);
    assert.equal(response.status,200);
    response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/proposals/control-state?request_id='+pending.request_id,{headers:deviceHeaders}),env);
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{ok:true,permitted:false,code:'PROPOSAL_EXPIRED_OR_REVOKED'});
  }finally{DB.close();}
});


test('direct PowerShell execution requires owner authentication, fresh engine and the local PowerShell opt-in',async()=>{
  const DB=sqliteD1();
  try{
    const env={DB,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test'};
    const codeResponse=await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pair-code','POST',{}),env);
    assert.equal(codeResponse.status,200);
    const code=(await codeResponse.json()).code;
    const pairResponse=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/pair',{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({pair_code:code,computer_id:'pc-direct-powershell',platform:'windows'})
    }),env);
    assert.equal(pairResponse.status,200);
    const paired=await pairResponse.json();
    const now=Date.now();
    const metadata={remote_access_enabled:true,engine_version:'1.5.31',engine_heartbeat_at:now,windows_session_id:1,windows_interactive:true};
    await DB.prepare('UPDATE computer_devices SET last_seen_at=?,metadata=? WHERE id=?')
      .bind(now,JSON.stringify(metadata),'pc-direct-powershell').run();
    const requestBody={computer_id:'pc-direct-powershell',action:'system.exec',payload:{
      command:"Write-Output 'COMPANION_DIRECT_POWERSHELL_OK'",timeout_ms:15000
    }};

    // General PC access is not a substitute for the dedicated PowerShell switch.
    let response=await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pc-control','POST',requestBody),env);
    assert.equal(response.status,403);
    assert.equal((await response.json()).code,'POWERSHELL_LOCAL_OPT_IN_REQUIRED');
    let count=await DB.prepare('SELECT COUNT(*) AS count FROM computer_commands').first();
    assert.equal(Number(count.count),0);

    // The full Engine heartbeat carries the local owner's current allowlist.
    await DB.prepare('UPDATE computer_devices SET allowed_apps=? WHERE id=?')
      .bind(JSON.stringify(['notepad','calculator','explorer','msedge','firefox','chrome','powershell']),'pc-direct-powershell').run();
    await DB.prepare('UPDATE computer_devices SET metadata=? WHERE id=?')
      .bind(JSON.stringify({...metadata,engine_heartbeat_at:now-20_001}),'pc-direct-powershell').run();
    response=await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pc-control','POST',requestBody),env);
    assert.equal(response.status,409);
    assert.equal((await response.json()).code,'COMPUTER_ENGINE_OFFLINE');
    await DB.prepare('UPDATE computer_devices SET metadata=? WHERE id=?')
      .bind(JSON.stringify(metadata),'pc-direct-powershell').run();
    const grantResponse=await maybeHandlePermissionBroker(new Request('https://mel.test/api/permissions/v1/grants',{
      method:'POST',
      headers:{authorization:ownerAuth,'content-type':'application/json','idempotency-key':'direct-powershell-exact-pc-grant-0001'},
      body:JSON.stringify({scope:'companion:powershell',resource:'pc-direct-powershell',device_id:'pc-direct-powershell',ttl_seconds:3600})
    }),env);
    assert.equal(grantResponse.status,201);
    response=await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pc-control','POST',requestBody),env);
    assert.equal(response.status,202);
    const queued=await response.json();
    assert.equal(queued.action,'system.exec');
    const command=await DB.prepare('SELECT plan_json FROM computer_commands WHERE id=?').bind(queued.command_id).first();
    const plan=JSON.parse(command.plan_json);
    assert.equal(plan.schema,'mel.devices.pc-control.v1');
    assert.equal(plan.owner_authorized,true);
    assert.equal(plan.steps[0].action,'system.exec');
    assert.equal(plan.steps[0].payload.require_local_powershell_permission,true);
    assert.equal(plan.steps[0].payload.command,requestBody.payload.command);

    // Real SQLite: simultaneous deliveries of one request identity must not
    // produce a second Windows command, even after result acknowledgement loss.
    const keyed=(body=requestBody,key='direct-powershell-replay-0001')=>new Request('https://mel.test/api/computer/v1/pc-control/idempotent',{
      method:'POST',headers:{authorization:ownerAuth,'content-type':'application/json',...(key===null?{}:{'idempotency-key':key})},body:JSON.stringify(body)
    });
    const missingKey=await maybeHandleComputerApi(keyed(requestBody,null),env);
    assert.equal(missingKey.status,400);
    const deliveries=await Promise.all([maybeHandleComputerApi(keyed(),env),maybeHandleComputerApi(keyed(),env)]);
    assert.deepEqual(deliveries.map(r=>r.status).sort(),[200,202]);
    const accepted=await Promise.all(deliveries.map(r=>r.json()));
    assert.equal(accepted[0].command_id,accepted[1].command_id);
    assert.deepEqual(accepted.map(x=>x.replayed).sort(),[false,true]);
    const idemId=accepted[0].command_id;
    const lookup=(device='pc-direct-powershell',key='direct-powershell-replay-0001',auth=ownerAuth)=>new Request('https://mel.test/api/computer/v1/pc-control/idempotent?computer_id='+encodeURIComponent(device),{headers:{authorization:auth,'idempotency-key':key}});
    const found=await maybeHandleComputerApi(lookup(),env);
    assert.equal(found.status,200);
    assert.deepEqual(await found.json(),{ok:true,computer_id:'pc-direct-powershell',request_key:'direct-powershell-replay-0001',command_id:idemId,status:'PENDING'});
    for(const [req,status] of [[lookup('other-pc'),404],[lookup('pc-direct-powershell','unknown-request-0001'),404],[lookup('pc-direct-powershell','short'),400],[lookup('pc-direct-powershell','direct-powershell-replay-0001','Bearer invalid'),401]])assert.equal((await maybeHandleComputerApi(req,env)).status,status);
    count=await DB.prepare('SELECT COUNT(*) AS count FROM computer_commands').first();
    assert.equal(Number(count.count),2);
    const conflict=await maybeHandleComputerApi(keyed({...requestBody,payload:{...requestBody.payload,command:'Get-Date'}}),env);
    assert.equal(conflict.status,409);
    assert.equal((await conflict.json()).code,'POWERSHELL_IDEMPOTENCY_CONFLICT');
    await DB.prepare("UPDATE computer_commands SET status='SUCCEEDED' WHERE id=?").bind(idemId).run();
    assert.equal((await (await maybeHandleComputerApi(lookup(),env)).json()).status,'SUCCEEDED');
    const terminalReplay=await maybeHandleComputerApi(keyed(),env);
    assert.equal(terminalReplay.status,200);
    assert.equal((await terminalReplay.json()).status,'SUCCEEDED');
    await DB.prepare('DELETE FROM computer_commands WHERE id=?').bind(idemId).run();
    const retired=await maybeHandleComputerApi(keyed(),env);
    assert.equal(retired.status,410);
    assert.equal((await retired.json()).code,'POWERSHELL_REQUEST_RETIRED');
    assert.equal((await maybeHandleComputerApi(lookup(),env)).status,410);
    count=await DB.prepare('SELECT COUNT(*) AS count FROM computer_commands').first();
    assert.equal(Number(count.count),1);

    // The keyed path must enforce the same halt and local permission gates,
    // even for a request identity already recorded in the ledger.
    await DB.prepare('UPDATE computer_devices SET halted=1 WHERE id=?').bind('pc-direct-powershell').run();
    const haltedReplay=await maybeHandleComputerApi(keyed(),env);
    assert.equal(haltedReplay.status,409);
    assert.equal((await haltedReplay.json()).code,'OWNER_HALT_ACTIVE');
    await DB.prepare('UPDATE computer_devices SET halted=0,metadata=? WHERE id=?')
      .bind(JSON.stringify({...metadata,remote_access_enabled:false}),'pc-direct-powershell').run();
    const localDenial=await maybeHandleComputerApi(keyed(),env);
    assert.equal(localDenial.status,403);
    assert.equal((await localDenial.json()).code,'REMOTE_ACCESS_DISABLED_LOCALLY');
    await DB.prepare('UPDATE computer_devices SET metadata=? WHERE id=?')
      .bind(JSON.stringify({...metadata,engine_heartbeat_at:Date.now()}),'pc-direct-powershell').run();

    // Owner-authenticated access still enforces the command and timeout bounds.
    response=await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pc-control','POST',{
      ...requestBody,payload:{command:'x'.repeat(8193)}
    }),env);
    assert.equal(response.status,400);
    assert.equal((await response.json()).code,'POWERSHELL_COMMAND_INVALID');
    response=await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pc-control','POST',{
      ...requestBody,payload:{command:'Write-Output ok',timeout_ms:499}
    }),env);
    assert.equal(response.status,400);
    assert.equal((await response.json()).code,'POWERSHELL_TIMEOUT_INVALID');

    const unauthenticated=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/pc-control',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(requestBody)
    }),env);
    assert.equal(unauthenticated.status,401);
    const grantId=(await grantResponse.json()).grant.id;
    const revoked=await maybeHandlePermissionBroker(ownerRequest('/api/permissions/v1/grants/'+grantId+'/revoke','POST',{}),env);
    assert.equal(revoked.status,200);
    for(const key of ['direct-powershell-replay-0001','direct-powershell-new-after-revocation']){
      const denied=await maybeHandleComputerApi(keyed(requestBody,key),env);
      assert.equal(denied.status,403);
      assert.equal((await denied.json()).code,'PERMISSION_GRANT_REQUIRED');
    }
    const afterRevocation=await DB.prepare('SELECT COUNT(*) AS count FROM computer_commands').first();
    assert.equal(Number(afterRevocation.count),1);
  }finally{DB.close();}
});


test('CompanionProposalWake notifies connected sockets with the exact ready signal',async()=>{
  const sent=[];
  const live={send:value=>sent.push(value),close(){}};
  const dead={send(){throw new Error('socket closed')},close(){}};
  const ctx={getWebSockets:()=>[live,dead]};
  const wake=new CompanionProposalWake(ctx);
  const response=await wake.fetch(new Request('https://wake.test/notify',{method:'POST'}));
  assert.equal(response.status,204);
  assert.deepEqual(sent,['ready']);
});

test('CompanionProposalWake enforces notification-only sockets and rejects unknown routes',async()=>{
  const wake=new CompanionProposalWake({getWebSockets:()=>[]});
  const response=await wake.fetch(new Request('https://wake.test/unknown',{method:'GET'}));
  assert.equal(response.status,404);
  let closed=null;
  wake.webSocketMessage({close:(code,reason)=>{closed={code,reason}}});
  assert.deepEqual(closed,{code:1008,reason:'Notifications only'});
});

test('CompanionProposalWake bounds concurrent connections and rejects missing upgrades',async()=>{
  const wake=new CompanionProposalWake({getWebSockets:()=>Array.from({length:4},()=>({}))});
  assert.equal((await wake.fetch(new Request('https://wake.test/connect',{headers:{upgrade:'websocket'}}))).status,429);
  assert.equal((await wake.fetch(new Request('https://wake.test/connect'))).status,404);
  assert.equal((await wake.fetch(new Request('https://wake.test/notify'))).status,404);
});

test('expired read-only observation receipt releases the journal without reviving or accepting sensitive commands',async()=>{
 const DB=sqliteD1();
 try{
  const computerId='pc-expired-observation';
  const env={DB,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test'};
  const code=(await (await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pair-code','POST',{}),env)).json()).code;
  const pair=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/pair',{
   method:'POST',headers:{'content-type':'application/json'},
   body:JSON.stringify({pair_code:code,computer_id:computerId,platform:'windows',name:'Observation fixture'})
  }),env);
  assert.equal(pair.status,200);
  const {token}=await pair.json();
  const post=async(commandId,ok=true)=>maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/result',{
   method:'POST',headers:{authorization:'Bearer '+token,'x-mel-computer-id':computerId,'content-type':'application/json'},
   body:JSON.stringify({command_id:commandId,ok,result:{outputs:[{action:'ui.snapshot',window_title:'DISCARD_PRIVATE_SNAPSHOT'}]}})
  }),env);
  const now=Date.now();
  const plan={schema:'mel.devices.computer-use.v1',steps:[{action:'ui.snapshot'}]};
  const cases=[
   ['late',plan,'COMPUTER_AGENT_TIMEOUT',now-2000,null,true],
   ['cancelled',plan,'COMPUTER_COMMAND_CANCELLED',now-2000,null,true],
   ['unclaimed',plan,'COMPUTER_AGENT_TIMEOUT',null,null,false],
   ['shell',{...plan,steps:[{action:'system.exec'}]},'COMPUTER_AGENT_TIMEOUT',now-2000,null,false],
   ['input',{...plan,steps:[{action:'keyboard.type'}]},'COMPUTER_AGENT_TIMEOUT',now-2000,null,false],
   ['capture',{...plan,steps:[{action:'ui.snapshot'},{action:'screen.capture'}]},'COMPUTER_AGENT_TIMEOUT',now-2000,null,false],
   ['cleanup',{...plan,cleanup_on_completion:true},'COMPUTER_AGENT_TIMEOUT',now-2000,null,false],
   ['revoked',plan,'PERMISSION_GRANT_REVOKED',now-2000,null,false],
   ['recorded',plan,'COMPUTER_AGENT_TIMEOUT',now-2000,'{"outputs":[]}',false]
  ];
  for(const [id,p,error,claimed,recorded,allowed] of cases){
   await DB.prepare('INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at,claimed_at,finished_at,result_json,error_code) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .bind(id,computerId,'session',JSON.stringify(p),'FAILED',now-3000,claimed,now-1000,recorded,error).run();
   for(let attempt=0;attempt<(allowed?2:1);attempt++){
    const response=await post(id);
    assert.equal(response.status,allowed?200:409,id);
    const body=await response.json();
    if(allowed){assert.equal(body.disposition,'discarded_expired_observation');assert.equal(body.command_id,id);assert.equal(body.executed,null);}
    else assert.equal(body.code,'COMPUTER_RESULT_NOT_RUNNING');
   }
   const row=await DB.prepare('SELECT status,finished_at,result_json,error_code FROM computer_commands WHERE id=?').bind(id).first();
   // node:sqlite returns null-prototype rows; compare every persisted field.
   assert.ok(row,id);
   assert.deepEqual({...row},{status:'FAILED',finished_at:now-1000,result_json:recorded,error_code:error},id);
  }
  assert.equal((await post('unknown')).status,409);
 }finally{DB.close();}
});


test('opted-in expired single snapshot archives without accepting result; other commands retain quarantine',async()=>{
 const DB=sqliteD1();
 try{
  const env={DB,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test'}, device='pc-observation-archive';
  const code=(await (await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pair-code','POST',{}),env)).json()).code;
  const pair=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/pair',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({pair_code:code,computer_id:device,platform:'windows'})}),env);
  assert.equal(pair.status,200);
  const {token}=await pair.json(), now=Date.now();
  const plan={schema:'mel.devices.computer-use.v1',steps:[{action:'ui.snapshot'}]};
  const cases=[
   [plan,'COMPUTER_AGENT_TIMEOUT',null,'ui.snapshot',true],
   [plan,'COMPUTER_COMMAND_CANCELLED',null,'ui.snapshot',true],
   [{...plan,cleanup_on_completion:true},'COMPUTER_AGENT_TIMEOUT',null,'ui.snapshot',false],
   [{...plan,steps:[{action:'system.exec'}]},'COMPUTER_AGENT_TIMEOUT',null,'ui.snapshot',false],
   [plan,'COMPUTER_AGENT_TIMEOUT',null,'keyboard.type',false],
   [plan,'COMPUTER_AGENT_TIMEOUT','{"outputs":[]}','ui.snapshot',false],
   // A multi-step plan is not a single read-only observation.
   [{...plan,steps:[{action:'ui.snapshot'},{action:'ui.snapshot'}]},'COMPUTER_AGENT_TIMEOUT',null,'ui.snapshot',false],
   [{...plan,steps:[{action:'ui.snapshot'},{action:'keyboard.type'}]},'COMPUTER_AGENT_TIMEOUT',null,'ui.snapshot',false],
   // Reject duplicate snapshot outputs and mixed outputs, even for an exact snapshot plan.
   [plan,'COMPUTER_AGENT_TIMEOUT',null,['ui.snapshot','ui.snapshot'],false],
   [plan,'COMPUTER_AGENT_TIMEOUT',null,['ui.snapshot','keyboard.type'],false],
   [plan,'COMPUTER_AGENT_TIMEOUT',null,[],false],
   [plan,'COMPUTER_AGENT_TIMEOUT',null,[null],false]
  ];
  for(const [index,[p,error,stored,action,allowed]] of cases.entries()){
   const id='00000000-0000-0000-0000-'+String(index+1).padStart(12,'0');
   await DB.prepare('INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at,claimed_at,finished_at,result_json,error_code) VALUES(?,?,?,?,?,?,?,?,?,?)').bind(id,device,'session',JSON.stringify(p),'FAILED',now-3000,now-2000,now-1000,stored,error).run();
   for(let n=0;n<2;n++){
    const response=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/result',{method:'POST',headers:{authorization:'Bearer '+token,'x-mel-computer-id':device,'content-type':'application/json'},body:JSON.stringify({command_id:id,ok:false,receipt_recovery:'observation-archive-v1',result:{outputs:(Array.isArray(action)?action:[action]).map(value=>value===null?null:{action:value,window_title:'PRIVATE_FIXTURE'})}})}),env);
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{ok:true,command_id:id,computer_id:device,disposition:allowed?'archive_expired_observation':'quarantine_terminal_receipt',executed:null,verified:false});
   }
   const row=await DB.prepare('SELECT status,finished_at,result_json,error_code FROM computer_commands WHERE id=?').bind(id).first();
   assert.deepEqual({...row},{status:'FAILED',finished_at:now-1000,result_json:stored,error_code:error});
  }
 }finally{DB.close();}
});

test('historical observation check is device-bound, strictly read-only and never ingests results',async()=>{
 const DB=sqliteD1();
 try{
  const env={DB,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test'}, device='pc-historical-check';
  const code=(await (await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pair-code','POST',{}),env)).json()).code;
  const pair=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/pair',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({pair_code:code,computer_id:device,platform:'windows'})}),env);
  assert.equal(pair.status,200);
  const {token}=await pair.json(),now=Date.now();
  const plan={schema:'mel.devices.computer-use.v1',steps:[{action:'ui.snapshot'}]};
  const cases=[
   [device,plan,'FAILED','COMPUTER_AGENT_TIMEOUT',null,true],
   [device,plan,'FAILED','COMPUTER_COMMAND_CANCELLED',null,true],
   [device,plan,'RUNNING',null,null,false],
   [device,plan,'SUCCEEDED',null,'{}',false],
   [device,{...plan,steps:[{action:'system.exec'}]},'FAILED','COMPUTER_AGENT_TIMEOUT',null,false],
   [device,{...plan,cleanup_on_completion:true},'FAILED','COMPUTER_AGENT_TIMEOUT',null,false],
   [device,{...plan,steps:[{action:'ui.snapshot'},{action:'ui.snapshot'}]},'FAILED','COMPUTER_AGENT_TIMEOUT',null,false],
   [device,plan,'FAILED','COMPUTER_AGENT_TIMEOUT','{}',false],
   [device,plan,'FAILED','OTHER_FAILURE',null,false],
   ['different-device',plan,'FAILED','COMPUTER_AGENT_TIMEOUT',null,false],
   [device,plan,'SUCCEEDED',null,JSON.stringify({outputs:[{action:'ui.snapshot'}]}),false,'recorded'],
   [device,{...plan,cleanup_on_completion:true},'SUCCEEDED',null,JSON.stringify({outputs:[{action:'ui.snapshot'}]}),false],
   [device,{...plan,steps:[{action:'system.exec'}]},'SUCCEEDED',null,JSON.stringify({outputs:[{action:'ui.snapshot'}]}),false],
   [device,plan,'SUCCEEDED',null,JSON.stringify({outputs:[{action:'system.exec'}]}),false],
   ['different-device',plan,'SUCCEEDED',null,JSON.stringify({outputs:[{action:'ui.snapshot'}]}),false]
  ];
  const post=body=>maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/result',{method:'POST',headers:{authorization:'Bearer '+token,'x-mel-computer-id':device,'content-type':'application/json'},body:JSON.stringify(body)}),env);
  for(const [index,[owner,p,status,error,stored,allowed,recorded]] of cases.entries()){
   const id='00000000-0000-0000-0000-'+String(index+1).padStart(12,'0');
   await DB.prepare('INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at,claimed_at,finished_at,result_json,error_code) VALUES(?,?,?,?,?,?,?,?,?,?)').bind(id,owner,'session',JSON.stringify(p),status,now-3000,now-2000,status==='RUNNING'?null:now-1000,stored,error).run();
   const before=await DB.prepare('SELECT * FROM computer_commands WHERE id=?').bind(id).first();
   const request={command_id:id,receipt_recovery:'historical-observation-check-v1'};
   for(let n=0;n<2;n++){
    const response=await post(request);
    assert.equal(response.status,allowed?200:409);
    if(allowed)assert.deepEqual(await response.json(),{ok:true,schema:'mel.historical-observation-check.v1',command_id:id,computer_id:device,terminal_observation:true,executed:null,verified:false,clearance_granted:false});
    else assert.deepEqual(await response.json(),{ok:false,code:'COMPUTER_HISTORICAL_OBSERVATION_UNPROVEN'});
   }
   const v2={...request,receipt_recovery:'historical-observation-terminal-v2'};
   const terminalKind=allowed?'expired':recorded;
   for(let n=0;n<2;n++){
    const response=await post(v2);
    assert.equal(response.status,terminalKind?200:409);
    if(terminalKind)assert.deepEqual(await response.json(),{ok:true,schema:'mel.historical-observation-terminal.v2',command_id:id,computer_id:device,terminal_observation:true,terminal_kind:terminalKind,executed:null,verified:false,clearance_granted:false});
    else assert.deepEqual(await response.json(),{ok:false,code:'COMPUTER_HISTORICAL_OBSERVATION_UNPROVEN'});
   }
   for(const extra of [{ok:true},{result:{outputs:[]}},{error_code:'OTHER'}]){
    assert.equal((await post({...request,...extra})).status,400);
    assert.equal((await post({...v2,...extra})).status,400);
   }
   const after=await DB.prepare('SELECT * FROM computer_commands WHERE id=?').bind(id).first();
   assert.deepEqual({...after},{...before});
  }
  assert.equal((await post({command_id:'00000000-0000-0000-0000-999999999999',receipt_recovery:'historical-observation-check-v1'})).status,409);
  assert.equal((await post({command_id:' malformed ',receipt_recovery:'historical-observation-check-v1'})).status,400);
 }finally{DB.close();}
});

test('already recorded observation proof requires exact terminal result and read-only device-bound plan',async()=>{
 const DB=sqliteD1();
 try{
  const env={DB,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test'},device='pc-recorded-proof';
  const code=(await (await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pair-code','POST',{}),env)).json()).code;
  const pair=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/pair',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({pair_code:code,computer_id:device,platform:'windows'})}),env);
  assert.equal(pair.status,200);
  const {token}=await pair.json(),now=Date.now();
  const result={outputs:[{action:'ui.snapshot'}]},plan={schema:'mel.devices.computer-use.v1',steps:[{action:'ui.snapshot'}]};
  const post=body=>maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/result',{method:'POST',headers:{authorization:'Bearer '+token,'x-mel-computer-id':device,'content-type':'application/json'},body:JSON.stringify(body)}),env);
  for(const [index,p] of [plan,{...plan,cleanup_on_completion:true},{...plan,steps:[{action:'system.exec'}]}].entries()){
   const id='00000000-0000-0000-0000-'+String(index+1).padStart(12,'0');
   await DB.prepare('INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at,claimed_at,finished_at,result_json,error_code) VALUES(?,?,?,?,?,?,?,?,?,?)').bind(id,device,'session',JSON.stringify(p),'SUCCEEDED',now-3000,now-2000,now-1000,JSON.stringify(result),null).run();
   const before=await DB.prepare('SELECT * FROM computer_commands WHERE id=?').bind(id).first();
   const body={command_id:id,ok:true,result,receipt_recovery:'observation-archive-v1'};
   const response=await post(body);assert.equal(response.status,200);
   assert.deepEqual(await response.json(),index===0?{ok:true,already_recorded:true,schema:'mel.recorded-observation-ack.v1',command_id:id,computer_id:device,terminal_observation:true,clearance_granted:false}:{ok:true,already_recorded:true});
   const legacy=await post({...body,receipt_recovery:undefined});assert.deepEqual(await legacy.json(),{ok:true,already_recorded:true});
   const mismatch=await post({...body,result:{outputs:[{action:'ui.snapshot',different:true}]}});
   assert.notEqual((await mismatch.json()).schema,'mel.recorded-observation-ack.v1');
   const after=await DB.prepare('SELECT * FROM computer_commands WHERE id=?').bind(id).first();assert.deepEqual({...after},{...before});
  }
 }finally{DB.close();}
});

test('queue diagnosis preserves the durable result before a claim and never contains the journal payload',async()=>{
 const companion=await readFile(new URL('../assets/MEL-Computer-Companion.ps1',import.meta.url),'utf8');
 const flush=companion.slice(companion.indexOf('function Flush-CommandResult {'),companion.indexOf('function Submit-CommandResult'));
 for(const phase of ['journal_read_failed','journal_delivery_failed','journal_cleanup_failed'])assert.ok(flush.includes(phase));
 assert.ok(flush.indexOf('COMPUTER_RESULT_ACK_INVALID')<flush.indexOf('[System.IO.File]::Delete($script:ResultJournal)'));
 const loop=companion.slice(companion.lastIndexOf('while (-not $script:MelExitRequested)'));
 assert.ok(loop.indexOf('Flush-CommandResult')<loop.indexOf('/api/computer/v1/commands'));
 assert.match(loop,/if \(-not \(Flush-CommandResult\)\) \{ \$retryDelayMs = 2000; continue \}/);
 assert.match(loop,/\$executionCycle\.Dispose\(\) \}\s+if \(\$retryDelayMs -gt 0\) \{ Start-Sleep -Milliseconds \$retryDelayMs \}/);
 assert.match(companion,/\$body\.command_queue_state = \$script:CommandQueueState/);
 assert.ok(loop.includes('if ($genericReceiptReady) { $script:CommandQueueState = "receipt_pending" }'),'generic journal failure must not be overwritten');
 assert.match(loop,/COMPUTER_CLAIM_ACK_INVALID/);
});

test('heartbeat metadata patches preserve concurrent engine evidence and archive state',async()=>{
 const DB=sqliteD1();
 try{
  await DB.prepare('CREATE TABLE computer_devices(id TEXT PRIMARY KEY,metadata TEXT)').run();
  const id='pc-concurrent-heartbeats';
  const base={supervisor_heartbeat_at:100,association_archived_at:99,remote_access_enabled:false,heartbeat_diag:{old:'must be replaced'}};
  await DB.prepare('INSERT INTO computer_devices(id,metadata) VALUES(?,?)').bind(id,JSON.stringify(base)).run();
  const apply=async patch=>{
   const update=heartbeatMetadataUpdate(patch);
   await DB.prepare(`UPDATE computer_devices SET metadata=${update.sql} WHERE id=?`).bind(...update.bindings,id).run();
  };
  const read=async()=>JSON.parse((await DB.prepare('SELECT metadata FROM computer_devices WHERE id=?').bind(id).first()).metadata);
  const engine=heartbeatMetadataUpdate({engine_direct_heartbeat_at:101,command_queue_diag:{state:'journal_delivery_failed',received_at:101},heartbeat_diag:{source:'powershell'}});
  const supervisor=heartbeatMetadataUpdate({supervisor_heartbeat_at:102});
  // Both SQL expressions prepared against the same starting row. The later
  // supervisor write must not overwrite independently published engine fields.
  for(const update of [engine,supervisor])await DB.prepare(`UPDATE computer_devices SET metadata=${update.sql} WHERE id=?`).bind(...update.bindings,id).run();
  const actual=await read();
  assert.equal(actual.engine_direct_heartbeat_at,101);
  assert.deepEqual(actual.command_queue_diag,{state:'journal_delivery_failed',received_at:101});
  assert.equal(actual.supervisor_heartbeat_at,102);
  assert.deepEqual(actual.heartbeat_diag,{source:'powershell'});
  assert.equal(actual.association_archived_at,99);
  assert.equal(actual.remote_access_enabled,false);
  await apply({command_queue_diag:null});
  assert.equal((await read()).command_queue_diag,null);
  assert.throws(()=>heartbeatMetadataUpdate({association_archived_at:null}),/COMPUTER_HEARTBEAT_PATCH_INVALID/);
  assert.throws(()=>heartbeatMetadataUpdate({'x.y':true}),/COMPUTER_HEARTBEAT_PATCH_INVALID/);
  await DB.prepare('UPDATE computer_devices SET metadata=? WHERE id=?').bind('bad JSON',id).run();
  await apply({command_queue_diag:{state:'idle',received_at:103}});
  assert.deepEqual(await read(),{command_queue_diag:{state:'idle',received_at:103}});
 }finally{DB.close();}
});

test('scoped HTTP MCP PowerShell uses the existing exact owner ledger and never elevates desktop scope',async()=>{
 const DB=sqliteD1();
 try{
  const env={DB,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test'};
  const id='pc-mcp-powershell';
  const code=(await (await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pair-code','POST',{}),env)).json()).code;
  const pair=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/pair',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({pair_code:code,computer_id:id,platform:'windows'})}),env);
  assert.equal(pair.status,200);
  const now=Date.now(),metadata={remote_access_enabled:true,engine_heartbeat_at:now};
  await DB.prepare('UPDATE computer_devices SET last_seen_at=?,metadata=?,allowed_apps=? WHERE id=?').bind(now,JSON.stringify(metadata),JSON.stringify(['powershell']),id).run();
  const resource='https://meliturgos.adrien-lopezcarreras.workers.dev/mcp';
  const subject='github%3Afixture';
  const token={audience:resource,userId:subject,expiresAt:Math.floor(now/1000)+120,scope:['companion:status','companion:powershell']};
  const oauth={...env,COMPANION_MCP_POWERSHELL_ENABLED:'true',MCP_OAUTH_VALIDATION_MODE:'service-binding',MCP_RESOURCE_URL:resource,MCP_OAUTH_ISSUER:'https://issuer.test',MCP_OAUTH_OWNER_SUB:subject,MCP_OAUTH_POWERSHELL_OWNER_SUB:subject,MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID:'adrien',AUTH_SERVER:{validateToken:async(a,b)=>a===resource&&b==='valid-token'?token:null}};
  const request=new Request(resource,{method:'POST',headers:{authorization:'Bearer valid-token'}});
  const args={computer_id:id,idempotency_key:'mcp-powershell-fixture-0001',command:'Write-Output fixture'};
  const lookup={computer_id:id,request_key:args.idempotency_key};
  const {handleAuthenticatedCompanionMcp}=await import('../src/devices/companion-mcp-integration.js');
  const rpc=async (settings,method,params={})=>{
   const res=await handleAuthenticatedCompanionMcp(new Request(resource,{method:'POST',
    headers:{authorization:'Bearer valid-token','content-type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}),settings);
   return (await res.json()).result;
  };
  const exec='mel_companion_powershell_exec',wait='mel_companion_powershell_wait';
  const tools=(await rpc(oauth,'tools/list')).tools;
  assert.deepEqual(tools.filter(t=>t.name.includes('powershell')).map(t=>t.name),[exec,wait]);
  assert.equal(tools.find(t=>t.name===wait).annotations.readOnlyHint,true);
  const schema=tools.find(t=>t.name===exec).inputSchema;
  assert.equal(new RegExp(schema.properties.command.pattern).test('   '),false);
  assert.deepEqual(schema.required,Object.keys(args));
  const count=async()=>Number((await DB.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n);
  for(const e of [{...oauth,COMPANION_MCP_POWERSHELL_ENABLED:'false'},{...oauth,MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID:'wrong'},{...oauth,AUTH_SERVER:{validateToken:async()=>({...token,scope:['companion:status','companion:control']})}}]){
   const listed=(await rpc(e,'tools/list')).tools.map(t=>t.name);
   assert.equal(listed.includes(exec)||listed.includes(wait),false);
   assert.equal(listed.includes('mel_companion_request_powershell_consent'),e.AUTH_SERVER!==oauth.AUTH_SERVER);
   if(e.AUTH_SERVER!==oauth.AUTH_SERVER){
    const prompt=await rpc(e,'tools/call',{name:'mel_companion_request_powershell_consent',arguments:{request_consent:true}});
    assert.equal(prompt.isError,true);
    assert.equal(await count(),0);
   }
   assert.equal((await submitPowerShellForMcp(request,e,args)).code,'POWERSHELL_OAUTH_SCOPE_REQUIRED');
  }
  assert.equal((await submitPowerShellForMcp(request,oauth,{...args,action:'other'})).code,'POWERSHELL_MCP_ARGUMENTS_INVALID');
  assert.equal((await submitPowerShellForMcp(request,{...oauth,MEL_PERMISSION_SECONDARY_DEVICE_IDS:id},args)).code,'POWERSHELL_OWNER_DEVICE_MISMATCH');
  assert.equal((await submitPowerShellForMcp(request,oauth,args)).code,'PERMISSION_GRANT_REQUIRED');
  assert.equal(await count(),0);
  const grant=await maybeHandlePermissionBroker(new Request('https://mel.test/api/permissions/v1/grants',{method:'POST',headers:{authorization:ownerAuth,'content-type':'application/json','idempotency-key':'mcp-powershell-exact-grant-0001'},body:JSON.stringify({scope:'companion:powershell',resource:id,device_id:id,ttl_seconds:3600})}),env);
  assert.equal(grant.status,201);
  const first=JSON.parse((await rpc(oauth,'tools/call',{name:exec,arguments:args})).content[0].text);
  assert.equal(first.ok,true);assert.equal(first.replayed,false);
  const replay=await submitPowerShellForMcp(request,oauth,args);
  assert.equal(replay.ok,true);assert.equal(replay.command_id,first.command_id);assert.equal(replay.replayed,true);assert.equal(await count(),1);
  assert.equal((await submitPowerShellForMcp(request,oauth,{...args,command:'Get-Date'})).code,'POWERSHELL_IDEMPOTENCY_CONFLICT');
  assert.equal((await lookupPowerShellForMcp(request,oauth,lookup)).status,'PENDING');
  assert.equal((await lookupPowerShellForMcp(request,oauth,{...lookup,computer_id:'other-pc'})).code,'POWERSHELL_REQUEST_UNCONFIRMED_DO_NOT_RETRY');
  const result={outputs:[{action:'system.exec',exit_code:0,stdout:'fixture',stderr:''}]};
  await DB.prepare("UPDATE computer_commands SET status='SUCCEEDED',result_json=?,finished_at=? WHERE id=?").bind(JSON.stringify(result),Date.now(),first.command_id).run();
  const received=JSON.parse((await rpc(oauth,'tools/call',{name:wait,arguments:lookup})).content[0].text);
  assert.equal(received.stdout,'fixture');assert.equal(received.verified,false);assert.equal(received.device_reported,true);
  const grantId=(await grant.json()).grant.id;
  assert.equal((await maybeHandlePermissionBroker(ownerRequest('/api/permissions/v1/grants/'+grantId+'/revoke','POST',{}),env)).status,200);
  const denied=await lookupPowerShellForMcp(request,oauth,lookup);
  assert.equal(denied.output_withheld,true);assert.equal(Object.hasOwn(denied,'stdout'),false);
  assert.equal(await count(),1);
 }finally{DB.close();}
});

test('Copilot probe wait requires an exact SHA and device grant without exposing other command output',async()=>{
 const DB=sqliteD1();
 const {timingSafeEqual}=await import('node:crypto');
 const previous=crypto.subtle.timingSafeEqual;
 const previousSha=globalThis.MEL_DEPLOYED_GIT_SHA;
 crypto.subtle.timingSafeEqual=(a,b)=>timingSafeEqual(Buffer.from(a),Buffer.from(b));
 try{
  const id='pc-copilot-probe',resource='https://meliturgos.adrien-lopezcarreras.workers.dev/mcp';
  const token='melcp_'+'C'.repeat(43),sha='a'.repeat(40),subject='github%3Afixture';
  globalThis.MEL_DEPLOYED_GIT_SHA=sha;
  const digest=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))).toString('hex');
  const now=Date.now();
  const env={DB,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test',MEL_DEPLOYED_GIT_SHA:sha,
   COPILOT_MCP_GUARDED_WAIT_ENABLED:'true',COMPANION_MCP_POWERSHELL_ENABLED:'true',
   MCP_OAUTH_VALIDATION_MODE:'service-binding',MCP_RESOURCE_URL:resource,MCP_OAUTH_ISSUER:'https://issuer.test',
   MCP_OAUTH_OWNER_SUB:subject,MCP_OAUTH_POWERSHELL_OWNER_SUB:subject,MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID:'adrien',
   AUTH_SERVER:{validateToken:async(a,b)=>a===resource&&b==='valid-token'
    ?{audience:resource,userId:subject,expiresAt:Math.floor(now/1000)+120,scope:['companion:status','companion:powershell']}:null},
   COPILOT_MCP_CREDENTIAL:JSON.stringify({sha256:digest,audience:resource,scope:'companion:status',
    expires_at:Math.floor(now/1000)+120,enabled:true,revoked:false})};
  const code=(await (await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pair-code','POST',{}),env)).json()).code;
  assert.equal((await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/pair',{method:'POST',
   headers:{'content-type':'application/json'},body:JSON.stringify({pair_code:code,computer_id:id,platform:'windows'})}),env)).status,200);
  const metadata={remote_access_enabled:true,engine_heartbeat_at:now};
  await DB.prepare('UPDATE computer_devices SET last_seen_at=?,metadata=?,allowed_apps=? WHERE id=?')
   .bind(now,JSON.stringify(metadata),JSON.stringify(['powershell']),id).run();
  const createGrant=async (scope,device,key,extra={})=>maybeHandlePermissionBroker(new Request('https://mel.test/api/permissions/v1/grants',{
   method:'POST',headers:{authorization:ownerAuth,'content-type':'application/json','idempotency-key':key},
   body:JSON.stringify({scope,resource:device,device_id:device,ttl_seconds:3600,...extra})}),env);
  const legacy=await createGrant('companion:powershell',id,'copilot-probe-legacy-grant-0001');
  assert.equal(legacy.status,201);
  const legacyGrant=(await legacy.json()).grant;
  const oauthRequest=new Request(resource,{method:'POST',headers:{authorization:'Bearer valid-token'}});
  const submit=async (key,command)=>submitPowerShellForMcp(oauthRequest,env,{computer_id:id,idempotency_key:key,command});
  const probe=await submit('copilot-probe-request-0001','Write-Output MEL_COPILOT_PROBE');
  const other=await submit('copilot-other-request-0001','Write-Output private');
  assert.equal(probe.ok,true);
  assert.equal(other.ok,true);
  const rpc=async (settings,method,params={})=>{
   const {handleAuthenticatedCompanionMcp}=await import('../src/devices/companion-mcp-integration.js');
   return handleAuthenticatedCompanionMcp(new Request(resource,{method:'POST',
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}),settings);
  };
  const wait='mel_companion_powershell_wait';
  const list=async settings=>(await (await rpc(settings,'tools/list')).json()).result.tools.map(tool=>tool.name);
  const call=async (key,settings=env,device=id)=>(await (await rpc(settings,'tools/call',{
   name:wait,arguments:{computer_id:device,request_key:key}})).json()).result;
  assert.deepEqual(await list({...env,COPILOT_MCP_GUARDED_WAIT_ENABLED:'false'}),['mel_companion_status']);
  assert.deepEqual(await list(env),['mel_companion_status',wait]);
  assert.equal((await rpc(env,'tools/call',{name:'mel_companion_powershell_exec',arguments:{}})).status,403);
  assert.equal((await rpc(env,'tools/call',{name:'mel_act',arguments:{}})).status,403);
  assert.match((await call('copilot-probe-request-0001')).content[0].text,/PERMISSION_GRANT_REQUIRED/);
  const scope='companion:copilot:wait-probe:'+sha;
  const disabledGrant=await maybeHandlePermissionBroker(new Request('https://mel.test/api/permissions/v1/grants',{
   method:'POST',headers:{authorization:ownerAuth,'content-type':'application/json','idempotency-key':'copilot-probe-disabled-grant-0001'},
   body:JSON.stringify({scope,resource:id,device_id:id,ttl_seconds:3600})}),{...env,COPILOT_MCP_GUARDED_WAIT_ENABLED:'false'});
  assert.equal(disabledGrant.status,501);
  assert.equal((await createGrant('companion:copilot:wait-probe:'+'b'.repeat(40),id,'copilot-probe-wrong-sha-0001')).status,501);
  assert.equal((await createGrant(scope,id,'copilot-probe-too-long-0001',{ttl_seconds:3601})).status,400);
  assert.equal((await createGrant(scope,id,'copilot-probe-permanent-0001',{ttl_seconds:undefined,until_revoked:true})).status,400);
  const wildcard=await createGrant(scope,'*','copilot-probe-wildcard-0001');
  assert.equal(wildcard.status,400);
  const granted=await createGrant(scope,id,'copilot-probe-wait-grant-0001');
  assert.equal(granted.status,201);
  const grant=(await granted.json()).grant;
  assert.equal(grant.device_id,id);
  assert.equal(JSON.parse((await call('copilot-probe-request-0001')).content[0].text).status,'PENDING');
  assert.match((await call('copilot-other-request-0001')).content[0].text,/COPILOT_PROBE_COMMAND_MISMATCH/);
  assert.match((await call('copilot-probe-request-0001',env,'other-pc')).content[0].text,/PERMISSION_GRANT_REQUIRED/);
  const result={outputs:[{action:'system.exec',exit_code:0,stdout:'MEL_COPILOT_PROBE\r\n',stderr:''}]};
  await DB.prepare("UPDATE computer_commands SET status='SUCCEEDED',result_json=?,finished_at=? WHERE id=?")
   .bind(JSON.stringify(result),Date.now(),probe.command_id).run();
  const receipt=JSON.parse((await call('copilot-probe-request-0001')).content[0].text);
  assert.equal(receipt.probe_matched,true);
  assert.equal(receipt.verified,false);
  assert.equal(Object.hasOwn(receipt,'stdout'),false);
  globalThis.MEL_DEPLOYED_GIT_SHA='b'.repeat(40);
  assert.match((await call('copilot-probe-request-0001')).content[0].text,/PERMISSION_GRANT_REQUIRED/);
  globalThis.MEL_DEPLOYED_GIT_SHA=sha;
  const invalidCredential={...JSON.parse(env.COPILOT_MCP_CREDENTIAL),revoked:true};
  assert.equal((await rpc({...env,COPILOT_MCP_CREDENTIAL:JSON.stringify(invalidCredential)},'tools/list')).status,401);
  const expiredCredential={...invalidCredential,revoked:false,expires_at:Math.floor(Date.now()/1000)-1};
  assert.equal((await rpc({...env,COPILOT_MCP_CREDENTIAL:JSON.stringify(expiredCredential)},'tools/list')).status,401);
  const brokenDb={prepare(){throw new Error('D1 unavailable');}};
  assert.match((await call('copilot-probe-request-0001',{...env,DB:brokenDb})).content[0].text,/POWERSHELL_REQUEST_LOOKUP_UNAVAILABLE_DO_NOT_RETRY/);
  assert.match((await call('copilot-probe-request-0001',{...env,MEL_PERMISSION_SECONDARY_DEVICE_IDS:id})).content[0].text,/POWERSHELL_OWNER_DEVICE_MISMATCH/);
  const racedDb={
   prepare(sql){
    const statement=DB.prepare(sql);
    if(!sql.startsWith('SELECT p.command_id,c.status,c.plan_json,c.result_json,c.finished_at,d.metadata,d.allowed_apps'))return statement;
    return {bind(...params){
     const bound=statement.bind(...params);
     return {async first(){
      await DB.prepare("UPDATE permission_grants SET status='REVOKED' WHERE grant_id=?").bind(grant.id).run();
      return bound.first();
     }};
    }};
   }
  };
  assert.match((await call('copilot-probe-request-0001',{...env,DB:racedDb})).content[0].text,/POWERSHELL_REQUEST_UNCONFIRMED_DO_NOT_RETRY/);
  await DB.prepare("UPDATE permission_grants SET status='ACTIVE' WHERE grant_id=?").bind(grant.id).run();
  result.outputs[0].stdout='sensitive extra output';
  await DB.prepare('UPDATE computer_commands SET result_json=? WHERE id=?').bind(JSON.stringify(result),probe.command_id).run();
  const sanitized=JSON.parse((await call('copilot-probe-request-0001')).content[0].text);
  assert.equal(sanitized.probe_matched,false);
  assert.equal(JSON.stringify(sanitized).includes('sensitive extra output'),false);
  await DB.prepare("UPDATE permission_grants SET status='REVOKED' WHERE grant_id=?").bind(legacyGrant.id).run();
  assert.match((await call('copilot-probe-request-0001')).content[0].text,/POWERSHELL_REQUEST_UNCONFIRMED_DO_NOT_RETRY/);
  await DB.prepare("UPDATE permission_grants SET status='ACTIVE' WHERE grant_id=?").bind(legacyGrant.id).run();
  await DB.prepare('UPDATE computer_devices SET halted=1 WHERE id=?').bind(id).run();
  assert.match((await call('copilot-probe-request-0001')).content[0].text,/POWERSHELL_REQUEST_UNCONFIRMED_DO_NOT_RETRY/);
  await DB.prepare('UPDATE computer_devices SET halted=0 WHERE id=?').bind(id).run();
  await DB.prepare('UPDATE computer_devices SET metadata=? WHERE id=?').bind(JSON.stringify({...metadata,remote_access_enabled:false}),id).run();
  assert.match((await call('copilot-probe-request-0001')).content[0].text,/COPILOT_PROBE_LOCAL_PERMISSION_REQUIRED/);
  await DB.prepare('UPDATE computer_devices SET metadata=? WHERE id=?').bind(JSON.stringify(metadata),id).run();
  await DB.prepare('UPDATE permission_grants SET expires_at=? WHERE grant_id=?').bind(Date.now()-1,grant.id).run();
  assert.match((await call('copilot-probe-request-0001')).content[0].text,/PERMISSION_GRANT_REQUIRED/);
  await DB.prepare('UPDATE permission_grants SET expires_at=? WHERE grant_id=?').bind(Date.now()+60_000,grant.id).run();
  assert.equal((await maybeHandlePermissionBroker(ownerRequest('/api/permissions/v1/grants/'+grant.id+'/revoke','POST',{}),env)).status,200);
  assert.match((await call('copilot-probe-request-0001')).content[0].text,/PERMISSION_GRANT_REQUIRED/);
  delete globalThis.MEL_DEPLOYED_GIT_SHA;
  assert.deepEqual(await list(env),['mel_companion_status']);
 }finally{
  if(previous===undefined)delete crypto.subtle.timingSafeEqual;else crypto.subtle.timingSafeEqual=previous;
  if(previousSha===undefined)delete globalThis.MEL_DEPLOYED_GIT_SHA;else globalThis.MEL_DEPLOYED_GIT_SHA=previousSha;
  DB.close();
 }
});

test('Copilot probe execution is independently granted and fenced through claim, control and receipt',async()=>{
 const DB=sqliteD1(),{timingSafeEqual}=await import('node:crypto');
 const previous=crypto.subtle.timingSafeEqual,previousSha=globalThis.MEL_DEPLOYED_GIT_SHA;
 crypto.subtle.timingSafeEqual=(a,b)=>timingSafeEqual(Buffer.from(a),Buffer.from(b));
 try{
  const id='pc-copilot-exec-probe',resource='https://meliturgos.adrien-lopezcarreras.workers.dev/mcp';
  const token='melcp_'+'D'.repeat(43),sha='a'.repeat(40),subject='github%3Afixture';
  const credentialId='12345678-1234-4234-8234-123456789abc';
  globalThis.MEL_DEPLOYED_GIT_SHA=sha;
  const digest=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))).toString('hex');
  const record={sha256:digest,audience:resource,scope:'companion:status',credential_id:credentialId,
   expires_at:Math.floor(Date.now()/1000)+120,enabled:true,revoked:false};
  const env={DB,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test',
   COPILOT_MCP_GUARDED_WAIT_ENABLED:'true',COPILOT_MCP_GUARDED_EXEC_ENABLED:'true',
   COMPANION_MCP_POWERSHELL_ENABLED:'true',MCP_OAUTH_VALIDATION_MODE:'service-binding',MCP_RESOURCE_URL:resource,
   MCP_OAUTH_ISSUER:'https://issuer.test',MCP_OAUTH_OWNER_SUB:subject,MCP_OAUTH_POWERSHELL_OWNER_SUB:subject,
   MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID:'adrien',AUTH_SERVER:{validateToken:async()=>null},
   COPILOT_MCP_CREDENTIAL:JSON.stringify(record)};
  const code=(await (await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pair-code','POST',{}),env)).json()).code;
  const pair=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/pair',{method:'POST',
   headers:{'content-type':'application/json'},body:JSON.stringify({pair_code:code,computer_id:id,platform:'windows'})}),env);
  const paired=await pair.json();
  const now=Date.now();
  await DB.prepare('UPDATE computer_devices SET last_seen_at=?,metadata=?,allowed_apps=? WHERE id=?')
   .bind(now,JSON.stringify({remote_access_enabled:true,engine_heartbeat_at:now}),JSON.stringify(['powershell']),id).run();
  const deviceRequest=(path,method='GET',body)=>new Request('https://mel.test'+path,{method,
   headers:{authorization:'Bearer '+paired.token,'x-mel-computer-id':id,...(body?{'content-type':'application/json'}:{})},
   ...(body?{body:JSON.stringify(body)}:{})});
  let grantNo=0;
  const grant=async (scope,target=id)=>{
   const response=await maybeHandlePermissionBroker(new Request('https://mel.test/api/permissions/v1/grants',{
    method:'POST',headers:{authorization:ownerAuth,'content-type':'application/json','idempotency-key':'copilot-exec-grant-'+String(++grantNo).padStart(6,'0')},
    body:JSON.stringify({scope,resource:target,device_id:target,ttl_seconds:scope==='companion:copilot:credential'?86400:3600})}),env);
   assert.equal(response.status,201);
   return (await response.json()).grant.id;
  };
  const revoke=async grantId=>assert.equal((await maybeHandlePermissionBroker(ownerRequest('/api/permissions/v1/grants/'+grantId+'/revoke','POST',{}),env)).status,200);
  const legacy=await grant('companion:powershell');
  const execScope='companion:copilot:exec-probe:'+sha,waitScope='companion:copilot:wait-probe:'+sha;
  const waitGrant=await grant(waitScope);
  const {handleAuthenticatedCompanionMcp}=await import('../src/devices/companion-mcp-integration.js');
  const rpc=async (settings,method,params={},bearer=token)=>handleAuthenticatedCompanionMcp(new Request(resource,{method:'POST',
   headers:{authorization:'Bearer '+bearer,'content-type':'application/json'},
   body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}),settings);
  const submit=async (key,settings=env,overrides={},bearer=token)=>{
   const response=await rpc(settings,'tools/call',{name:'mel_companion_powershell_exec',
    arguments:{computer_id:id,idempotency_key:key,command:'Write-Output MEL_COPILOT_PROBE',require_success_exit:true,...overrides}},bearer);
   const body=await response.json();
   return body.result?.content?.[0]?.text?JSON.parse(body.result.content[0].text):body;
  };
  const wait=async (key,bearer=token)=>{
   const body=await (await rpc(env,'tools/call',{name:'mel_companion_powershell_wait',
    arguments:{computer_id:id,request_key:key}},bearer)).json();
   return JSON.parse(body.result.content[0].text);
  };
  const execArgs={name:'mel_companion_powershell_exec',arguments:{computer_id:id,
   idempotency_key:'copilot-exec-disabled-0001',command:'Write-Output MEL_COPILOT_PROBE',require_success_exit:true}};
  const disabled={...env,COPILOT_MCP_GUARDED_EXEC_ENABLED:'false'};
  assert.equal((await rpc(disabled,'tools/call',execArgs)).status,403);
  assert.equal((await submit('copilot-exec-no-grant-0001')).code,'PERMISSION_GRANT_REQUIRED');
  const execGrant=await grant(execScope);
  assert.equal((await submit('copilot-exec-no-credential-grant-0001')).code,'COPILOT_PROBE_AUTH_REVOKED');
  const wrongCredential=await maybeHandlePermissionBroker(new Request('https://mel.test/api/permissions/v1/grants',{
   method:'POST',headers:{authorization:ownerAuth,'content-type':'application/json','idempotency-key':'copilot-wrong-credential-0001'},
   body:JSON.stringify({scope:'companion:copilot:credential',resource:id,device_id:id,ttl_seconds:3600})}),env);
  assert.equal(wrongCredential.status,403);
  const permanentCredential=await maybeHandlePermissionBroker(new Request('https://mel.test/api/permissions/v1/grants',{
   method:'POST',headers:{authorization:ownerAuth,'content-type':'application/json','idempotency-key':'copilot-permanent-credential-0001'},
   body:JSON.stringify({scope:'companion:copilot:credential',resource:credentialId,device_id:credentialId,until_revoked:true})}),env);
  assert.equal(permanentCredential.status,400);
  assert.equal((await permanentCredential.json()).code,'PERMISSION_TTL_OUT_OF_RANGE');
  const credentialGrant=await grant('companion:copilot:credential',credentialId);
  assert.equal((await submit('copilot-exec-wrong-command-0001',env,{command:'Get-Process'})).code,'COPILOT_PROBE_COMMAND_INVALID');
  assert.equal((await submit('copilot-exec-no-success-0001',env,{require_success_exit:false})).code,'COPILOT_PROBE_COMMAND_INVALID');
  assert.equal((await submit('copilot-exec-long-timeout-0001',env,{timeout_ms:30001})).code,'COPILOT_PROBE_COMMAND_INVALID');
  const noId={...record};delete noId.credential_id;
  const legacyTools=(await (await rpc({...env,COPILOT_MCP_CREDENTIAL:JSON.stringify(noId)},'tools/list')).json()).result.tools.map(tool=>tool.name);
  assert.equal(legacyTools.includes('mel_companion_powershell_exec'),false);
  assert.equal((await rpc({...env,COPILOT_MCP_CREDENTIAL:JSON.stringify(noId)},'tools/call',execArgs)).status,403);
  const first=await submit('copilot-exec-first-0001');
  assert.equal(first.ok,true);
  assert.equal((await submit('copilot-exec-first-0001')).command_id,first.command_id);
  const queuedPlan=JSON.parse((await DB.prepare('SELECT plan_json FROM computer_commands WHERE id=?').bind(first.command_id).first()).plan_json);
  assert.equal(queuedPlan.copilot_probe.grant_id,execGrant);
  assert.equal(queuedPlan.copilot_probe.credential_id,credentialId);
  assert.equal(queuedPlan.copilot_probe.credential_grant_id,credentialGrant);
  await revoke(execGrant);
  const denied=await (await maybeHandleComputerApi(deviceRequest('/api/computer/v1/commands'),env)).json();
  assert.equal(denied.command,null);
  assert.equal(denied.blocked_command.id,first.command_id);
  const newExecGrant=await grant(execScope);
  const second=await submit('copilot-exec-second-0001');
  assert.equal((await (await maybeHandleComputerApi(deviceRequest('/api/computer/v1/commands'),env)).json()).command.id,second.command_id);
  const rotated={...env,COPILOT_MCP_CREDENTIAL:JSON.stringify({...record,credential_id:'87654321-4321-4321-8321-cba987654321'})};
  const state=await (await maybeHandleComputerApi(deviceRequest('/api/computer/v1/control-state?command_id='+second.command_id),rotated)).json();
  assert.equal(state.permitted,false);
  assert.equal(state.code,'COPILOT_PROBE_AUTH_REVOKED');
  const third=await submit('copilot-exec-third-0001');
  assert.equal((await (await maybeHandleComputerApi(deviceRequest('/api/computer/v1/commands'),env)).json()).command.id,third.command_id);
  const output={outputs:[{action:'system.exec',exit_code:0,stdout:'MEL_COPILOT_PROBE\n',stderr:''}]};
  assert.equal((await maybeHandleComputerApi(deviceRequest('/api/computer/v1/result','POST',{
   command_id:third.command_id,ok:true,result:output}),env)).status,200);
  const receipt=await wait('copilot-exec-third-0001');
  assert.equal(receipt.probe_matched,true);
  assert.equal(Object.hasOwn(receipt,'stdout'),false);
  await revoke(newExecGrant);
  assert.equal((await wait('copilot-exec-third-0001')).code,'POWERSHELL_REQUEST_UNCONFIRMED_DO_NOT_RETRY');
  for(const ok of [true,false]){
   const raceGrant=await grant(execScope);
   const command=await submit('copilot-exec-race-'+String(ok)+'-0001');
   assert.equal((await (await maybeHandleComputerApi(deviceRequest('/api/computer/v1/commands'),env)).json()).command.id,command.command_id);
   const originalPrepare=DB.prepare.bind(DB);
   let injected=false;
   DB.prepare=sql=>{
    const statement=originalPrepare(sql);
    if(sql.startsWith('UPDATE computer_commands SET status=?,finished_at=?,result_json=?,error_code=?')){
     const run=statement.run.bind(statement);
     statement.run=async()=>{
      if(!injected){injected=true;await revoke(raceGrant)}
      return run();
     };
    }
    return statement;
   };
   try{
    const response=await maybeHandleComputerApi(deviceRequest('/api/computer/v1/result','POST',{
     command_id:command.command_id,ok,result:{outputs:[{action:'system.exec',stdout:'PRIVATE_LATE_OUTPUT'}]}
    }),env);
    assert.equal(injected,true);
    assert.equal(response.status,409);
    const row=await DB.prepare('SELECT status,result_json FROM computer_commands WHERE id=?').bind(command.command_id).first();
    assert.equal(row.status,'FAILED');
    assert.equal(row.result_json,null);
   }finally{DB.prepare=originalPrepare}
  }
  const controlGrant=await grant(execScope);
  const controlCommand=await submit('copilot-exec-control-race-0001');
  assert.equal((await (await maybeHandleComputerApi(deviceRequest('/api/computer/v1/commands'),env)).json()).command.id,controlCommand.command_id);
  const controlPrepare=DB.prepare.bind(DB);
  let controlInjected=false;
  DB.prepare=sql=>{
   const statement=controlPrepare(sql);
   if(sql.startsWith('SELECT halted,metadata FROM computer_devices WHERE id=? AND EXISTS')){
    const first=statement.first.bind(statement);
    statement.first=async()=>{
     if(!controlInjected){controlInjected=true;await revoke(controlGrant)}
     return first();
    };
   }
   return statement;
  };
  try{
   const control=await (await maybeHandleComputerApi(deviceRequest('/api/computer/v1/control-state?command_id='+controlCommand.command_id),env)).json();
   assert.equal(controlInjected,true);
   assert.equal(control.permitted,false);
  }finally{DB.prepare=controlPrepare}
  const claimGrant=await grant(execScope);
  const raceCommand=await submit('copilot-exec-claim-race-0001');
  const originalPrepare=DB.prepare.bind(DB);
  let claimInjected=false;
  DB.prepare=sql=>{
   const statement=originalPrepare(sql);
   if(sql.startsWith('UPDATE computer_commands SET status=?,claimed_at=? WHERE')){
    const run=statement.run.bind(statement);
    statement.run=async()=>{
     if(!claimInjected){claimInjected=true;await revoke(claimGrant)}
     return run();
    };
   }
   return statement;
  };
  try{
   const claim=await (await maybeHandleComputerApi(deviceRequest('/api/computer/v1/commands'),env)).json();
   assert.equal(claimInjected,true);
   assert.equal(claim.command,null);
   assert.equal(claim.blocked_command.id,raceCommand.command_id);
  }finally{DB.prepare=originalPrepare}
  await grant(execScope);
  const expired=await submit('copilot-exec-expired-credential-0001');
  const expiredEnv={...env,COPILOT_MCP_CREDENTIAL:JSON.stringify({...record,expires_at:Math.floor(Date.now()/1000)-1})};
  const expiredClaim=await (await maybeHandleComputerApi(deviceRequest('/api/computer/v1/commands'),expiredEnv)).json();
  assert.equal(expiredClaim.command,null);
  assert.equal(expiredClaim.blocked_command.id,expired.command_id);
  assert.equal(expiredClaim.blocked_command.code,'COPILOT_PROBE_AUTH_REVOKED');
  const malformed=await submit('copilot-credential-malformed-0001');
  const malformedPlan=JSON.parse((await DB.prepare('SELECT plan_json FROM computer_commands WHERE id=?').bind(malformed.command_id).first()).plan_json);
  delete malformedPlan.copilot_probe.credential_grant_id;
  await DB.prepare('UPDATE computer_commands SET plan_json=? WHERE id=?').bind(JSON.stringify(malformedPlan),malformed.command_id).run();
  const malformedClaim=await (await maybeHandleComputerApi(deviceRequest('/api/computer/v1/commands'),env)).json();
  assert.equal(malformedClaim.command,null);
  assert.equal(malformedClaim.blocked_command.code,'COPILOT_PROBE_AUTH_REVOKED');
  const confirmed=await submit('copilot-credential-confirmed-0001');
  assert.equal((await (await maybeHandleComputerApi(deviceRequest('/api/computer/v1/commands'),env)).json()).command.id,confirmed.command_id);
  assert.equal((await maybeHandleComputerApi(deviceRequest('/api/computer/v1/result','POST',{
   command_id:confirmed.command_id,ok:true,result:output}),env)).status,200);
  assert.equal((await wait('copilot-credential-confirmed-0001')).probe_matched,true);
  const running=await submit('copilot-credential-running-0001');
  assert.equal((await (await maybeHandleComputerApi(deviceRequest('/api/computer/v1/commands'),env)).json()).command.id,running.command_id);
  const pending=await submit('copilot-credential-pending-0001');
  let credentialInjected=false;
  DB.prepare=sql=>{
   const statement=originalPrepare(sql);
   if(sql.startsWith('UPDATE computer_commands SET status=?,finished_at=?,result_json=?,error_code=?')){
    const run=statement.run.bind(statement);
    statement.run=async()=>{
     if(!credentialInjected){credentialInjected=true;await revoke(credentialGrant)}
     return run();
    };
   }
   return statement;
  };
  try{
   const response=await maybeHandleComputerApi(deviceRequest('/api/computer/v1/result','POST',{
    command_id:running.command_id,ok:true,result:{outputs:[{action:'system.exec',stdout:'PRIVATE_LATE_OUTPUT'}]}
   }),env);
   assert.equal(credentialInjected,true);
   assert.equal(response.status,409);
   assert.equal((await DB.prepare('SELECT result_json FROM computer_commands WHERE id=?').bind(running.command_id).first()).result_json,null);
  }finally{DB.prepare=originalPrepare}
  const revokedClaim=await (await maybeHandleComputerApi(deviceRequest('/api/computer/v1/commands'),env)).json();
  assert.equal(revokedClaim.command,null);
  assert.equal(revokedClaim.blocked_command.id,pending.command_id);
  assert.equal(revokedClaim.blocked_command.code,'COPILOT_PROBE_AUTH_REVOKED');
  assert.equal((await submit('copilot-credential-revoked-0001')).code,'COPILOT_PROBE_AUTH_REVOKED');
  assert.equal((await wait('copilot-credential-confirmed-0001')).code,'POWERSHELL_REQUEST_UNCONFIRMED_DO_NOT_RETRY');
  const reenroll=await maybeHandlePermissionBroker(new Request('https://mel.test/api/permissions/v1/grants',{
   method:'POST',headers:{authorization:ownerAuth,'content-type':'application/json','idempotency-key':'copilot-credential-reenroll-0001'},
   body:JSON.stringify({scope:'companion:copilot:credential',resource:credentialId,device_id:credentialId,ttl_seconds:3600})}),env);
  assert.equal(reenroll.status,409);
  assert.equal((await reenroll.json()).code,'COPILOT_CREDENTIAL_ALREADY_ENROLLED');
  env.COPILOT_MCP_D1_CREDENTIALS_ENABLED='true';
  const rotate=async()=>{
   const response=await maybeHandlePermissionBroker(ownerRequest('/api/permissions/v1/copilot-credentials/rotate','POST',{ttl_seconds:86400}),env);
   assert.equal(response.status,201);
   return response.json();
  };
  const dynamic=await rotate();
  assert.equal((await submit('copilot-d1-no-grant-0001',env,{},dynamic.token)).code,'COPILOT_PROBE_AUTH_REVOKED');
  await grant('companion:copilot:credential',dynamic.credential_id);
  const dynamicDone=await submit('copilot-d1-confirmed-0001',env,{},dynamic.token);
  assert.equal(dynamicDone.ok,true);
  assert.equal((await (await maybeHandleComputerApi(deviceRequest('/api/computer/v1/commands'),env)).json()).command.id,dynamicDone.command_id);
  assert.equal((await maybeHandleComputerApi(deviceRequest('/api/computer/v1/result','POST',{
   command_id:dynamicDone.command_id,ok:true,result:output}),env)).status,200);
  assert.equal((await wait('copilot-d1-confirmed-0001',dynamic.token)).probe_matched,true);
  const dynamicRunning=await submit('copilot-d1-running-0001',env,{},dynamic.token);
  assert.equal((await (await maybeHandleComputerApi(deviceRequest('/api/computer/v1/commands'),env)).json()).command.id,dynamicRunning.command_id);
  const dynamicPending=await submit('copilot-d1-pending-0001',env,{},dynamic.token);
  const renewed=await rotate();
  const stateAfterRotation=await (await maybeHandleComputerApi(deviceRequest('/api/computer/v1/control-state?command_id='+dynamicRunning.command_id),env)).json();
  assert.equal(stateAfterRotation.permitted,false);
  assert.equal(stateAfterRotation.code,'COPILOT_PROBE_AUTH_REVOKED');
  const pendingAfterRotation=await (await maybeHandleComputerApi(deviceRequest('/api/computer/v1/commands'),env)).json();
  assert.equal(pendingAfterRotation.command,null);
  assert.equal(pendingAfterRotation.blocked_command.id,dynamicPending.command_id);
  assert.equal(pendingAfterRotation.blocked_command.code,'COPILOT_PROBE_AUTH_REVOKED');
  assert.equal((await rpc(env,'tools/list',{},dynamic.token)).status,401);
  assert.equal((await rpc(env,'tools/list',{},renewed.token)).status,200);
  await grant('companion:copilot:credential',renewed.credential_id);
  const d1Race=await submit('copilot-d1-result-race-0001',env,{},renewed.token);
  assert.equal((await (await maybeHandleComputerApi(deviceRequest('/api/computer/v1/commands'),env)).json()).command.id,d1Race.command_id);
  let d1RaceInjected=false;
  DB.prepare=sql=>{
   const statement=originalPrepare(sql);
   if(sql.startsWith('UPDATE computer_commands SET status=?,finished_at=?,result_json=?,error_code=?')){
    const run=statement.run.bind(statement);
    statement.run=async()=>{
     if(!d1RaceInjected){d1RaceInjected=true;await rotate()}
     return run();
    };
   }
   return statement;
  };
  try{
   const response=await maybeHandleComputerApi(deviceRequest('/api/computer/v1/result','POST',{
    command_id:d1Race.command_id,ok:true,result:{outputs:[{action:'system.exec',stdout:'PRIVATE_LATE_OUTPUT'}]}
   }),env);
   assert.equal(d1RaceInjected,true);
   assert.equal(response.status,409);
   assert.equal((await DB.prepare('SELECT result_json FROM computer_commands WHERE id=?').bind(d1Race.command_id).first()).result_json,null);
  }finally{DB.prepare=originalPrepare}
  assert.ok(legacy&&waitGrant);
 }finally{
  if(previous===undefined)delete crypto.subtle.timingSafeEqual;else crypto.subtle.timingSafeEqual=previous;
  if(previousSha===undefined)delete globalThis.MEL_DEPLOYED_GIT_SHA;else globalThis.MEL_DEPLOYED_GIT_SHA=previousSha;
  DB.close();
 }
});

test('terminal receipt quarantine is explicit, device-bound, immutable and never a success proof',async()=>{
 const DB=sqliteD1();
 try{
  const env={DB,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test'};
  const id='pc-quarantine-fixture';
  const code=(await (await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pair-code','POST',{}),env)).json()).code;
  const pair=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/pair',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({pair_code:code,computer_id:id,platform:'windows'})}),env);
  assert.equal(pair.status,200);
  const {token}=await pair.json();
  const now=Date.now();
  const plan=JSON.stringify({schema:'mel.devices.pc-control.v1',steps:[{action:'system.exec'}]});
  const fixtures=[['revoked','FAILED',now-2000,now-1000,null,'PERMISSION_GRANT_REVOKED'],['completed','SUCCEEDED',now-2000,now-1000,'{"outputs":[]}',null],['unclaimed','FAILED',null,now-1000,null,'COMPUTER_AGENT_TIMEOUT'],['foreign','FAILED',now-2000,now-1000,null,'COMPUTER_AGENT_TIMEOUT']];
  const post=async(commandId,recovery,ok=true)=>maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/result',{method:'POST',headers:{authorization:'Bearer '+token,'x-mel-computer-id':id,'content-type':'application/json'},body:JSON.stringify({command_id:commandId,ok,result:{outputs:[{action:'system.exec',stdout:'PRIVATE_LATE_OUTPUT'}]},...(recovery?{receipt_recovery:recovery}:{})})}),env);
  for(const [command,status,claimed,finished,result,error] of fixtures){
   await DB.prepare('INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at,claimed_at,finished_at,result_json,error_code) VALUES(?,?,?,?,?,?,?,?,?,?)').bind(command,command==='foreign'?'another-pc':id,'session',plan,status,now-3000,claimed,finished,result,error).run();
   assert.equal((await post(command,null)).status,409);
   assert.equal((await post(command,'unknown-recovery')).status,409);
   const response=await post(command,'quarantine-v1');
   const allowed=command==='revoked'||command==='completed';
   assert.equal(response.status,allowed?200:409,command);
   const ack=await response.json();
   if(allowed){
    assert.deepEqual(ack,{ok:true,command_id:command,computer_id:id,disposition:'quarantine_terminal_receipt',executed:null,verified:false});
    assert.deepEqual(await (await post(command,'quarantine-v1')).json(),ack);
   }
   assert.ok(!JSON.stringify(ack).includes('PRIVATE_LATE_OUTPUT'));
   const row=await DB.prepare('SELECT status,claimed_at,finished_at,result_json,error_code FROM computer_commands WHERE id=?').bind(command).first();
   assert.deepEqual({...row},{status,claimed_at:claimed,finished_at:finished,result_json:result,error_code:error},command);
  }
  assert.equal((await post('unknown','quarantine-v1')).status,409);
 }finally{DB.close();}
});

test('historical plan review recognizes only the exact loopback template and never returns authority or prompt',async()=>{
 const {localPcCommand}=await import('../src/models/local-pc-model.js');
 const {classifyHistoricalLocalModelPlan}=await import('../src/devices/computer-companion-api.js');
 const DB=sqliteD1();
 try{
  const env={DB,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test'};
  await DB.prepare("CREATE TABLE computer_commands(id TEXT PRIMARY KEY,device_id TEXT,session_id TEXT,plan_json TEXT,status TEXT,created_at INTEGER,claimed_at INTEGER,finished_at INTEGER,result_json TEXT,error_code TEXT)").run();
  const id='00000000-0000-0000-0000-000000000001',device='review-fixture';
  const at=Date.now()-10000;
  const plan={schema:'mel.devices.pc-control.v1',owner_authorized:true,expires_at:at+210000,
   steps:[{id:'pc-control-1',action:'system.exec',payload:localPcCommand({model:'qwen2.5-coder:7b',messages:[{role:'user',content:'PRIVATE_PROMPT_FIXTURE'}]})}]};
  const row={id,device_id:device,session_id:'local-model-'+id,status:'FAILED',created_at:at,claimed_at:at+1,finished_at:at+10,error_code:'PERMISSION_GRANT_ID_MISSING',plan_json:JSON.stringify(plan)};
  await DB.prepare('INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at,claimed_at,finished_at,error_code) VALUES(?,?,?,?,?,?,?,?,?)')
   .bind(id,device,row.session_id,row.plan_json,row.status,at,at+1,at+10,row.error_code).run();
  assert.equal(classifyHistoricalLocalModelPlan(row),'EXACT_LEGACY_OLLAMA_LOOPBACK_TEMPLATE');
  for(const altered of [
   {...row,session_id:'another-session'},
   {...row,error_code:'OTHER'},
   {...row,plan_json:JSON.stringify({...plan,steps:[...plan.steps,...plan.steps]})},
   {...row,plan_json:JSON.stringify({...plan,steps:[{...plan.steps[0],payload:{...plan.steps[0].payload,command:plan.steps[0].payload.command.replace('127.0.0.1','example.org')}}]})},
   {...row,plan_json:JSON.stringify({...plan,steps:[{...plan.steps[0],payload:{...plan.steps[0].payload,command:plan.steps[0].payload.command+'\nWrite-Output changed'}}]})}
  ])assert.equal(classifyHistoricalLocalModelPlan(altered),'UNRECOGNIZED_HISTORICAL_PLAN');
  const route='/api/computer/v1/status?historical_plan_review=1&computer_id='+device+'&command_id='+id;
  assert.equal((await maybeHandleComputerApi(new Request('https://mel.test'+route),env)).status,403);
  const resp=await maybeHandleComputerApi(ownerRequest(route),env);
  assert.equal(resp.status,200);
  assert.equal(resp.headers.get('cache-control'),'no-store');
  const review=await resp.json();
  assert.equal(review.classification,'EXACT_LEGACY_OLLAMA_LOOPBACK_TEMPLATE');
  assert.match(review.plan_sha256,/^[a-f0-9]{64}$/);
  for(const field of ['native_quiescence_proven','persistent_effects_reviewed','reconciliation_authorized','replay_fence_installed'])assert.equal(review[field],false);
  assert.doesNotMatch(JSON.stringify(review),/PRIVATE_PROMPT_FIXTURE|FromBase64String|qwen2.5|plan_json|stdout|stderr/);
  assert.equal((await maybeHandleComputerApi(ownerRequest(route+'&computer_id=other'),env)).status,400);
  assert.equal((await maybeHandleComputerApi(ownerRequest(route.replace('computer_id='+device,'computer_id=other')),env)).status,404);
  assert.equal((await maybeHandleComputerApi(ownerRequest(route),{...env,MEL_PERMISSION_SECONDARY_DEVICE_IDS:device})).status,403);
  const same=await DB.prepare('SELECT * FROM computer_commands WHERE id=?').bind(id).first();
  assert.equal(same.plan_json,row.plan_json);
  assert.equal(same.status,'FAILED');
  assert.equal(same.finished_at,at+10);
  await DB.prepare("UPDATE computer_commands SET status='RUNNING' WHERE id=?").bind(id).run();
  assert.equal((await maybeHandleComputerApi(ownerRequest(route),env)).status,409);
 }finally{DB.close()}
});

test('historical server replay fence is explicit, immutable, survives row deletion and cannot authorize native recovery',async()=>{
 const {localPcCommand}=await import('../src/models/local-pc-model.js');
 const DB=sqliteD1();
 try{
  const env={DB,MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test'};
  // The independent storage is intentionally outside this SQLite D1 fixture.
  const {CompanionHistoricalFenceRegistry}=await import('../src/devices/companion-historical-fence-registry.js');
  const kv=new Map();
  const registry=new CompanionHistoricalFenceRegistry({storage:{transaction:fn=>fn({get:async k=>kv.get(k),put:async(k,v)=>kv.set(k,v),list:async()=>new Map(kv)})}});
  const epoch='1'.repeat(32);
  const namespace={idFromName:n=>n,get:n=>({fetch:(url,init)=>registry.fetch(new Request(url,init))})};
  env.COMPANION_HISTORICAL_FENCE_REQUIRED='true';
  env.COMPANION_HISTORICAL_FENCE_EPOCH=epoch;
  env.COMPANION_HISTORICAL_FENCE_REGISTRY=namespace;
  await DB.prepare("CREATE TABLE computer_commands(id TEXT PRIMARY KEY,device_id TEXT NOT NULL,session_id TEXT NOT NULL,plan_json TEXT NOT NULL,status TEXT NOT NULL,created_at INTEGER NOT NULL,claimed_at INTEGER,finished_at INTEGER,result_json TEXT,error_code TEXT)").run();
  const id='00000000-0000-0000-0000-0000000000ab',device='fence-fixture',at=Date.now()-10000;
  const raw=JSON.stringify({schema:'mel.devices.pc-control.v1',owner_authorized:true,expires_at:at+210000,steps:[{id:'pc-control-1',action:'system.exec',payload:localPcCommand({messages:[{role:'user',content:'synthetic only'}]})}]});
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(raw))),x=>x.toString(16).padStart(2,'0')).join('');
  const insert=(key=id)=>DB.prepare("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at,claimed_at,finished_at,error_code) VALUES(?,?,?,?,'FAILED',?,?,?,'PERMISSION_GRANT_ID_MISSING')").bind(key,device,'local-model-'+key,raw,at,at+1,at+2).run();
  await insert();
  const route='/api/computer/v1/historical-replay-fence';
  const query=route+'?computer_id='+device+'&command_id='+id;
  const body={schema:'via.companion.historical-server-fence.v1',computer_id:device,command_id:id,plan_sha256:digest,archive_sha256:'a'.repeat(64),archive_length:2566,decision:'NEVER_REPLAY_TERMINAL_COMMAND_ID'};
  const invoke=(data=body,headers={})=>maybeHandleComputerApi(new Request('https://mel.test'+route,{method:'POST',headers:{authorization:ownerAuth,'content-type':'application/json',...headers},body:JSON.stringify(data)}),env);
  assert.equal((await maybeHandleComputerApi(ownerRequest(query),env)).status,503);
  assert.equal((await invoke({...body,decision:'OTHER'})).status,400);
  assert.equal((await invoke(body,{origin:'https://other.example'})).status,403);
  assert.equal((await invoke(body,{authorization:'Bearer invalid'})).status,403);
  assert.equal((await invoke({...body,plan_sha256:'b'.repeat(64)})).status,409);
  assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='computer_historical_replay_fences'").first()).n,0);
  // A correct terminal row is not enough without a provisioned registry.
  assert.equal((await invoke()).status,503);
  assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='computer_historical_replay_fences'").first()).n,0);
  assert.equal((await registry.fetch(new Request('https://registry.internal/provision',{method:'POST',body:JSON.stringify({epoch,decision:'INITIALIZE_NEW_EMPTY_REGISTRY'})}))).status,200);
  const response=await invoke();
  assert.equal(response.status,200);
  const record=await response.json();
  assert.equal(record.server_replay_fence_installed,true);
  for(const key of ['native_quiescence_proven','persistent_effects_reviewed','native_replay_fence_installed','reconciliation_authorized'])assert.equal(record[key],false);
  assert.equal(record.plan_sha256,digest);
  assert.equal((await DB.prepare('SELECT status FROM computer_commands WHERE id=?').bind(id).first()).status,'FAILED');
  assert.equal((await invoke({...body,archive_length:2567})).status,409);
  await assert.rejects(()=>DB.prepare("UPDATE computer_commands SET status='PENDING' WHERE id=?").bind(id).run(),/HISTORICAL_COMMAND_NEVER_REPLAY/);
  await DB.prepare("UPDATE computer_commands SET result_json='null' WHERE id=?").bind(id).run();
  await assert.rejects(()=>DB.prepare("DELETE FROM computer_historical_replay_fences WHERE command_id=?").bind(id).run(),/HISTORICAL_FENCE_IMMUTABLE/);
  await assert.rejects(()=>DB.prepare("UPDATE computer_historical_replay_fences SET archive_length=1 WHERE command_id=?").bind(id).run(),/HISTORICAL_FENCE_IMMUTABLE/);
  await DB.prepare('DELETE FROM computer_commands WHERE id=?').bind(id).run();
  await assert.rejects(()=>insert(),/HISTORICAL_COMMAND_NEVER_REPLAY/);
  await assert.rejects(()=>insert(id.toUpperCase()),/HISTORICAL_COMMAND_NEVER_REPLAY/);
  await insert('00000000-0000-0000-0000-0000000000ac');
  assert.deepEqual(await (await invoke()).json(),record);
  assert.deepEqual(await (await maybeHandleComputerApi(ownerRequest(query),env)).json(),record);
  await DB.prepare('DROP TRIGGER computer_historical_fence_no_requeue').run();
  const missing=await maybeHandleComputerApi(ownerRequest(query),env);
  assert.equal(missing.status,503);
  assert.equal((await missing.json()).code,'HISTORICAL_FENCE_TRIGGER_PROOF_MISSING');
  assert.equal((await invoke()).status,503);
  // Simulate a partial logical restore: the tombstone survived but triggers
  // are absent and a stale queue row was imported. Pair a disposable device,
  // then prove the real claim/control routes independently refuse that ID.
  const pairCode=await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pair-code','POST',{}),env);
  assert.equal(pairCode.status,200);
  const pair=await maybeHandleComputerApi(new Request('https://mel.test/api/computer/v1/pair',{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify({pair_code:(await pairCode.json()).code,computer_id:device,
      name:'Restore fence fixture',platform:'windows',version:'2.3.23',allowed_apps:['powershell']})}),env);
  assert.equal(pair.status,200);
  const token=(await pair.json()).token;
  await DB.prepare('DELETE FROM computer_commands').run();
  await insert();
  await DB.prepare('DROP TRIGGER computer_historical_fence_terminal').run();
  // Even with a benign replacement plan and active device, the identity
  // alone must be denied. No script is executed.
  await DB.prepare("UPDATE computer_commands SET status='PENDING',plan_json=? WHERE id=?")
    .bind(JSON.stringify({schema:'mel.devices.computer-use.v1',steps:[{action:'ui.snapshot'}]}),id).run();
  const request=path=>new Request('https://mel.test'+path,{headers:{authorization:'Bearer '+token,'x-mel-computer-id':device}});
  const denied=await maybeHandleComputerApi(request('/api/computer/v1/commands'),env);
  assert.equal(denied.status,409);
  assert.equal((await denied.json()).code,'HISTORICAL_COMMAND_NEVER_REPLAY');
  assert.equal((await DB.prepare('SELECT status FROM computer_commands WHERE id=?').bind(id).first()).status,'PENDING');
  await DB.prepare("UPDATE computer_commands SET status='RUNNING' WHERE id=?").bind(id).run();
  const control=await maybeHandleComputerApi(request('/api/computer/v1/control-state?command_id='+id),env);
  assert.equal(control.status,200);
  assert.equal((await control.json()).code,'HISTORICAL_COMMAND_NEVER_REPLAY');
  // Simulate rollback before the D1 fence existed. The independent registry
  // is not part of this restore. The same historical ID still cannot execute.
  await DB.prepare('DROP TABLE computer_historical_replay_fences').run();
  await DB.prepare("UPDATE computer_commands SET status='PENDING' WHERE id=?").bind(id).run();
  const rolled=await maybeHandleComputerApi(request('/api/computer/v1/commands'),env);
  assert.equal(rolled.status,409);
  assert.equal((await rolled.json()).code,'HISTORICAL_COMMAND_NEVER_REPLAY');
  await DB.prepare("UPDATE computer_commands SET status='RUNNING' WHERE id=?").bind(id).run();
  assert.equal((await (await maybeHandleComputerApi(request('/api/computer/v1/control-state?command_id='+id),env)).json()).code,'HISTORICAL_COMMAND_NEVER_REPLAY');
  delete env.COMPANION_HISTORICAL_FENCE_REGISTRY;
  const offline=await maybeHandleComputerApi(request('/api/computer/v1/control-state?command_id='+id),env);
  assert.equal((await offline.json()).code,'HISTORICAL_REGISTRY_UNAVAILABLE');
 }finally{DB.close()}
});

 test('historical registry bootstrap is primary owner, pinned, preview-only, explicit and never authorizes recovery',async()=>{
 const {CompanionHistoricalFenceRegistry}=await import('../src/devices/companion-historical-fence-registry.js');
 const kv=new Map();
 let writes=0;
 const registry=new CompanionHistoricalFenceRegistry({storage:{transaction:fn=>fn({get:async k=>kv.get(k),put:async(k,v)=>{writes++;kv.set(k,v)},list:async()=>new Map(kv)})}});
 const objectId='a'.repeat(64),epoch='b'.repeat(32);
 const ns={idFromName:()=>({toString:()=>objectId}),get:()=>({fetch:(url,init)=>registry.fetch(new Request(url,init))})};
 const env={MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test',MEL_RUNTIME_ENV:'preview',MEL_PREVIEW_ISOLATED:'true',COMPANION_HISTORICAL_FENCE_BOOTSTRAP:ns};
 const route='/api/computer/v1/historical-registry-bootstrap';
 const body={schema:'via.companion.historical-bootstrap.v1',decision:'INITIALIZE_NEW_EMPTY_REGISTRY',object_id:objectId,epoch};
 const post=(b=body,e=env)=>maybeHandleComputerApi(ownerRequest(route,'POST',b),e);
 assert.equal((await maybeHandleComputerApi(new Request('https://mel.test'+route),env)).status,403);
 assert.equal((await post()).status,409);
 const before=await (await maybeHandleComputerApi(ownerRequest(route),env)).json();
 assert.equal(before.identity_pinned,false);assert.equal(before.anchor_verified,false);assert.equal(writes,0);
 const pinned={...env,COMPANION_HISTORICAL_FENCE_BOOTSTRAP_ALLOWED:'true',COMPANION_HISTORICAL_FENCE_BOOTSTRAP_OBJECT_ID:objectId,COMPANION_HISTORICAL_FENCE_BOOTSTRAP_EPOCH:epoch};
 assert.equal((await post(body,{...pinned,MEL_RUNTIME_ENV:'production'})).status,409);
 assert.equal((await post(body,{...pinned,COMPANION_HISTORICAL_FENCE_REQUIRED:'true'})).status,409);
 assert.equal((await post(body,{...pinned,COMPANION_HISTORICAL_FENCE_BOOTSTRAP_OBJECT_ID:'c'.repeat(64)})).status,409);
 assert.equal((await post({...body,epoch:'c'.repeat(32)},pinned)).status,400);
 assert.equal((await maybeHandleComputerApi(new Request('https://mel.test'+route,{method:'POST',headers:{authorization:ownerAuth,origin:'https://other.example','content-type':'application/json'},body:JSON.stringify(body)}),pinned)).status,403);
 assert.equal(writes,0);
 const response=await post(body,pinned);assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{ok:true,schema:body.schema,anchor_verified:true,runtime_enabled:false,reconciliation_authorized:false});
 assert.equal(writes,1);
 assert.equal((await post(body,pinned)).status,200);assert.equal(writes,1);
 const observed=await maybeHandleComputerApi(ownerRequest(route),pinned);
 assert.equal(observed.headers.get('cache-control'),'no-store');
 assert.equal((await observed.json()).anchor_verified,true);
 const exactEpoch=await maybeHandleComputerApi(ownerRequest(route+'?expected_epoch='+epoch),pinned);
 assert.equal(exactEpoch.status,200);assert.equal((await exactEpoch.json()).anchor_verified,true);
 for(const suffix of ['?expected_epoch='+ 'c'.repeat(32),'?expected_epoch='+epoch+'&expected_epoch='+epoch]){
  const rejected=await maybeHandleComputerApi(ownerRequest(route+suffix),pinned);
  assert.equal(rejected.status,409);assert.equal((await rejected.json()).code,'HISTORICAL_BOOTSTRAP_EPOCH_MISMATCH');
 }
 assert.equal((await maybeHandleComputerApi(ownerRequest(route+'?expected_epoch='+epoch),env)).status,409);
 assert.equal(writes,1);
});

test('production historical anchor proof is read-only, exact and never grants reconciliation',async()=>{
 const {CompanionHistoricalFenceRegistry}=await import('../src/devices/companion-historical-fence-registry.js');
 const kv=new Map();
 let writes=0,reads=0;
 const registry=new CompanionHistoricalFenceRegistry({storage:{transaction:fn=>fn({get:async k=>{reads++;return kv.get(k)},put:async(k,v)=>{writes++;kv.set(k,v)},list:async()=>new Map(kv)})}});
 const objectId='a'.repeat(64),epoch='b'.repeat(32);
 const ns={idFromName:()=>({toString:()=>objectId}),get:()=>({fetch:(url,init)=>registry.fetch(new Request(url,init))})};
 const env={MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'test',COMPANION_HISTORICAL_FENCE_REGISTRY:ns,COMPANION_HISTORICAL_FENCE_REQUIRED:'true',COMPANION_HISTORICAL_FENCE_EPOCH:epoch};
 const path='/api/computer/v1/historical-registry-active-proof', route=path+'?expected_object_id='+objectId+'&expected_epoch='+epoch;
 const get=(p=route,e=env)=>maybeHandleComputerApi(ownerRequest(p),e);
 assert.equal((await maybeHandleComputerApi(new Request('https://mel.test'+route),env)).status,403);
 assert.equal((await maybeHandleComputerApi(ownerRequest(route,'POST',{}),env)).status,405);
 for(const e of [{...env,MEL_RUNTIME_ENV:'preview'},{...env,MEL_PREVIEW_ISOLATED:'true'},{...env,COMPANION_HISTORICAL_FENCE_REQUIRED:'false'},{...env,COMPANION_HISTORICAL_FENCE_BOOTSTRAP:ns},{...env,COMPANION_HISTORICAL_FENCE_BOOTSTRAP_ALLOWED:'false'}])
   assert.equal((await get(route,e)).status,409);
 for(const p of [path,route+'&expected_epoch='+epoch,route+'&unknown=1'])
   assert.equal((await get(p)).status,400);
 assert.equal((await get(route.replace(objectId,'c'.repeat(64)))).status,409);
 assert.equal((await get(route.replace(epoch,'c'.repeat(32)))).status,409);
 assert.equal(reads,0);assert.equal(writes,0);
 assert.equal((await get()).status,503);assert.equal(writes,0);
 // Only a separate explicitly provisioned anchor can satisfy the proof.
 const provision=await registry.fetch(new Request('https://historical-fence.internal/provision',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({epoch,decision:'INITIALIZE_NEW_EMPTY_REGISTRY'})}));
 assert.equal(provision.status,200);assert.equal(writes,1);
 const result=await get();
 assert.equal(result.status,200);assert.equal(result.headers.get('cache-control'),'no-store');
 assert.deepEqual(await result.json(),{ok:true,schema:'via.companion.historical-active-proof.v1',object_id:objectId,epoch,anchor_verified:true,runtime_binding_required:true,read_only:true,server_replay_fence_installed:false,native_quiescence_proven:false,native_replay_fence_installed:false,persistent_effects_reviewed:false,reconciliation_authorized:false});
 assert.equal(writes,1);
 kv.clear();
 assert.equal((await get()).status,503);assert.equal(writes,1);
});
