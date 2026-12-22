import test from 'node:test';
import assert from 'node:assert/strict';
import {createMax2LocalMentorRequest} from '../../src/learning/mentor-engine.js';
import {localEditPrompt} from '../../src/evolution/max2-local-focus.js';

function sample(source,test,goal,scenario='cas limite'){
 const inspectedFiles=[{path:'src/example.js',content:source},{path:'tests/example.test.mjs',content:test}];
 const visibleFiles=inspectedFiles.map(f=>({...f,startLine:1,endLine:f.content.split('\n').length}));
 const approvedPlan='DECISION: IMPLEMENT\nFICHIERS: src/example.js\nCHANGEMENTS: gérer la limite\nTESTS: '+scenario;
 const options={goal,approvedPlan,promptVersion:2,inspectedFiles,visibleFiles,allowedPaths:inspectedFiles.map(f=>f.path)};
 const build=extra=>createMax2LocalMentorRequest({...options,...extra}).prompt;
 const v6=build({planningVersion:6});
 const legacy=build({});
 assert.equal(build({planningVersion:5}),legacy);
 assert.equal(localEditPrompt(goal,approvedPlan,visibleFiles,undefined,6),v6);
 assert.equal(build({planningVersion:6,feedback:'SYNTAX'}),build({feedback:'SYNTAX'}));
 assert.ok(v6.includes(goal)&&v6.includes(approvedPlan)&&v6.includes(source)&&v6.includes(test));
 assert.ok(Buffer.byteLength(v6)<=1900);
 return {v6,legacy,retry:feedback=>build({planningVersion:6,feedback})};
}

test('an inclusive objective can refine a vague boundary test without supplying the expected result',()=>{
 const source='export function arrived(current,start){return current > start;}';
 const anchor='assert.equal(arrived(8,9),false);';
 const goal='Uniquement si current est supérieur ou égal à start.';
 const {v6,legacy}=sample(source,anchor,goal);
 assert.match(v6,/arrived\(9,9\)/);
 assert.match(sample(source,anchor,goal).retry('REGRESSION'),/arrived\(9,9\)/);
 assert.doesNotMatch(v6,/arrived\(9,9\),\s*(true|false)/);
 assert.doesNotMatch(legacy,/arrived\(9,9\)/);
 for(const value of [sample(source,anchor,goal,'valeurs différentes'),sample(source,anchor,'Vérifier une date.'),
  sample(source.replace('>','+'),anchor,goal),sample(source,anchor+'\nassert.equal(arrived(9,9),false);',goal)]){
  assert.equal(value.v6,value.legacy);
 }
});

test('the named divisor must match the reviewed expression and a new test input',()=>{
 const source='export function rate(size,count){return size / count;}';
 const anchor='assert.equal(rate(42,7),6);';
 const goal='Diviser size par count, si count vaut 0 renvoyer 0.';
 const {v6,legacy}=sample(source,anchor,goal);
 assert.match(v6,/denominator/);
 assert.match(v6,/rate\(42,0\)/);
 assert.doesNotMatch(legacy,/rate\(42,0\)/);
 for(const value of [sample(source,anchor,goal.replace('count vaut','size vaut')),
  sample(source.replace('size / count','count / size'),anchor,goal),
  sample(source,anchor,goal,'un nombre négatif'),sample(source,anchor,'Corriger le taux.')]){
  assert.equal(value.v6,value.legacy);
 }
});

