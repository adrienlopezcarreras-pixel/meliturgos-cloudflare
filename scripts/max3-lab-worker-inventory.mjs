// Offline staging for the one-shot inference worker. No runtime import,
// install, network, credentials, permissions, approval or database mutation.
import {parse,version as acornVersion} from 'acorn';
import {createHash} from 'node:crypto';
import {isBuiltin} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {basename,dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {lstatSync,realpathSync,openSync,fstatSync,readFileSync,closeSync,mkdirSync,writeFileSync,constants} from 'node:fs';

const entries=['scripts/max3-lab-command-worker.mjs','scripts/max3-lab-mission-provision.mjs'];
const schema='mel.max3.lab-worker-code.v1';
const hash=b=>createHash('sha256').update(b).digest('hex');
const fail=code=>{throw new Error('MAX3_LAB_WORKER_INVENTORY_'+code);};
const allowed=/^(?:src|scripts)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.m?js$/;
const winReserved=/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const valid=p=>allowed.test(p)&&!p.split('/').some(s=>winReserved.test(s));
const canonical=p=>realpathSync.native(p)===p;
const entryPackage=Buffer.from('{"type":"module"}','utf8');
function directory(path){
  if(!lstatSync(path).isDirectory()||!canonical(path))fail('DIRECTORY_REFUSED');
}
function readSource(root,path){
  if(!valid(path))fail('PATH_REFUSED');
  const full=join(root,...path.split('/'));
  if(!canonical(full))fail('PATH_REFUSED');
  for(let dir=dirname(full);dir!==root;dir=dirname(dir))directory(dir);
  const old=lstatSync(full,{bigint:true});
  if(!old.isFile()||old.nlink!==1n||old.size<1n||old.size>33554432n)fail('FILE_REFUSED');
  const fd=openSync(full,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
  try{
    const before=fstatSync(fd,{bigint:true});
    const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs&&a.nlink===b.nlink;
    if(!before.isFile()||!same(old,before))fail('FILE_CHANGED');
    const bytes=readFileSync(fd);
    if(bytes.length!==Number(before.size)||!same(before,fstatSync(fd,{bigint:true}))||!same(before,lstatSync(full,{bigint:true})))fail('FILE_CHANGED');
    if(!canonical(full))fail('FILE_CHANGED');
    return bytes;
  }finally{closeSync(fd);}
}
function staticDependencies(root,path,bytes){
  const source=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  const ast=parse(source,{ecmaVersion:'latest',sourceType:'module'});
  const dependencies=[];
  for(const node of ast.body){
    if(!['ImportDeclaration','ExportNamedDeclaration','ExportAllDeclaration'].includes(node.type)||!node.source)continue;
    const spec=node.source.value;
    if(typeof spec!=='string')fail('IMPORT_REFUSED');
    if(spec.startsWith('node:')&&isBuiltin(spec))continue;
    // No implicit extensions, bare packages, URLs, query/fragment or aliases.
    if(!/^\.\.?\/[A-Za-z0-9_./-]+\.m?js$/.test(spec)||spec.includes('//'))fail('IMPORT_REFUSED');
    const absolute=resolve(root,dirname(path),spec);
    const target=relative(root,absolute).split(sep).join('/');
    if(!valid(target))fail('IMPORT_REFUSED');
    dependencies.push(target);
  }
  return dependencies;
}
// Only the static import graph of the exact worker entry. Optional dynamic
// imports in generic MEL modules are intentionally NOT staged; encountering
// one outside this supported inference path must fail, not resolve ambient
// dependencies. A separate qualification would be needed to extend the lane.
export function collectLabWorkerInventory(sourceRoot){
  if(acornVersion!=='8.15.0'||typeof sourceRoot!=='string'||!isAbsolute(sourceRoot)||resolve(sourceRoot)!==sourceRoot)fail('SOURCE_REFUSED');
  directory(sourceRoot);
  const files=new Map([['package.json',Buffer.from(entryPackage)]]);
  const seen=new Set(),pending=[...entries];
  let total=entryPackage.length;
  while(pending.length){
    const path=pending.pop();
    if(files.has(path))continue;
    if(files.size>=4096||seen.has(path.toLowerCase()))fail('GRAPH_REFUSED');
    seen.add(path.toLowerCase());
    const bytes=readSource(sourceRoot,path);
    total+=bytes.length;
    if(total>64*1024*1024)fail('GRAPH_REFUSED');
    files.set(path,bytes);
    pending.push(...staticDependencies(sourceRoot,path,bytes));
  }
  // The Git and review contracts parse the proposed edit with a dynamic
  // import. Stage only the exact Acorn ESM build, never a dependency tree.
  if(files.has('scripts/max3-lab-git-signer.mjs')){
    const parser=readFileSync(fileURLToPath(import.meta.resolve('acorn')));
    if(hash(parser)!=='b4c8c70200e72bae33cf1085e0ecb1e792c1b6924ed50cab817caf14f51bb249')
      fail('PARSER_REFUSED');
    const manifest=Buffer.from('{"name":"acorn","type":"module","exports":"./acorn.mjs"}');
    if(files.size+2>4096||total+parser.length+manifest.length>64*1024*1024)fail('GRAPH_REFUSED');
    files.set('node_modules/acorn/package.json',manifest);
    files.set('node_modules/acorn/acorn.mjs',parser);
  }
  const paths=[...files.keys()].sort();
  const inventoryBytes=Buffer.from(JSON.stringify({schema,files:paths.map(path=>({path,sha256:hash(files.get(path))}))}),'utf8');
  if(inventoryBytes.length>1048576)fail('GRAPH_REFUSED');
  return {files,inventoryBytes,inventorySha256:hash(inventoryBytes)};
}
// Create exactly one fresh staging directory, outside the immutable source.
// No overwrite, recovery, permissions, execution or copying of a checkout.
export function stageLabWorkerInventory(sourceRoot,outputRoot){
  if(typeof outputRoot!=='string'||!isAbsolute(outputRoot)||resolve(outputRoot)!==outputRoot||
     relative(sourceRoot,outputRoot)===''||(!relative(sourceRoot,outputRoot).startsWith('..'+sep)&&relative(sourceRoot,outputRoot)!=='..'&&!isAbsolute(relative(sourceRoot,outputRoot))))fail('OUTPUT_REFUSED');
  directory(dirname(outputRoot));
  if(!/^[A-Za-z0-9_-]+$/.test(basename(outputRoot))||winReserved.test(basename(outputRoot)))fail('OUTPUT_REFUSED');
  const bundle=collectLabWorkerInventory(sourceRoot);
  mkdirSync(outputRoot,{mode:0o700});
  const code=join(outputRoot,'code');mkdirSync(code,{mode:0o700});
  for(const [path,bytes] of bundle.files){
    const target=join(code,...path.split('/'));
    mkdirSync(dirname(target),{recursive:true,mode:0o700});
    writeFileSync(target,bytes,{flag:'wx',mode:0o600});
  }
  writeFileSync(join(outputRoot,'code-inventory.json'),bundle.inventoryBytes,{flag:'wx',mode:0o600});
  // Confirm exact staged bytes independently; failed staging stays ambiguous.
  for(const [path,bytes] of bundle.files){
    const copied=readFileSync(join(code,...path.split('/')));
    if(hash(copied)!==hash(bytes))fail('COPY_REFUSED');
  }
  return {schema,files:bundle.files.size,inventory_sha256:bundle.inventorySha256};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    if(process.argv.length!==4)fail('ARGUMENT_REFUSED');
    console.log(JSON.stringify(stageLabWorkerInventory(process.argv[2],process.argv[3])));
  }catch{process.stderr.write('MAX3_LAB_WORKER_INVENTORY_REFUSED\n');process.exitCode=2;}
}
