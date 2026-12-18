// LOCAL_ONLY paired editor. The model never supplies a path, a command,
// test file contents or a replacement for an existing assertion.
import {parse} from 'acorn';
import {contradictsFlagChange} from './max2-boolean-branches.js';

const options={ecmaVersion:'latest',sourceType:'module',locations:true};
const fail=code=>{throw Object.assign(Error(code),{code});};
function assertion(node){
 if(node.type!=='ExpressionStatement'||node.expression.type!=='CallExpression')return false;
 const {callee,arguments:args}=node.expression;
 return (callee.name==='assert'||(callee.type==='MemberExpression'&&!callee.computed&&callee.object.name==='assert'&&
  /^(?:ok|equal|notEqual|strictEqual|notStrictEqual|deepEqual|notDeepEqual|deepStrictEqual|notDeepStrictEqual|match|doesNotMatch|throws|doesNotThrow)$/.test(callee.property.name)))&&args.length>0;
}
// A new expectation for the exact call immediately above the insertion
// point adds no input coverage and can contradict a passing assertion.
const comparisons=new Set(['equal','strictEqual','deepEqual','deepStrictEqual','notEqual','notStrictEqual','notDeepEqual','notDeepStrictEqual']);
function comparisonInput(call){
 const [actual]=call.arguments;
 if(call.callee.property?.name==='ok'&&actual?.type==='BinaryExpression'&&
    ['>','>=','<','<='].includes(actual.operator)&&actual.left.type==='CallExpression')
  return canonical(actual.left);
 if(!comparisons.has(call.callee.property?.name))return null;
 if(actual?.type!=='CallExpression')return null;
 return canonical(actual);
}
// Error messages and cosmetic formatting do not create a new scenario.
function signature(call){
 const name=call.callee.property?.name||'ok';
 const arity=name==='ok'||name==='doesNotThrow'?1:2;
 return canonical([name,call.arguments.slice(0,arity)]);
}
function canonical(value){
 return JSON.stringify(value,(key,v)=>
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
    rows.push({text,unique,startLine:s.loc.start.line,endLine:s.loc.end.line,signature:signature(s.expression),input:comparisonInput(s.expression)});
   }
  }
  for(const value of Object.values(node)){
   if(Array.isArray(value)){for(const part of value)if(part?.type)stack.push(part);}
   else if(value?.type)stack.push(value);
  }
 }
 return rows.sort((a,b)=>a.startLine-b.startLine);
}

