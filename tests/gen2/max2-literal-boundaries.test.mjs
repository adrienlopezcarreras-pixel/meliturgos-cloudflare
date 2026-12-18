import test from 'node:test';
import assert from 'node:assert/strict';
import {localEditPrompt} from '../../src/evolution/max2-local-focus.js';

const cases=[
 ['max,used','max-used','10,3','7','Le solde ne doit jamais être négatif.','0,1'],
 ['secs','secs / 60','120','2','Compter les minutes complètes à partir des secondes positives ou nulles.','1'],
 ['n','n > 25 ? 0 : 4','12','4','Gratuit à partir de 25 inclus.','25'],
 ['s','s.length > 0',"'ab'",'true','Un texte composé uniquement d’espaces doit être rejeté.',"'   '"],
 ['price,qty','price','8,1','8','Le montant est le prix multiplié par la quantité.','8,2']
];
function prompt([params,expr,example,expected,goal,next],{version=6,plan='TESTS: cas limite',different='',extra='',feedback}={}){
 const visible=[
  {path:'src/fee.js',startLine:1,endLine:1,content:'export function valueOfCase('+params+'){return '+expr+';}'},
  {path:'tests/fee.test.mjs',startLine:2,endLine:2,content:extra+'assert.equal('+(different||'valueOfCase')+'('+example+'),'+expected+');'}];
 return localEditPrompt(goal,plan,visible,feedback,version);
}
test('V6 derives a new input from the reviewed expression without dictating the expected value',()=>{
 for(const row of cases){
  const input='valueOfCase('+row[5]+')';
  assert.notEqual(prompt(row),prompt(row,{feedback:'REGRESSION'}));
  for(const feedback of [undefined,'REGRESSION']){
   const text=prompt(row,{feedback});
   assert.ok(text.includes(input),row[1]);
   assert.ok(!text.includes('assert.equal('+input));
   assert.deepEqual(JSON.parse(text.split('\n').at(-1)),{find:'return '+row[1]+';',replace:'...',add:'...'});
  }
  for(const options of [{version:5},{different:'unrelated'},{plan:'TESTS: relire le scénario déjà validé'}])
   assert.ok(!prompt(row,options).includes(input));
  const duplicate=prompt(row,{extra:'assert.equal('+input+',0);\n'});
  assert.equal(duplicate.split(input).length,2);
 }
});

