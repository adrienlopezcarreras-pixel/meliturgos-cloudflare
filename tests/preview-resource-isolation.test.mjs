import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('preview fails closed on resource identities before any D1, R2 or Worker mutation', async () => {
  const workflow = await readFile(new URL('../.github/workflows/deploy-candidate-preview.yml', import.meta.url), 'utf8');
  const guard = workflow.indexOf('name: Require isolated preview resource identities before any mutation');
  const migrate = workflow.indexOf('name: Initialize isolated preview D1');
  const r2 = workflow.indexOf('name: Upload exact-SHA critical MEL code bundle to preview R2');
  const deploy = workflow.indexOf('name: Deploy isolated preview Worker');
  assert.ok(guard > 0 && migrate > guard && r2 > migrate && deploy > r2,
    'resource guard and D1 migration must run before every preview storage/Worker mutation');
  assert.ok(workflow.includes('MEL_PREVIEW_D1_DATABASE_ID'));
  assert.ok(workflow.includes('MEL_PREVIEW_R2_BUCKET'));
  assert.ok(workflow.includes('PREVIEW_D1_ISOLATED_UUID_REQUIRED'));
  assert.ok(workflow.includes('PREVIEW_R2_ISOLATED_BUCKET_REQUIRED'));
  assert.ok(workflow.includes("d1.toLowerCase() === String(productionD1?.database_id || '').toLowerCase()"));
  assert.ok(workflow.includes("bucket === productionR2?.bucket_name"));
  assert.ok(workflow.includes('OBJECT_PATH="${MEL_PREVIEW_R2_BUCKET}/shardvault/code-critical/'));
  assert.ok(!workflow.includes('OBJECT_PATH="meliturgos-private-media/'));
});

