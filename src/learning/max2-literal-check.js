// Only reject contradictions we can establish from literal values. Never
// import or run a proposed module. Unknown is not evidence of success.
import {parse} from 'acorn';
const body=source=>parse(source,{ecmaVersion:'latest',sourceType:'module'}).body;
const numeric=n=>typeof n==='number'&&Number.isFinite(n);
function literal(n){
 if(n?.type==='Literal'&&(n.value===null||numeric(n.value)||['boolean','string'].includes(typeof n.value)))return n.value;
 if(n?.type==='UnaryExpression'&&n.operator==='-'&&n.argument.type==='Literal'&&numeric(n.argument.value))return -n.argument.value;
}
function value(n,params,depth=0){
 if(!n||depth>12)return;
 const next=child=>value(child,params,depth+1);
 if(n.type==='Identifier')return params.get(n.name);
 if(n.type==='LogicalExpression'){
  const left=next(n.left);
  // undefined denotes an unknown expression. Only a literal null is
  // known to select the fallback of a nullish coalescing expression.
  if(left===undefined)return;
  if(n.operator==='??')return left===null?next(n.right):left;
  if(n.operator==='||')return left||next(n.right);
  if(n.operator==='&&')return left&&next(n.right);
 }
 if(n.type==='BinaryExpression'){
  const a=next(n.left),b=next(n.right);
  if(!numeric(a)||!numeric(b))return;
  switch(n.operator){
   case '+':return a+b;
   case '-':return a-b;
   case '*':return a*b;
   case '/':return b===0?undefined:a/b;
   case '>':return a>b;
   case '>=':return a>=b;
   case '<':return a<b;
   case '<=':return a<=b;
   case '===':return a===b;
  }
 }
 if(n.type==='ConditionalExpression'){
  const test=next(n.test);
  if(typeof test==='boolean')return next(test?n.consequent:n.alternate);
 }
 if(n.type==='MemberExpression'&&!n.computed&&n.property.name==='length'){
  const text=next(n.object);
  if(typeof text==='string')return text.length;
 }
 if(n.type==='CallExpression'&&n.callee.type==='MemberExpression'&&!n.callee.computed){
  const {object,property}=n.callee;
  if(property.name==='trim'&&!n.arguments.length){
   const text=next(object);
   if(typeof text==='string')return text.trim();
  }
  if(object.name==='Math'&&!params.has('Math')&&n.arguments.length<=2){
   const args=n.arguments.map(next);
   if(!args.every(numeric))return;
   if(property.name==='floor'&&args.length===1)return Math.floor(args[0]);
   if(property.name==='ceil'&&args.length===1)return Math.ceil(args[0]);
   if(property.name==='max'&&args.length===2)return Math.max(args[0],args[1]);
  }
 }
 return literal(n);
}
function result(statements,call){
 const fn=statements[0]?.declaration;
 if(statements.length!==1||statements[0].type!=='ExportNamedDeclaration'||fn?.type!=='FunctionDeclaration'||
    fn.async||fn.generator||fn.id.name!==call.callee.name||fn.id.name==='Math'||fn.params.length!==call.arguments.length||
    fn.params.some(p=>p.type!=='Identifier')||fn.body.body.length!==1||fn.body.body[0].type!=='ReturnStatement')return;
 const args=call.arguments.map(literal);
 if(args.includes(undefined))return;
 return value(fn.body.body[0].argument,new Map(fn.params.map((p,i)=>[p.name,args[i]])));
}

// With the verified node:assert/strict import all these methods use
// Object.is for primitive values, including signed zero.
const equalMethods=new Set(['equal','strictEqual','deepEqual','deepStrictEqual']);
const unequalMethods=new Set(['notEqual','notStrictEqual','notDeepEqual','notDeepStrictEqual']);
function literalCheck(check){
 if(check?.type!=='CallExpression'||check.optional||check.arguments.some(a=>a.type==='SpreadElement'))return null;
 const {callee}=check;
 const method=callee.type==='Identifier'&&callee.name==='assert'?'ok':
  callee.type==='MemberExpression'&&!callee.computed&&callee.object.name==='assert'?callee.property.name:null;
 const [actual,expected]=check.arguments;
 const comparison=method==='ok'&&actual?.type==='BinaryExpression';
 const call=comparison?actual.left:actual;
 if(call?.type!=='CallExpression'||call.callee.type!=='Identifier'||call.optional)return null;
 if(comparison){
  const right=literal(actual.right);
  if(right===undefined)return null;
  // JavaScript strict equality considers -0 and 0 equal.
  if(actual.operator==='==='||actual.operator==='!==')
   return {call,passes:n=>n===undefined?undefined:(n===right)===(actual.operator==='===')};
  if(!numeric(right)||!['>','>=','<','<='].includes(actual.operator))return null;
  // Reuse the same primitive comparison rules without invoking the function.
  return {call,passes:n=>numeric(n)?value({...actual,left:{type:'Literal',value:n}},new Map()):undefined};
 }
 if(method==='ok')return {call,passes:n=>n===undefined?undefined:Boolean(n)};
 const positive=equalMethods.has(method),target=literal(expected);
 if((!positive&&!unequalMethods.has(method))||target===undefined)return null;
 return {call,passes:n=>n===undefined?undefined:Object.is(n,target)===positive};
}

export function contradictsLiteralRegression(request,proposal,edit){
 const [code,test]=request.visible;
 const source=request.files.find(f=>f.path===code.path)?.content;
 const suite=request.files.find(f=>f.path===test.path)?.content;
 const change=proposal.changes.find(f=>f.path===code.path)?.content;
 if(!source||!suite||!change||[source,suite,change,edit.replace].some(s=>s.length>1900))return false;
 try{
  const extra=body(edit.replace.slice(edit.find.length))[0]?.expression;
  const check=literalCheck(extra);
  if(!check)return false;
  const {call,passes}=check;
  const tests=body(suite);
  if(tests.some(t=>!['ImportDeclaration','ExpressionStatement'].includes(t.type)))return false;
  const imports=tests.filter(t=>t.type==='ImportDeclaration');
  const relative='../'.repeat(test.path.split('/').length-1)+code.path;
  if(imports.length!==2||
     !imports.some(t=>t.source.value==='node:assert/strict'&&t.specifiers.length===1&&
      t.specifiers[0].type==='ImportDefaultSpecifier'&&t.specifiers[0].local.name==='assert')||
     !imports.some(t=>t.source.value===relative&&t.specifiers.length===1&&t.specifiers[0].type==='ImportSpecifier'&&
      t.specifiers[0].imported.name===call.callee.name&&t.specifiers[0].local.name===call.callee.name))return false;
  const original=body(source),proposed=body(change);
  const before=passes(result(original,call)),after=passes(result(proposed,call));
  // Either proof stands on its own. If one result is unknown, still
  // check the other and preserve all provably passing examples.
  if(before===true||after===false)return true;
  // A constant can satisfy the new example while breaking the original.
  for(const {expression} of tests){
   const existing=literalCheck(expression);
   if(existing?.call.callee.name!==call.callee.name)continue;
   if(existing.passes(result(original,existing.call))===true&&
      existing.passes(result(proposed,existing.call))===false)return true;
  }
  return false;
 }catch{return false;}
}
