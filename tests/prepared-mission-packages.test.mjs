import { deliveredPackage } from './helpers/delivered-package.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import {execFileSync} from 'node:child_process';
import { roadmapCodeContract } from '../src/roadmap/roadmap-code-contracts.js';

const sha = text => createHash('sha256').update(text).digest('hex');
const packages = fs.existsSync('prepared') ? fs.readdirSync('prepared').filter(f => f.endsWith('.json')) : [];

test('the prepared queue excludes retired packages, obsolete commands and delivered copies', () => {
  const history=fs.readFileSync('docs/w3/manifest-missions-20270102.md','utf8').split('## Retrait des anciens paquets préparés')[1];
  const retired=new Set([...history.matchAll(/^(?:MEL|GEN2)-[^|]+\|.*\| ([a-f0-9]{64})$/gm)].map(match=>match[1]));
  assert.equal(retired.size,27);
  for(const name of packages){
    const text=fs.readFileSync('prepared/'+name,'utf8');
    assert.ok(!retired.has(sha(text)),name);
    const packet=JSON.parse(text);
    assert.ok(packet.changes.some(c=>!fs.existsSync(c.path)||fs.readFileSync(c.path,'utf8')!==c.content),name);
    for(const c of packet.changes) assert.doesNotMatch(c.path,/autonomy-(?:runtime|supervisor|job-epoch)|max2/i,name);
    assert.doesNotMatch(JSON.stringify(packet.tests),/max2|autonomy-runtime|gen2-42/i,name);
  }
});

