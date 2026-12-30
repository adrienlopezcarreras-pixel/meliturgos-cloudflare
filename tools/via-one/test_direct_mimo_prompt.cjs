'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
function load(path){
 const text=fs.readFileSync(path,'utf8');
 const start=text.indexOf('function prompt609(i,p,task,context,screen){');
 const end=text.indexOf('function fold609(',start);
 assert(start>=0&&end>start,'missing exact function');
 const c=vm.createContext({tips608:['Guidance home','Guidance other'],objective609:k=>'Objective: '+k});
 vm.runInContext(text.slice(start,end),c);
 return c.prompt609;
}
const old=load(process.argv[2]),now=load(process.argv[3]);
const q='Calcule deux plus trois. Ecris CINQ.';
assert.equal(now(0,null,q,'','Accueil'),q);
assert.equal(now(0,null,'  '+q+'  ','','Accueil'),q);
assert.notEqual(old(0,null,q,'','Accueil'),q);
const retained=[
 [0,null,'','', 'Accueil'],
 [0,null,'  ','','Accueil'],
 [0,null,q,'Document local','Accueil'],
 [0,{kind:'Roman',job606:false},q,'','Accueil'],
 [0,{kind:'Roman',job606:true},q,'Document local','Accueil'],
 [1,null,q,'','Autre écran']
];
for(const args of retained)assert.equal(now(...args),old(...args));
console.log(JSON.stringify({directHomePass:2,oldWrapperReproduced:true,retainedCases:retained.length,passed:9}));
