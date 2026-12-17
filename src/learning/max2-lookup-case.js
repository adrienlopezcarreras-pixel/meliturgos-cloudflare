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