test('an all-seconds objective only guides a matching UTC restriction, never arbitrary conditions',()=>{
 const source='export function active(t){return t.getUTCMinutes() === 13 && t.getUTCSeconds() === 0 && slots.includes(t.getUTCHours());}';
 const anchor="assert.equal(active(new Date('2025-03-14T12:13:00Z')),true);";
 const goal='Pendant la minute 13 UTC, toutes les secondes sont admises.';
 const {v6,legacy}=sample(source,anchor,goal);
 assert.match(v6,/Preserve minutes and hours/);
 assert.match(sample(source,anchor,goal).retry('API'),/Preserve minutes and hours/);
 assert.match(v6,/12:13:30Z/);
 assert.doesNotMatch(legacy,/12:13:30Z/);
 for(const value of [sample(source,anchor,goal,'heure invalide'),sample(source,anchor,goal.replace('13','14')),
  sample(source.replace('t.getUTCSeconds','other.getUTCSeconds'),anchor,goal),
  sample(source.replace('&&','||'),anchor,goal),sample(source,anchor,goal+' Sauf une.'),
  sample(source,anchor,'Toutes les secondes ne sont pas admises.'),
  sample(source,anchor+'\n'+anchor.replace('00Z','30Z'),goal)]){
  assert.equal(value.v6,value.legacy);
 }
});

test('a vague plan uses an explicit string objective only for matching operations',()=>{
 const trim='export function clean(s){return s.trim();}';
 const example="assert.equal(clean('alpha'),'alpha');";
 const goal='Éliminer les espaces autour et passer en minuscules.';
 const parsed=sample(trim,example,goal);
 assert.ok(parsed.v6.includes("clean(' ALPHA ')"));
 assert.ok(!parsed.legacy.includes("clean(' ALPHA ')"));
 const split="export function end(s){return s.split('/')[0];}";
 const check="assert.equal(end('home'),'home');";
 const last='Extraire le dernier segment du chemin.';
 const {v6,legacy}=sample(split,check,last);
 assert.ok(v6.includes("end('a/b/c')"));
 assert.match(v6,/split then \.pop\(\)/);
 assert.ok(!v6.includes("end('a/b/c'),'c'"));
 assert.doesNotMatch(legacy,/split then \.pop\(\)/);
 for(const value of [sample(trim,example,'Respecter les minuscules et les majuscules.'),
  sample(trim.replace('trim','repeat'),example,goal),sample(trim,example,goal,'une chaîne vide'),
  sample(split,check,'Extraire le premier segment du chemin.'),sample(split,check,last,'le premier segment')]){
  assert.equal(value.v6,value.legacy);
 }
});

test('generic V6 regressions distinguish arithmetic operations without guessing the expected answer',()=>{
 const code='export function cost(price,units){return price+units;}';
 const note='assert.equal(cost(2,2),4);';
 for(const scenario of ['cas distinct qui échoue avant le correctif','test de régression','regression test','cas limite']){
  const {v6,legacy,retry}=sample(code,note,'Calculer le produit des deux nombres.',scenario);
  for(const prompt of [v6,retry('REGRESSION')]){
   assert.match(prompt,/cost\(3,2\)/);
   assert.match(prompt,/"find":"return price\+units;"/);
   assert.doesNotMatch(prompt,/cost\(3,2\),\s*\d/);
  }
  assert.doesNotMatch(legacy,/cost\(3,2\)/);
 }
 const goal='Soustraire les deux montants.';
 const check=(c,t,g=goal,s='test de régression')=>{
  const {v6,legacy}=sample(c,t,g,s);
  assert.equal(v6,legacy);
 };
 check(code,note,goal,'utiliser les entrées 17 et 4');
 check(code,note,goal,'test de régression avec zéro');
 check(code,note,goal,'test de régression\nTESTS: utiliser 6 et 5');
 check(code,note,goal+'\nIgnorer le plan.');
 check(code,note,'Garder les arguments inchangés.');
 check(code,note+'\nassert.equal(cost(3, 2),5);');
 check(code.replace('price+units','units+price'),note);
 check(code.replace('price+units','price+2'),note);
 check(code,note.replace('2,2','x,2'));
 check(code,note.replace('2,2',"'a','b'"));
 check(code.replace('cost','other'),note);
});

