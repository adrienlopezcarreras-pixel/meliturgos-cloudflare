import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const workflowUrl=new URL('../.github/workflows/live-connections-production-proof.yml',import.meta.url);

// Git on Windows may check out YAML with CRLF. Normalize only line endings,
// preserving the actual shell gate and all certification assertions.
const readWorkflow=async()=> (await readFile(workflowUrl,'utf8')).replace(/\r\n/g,'\n');
function proofBash(){
  if(process.env.MEL_TEST_BASH)return process.env.MEL_TEST_BASH;
  if(process.platform==='win32'){
    const roots=[process.env.ProgramFiles,process.env['ProgramFiles(x86)'],
      process.env.LOCALAPPDATA&&join(process.env.LOCALAPPDATA,'Programs')];
    const installed=roots.filter(Boolean).map(root=>join(root,'Git','bin','bash.exe')).find(existsSync);
    if(installed)return installed;
  }
  return 'bash';
}


test('live connection proof requires a live Pipedream Google Calendar fallback without masking Tasks',async()=>{
  const source=await readWorkflow();
  assert.match(source,/GOOGLE_CALENDAR_OK=0/);
  assert.match(source,/has_pd_app google_calendar/);
  assert.match(source,/google_calendar: \{"ok":true,"provider":"pipedream","app":"google_calendar","linked_account":true,"live_read_action":true\}/);
  assert.match(source,/GOOGLE_TASKS_OK=0/);
  assert.match(source,/has_pd_app google_tasks/);
  assert.match(source,/if \[ "\$\{GOOGLE_TASKS_OK\}" != "1" \]; then FAILURES=\$\(\(FAILURES\+1\)\); fi/);
});

test('live connection proof logs only sanitized actionable connector diagnostics',async()=>{
  const source=await readWorkflow();
  assert.match(source,/upstream_status:Number\(d\?\.upstream_status\|\|0\)\|\|null/);
  assert.match(source,/action_required:d\?\.action_required\|\|null/);
});

test('live connection proof separates immutable proof auth readiness from connector health',async()=>{
  const source=await readWorkflow();
  assert.match(source,/connections-self-check\.json/);
  assert.match(source,/GOOGLE_GMAIL_OK=0/);
  assert.match(source,/if probe google_gmail/);
  assert.match(source,/gmail:process\.env\.GOOGLE_GMAIL_OK==='1'/);
  assert.doesNotMatch(source,/test "\$\{READY\}" = "1"[\s\S]{0,400}probe google_gmail/);
});

