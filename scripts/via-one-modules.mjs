// Read-only integration report for developers and future VIA bootstrap.
// Usage: node scripts/via-one-modules.mjs [--platform=windows-x64] [--lab] [--json]
import { readFileSync } from 'node:fs';
import { planModuleIntegration } from '../src/via-one/module-manager.js';
const read=p=>JSON.parse(readFileSync(new URL('../docs/via-one/'+p,import.meta.url),'utf8'));
const args=process.argv.slice(2);
const platforms=args.filter(a=>a.startsWith('--platform='));
if(platforms.length>1||args.some(a=>a!=='--lab'&&a!=='--json'&&!a.startsWith('--platform=')))throw new Error('VIA_MODULE_ARGUMENT_INVALID');
const platform=platforms[0]?.slice('--platform='.length)??'windows-x64';
const includeLab=args.includes('--lab');
const plan=planModuleIntegration(read('modules.json'),read('capabilities.json'),{platform,includeLab});
const report={schema:'via.one.integration-report.v1',platform,includeLab,total:plan.length,launchable:0,execution_authorized:false,modules:plan};
if(args.includes('--json'))console.log(JSON.stringify(report,null,2));
else {
 console.log('VIA ONE — diagnostic des versions et dépendances (lecture seule)');
 console.table(plan.map(m=>({module:m.title,version:m.version??'—',etat:m.state,blocage:m.reason,entrees:m.capabilityCount})));
 console.log('Aucun lancement ni téléchargement : les candidats doivent être authentifiés et qualifiés.');
}
