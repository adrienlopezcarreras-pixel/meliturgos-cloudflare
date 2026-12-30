// Fixed offline prequalification only. Never starts a Worker, preview,
// Companion, browser, model, or deploy command.
import { readFileSync, readlinkSync, existsSync, statSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const files = [
  'scripts/run-mel-core-offline-preflight.mjs',
  'scripts/check-mel-core-isolation.mjs',
  'wrangler.jsonc',
  'src/evolution/turn-intent.js',
  'src/api/plain-text.js',
  'src/api/negative-feedback-recovery.js',
  'tests/mel-core-isolation-preflight.test.mjs',
  'tests/mel-core-offline-routing.test.mjs',
  'src/capabilities/chatgpt-consultation.js',
  'tests/chatgpt-consultation.test.mjs',
  'tests/helpers/sqlite-d1.mjs',
];
const deny = code => { throw Object.assign(new Error(code), { code }); };
const base = { preview_authorized:false, physical_qualification:false, release_allowed:false };
const offlineReport = (status, evidence = {}) => ({ status, ...base, ...evidence });

function inside(parentNamespace) {
  const net = readlinkSync('/proc/self/ns/net');
  if (process.execPath !== '/node' || !/^net:\[\d+\]$/.test(parentNamespace || '') ||
      net === parentNamespace || !/^net:\[\d+\]$/.test(net)) deny('NETWORK_NAMESPACE_NOT_ISOLATED');
  const devices = readFileSync('/proc/net/dev','utf8').split('\n').slice(2)
    .map(line=>line.split(':')[0].trim()).filter(Boolean);
  const routes = readFileSync('/proc/net/route','utf8').trim().split('\n').filter(Boolean)
    .filter(line=>!line.startsWith('Iface'));
  const ipv6 = readFileSync('/proc/net/ipv6_route','utf8').trim().split('\n').filter(Boolean);
  // A fresh kernel namespace has only loopback; reject any IPv4 route or
  // IPv6 route over a different interface, even if a caller claims isolation.
  if (devices.length !== 1 || devices[0] !== 'lo' || routes.length ||
      ipv6.some(line=>line.trim().split(/\s+/).at(-1)!=='lo')) deny('NETWORK_ROUTE_PRESENT');
  if (!/^CapEff:\s+0+$/m.test(readFileSync('/proc/self/status','utf8')))
    deny('CAPABILITIES_NOT_DROPPED');
  if (process.env.HOME !== '/tmp' || Object.keys(process.env).some(k=>!['HOME','PWD'].includes(k))
      || ['/home','/root','/etc','/run','/repo/.git','/repo/.env'].some(existsSync))
    deny('AMBIENT_HOST_STATE_PRESENT');
  const mountInfo = readFileSync('/proc/self/mountinfo','utf8').split('\n');
  for (const file of files) {
    if (!mountInfo.some(line=>{const fields=line.split(' ');return fields[4]==='/repo/'+file&&fields[5].split(',').includes('ro');}))
      deny('SOURCE_NOT_READ_ONLY');
  }
  const tests=[
    '/repo/tests/mel-core-isolation-preflight.test.mjs',
    '/repo/tests/mel-core-offline-routing.test.mjs',
    '/repo/tests/chatgpt-consultation.test.mjs',
  ];
  const r=spawnSync('/node',['--test','--test-reporter=tap',...tests],{
    cwd:'/repo',env:{HOME:'/tmp'},encoding:'utf8',timeout:15000,maxBuffer:256*1024,
  });
  const count=Number(r.stdout?.match(/^# tests (\d+)$/m)?.[1]);
  const passed=Number(r.stdout?.match(/^# pass (\d+)$/m)?.[1]);
  const failed=Number(r.stdout?.match(/^# fail (\d+)$/m)?.[1]);
  const skipped=Number(r.stdout?.match(/^# skipped (\d+)$/m)?.[1]);
  const cancelled=Number(r.stdout?.match(/^# cancelled (\d+)$/m)?.[1]);
  const todo=Number(r.stdout?.match(/^# todo (\d+)$/m)?.[1]);
  if(r.error||r.status!==0||!Number.isSafeInteger(count)||count<20||passed!==count||failed!==0||skipped!==0||cancelled!==0||todo!==0)
    deny('OFFLINE_TESTS_NOT_COMPLETE');
  return offlineReport('OFFLINE_PREFLIGHT_PASSED',{
    tests:count,passed,network_interfaces:devices,ipv4_routes:routes.length,
    suites:['isolation-preflight','offline-routing','chatgpt-consultation-sqlite'],
    consultation_scope:'DISPOSABLE_IN_MEMORY_SQLITE_FIXTURES_ONLY',
    capabilities_dropped:true,source_read_only:true,ambient_env_cleared:true,
    files:files.map(path=>({path,sha256:createHash('sha256').update(readFileSync('/repo/'+path)).digest('hex')})),
  });
}

function launch(){
  if(process.platform!=='linux'||!existsSync('/usr/bin/unshare')||!existsSync('/usr/bin/bwrap'))
    deny('OS_ISOLATION_UNAVAILABLE');
  const root=realpathSync(fileURLToPath(new URL('../',import.meta.url)));
  const parentNamespace=readlinkSync('/proc/self/ns/net');
  const args=['--user','--map-root-user','--net','--','/usr/bin/bwrap',
    '--unshare-user','--unshare-pid','--unshare-ipc','--unshare-uts',
    '--die-with-parent','--new-session','--cap-drop','ALL',
    '--ro-bind','/lib','/lib','--ro-bind','/lib64','/lib64',
    '--ro-bind',realpathSync(process.execPath),'/node',
    '--proc','/proc','--dev','/dev','--tmpfs','/tmp','--dir','/repo'];
  for(const file of files){
    const source=join(root,file);
    // No symlink traversal to unrelated host files; mount only fixed files.
    if(realpathSync(source)!==source||!statSync(source).isFile())deny('SOURCE_FILE_INVALID');
    args.push('--ro-bind',source,'/repo/'+file);
  }
  const fingerprintInputs=()=>files.map(path=>({path,sha256:createHash('sha256').update(readFileSync(join(root,path))).digest('hex')}));
  const expectedFiles=fingerprintInputs();
  args.push('--clearenv','--setenv','HOME','/tmp','--chdir','/tmp',
    '/node','/repo/scripts/run-mel-core-offline-preflight.mjs','--inside',parentNamespace);
  const r=spawnSync('/usr/bin/unshare',args,{env:{},encoding:'utf8',timeout:25000,maxBuffer:256*1024});
  if(r.error||r.status!==0)deny('OFFLINE_SANDBOX_NOT_PROVEN');
  const proof=JSON.parse(r.stdout);
  // Bind the receipt to the fixed inputs as observed independently by the parent.
  // A positive child exit alone or a fabricated/partial report is insufficient.
  if(JSON.stringify(fingerprintInputs())!==JSON.stringify(expectedFiles))deny('SOURCE_CHANGED_DURING_TESTS');
  if(proof.status!=='OFFLINE_PREFLIGHT_PASSED'||proof.preview_authorized!==false||
      proof.physical_qualification!==false||proof.release_allowed!==false||
      !Number.isSafeInteger(proof.tests)||proof.tests<20||proof.passed!==proof.tests||
      JSON.stringify(proof.network_interfaces)!=='["lo"]'||proof.ipv4_routes!==0||
      proof.capabilities_dropped!==true||proof.source_read_only!==true||proof.ambient_env_cleared!==true||
      proof.consultation_scope!=='DISPOSABLE_IN_MEMORY_SQLITE_FIXTURES_ONLY'||
      JSON.stringify(proof.suites)!==JSON.stringify(['isolation-preflight','offline-routing','chatgpt-consultation-sqlite'])||
      JSON.stringify(proof.files)!==JSON.stringify(expectedFiles))deny('INVALID_OFFLINE_RECEIPT');
  return proof;
}

try{
  const args=process.argv.slice(2);
  if(args.length!==0&&!(args.length===2&&args[0]==='--inside'))deny('INVALID_ARGUMENTS');
  console.log(JSON.stringify(args[0]==='--inside'?inside(args[1]):launch()));
}catch(error){
  console.log(JSON.stringify(offlineReport('NO_GO',{code:error.code||'OFFLINE_PREFLIGHT_FAILED'})));
  process.exitCode=1;
}