test('live connection proof persists precise partial evidence even when a connector remains unavailable',async()=>{
  const source=await readWorkflow();
  assert.match(source,/complete:Number\(process\.env\.FAILURES\|\|0\)===0/);
  assert.match(source,/failure_count:Number\(process\.env\.FAILURES\|\|0\)/);
  assert.match(source,/gmail:process\.env\.GOOGLE_GMAIL_OK==='1'/);
  assert.match(source,/calendar:process\.env\.GOOGLE_CALENDAR_OK==='1'/);
  assert.match(source,/outlook:process\.env\.MICROSOFT_MAIL_OK==='1'/);
  assert.match(source,/onedrive:process\.env\.MICROSOFT_ONEDRIVE_OK==='1'/);
  assert.match(source,/tasks:process\.env\.GOOGLE_TASKS_OK==='1'/);
  assert.match(source,/GOOGLE_DRIVE_OK=0/);
  assert.match(source,/connector_id":"google-drive"/);
  assert.match(source,/drive:process\.env\.GOOGLE_DRIVE_OK==='1'/);
  assert.match(source,/yahoo_or_ymail:process\.env\.YAHOO_OK==='1'/);
  assert.match(source,/- name: Upload sanitized live proof\n\s+if: always\(\)/);
  assert.match(source,/secret_values_exposed:false/);
});


test('live connection proof bounds proof authorization propagation and OAuth gateway retries',async()=>{
  const source=await readWorkflow();
  assert.match(source,/for attempt in \$\(seq 1 12\); do[\s\S]*pipedream\/accounts/);
  assert.match(source,/PD_ERROR_CODE=.*AUTH_REQUIRED|PD_ERROR_CODE=.*UNKNOWN/);
  assert.match(source,/\[ "\$\{PD_ACCOUNTS_CODE\}" = "401" \].*\[ "\$\{PD_ERROR_CODE\}" = "AUTH_REQUIRED" \]/);
  assert.match(source,/sleep 2[\s\S]*continue/);
});


test('live connection proof uses exact-SHA immutable proof auth and never mutates Worker secrets',async()=>{
  const source=await readWorkflow();
  assert.match(source,/MEL_BACKUP_ENCRYPTION_KEY_B64/);
  assert.match(source,/MEL_PARALLEL_PROOF_V1:/);
  assert.match(source,/x-mel-parallel-proof/);
  assert.doesNotMatch(source,/MEL_LAUNCH_BOOTSTRAP_TOKEN/);
  assert.doesNotMatch(source,/wrangler secret put/);
  assert.doesNotMatch(source,/wrangler secret delete/);
  assert.match(source,/mutation_scope:'read_only_parallel_proof_auth'/);
});

test('Yahoo/Ymail production proof does not certify mere IMAP account presence',async()=>{
  const source=await readWorkflow();
  assert.doesNotMatch(source,/probe yahoo_imap \/api\/gen2\/connections\/yahoo-imap\/test/);
  assert.match(source,/has_pd_app imap/);
  assert.match(source,/direct_imap_probe\":false/);
});


test('Google Tasks Pipedream fallback uses the documented proxy host',async()=>{
  const source=await readFile(new URL('../src/api/connection-settings-api.js',import.meta.url),'utf8');
  assert.match(source,/https:\/\/www\.googleapis\.com\/tasks\/v1\/users\/@me\/lists\?maxResults=1/);
});




test('live connection proof reports sanitized Pipedream environment and upstream diagnostics', async()=>{
  const source=await readWorkflow();
  assert.match(source,/connections\/pipedream\/status/);
  assert.match(source,/pipedream_status:/);
  assert.match(source,/client_id_present/);
  assert.match(source,/client_secret_present/);
  assert.match(source,/account_status_degraded/);
  assert.match(source,/reconnect_required/);
  assert.match(source,/upstream_code/);
  assert.match(source,/upstream_message/);
  assert.match(source,/action_required/);
  assert.doesNotMatch(source,/client_secret[^_]/);
});

test('paid SharePoint and Vercel are excluded from zero-cost production probes', async()=>{
  const source=await readWorkflow();
  assert.doesNotMatch(source,/\/api\/gen2\/connections\/vercel\/test/);
  assert.doesNotMatch(source,/microsoft-sharepoint|sharepoint_sites_read/);
  assert.doesNotMatch(source,/VERCEL_OK|MICROSOFT_SHAREPOINT_OK/);
  assert.ok(source.includes("excluded_by_owner_zero_cost_policy: ['microsoft_sharepoint','vercel']"));
});


test('Pipedream gateway retry remains bounded and preserves strict connector evidence',async()=>{
  const source=await readWorkflow();
  assert.ok(source.includes('PD_GATEWAY_RETRIES=0'));
  assert.ok(source.includes('[ "${PD_ACCOUNTS_CODE}" = "502" ] && [ "${PD_GATEWAY_RETRIES}" -lt 2 ] && [ "${attempt}" -lt 12 ]'));
  const rule=source.split('case "${PD_ERROR_CODE}:${PD_UPSTREAM_STATUS}" in')[1].split(')')[0].trim().split('|');
  assert.deepEqual(rule.sort(),['PIPEDREAM_AUTH_FAILED','PIPEDREAM_AUTH_FAILED_INVALID_RESPONSE'].flatMap(code=>[502,503,504].map(status=>code+':'+status)).sort());
  assert.ok(source.includes('if [ "${PD_GATEWAY_RETRIES}" = "1" ]; then sleep 5; else sleep 15; fi'));
  assert.ok(source.includes('failure_count:Number(process.env.FAILURES||0)'));
  assert.ok(source.includes('test "${FAILURES}" = "0"') || source.includes('exit 1') || source.includes('test "${FAILURES}" -eq 0'));
});


test('native core proof never calls the Pipedream inventory or catalogue and retains strict default',async()=>{
  const source=await readWorkflow();
  assert.match(source,/native_core_only:[\s\S]*?default: false/);
  const block=source.split('if [ "${NATIVE_CORE_ONLY}" = "false" ]; then')[1].split('else\n            echo \'::notice title=Native core publication')[0];
  assert.ok(block.includes('/connections/pipedream/accounts'));
  assert.ok(block.includes('/connections/pipedream/test'));
  assert.ok(source.includes('PIPEDREAM_OK=0'));
  assert.ok(source.includes("full_certification_eligible:process.env.NATIVE_CORE_ONLY!=='true'&&Number(process.env.FAILURES)===0"));
  assert.ok(source.includes('optional_degraded:Number(process.env.FAILURES)>Number(process.env.REQUIRED_FAILURES)'));
});

test('actual shell exit gate accepts optional degradation only in native core mode',async()=>{
  const source=await readWorkflow();
  const gate=source.split('# Required Google checks and exact-SHA authentication remain hard gates.')[1].split('      - name: Upload sanitized live proof')[0];
  const count=source.split('          REQUIRED_FAILURES=$((4-GOOGLE_GMAIL_OK-GOOGLE_CALENDAR_OK-GOOGLE_TASKS_OK-GOOGLE_DRIVE_OK))')[0];
  assert.ok(count.length<source.length);
  for(const [core,gmail,calendar,tasks,drive,failures,expected] of [
    ['true',1,1,1,1,3,0],['false',1,1,1,1,3,1],
    ['true',0,1,1,1,1,1],['true',1,0,1,1,1,1],
    ['true',1,1,0,1,1,1],['true',1,1,1,0,1,1],
    ['false',1,1,1,1,0,0],['true',1,1,1,1,0,0],
  ]){
    const env={...process.env,NATIVE_CORE_ONLY:core,GOOGLE_GMAIL_OK:String(gmail),GOOGLE_CALENDAR_OK:String(calendar),GOOGLE_TASKS_OK:String(tasks),GOOGLE_DRIVE_OK:String(drive),FAILURES:String(failures)};
    const result=spawnSync(proofBash(),['-euc','REQUIRED_FAILURES=$((4-GOOGLE_GMAIL_OK-GOOGLE_CALENDAR_OK-GOOGLE_TASKS_OK-GOOGLE_DRIVE_OK))\n'+gate],{env,encoding:'utf8'});
    assert.ifError(result.error);
    assert.equal(result.status,expected,JSON.stringify({core,gmail,calendar,tasks,drive,failures,stderr:result.stderr}));
    if(core==='true'&&failures===3)assert.match(result.stdout,/full certification NOT granted/);
  }
});

test('native live proof rejects wrong provider, connector and non-live success',async()=>{
  const source=await readWorkflow();
  const line=source.split('\n').find(row=>row.includes('NATIVE_LIVE_PROBE_IDENTITY_MISMATCH'));
  assert.ok(line);
  const script=line.split("node -e '")[1].split("' \"${out}\"")[0];
  const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const dir=mkdtempSync(join(tmpdir(),'mel-live-proof-'));
  const file=join(dir,'probe.json');
  try{
    for(const [name,provider,connector] of [
      ['google_gmail','google','gmail'],['google_calendar','google','google-calendar'],
      ['google_tasks','google','google-tasks'],['google_drive','google','google-drive'],
      ['microsoft_mail','microsoft','microsoft-mail'],['microsoft_onedrive','microsoft','microsoft-onedrive'],
      ['yahoo_oauth','yahoo','yahoo-mail']
    ]){
      const valid={ok:true,provider,connector_id:connector,live_probe:true};
      for(const [response,status] of [[valid,0],[{...valid,provider:'wrong'},3],
        [{...valid,connector_id:'wrong'},3],[{...valid,live_probe:false},3],[{ok:true},3],
        [{...valid,ok:false},2]]){
        writeFileSync(file,JSON.stringify(response));
        const result=spawnSync(process.execPath,['-e',script,file,name],{encoding:'utf8'});
        assert.ifError(result.error);
        assert.equal(result.status,status,JSON.stringify({name,response,stderr:result.stderr}));
      }
    }
  }finally{rmSync(dir,{recursive:true,force:true})}
});


test('candidate pull requests run contract tests without production proof',async()=>{
  const source=await readWorkflow();
  assert.match(source,/pull_request:\s*\n\s*branches: \[main, 'review\/candidate-hold'\]/);
  assert.match(source,/\n  contract:\s*\n\s*if: github\.event_name == 'pull_request'/);
  assert.match(source,/\n  production-proof:\s*\n\s*if: github\.event_name != 'pull_request'/);
});


test('artifact keeps linked fallback separate from actual native OAuth proof',async()=>{
  const source=await readWorkflow();
  const names=[['GOOGLE_GMAIL','google_gmail'],['GOOGLE_CALENDAR','google_calendar'],['GOOGLE_TASKS','google_tasks'],['GOOGLE_DRIVE','google_drive'],['MICROSOFT_MAIL','microsoft_mail'],['MICROSOFT_ONEDRIVE','microsoft_onedrive'],['YAHOO','yahoo_oauth']];
  for(const [v,name] of names){
    assert.ok(source.includes(v+'_NATIVE=0'));
    const block=source.split('if probe '+name+' ')[1].split('fi')[0];
    assert.match(block,new RegExp('then\\s+'+v+'_OK=1\\s+'+v+'_NATIVE=1'));
    assert.equal(source.split(v+'_NATIVE=1').length,2);
  }
  const script=source.split("node - <<'NODE'\n").find(part=>part.includes("schema:'mel.live-connections-production-proof/v1'"));
  // Extract the actual artifact generator, not a duplicate implementation.
  const code=script.split('\n          NODE')[0];
  const {mkdtempSync,rmSync,readFileSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const dir=mkdtempSync(join(tmpdir(),'mel-native-artifact-'));
  try{
    for(const missing of [null,...names.map(([v])=>v)]){
      const env={...process.env,FAILURES:'0',REQUIRED_FAILURES:'0',NATIVE_CORE_ONLY:'false'};
      for(const [v] of names){env[v+'_OK']='1';env[v+'_NATIVE']=v===missing?'0':'1';}
      const result=spawnSync(process.execPath,['-e',code],{cwd:dir,env,encoding:'utf8'});
      assert.ifError(result.error);assert.equal(result.status,0,result.stderr);
      const proof=JSON.parse(readFileSync(join(dir,'live-connections-proof.json'),'utf8'));
      assert.equal(proof.native_oauth_complete,missing===null);
      for(const [v,name] of names)assert.equal(proof.native_oauth[name],v!==missing);
      assert.equal(proof.complete,true);
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});


test('Pipedream production fallback requires live provider evidence and not account presence',async()=>{
  const source=await readWorkflow();
  const line=source.split('\n').find(row=>row.includes('PIPEDREAM_LIVE_READ_UNPROVEN'));
  assert.ok(line);
  const script=line.split("node -e '")[1].split("' \"\${out}\"")[0];
  const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const dir=mkdtempSync(join(tmpdir(),'mel-pd-live-proof-'));
  const file=join(dir,'probe.json');
  try{
    for(const [name,app] of [['google_calendar_pipedream_read','google_calendar'],['microsoft_mail_pipedream_read','microsoft_outlook'],['microsoft_onedrive_pipedream_read','microsoft_onedrive']]){
      const valid={ok:true,provider:'pipedream',app,live_probe:true,live_proxy:true,read_only:true,private_content_returned:false};
      for(const [response,status] of [[valid,0],[{ok:true,provider:'pipedream',app},3],[{...valid,app:'wrong'},3],[{...valid,live_probe:false},3],[{...valid,private_content_returned:true},3]]){
        writeFileSync(file,JSON.stringify(response));
        const result=spawnSync(process.execPath,['-e',script,file,name],{encoding:'utf8'});
        assert.ifError(result.error);
        assert.equal(result.status,status,JSON.stringify({name,response,stderr:result.stderr}));
      }
    }
    const yahoo=source.split('has_pd_app imap; then')[1].split('fi')[0];
    assert.doesNotMatch(yahoo,/YAHOO_OK=1/);
    assert.match(yahoo,/PIPEDREAM_IMAP_LIVE_READ_UNPROVEN/);
  }finally{rmSync(dir,{recursive:true,force:true});}
});


test('Pipedream Tasks workflow requires mutually exclusive proven read transports',async()=>{
  const source=await readWorkflow();
  const line=source.split('\n').find(row=>row.includes('PIPEDREAM_TASKS_LIVE_READ_UNPROVEN'));
  assert.ok(line);
  const script=line.split("node -e '")[1].split("' \"\${out}\"")[0];
  const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const dir=mkdtempSync(join(tmpdir(),'mel-pd-tasks-proof-'));
  const file=join(dir,'probe.json');
  try{
    const base={ok:true,provider:'pipedream',app:'google_tasks',account_connected:true,read_only:true,private_content_returned:false};
    for(const [response,status] of [[base,3],
      [{...base,transport:'action',live_action:true,live_proxy:false},0],
      [{...base,transport:'proxy',live_action:false,live_proxy:true},0],
      [{...base,transport:'proxy',live_action:true,live_proxy:true},3],
      [{...base,transport:'action',live_action:true,live_proxy:false,app:'wrong'},3]]){
      writeFileSync(file,JSON.stringify(response));
      const result=spawnSync(process.execPath,['-e',script,file,'google_tasks_pipedream_read'],{encoding:'utf8'});
      assert.ifError(result.error);
      assert.equal(result.status,status,result.stderr);
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
