// Read-only exact-push router. No ref updates, external calls or secrets.
import {readFileSync,appendFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
const policy=JSON.parse(readFileSync(new URL('./main-qualification-paths.json',import.meta.url),'utf8'));
const lanes=['windows','linux','companion'];
if(policy.schema!=='mel.main-qualification-paths/v1'||lanes.some(k=>!Array.isArray(policy[k])||!policy[k].length||new Set(policy[k]).size!==policy[k].length||policy[k].some(p=>typeof p!=='string'||!/^[-A-Za-z0-9_./*]+$/.test(p))))throw Error('INVALID_MAIN_QUALIFICATION_POLICY');
export const mainQualificationPaths=Object.fromEntries(lanes.map(k=>[k,Object.freeze([...policy[k]])]));
const orchestration=['.github/workflows/candidate-fast-forward.yml','scripts/ci/main-qualification-router.mjs','scripts/ci/main-qualification-paths.json'];
function matches(pattern,path){return new RegExp('^'+pattern.split(/(\*\*|\*)/).map(x=>x==='**'?'.*':x==='*'?'[^/]*':x.replace(/\./g,'\\.')).join('')+'$').test(path);}
export function routeMainQualification(changed,{unknown=false}={}){
 if(!Array.isArray(changed)||changed.some(p=>typeof p!=='string'||!p))throw Error('INVALID_MAIN_CHANGED_PATHS');
 const all=unknown||!changed.length||changed.some(p=>orchestration.includes(p));
 return Object.fromEntries(lanes.map(k=>[k,all||changed.some(p=>mainQualificationPaths[k].some(g=>matches(g,p)))]));
}
const shaOk=s=>/^[a-f0-9]{40}$/.test(s||'')&&!/^0+$/.test(s);
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const git=args=>execFileSync('git',args,{encoding:'utf8',maxBuffer:32*1024*1024});
 if(!shaOk(process.env.CI_HEAD)||git(['rev-parse','HEAD']).trim()!==process.env.CI_HEAD)throw Error('EXACT_MAIN_CHECKOUT_MISMATCH');
 let changed=[],unknown=false;
 try{
  if(!shaOk(process.env.CI_BASE))throw Error('BASE_UNAVAILABLE');
  changed=git(['diff','--name-only','--no-renames','-z',process.env.CI_BASE+'..'+process.env.CI_HEAD]).split('\0').filter(Boolean);
 }catch{unknown=true;}
 const result=routeMainQualification(changed,{unknown});
 console.log('MAIN_QUALIFICATION_ROUTE '+JSON.stringify(result));
 for(const [key,value] of Object.entries(result))appendFileSync(process.env.GITHUB_OUTPUT,key+'='+value+'\n');
}