test('a reviewed division with partial units needs a nonmultiple to exercise rounding up',()=>{
 const row=['n','n / 7','21','3','Toute unité entamée compte.','1'];
 for(const goal of [row[4],'Arrondir à l’entier supérieur.','Round up to the next whole unit.','Every partial unit counts.']){
  for(const feedback of [undefined,'REGRESSION']){
   const text=prompt([...row.slice(0,4),goal],{feedback});
   assert.match(text,/Math\.ceil/);
   assert.match(text,/whole number of units/);
   assert.match(text,/valueOfCase\(1\)/);
   assert.doesNotMatch(text,/Math\.floor|assert\.equal\(valueOfCase\(1\)/);
   assert.deepEqual(JSON.parse(text.split('\n').at(-1)),{find:'return n / 7;',replace:'...',add:'...'});
   assert.ok(Buffer.byteLength(text)<=1900);
  }
 }
 for(const options of [{version:5},{plan:'TESTS: tester un multiple exact'},{different:'other'},
   {extra:'assert.equal(valueOfCase(1),1);\n'}]){
  assert.doesNotMatch(prompt(row,options),/Math\.ceil/);
 }
 for(const goal of ['Ne pas arrondir à l’entier supérieur.','Do not round up.','Conserver les fractions.',
  'Compter les unités complètes. Toute unité entamée compte.','Round up or round down.','Arrondir au plus proche.']){
  assert.doesNotMatch(prompt([...row.slice(0,4),goal]),/Math\.(ceil|floor)/,goal);
 }
 assert.doesNotMatch(prompt(['Math','Math / 7','21','3',row[4]]),/Math\.ceil/);
 for(const [expr,input] of [['n / 0','0'],['n / 1','1'],['n / size','21'],['7 / n','21'],['n / 7','19']]){
  assert.doesNotMatch(prompt(['n',expr,input,'3',row[4]]),/Math\.ceil/);
 }
});

test('complete groups and explicit downward rounding need a fresh nonmultiple, never an invented answer',()=>{
 const row=['qty','qty / 8','16','2','Compter les plateaux complets en arrondissant à l’entier inférieur.'];
 for(const goal of [row[4],'Compter uniquement les groupes complets.','Arrondir vers le bas.',
  "Arrondir à l'entier inférieur.",'Round down to a whole number.','Count only full units.','Count whole units.']){
  for(const feedback of [undefined,'REGRESSION']){
   const text=prompt([...row.slice(0,4),goal],{feedback});
   assert.match(text,/Math\.floor/,goal);
   assert.match(text,/valueOfCase\(1\)/);
   assert.doesNotMatch(text,/Math\.ceil|assert\.equal\(valueOfCase\(1\)/);
   assert.ok(Buffer.byteLength(text)<=1900);
  }
 }
 for(const options of [{version:5},{different:'elsewhere'},{plan:'TESTS: multiple de huit'},
  {extra:'assert.equal(valueOfCase(1),0);\n'}])assert.doesNotMatch(prompt(row,options),/Math\.floor/);
 for(const goal of ['Ne pas compter les groupes complets.','Do not round down.','Never count full units.',
  'Arrondir au plus proche des groupes complets.','Arrondir vers le bas ou vers le haut.',
  'Compter les groupes complets. Toute unité entamée compte.','Count whole fractions.',
  'Round down unless the group is full.','Round to the nearest whole number.','The whole total is needed.']){
  assert.doesNotMatch(prompt([...row.slice(0,4),goal]),/Math\.(ceil|floor)/,goal);
 }
 for(const [params,expr,input] of [['qty','qty / 8','15'],['Math','Math / 8','16'],['qty','qty / 1','16']])
  assert.doesNotMatch(prompt([params,expr,input,'2',row[4]]),/Math\.floor/);
});

test('a zero lower bound on a difference exercises an actual underflow',()=>{
 const row=['limit,taken','limit - taken','20,7','13','Le solde doit rester à zéro si la demande dépasse la capacité. Sinon retourner la différence.'];
 for(const goal of [row[4],'Retourner zéro si la différence est négative.','Return zero if the difference is negative.']){
  const text=prompt([...row.slice(0,4),goal]);
  assert.match(text,/Math\.max/,goal);
  assert.match(text,/valueOfCase\(0,1\)/);
  assert.doesNotMatch(text,/assert.equal\(valueOfCase\(0,1\)/);
 }
 for(const goal of ['Ne pas retourner zéro si la différence est négative.',
  'It need not be non-negative.','Return zero if the difference is positive.', 'Retourner zéro si la demande dépasse la capacité.',
  'Retourner la différence si le solde dépasse zéro.', 'Conserver le résultat négatif.']){
  assert.doesNotMatch(prompt([...row.slice(0,4),goal]),/Math\.max/,goal);
 }
 for(const [params,expr] of [['limit,taken','taken - limit'],['limit,taken','limit + taken'],
  ['Math,taken','Math - taken'],['limit,Math','limit - Math']])
  assert.doesNotMatch(prompt([params,expr,'20,7','13',row[4]]),/Math\.max/);
});

test('after a rejected numeric expectation use the requested nonnegative property on a new input',()=>{
 const retry=prompt(cases[0],{feedback:'REGRESSION'});
 assert.match(retry,/use assert\.ok to check that valueOfCase\(0,1\) is nonnegative/);
 assert.doesNotMatch(prompt(cases[0]),/use assert\.ok/);
 assert.doesNotMatch(prompt(cases[0],{feedback:'REGRESSION',extra:'assert.ok(valueOfCase(0,1) >= 0);\n'}),/use assert\.ok/);
 assert.doesNotMatch(prompt(cases[1],{feedback:'REGRESSION'}),/use assert\.ok/);
});

test('guidance stays off for a different operation, conflicting scope, or unsafe interpolation',()=>{
 for(const [index,expr,goal] of [
  [0,'used-max'],[0,'max-used','Le solde peut être négatif.'],[0,'other(max)-used'],
  [1,'secs / count'],[1,'secs / 0'],[1,'secs / 60','Conserver les fractions.'],
  [2,'n > 30 ? 0 : 4'],[2,'n > 25 ? 0 : 4','Modifier le prix pour une autre catégorie.'],
  [4,'price','Conserver le prix unitaire.'],[4,'qty'],[3,'s.length + 0'],[3,'s.length > 0','Conserver les espaces.']
 ]){
  const row=[...cases[index]];row[1]=expr;if(goal)row[4]=goal;
  assert.ok(!prompt(row).includes('valueOfCase('+row[5]+')'),expr);
 }
});

test('a fallback limited to missing inputs calls for a distinct falsy value',()=>{
 const settings=[
  ['value,other','value || other','null,8','8','Conserver 0. Utiliser le repli uniquement quand la valeur est nulle ou indéfinie.','0,1'],
  ['flag,backup','flag||backup','true,false','true','Préserver false. Défaut seulement pour null ou undefined.','false,true'],
  ['label,alt','label||alt',"'abc','x'","'abc'",'Keep empty strings. Fall back only for null or undefined.',"'','x'"]
 ];
 for(const row of settings){
  const input='valueOfCase('+row[5]+')';
  for(const feedback of [undefined,'REGRESSION']){
   const text=prompt(row,{feedback});
   assert.ok(text.includes(input),row[4]);
   assert.match(text,/\?\?/);
   assert.ok(!text.includes('assert.equal('+input));
   assert.ok(Buffer.byteLength(text)<=1900);
  }
  assert.ok(!prompt(row,{version:5}).includes(input));
  assert.ok(!prompt(row,{plan:'TESTS: vérifier le comportement standard'}).includes(input));
  assert.ok(!prompt(row,{extra:'assert.equal('+input+',1);\n'}).includes('??'));
 }
 const base=settings[0];
 for(const [expr,goal,example] of [
  ['other||value'],['value&&other'],['value||1'],['value||use(other)'],
  [base[1],'Ne pas conserver 0. Repli uniquement pour null ou undefined.'],
  [base[1],'Conserver 0 même avec une autre valeur par défaut.'],
  [base[1],'Repli uniquement pour null ou undefined.'],
  [base[1],base[4],'getValue(),7']
 ]){
  const row=[...base];row[1]=expr;row[4]=goal??base[4];row[2]=example??base[2];
  assert.ok(!prompt(row).includes('??'),expr);
 }
});
