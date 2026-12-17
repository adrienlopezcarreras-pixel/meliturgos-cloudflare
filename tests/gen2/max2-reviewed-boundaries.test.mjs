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
