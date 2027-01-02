import {auditContractForTask} from './audit-edit-contracts.js';
import {posix} from 'node:path';
import {createHash} from 'node:crypto';

const path='scripts/workers-ai-catalog-diff.mjs';
const testPath='tests/workers-ai-catalog-proposals.test.mjs';
const id='MEL-AUDIT-06';
export const digest=value=>createHash('sha256').update(value).digest('hex');

// Only a reviewed offline catalog rule. No path, expression or command from a model.
export function catalogChange(task, read) {
  if(task?.id!==id || task.edit?.path!==path || !task.tests?.includes(testPath)) return null;
  const source=read(path), tests=read(testPath);
  const fields=['authorized','enabled'];
  const old=fields.map(k=>'row.'+k+' === false').join(' || ');
  const replacement=fields.map(k=>'(row.'+k+' !== undefined && row.'+k+' !== true)').join(' || ');
  const target='    if (row.retired || row.deleted || '+old;
  const matches=source.split('\n').filter(line=>line===target);
  if(matches.length!==1 || tests.includes('MAX3 catalog boolean eligibility')) return null;
  const modulePath=posix.relative(posix.dirname(testPath),path);
  const regression=`
test('MAX3 catalog boolean eligibility', async () => {
  const {benchmarkProposals}=await import(${JSON.stringify(modulePath)});
  const row={name:'@cf/test/ambiguous',task:{name:'Text Generation'},properties:[{property_id:'price',value:0}]};
  for(const key of ['authorized','enabled']){
    assert.equal(benchmarkProposals({result:[{...row,[key]:true}]}).length,1);
    for(const value of [false,null,0,'false',1,'true']){
      const bad={...row,[key]:value};
      for(const result of [[bad],[bad,row],[row,bad]]) assert.deepEqual(benchmarkProposals({result}),[]);
    }
  }
});
`;
  return [{path,content:source.replace(target,()=>target.replace(old,replacement))},
          {path:testPath,content:tests+regression}];
}
export function changeDigest(changes) {
  return digest(JSON.stringify(changes.map(({path,content})=>[path,digest(content)])));
}

function transposition(a,b) {
  if(a.length!==b.length||a.length<6)return false;
  const i=[...a].findIndex((c,j)=>c!==b[j]);
  return i>=0&&i+1<a.length&&a[i]===b[i+1]&&a[i+1]===b[i]&&a.slice(i+2)===b.slice(i+2);
}

// The implementation and the consuming test must independently agree on
// the module. Preserve the existing export for other callers. No model input.
// Only use reviewed repository contracts. The publication job reconstructs
// both files independently and never executes the proposed test.
function reviewedChange(task, read) {
  const c=auditContractForTask({roadmapId:task.id,files:[...task.code,...task.tests],tests:task.tests});
  if(!c || !task.code.includes(c.path) || !task.tests.includes(c.testPath))return null;
  const source=read(c.path), tests=read(c.testPath);
  const hits=source.split('\n').filter(line=>line.trim()===c.before);
  if(hits.length!==1 || source.includes(c.expected) || tests.includes(c.regressionName))return null;
  const line=hits[0], replacement=line.replace(c.before,()=>c.expected);
  const addition="\ntest("+JSON.stringify(c.regressionName)+", async () => {\n  "+c.regression+"\n});\n";
  return {name:c.regressionName,title:c.commitTitle,requireRed:true,files:[
    {path:c.path,content:source.split('\n').map(l=>l===line?replacement:l).join('\n')},
    {path:c.testPath,content:tests+addition}]};
}

export function missionChange(task,read) {
  if(!task?.canEdit||task.blockedBy?.length||!task.code?.length||!task.tests?.length)return null;
  const catalog=catalogChange(task,read);
  if(catalog&&task.code.includes(catalog[0].path))
    return {files:catalog,name:'MAX3 catalog boolean eligibility',title:'Refuser les indicateurs ambigus du catalogue'};
  const reviewed=reviewedChange(task,read);
  if(reviewed)return reviewed;
  const candidates=[];
  for(const path of task.code){
    const source=read(path);
    const exports=[...source.matchAll(/^export (?:async )?function ([a-zA-Z_]\w*)\s*\(/gm)].map(m=>m[1]);
    for(const testPath of task.tests){
      const tests=read(testPath);
      const spec=posix.relative(posix.dirname(testPath),path);
      for(const match of tests.matchAll(/^import\s*\{([\w,\s]+)\}\s*from\s*['"]([^'"]+)['"];?\s*$/gm)){
        if(match[2]!==spec)continue;
        for(const target of match[1].split(',').map(s=>s.trim())){
          if(!/^[a-zA-Z_]\w+$/.test(target)||source.includes(target))continue;
          for(const original of exports.filter(e=>transposition(e,target))){
            const name='MAX3 public function '+target;
            if(tests.includes(name))continue;
            const regression="\nimport {test as max3ExportTest} from 'node:test';\n"+
              "max3ExportTest('"+name+"',()=>{if(typeof "+target+"!=='function')throw Error('MISSING_FUNCTION')});\n";
            candidates.push({name,title:'Rétablir l’export '+target,missing:target,files:[
              {path,content:source+'\nexport { '+original+' as '+target+' };\n'},
              {path:testPath,content:tests+regression}]});
          }
        }
      }
    }
  }
  return candidates.length===1?candidates[0]:null;
}
