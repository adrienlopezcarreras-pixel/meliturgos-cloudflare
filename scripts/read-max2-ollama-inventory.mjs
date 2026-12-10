import {pathToFileURL} from 'node:url';

const ENDPOINT='http://127.0.0.1:11434/api/tags';
const MAX_BYTES=262144;
const NAME=/^[A-Za-z0-9_.:/-]{1,120}$/;
const DIGEST=/^(?:sha256:)?[a-f0-9]{64}$/;

// Local inventory only, not an attestation, safety review or owner grant.
export function sanitizeMax2Inventory(raw) {
  if(typeof raw!=='string'||raw.length>MAX_BYTES)throw Error('MAX2_INVENTORY_TOO_LARGE');
  const models=JSON.parse(raw)?.models;
  if(!Array.isArray(models)||models.length>512)throw Error('MAX2_INVENTORY_INVALID');
  const seen=new Set(),result=[];
  for(const entry of models){
    const name=entry?.name??entry?.model;
    if(typeof name!=='string'||!NAME.test(name)||/cloud/i.test(name))continue;
    if(seen.has(name.toLowerCase()))throw Error('MAX2_INVENTORY_DUPLICATE_MODEL');
    seen.add(name.toLowerCase());
    if((entry.name!==undefined&&entry.name!==name)||(entry.model!==undefined&&entry.model!==name)||
       typeof entry.digest!=='string'||!DIGEST.test(entry.digest))throw Error('MAX2_INVENTORY_INVALID_MANIFEST');
    result.push({name,model:name,digest:entry.digest.replace(/^sha256:/,'')});
  }
  return {models:result.sort((a,b)=>a.name.localeCompare(b.name))};
}

export async function readMax2OllamaInventory({fetchImpl=globalThis.fetch}={}) {
  const response=await fetchImpl(ENDPOINT,{method:'GET',redirect:'error',credentials:'omit',
    cache:'no-store',signal:AbortSignal.timeout(4000),headers:{accept:'application/json'}});
  if(!response.ok||!response.body)throw Error('MAX2_OLLAMA_INVENTORY_UNAVAILABLE');
  const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
  let bytes=0,raw='';
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      bytes+=value.byteLength;
      if(bytes>MAX_BYTES)throw Error('MAX2_INVENTORY_TOO_LARGE');
      raw+=decoder.decode(value,{stream:true});
    }
    raw+=decoder.decode();
    return sanitizeMax2Inventory(raw);
  }finally{try{await reader.cancel();}catch{}reader.releaseLock();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{process.stdout.write(JSON.stringify(await readMax2OllamaInventory(),null,2)+'\n');}
  catch(error){process.stderr.write('Inventaire local indisponible : '+error.message+'\n');process.exitCode=1;}
}