test('preview isolation never borrows incomplete binding as a live D1 identity', async () => {
  const workflow = await readFile(new URL('../.github/workflows/deploy-candidate-preview.yml', import.meta.url), 'utf8');
  const config = JSON.parse(await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
  assert.equal(config.env.preview.vars.MEL_PREVIEW_ISOLATED, 'true');
  assert.notEqual(config.env.preview.d1_databases[0].database_id, config.d1_databases[0].database_id);
  assert.ok(workflow.includes('config.env.preview.d1_databases = [{'));
  assert.ok(workflow.includes("database_id: d1,"));
  assert.ok(workflow.includes("config.env.preview.r2_buckets = [{ binding: 'MEDIA_BUCKET', bucket_name: bucket }]"));
});

test('skipped preview stages do not invent diagnostic artifacts or call the autonomy pause endpoint', async () => {
  const workflow = await readFile(new URL('../.github/workflows/deploy-candidate-preview.yml', import.meta.url), 'utf8');
  assert.ok(workflow.includes('id: preview_d1_migrate'));
  assert.ok(workflow.includes("if: ${{ always() && steps.preview_d1_migrate.outcome != 'skipped' }}"));
  assert.ok(workflow.includes('id: preview_http_smoke'));
  assert.ok(workflow.includes("if: ${{ always() && steps.preview_http_smoke.outcome != 'skipped' }}"));
  assert.ok(workflow.includes('id: preview_autonomy_proof'));
  assert.ok(workflow.includes("if: ${{ always() && steps.preview_autonomy_proof.outputs.enabled == 'true' && steps.preview_autonomy_proof.outcome != 'skipped' }}"));
  assert.ok(workflow.includes('if-no-files-found: error'), 'missing required diagnostic remains an error if its stage ran');
  assert.ok(workflow.indexOf('name: Require isolated preview resource identities before any mutation')
    < workflow.indexOf('name: Initialize isolated preview D1'));
});

test('D1 and HTTP artifacts never publish raw preview response content', async () => {
  const workflow = await readFile(new URL('../.github/workflows/deploy-candidate-preview.yml', import.meta.url), 'utf8');
  const migrate = workflow.slice(workflow.indexOf('name: Initialize isolated preview D1'),
    workflow.indexOf('name: Sanitize D1 migration diagnostic'));
  const sanitize = workflow.slice(workflow.indexOf('name: Sanitize D1 migration diagnostic'),
    workflow.indexOf('name: Upload sanitized D1 migration diagnostic'));
  const http = workflow.slice(workflow.indexOf('name: Smoke test isolated preview HTTP'),
    workflow.indexOf('name: Smoke all canonical UI surfaces'));
  assert.ok(!migrate.includes('cat wrangler-d1-preview.log'));
  assert.ok(sanitize.includes('GITHUB_STEP_SUMMARY'));
  assert.ok(sanitize.includes('wrangler-d1-preview.sanitized.log'));
  assert.ok(!http.includes('cat preview-headers.txt'));
  assert.ok(!http.includes('head -c 1200 preview-root.html'));
  assert.ok(http.includes('body_bytes='));
  assert.ok(http.includes('html_received='));
});

 test('historical registry bootstrap namespace is preview only, not a claim binding',async()=>{
  const config=JSON.parse(await readFile(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
  const preview=config.env.preview;
  const boot=preview.durable_objects.bindings.find(b=>b.name==='COMPANION_HISTORICAL_FENCE_BOOTSTRAP');
  assert.deepEqual(boot,{name:'COMPANION_HISTORICAL_FENCE_BOOTSTRAP',class_name:'CompanionHistoricalFenceRegistry'});
  assert.ok(preview.migrations.some(m=>m.tag==='companion-historical-fence-v1'&&m.new_sqlite_classes.includes('CompanionHistoricalFenceRegistry')));
  assert.ok(preview.migrations.some(m=>m.tag==='companion-proposal-wake-v1'));
  assert.ok(!config.migrations.some(m=>m.new_sqlite_classes?.includes('CompanionHistoricalFenceRegistry')));
  assert.ok(!config.durable_objects.bindings.some(b=>b.class_name==='CompanionHistoricalFenceRegistry'));
  for(const scope of [config,preview]){
    assert.ok(!scope.durable_objects.bindings.some(b=>b.name==='COMPANION_HISTORICAL_FENCE_REGISTRY'));
    for(const key of ['COMPANION_HISTORICAL_FENCE_REQUIRED','COMPANION_HISTORICAL_FENCE_EPOCH','COMPANION_HISTORICAL_FENCE_BOOTSTRAP_ALLOWED','COMPANION_HISTORICAL_FENCE_BOOTSTRAP_OBJECT_ID','COMPANION_HISTORICAL_FENCE_BOOTSTRAP_EPOCH'])assert.ok(!Object.hasOwn(scope.vars,key));
  }
});

const {previewBootstrapInput,provePreviewBootstrap}=await import('../scripts/companion-historical-preview-bootstrap.mjs');
const objectId='a'.repeat(64),epoch='b'.repeat(32),sha='c'.repeat(40);
const decision='INITIALIZE_NEW_EMPTY_REGISTRY',event='workflow_dispatch';
const init=previewBootstrapInput({mode:'initialize',objectId,epoch,decision,event});
test('historical preview recipe is explicit, manual and isolated',()=>{
 assert.equal(init.ok,true);
 assert.equal(previewBootstrapInput({mode:'initialize',objectId,epoch,decision,event:'push'}).ok,false);
 assert.equal(previewBootstrapInput({mode:'initialize',objectId,epoch,decision:'',event}).ok,false);
 assert.equal(previewBootstrapInput({mode:'discover',objectId,event}).ok,false);
 assert.deepEqual(previewBootstrapInput({event:'push'}),{ok:true,mode:'skip'});
});
test('preview bootstrap discovers without writes and initializes only exact identity',async()=>{
 const schema='via.companion.historical-bootstrap.v1';
 let calls=[],anchor=false,paused=true;
 const fetchImpl=async(url,options)=>{
  assert.ok(url.startsWith('https://meliturgos-preview.'));
  assert.equal(options.redirect,'error');
  calls.push(options.method);
  if(url.endsWith('/expectation'))return Response.json({ok:true,status:'EXACT_DEPLOYMENT_EXPECTATION',deployed_sha:sha});
  if(url.endsWith('/autonomy/state'))return Response.json({control:{paused,source:'fixture'}});
  if(options.method==='POST'){
   assert.deepEqual(JSON.parse(options.body),{schema,decision,object_id:objectId,epoch});
   anchor=true;
   return Response.json({ok:true,schema,anchor_verified:true,runtime_enabled:false,reconciliation_authorized:false});
  }
  const expectedEpoch=new URL(url).searchParams.get('expected_epoch');
  if(expectedEpoch!==null&&expectedEpoch!==epoch)return new Response('',{status:409});
  return Response.json({ok:true,schema,object_id:objectId,identity_pinned:true,anchor_verified:anchor,runtime_enabled:false,reconciliation_authorized:false});
 };
 const args={sha,password:'fixture',fetchImpl};
 assert.equal((await provePreviewBootstrap({...args,input:previewBootstrapInput({mode:'discover',event})})).ok,true);
 assert.ok(calls.every(m=>m==='GET'));
 calls=[];
 assert.equal((await provePreviewBootstrap({...args,input:{...init,objectId:'d'.repeat(64)}})).ok,false);
 assert.ok(calls.every(m=>m==='GET'));
 calls=[];
 assert.equal((await provePreviewBootstrap({...args,input:init})).anchor_verified,true);
 assert.equal(calls.filter(m=>m==='POST').length,1);
 calls=[];
 assert.equal((await provePreviewBootstrap({...args,input:init})).ok,true);
 assert.ok(calls.every(m=>m==='GET'));
 calls=[];
 assert.equal((await provePreviewBootstrap({...args,input:{...init,epoch:'d'.repeat(32)}})).ok,false);
 assert.ok(calls.every(m=>m==='GET'));
 calls=[];
 assert.equal((await provePreviewBootstrap({...args,input:init,sha:'d'.repeat(40)})).ok,false);
 assert.ok(calls.every(m=>m==='GET'));
 calls=[];paused=false;
 assert.equal((await provePreviewBootstrap({...args,input:init})).code,'PREVIEW_BOOTSTRAP_AUTONOMY_NOT_PAUSED');
 assert.ok(calls.every(m=>m==='GET'));
});
test('workflow only injects preview bootstrap fields and runs proof after exact-SHA check',async()=>{
 const workflow=await readFile(new URL('../.github/workflows/deploy-candidate-preview.yml',import.meta.url),'utf8');
 assert.ok(workflow.includes("Object.assign(config.env.preview.vars,{\n              COMPANION_HISTORICAL_FENCE_BOOTSTRAP_ALLOWED:'true'"));
 const proof=workflow.indexOf('name: Prove isolated historical registry bootstrap');
 assert.ok(proof>workflow.indexOf('name: Wait for exact-SHA critical bundle expectation on isolated preview'));
 assert.ok(workflow.slice(proof,proof+220).includes("github.event_name == 'workflow_dispatch'"));
});

test('historical maintenance never starts the unrelated preview proof chain',async()=>{
 const workflow=await readFile(new URL('../.github/workflows/deploy-candidate-preview.yml',import.meta.url),'utf8');
 const bind=workflow.indexOf('      - name: Bind exact critical bundle through preview Worker');
 const start=workflow.indexOf('      - name: Smoke test isolated preview HTTP');
 assert.ok(bind>0&&start>bind);
 assert.ok(!workflow.slice(bind,start).includes('inputs.historical_registry_mode'));
 const end=workflow.indexOf('      - name: Verify production still responds');
 assert.ok(start>0&&end>start);
 const blocks=workflow.slice(start,end).split(/(?=^      - name: )/m).filter(Boolean);
 assert.ok(blocks.length>=18);
 for(const block of blocks){
  const first=block.split('\n')[0];
  const condition=block.match(/^        if: (.+)$/m)?.[1]||'';
  if(first.includes('Upload preview HTTP diagnostic'))assert.ok(condition.includes("steps.preview_http_smoke.outcome != 'skipped'"));
  else if(first.includes('Pause isolated preview after autonomy proof'))assert.ok(condition.includes("steps.preview_autonomy_proof.outcome != 'skipped'"));
  else assert.ok(condition.includes("inputs.historical_registry_mode == 'skip'"),first);
 }
 assert.ok(workflow.includes('PREVIEW_BOOTSTRAP_MAINTENANCE_ONLY'));
});


test('historical maintenance cannot attest a full reconciliation preview or trigger automatic theme capture',async()=>{
 const workflow=await readFile(new URL('../.github/workflows/deploy-candidate-preview.yml',import.meta.url),'utf8');
 const capture=await readFile(new URL('../.github/workflows/capture-candidate-preview.yml',import.meta.url),'utf8');
 const guard=workflow.slice(workflow.indexOf('      - name: Verify approved preview source'),workflow.indexOf('      - name: Reuse original full candidate qualification only for exact source'));
 assert.ok(guard.includes('HISTORICAL_REGISTRY_MODE: ${{ inputs.historical_registry_mode || \'skip\' }}'));
 assert.ok(guard.includes('if [ "${HISTORICAL_REGISTRY_MODE:-skip}" != "skip" ] && [ "${GITHUB_REF_NAME}" != "candidate/mel-clean-autonomy" ]; then\n            echo "PREVIEW_BOOTSTRAP_CANONICAL_BRANCH_REQUIRED"\n            exit 2\n          fi'));
 assert.ok(guard.indexOf('PREVIEW_BOOTSTRAP_CANONICAL_BRANCH_REQUIRED')<guard.indexOf('Preparing isolated candidate preview'));
 assert.ok(workflow.indexOf('PREVIEW_BOOTSTRAP_CANONICAL_BRANCH_REQUIRED')<workflow.indexOf('Require isolated preview resource identities before any mutation'));
 assert.ok(workflow.split('\n')[1].includes("inputs.historical_registry_mode != 'skip' && 'preview-registry-maintenance'"));
 assert.ok(capture.includes("github.event.workflow_run.display_title != 'preview-registry-maintenance'"));
});

test('registry input preflight rejects the observed skip-plus-pins error before dependency install',async()=>{
 const workflow=await readFile(new URL('../.github/workflows/deploy-candidate-preview.yml',import.meta.url),'utf8');
 const start=workflow.indexOf('      - name: Validate historical registry inputs before installing dependencies');
 const install=workflow.indexOf('      - name: Install exact lockfile');
 const proof=workflow.indexOf('      - name: Reuse original full candidate qualification only for exact source');
 const bundle=workflow.indexOf('      - name: Build exact-SHA critical MEL code bundle');
 const guard=workflow.indexOf('      - name: Require isolated preview resource identities before any mutation');
 assert.ok(start>workflow.indexOf('      - name: Verify approved preview source')&&install>start&&proof>install&&bundle>proof&&guard>bundle);
 const early=workflow.slice(start,install);
 const late=workflow.slice(guard,workflow.indexOf('          const { d1, bucket }',guard));
 for(const fragment of ["const historical=previewBootstrapInput(", "if(!historical.ok)throw Error(historical.code);",
   "throw Error('PREVIEW_BOOTSTRAP_MAINTENANCE_ONLY')"]){
   assert.ok(early.includes(fragment));assert.ok(late.includes(fragment));
 }
 assert.doesNotMatch(early,/secrets\.|CLOUDFLARE_API_TOKEN|wrangler|npm ci/);
 assert.equal(previewBootstrapInput({mode:'skip',objectId,epoch,decision,event}).code,'PREVIEW_BOOTSTRAP_EXPLICIT_PINS_REQUIRED');
 assert.equal(previewBootstrapInput({mode:'initialize',objectId,epoch,decision,event}).ok,true);
});


test('isolated preview keeps MAX2 retired while preserving resource isolation', async () => {
  const workflow = await readFile(new URL('../.github/workflows/deploy-candidate-preview.yml', import.meta.url), 'utf8');
  const config = JSON.parse(await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
  const preview = config.env.preview.vars;
  const production = config.vars;
  assert.equal(preview.MEL_RUNTIME_ENV, 'preview');
  assert.equal(preview.MEL_PREVIEW_ISOLATED, 'true');
  assert.equal(preview.MEL_AUTONOMY_ENGINE, 'MAX2_ONLY');
  assert.equal(preview.MEL_MAX2_RETIRED, 'true');
  assert.equal(preview.MEL_MAX2_RUNTIME_ENABLED, 'true');
  assert.equal(preview.MEL_MAX2_LOCAL_RUNTIME_ENABLED, 'true');
  assert.notEqual(preview.MEL_MAX2_LOCAL_PUBLICATION_ENABLED, 'true');
  assert.notEqual(preview.MEL_MAX2_REPAIR_RUNTIME_ENABLED, 'true');
  assert.equal(production.MEL_AUTONOMY_ENGINE, 'MAX3_ONLY');
  assert.equal(production.MAX3_ASSIGNMENT_ENABLED, 'false');
  const { max2LegacyExecutionRetired } = await import('../src/evolution/max2-retirement.js');
  assert.equal(max2LegacyExecutionRetired(production), true);
  assert.equal(production.MEL_MAX2_RETIRED, 'true');
  assert.equal(production.MEL_MAX2_RUNTIME_ENABLED, 'true');
  assert.equal(production.MEL_MAX2_LOCAL_RUNTIME_ENABLED, 'true');

  const proofStart = workflow.indexOf('      - name: Prove preview is paused then enable isolated autonomy proof');
  const proofEnd = workflow.indexOf('      - name: Run isolated GEN2-42 sourced watch proof', proofStart);
  assert.ok(proofStart >= 0 && proofEnd > proofStart);
  const proof = workflow.slice(proofStart, proofEnd);
  assert.ok(proof.includes("if(control?.paused!==true) throw new Error('PREVIEW_AUTONOMY_NOT_PAUSED_BEFORE_PROOF')"));
  assert.ok(proof.includes("['MAX1_RETIRED_MAX2_CONFIGURATION_REQUIRED','MAX2_RETIRED'].includes(code)"));
  assert.ok(proof.includes("fs.appendFileSync(process.env.GITHUB_OUTPUT,'enabled=false\\n')"));
  assert.ok(proof.includes("fs.appendFileSync(process.env.GITHUB_OUTPUT,'enabled=true\\n')"));
  assert.ok(proof.includes('PREVIEW_MAX2_DISABLED_BY_DESIGN'));

  const step = name => {
    const marker = '      - name: ' + name;
    const stepStart = workflow.indexOf(marker);
    assert.ok(stepStart >= 0, 'missing workflow step: ' + name);
    const stepEnd = workflow.indexOf('\n      - name:', stepStart + marker.length);
    return workflow.slice(stepStart, stepEnd < 0 ? workflow.length : stepEnd);
  };
  for (const name of [
    'Run isolated GEN2-42 sourced watch proof',
    'Prove autonomy launch readiness on isolated preview',
    'Refresh zero-cost Benchmark and LoRA readiness',
    'Rebase GEN2-42 Teacher handoff through canonical tick',
  ]) {
    assert.ok(step(name).includes("steps.preview_autonomy_proof.outputs.enabled == 'true'"), name);
  }
  for (const name of [
    'Upload GEN2-42 preview proof',
    'Upload autonomy launch readiness evidence',
    'Upload learning refresh evidence',
    'Upload GEN2-42 Teacher rebase proof',
  ]) {
    assert.ok(step(name).includes("steps.preview_autonomy_proof.outputs.enabled == 'true'"), name);
  }
  assert.ok(step('Pause isolated preview after autonomy proof')
    .includes("always() && steps.preview_autonomy_proof.outputs.enabled == 'true'"));
});


test('isolated MAX2 cleanup requires exact deployed SHA and confirmed pause, without retrying mutation', async () => {
  const workflow = await readFile(new URL('../.github/workflows/deploy-candidate-preview.yml', import.meta.url), 'utf8');
  const cleanup = workflow.slice(workflow.indexOf('      - name: Pause isolated preview after autonomy proof'),
    workflow.indexOf('      - name: Verify production still responds'));
  assert.ok(cleanup.includes('set -euo pipefail'));
  assert.ok(cleanup.includes('/api/gen2/autonomy/state?view=launch'));
  assert.ok(cleanup.includes('/api/gen2/autonomy/state?view=launch" || return $?'));
  assert.ok(cleanup.includes('d.runtime_configuration?.deployed_sha!==process.env.GITHUB_SHA'));
  assert.ok(cleanup.includes('PREVIEW_PAUSE_STATE_UNVERIFIED'));
  assert.ok(cleanup.includes('BEFORE="$(read_pause_state)"'));
  assert.ok(cleanup.includes('AFTER="$(read_pause_state)"'));
  assert.ok(cleanup.includes('PREVIEW_PAUSE_NOT_VERIFIED'));
  assert.ok(cleanup.includes('PREVIEW_PAUSE_VERIFIED'));
  assert.equal((cleanup.match(/\/api\/gen2\/autonomy\/pause"/g)||[]).length,1);
  assert.doesNotMatch(cleanup, /--retry|\|\| true/);
});


test('preview UI smoke reports the failing read-only endpoint without exposing response bodies', async () => {
  const workflow = await readFile(new URL('../.github/workflows/deploy-candidate-preview.yml', import.meta.url), 'utf8');
  const smoke = workflow.slice(workflow.indexOf('name: Smoke all canonical UI surfaces'), workflow.indexOf('name: Inspect capability contracts without starting persistent stress'));
  for (const marker of ['PREVIEW_TRANSPORT_ERROR path=', 'PREVIEW_HTTP_ERROR path=', 'PREVIEW_MARKER_MISSING path=', 'PREVIEW_JSON_INVALID path=']) assert.ok(smoke.includes(marker), marker);
  assert.ok(smoke.includes('|| curl_exit=$?'));
  assert.ok(smoke.includes('return 22'));
  assert.doesNotMatch(smoke, /cat "\$body"|--retry|--data/);
});

test('isolated Teacher preview skips all activation when retirement is reported',async()=>{
 const workflow=await readFile(new URL('../.github/workflows/deploy-candidate-preview.yml',import.meta.url),'utf8');
 const start=workflow.indexOf('      - name: Prove preview is paused then enable isolated autonomy proof');
 const end=workflow.indexOf('      - name: Run isolated GEN2-42 sourced watch proof',start);
 const s=workflow.slice(start,end);
 assert.ok(s.includes('/api/gen2/autonomy/owner-max"'));
 assert.ok(s.includes("--data '{\"enabled\":true}'"));
 assert.ok(s.includes("['MAX1_RETIRED_MAX2_CONFIGURATION_REQUIRED','MAX2_RETIRED'].includes(code)"));
 assert.doesNotMatch(s,/\/api\/gen2\/autonomy\/resume"|--retry/);
 assert.ok(s.includes('PREVIEW_MAX2_DEPLOYED_SHA_UNVERIFIED'));
 assert.ok(s.includes('PREVIEW_EXISTING_MANDATE_OR_REPAIR'));
 assert.ok(s.includes('PREVIEW_MAX2_EXACT_AUTHORITY_NOT_VERIFIED'));
 assert.ok(s.includes('PREVIEW_MAX2_OWNER_MAX_NOT_VERIFIED'));
 assert.ok(s.includes("payload.tick?.via!=='preview-manual-tick'"));
 assert.ok(s.indexOf("echo 'enabled=true'")<s.indexOf('HTTP_CODE=$(curl'));
 assert.ok(s.includes('PREVIEW_MAX_TRANSPORT_FAILED'));
});
