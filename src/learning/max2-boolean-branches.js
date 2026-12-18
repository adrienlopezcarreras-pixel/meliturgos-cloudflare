// A narrow evaluator for status helpers. Only boolean inputs, ordered
// guards and literal strings are understood. Never execute proposed code.
import {parse} from 'acorn';

const options={sourceType:'module',ecmaVersion:'latest'};
const name=n=>n?.type==='Identifier'&&/^[A-Za-z_]\w{0,63}$/.test(n.name)&&n.name!=='__proto__'?n.name:null;
const status=n=>n?.type==='Literal'&&typeof n.value==='string'&&/^[A-Za-z0-9_-]{1,48}$/.test(n.value);

export function flagFunction(source){
 if(typeof source!=='string'||source.length>1900)return null;
 const comments=[];
 let body;
 try{body=parse(source,{...options,onComment:comments}).body;}catch{return null;}
 const fn=body[0]?.declaration;
 if(comments.length||body.length!==1||body[0].type!=='ExportNamedDeclaration'||
    fn?.type!=='FunctionDeclaration'||fn.async||fn.generator||fn.params.length!==1||!name(fn.id))return null;
 let [param]=fn.params;
 if(param.type==='AssignmentPattern'&&param.right.type==='ObjectExpression'&&!param.right.properties.length)param=param.left;
 if(param.type!=='ObjectPattern')return null;
 const defaults=new Map();
 for(const p of param.properties){
  const key=name(p.key);
  if(!key||!p.shorthand||p.computed||defaults.has(key))return null;
  const fallback=p.value.type==='AssignmentPattern'?p.value.right:null;
  if(name(p.value.left||p.value)!==key||fallback&&(fallback.type!=='Literal'||typeof fallback.value!=='boolean'))return null;
  defaults.set(key,fallback?.value);
 }
 const statements=fn.body.body,guards=[];
 const last=statements.at(-1);
 if(last?.type!=='ReturnStatement')return null;
 for(const s of statements.slice(0,-1)){
  const negative=s.test?.type==='UnaryExpression'&&s.test.operator==='!';
  const key=name(negative?s.test.argument:s.test);
  if(s.type!=='IfStatement'||s.alternate||!defaults.has(key)||s.consequent.type!=='ReturnStatement'||
     !status(s.consequent.argument))return null;
  guards.push({key,when:!negative,statement:s.consequent,value:s.consequent.argument});
 }
 const end=last.argument;
 if(end?.type==='ConditionalExpression'){
  const key=name(end.test);
  if(!defaults.has(key)||!status(end.consequent)||!status(end.alternate))return null;
  guards.push({key,when:true,statement:last,value:end.consequent},{key,when:false,statement:last,value:end.alternate});
 }else if(status(end))guards.push({key:null,statement:last,value:end});
 else return null;
 function select(values){
  for(const guard of guards){
   if(guard.key===null)return guard;
   const value=values.get(guard.key)??defaults.get(guard.key);
   if(value===undefined)return null;
   if(value===guard.when)return guard;
  }
  return null;
 }
 return {id:fn.id.name,select,defaults};
}

export function flagExample(fn,check){
 if(check?.type!=='CallExpression'||check.optional||check.callee.computed||name(check.callee.object)!=='assert'||
    !['equal','strictEqual'].includes(name(check.callee.property))||check.arguments.length!==2)return null;
 const [call,expected]=check.arguments;
 if(call.type!=='CallExpression'||call.optional||name(call.callee)!==fn.id||call.arguments.length!==1||
    !status(expected)||call.arguments[0].type!=='ObjectExpression')return null;
 const values=new Map();
 for(const p of call.arguments[0].properties){
  const key=name(p.key);
  if(p.computed||!fn.defaults.has(key)||values.has(key)||p.value?.type!=='Literal'||typeof p.value.value!=='boolean')return null;
  values.set(key,p.value.value);
 }
 const selected=fn.select(values);
 return selected?{selected,expected:expected.value}:null;
}

// Only a contradiction on the exact edited function can refuse an assertion.
// Unknown inputs still require independent tests, never a fabricated pass.
export function contradictsFlagChange(source,{find,replace},check){
 if(!source.includes(find)||source.indexOf(find)!==source.lastIndexOf(find))return false;
 const before=flagFunction(source);
 if(!before)return false;
 const first=flagExample(before,check);
 if(!first)return false;
 const after=flagFunction(source.replace(find,()=>replace));
 if(after?.id!==before.id)return false;
 const second=flagExample(after,check);
 return !!second&&(first.selected.value.value===first.expected||second.selected.value.value!==second.expected);
}
