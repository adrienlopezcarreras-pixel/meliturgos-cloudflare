import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { acceptContingencyProbe, readContingencyProbeInbox } from '../src/continuity/contingency-probe-inbox.js';
import { signContingencyProbeReport } from '../src/continuity/contingency-probe-auth.js';

const source = readFileSync('.github/workflows/deploy-cloudflare-release.yml', 'utf8');
const monitor = readFileSync('.github/workflows/contingency-external-monitor.yml', 'utf8');
const binding = 'MEL_CONTINGENCY_PROBE_HMAC_KEY';
const step = '      - name: Verify persistent bindings and stage missing heartbeat and MAX2 settings';
const original = { EXISTING_STAGE:'retained' };
const remote = [{ name:'REQUIRED_REMOTE', type:'secret_text' }];
const fixture = () => randomBytes(32).toString('hex');

function validateRelease(t, { key, device, names=remote, staged=original } = {}) {
  const start = source.indexOf(step);
  assert.ok(start > source.indexOf('wrangler secret list --name meliturgos --format json'));
  const block = source.slice(start, source.indexOf('\n      - name:', start + 1));
  const script = block.match(/node - <<'NODE'\n([\s\S]+?)\n          NODE\n/);
  assert.ok(script);
  const cwd = mkdtempSync(join(tmpdir(),'mel-heartbeat-'));
  t.after(() => rmSync(cwd, {recursive:true,force:true}));
  const path = join(cwd,'media-vault-release-secrets.json');
  writeFileSync(join(cwd,'wrangler.jsonc'), JSON.stringify({secrets:{required:['REQUIRED_REMOTE','EXISTING_STAGE']}}));
  writeFileSync(join(cwd,'production-secret-names.json'), JSON.stringify(names));
  writeFileSync(path, JSON.stringify(staged), {mode:0o600});
  const env = key===undefined ? {} : { [binding]:key };
  if(device!==undefined) env.MEL_MAX2_ONE_CLICK_DEVICE_ID=device;
  const run = spawnSync(process.execPath, ['-'], { cwd, env, input:script[1], encoding:'utf8',timeout:10000 });
  const output = run.stdout + run.stderr;
  if (key?.trim()) assert.equal(output.includes(key.trim()),false);
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777,0o600);
  return { status:run.status, data:JSON.parse(readFileSync(path,'utf8')), output };
}

test('heartbeat signer and canonical release share a dedicated binding scoped to the existing deploy', () => {
  const mapping = binding + ': ${{ secrets.' + binding + ' }}';
  assert.ok(monitor.includes(mapping));
  assert.equal(source.split(mapping).length,2);
  assert.ok(source.indexOf(mapping) > source.indexOf(step));
  assert.ok(source.indexOf(mapping) < source.indexOf('--secrets-file media-vault-release-secrets.json'));
  assert.doesNotMatch(source, /wrangler secret (put|bulk|delete)\b/);
});

test('first install signs a real report and persists it once without logging the key', async t => {
  const key = fixture();
  const run = validateRelease(t,{key});
  assert.equal(run.status,0);
  assert.deepEqual(Object.keys(run.data).sort(),[...Object.keys(original),binding].sort());
  assert.equal(run.data.EXISTING_STAGE,original.EXISTING_STAGE);
  const db=sqliteD1({maintenanceFence:true});
  t.after(()=>db.close());
  const now=Date.now();
  const sample=await signContingencyProbeReport({part:'cloudflare',up:true,observer:'isolated-monitor',
    evidence_id:'isolated-check', observed_at:new Date(now).toISOString()}, {secret:key});
  const post=body=>acceptContingencyProbe(new Request('https://mel.example.org/api/internal/contingency-probe',
    {method:'POST',body:JSON.stringify(body)}),{DB:db,...run.data},{now});
  assert.equal((await post({...sample,up:false})).status,401);
  assert.equal((await post(sample)).status,202);
  assert.equal((await post(sample)).status,409);
  assert.equal((await readContingencyProbeInbox(db)).length,1);
});

test('an unconfigured signer and an existing Worker binding never trigger creation or rotation', t => {
  for (const options of [{},{key:''},{key:fixture(),names:[...remote,{name:binding,type:'secret_text'}]}]) {
    const run=validateRelease(t,options);
    assert.equal(run.status,0);
    assert.deepEqual(run.data,original);
  }
});

test('invalid input, ambiguous inventory, missing required bindings and staging collisions fail before deploy', t => {
  const collision={...original,[binding]:fixture()};
  for (const opts of [
    {key:fixture().slice(0,31)}, {key:' '.repeat(32)}, {key:fixture()+'\n'},
    {names:[...remote,{}]}, {names:[]}, {names:{invalid:true}},
    {staged:collision}, {names:[{name:'OTHER'}]},
  ]) {
    const run=validateRelease(t,{key:fixture(),...opts});
    assert.equal(run.status,1);
    assert.deepEqual(run.data,opts.staged||original);
  }
});

test('only a dedicated deployment input can pin the private MAX2 device, independently from heartbeat', t => {
  const name='MEL_MAX2_ONE_CLICK_DEVICE_ID';
  assert.equal(source.split(name + ': ${{ secrets.' + name + ' }}').length,2);
  const device='PC-'+fixture().slice(0,16);
  const run=validateRelease(t,{device});
  assert.equal(run.status,0);
  assert.equal(run.data[name],device);
  assert.equal(run.data[binding],undefined);
  assert.equal(run.output.includes(device),false);
  assert.deepEqual(validateRelease(t,{names:[...remote,{name}]}).data,original);
  assert.deepEqual(validateRelease(t,{device,names:[...remote,{name}]}).data,original);
  for(const invalid of ['unexpected host','./file','pc\n', 'a'.repeat(181)]) {
    const result=validateRelease(t,{device:invalid});
    assert.equal(result.status,1);
    assert.deepEqual(result.data,original);
  }
  const collision=validateRelease(t,{device,staged:{...original,[name]:'pre-existing'}});
  assert.equal(collision.status,1);
  const both=validateRelease(t,{device,key:fixture()});
  assert.equal(both.status,0);
  assert.equal(both.data[name],device);
  assert.ok(both.data[binding]);
});
