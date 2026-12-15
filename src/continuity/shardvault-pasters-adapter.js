// Pasters.io public API: https://pasters.io/ (raw upload, GET /<id>, DELETE /d/<token>).
// Never retry a rate-limited write or follow a redirect with payloads/deletion capabilities.
const ORIGIN='https://pasters.io';
export const PASTERS_MAX_ENCODED_BYTES=658503; // largest successful synthetic Windows probe
export const PASTERS_MAX_RAW_BYTES=493877;
function locator(value,deleteLink=false){
  let u;try{u=new URL(String(value||'').trim(),ORIGIN);}catch{throw new Error('PASTERS_LOCATOR_INVALID');}
  const path=deleteLink?/^\/d\/[A-Za-z0-9_-]+$/:/^\/[A-Za-z0-9_-]+$/;
  if(u.origin!==ORIGIN||u.username||u.password||u.search||u.hash||!path.test(u.pathname))throw new Error('PASTERS_LOCATOR_INVALID');
  return u.href;
}
async function request(url,options){
  const c=new AbortController(),timer=setTimeout(()=>c.abort(),20000);
  try{return await fetch(url,{...options,redirect:'manual',signal:c.signal});}
  finally{clearTimeout(timer);}
}
function checkRetention(response,minDays){
  const header=response.headers.get('x-paste-expires-in');
  if(!header||!/^\d+$/.test(header)||Number(header)<minDays)throw new Error('PASTERS_RETENTION_UNPROVEN');
}
export async function deletePastersProbe(deleteUrl){
  const r=await request(locator(deleteUrl,true),{method:'DELETE'});
  if(!r.ok)throw new Error('PASTERS_PROBE_CLEANUP_'+r.status);
}
export async function writePasters(encoded){
  if(typeof encoded!=='string'||!encoded||encoded.length>PASTERS_MAX_ENCODED_BYTES||!/^[A-Za-z0-9_-]+$/.test(encoded))throw new Error('PASTERS_PAYLOAD_INVALID');
  const r=await request(ORIGIN+'/?expires=1y',{method:'POST',headers:{'accept':'text/plain','content-type':'application/octet-stream','user-agent':'MEL-ShardVault/1.0'},body:encoded});
  let deleteUrl=null;
  try{
    if(r.headers.get('x-delete-url'))deleteUrl=locator(r.headers.get('x-delete-url'),true);
    if(r.status!==201)throw new Error('PASTERS_WRITE_HTTP_'+r.status);
    if(!deleteUrl)throw new Error('PASTERS_DELETE_RECEIPT_MISSING');
    const remoteUrl=locator(await r.text());
    return {remoteUrl,deleteUrl};
  }catch(error){
    if(deleteUrl)await deletePastersProbe(deleteUrl);
    throw error;
  }
}
export async function readPasters(remoteUrl,{minRetentionDays=0}={}){
  const r=await request(locator(remoteUrl),{method:'GET',headers:{'accept':'text/plain','user-agent':'MEL-ShardVault/1.0'}});
  if(r.status!==200)throw new Error('PASTERS_READ_HTTP_'+r.status);
  if(minRetentionDays>0)checkRetention(r,minRetentionDays);
  if(!/^text\/plain(?:;|$)/i.test(r.headers.get('content-type')||''))throw new Error('PASTERS_RAW_CONTENT_INVALID');
  const raw=await r.text();
  if(!raw||raw.length>PASTERS_MAX_ENCODED_BYTES||!/^[A-Za-z0-9_-]+$/.test(raw)||raw.length%4===1)throw new Error('PASTERS_RAW_CONTENT_INVALID');
  return raw;
}
