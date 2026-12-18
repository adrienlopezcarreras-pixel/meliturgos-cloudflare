import {flagFunction,flagExample} from './max2-boolean-branches.js';
import {parse} from 'acorn';
import {reviewedReturn} from './max2-regression.js';

const options={sourceType:'module',ecmaVersion:'latest'};
const emptyObject=node=>node?.type==='ObjectExpression'&&!node.properties.length;
const identifier=node=>node?.type==='Identifier'?node.name:null;
function parameter(node,valid){
 if(node.type==='AssignmentPattern'&&valid(node.right))node=node.left;
 return identifier(node);
}
function lookup(fn){
 const table=parameter(fn.params[0],emptyObject);
 const key=parameter(fn.params[1],n=>n.type==='Literal'&&n.value==='');
 const result=fn.body.body[0].argument;
 if(!table||!key||result?.type!=='LogicalExpression'||!['??','||'].includes(result.operator))return false;
 let read=result.left.type==='ChainExpression'?result.left.expression:result.left;
 while(read?.type==='MemberExpression'&&!read.computed)read=read.object;
 if(read?.type!=='MemberExpression'||!read.computed||identifier(read.object)!==table)return false;
 const index=read.property;
 return identifier(index)===key||(index.type==='CallExpression'&&!index.optional&&identifier(index.callee)==='String'&&
  index.arguments.length===1&&identifier(index.arguments[0])===key);
}
function example(statement,name){
 const check=statement.type==='ExpressionStatement'?statement.expression:null;
 if(check?.type!=='CallExpression'||check.optional||check.callee.computed||identifier(check.callee.object)!=='assert'||
    !['equal','strictEqual'].includes(identifier(check.callee.property)))return null;
 const call=check.arguments[0];
 if(call?.type!=='CallExpression'||call.optional||identifier(call.callee)!==name||call.arguments.length!==2)return null;
 return call.arguments;
}

// A rejected example can be varied without reusing any response. Only a
// complete lookup and an existing direct assertion supply the call shape.
// Neither the expected value nor the replacement comes from this helper.
export function missingKeyCase(visible,plan,goal){
 if(!plan||!/\b(?:inconnue?s?|absente?s?|introuvables?|manquante?s?|unknown|missing)\b/i.test(goal))return null;
 const target=reviewedReturn(visible,plan);
 if(!target||typeof visible[1]?.content!=='string'||visible[1].content.length>1900)return null;
 let statement,tests;
 try{
  [statement]=parse(visible[0].content,options).body;
  tests=parse(visible[1].content,options).body;
 }catch{return null;}
 const fn=statement.declaration||statement;
 if(fn.type!=='FunctionDeclaration'||fn.async||fn.generator||fn.params.length!==2||!lookup(fn))return null;
 const name=identifier(fn.id);
 if(!name||!/^[A-Za-z_$][\w$]{0,63}$/.test(name))return null;
 const calls=tests.map(t=>example(t,name)).filter(Boolean);
 const args=example(tests.at(-1)||{},name);
 if(!args||args[1].type!=='Literal'||typeof args[1].value!=='string'||
    !['Identifier','MemberExpression','ObjectExpression'].includes(args[0].type))return null;
 if(calls.some(([table,key])=>emptyObject(table)&&key.value==='missing'))return null;
 return {find:target.find,input:name+"({}, 'missing')"};
}

// Identify only the selected branch, never a replacement or expected
// value. A previous guard must be inactive under the reviewed defaults.
export function directFlagCase(visible,plan,goal){
 if(!Array.isArray(visible)||visible.length!==2||visible.some(v=>typeof v?.content!=='string'||v.content.length>1900)||
    typeof goal!=='string'||goal.length>1000||/[\r\n]|\b(?:not|pas|never|jamais|sauf|unless|except)\b/i.test(goal))return null;
 const match=goal.match(/\b(?:si|if|when) +([A-Za-z_]\w{0,63}) +(?:vaut|est|is) +(true|false)(?= *[,.:]| *$)/i);
 if(!match||(goal.match(/\b(?:true|false)\b/gi)||[]).length!==1)return null;
 const flag=match[1],value=match[2].toLowerCase()==='true';
 const testGoal=String(plan).match(/^TESTS: *([^\r\n]{1,120})$/m)?.[1];
 if(!['cas limite','edge case','cas direct pour '+flag,'test '+flag].includes(testGoal))return null;
 const source=visible[0].content,fn=flagFunction(source);
 const target=fn?.select(new Map([[flag,value]]));
 if(target?.key!==flag||target.when!==value)return null;
 let tests;
 try{tests=parse(visible[1].content,options).body;}catch{return null;}
 if(!tests.length||!tests.every(t=>{
  const sample=flagExample(fn,t.expression);
  return sample&&sample.selected!==target&&sample.selected.value.value===sample.expected;
 }))return null;
 const {statement,value:literal}=target;
 const find=source.slice(statement.start,statement.end);
 if(!find.endsWith(';')||/[\r\n]/.test(find)||source.indexOf(find)!==source.lastIndexOf(find)||
    source.indexOf(literal.raw)!==source.lastIndexOf(literal.raw))return null;
 const input=fn.id+'({'+flag+': '+value+'})';
 if(statement.argument===literal)return {find,input};
 return {find,input,template:source.slice(statement.start,literal.start)+'...'+source.slice(literal.end,statement.end)};
}
