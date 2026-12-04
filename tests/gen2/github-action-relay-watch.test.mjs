import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('the relay keeps watching the queue and hands over, since GitHub schedules are sparse', async () => {
  const runner = await readFile(new URL('../../scripts/github-action-relay-runner.mjs', import.meta.url), 'utf8');
  const workflow = await readFile(new URL('../../.github/workflows/github-action-relay.yml', import.meta.url), 'utf8');
  assert.match(runner, /MEL_RELAY_WATCH_SECONDS/);
  assert.match(runner, /Math\.min\(3300,/, 'a watch must end before the 60 min job timeout');
  assert.match(runner, /async function freshOidc\(\)/, 'OIDC tokens expire within minutes and must be refreshed');
  assert.match(runner, /await freshOidc\(\);\n  const response = await fetch\(BASE_URL \+ path/);
  assert.match(runner, /dispatch\(\{ workflow: 'github-action-relay\.yml', ref: 'main', inputs: \{ target: 'production' \} \}\)/);
  assert.match(workflow, /timeout-minutes: 60/);
  assert.match(workflow, /MEL_RELAY_WATCH_SECONDS: .*'3000'.*'0'/);
  assert.match(workflow, /group: github-action-relay\n  cancel-in-progress: false/);
});

test('handover rejection reaches the top-level failure handler instead of reporting success', async () => {
  const runner = await readFile(new URL('../../scripts/github-action-relay-runner.mjs', import.meta.url), 'utf8');
  const handover = runner.slice(runner.indexOf('// Hand over to the next watcher'), runner.indexOf('console.log(JSON.stringify({ ok: failed'));
  assert.ok(handover.includes('throw error;'));
  assert.match(runner, /main\(\)\.catch\(error => \{[\s\S]*?process\.exit\(1\)/);
});

test('real relay runner exits nonzero on rejected handover and succeeds on accepted handover', async () => {
  const { spawnSync } = await import('node:child_process');
  const runner = new URL('../../scripts/github-action-relay-runner.mjs', import.meta.url).href;
  for (const scenario of [{statuses:[204], exit:0}, {statuses:[503], exit:1}, {statuses:[429,204], exit:0}, {statuses:[429,429], exit:1}, {statuses:[429], exit:1, retryAfter:'90'}, {statuses:[429], exit:1, retryAfter:null}, {statuses:[0], exit:1}]) {
    const bootstrap = `
      const statuses = ${JSON.stringify(scenario.statuses)};
      globalThis.fetch = async (url, init) => {
        const u = new URL(url);
        if (u.hostname === 'api.github.com' && u.pathname.endsWith('/dispatches')) {
          const body = JSON.parse(init.body);
          if (body.ref !== 'main' || body.inputs.target !== 'production') throw Error('unexpected dispatch');
          console.log('MOCK_HANDOVER');
          const status = statuses.shift();
          if (status === 0) throw Error('mock network failure');
          const retryAfter = ${JSON.stringify(scenario.retryAfter === undefined ? '0' : scenario.retryAfter)};
          return new Response(null, {status, headers: status === 429 && retryAfter !== null ? {'retry-after': retryAfter} : {}});
        }
        if (u.hostname === 'api.github.com' && u.pathname.includes('/git/ref/')) {
          return Response.json({object:{sha:'a'.repeat(40)}});
        }
        if (u.hostname === 'api.github.com' && u.pathname.endsWith('/actions/runs')) {
          return Response.json({workflow_runs:[]});
        }
        if (u.hostname === 'api.github.com' && u.pathname === '/repos/owner/repo') return Response.json({});
        if (u.hostname === 'relay.invalid' && u.pathname.endsWith('/heartbeat')) return Response.json({ok:true});
        if (u.hostname === 'relay.invalid' && u.pathname.endsWith('/reconciliation-candidates')) return Response.json({ok:true,candidates:[]});
        if (u.hostname === 'relay.invalid' && u.pathname.endsWith('/claim')) return Response.json({job:null});
        throw Error('unexpected mock request');
      };
      await import(${JSON.stringify(runner)});
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', bootstrap], {
      encoding: 'utf8', timeout: 10000,
      env: { MEL_RELAY_BASE_URL:'https://relay.invalid', MEL_GITHUB_OIDC_TOKEN:'mock.mock.mock',
        GITHUB_TOKEN:'x'.repeat(32), GITHUB_REPOSITORY:'owner/repo', GITHUB_RUN_ID:'42', MEL_RELAY_WATCH_SECONDS:'1' },
    });
    assert.ifError(result.error);
    assert.equal(result.status, scenario.exit, result.stderr);
    assert.equal((result.stdout.match(/MOCK_HANDOVER/g) || []).length, scenario.statuses.length);
    if (scenario.exit === 0) assert.match(result.stdout, /handed over to the next watcher/);
    else {
      assert.match(result.stderr, /GITHUB_RELAY_DISPATCH_FAILED|mock network failure/);
      assert.doesNotMatch(result.stdout, /"ok":true/);
    }
  }
});

test('accepted dispatch with lost receipt retries only the identical receipt, never dispatch or FAILED', async () => {
  const { spawnSync } = await import('node:child_process');
  const runner = new URL('../../scripts/github-action-relay-runner.mjs', import.meta.url).href;
  for (const recover of [true,false]) {
    const bootstrap = `
      let claimed = false;
      let receipts = 0;
      globalThis.fetch = async (url, init) => {
        const u = new URL(url);
        if (u.hostname === 'api.github.com' && u.pathname.endsWith('/dispatches')) {
          console.log('MOCK_DISPATCH');
          return new Response(null,{status:204});
        }
        if (u.hostname === 'api.github.com' && u.pathname.includes('/git/ref/')) return Response.json({object:{sha:'a'.repeat(40)}});
        if (u.hostname === 'api.github.com' && u.pathname.endsWith('/actions/runs')) return Response.json({workflow_runs:[]});
        if (u.hostname === 'api.github.com' && u.pathname === '/repos/owner/repo') return Response.json({});
        if (u.hostname === 'relay.invalid' && u.pathname.endsWith('/heartbeat')) return Response.json({ok:true});
        if (u.hostname === 'relay.invalid' && u.pathname.endsWith('/reconciliation-candidates')) return Response.json({ok:true,candidates:[]});
        if (u.hostname === 'relay.invalid' && u.pathname.endsWith('/claim')) {
          const job = claimed ? null : {id:'job-1',workflow:'test.yml',ref:'main'};
          claimed = true;
          return Response.json({job});
        }
        if (u.hostname === 'relay.invalid' && u.pathname.endsWith('/result')) {
          console.log('MOCK_RECEIPT '+init.body);
          receipts++;
          return receipts === 2 && ${recover} ? Response.json({ok:true}) : Response.json({ok:false},{status:503});
        }
        throw Error('unexpected mock request');
      };
      await import(${JSON.stringify(runner)});
    `;
    const result = spawnSync(process.execPath,['--input-type=module','-e',bootstrap],{
      encoding:'utf8',timeout:10000,
      env:{MEL_RELAY_BASE_URL:'https://relay.invalid',MEL_GITHUB_OIDC_TOKEN:'mock.mock.mock',
        GITHUB_TOKEN:'x'.repeat(32),GITHUB_REPOSITORY:'owner/repo',GITHUB_RUN_ID:'42',MEL_RELAY_WATCH_SECONDS:'0'}
    });
    assert.ifError(result.error);
    assert.equal(result.status,recover ? 0 : 2,result.stderr);
    assert.equal((result.stdout.match(/MOCK_DISPATCH/g)||[]).length,1);
    const receipts = result.stdout.split('\n').filter(line=>line.startsWith('MOCK_RECEIPT ')).map(line=>JSON.parse(line.slice(13)));
    assert.equal(receipts.length,2);
    assert.deepEqual(receipts[0],receipts[1]);
    assert.equal(receipts[0].status,'DISPATCHED');
    assert.equal(receipts[0].result.http_status,204);
    const evidence = result.stdout.split('\n').filter(line=>line.startsWith('GITHUB_RELAY_ACCEPTANCE_EVIDENCE '));
    assert.equal(evidence.length,1);
    const proof = JSON.parse(evidence[0].slice('GITHUB_RELAY_ACCEPTANCE_EVIDENCE '.length));
    assert.deepEqual(proof,{job_id:'job-1',repository:'owner/repo',workflow:'test.yml',ref:'main',
      worker_origin:'https://relay.invalid',relay_run_id:42,dispatched_at:receipts[0].result.dispatched_at,http_status:204});
    assert.ok(result.stdout.indexOf(evidence[0]) < result.stdout.indexOf('MOCK_RECEIPT '));
  }
});

test('uncertain GitHub dispatch remains claimed and explicit rejection alone records FAILED', async () => {
  const { spawnSync } = await import('node:child_process');
  const runner = new URL('../../scripts/github-action-relay-runner.mjs', import.meta.url).href;
  for (const status of [0, 408, 500, 503, 401, 422, 429]) {
    const bootstrap = `
      let claimed = false;
      globalThis.fetch = async (url, init) => {
        const u = new URL(url);
        if (u.hostname === 'api.github.com' && u.pathname.endsWith('/dispatches')) {
          console.log('MOCK_DISPATCH');
          if (${status} === 0) throw Error('mock network failure');
          return new Response(null,{status:${status}});
        }
        if (u.hostname === 'api.github.com' && u.pathname.includes('/git/ref/')) return Response.json({object:{sha:'a'.repeat(40)}});
        if (u.hostname === 'api.github.com' && u.pathname.endsWith('/actions/runs')) return Response.json({workflow_runs:[]});
        if (u.hostname === 'api.github.com' && u.pathname === '/repos/owner/repo') return Response.json({});
        if (u.hostname === 'relay.invalid' && u.pathname.endsWith('/heartbeat')) return Response.json({ok:true});
        if (u.hostname === 'relay.invalid' && u.pathname.endsWith('/reconciliation-candidates')) return Response.json({ok:true,candidates:[]});
        if (u.hostname === 'relay.invalid' && u.pathname.endsWith('/claim')) {
          const job = claimed ? null : {id:'job-1',workflow:'test.yml',ref:'main'};
          claimed = true;
          return Response.json({job});
        }
        if (u.hostname === 'relay.invalid' && u.pathname.endsWith('/result')) {
          console.log('MOCK_RECEIPT '+init.body);
          return Response.json({ok:true});
        }
        throw Error('unexpected mock request');
      };
      await import(${JSON.stringify(runner)});
    `;
    const result = spawnSync(process.execPath,['--input-type=module','-e',bootstrap],{
      encoding:'utf8',timeout:10000,
      env:{MEL_RELAY_BASE_URL:'https://relay.invalid',MEL_GITHUB_OIDC_TOKEN:'mock.mock.mock',
        GITHUB_TOKEN:'x'.repeat(32),GITHUB_REPOSITORY:'owner/repo',GITHUB_RUN_ID:'42',MEL_RELAY_WATCH_SECONDS:'0'}
    });
    assert.ifError(result.error);
    assert.equal(result.status,2,result.stderr);
    assert.equal((result.stdout.match(/MOCK_DISPATCH/g)||[]).length,1);
    const receipts = result.stdout.split('\n').filter(line=>line.startsWith('MOCK_RECEIPT ')).map(line=>JSON.parse(line.slice(13)));
    assert.doesNotMatch(result.stdout, /GITHUB_RELAY_ACCEPTANCE_EVIDENCE/);
    if ([401,422,429].includes(status)) {
      assert.equal(receipts.length,1);
      assert.equal(receipts[0].status,'FAILED');
      assert.equal(receipts[0].result.http_status,status);
    } else {
      assert.equal(receipts.length,0);
      assert.match(result.stderr,/dispatch outcome unresolved/);
    }
  }
});

test('production watcher invokes recovery after ordinary drain and preserves handover on recovery error', async()=>{
  const {spawnSync}=await import('node:child_process');
  const runner=new URL('../../scripts/github-action-relay-runner.mjs',import.meta.url).href;
  const bootstrap=`
    globalThis.fetch=async(url,init)=>{
      const u=new URL(url);
      if(u.hostname==='meliturgos.adrien-lopezcarreras.workers.dev'){
        if(u.pathname.endsWith('/heartbeat'))return Response.json({ok:true});
        if(u.pathname.endsWith('/claim')){console.log('MOCK_DRAIN');return Response.json({job:null});}
        if(u.pathname.endsWith('/reconciliation-candidates')){console.log('MOCK_RECOVERY');return Response.json({ok:false},{status:503});}
      }
      if(u.hostname==='api.github.com'){
        if(u.pathname.endsWith('/dispatches')){console.log('MOCK_HANDOVER');return new Response(null,{status:204});}
        if(u.pathname.includes('/git/ref/'))return Response.json({object:{sha:'a'.repeat(40)}});
        if(u.pathname.endsWith('/actions/runs'))return Response.json({workflow_runs:[]});
        if(u.pathname==='/repos/owner/repo')return Response.json({});
      }
      throw Error('unexpected mock request');
    };
    await import(${JSON.stringify(runner)});
  `;
  const result=spawnSync(process.execPath,['--input-type=module','-e',bootstrap],{
    encoding:'utf8',timeout:10000,env:{MEL_RELAY_BASE_URL:'https://meliturgos.adrien-lopezcarreras.workers.dev',MEL_GITHUB_OIDC_TOKEN:'mock.mock.mock',
      GITHUB_TOKEN:'x'.repeat(32),GITHUB_REPOSITORY:'owner/repo',GITHUB_RUN_ID:'42',MEL_RELAY_WATCH_SECONDS:'1'}});
  assert.ifError(result.error);
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/MOCK_DRAIN[\s\S]*MOCK_RECOVERY[\s\S]*MOCK_HANDOVER/);
  assert.match(result.stderr,/reconciliation degraded/);
  assert.match(result.stderr,/"code":"GITHUB_RELAY_WORKER_REQUEST_FAILED","http_status":503/);
});
