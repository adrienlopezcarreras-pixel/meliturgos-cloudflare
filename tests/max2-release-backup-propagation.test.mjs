import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

const proof=readFileSync('scripts/release-autonomy-deep-proof.sh','utf8');
const start=proof.indexOf('\nBACKUP_READY=0\n');
const end=proof.indexOf('\n# Defer this unrelated autonomy proof',start);

function run(t,mode){
 assert.ok(start>0&&end>start);
 const cwd=mkdtempSync(join(tmpdir(),'mel-launch-check-'));
 t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 const harness=`set -euo pipefail
BOOTSTRAP_TOKEN=TEST_ONLY
BASE_URL=https://no-owner.invalid
sleep(){ echo "$1" >> delays; }
curl(){
 echo attempt >> calls
 f=production-launch-backup.json
 if [ "$MODE" = transient ] && [ "$(wc -l <calls)" = 3 ]; then
   echo '{"ok":true,"backup":{"ok":true,"status":"BACKUP_PREPARED"}}' > "$f"
   printf 200
   return
 fi
 case "$MODE" in
  unknown) echo 'PRIVATE' > "$f"; printf 000; return 28;;
  partial) echo '{"ok":false,"code":"BOOTSTRAP_AUTH_REQUIRED"}' > "$f"; printf 401; return 28;;
  invalid) echo '{"code":"PRIVATE"}' > "$f"; printf 401;;
  badproof) echo '{"ok":false,"backup":{"ok":false}}' > "$f"; printf 200;;
  *) echo '{"ok":false,"code":"BOOTSTRAP_AUTH_REQUIRED"}' > "$f"; printf 401;;
 esac
}
`+proof.slice(start,end);
 const out=spawnSync('bash',['-c',harness],{cwd,encoding:'utf8',timeout:12000,
  env:{...process.env,MODE:mode}});
 assert.ifError(out.error);
 assert.doesNotMatch(out.stdout+out.stderr,/PRIVATE|TEST_ONLY/);
 return {ok:out.status===0,calls:readFileSync(join(cwd,'calls'),'utf8').trim().split('\n').length,
  delays:out.status===0?readFileSync(join(cwd,'delays'),'utf8').trim().split('\n').map(Number):[]};
}

test('launch waits for explicit bootstrap rejection and still verifies the actual backup',t=>{
 assert.deepEqual(run(t,'transient'),{ok:true,calls:3,delays:[15,45]});
 assert.deepEqual(run(t,'rejected'),{ok:false,calls:3,delays:[]});
});
test('unknown outcome, unrelated denial or invalid proof never cause another launch backup request',t=>{
 for(const mode of ['unknown','partial','invalid','badproof'])assert.deepEqual(run(t,mode),{ok:false,calls:1,delays:[]},mode);
});