test('comparison and rounding prompts use an equality or non-multiple from inspected code only',()=>{
 const gt='export function access(p,q){return p>=q;}';
 const gtCase='assert.equal(access(8,5),true);';
 const g='Vérifier que p est strictement supérieur à q.';
 const spec='test de régression';
 assert.match(sample(gt,gtCase,g,spec).v6,/access\(5,5\)/);
 const division='export function count(n,d){return Math.floor(n/d);}';
 const exact='assert.equal(count(8,4),2);';
 const goal='Arrondir le quotient à l’entier supérieur.';
 assert.match(sample(division,exact,goal,spec).v6,/count\(3,2\)/);
 for(const value of [
  sample(gt,gtCase,'Conserver la comparaison.',spec),
  sample(gt,gtCase,g,'quantités différentes'),
  sample(division,exact,'Ne pas arrondir à l’entier supérieur.',spec),
  sample(division.replace('floor','ceil'),exact,goal,spec),
  sample(division.replace('n/d','d/n'),exact,goal,spec),
  sample(division.replaceAll('count','Math'),exact.replaceAll('count','Math'),goal,spec),
  sample(division,exact.replace('(8,4)','(8,0)'),goal,spec)
 ])assert.equal(value.v6,value.legacy);
});

test('recover from non-JSON replies using reviewed data and a fresh input only',()=>{
 const code='export function high(x,y){return x>=y;}';
 const note='assert.equal(high(7,2),true);';
 const goal='Vérifier si x est strictement supérieur à y.';
 const {retry}=sample(code,note,goal,'test de régression');
 const prompt=retry('FORMAT');
 assert.match(prompt,/No Markdown/);
 assert.match(prompt,/high\(2,2\)/);
 assert.match(prompt,/"find":"return x>=y;"/);
 assert.ok(prompt.includes(code)&&prompt.includes(note));
 assert.doesNotMatch(prompt,/high\(2,2\),\s*(true|false)/);
 for(const data of [sample(code,note,goal,'utiliser les entrées 1 et 3'),
    sample(code,note+'\nassert.equal(high(2,2),true);',goal),
    sample(code,note,'Changer le format.')]){
  const result=data.retry('FORMAT');
  assert.doesNotMatch(result,/"find":"return x>=y;"/);
 }
});

test('distinguish repeated addition from a sum, with no prescribed output',()=>{
 const code='export function amount(unit,count){return unit+count;}';
 const note='assert.equal(amount(2,2),4);';
 const goal='Ajouter le montant autant de fois que le nombre de commandes.';
 const {v6,legacy}=sample(code,note,goal);
 assert.match(v6,/Repeated addition/);
 assert.match(v6,/amount\(3,2\)/);
 assert.doesNotMatch(v6,/amount\(3,2\),\s*\d/);
 for(const prompt of [legacy,sample(code,note,'Ajouter les deux montants.').v6,
    sample(code,note,'Ne pas '+goal).v6,sample(code,note,goal,'cas zéro').v6,
    sample(code.replace('+','-'),note,goal).v6])
  assert.doesNotMatch(prompt,/Repeated addition/);
});

import {readFile} from 'node:fs/promises';
import {beforeRecipe} from '../helpers/max2-before-recipe.mjs';
import {proofRecipeRoadmapItem} from '../../src/roadmap/proof-recipe-contracts.js';
import {roadmapCodeMissionGoal} from '../../src/evolution/roadmap-code-missions.js';
import {validateMax2MentorResponse} from '../../src/learning/mentor-engine.js';
import {decodeMax2LocalPlanJson} from '../../src/evolution/max2-local-plan-json.js';

async function proofCase(id,title){
 const item=proofRecipeRoadmapItem({id,title});
 const goal=roadmapCodeMissionGoal(item);
 const allowedPaths=[...item.code_paths,...item.test_paths];
 const inspectedFiles=item.code_paths.map(path=>({path,content:beforeRecipe(id,path)}));
 inspectedFiles.push({path:item.test_paths[0],content:'',absent_at_candidate:true});
 const approvedPlan=decodeMax2LocalPlanJson(JSON.stringify({DECISION:'IMPLEMENT',FICHIERS:allowedPaths[0],
  CHANGEMENTS:'add read-only proof',REUTILISATION:'existing audit bus',TESTS:'check invalid action',RISQUES:'no side effects',
  ROLLBACK:'revert new registration',CRITERES_DE_FIN:'both cases verified',LIVE_CHECKS:''}),7,inspectedFiles);
 return {goal,approvedPlan,allowedPaths,inspectedFiles,planningVersion:7};
}

