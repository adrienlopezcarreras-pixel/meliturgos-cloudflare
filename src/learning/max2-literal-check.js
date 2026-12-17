// Only reject contradictions we can establish from literal values. Never
// import or run a proposed module. Unknown is not evidence of success.
import {parse} from 'acorn';
const body=source=>parse(source,{ecmaVersion:'latest',sourceType:'module'}).body;
const numeric=n=>typeof n==='number'&&Number.isFinite(n);
function literal(n){
 if(n?.type==='Literal'&&(numeric(n.value)||['boolean','string'].includes(typeof n.value)))return n.value;
 if(n?.type==='UnaryExpression'&&n.operator==='-'&&n.argument.type==='Literal'&&numeric(n.argument.value))return -n.argument.value;
}
function value(n,params,depth=0){
 if(!n||depth>12)return;
 const next=child=>value(child,params,depth+1);
 if(n.type==='Identifier')return params.get(n.name);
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

function exactCheck(check){
 if(check?.type!=='CallExpression'||check.optional||check.callee.type!=='MemberExpression'||
    check.callee.object.name!=='assert'||check.callee.computed||!['equal','strictEqual'].includes(check.callee.property.name))return false;
 const [call,expected]=check.arguments;
 return call?.type==='CallExpression'&&call.callee.type==='Identifier'&&!call.optional&&literal(expected)!==undefined;
}

export function contradictsLiteralRegression(request,proposal,edit){
 const [code,test]=request.visible;
 const source=request.files.find(f=>f.path===code.path)?.content;
 const suite=request.files.find(f=>f.path===test.path)?.content;
 const change=proposal.changes.find(f=>f.path===code.path)?.content;
 if(!source||!suite||!change||[source,suite,change,edit.replace].some(s=>s.length>1900))return false;
 try{
  const extra=body(edit.replace.slice(edit.find.length))[0]?.expression;
  if(!exactCheck(extra))return false;
  const [call,expected]=extra.arguments;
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
  const before=result(original,call),after=result(proposed,call);
  if(before===undefined||after===undefined)return false;
  if(Object.is(before,literal(expected))||!Object.is(after,literal(expected)))return true;
  // A constant can satisfy the new example while breaking the original.
  for(const {expression} of tests){
   if(!exactCheck(expression))continue;
   const [existing,want]=expression.arguments;
   if(existing.callee.name!==call.callee.name)continue;
   const was=result(original,existing),now=result(proposed,existing);
   if(now!==undefined&&Object.is(was,literal(want))&&!Object.is(now,literal(want)))return true;
  }
  return false;
 }catch{return false;}
}