// Hints select an input. The model still supplies the change and the
// expectation, both checked independently against the inspected code.
function roundingRule(goal){
 if(/\b(?:pas|jamais|sans|sauf|not|never|avoid|unless|except|nearest|plus proche)\b/i.test(goal)||
    /\b(?:fraction|décim|decimal)/i.test(goal))return null;
 const up=/\b(?:toute?|chaque) [\p{L}-]{1,36} entamée? compte\b/iu.test(goal)||
  /\b(?:round up|(?:each|every) partial unit counts|arrondir(?: le quotient(?: [a-z_$]+ divisé par [a-z_$]+)?)? (?:à l['’]entier supérieur|vers le haut))\b/i.test(goal);
 const down=/\b(?:round down|arrondi(?:r|ssant)(?: le quotient(?: [a-z_$]+ divisé par [a-z_$]+)?)? (?:à l['’]entier inférieur|vers le bas))\b/i.test(goal);
 const full=/\b(?:compl(?:ets?|[eè]tes?)|full units|only whole|whole units only|count whole units)\b/i.test(goal);
 if(up&&!down&&!full&&!/\b(?:floor|inférieur|vers le bas)\b/i.test(goal))
  return {method:'ceil',tip:'Use Math.ceil. The new assertion must expect a whole number of units.'};
 if(!up&&(down||(full&&!/\barrondi/i.test(goal)))&&!/\b(?:ceil|supérieur|vers le haut)\b/i.test(goal))
  return {method:'floor',tip:'Use Math.floor. A partial group alone is less than one full group. The result must be an integer.'};
 return null;
}

function zeroLowerBound(goal){
 if(/\b(?:pas|sauf|not|avoid|unless|except)\b/i.test(goal))return false;
 if(/\b(?:jamais(?: être| devenir)? négatif|never negative|non-negative)\b/i.test(goal))return true;
 if(/\b(?:jamais|never)\b/i.test(goal))return false;
 return /\b(?:retourner zéro si la différence est négative|return zero if the difference is negative)\b/i.test(goal)||
  /\brester à zéro si [\p{L} ’'-]{1,60} dépasse la capacité[.,] sinon retourner la différence\b/iu.test(goal);
}

// V6 only. The objective may refine a generic boundary, never replace a
// concrete test requested in the approved plan. Do not put free text into
// generated code. The only candidates below come from the reviewed syntax.
export function boundaryObjective(goal,plan){
 if(typeof goal!=='string'||goal.length>1000||/[\r\n]/.test(goal)||
    typeof plan!=='string'||(plan.match(/^[ \t]*TESTS:/gim)||[]).length!==1||
    !/^TESTS:[ \t]*(?:cas limite|edge case|boundary case|test de régression|regression test|(?:cas|test) distinct qui échoue avant (?:le correctif|la correction))[.!]?[ \t]*$/im.test(plan))return null;
 return goal;
}
function secondsRestriction(fn,expr,goal){
 if(!goal||!/(?:toutes les secondes (?:sont (?:admises|autorisées|acceptées)|doivent)|(?:all|every) seconds? (?:must|are allowed))/i.test(goal)||
    /\b(?:sauf|except|hors|unless|pas|not|jamais)\b/i.test(goal)||fn.async||fn.generator||
    fn.params[0]?.type!=='Identifier'||expr.type!=='LogicalExpression'||expr.operator!=='&&')return false;
 const terms=[expr];
 let matches=0;
 while(terms.length){
  const node=terms.pop();
  if(node.type==='LogicalExpression'){
   if(node.operator!=='&&')return false;
   terms.push(node.left,node.right);
   continue;
  }
  const call=node.left,member=call?.callee;
  if(node.type==='BinaryExpression'&&node.operator==='==='&&node.right.value===0&&
     call?.type==='CallExpression'&&!call.arguments.length&&member.type==='MemberExpression'&&!member.computed&&
     member.object.type==='Identifier'&&member.object.name===fn.params[0].name&&member.property.name==='getUTCSeconds')matches++;
 }
 return matches===1;
}

// Only a complete, unambiguous implementation body can supply a target.
// Never source an identifier or a proposed edit from an earlier model reply.
export function reviewedReturn(visible,plan,boundary){
 if(!Array.isArray(visible)||visible.length!==2)return null;
 const source=visible[0]?.content;
 if(typeof source!=='string'||source.length>1900)return null;
 let tree;
 const comments=[];
 try{tree=parse(source,{...options,onComment:comments});}catch{return null;}
 if(tree.body.length!==1||comments.length)return null;
 const statement=tree.body[0];
 const decl=['ExportNamedDeclaration','ExportDefaultDeclaration'].includes(statement.type)?statement.declaration:statement;
 let body;
 if(decl?.type==='FunctionDeclaration')body=decl.body;
 else if(decl?.type==='ClassDeclaration'){
  const methods=decl.body.body.filter(m=>m.type==='MethodDefinition'&&m.kind==='method');
  if(methods.length!==1)return null;
  body=methods[0].value.body;
 }else return null;
 const candidate=body.body[0];
 if(body.body.length!==1||candidate.type!=='ReturnStatement'||!candidate.argument)return null;
 const text=source.slice(candidate.start,candidate.end);
 if(text.length>180||!/^return[ \t]+[^\r\n]+;$/.test(text)||source.indexOf(text)!==source.lastIndexOf(text))return null;
 const single=decl?.type==='FunctionDeclaration'&&decl.params.length===1;
 const allSeconds=single&&secondsRestriction(decl,candidate.argument,boundary);
 const input=single?midMinuteInput(visible[1]?.content,decl.id?.name,plan,allSeconds?boundary:null):null;
 return {find:text,input,...(allSeconds&&input?{allSeconds:true}:{})};
}

// For an explicit mid-minute check, vary only the seconds of a positive
// example already shown by Teacher. No date, expected value or test code is
// imported from a previous response. Unsupported examples get no suggestion.
function midMinuteInput(test,name,plan,boundary){
 if(!name||typeof test!=='string'||test.length>1900||typeof plan!=='string')return null;
 const scenario=boundary||plan.match(/^TESTS:[^\r\n]*/im)?.[0];
 if(!scenario||(!boundary&&!/\b(?:milieu (?:de la |d['’]une )?minute|mid-minute|middle of (?:the |a )?minute)\b/i.test(scenario)))return null;
 const clocks=[...scenario.matchAll(/\b(\d{1,2})[ \t]*(?:h[ \t]*(\d{2})?|:(\d{2}))\b/gi)];
 const minutes=[...scenario.matchAll(/\bminute[ \t]+(\d{1,2})\b/gi)];
 if(clocks.length>1||minutes.length>1||/\d:\d{2}:\d/.test(scenario))return null;
 const clock=clocks[0],hour=clock?.[1],minute=clock?.[2]??clock?.[3];
 const candidates=new Set();
 let checks;
 try{checks=parse(test,options).body.filter(assertion);}catch{return null;}
 for(const {expression} of checks){
  if(!['equal','strictEqual'].includes(expression.callee.property?.name))continue;
  const [actual,expected]=expression.arguments;
  if(expected?.type!=='Literal'||expected.value!==true||actual?.type!=='CallExpression'||
     actual.callee.type!=='Identifier'||actual.callee.name!==name||actual.optional||actual.arguments.length!==1)continue;
  const stamp=actual.arguments[0];
  if(stamp.type!=='NewExpression'||stamp.callee.type!=='Identifier'||stamp.callee.name!=='Date'||
     stamp.arguments.length!==1||stamp.arguments[0].type!=='Literal')continue;
  const value=stamp.arguments[0].value;
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:00Z$/.test(value)||
     !Number.isFinite(Date.parse(value))||new Date(value).toISOString()!==value.slice(0,-1)+'.000Z')continue;
  if((hour!==undefined&&Number(hour)!==Number(value.slice(11,13)))||
     (minute!==undefined&&Number(minute)!==Number(value.slice(14,16)))||
     (minutes.length&&Number(minutes[0][1])!==Number(value.slice(14,16))))continue;
  candidates.add(name+"(new Date('"+value.slice(0,-3)+"30Z'))");
 }
 if(candidates.size!==1)return null;
 const [input]=candidates;
 const key=canonical(parse(input,options).body[0].expression);
 return checks.some(s=>comparisonInput(s.expression)===key)?null:input;
}

// Only fixed values can enter the prompt. Require a matching primitive
// example and an explicit rule about both missing and valid inputs.
function fallbackCase(a,b,integer,goal){
 if(a.type!=='Literal'||b.type!=='Literal'||(a.value!==null&&typeof a.value!==typeof b.value)||
    /\b(?:pas|not|sauf|except|jamais|never|unless|invalid\w*)\b/i.test(goal)||
    !/\b(?:uniquement|seulement|only)\b[^.!?\n]{0,56}\bnulle? (?:ou|or) (?:undefined|indéfinie?)\b/i.test(goal)||
    !/\b(?:conserver|conservée?|préserver|préservée?|keep|preserve|valide?)(?!\p{L})/iu.test(goal))return null;
 if(typeof b.value==='boolean'&&/\bfalse\b/i.test(goal))return {args:'false,true',preserve:'false'};
 if(integer(b)&&/(?:\b(?:zero|zéro)\b|(?:^|[ \t])0\b(?![.,]\d))/i.test(goal))return {args:'0,1',preserve:'zero'};
 if(typeof b.value==='string'&&/(?:texte vide|chaîne vide|empty strings?)/i.test(goal))return {args:"'','x'",preserve:'the empty string'};
 return null;
}

// Contrast the common arithmetic operators using distinct positive values.
// 3+2, 3*2, 3-2 and 3/2 are all different. Supply only the inputs, never
// the expected answer, and let the duplicate check reject a known pair.
function arithmeticCase(fn,expr,goal,second){
 const [left,right]=fn.params;
 const operands=e=>e?.type==='BinaryExpression'&&e.left.type==='Identifier'&&
  e.right.type==='Identifier'&&e.left.name===left.name&&e.right.name===right.name;
 if(/\b(?:pas|jamais|sans|sauf|not|avoid|never|unless|except)\b/i.test(goal))return null;
 if(operands(expr)&&expr.operator==='+'&&
    /\b(?:ajouter [\p{L} ’'-]{1,56} autant de fois que|repeated addition)\b/iu.test(goal))
  return {args:'3,2',tip:'Repeated addition is multiplication. Use both parameters for the product.'};
 if(operands(expr)&&['+','-','*'].includes(expr.operator)&&
    /\b(?:produit|multipl(?:ier|y)|product|soustraire|subtract|somme|sum|ajouter|additionner|add)\b/i.test(goal))
  return {args:'3,2',tip:'Use both parameters. Check the new calculation with unequal operands.'};
 if(operands(expr)&&['>=','<='].includes(expr.operator)&&
    /\b(?:strictement (?:supérieur|inférieur)|strictly (?:greater|less))\b/i.test(goal))
  return {args:second+','+second,tip:'Use strict comparison. Check the equality boundary.'};
 if(second<=0||expr.type!=='CallExpression'||expr.optional||expr.arguments.length!==1||
    expr.callee.type!=='MemberExpression'||expr.callee.computed||expr.callee.optional||
    expr.callee.object.type!=='Identifier'||expr.callee.object.name!=='Math'||
    [left,right,fn.id].some(n=>n.name==='Math')||!operands(expr.arguments[0])||
    expr.arguments[0].operator!=='/')return null;
 const rule=roundingRule(goal);
 const previous=expr.callee.property.name;
 if(rule&&['round','ceil','floor'].includes(previous)&&rule.method!==previous)
  return {args:previous==='round'&&rule.method==='ceil'?'4,3':'3,2',tip:rule.tip};
 return null;
}

// Only suggest literal inputs for an operation visible in full. The objective
// selects a boundary, but cannot supply identifiers or text for the assertion.
function operationCase(fn,expr,[a,b],integer,goal){
 const [left,right]=fn.params;
 const direct=n=>n?.type==='Identifier'&&n.name===left.name;
 if(b&&expr.type==='LogicalExpression'&&expr.operator==='||'&&direct(expr.left)&&
    expr.right.type==='Identifier'&&expr.right.name===right.name)return fallbackCase(a,b,integer,goal);
 if(integer(a)&&integer(b)){
  if(expr.type==='BinaryExpression'&&expr.operator==='-'&&direct(expr.left)&&expr.right.name===right.name&&
     a.value>b.value&&b.value>=0&&fn.id.name!=='Math'&&left.name!=='Math'&&right.name!=='Math'&&
     zeroLowerBound(goal))
   return {args:'0,1',nonnegative:true,tip:'Clamp the difference at zero with Math.max.'};
  const contrast=arithmeticCase(fn,expr,goal,b.value);
  if(contrast)return contrast;
  if(direct(expr)&&a.value>0&&b.value===1&&/\b(?:multiplié(?:e)? par|multiplied by|multiply)\b/i.test(goal))
   return {args:a.value+',2',tip:'Use both parameters in the product.'};
 }
 if(b)return null;
 if(integer(a)&&a.value>=0&&expr.type==='BinaryExpression'&&expr.operator==='/'&&direct(expr.left)&&
    integer(expr.right)&&expr.right.value>1&&a.value%expr.right.value===0){
  // Zero and exact multiples cannot distinguish either rounding direction
  // from the original division. One is a nonmultiple of every such divisor.
  if(fn.id.name==='Math'||left.name==='Math')return null;
  const rule=roundingRule(goal);
  if(rule)return {args:'1',tip:rule.tip};
 }
 const cmp=expr.type==='ConditionalExpression'?expr.test:expr;
 if(cmp.type!=='BinaryExpression'||cmp.operator!=='>'||!integer(cmp.right))return null;
 if(integer(a)&&direct(cmp.left)){
  const limits=[...goal.matchAll(/(?:à partir de|at least)\s+(\d{1,6})\b(?![.,]\d)/gi)];
  if(limits.length===1&&Number(limits[0][1])===cmp.right.value)
   return {args:String(cmp.right.value),tip:'The threshold is inclusive. Check equality at the threshold.'};
 }
 if(a.type==='Literal'&&typeof a.value==='string'&&cmp.right.value===0&&cmp.left.type==='MemberExpression'&&
    !cmp.left.computed&&direct(cmp.left.object)&&cmp.left.property.name==='length'&&
    /uniquement d['’]espaces|whitespace[ -]only|only spaces/i.test(goal))
  return {args:"'   '",tip:'Trim whitespace before checking length.'};
 return null;
}

// A hint, never a generated assertion or a replacement for the validator.
// Use only a complete, small named function and an adjacent, literal example
// in the reviewed text. Guessing identifiers from partial lines is unsafe.
export function suggestRegressionInput(visible,plan,boundary){
 if(visible.length!==2||!plan||visible.some(f=>f.content.length>1900))return null;
 const [source,test]=visible.map(f=>f.content);
 let statements,checks;
 try{
  statements=parse(source,options).body;
  checks=parse(test,options).body.filter(assertion);
 }catch{return null;}
 const declaration=statements[0];
 const fn=declaration?.type==='ExportNamedDeclaration'?declaration.declaration:declaration;
 if(statements.length!==1||fn?.type!=='FunctionDeclaration'||fn.async||fn.generator||
    fn.body.body.length!==1||fn.params.length<1||fn.params.length>2||
    fn.params.some(p=>p.type!=='Identifier'))return null;
 const ret=fn.body.body[0];
 if(ret.type!=='ReturnStatement'||!ret.argument)return null;
 const find=source.slice(ret.start,ret.end);
 if(!/^return[ \t]+[\w$+*/().?:<>=!&|%, \t'"\[\]-]{1,64};$/.test(find)||
    source.indexOf(find)!==source.lastIndexOf(find))return null;
 const check=checks.at(-1)?.expression;
 if(!['equal','strictEqual'].includes(check?.callee.property?.name))return null;
 const call=check.arguments[0];
 if(call.type!=='CallExpression'||call.callee.type!=='Identifier'||call.callee.name!==fn.id.name||
    call.arguments.length!==fn.params.length||call.optional)return null;
 const spec=String(plan).match(/^TESTS:\s*([^\r\n]{1,180})$/m)?.[1];
 if(!spec)return null;
 const [a,b]=call.arguments;
 const integer=n=>n?.type==='Literal'&&Number.isSafeInteger(n.value)&&Math.abs(n.value)<1000000;
 let args,edge=false,lastPart=false,divisor=false;
 if(!b){
  const split=ret.argument.type==='MemberExpression'?ret.argument.object:null;
  const separator=split?.arguments?.[0]?.value;
  const upper=spec.match(/(?:supérieur(?:e)? à|au-delà de|above|greater than|>\s*)\s*(\d{1,6})\b/i);
  if(a.type==='Literal'&&typeof a.value==='string'&&split?.type==='CallExpression'&&
    split.callee.type==='MemberExpression'&&split.callee.object.name===fn.params[0].name&&
    !split.callee.computed&&split.callee.property.name==='split'&&split.arguments.length===1&&
    typeof separator==='string'&&/^[.:,/_-]$/.test(separator)&&
    /\b(?:derni(?:er|ère)|last)\b/i.test(boundary||plan)){
   // Two delimiters distinguish the second part from the last one.
   args="'"+['a','b','c'].join(separator)+"'";
   lastPart=true;
  }else if(upper&&(integer(a)||(a.type==='UnaryExpression'&&a.operator==='-'&&integer(a.argument))))
   args=String(Number(upper[1])+1);
  else if(a.type==='Literal'&&typeof a.value==='string'&&/^\d{1,12}$/.test(a.value)&&
    /invalid|non numéri|non.?numeric/i.test(spec)){
   args="'abc'";
   edge=true;
  }
  else if(a.type==='Literal'&&typeof a.value==='string'&&/^[a-zA-Z]{1,16}$/.test(a.value)&&
      (/majuscule|uppercase/i.test(spec)||(boundary&&/\b(?:minuscules?|lowercase)\b/i.test(boundary)&&
       !/majuscule|uppercase|conserver la casse|case.sensitive/i.test(boundary)&&
       ret.argument.type==='CallExpression'&&!ret.argument.arguments.length&&
       ret.argument.callee.type==='MemberExpression'&&!ret.argument.callee.computed&&
       ret.argument.callee.object.name===fn.params[0].name&&ret.argument.callee.property.name==='trim')))
   args="' "+a.value.toUpperCase()+" '";
 }else if(a.type==='Literal'&&a.value===null&&integer(b)&&/\b(?:zéro|zero|0)\b/i.test(spec)){
  args='0,'+b.value;
 }else if(a.type==='ArrayExpression'&&a.elements.length<=6&&a.elements.every(integer)&&integer(b)&&
    a.elements.length&&a.elements[0].value!==b.value&&/premi[eè]r|first/i.test(spec)){
  args=JSON.stringify(a.elements.map(v=>v.value))+','+a.elements[0].value;
 }else if(a.type==='Literal'&&b.type==='Literal'&&typeof a.value==='boolean'&&typeof b.value==='boolean'){
  args=a.value+','+!b.value;
 }else if(integer(a)&&integer(b)){
  const expr=ret.argument;
  if(boundary&&expr.type==='BinaryExpression'&&expr.left.name===fn.params[0].name&&expr.right.name===fn.params[1].name){
   if(['>','<','>=','<='].includes(expr.operator)&&
      /(?:supérieur|inférieur|greater|less) (?:ou égal|or equal)/i.test(boundary))args=b.value+','+b.value;
   if(expr.operator==='/'&&/\bdivis/i.test(boundary)&&
      [...boundary.matchAll(/\b([A-Za-z_]\w*)\s+(?:vaut|est|is)\s+(?:0|z[eé]ro)\b/gi)].some(m=>m[1]===expr.right.name)){
    args=a.value+',0';
    divisor=true;
    edge=true;
   }
  }
  // A requested boundary wins over a broad adjective like "positive".
  if(/\b(?:par|by)\s+(?:zéro|zero|0)\b/i.test(spec)){
   args=a.value+',0';
   edge=true;
  }
  else if(/égal|equal/i.test(spec))args=b.value+','+b.value;
  else if(/positi/i.test(spec)&&!/(?:négati|negati|zéro|zero|\b0\b)/i.test(spec))args=Math.max(1,a.value)+','+(b.value+1);
 }
 // A reviewed fallback rule takes priority over merely flipping the
 // second boolean, which leaves a truthy first argument unchanged.
 const probe=boundary&&(!args||ret.argument.type==='LogicalExpression')?
  operationCase(fn,ret.argument,[a,b],integer,boundary):null;
 if(probe)args=probe.args;
 if(!args)return null;
 const input=fn.id.name+'('+args+')';
 // Never propose a case already visible, regardless of spaces or quote style.
 let suggested;
 try{suggested=canonical(parse(input,options).body[0].expression);}catch{return null;}
 if(checks.some(s=>comparisonInput(s.expression)===suggested))return null;
 if(probe?.preserve)return {find,input,preserve:probe.preserve};
 return {find,input,...(edge?{edge:true}:{}),...(lastPart?{lastPart:true}:{}),...(divisor?{divisor:true}:{}),...(probe?{tip:probe.tip}:{}),...(probe?.nonnegative?{nonnegative:true}:{})};
}

// A message, a function object or an expression made only of constants
// cannot establish a regression. This filter does not replace running the test.
const globals=new Set(['undefined','Infinity','NaN','Math','String','Number','Boolean','BigInt','Array','JSON',
 'Object','Set','Map','RegExp','Date','Error','TypeError','parseInt','parseFloat','isNaN','isFinite','assert']);
function observesValue(node){
 if(!node)return false;
 switch(node.type){
 case 'Identifier':return !globals.has(node.name);
 case 'ThisExpression':return true;
 case 'Literal':case 'FunctionExpression':case 'ArrowFunctionExpression':case 'FunctionDeclaration':
 case 'ClassExpression':case 'ClassDeclaration':return false;
 case 'MemberExpression':return observesValue(node.object)||(node.computed&&observesValue(node.property));
 case 'Property':return observesValue(node.value)||(node.computed&&observesValue(node.key));
 case 'BinaryExpression':
  if(['==','===','!=','!=='].includes(node.operator)&&canonical(node.left)===canonical(node.right))return false;
  break;
 case 'LogicalExpression':
  if(node.left.type==='Literal'){
   const {value}=node.left;
   if((node.operator==='||'&&value)||(node.operator==='&&'&&!value)||(node.operator==='??'&&value!=null))return false;
  }
  break;
 }
 return Object.values(node).some(child=>Array.isArray(child)?
  child.some(part=>part?.type&&observesValue(part)):child?.type&&observesValue(child));
}

function meaningfulAssertion(call){
 const name=call.callee.property?.name||'ok';
 const args=call.arguments,[actual,expected]=args;
 if(args.some(a=>a.type==='SpreadElement'))return false;
 if(name==='throws'||name==='doesNotThrow'){
  if(args.length>3)return false;
  if(actual.type==='Identifier'||actual.type==='MemberExpression')return observesValue(actual);
  return ['ArrowFunctionExpression','FunctionExpression'].includes(actual.type)&&
   !actual.async&&!actual.generator&&observesValue(actual.body);
 }
 if(name==='ok'){
  if(args.length>2||['ObjectExpression','ArrayExpression','NewExpression'].includes(actual.type))return false;
  if(actual.type==='LogicalExpression'&&actual.right.type==='Literal'&&
     ((actual.operator==='||'&&actual.right.value)||(actual.operator==='&&'&&!actual.right.value)))return false;
 }else if(args.length<2||args.length>3||canonical(actual)===canonical(expected))return false;
 return observesValue(actual);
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
 if(body.length!==1||!assertion(body[0])||!meaningfulAssertion(body[0].expression)||
    body[0].start!==0||body[0].end!==data.add.length||
    rows.some(r=>r.signature===signature(body[0].expression)))fail('MENTOR_ADDITIVE_TEST_REQUIRED');
 const extra=body[0].expression;
 if(contradictsFlagChange(code.content,data,extra))fail('MENTOR_ADDITIVE_TEST_REQUIRED');
 if(target.input!==null&&target.input===comparisonInput(extra))fail('MENTOR_ADDITIVE_TEST_REQUIRED');
 const newline=original.includes('\r\n')?'\r\n':'\n';
 const indent=original.split('\n')[target.startLine-1].match(/^\s*/)[0];
 return {edits:[
  {path:code.path,find:data.find,replace:data.replace},
  {path:test.path,find:target.text,replace:target.text+newline+indent+data.add}
 ],tests:['test']};
}
