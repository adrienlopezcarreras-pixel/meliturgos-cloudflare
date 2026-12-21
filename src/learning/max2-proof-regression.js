// Structural admission for V7 proposals. Do not execute code from the model.
// Count only direct node:test assertions on the proposed diagnostic invoked
// with its production input. CI must still run the selected candidate test.
const named=(node,name)=>node?.type==='Identifier'&&node.name===name;
const member=(node,key)=>node?.type==='MemberExpression'&&!node.computed&&
 !node.optional&&named(node.property,key);
const keyOf=tree=>JSON.stringify(tree,(k,v)=>['start','end','raw'].includes(k)?undefined:
 typeof v==='bigint'?String(v)+'n':v);

function imports(module){
 const bindings=new Map();
 for(const statement of module.body){
  if(statement.type!=='ImportDeclaration')continue;
  const source=statement.source.value;
  for(const entry of statement.specifiers){
   const exported=entry.type==='ImportDefaultSpecifier'?'default':entry.imported?.name;
   if(source==='node:test'&&['default','test'].includes(exported))bindings.set(entry.local.name,'test');
   if(source==='node:assert/strict'&&['default','strict'].includes(exported)||
      source==='node:assert'&&exported==='strict')bindings.set(entry.local.name,'assert');
   if(source==='../src/capabilities/default-bus.js'&&exported==='createDefaultCapabilityBus')
    bindings.set(entry.local.name,'factory');
  }
 }
 return bindings;
}

function declarations(s,bindings,constants){
 if(s.type!=='VariableDeclaration'||s.kind!=='const')return false;
 for(const d of s.declarations){
  if(d.id.type!=='Identifier'||bindings.has(d.id.name))return false;
  const init=d.init;
  constants.set(d.id.name,init?.type==='Identifier'&&constants.has(init.name)?constants.get(init.name):init);
 }
 return true;
}

// The diagnostic needs an actor even with zero permissions. Complete only
// omitted arguments in a new test module, never replace an explicit context.
// An AUTH_REQUIRED denial is not a negative result from the handler.
const testContext="{owner:'max2-test',permissions:[]}";
function testActor(node){
 if(node?.type!=='ObjectExpression')return false;
 const seen=new Set();
 for(const p of node.properties){
  const key=p.key?.name??p.key?.value;
  if(p.type!=='Property'||p.kind!=='init'||p.computed||seen.has(key))return false;
  seen.add(key);
  if(key==='owner'){
   if(p.value.type!=='Literal'||typeof p.value.value!=='string'||!p.value.value.trim())return false;
  }else if(key!=='permissions'||p.value.type!=='ArrayExpression'||p.value.elements.length)return false;
 }
 return seen.has('owner');
}

function readCase(body,bindings,shared,id,success,refusal,missing){
 const constants=new Map(shared);
 const resolve=v=>v?.type==='Identifier'&&constants.has(v.name)?constants.get(v.name):v;
 function invocation(expression){
  const call=resolve(expression);
  if(call?.type!=='CallExpression'||call.optional||!member(call.callee,'execute')||![2,3].includes(call.arguments.length))return null;
  const [capability,input,actor]=call.arguments.map(resolve);
  if(capability?.type!=='Literal'||capability.value!==id||input?.type!=='ObjectExpression'||input.properties.length)return null;
  const factory=resolve(call.callee.object);
  if(factory?.type!=='CallExpression'||factory.optional||factory.callee.type!=='Identifier'||
     bindings.get(factory.callee.name)!=='factory'||factory.arguments.length>1)return null;
  const config=resolve(factory.arguments[0]);
  if(config!==undefined&&config.type!=='ObjectExpression')return null;
  const properties=config?.properties||[];
  if(properties.some(p=>p.type!=='Property'||p.computed||p.kind!=='init'))return null;
  const environments=properties.filter(p=>(p.key.name??p.key.value)==='env');
  if(environments.length>1)return null;
  if(call.arguments.length===3){
   if(!testActor(actor))return null;
  }else missing.add(call.arguments[1].end);
  const env=resolve(environments[0]?.value);
  return !env||env.type==='ObjectExpression'&&!env.properties.length?'empty':keyOf(env);
 }
 function check(statement){
  const expr=statement.expression;
  const awaited=expr.type==='AwaitExpression', call=awaited?expr.argument:expr;
  if(call.type!=='CallExpression'||call.optional)return;
  const fn=call.callee;
  if(fn.type!=='MemberExpression'||fn.optional||fn.computed||fn.object.type!=='Identifier'||
     bindings.get(fn.object.name)!=='assert')return;
  const [actual,expected]=call.arguments;
  if(awaited&&member(fn,'rejects')){
   let promise=resolve(actual);
   if(promise?.type==='ArrowFunctionExpression'&&!promise.params.length){
    promise=promise.body;
    if(promise.type==='BlockStatement'&&promise.body.length===1&&promise.body[0].type==='ReturnStatement')
     promise=promise.body[0].argument;
   }
   const source=invocation(promise);
   if(source)refusal.add(source);
   return;
  }
  const access=resolve(actual);
  if(access?.type==='AwaitExpression'&&(member(fn,'deepEqual')||member(fn,'deepStrictEqual'))&&
     expected?.type==='ObjectExpression'&&expected.properties.length===1){
   const p=expected.properties[0],source=invocation(access.argument);
   if(source&&!p.computed&&(p.key?.name??p.key?.value)==='ok'){
    if(p.value?.value===true)success.add(source);
    if(p.value?.value===false)refusal.add(source);
   }
   return;
  }
  if(!member(access,'ok'))return;
  const output=resolve(access.object);
  if(output?.type!=='AwaitExpression')return;
  const source=invocation(output.argument);
  if(!source)return;
  if(member(fn,'ok'))success.add(source);
  if((member(fn,'equal')||member(fn,'strictEqual'))&&expected?.type==='Literal'){
   if(expected.value===true)success.add(source);
   if(expected.value===false)refusal.add(source);
  }
 }
 for(const s of body){
  if(s.type==='ExpressionStatement')check(s);
  else if(!declarations(s,bindings,constants))return false;
 }
 return true;
}

export function proofRegressionSource(module,id,source){
 const missing=new Set();
 const bindings=imports(module),shared=new Map(),success=new Set(),refusal=new Set();
 for(const s of module.body){
  if(s.type==='ImportDeclaration'||declarations(s,bindings,shared))continue;
  const call=s.expression;
  if(s.type!=='ExpressionStatement'||call.type!=='CallExpression'||call.optional||
     call.callee.type!=='Identifier'||bindings.get(call.callee.name)!=='test'||
     call.arguments.length!==2||typeof call.arguments[0]?.value!=='string')return false;
  const fn=call.arguments[1];
  if(!['ArrowFunctionExpression','FunctionExpression'].includes(fn.type)||!fn.async||fn.generator||
     fn.id||fn.params.length>1||fn.params.some(p=>p.type!=='Identifier'||bindings.has(p.name)||shared.has(p.name))||
     fn.body.type!=='BlockStatement'||!readCase(fn.body.body,bindings,shared,id,success,refusal,missing))return false;
 }
 if(![...success].some(s=>[...refusal].some(r=>s!==r)))return false;
 // Acorn offsets are UTF-16 indices, as used by slice. Work backwards so
 // every insertion refers to the original bytes reviewed by the parser.
 for(const at of [...missing].sort((a,b)=>b-a))
  source=source.slice(0,at)+','+testContext+source.slice(at);
 return source;
}
