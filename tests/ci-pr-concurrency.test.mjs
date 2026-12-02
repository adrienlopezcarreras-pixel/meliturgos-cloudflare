import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
for(const name of ['evolution-inbox-ci','windows-release-build']){
 test(name+' cancels obsolete validations only within the same pull request',()=>{
  const yaml=readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8');
  assert.ok(yaml.includes("group: "+name+"-"+'$'+"{{ github.event_name == 'pull_request' && github.event.pull_request.number || github.run_id }}"));
  assert.ok(yaml.includes("cancel-in-progress: "+'$'+"{{ github.event_name == 'pull_request' }}"));
  assert.match(yaml,/^  workflow_dispatch:/m);
  assert.match(yaml,/^  pull_request:/m);
 });
}
