// Wire adapter only. No CLI, no listener startup, no production routes,
// secret loading or owner authorization. The qualified supervisor must admit
// the private command DB, authority transaction and transport key separately.
import {createServer} from 'node:http';
import {authenticateLabCommandRequest,createLabCommandNonceClaim,makeLabCommandResponse} from '../src/max3/lab-command-auth.js';

const HOST='127.0.0.1', PORT=17693, LIMIT=2097152;
const NONCE='x-max3-lab-nonce', TIME='x-max3-lab-issued-at',
  HASH='x-max3-lab-body-sha256', PROOF='x-max3-lab-proof';
const forbidden=/^(authorization|proxy-authorization|cookie|forwarded|x-forwarded(?:-.*)?|via|upgrade|expect|transfer-encoding|content-encoding|x-mel-computer-id)$/i;
const refused=()=>new Error('MAX3_LAB_COMMAND_HTTP_REFUSED');
const json=Object.freeze({'content-type':'application/json; charset=utf-8','cache-control':'no-store','connection':'close'});
function unique(req,name,required=true){
  const values=[];
  for(let i=0;i<req.rawHeaders.length;i+=2)
    if(req.rawHeaders[i].toLowerCase()===name)values.push(req.rawHeaders[i+1]);
  if(values.length>1||required&&values.length!==1)throw refused();
  return values[0];
}
function context(req){
  if(req.socket.remoteAddress!==HOST||req.socket.localAddress!==HOST||req.socket.localPort!==PORT||
     unique(req,'host')!==HOST+':'+PORT||Object.keys(req.headers).some(k=>forbidden.test(k))||
     !['GET','POST'].includes(req.method))throw refused();
  const stamp=unique(req,TIME), rawLength=unique(req,'content-length',false);
  if(!/^[1-9][0-9]{0,15}$/.test(stamp)||!Number.isSafeInteger(Number(stamp))||
     rawLength!==undefined&&!/^(0|[1-9][0-9]{0,6})$/.test(rawLength))throw refused();
  const length=Number(rawLength??0);
  if(length>LIMIT||req.method==='GET'&&length!==0||req.method==='POST'&&length===0)throw refused();
  const type=unique(req,'content-type',false);
  if(req.method==='POST'&&type!=='application/json; charset=utf-8'||req.method==='GET'&&type!==undefined)throw refused();
  return {length,request:{method:req.method,path:req.url,nonce:unique(req,NONCE),issued_at:Number(stamp),
    body_sha256:unique(req,HASH),proof:unique(req,PROOF)}};
}
function reject(req,res){
  if(res.destroyed||req.socket.destroyed)return;
  // Unauthorized data is never signed, and a valid client refuses unproved responses.
  res.writeHead(403,{...json,'content-length':0});res.end();
  req.resume();
}
/**
 * Construct an inert Node server. Caller must bind only 127.0.0.1:17693,
 * and must supply a qualified transaction that enforces the canonical owner
 * authority AND applies each command effect atomically. No default dispatch,
 * no default nonce store, no caller-supplied bearer and no production fallback.
 *
 * dispatchAuthorized receives the authenticated method/path and original bytes;
 * it MUST apply its own live authorization/STOP/receipt fence in the effecting
 * transaction. Returning a response signifies the transaction already ended.
 * isAdmitted is a live independent supervisor admission check, not that fence.
 */
export function createLabCommandHttpServer({binding,secret,db,isAdmitted,dispatchAuthorized,claimTransportNonce}={}){
  if(typeof isAdmitted!=='function'||typeof dispatchAuthorized!=='function'||
     typeof secret!=='string'||!/^[a-f0-9]{64}$/.test(secret)||/^0+$/.test(secret))throw refused();
  const scope=Object.freeze({...binding});
  const claimDatabaseNonce=createLabCommandNonceClaim({db,binding:scope});
  const claimNonce=async record=>(claimTransportNonce===undefined||await claimTransportNonce(record)===true)&&await claimDatabaseNonce(record);
  async function handle(req,res){
    try{
      const ctx=context(req);
      // A server-side capability, never supplied in JSON. Bound by the
      // Companion result timeout even if the socket stays half open.
      const deadline=performance.now()+20000;
      const connected=()=>!res.destroyed&&!res.writableEnded&&!req.socket.destroyed&&
        req.socket.writable&&performance.now()<deadline;
      if(await isAdmitted()!==true)throw refused();
      const chunks=[];let total=0;
      for await(const chunk of req){
        total+=chunk.length;
        if(total>ctx.length||total>LIMIT){req.destroy();return;}
        chunks.push(chunk);
      }
      if(total!==ctx.length||res.destroyed)throw refused();
      const body=Buffer.concat(chunks,total);
      const checked=await authenticateLabCommandRequest({binding:scope,secret,request:ctx.request,
        method:req.method,path:req.url,body,claimNonce});
      if(await isAdmitted()!==true||res.destroyed||Date.now()-checked.request.issued_at>30000||Date.now()<checked.request.issued_at)throw refused();
      const outcome=await dispatchAuthorized(Object.freeze({method:checked.request.method,
        path:checked.request.path,nonce:checked.request.nonce,body:checked.body}),connected);
      // No response is trusted without the real status and exact signed bytes.
      if(!outcome||!(outcome.body instanceof Uint8Array)||outcome.body.byteLength>LIMIT||
        await isAdmitted()!==true||res.destroyed)throw refused();
      const bytes=Buffer.from(outcome.body),status=outcome.status;
      if([204,205].includes(status)&&bytes.length!==0)throw refused();
      const envelope=await makeLabCommandResponse({binding:scope,secret,request:checked.request,
        requestBody:body,status,body:bytes});
      if(await isAdmitted()!==true||res.destroyed)throw refused();
      res.writeHead(status,{...json,'content-length':bytes.length,[HASH]:envelope.body_sha256,[PROOF]:envelope.proof});
      res.end(bytes);
    }catch{if(!res.headersSent)reject(req,res);else res.destroy();}
  }
  const server=createServer({requestTimeout:10000,headersTimeout:5000,connectionsCheckingInterval:1000,maxHeaderSize:8192},handle);
  server.on('checkContinue',reject);
  server.on('checkExpectation',reject);
  server.on('upgrade',(_req,socket)=>socket.destroy());
  server.on('connect',(_req,socket)=>socket.destroy());
  server.maxConnections=16;
  return server;
}