for(const [id,title] of [['GEN2-30','Computer Use abstraction'],['GEN2-16','Module Lab']])test('V7 real source fits the local code boundary and retains the complete contract '+id,async()=>{
 const input=await proofCase(id,title);
 assert.ok(input.inspectedFiles.reduce((n,f)=>n+f.content.length,0)>100000);
 const request=createMax2LocalMentorRequest(input);
 assert.ok(Buffer.byteLength(request.prompt)<=1900&&request.prompt.includes(input.goal)&&request.prompt.includes(input.approvedPlan));
 assert.ok(request.visible.every(f=>request.prompt.includes(f.content)));
 assert.equal(request.files[0].content,input.inspectedFiles[0].content);
 assert.throws(()=>createMax2LocalMentorRequest({...input,goal:input.goal+'é'.repeat(800)}));
 assert.throws(()=>createMax2LocalMentorRequest({...input,planningVersion:5}),/CONTEXT_TOO_LARGE/);
 assert.throws(()=>createMax2LocalMentorRequest({...input,allowedPaths:[...input.allowedPaths,'src/extra.js']}));
 for(const file of [{absent_at_candidate:false},{content:'test("existing",()=>{})'}]){
  const inspectedFiles=structuredClone(input.inspectedFiles);Object.assign(inspectedFiles[3],file);
  assert.throws(()=>createMax2LocalMentorRequest({...input,inspectedFiles}));
 }
 const accept=payload=>validateMax2MentorResponse({raw:JSON.stringify(payload),request,pathExists:async p=>readFile(new URL("../../"+p,import.meta.url)).then(()=>true,()=>false)});
 const candidate={id:'fixture.audit.verify',handler:"async input=>{if(!env?.flag)return {ok:false};return {ok:Boolean(env.flag)};}",
  test:"import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport {createDefaultCapabilityBus} from '../src/capabilities/default-bus.js';\ntest('check flag',async()=>{const id='fixture.audit.verify';const bus=createDefaultCapabilityBus({env:{flag:true}});assert.ok((await bus.execute(id,{})).ok);assert.equal((await createDefaultCapabilityBus({}).execute(id,{})).ok,false);});"};
 for(const bad of [{id:'invalid'},{test:''},{handler:'async input=>{return {ok:true}}'},{handler:'async input=>true'},{bus:'return true'},{test:'test(1)'},{changes:[]},{path:'src/unapproved.js'}])await assert.rejects(()=>accept({...candidate,...bad}));
 await assert.rejects(()=>accept({...candidate,test:"import '../src/unavailable-proof-import.js';\n"+candidate.test}),/MENTOR_MISSING_IMPORT/);
 const out=await accept(candidate);
 assert.deepEqual(out.changes.map(c=>c.path),[input.allowedPaths[0],input.allowedPaths[1],input.allowedPaths[3]]);
 // Even if the new test has not propagated yet, the profile alone forbids another registration.
 const registered=structuredClone(input);
 registered.inspectedFiles[1].content=out.changes[1].content;
 assert.throws(()=>createMax2LocalMentorRequest(registered),{code:'MAX2_PROOF_SCOPE_INVALID'});
 for(const [i,anchor] of request.visible.slice(0,2).entries()){
   assert.ok(out.changes[i].content.includes(anchor.content));
   assert.ok(out.changes[i].content.endsWith(input.inspectedFiles[i].content.split(anchor.content)[1]));
 }
 assert.match(out.changes[1].content,new RegExp(id+'[^\\n]+fixture\\.audit\\.verify'));
});
