import { parse } from 'acorn';

// Parse the downloaded script as data. Never execute it on the release runner.
// Require both links in the real transport. A comment or URL string is not a call.
function containsAwaitedCall(root, name, check) {
  const todo=[root];
  while(todo.length){
    const node=todo.pop();
    if(!node || typeof node!=='object')continue;
    if(node.type==='AwaitExpression'){
      const call=node.argument;
      if(call?.type==='CallExpression' && call.callee?.type==='Identifier'
         && call.callee.name===name && check(call.arguments))return true;
    }
    if(['FunctionDeclaration','FunctionExpression','ArrowFunctionExpression'].includes(node.type))continue;
    for(const child of Object.values(node)){
      if(Array.isArray(child))todo.push(...child);
      else if(child && typeof child==='object')todo.push(child);
    }
  }
  return false;
}

function property(object,key){
  if(object?.type!=='ObjectExpression')return null;
  let value=null;
  for(const entry of object.properties){
    if(entry.type!=='Property'||entry.computed)value=null;
    else if((entry.key.name??entry.key.value)===key)value=entry.value;
  }
  return value;
}

function chatPost([url,options]){
  const body=property(options,'body');
  return url?.type==='Literal' && url.value==='/api/chat'
    && property(options,'method')?.value==='POST'
    && body?.type==='CallExpression' && body.callee.type==='MemberExpression'
    && !body.callee.computed && body.callee.object?.name==='JSON'
    && body.callee.property?.name==='stringify'
    && property(body.arguments[0],'stream')?.value===true;
}

export function hasNormalChatTransport(source){
  if(typeof source!=='string'||!source.length)return false;
  try{
    const {body}=parse(source,{ecmaVersion:'latest',sourceType:'script'});
    const named=name=>body.filter(n=>n.type==='FunctionDeclaration' && n.id?.name===name);
    const queue=named('pumpQueue'), transport=named('melChatFetch');
    return queue.length===1 && transport.length===1
      && containsAwaitedCall(queue[0].body,'melChatFetch',args=>args.length>0)
      && containsAwaitedCall(transport[0].body,'fetch',chatPost);
  }catch{return false;}
}
