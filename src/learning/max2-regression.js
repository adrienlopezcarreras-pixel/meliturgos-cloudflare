// LOCAL_ONLY paired editor. The model never supplies a path, a command,
// test file contents or a replacement for an existing assertion.
import {parse} from 'acorn';

const options={ecmaVersion:'latest',sourceType:'module',locations:true};
const fail=code=>{throw Object.assign(Error(code),{code});};
function assertion(node){
 if(node.type!=='ExpressionStatement'||node.expression.type!=='CallExpression')return false;
 const {callee,arguments:args}=node.expression;
 return (callee.name==='assert'||(callee.type==='MemberExpression'&&!callee.computed&&callee.object.name==='assert'&&
  /^(?:ok|equal|notEqual|strictEqual|notStrictEqual|deepEqual|notDeepEqual|deepStrictEqual|notDeepStrictEqual|match|doesNotMatch|throws|doesNotThrow)$/.test(callee.property.name)))&&args.length>0;
}
// Error messages and cosmetic formatting do not create a new scenario.
function signature(call){
 const name=call.callee.property?.name||'ok';
 const arity=name==='ok'||name==='doesNotThrow'?1:2;
 return JSON.stringify([name,call.arguments.slice(0,arity)],(key,v)=>
  ['loc','start','end','raw'].includes(key)?undefined:typeof v==='bigint'?String(v)+'n':v);
}

// Insert only after a complete, unique statement in a statement list. A
// matching string, a comment, an unbraced conditional or a partial line is
// not an insertion point. Preserve the exact original bytes.
export function regressionAnchors(source,{all=false}={}){
 let tree;
 try{tree=parse(source,options);}catch{return [];}
 const stack=[tree],rows=[];
 while(stack.length){
  const node=stack.pop();
  if(node.type==='Program'||node.type==='BlockStatement'){
   for(const s of node.body){
    if(!assertion(s))continue;
    const text=source.slice(s.start,s.end);
    const unique=text.length<=1900&&source.indexOf(text)===s.start&&source.indexOf(text,s.start+1)<0;
    if(!unique&&!all)continue;
    rows.push({text,unique,startLine:s.loc.start.line,endLine:s.loc.end.line,signature:signature(s.expression)});
   }
  }
  for(const value of Object.values(node)){
   if(Array.isArray(value)){for(const part of value)if(part?.type)stack.push(part);}
   else if(value?.type)stack.push(value);
  }
 }
 return rows.sort((a,b)=>a.startLine-b.startLine);
}

export function pairedLocalEdits(raw,request){
 const json=raw.trim().replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i,'$1');
 let data;
 try{data=JSON.parse(json);}catch{fail('MENTOR_JSON_INVALID');}
 const keys=['find','replace','add'];
 if(!data||Array.isArray(data)||Object.keys(data).length!==3||
   !keys.every(k=>typeof data[k]==='string'&&data[k].trim())||
   [...json.matchAll(/"(?:[^"\\]|\\.)*"\s*:/g)].length!==3)fail('MAX2_MENTOR_EXACT_EDITS_REQUIRED');
 const [code,test]=request.visible;
 const original=request.files.find(f=>f.path===test.path).content;
 const rows=regressionAnchors(original,{all:true});
 const target=rows.filter(r=>r.unique&&r.startLine>=test.startLine&&r.endLine<=test.endLine).at(-1);
 if(!target)fail('MENTOR_TEST_ANCHOR_REQUIRED');
 let body;
 try{body=parse(data.add,options).body;}catch{fail('MENTOR_CODE_SYNTAX_INVALID');}
 if(body.length!==1||!assertion(body[0])||body[0].expression.arguments.every(a=>a.type==='Literal')||
    body[0].start!==0||body[0].end!==data.add.length||
    rows.some(r=>r.signature===signature(body[0].expression)))fail('MENTOR_ADDITIVE_TEST_REQUIRED');
 const newline=original.includes('\r\n')?'\r\n':'\n';
 const indent=original.split('\n')[target.startLine-1].match(/^\s*/)[0];
 return {edits:[
  {path:code.path,find:data.find,replace:data.replace},
  {path:test.path,find:target.text,replace:target.text+newline+indent+data.add}
 ],tests:['test']};
}
