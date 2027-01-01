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