test('retired Council cannot be replayed by the delivered MEL-CHAT-08 package', async () => {
  const pkg = deliveredPackage('MEL-CHAT-08');
  const byPath = new Map(pkg.changes.map(change => [change.path, change]));
  const agent = byPath.get('src/api/agent-tools.js');
  const regression = byPath.get('tests/expanded-capability-bus.test.mjs');
  assert.ok(agent && regression);
  assert.doesNotMatch(agent.content, /['"]model\.council['"]/);
  assert.match(regression.content, /assert\.equal\(ids\.has\('council\.state-of-play'\),false\)/);
  assert.doesNotMatch(regression.content, /bus\.execute\('council\.state-of-play'/);
  const { preparedMissionPackage } = await import('../src/evolution/autonomy-bridge-preparer.js');
  const code = { repository:'o/r', branch:'candidate/x', candidate_sha:'c'.repeat(40) };
  const fetchImpl = async () => {
    const body = JSON.stringify(pkg);
    return Response.json({type:'file',sha:'a'.repeat(40),size:Buffer.byteLength(body),content:Buffer.from(body).toString('base64')});
  };
  const files = pkg.changes.map(change => ({path:change.path,content:fs.readFileSync(change.path,'utf8')}));
  const loaded = await preparedMissionPackage({}, code, {optional_context:{roadmap_id:pkg.roadmap_id}}, files, fetchImpl);
  assert.ok(loaded);
  assert.equal(loaded.all_already_applied,true, 'delivered snapshots must not schedule a rollback');
});

test('delivered founder package cannot restore the retired Council allowlist',async()=>{
  const pkg=deliveredPackage('MEL-FOUNDER-01');
  const agent=pkg.changes.find(change=>change.path==='src/api/agent-tools.js');
  assert.ok(agent);
  assert.doesNotMatch(agent.content,/['"]model\.council['"]/);
  const {preparedMissionPackage}=await import('../src/evolution/autonomy-bridge-preparer.js');
  const code={repository:'o/r',branch:'candidate/x',candidate_sha:'c'.repeat(40)};
  const fetchImpl=async()=>{
    const body=JSON.stringify(pkg);
    return Response.json({type:'file',sha:'a'.repeat(40),size:Buffer.byteLength(body),content:Buffer.from(body).toString('base64')});
  };
  const files=pkg.changes.map(change=>({path:change.path,content:fs.readFileSync(change.path,'utf8')}));
  const loaded=await preparedMissionPackage({},code,{optional_context:{roadmap_id:pkg.roadmap_id}},files,fetchImpl);
  assert.ok(loaded);
  assert.equal(loaded.all_already_applied,true);
});

test('pending prepared packages never replace a shared file with conflicting snapshots', () => {
  const targets = new Map();
  for (const file of packages) {
    const pkg = JSON.parse(fs.readFileSync(`prepared/${file}`, 'utf8'));
    for (const change of pkg.changes) {
      // Match the preparation CLI: an exact target already in HEAD is applied,
      // so only still-pending snapshots can conflict with another proposal.
      let committed=null;try{committed=execFileSync('git',['show',`HEAD:${change.path}`],{encoding:'utf8',stdio:['ignore','pipe','pipe']});}catch{}
      if(committed!==null && committed===change.content)continue;
      const previous = targets.get(change.path);
      if (previous) assert.equal(change.content, previous.content,
        `${file} conflicts with ${previous.file} on ${change.path}; isolate the mission regression before scheduling`);
      targets.set(change.path, { file, content: change.content });
    }
  }
});

// A prepared package must stay applicable: every file is in its contract and
// either still matches the recorded base or is already delivered.
test('prepared mission packages target their contract and a live base', () => {
  for (const file of packages) {
    const pkg = JSON.parse(fs.readFileSync(`prepared/${file}`, 'utf8'));
    const contract = roadmapCodeContract(pkg.roadmap_id);
    assert.ok(contract, file);
    assert.equal(file, `${pkg.roadmap_id}.json`);
    assert.ok(pkg.changes.some(c => contract.code_paths.includes(c.path)), `${file} changes no code path`);
    assert.ok(pkg.changes.some(c => contract.test_paths.includes(c.path)), `${file} ships no regression test`);
    for (const change of pkg.changes) {
      assert.ok([...contract.code_paths, ...contract.test_paths].includes(change.path), change.path);
      const current = fs.existsSync(change.path) ? fs.readFileSync(change.path, 'utf8') : null;
      const live = current === null ? change.base_sha256 === 'new' : (sha(current) === change.base_sha256 || current === change.content);
      assert.ok(live, `${file}: ${change.path} base changed — rebuild the package`);
    }
  }
});

test('the bridge preparer exposes the prepared-package path', async () => {
  const { preparedMissionPackage } = await import('../src/evolution/autonomy-bridge-preparer.js');
  assert.equal(typeof preparedMissionPackage, 'function');
  assert.equal(await preparedMissionPackage({}, {}, { optional_context: { roadmap_id: 'NOT-A-CONTRACT' } }), null);
});

test('a failed prepared package is not reapplied, but a revised one is', async () => {
  const source = fs.readFileSync('src/evolution/autonomy-bridge-preparer.js', 'utf8');
  assert.match(source, /package_sha256: await sha256Hex\(JSON\.stringify\(pkg\.changes\)\)/);
  assert.match(source, /lastPrepared\?\.package_sha256 === candidatePackage\?\.proposal\?\.provenance\?\.package_sha256 \? null : candidatePackage/);
});


test('building a package over a file another pending package owns is refused', () => {
  const source = fs.readFileSync('scripts/prepare-mission.mjs', 'utf8');
  // The collision is caught where it is cheap, not in the candidate CI.
  assert.match(source, /PREPARED_PACKAGE_FILE_COLLISION/);
  assert.match(source, /PREPARE_ALLOW_COLLISION/);
  // A package already identical to main is delivered and must not block.
  assert.match(source, /base !== null && base === change\.content/);
});

// 01/11: a package partially applied to the candidate could never re-apply,
// so the mission fell back to the Mentor at every tick.
test('a prepared package still applies when one of its files is already in the target state', async () => {
  const source = await (await import('node:fs/promises')).readFile('src/evolution/autonomy-bridge-preparer.js', 'utf8');
  assert.match(source, /const applied = base === String\(change\.content \|\| ''\);/);
  assert.match(source, /if \(!applied && String\(change\.base_sha256/);

  const { preparedMissionPackage } = await import('../src/evolution/autonomy-bridge-preparer.js');
  const { ROADMAP_CODE_CONTRACTS } = await import('../src/roadmap/roadmap-code-contracts.js');
  const id = Object.keys(ROADMAP_CODE_CONTRACTS)[0];
  const contract = ROADMAP_CODE_CONTRACTS[id];
  const codePath = contract.code_paths[0];
  const testPath = contract.test_paths[0];
  const pkg = { roadmap_id: id, summary: 's', tests: ['test'], changes: [
    { path: codePath, base_sha256: 'new', content: 'CODE_CIBLE' },
    // Already applied on the candidate, with a base that no longer matches.
    { path: testPath, base_sha256: 'f'.repeat(64), content: 'TEST_DEJA_APPLIQUE' },
  ] };
  // Only the package itself is fetched; the candidate files come from inspectedFiles.
  const fetchImpl = async url => {
    if (String(url).includes(encodeURIComponent(`prepared/${id}.json`).replace(/%2F/g, '/')) || String(url).includes('prepared')) {
      const body = JSON.stringify(pkg);
      return Response.json({ type: 'file', sha: 'a'.repeat(40), size: body.length, content: Buffer.from(body).toString('base64') });
    }
    return new Response('', { status: 404 });
  };
  const code = { repository: 'o/r', branch: 'candidate/x', candidate_sha: 'c'.repeat(40) };
  const job = { optional_context: { roadmap_id: id } };

  const ok = await preparedMissionPackage({}, code, job, [{ path: testPath, content: 'TEST_DEJA_APPLIQUE' }], fetchImpl);
  assert.ok(ok, 'the package applies despite the already-applied file');
  assert.equal(ok.proposal.changes.length, 2);
  assert.equal(ok.proposal.provenance.source, 'prepared-package');

  // A file drifted to something ELSE is still refused: the guard holds.
  const drifted = await preparedMissionPackage({}, code, job, [{ path: testPath, content: 'AUTRE_CHOSE' }], fetchImpl);
  assert.equal(drifted, null);
});

test('a proof recipe loads its exact package without accepting the parent package', async () => {
  const { preparedMissionPackage } = await import('../src/evolution/autonomy-bridge-preparer.js');
  const roadmapId = 'ROADMAP-PROOF-GEN2-21';
  const contract = roadmapCodeContract(roadmapId);
  const code = { repository: 'o/r', branch: 'main', candidate_sha: 'c'.repeat(40) };
  const job = { optional_context: { roadmap_id: roadmapId } };
  const changes = [contract.code_paths[0], contract.test_paths[0]].map(path => ({
    path, base_sha256: 'new', content: '// fixture',
  }));
  const requested = [];
  let packageId = roadmapId;
  const fetchImpl = async url => {
    const pathname = new URL(url).pathname;
    requested.push(pathname);
    if (!pathname.endsWith('/prepared/' + roadmapId + '.json')) {
      return new Response('', { status: 404 });
    }
    const body = JSON.stringify({ roadmap_id: packageId, changes });
    return Response.json({ type: 'file', sha: 'a'.repeat(40), size: body.length,
      content: Buffer.from(body).toString('base64') });
  };

  const loaded = await preparedMissionPackage({}, code, job, [], fetchImpl);
  assert.equal(loaded?.proposal.provenance.path, 'prepared/' + roadmapId + '.json');
  assert.equal(loaded.all_already_applied, false);
  packageId = 'GEN2-21';
  assert.equal(await preparedMissionPackage({}, code, job, [], fetchImpl), null);
  assert.ok(requested.every(path => !path.endsWith('/prepared/GEN2-21.json')));
});


test('superseded UI snapshots remain archived and are not eligible for prepared-package replay',()=>{
  for(const id of ['MEL-UI-AUDIT-01','MEL-UI-AUDIT-03','MEL-UI-AUDIT-04','MEL-UI-AUDIT-07']){
    const path='docs/archive/prepared/'+(['MEL-UI-AUDIT-03','MEL-UI-AUDIT-04'].includes(id)?'council-retirement/':'')+id+'.json';
    const archived=JSON.parse(fs.readFileSync(path,'utf8'));
    assert.equal(archived.roadmap_id,id);
    assert.ok(archived.changes.length>=2);
    assert.equal(fs.existsSync('prepared/'+id+'.json'),false);
  }
});
