// Dedicated isolated issuer mode. This scope cannot be combined with any
// Companion control, PowerShell, or general CapabilityBus scope.
export const TEACHER_SCOPE='mel:teacher:review';
const validHttps=(value,path)=>{try{
  const u=new URL(value);
  return typeof value==='string'&&value.length<=512&&u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash&&(!path||u.pathname===path);
}catch{return false;}};
const id=value=>typeof value==='string'&&value.length>0&&value.length<=512&&!/[\x00-\x20\x7f]/.test(value);
export const teacherScopeAllowed=scopes=>Array.isArray(scopes)&&scopes.includes(TEACHER_SCOPE)&&
  new Set(scopes).size===scopes.length&&scopes.every(s=>s===TEACHER_SCOPE||s==='offline_access');
export function teacherOAuthConfig(env={}){
  if(env.MEL_TEACHER_OAUTH_ONLY!=='true'||env.MCP_OAUTH_ISOLATED!=='true'||
    env.COMPANION_MCP_POWERSHELL_ENABLED==='true'||env.MEL_CAPABILITY_MCP_ENABLED==='true'||env.MEL_CAPABILITY_MCP_OAUTH_ENABLED==='true'||
    !validHttps(env.MCP_OAUTH_ISSUER,'/')||!validHttps(env.MEL_COMPANION_TEACHER_OAUTH_AUDIENCE,'/mcp/teacher')||
    ! /^[1-9][0-9]{0,19}$/.test(String(env.GITHUB_OWNER_USER_ID??''))||!id(env.MEL_COMPANION_TEACHER_OAUTH_CLIENT_ID)||!id(env.MEL_COMPANION_TEACHER_OAUTH_SUBJECT)||
    new URL(env.MCP_OAUTH_ISSUER).hostname==='mel-companion-auth.adrien-lopezcarreras.workers.dev'||
    new URL(env.MEL_COMPANION_TEACHER_OAUTH_AUDIENCE).hostname==='meliturgos.adrien-lopezcarreras.workers.dev'||
    env.MCP_OAUTH_ISSUER===env.MEL_COMPANION_TEACHER_OAUTH_AUDIENCE||
    env.MEL_COMPANION_TEACHER_OAUTH_SUBJECT!=='github%3A'+env.GITHUB_OWNER_USER_ID)return null;
  return {issuer:env.MCP_OAUTH_ISSUER,audience:env.MEL_COMPANION_TEACHER_OAUTH_AUDIENCE,
    subject:env.MEL_COMPANION_TEACHER_OAUTH_SUBJECT,clientId:env.MEL_COMPANION_TEACHER_OAUTH_CLIENT_ID};
}
export function teacherAuthorizationAllowed(env,request){
  const cfg=teacherOAuthConfig(env);
  return !!cfg&&request?.resource===cfg.audience&&request.clientId===cfg.clientId&&teacherScopeAllowed(request.scope);
}
// Grant information is looked up at the private authorization Worker, never
// accepted from reviewer/Teacher request metadata. Missing data denies.
export async function activeTeacherGrant({env,api,grantId,subject,now=()=>Date.now()}){
  const cfg=teacherOAuthConfig(env);
  if(!cfg||subject!==cfg.subject||!id(grantId)||grantId.includes(':'))return null;
  const {items}=await api.listUserGrants(subject);
  if(!Array.isArray(items))return null;
  const matching=items.filter(g=>g.id===grantId&&g.userId===cfg.subject&&g.clientId===cfg.clientId&&(g.resource===cfg.audience||Array.isArray(g.resource)&&g.resource.length===1&&g.resource[0]===cfg.audience)&&
    teacherScopeAllowed(g.scope)&&(!g.expiresAt||Number.isSafeInteger(g.expiresAt)&&g.expiresAt>Math.floor(now()/1000)));
  return matching.length===1?{...cfg,grantId,scope:TEACHER_SCOPE}:null;
}
export async function validateDedicatedTeacherToken({env,oauth,token,now=()=>Date.now()}){
  const cfg=teacherOAuthConfig(env);
  if(!cfg||typeof token!=='string'||token.length>4096)return null;
  // Workers OAuth Provider uses opaque userId:grantId:secret tokens.
  // Never trust the parsed prefix until the provider validates the full token.
  const parts=token.split(':');
  if(parts.length!==3||parts[0]!==cfg.subject||!id(parts[1])||!id(parts[2]))return null;
  const data=await oauth.validateToken(cfg.audience,token,env);
  if(!data||data.audience!==cfg.audience||data.userId!==cfg.subject||data.clientId!==cfg.clientId||data.props?.ownerVerified!==true||!teacherScopeAllowed(data.scope)||
    !Number.isSafeInteger(data.expiresAt)||data.expiresAt<=Math.floor(now()/1000))return null;
  const grant=await activeTeacherGrant({env,api:oauth.getOAuthApi(env),grantId:parts[1],subject:cfg.subject,now});
  if(!grant)return null;
  const tokenId=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))),x=>x.toString(16).padStart(2,'0')).join('');
  return {...grant,expiresAt:data.expiresAt,tokenId};
}


// OAuth Provider pinned at 1.2.4: its validated opaque access token is stored
// under token:<userId>:<grantId>:<sha256(token)> and deleted on access-token
// revocation. Recheck that record INSIDE the issuer, without storing or
// returning the bearer token. A changed provider layout fails closed.
export async function activeTeacherAccess({env,api,subject,grantId,tokenId,now=()=>Date.now()}){
  if(typeof tokenId!=='string'||! /^[a-f0-9]{64}$/.test(tokenId)||typeof env?.OAUTH_KV?.get!=='function')return null;
  const grant=await activeTeacherGrant({env,api,subject,grantId,now});if(!grant)return null;
  const token=await env.OAUTH_KV.get('token:'+subject+':'+grantId+':'+tokenId,{type:'json'});
  if(!token||token.id!==tokenId||token.userId!==subject||token.grantId!==grantId||
    token.audience!==grant.audience||token.grant?.clientId!==grant.clientId||
    !teacherScopeAllowed(token.scope)||!Number.isSafeInteger(token.expiresAt)||token.expiresAt<=Math.floor(now()/1000))return null;
  return {...grant,tokenId,expiresAt:token.expiresAt};
}
