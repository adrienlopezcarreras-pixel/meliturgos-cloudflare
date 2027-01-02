// Local, read-only inventory. Unreachable from one build does not imply unused.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {basename} from 'node:path';
import {build} from 'esbuild';
import {onRequestGet as normal} from '../src/pages/mvp-interface-v3.js';
import {onRequestGet as professor} from '../src/pages/full-interface-v2.js';

const files=execFileSync('git',['ls-files','-z'],{encoding:'utf8'}).split('\0').filter(Boolean);
const checkpoints=files.filter(path=>/^[^/]*(checkpoint|handoff)[^/]*\.md$/i.test(path));
const sources=files.filter(path=>/^src\/.*\.[cm]?js$/.test(path));
const result=await build({entryPoints:['src/visual-final-entry.js'],bundle:true,format:'esm',
  platform:'browser',external:['node:*','cloudflare:*'],write:false,metafile:true,logLevel:'silent'});
const included=new Set(Object.keys(result.metafile.inputs));
const outside=sources.filter(path=>!included.has(path));
const refs=new Map([...checkpoints,...outside].map(file=>[file,[]]));
const byName=new Map();
for(const file of refs.keys()){
  const name=basename(file);
  if(!byName.has(name))byName.set(name,[]);
  byName.get(name).push(file);
}
const groups={};
for(const file of files.filter(path=>/\.(?:[cm]?js|ts|md|ps1|py|yml|sh|jsonc?)$/i.test(path))){
  if(file==='docs/w3/revue-technique-124.md')continue;
  const content=readFileSync(file,'utf8');
  for(const name of new Set(content.match(/[a-zA-Z0-9._-]+\.(?:[cm]?js|md)\b/g)||[])){
    for(const target of byName.get(name)||[])if(file!==target)refs.get(target).push(file);
  }
  if(file.startsWith('src/')&&file.endsWith('.js')){
    for(const match of content.matchAll(/^\s*(?:export\s+)?(?:async\s+)?function\s+(\w+)\s*\(/gm)){
      (groups[match[1]]??=[]).push(file);
    }
  }
}
function size(bytes){return {bytes:bytes.length,gzip:gzipSync(bytes).length};}
const pages={};
for(const [path,render] of [['/',normal],['/professor',professor]]){
  const res=await render();
  pages[path]={...size(Buffer.from(await res.arrayBuffer())),cache:res.headers.get('cache-control')};
}
const summary={pages,bundle:size(result.outputFiles[0].contents),modules:sources.length,outside:outside.length,
  noFilenameReference:outside.filter(file=>!refs.get(file).length).length,checkpoints:checkpoints.length,
  duplicates:Object.fromEntries(['codeConfig','saveState'].map(key=>[key,groups[key]||[]]))};
console.log(JSON.stringify(process.argv.includes('--details')?
  {summary,refs:Object.fromEntries(refs),repeatedNames:Object.fromEntries(Object.entries(groups).filter(([,v])=>v.length>1))}:summary,null,2));
