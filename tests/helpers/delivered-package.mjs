import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {roadmapCodeContract} from '../../src/roadmap/roadmap-code-contracts.js';

// Build a local bridge fixture from the current contract. Never publish it in prepared/.
export function deliveredPackage(id) {
  const contract=roadmapCodeContract(id);
  const changes=[...contract.code_paths,...contract.test_paths].map(path=>{
    const content=readFileSync(new URL('../../'+path,import.meta.url),'utf8');
    return {path,content,base_sha256:createHash('sha256').update(content).digest('hex')};
  });
  return {roadmap_id:id,summary:'isolated test fixture',tests:['test'],changes};
}
