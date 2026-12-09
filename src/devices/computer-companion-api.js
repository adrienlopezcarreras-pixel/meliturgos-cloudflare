import {readCompanionSixMissionInventory} from "./companion-six-mission-inventory.js";
import { isCompanionReceiptReason } from "./companion-receipt-diagnostics.js";
import { validCompanionAppName } from "./companion-app-name.js";
import {evaluateDesktopViewClaim} from "../portability/companion-desktop-view-claim-policy.js";
import { requireAuth, permissionBrokerPrincipal, permissionBrokerDeviceAllowed } from "../core/security.js";
import { authorizeGitHubActionsOidcRequest } from "../security/github-actions-oidc.js";
import { evaluateComputerUsePlan } from "./computer-use.js";
import { getVerifiedShardVaultCodeArchive } from "../continuity/shardvault-runtime.js";
import { isLocalSovereigntyAction } from "../portability/local-sovereignty-actions.js";
import {isMax2PinnedCommand,readMax2LocalCommandClaimFence} from "../evolution/max2-local-command-fence.js";
import {
 evaluateMeasuredOptionalCompute,
 shouldInvalidateOptionalComputeTelemetryOnHeartbeat,
 evaluateQueuedOptionalComputeClaim,
 evaluateOptionalAiResultDeadline,
 evaluateOptionalAiResultProof,
 getOwnerCompanionComputeReadiness,
} from "./companion-compute-admission.js";
import { requiredPowerConfirmation } from "./power-confirmation.js";
import { miniReadOnlyPcCommand } from "./mini-readonly-companion.js";
import { miniMaintenanceAssessCommand } from "./mini-maintenance-companion.js";
import { companionBleDiagnosticsCommand } from "./companion-ble-diagnostics.js";
import { miniFirmwareStageCommand } from "./mini-firmware-stage-companion.js";
import { miniBlePairCommand } from "./mini-usb-provision.js";
import { MINI_FLASH_CONFIRMATION, readPublishedMiniFirmware, createDeviceFileTicket, serveDeviceFileByTicket, miniFlashCommand } from "./mini-flash-companion.js";
import { ANDROID_UPDATE_CONFIRMATION, readPublishedAndroidApk, validateAndroidUpdateInput, androidUpdateCommand } from "./android-update-companion.js";
import { taskmarketReadonlyPcCommand } from "./taskmarket-readonly-companion.js";
import { COMPUTER_COMMAND_STATUS } from "./computer-command-status.js";
import { expireQueuedLocalModelCommand } from "./local-model-queue-expiry.js";
import { androidMaintenancePcCommand } from "./android-maintenance-companion.js";
import { androidStagePcCommand } from "./android-apk-stage-companion.js";
import { readAndroidTriadActivityForCompanion } from "./triad-activity-readonly.js";
import { D1GitHubActionRelayStore } from '../platform/github-action-relay.js';
import { assertPermissionGrant } from '../security/permission-broker.js';
import { verifyCompanionCloudflareOAuthOwner } from './companion-mcp-oauth.js';

// [Codex] Cloud relay is independent from Companion/Node presence. Expose no
// relay metadata, queued work, credentials or inferred execution success.
export async function readCompanionRelayPresence(env, now = Date.now()) {
 try {
  const state = await new D1GitHubActionRelayStore(env.DB).health({ now });
  const at = Number(state.last_seen_at);
  return { status: state.online && at > 0 && at <= now ? 'ONLINE' : 'OFFLINE', last_seen_at: at > 0 && at <= now ? at : null, observed_at: now };
 } catch { return { status: 'UNKNOWN', last_seen_at: null, observed_at: now }; }
}

// The PC is open when the Windows Companion heartbeat is still fresh.
// Two minutes covers one missed minute-cron boundary without treating a
// closed PC as present.
export async function windowsCompanionRecentlyOpen(env, now = Date.now()) {
  if (!env?.DB?.prepare) return false;
  try {
    const row = await env.DB.prepare('SELECT last_seen_at, halted FROM computer_devices ORDER BY last_seen_at DESC LIMIT 1').first();
    const at = Number(row?.last_seen_at || 0);
    return Number(row?.halted) !== 1 && at > 0 && at <= now && now - at <= 120_000;
  } catch {
    return false;
  }
}

export const COMPUTER_API_BASE="/api/computer/v1";
export const COMPUTER_ROUTES=Object.freeze({
 pairCode:"/api/computer/v1/pair-code",
 pair:"/api/computer/v1/pair",
 proposalCapabilities:"/api/computer/v1/proposals/capabilities",
 proposalKey:"/api/computer/v1/proposals/key",
 proposalNext:"/api/computer/v1/proposals/next",
 proposalControlState:"/api/computer/v1/proposals/control-state",
 proposalReceipt:"/api/computer/v1/proposals/receipt",
 proposalSubmit:"/api/computer/v1/proposals/submit",
 revoke:"/api/computer/v1/revoke",
 archiveDevice:"/api/computer/v1/archive-device",
 status:"/api/computer/v1/status",
 controlState:"/api/computer/v1/control-state",
 commands:"/api/computer/v1/commands",
 desktopViewRequest:"/api/computer/v1/desktop-view-request",
 halt:"/api/computer/v1/halt",
 resume:"/api/computer/v1/resume",
 installer:"/api/computer/v1/installer",
 companion:"/api/computer/v1/companion",
 companions:"/api/computer/v1/companions",
 triadActivity:"/api/computer/v1/triad-activity",
 screenshot:"/api/computer/v1/screenshot",
 power:"/api/computer/v1/power",
 sovereigntyArchive:"/api/computer/v1/sovereignty-code-archive",
 sovereigntyCommand:"/api/computer/v1/sovereignty-command",
 pcControl:"/api/computer/v1/pc-control",
 deviceFile:"/api/computer/v1/device-file"
});
const DEFAULT_APPS=["notepad","calculator","explorer","msedge","firefox","chrome"];
const ALLOWED_COMPANION_APPS=new Set([...DEFAULT_APPS,"powershell"]);
function normalizeHeartbeatApps(value){
 if(!Array.isArray(value))return null;
 const apps=[];
 for(const raw of value){
  const app=safe(raw,64).toLowerCase();
  if(ALLOWED_COMPANION_APPS.has(app)&&!apps.includes(app))apps.push(app);
 }
 return apps;
}
const PAIR_TTL_MS=10*60*1000;
const MINI_ONLINE_MS=60*1000;
const ANDROID_ONLINE_MS=35*60*1000;
const MIN_SOVEREIGN_AI_ENGINE_VERSION="1.4.1";
// Version of the engine served at /api/computer/v1/companion. An older engine on
// the PC is told to refresh itself (engine_update_required). Bump it together
// with $Version in assets/MEL-Computer-Companion.ps1 whenever the engine changes,
// otherwise installed Companions keep the old engine forever.
export const CURRENT_COMPANION_ENGINE_VERSION="1.5.44";

function versionAtLeast(actual,required){
 const a=String(actual||"").match(/^\d+(?:\.\d+){0,3}/)?.[0]?.split(".").map(Number)||[];
 const r=String(required||"").match(/^\d+(?:\.\d+){0,3}/)?.[0]?.split(".").map(Number)||[];
 if(!a.length||!r.length)return false;
 for(let i=0;i<Math.max(a.length,r.length);i++){
  const av=Number(a[i]||0),rv=Number(r[i]||0);
  if(av>rv)return true;if(av<rv)return false;
 }
 return true;
}


function json(v,s=200,h={}){return Response.json(v,{status:s,headers:{"cache-control":"no-store",...h}})}
function safe(v,n=200){return typeof v==="string"?v.trim().slice(0,n):""}
function bearer(r){const h=r.headers.get("authorization")||"";return /^Bearer\s+/i.test(h)?h.replace(/^Bearer\s+/i,"").trim():""}
async function sha(v){const b=new TextEncoder().encode(String(v||""));const d=new Uint8Array(await crypto.subtle.digest("SHA-256",b));return [...d].map(x=>x.toString(16).padStart(2,"0")).join("")}
async function shaBytes(v){const d=new Uint8Array(await crypto.subtle.digest("SHA-256",v));return [...d].map(x=>x.toString(16).padStart(2,"0")).join("")}
function parse(v,f){try{return JSON.parse(v)}catch{return f}}
// The generic owner gate is not proof of a Broker identity. Keep execution
// primary-only until all secondary-owner command and device routes are qualified.
function authenticatedPrimaryPowerShellOwner(request,env){
 const principal=permissionBrokerPrincipal(request,env);
 const configuredOwner=String(env.MEL_PERMISSION_OWNER_ID||env.MELITURGOS_USER||"");
 return principal&&principal.owner===configuredOwner&&principal.actor===String(env.MELITURGOS_USER||"")
  ?principal.owner:null;
}
// Claim and successful result must use the same atomic grant fence.
const POWER_SHELL_GRANT_FENCE=" AND EXISTS (SELECT 1 FROM permission_grants pg WHERE pg.grant_id=? AND pg.owner_id=? AND pg.scope='companion:powershell' AND pg.resource=? AND pg.device_id=? AND pg.status='ACTIVE' AND pg.expires_at>?)";
function requiresPowerShellPermission(plan){
 return Array.isArray(plan?.steps)&&plan.steps.some(step=>String(step?.action||"")==="system.exec");
}
async function checkPowerShellGrant(env,deviceId,plan){
 const owner=String(env.MEL_PERMISSION_OWNER_ID||env.MELITURGOS_USER||"").trim();
 if(!owner)return {ok:false,code:"PERMISSION_OWNER_IDENTITY_NOT_CONFIGURED",unavailable:true};
 // V1 execution is primary-owner only. Never reinterpret an old command
 // under another namespace, including when the configured owner changes.
 // Legacy unbound PowerShell plans must be explicitly reissued.
 if(typeof plan?.permission_owner_id!=="string"||!plan.permission_owner_id)
  return {ok:false,code:"PERMISSION_PLAN_OWNER_MISSING"};
 if(plan.permission_owner_id!==owner)
  return {ok:false,code:"PERMISSION_PLAN_OWNER_CHANGED"};
 const grantId=String(plan?.permission_grant_id||"");
 if(!grantId)return {ok:false,code:"PERMISSION_GRANT_ID_MISSING"};
 try{
  const verdict=await assertPermissionGrant(env,{owner,scope:"companion:powershell",resource:deviceId,deviceId,grantId});
  return !verdict.ok&&verdict.code==="PERMISSION_GRANT_REQUIRED"
   ?{ok:false,code:"PERMISSION_GRANT_REVOKED"}
   :verdict;
 }catch{return {ok:false,code:"PERMISSION_BROKER_UNAVAILABLE",unavailable:true};}
}
async function failComputerCommand(env,id,deviceId,expectedStatus,code){
 const updated=await env.DB.prepare("UPDATE computer_commands SET status=?,finished_at=?,error_code=? WHERE id=? AND device_id=? AND status=?")
  .bind(COMPUTER_COMMAND_STATUS.FAILED,Date.now(),code,id,deviceId,expectedStatus).run();
 return !!updated&&updated.success!==false&&Number(updated.meta?.changes)===1;
}
function pairCode(){const alphabet="ABCDEFGHJKLMNPQRSTUVWXYZ23456789";const bytes=new Uint8Array(8);crypto.getRandomValues(bytes);return [...bytes].map(byte=>alphabet[byte%alphabet.length]).join("")}

async function tables(env){
 if(!env?.DB) throw Object.assign(new Error("COMPUTER_DB_REQUIRED"),{code:"COMPUTER_DB_REQUIRED",status:503});
 await env.DB.prepare(`CREATE TABLE IF NOT EXISTS computer_devices(id TEXT PRIMARY KEY,token_hash TEXT NOT NULL,name TEXT NOT NULL,platform TEXT NOT NULL,capabilities TEXT NOT NULL,allowed_apps TEXT NOT NULL,halted INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,last_seen_at INTEGER NOT NULL,metadata TEXT NOT NULL DEFAULT "{}")`).run();
 await env.DB.prepare(`CREATE TABLE IF NOT EXISTS computer_commands(id TEXT PRIMARY KEY,device_id TEXT NOT NULL,session_id TEXT NOT NULL,plan_json TEXT NOT NULL,status TEXT NOT NULL,created_at INTEGER NOT NULL,claimed_at INTEGER,finished_at INTEGER,result_json TEXT,error_code TEXT)`).run();
 await env.DB.prepare(`CREATE TABLE IF NOT EXISTS computer_pair_codes(code_hash TEXT PRIMARY KEY,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,used_at INTEGER)`).run();
}
function normalizeDevice(r){if(!r)return null;const metadata=parse(r.metadata,{});return {id:r.id,name:r.name,platform:r.platform,capabilities:parse(r.capabilities,[]),allowed_apps:parse(r.allowed_apps,[]),allowed_paths:Array.isArray(metadata.allowed_paths)?metadata.allowed_paths:[],halted:Number(r.halted)===1,created_at:Number(r.created_at||0),last_seen_at:Number(r.last_seen_at||0),online:Date.now()-Number(r.last_seen_at||0)<35000,metadata}}
function hasFreshComputerDeviceHeartbeat(device,now=Date.now()){
 const at=Number(device?.last_seen_at);
 return Number.isSafeInteger(at)&&at>0&&at<=now&&now-at<35_000;
}
function hasInteractiveWindowsSession(device){
 const sessionId=Number(device?.metadata?.windows_session_id);
 return Number.isSafeInteger(sessionId)&&sessionId>0&&device?.metadata?.windows_interactive===true;
}
function normalizeCommand(r){if(!r)return null;return {id:r.id,device_id:r.device_id,session_id:r.session_id,status:r.status,created_at:Number(r.created_at||0),claimed_at:r.claimed_at==null?null:Number(r.claimed_at),finished_at:r.finished_at==null?null:Number(r.finished_at),result:parse(r.result_json,null),error_code:r.error_code||null}}

async function authDevice(request,env){
 await tables(env); const id=safe(request.headers.get("x-mel-computer-id")); const token=bearer(request);
 if(!id||!token)return {ok:false,response:json({ok:false,code:"COMPUTER_AUTH_REQUIRED"},401)};
 const row=await env.DB.prepare("SELECT * FROM computer_devices WHERE id=? AND token_hash=? LIMIT 1").bind(id,await sha(token)).first();
 if(!row)return {ok:false,response:json({ok:false,code:"COMPUTER_AUTH_INVALID"},401)};
 return {ok:true,device:normalizeDevice(row)};
}

async function createPairCode(request,env){
 const a=requireAuth(request,env);if(!a.ok)return a.response;await tables(env);
 const code=pairCode(),now=Date.now();
 await env.DB.prepare("DELETE FROM computer_pair_codes WHERE expires_at<? OR used_at IS NOT NULL").bind(now).run();
 await env.DB.prepare("INSERT INTO computer_pair_codes(code_hash,created_at,expires_at,used_at) VALUES(?,?,?,NULL)").bind(await sha(code),now,now+PAIR_TTL_MS).run();
 return json({ok:true,code,expires_at:now+PAIR_TTL_MS,ttl_seconds:PAIR_TTL_MS/1000});
}

async function consumePairCode(env,raw){
 const code=safe(raw,32).toUpperCase();if(!code)return false;const hash=await sha(code),now=Date.now();
 const row=await env.DB.prepare("SELECT code_hash FROM computer_pair_codes WHERE code_hash=? AND used_at IS NULL AND expires_at>? LIMIT 1").bind(hash,now).first();
 if(!row)return false;
 await env.DB.prepare("UPDATE computer_pair_codes SET used_at=? WHERE code_hash=? AND used_at IS NULL").bind(now,hash).run();
 return true;
}

async function pair(request,env){
 const b=await request.json().catch(()=>({}));
 const owner=requireAuth(request,env);
 const requestedPairCode=safe(b.pair_code,32);
 if(!owner.ok&&!requestedPairCode)return owner.response;
 await tables(env);
 if(!owner.ok){
   const valid=await consumePairCode(env,requestedPairCode);
   if(!valid)return json({ok:false,code:"COMPUTER_PAIR_CODE_INVALID_OR_EXPIRED"},401);
 }
 const id=safe(b.computer_id)||crypto.randomUUID();
 const raw=new Uint8Array(32);crypto.getRandomValues(raw);let s="";for(const x of raw)s+=String.fromCharCode(x);const token=btoa(s).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");
 const now=Date.now(),apps=Array.isArray(b.allowed_apps)&&b.allowed_apps.length?b.allowed_apps.slice(0,64):DEFAULT_APPS;
 await env.DB.prepare(`INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata) VALUES(?,?,?,?,?,?,0,?,?,?) ON CONFLICT(id) DO UPDATE SET token_hash=excluded.token_hash,name=excluded.name,platform=excluded.platform,capabilities=excluded.capabilities,allowed_apps=excluded.allowed_apps,halted=0,last_seen_at=excluded.last_seen_at,metadata=excluded.metadata`).bind(id,await sha(token),safe(b.name)||"Ordinateur MEL",safe(b.platform)||"windows",JSON.stringify(["computer.use"]),JSON.stringify(apps),now,now,JSON.stringify({version:b.version||null,allowed_paths:Array.isArray(b.allowed_paths)?b.allowed_paths.slice(0,64):[]})).run();
 const row=await env.DB.prepare("SELECT * FROM computer_devices WHERE id=?").bind(id).first();
 return json({ok:true,computer:normalizeDevice(row),token,token_storage:"DPAPI_CURRENT_USER_REQUIRED"});
}

async function ownerMissionInventory(request,env,url){
 const auth=requireAuth(request,env);if(!auth.ok)return auth.response;
 if(env.COMPANION_MISSION_INVENTORY_ENABLED!=="true")return json({ok:false,code:"COMPANION_MISSION_INVENTORY_DISABLED"},503);
 const deviceId=url.searchParams.get("computer_id");
 if(!deviceId||!/^[a-zA-Z0-9_-]{1,128}$/.test(deviceId))return json({ok:false,code:"COMPUTER_ID_INVALID"},400);
 // Never expose arbitrary lease data for a device outside the owner registry.
 let registered;
 try{
  registered=await env.DB.prepare("SELECT id,halted FROM computer_devices WHERE id=? LIMIT 1").bind(deviceId).first();
 }catch{return json({ok:false,code:"COMPANION_MISSION_DEVICE_LOOKUP_UNAVAILABLE"},503);}
 if(!registered)return json({ok:false,code:"COMPUTER_NOT_FOUND"},404);
 // A missing or malformed persisted STOP state must not be reported as running.
 if(registered.halted!==0&&registered.halted!==1)return json({ok:false,code:"COMPANION_MISSION_OWNER_STOP_STATE_UNKNOWN"},503);
 const result=await readCompanionSixMissionInventory({db:env.DB,deviceId,nowMs:Date.now(),ownerHalted:registered.halted===1});
 // Mission ownership and STOP state are security-sensitive; never cache an inventory snapshot.
 const response=result.ok?json(result):json({ok:false,code:result.reason},503);
 response.headers.set("cache-control","no-store");
 return response;
}
// Read-only historical classification; never grants permission to retire
// ciphertext or infer native quiescence. Recognize only the exact legacy
// generator's fixed loopback template; never interpret PowerShell or expose
// the prompt, command text, model preference, stdout or stderr.
export function classifyHistoricalLocalModelPlan(row){
 const exactKeys=(value,keys)=>value!==null&&typeof value==="object"&&!Array.isArray(value)&&
  Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
 const unknown="UNRECOGNIZED_HISTORICAL_PLAN";
 if(!row||row.status!=="FAILED"||
    row.error_code!=="PERMISSION_GRANT_ID_MISSING"||
    row.session_id!=="local-model-"+row.id||
    typeof row.plan_json!=="string"||row.plan_json.length>32768)return unknown;
 try{
  const p=JSON.parse(row.plan_json);
  const fields=["schema","owner_authorized","expires_at","steps"];
  if(Object.hasOwn(p,"permission_owner_id"))fields.push("permission_owner_id");
  if(!exactKeys(p,fields)||p.schema!=="mel.devices.pc-control.v1"||p.owner_authorized!==true||
     !Number.isSafeInteger(row.created_at)||p.expires_at!==row.created_at+210000||
     !Array.isArray(p.steps)||p.steps.length!==1)return unknown;
  const step=p.steps[0];
  if(!exactKeys(step,["id","action","payload"])||step.id!=="pc-control-1"||step.action!=="system.exec"||
     !exactKeys(step.payload,["command","timeout_ms"])||step.payload.timeout_ms!==210000||
     typeof step.payload.command!=="string"||step.payload.command.length>8192)return unknown;
  const lines=step.payload.command.split("\n");
  if(lines.length!==7)return unknown;
  const body=lines[1].match(/^\$body=\[Convert\]::FromBase64String\('([A-Za-z0-9+/]+={0,2})'\)$/);
  if(!body)return unknown;
  const raw=atob(body[1]);
  if(btoa(raw)!==body[1])return unknown;
  const request=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Uint8Array.from(raw,c=>c.charCodeAt(0))));
  if(!exactKeys(request,["model","messages","stream","think","options"])||
     typeof request.model!=="string"||!/^[A-Za-z0-9_.:/-]{1,120}$/.test(request.model)||
     request.stream!==false||request.think!==false||
     !exactKeys(request.options,["num_ctx","num_predict"])||request.options.num_ctx!==32768||request.options.num_predict!==4096||
     !Array.isArray(request.messages)||request.messages.length>25||
     !request.messages.every(m=>exactKeys(m,["role","content"])&&["system","assistant","user"].includes(m.role)&&typeof m.content==="string"))return unknown;
  const fixed=[
   "$ErrorActionPreference='Stop'",
   "$body=[Convert]::FromBase64String('"+body[1]+"')",
   "$pref=Join-Path $env:LOCALAPPDATA 'MEL\\"+(request.model.includes("coder")?"local-coder.txt":"local-model.txt")+"'",
   "if(Test-Path -LiteralPath $pref){$n=(Get-Content -LiteralPath $pref -Raw).Trim();if($n -match '^[A-Za-z0-9_.:/-]{1,80}
 const a=await authorizeOwnerOrPcProof(request,env);if(!a.ok)return a.response;await tables(env);
 const rows=await env.DB.prepare("SELECT * FROM computer_devices ORDER BY last_seen_at DESC LIMIT 20").all();
 const statusAt=Date.now();
 const devices=(rows.results||[]).map(normalizeDevice).map(device=>({
   ...device,local_compute_admission:getOwnerCompanionComputeReadiness(device,{now:statusAt})
 }));
 const id=url.searchParams.get("computer_id")||devices[0]?.id||"";let commands=[];
 const exactId=url.searchParams.get("command_id");
 if(exactId!==null&&!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(exactId))
  return json({ok:false,code:"COMPUTER_COMMAND_ID_INVALID"},400);
 if(exactId!==null&&!url.searchParams.get("computer_id"))
  return json({ok:false,code:"COMPUTER_ID_REQUIRED_FOR_COMMAND_LOOKUP"},400);
 if(id&&exactId!==null){
  // Exact owner-only command lookup: never lose a queued screenshot when more
  // than 30 unrelated commands are created before the Companion returns proof.
  // Match both device and command IDs so cross-device results never leak.
  const row=await env.DB.prepare("SELECT * FROM computer_commands WHERE id=? AND device_id=? LIMIT 1").bind(exactId,id).first();
  commands=row?[normalizeCommand(row)]:[];
 }else if(id){
  const q=await env.DB.prepare("SELECT * FROM computer_commands WHERE device_id=? ORDER BY created_at DESC LIMIT 30").bind(id).all();
  commands=(q.results||[]).map(normalizeCommand);
 }
 return json({ok:true,devices,selected_id:id||null,commands});
}

function approvals(session,steps){const sensitive=new Set(["keyboard.press","keyboard.type","browser.navigate","browser.capture","browser.click","browser.scroll","browser.type","browser.press","browser.find","browser.find-next","browser.find-previous","browser.next-tab","browser.previous-tab","browser.select-tab","browser.zoom-in","browser.zoom-out","browser.zoom-reset","browser.open-downloads","browser.open-history","browser.focus-address","browser.back","browser.new-tab","browser.close-tab","browser.reopen-tab","browser.toggle-fullscreen","browser.bookmark-page","browser.forward","browser.reload","app.open","app.close","file.open","file.close","clipboard.read","clipboard.write"]);return steps.filter(x=>sensitive.has(String(x.action||""))).map(x=>({approved:true,session_id:session,step_id:String(x.id),action:String(x.action)}))}

async function ownerCommand(request,env){
 // The legacy command queue has no immutable mission/lease provenance.
 if(env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true")return json({ok:false,code:"COMPANION_MISSION_ROUTE_NOT_READY"},503);
 const a=requireAuth(request,env);if(!a.ok)return a.response;await tables(env);const b=await request.json().catch(()=>({}));
 const id=safe(b.computer_id);const row=await env.DB.prepare("SELECT * FROM computer_devices WHERE id=? LIMIT 1").bind(id).first();const device=normalizeDevice(row);
 if(!device)return json({ok:false,code:"COMPUTER_NOT_FOUND"},404); if(device.halted)return json({ok:false,code:"OWNER_HALT_ACTIVE"},409);
 const session=safe(b.session_id)||crypto.randomUUID();const steps=(Array.isArray(b.steps)?b.steps:[]).map((x,i)=>({...x,id:String(x?.id||`step-${i+1}`)}));
 let permissionGrantId=null,permissionOwnerId=null;
 if(steps.some(step=>String(step?.action||"")==="system.exec")){
  if(device.metadata?.remote_access_enabled!==true)return json({ok:false,code:"REMOTE_ACCESS_DISABLED_LOCALLY"},403);
  if(!device.allowed_apps.includes("powershell"))return json({ok:false,code:"POWERSHELL_LOCAL_OPT_IN_REQUIRED"},403);
  const engineSeen=Number(device.metadata?.engine_heartbeat_at);
  const now=Date.now();
  if(!Number.isFinite(engineSeen)||engineSeen<=0||engineSeen>now||now-engineSeen>20_000)
   return json({ok:false,code:"COMPUTER_ENGINE_OFFLINE"},409);
  const permissionOwner=authenticatedPrimaryPowerShellOwner(request,env);
  if(!permissionOwner)return json({ok:false,code:"POWERSHELL_BROKER_OWNER_AUTH_REQUIRED"},403);
  const grant=await assertPermissionGrant(env,{owner:permissionOwner,scope:"companion:powershell",resource:device.id,deviceId:device.id});
  if(!grant.ok)return json({ok:false,code:grant.code||"PERMISSION_GRANT_REQUIRED"},403);
  permissionGrantId=grant.grant_id;
  permissionOwnerId=permissionOwner;
 }
 // Desktop control is live only when the Windows command engine, not merely
 // the Companion shell, has a recent heartbeat. Fail before queuing commands
 // that would otherwise remain PENDING and time out after 30 seconds.
 const desktopActions=new Set(["screen.capture","ui.snapshot","cursor.move","pointer.click","pointer.scroll","keyboard.press","keyboard.type"]);
 if(steps.some(step=>desktopActions.has(String(step.action||"")))){
  const now=Date.now();
  if(!device.online||device.last_seen_at>now||now-device.last_seen_at>35_000)
   return json({ok:false,code:"COMPUTER_DEVICE_OFFLINE"},409);
  if(device.metadata?.remote_access_enabled!==true)
   return json({ok:false,code:"REMOTE_ACCESS_DISABLED_LOCALLY"},403);
  const engineSeen=Number(device.metadata?.engine_heartbeat_at);
  if(!Number.isFinite(engineSeen)||engineSeen<=0||engineSeen>now||now-engineSeen>20_000)
   return json({ok:false,code:"COMPUTER_ENGINE_OFFLINE"},409);
 }
 const requestedPaths=Array.isArray(b.allowed_paths)&&b.allowed_paths.length?b.allowed_paths:device.allowed_paths;
 const pairedPaths=new Set(device.allowed_paths.map(x=>String(x).toLowerCase()));
 const effectivePaths=requestedPaths.filter(x=>pairedPaths.has(String(x).toLowerCase()));
 const plan=evaluateComputerUsePlan({session_id:session,owner_halt:false,device:{id:device.id,capabilities:device.capabilities},sandbox:{allowed_apps:device.allowed_apps,allowed_paths:effectivePaths,allowed_origins:Array.isArray(b.allowed_origins)?b.allowed_origins:[],max_steps:Math.max(1,Math.min(100,Number(b.max_steps)||20))},approvals:b.approve_sensitive===true?approvals(session,steps):(Array.isArray(b.approvals)?b.approvals:[]),steps});
 if(!plan.allowed)return json({ok:false,code:plan.reason,decisions:plan.decisions},403);const cid=crypto.randomUUID();
 const commandSteps=Array.isArray(plan.request.steps)?plan.request.steps.map(step=>
  String(step?.action||"")==="system.exec"
   ?{...step,payload:{...(step.payload&&typeof step.payload==="object"?step.payload:{}),require_local_powershell_permission:true}}
   :step):[];
 // Cleanup is an explicit, owner-authorized command boundary. Never infer
 // mission completion from a single remote observation or a reused session ID.
 if(b.cleanup_on_completion===true && b.approve_sensitive!==true)
  return json({ok:false,code:"CLEANUP_EXPLICIT_APPROVAL_REQUIRED"},403);
 const commandPlan={...plan.request,...(b.cleanup_on_completion===true?{cleanup_on_completion:true}:{}),...(permissionGrantId?{permission_grant_id:permissionGrantId,permission_owner_id:permissionOwnerId}:{}),...(commandSteps.length?{steps:commandSteps}:{})};
 await env.DB.prepare("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,?,?,?,?,?)").bind(cid,device.id,session,JSON.stringify(commandPlan),"PENDING",Date.now()).run();
 return json({ok:true,command_id:cid,status:"PENDING",decisions:plan.decisions},202);
}

async function ownerDesktopViewRequest(request,env){
 // Legacy device actions have no authenticated mission/lease provenance.
 if(env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true")return json({ok:false,code:"COMPANION_MISSION_ROUTE_NOT_READY"},503);
 const owner=requireAuth(request,env);if(!owner.ok)return owner.response;
 await tables(env);
 const b=await request.json().catch(()=>({}));
 const id=safe(b.computer_id);
 if(!id)return json({ok:false,code:"COMPUTER_ID_REQUIRED"},400);
 const row=await env.DB.prepare("SELECT * FROM computer_devices WHERE id=? LIMIT 1").bind(id).first();
 const device=normalizeDevice(row);
 if(!device)return json({ok:false,code:"COMPUTER_NOT_FOUND"},404);
 if(String(device.platform||"").toLowerCase()!=="windows")return json({ok:false,code:"DESKTOP_VIEW_WINDOWS_REQUIRED"},409);
 if(device.halted)return json({ok:false,code:"OWNER_HALT_ACTIVE"},409);
 const now=Date.now();
 // The prior grant is set locally in the Windows Companion; the caller
 // cannot authorize its own request by sending local_approved in JSON.
 // Reject stale UI heartbeat and stale engine presence independently.
 if(!device.online||device.last_seen_at>now||now-device.last_seen_at>20_000)
  return json({ok:false,code:"DESKTOP_VIEW_DEVICE_OFFLINE"},409);
 if(device.metadata?.remote_access_enabled!==true)
  return json({ok:false,code:"REMOTE_ACCESS_DISABLED_LOCALLY"},403);
 const engineSeen=Number(device.metadata?.engine_heartbeat_at);
 if(!Number.isFinite(engineSeen)||engineSeen<=0||engineSeen>now||now-engineSeen>20_000)
  return json({ok:false,code:"DESKTOP_VIEW_ENGINE_OFFLINE"},409);
 const commandId=crypto.randomUUID();
 const sessionId=crypto.randomUUID();
 const expiresAt=now+90_000;
 const plan={schema:"mel.companion.desktop-view-request/v1",action:"desktop.view.request",
  session_id:sessionId,device_id:device.id,expires_at:expiresAt,
  requires_local_stop:true,screen_capture_only:true};
 const write=await env.DB.prepare(
  "INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,?,?,?,?,?)"
 ).bind(commandId,device.id,sessionId,JSON.stringify(plan),"PENDING",now).run();
 if(!write||write.success===false||Number(write.meta?.changes)!==1)
  return json({ok:false,code:"DESKTOP_VIEW_QUEUE_WRITE_UNCONFIRMED"},503);
 return json({ok:true,command_id:commandId,computer_id:device.id,
  status:"PENDING",expires_at:expiresAt},202);
}

async function ownerArchiveDevice(request,env){
 const auth=requireAuth(request,env);
 if(!auth.ok)return auth.response;
 const input=await request.json().catch(()=>null);
 if(!input||typeof input.computer_id!=="string"||!/^[A-Za-z0-9_.-]{1,128}$/.test(input.computer_id)||
    typeof input.archived!=="boolean")
  return json({ok:false,code:"COMPUTER_ARCHIVE_INPUT_INVALID"},400);
 await tables(env);
 const id=input.computer_id;
 const now=Date.now();
 // Only explicitly stopped, inactive registrations may be archived.
 // Restoring visibility keeps the device stopped until it is rearmed separately.
 const statement=input.archived
  ? env.DB.prepare(`UPDATE computer_devices
    SET metadata=json_set(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END,
      '$.association_archived_at',COALESCE(json_extract(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END,'$.association_archived_at'),?))
    WHERE id=? AND halted=1 AND last_seen_at<=?
      AND COALESCE(json_extract(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END,'$.engine_direct_heartbeat_at'),0)<=?`)
    .bind(now,id,now-35_000,now-35_000)
  : env.DB.prepare(`UPDATE computer_devices
    SET metadata=json_remove(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END,'$.association_archived_at')
    WHERE id=? AND halted=1`).bind(id);
 const changed=await statement.run();
 if(Number(changed?.meta?.changes)!==1)return json({ok:false,code:"COMPUTER_ARCHIVE_REQUIRES_STOPPED_INACTIVE_DEVICE"},409);
 return json({ok:true,computer_id:id,archived:input.archived,halted:true});
}

async function ownerHalt(request,env,halted){
 const a=requireAuth(request,env);if(!a.ok)return a.response;await tables(env);
 const b=await request.json().catch(()=>({}));const id=safe(b.computer_id);
 if(!halted&&env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true"){
  // A quarantined or expired mission lease is not proof of native idleness.
  // Never resume the device while a mission slot remains locked.
  try{
   const locked=await env.DB.prepare("SELECT lease_id FROM companion_mission_leases WHERE device_id=? AND state IN ('ACTIVE','RELEASING') LIMIT 1").bind(id).first();
   if(locked)return json({ok:false,code:"COMPANION_MISSION_RESUME_LEASE_LOCKED"},409);
  }catch{return json({ok:false,code:"COMPANION_MISSION_RESUME_LEASE_STATE_UNAVAILABLE"},503);}
 }
 const updated=await env.DB.prepare(`UPDATE computer_devices SET halted=? WHERE id=?
   AND (?=1 OR json_extract(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END,'$.association_archived_at') IS NULL)`)
   .bind(halted?1:0,id,halted?1:0).run();
 if(!updated||updated.success===false)return json({ok:false,code:"COMPUTER_HALT_WRITE_UNCONFIRMED"},503);
 const row=await env.DB.prepare("SELECT * FROM computer_devices WHERE id=?").bind(id).first();
 if(!row)return json({ok:false,code:"COMPUTER_NOT_FOUND"},404);
 if(!halted&&Number(row.halted)===1&&parse(row.metadata,{})?.association_archived_at)
  return json({ok:false,code:"COMPUTER_ASSOCIATION_ARCHIVED"},409);
 if(halted){
  // A later RESUME must never revive an earlier signed proposal.
  if(!await revokeOpenCompanionProposals(env,id))
   return json({ok:false,code:"COMPANION_PROPOSAL_STOP_REVOCATION_FAILED"},503);
 }
 let cancelledPending=0;
 if(halted){
  // STOP is not a pause: queued work must not resume without new approval.
  // A command already RUNNING still requires cooperative local cancellation.
  const cancelled=await env.DB.prepare(
   "UPDATE computer_commands SET status=?,finished_at=?,error_code=? WHERE device_id=? AND status=?"
  ).bind(COMPUTER_COMMAND_STATUS.FAILED,Date.now(),"OWNER_HALT_ACTIVE",id,"PENDING").run();
  if(!cancelled||cancelled.success===false)
   return json({ok:false,code:"COMPUTER_HALT_QUEUE_CANCELLATION_FAILED"},503);
  cancelledPending=Number(cancelled.meta?.changes||0);
 }
 let cancelledRunning=0;
 if(halted){
  // A running command must never report SUCCESS after STOP, even after RESUME.
  // The Windows engine cooperatively checks between steps; a blocking native
  // operation may still need to return before its next checkpoint.
  const cancelled=await env.DB.prepare(
   "UPDATE computer_commands SET status=?,finished_at=?,error_code=? WHERE device_id=? AND status=?"
  ).bind(COMPUTER_COMMAND_STATUS.FAILED,Date.now(),"OWNER_HALT_ACTIVE",id,"RUNNING").run();
  if(!cancelled||cancelled.success===false)
   return json({ok:false,code:"COMPUTER_HALT_RUNNING_CANCELLATION_FAILED"},503);
  cancelledRunning=Number(cancelled.meta?.changes||0);
 }
 if(halted&&env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true"){
  // After revocation and command cancellation, quarantine the slot; never release it.
  // Missing migration or failed D1 write must be reported, not silently ignored.
  try{
   const stopAt=Date.now();
   const quarantine=await env.DB.prepare("UPDATE companion_mission_leases SET state='RELEASING',updated_at=? WHERE device_id=? AND state='ACTIVE' AND updated_at<=?")
    .bind(stopAt,id,stopAt).run();
   if(!quarantine||quarantine.success===false)return json({ok:false,code:"COMPANION_MISSION_STOP_QUARANTINE_UNCONFIRMED"},503);
  }catch{return json({ok:false,code:"COMPANION_MISSION_STOP_QUARANTINE_UNAVAILABLE"},503);}
 }
 return json({ok:true,computer:normalizeDevice(row),cancelled_pending:cancelledPending,cancelled_running:cancelledRunning});
}

const PC_CONTROL_ACTIONS=new Set([
 "serial.list","serial.read","serial.inspect","serial.hard_reset",
 "process.list","process.start","process.kill",
 "file.list","file.read_text","file.write_text",
 "system.info","system.exec","taskmarket.readonly.probe","mini.readonly.discover","mini.readonly.security","mini.readonly.backup","mini.readonly.backup.status","mini.readonly.backup.audit","mini.maintenance.assess","mini.android.ble.diagnose","mini.maintenance.stage","mini.flash","mini.ble.pair","android.update","android.maintenance.assess","android.maintenance.stage","android.maintenance.install"
]);
const PC_CONTROL_PROOF_ACTIONS=new Set(["system.info","serial.list","serial.read","serial.inspect","mini.readonly.discover","process.list","mini.readonly.backup.audit","mini.maintenance.assess","mini.android.ble.diagnose","android.maintenance.assess"]);

async function authorizeOwnerOrPcProof(request,env,{action=null}={}){
 const owner=requireAuth(request,env);if(owner.ok)return {ok:true,kind:"owner"};
 if(action&&!PC_CONTROL_PROOF_ACTIONS.has(action))return owner;
 const oidc=await authorizeGitHubActionsOidcRequest(request,env,{
  allowedWorkflows:["cloudflare-api-relay.yml"],
  allowedEvents:["workflow_dispatch","schedule","workflow_run"]
 });
 if(oidc.ok)return {ok:true,kind:"github-oidc",identity:oidc.identity};
 return owner;
}

// Keep request identities even if a device or its command rows are deleted.
 // D1 batch is transactional: only the winning request inserts a command.
async function enqueueIdempotentPowerShell(env,{owner,key,deviceId,session,requestedSession,plan,cid}){
 const fingerprint=await sha(JSON.stringify([deviceId,requestedSession,plan.steps[0].action,plan.steps[0].payload]));
 await env.DB.prepare("CREATE TABLE IF NOT EXISTS computer_powershell_requests(owner_id TEXT NOT NULL,request_key TEXT NOT NULL,request_hash TEXT NOT NULL,device_id TEXT NOT NULL,command_id TEXT NOT NULL,PRIMARY KEY(owner_id,request_key))").run();
 await env.DB.batch([
  env.DB.prepare("INSERT INTO computer_powershell_requests(owner_id,request_key,request_hash,device_id,command_id) VALUES(?,?,?,?,?) ON CONFLICT(owner_id,request_key) DO NOTHING")
   .bind(owner,key,fingerprint,deviceId,cid),
  env.DB.prepare("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) SELECT ?,?,?,?,?,? FROM computer_powershell_requests WHERE owner_id=? AND request_key=? AND command_id=?")
   .bind(cid,deviceId,session,JSON.stringify(plan),"PENDING",Date.now(),owner,key,cid)
 ]);
 const recorded=await env.DB.prepare("SELECT request_hash,device_id,command_id FROM computer_powershell_requests WHERE owner_id=? AND request_key=?").bind(owner,key).first();
 if(!recorded)return json({ok:false,code:"POWERSHELL_REQUEST_RECORD_UNAVAILABLE"},503);
 if(recorded.request_hash!==fingerprint||recorded.device_id!==deviceId)
  return json({ok:false,code:"POWERSHELL_IDEMPOTENCY_CONFLICT"},409);
 const command=await env.DB.prepare("SELECT id,status FROM computer_commands WHERE id=? AND device_id=? LIMIT 1").bind(recorded.command_id,deviceId).first();
 if(!command)return json({ok:false,code:"POWERSHELL_REQUEST_RETIRED"},410);
 const replayed=recorded.command_id!==cid;
 return json({ok:true,command_id:recorded.command_id,status:command.status,action:"system.exec",device_id:deviceId,replayed},replayed?200:202);
}

// Owner-only read-only reconciliation; never enqueue, renew a grant, or
// initialize the ledger. Absence does not prove that an in-flight POST failed.
async function ownerPowerShellRequestStatus(request,env,url){
 const principal=permissionBrokerPrincipal(request,env);
 if(!principal)return json({ok:false,code:"AUTH_REQUIRED"},401);
 const owner=authenticatedPrimaryPowerShellOwner(request,env);
 if(!owner)
  return json({ok:false,code:"POWERSHELL_OWNER_AUTH_REQUIRED"},403);
 const id=url.searchParams.get("computer_id");
 const key=request.headers.get("idempotency-key")||"";
 if(url.searchParams.getAll("computer_id").length!==1||!id||!(/^[A-Za-z0-9._:-]{1,128}$/.test(id))||!(/^[A-Za-z0-9._:-]{8,128}$/.test(key)))
  return json({ok:false,code:"POWERSHELL_REQUEST_LOOKUP_INVALID"},400);
 if(!permissionBrokerDeviceAllowed(env,principal,id))return json({ok:false,code:"POWERSHELL_OWNER_DEVICE_MISMATCH"},403);
 let row;
 try{
  row=await env.DB.prepare("SELECT p.command_id,c.status FROM computer_powershell_requests p LEFT JOIN computer_commands c ON c.id=p.command_id AND c.device_id=p.device_id WHERE p.owner_id=? AND p.request_key=? AND p.device_id=? LIMIT 1").bind(owner,key,id).first();
 }catch{return json({ok:false,code:"POWERSHELL_REQUEST_LOOKUP_UNAVAILABLE"},503);}
 if(!row)return json({ok:false,code:"POWERSHELL_REQUEST_UNCONFIRMED_DO_NOT_RETRY"},404);
 if(row.status==null)return json({ok:false,code:"POWERSHELL_REQUEST_RETIRED"},410);
 if(!["PENDING","RUNNING","SUCCEEDED","FAILED"].includes(row.status)||typeof row.command_id!=="string"||!(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(row.command_id)))
  return json({ok:false,code:"POWERSHELL_REQUEST_LOOKUP_INVALID_RECORD"},503);
 return json({ok:true,computer_id:id,request_key:key,command_id:row.command_id,status:row.status});
}

// Internal MCP adapter: no caller-provided identity, no synthetic Basic token,
// no alternate command producer. Only the exact OAuth resource is accepted.
async function authenticatedMcpPowerShellPrincipal(request,env){
 if(env?.COMPANION_MCP_POWERSHELL_ENABLED!=="true"||request.url!==env.MCP_RESOURCE_URL)return null;
 const identity=await verifyCompanionCloudflareOAuthOwner(request,env);
 return identity?.authenticated===true&&identity.owner===true&&identity.scopes.includes("companion:powershell")
  ?identity.powerShellPrincipal||null:null;
}
const mcpPowerShellId=value=>typeof value==="string"&&/^[A-Za-z0-9._:-]{1,128}$/.test(value);
const mcpPowerShellKey=value=>typeof value==="string"&&/^[A-Za-z0-9._:-]{8,128}$/.test(value);
export function validMcpPowerShellSubmit(args){
 return !!args&&typeof args==="object"&&!Array.isArray(args)&&
  Object.keys(args).every(k=>["computer_id","idempotency_key","command","timeout_ms","require_success_exit"].includes(k))&&
  mcpPowerShellId(args.computer_id)&&mcpPowerShellKey(args.idempotency_key)&&
  typeof args.command==="string"&&args.command.length<=8192&&!!args.command.trim()&&
  (args.timeout_ms===undefined||Number.isSafeInteger(args.timeout_ms)&&args.timeout_ms>=500&&args.timeout_ms<=600000)&&
  (args.require_success_exit===undefined||typeof args.require_success_exit==="boolean");
}
export function validMcpPowerShellLookup(args){
 return !!args&&typeof args==="object"&&!Array.isArray(args)&&
  Object.keys(args).sort().join(",")==="computer_id,request_key"&&
  mcpPowerShellId(args.computer_id)&&mcpPowerShellKey(args.request_key);
}
export async function submitPowerShellForMcp(request,env,args){
 if(!validMcpPowerShellSubmit(args))return {ok:false,code:"POWERSHELL_MCP_ARGUMENTS_INVALID"};
 const uncertain={ok:false,code:"MEL_POWERSHELL_SUBMIT_OUTCOME_UNKNOWN_DO_NOT_RETRY",computer_id:args.computer_id,request_key:args.idempotency_key,executed:null,verified:false};
 try{
  const response=await ownerPcControl(request,env,{requireIdempotency:true,mcpPowerShellArgs:args});
  const data=await response.json();
  if(!response.ok){
   if([400,401,403,404,409,410,422].includes(response.status)&&data?.ok===false&&typeof data.code==="string"&&/^[A-Z0-9_]{1,100}$/.test(data.code))
    return {ok:false,code:data.code,computer_id:args.computer_id,request_key:args.idempotency_key,executed:null,verified:false};
   return uncertain;
  }
  if(data?.ok!==true||data.device_id!==args.computer_id||data.action!=="system.exec"||!["PENDING","RUNNING","SUCCEEDED","FAILED"].includes(data.status)||
     typeof data.command_id!=="string"||!(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(data.command_id))||typeof data.replayed!=="boolean")return uncertain;
  return {ok:true,computer_id:args.computer_id,request_key:args.idempotency_key,command_id:data.command_id,status:data.status,replayed:data.replayed,executed:null,verified:false};
 }catch{return uncertain;}
}
// A one-shot, exact request-key read. The durable ledger binds the owner and
// device; a missing record never authorizes resubmission. Never return plans.
export async function lookupPowerShellForMcp(request,env,args){
 if(!validMcpPowerShellLookup(args))return {ok:false,code:"POWERSHELL_MCP_ARGUMENTS_INVALID"};
 const principal=await authenticatedMcpPowerShellPrincipal(request,env);
 if(!principal)return {ok:false,code:"POWERSHELL_OAUTH_SCOPE_REQUIRED"};
 if(!permissionBrokerDeviceAllowed(env,principal,args.computer_id))return {ok:false,code:"POWERSHELL_OWNER_DEVICE_MISMATCH"};
 const unavailable={ok:false,code:"POWERSHELL_REQUEST_LOOKUP_UNAVAILABLE_DO_NOT_RETRY"};
 try{
  const row=await env.DB.prepare("SELECT p.command_id,c.status,c.plan_json,c.result_json,c.error_code,c.finished_at,d.halted,d.metadata,d.allowed_apps FROM computer_powershell_requests p LEFT JOIN computer_commands c ON c.id=p.command_id AND c.device_id=p.device_id LEFT JOIN computer_devices d ON d.id=p.device_id WHERE p.owner_id=? AND p.request_key=? AND p.device_id=? LIMIT 1").bind(principal.owner,args.request_key,args.computer_id).first();
  if(!row)return {ok:false,code:"POWERSHELL_REQUEST_UNCONFIRMED_DO_NOT_RETRY"};
  if(row.status==null||row.metadata==null)return {ok:false,code:"POWERSHELL_REQUEST_RETIRED"};
  const plan=parse(row.plan_json,{}),metadata=parse(row.metadata,{});
  if(plan?.schema!=="mel.devices.pc-control.v1"||plan.permission_owner_id!==principal.owner||
     !Array.isArray(plan.steps)||plan.steps.length!==1||plan.steps[0]?.action!=="system.exec")return {ok:false,code:"POWERSHELL_OWNER_COMMAND_MISMATCH"};
  if(!["PENDING","RUNNING","SUCCEEDED","FAILED"].includes(row.status)||typeof row.command_id!=="string"||!(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(row.command_id)))return unavailable;
  const receipt={ok:true,computer_id:args.computer_id,request_key:args.request_key,command_id:row.command_id,status:row.status,executed:null,verified:false};
  const terminal=["SUCCEEDED","FAILED"].includes(row.status);
  if(!terminal)return receipt;
  // Revocation or STOP must not permit reading previously collected output.
  if(Number(row.halted)===1||metadata.association_archived_at||metadata.remote_access_enabled!==true||
     !Array.isArray(parse(row.allowed_apps,null))||!parse(row.allowed_apps,[]).includes("powershell"))return {...receipt,output_withheld:true};
  const grant=await checkPowerShellGrant(env,args.computer_id,plan);
  if(!grant.ok)return {...receipt,output_withheld:true};
  const result=parse(row.result_json,null);
  const outputs=Array.isArray(result?.outputs)?result.outputs.filter(x=>x?.action==="system.exec"):[];
  if(outputs.length===0)return {...receipt,device_reported:false};
  const output=outputs[0];
  if(outputs.length!==1||!Number.isSafeInteger(output.exit_code)||typeof output.stdout!=="string"||typeof output.stderr!=="string")return unavailable;
  return {...receipt,executed:true,device_reported:true,exit_code:output.exit_code,stdout:output.stdout.slice(0,65536),stderr:output.stderr.slice(0,32768),finished_at:Number.isSafeInteger(row.finished_at)?row.finished_at:null};
 }catch{return unavailable;}
}

async function ownerPcControl(request,env,{requireIdempotency=false,mcpPowerShellArgs=null}={}){
 // Includes MCP PowerShell: never bypass exclusive mission admission via legacy control.
 if(env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true")return json({ok:false,code:"COMPANION_MISSION_ROUTE_NOT_READY"},503);
 const mcpCall=mcpPowerShellArgs!==null;
 const principal=mcpCall?await authenticatedMcpPowerShellPrincipal(request,env):null;
 if(mcpCall&&!principal)return json({ok:false,code:"POWERSHELL_OAUTH_SCOPE_REQUIRED"},403);
 if(mcpCall&&!validMcpPowerShellSubmit(mcpPowerShellArgs))return json({ok:false,code:"POWERSHELL_MCP_ARGUMENTS_INVALID"},400);
 const b=mcpCall?{computer_id:mcpPowerShellArgs.computer_id,action:"system.exec",payload:{
  command:mcpPowerShellArgs.command,timeout_ms:mcpPowerShellArgs.timeout_ms,require_success_exit:mcpPowerShellArgs.require_success_exit
 }}:await request.json().catch(()=>({}));
 const id=safe(b.computer_id),action=safe(b.action,160);
 if(mcpCall&&!permissionBrokerDeviceAllowed(env,principal,id))return json({ok:false,code:"POWERSHELL_OWNER_DEVICE_MISMATCH"},403);
 const a=mcpCall?{ok:true,kind:"owner"}:await authorizeOwnerOrPcProof(request,env,{action});if(!a.ok)return a.response;await tables(env);
 const requestKey=mcpCall?mcpPowerShellArgs.idempotency_key:request.headers.get("idempotency-key");
 const payload=b.payload&&typeof b.payload==="object"?b.payload:{};
 if(!id)return json({ok:false,code:"COMPUTER_ID_REQUIRED"},400);
 if(!PC_CONTROL_ACTIONS.has(action))return json({ok:false,code:"PC_CONTROL_ACTION_NOT_ALLOWED"},403);
 if(requireIdempotency&&(action!=="system.exec"||!(/^[A-Za-z0-9._:-]{8,128}$/.test(requestKey||""))))return json({ok:false,code:"POWERSHELL_IDEMPOTENCY_REQUIRED"},400);
 if(action.startsWith("mini.readonly.")&&a.kind!=="owner"&&!["mini.readonly.discover","mini.readonly.backup.audit"].includes(action))return json({ok:false,code:"MINI_READONLY_OWNER_ONLY"},403);
 if((action==="mini.readonly.security"||action==="mini.readonly.backup")&&payload.ack_bootloader_reset!==true)return json({ok:false,code:"MINI_BOOTLOADER_RESET_ACK_REQUIRED"},400);
 if(action==="mini.readonly.backup"&&payload.ack_local_backup!==true)return json({ok:false,code:"MINI_BACKUP_ACK_REQUIRED"},400);
 if(action==="android.update"&&(a.kind!=="owner"||payload.confirmation!==ANDROID_UPDATE_CONFIRMATION))
  return json({ok:false,code:"ANDROID_UPDATE_OWNER_CONFIRMATION_REQUIRED"},403);
 if(action==="mini.ble.pair"&&a.kind!=="owner")return json({ok:false,code:"MINI_BLE_PAIR_OWNER_ONLY"},403);
 if(action==="mini.flash"&&(a.kind!=="owner"||payload.confirmation!==MINI_FLASH_CONFIRMATION))
  return json({ok:false,code:"MINI_FLASH_OWNER_CONFIRMATION_REQUIRED"},403);
 if(action==="mini.maintenance.stage"&&(a.kind!=="owner"||payload.ack_local_firmware_stage!==true))
  return json({ok:false,code:"MINI_FIRMWARE_STAGE_OWNER_CONFIRMATION_REQUIRED"},403);
 if(action==="android.maintenance.stage"&&
    (a.kind!=="owner"||payload.ack_local_apk_stage!==true))
  return json({ok:false,code:"ANDROID_APK_STAGE_OWNER_CONFIRMATION_REQUIRED"},403);
 if(action==="android.maintenance.install"){
  if(a.kind!=="owner")return json({ok:false,code:"ANDROID_INSTALL_OWNER_ONLY"},403);
  if(payload.confirmation!=="INSTALL_MEL_ANDROID_APPROVED"||payload.ack_wifi_adb_pairing!==true||payload.ack_local_apk_backup!==true)
   return json({ok:false,code:"ANDROID_APK_INSTALL_CONFIRMATION_REQUIRED"},403);
 }
 const row=await env.DB.prepare("SELECT * FROM computer_devices WHERE id=? LIMIT 1").bind(id).first();
 const device=normalizeDevice(row);
 if(!device)return json({ok:false,code:"COMPUTER_NOT_FOUND"},404);
 if(mcpCall&&(device.metadata?.association_archived_at||!hasFreshComputerDeviceHeartbeat(device)))return json({ok:false,code:"COMPUTER_OFFLINE"},409);
 if(device.halted)return json({ok:false,code:"OWNER_HALT_ACTIVE"},409);
 if(String(device.platform||"").toLowerCase()!=="windows")return json({ok:false,code:"PC_CONTROL_WINDOWS_REQUIRED"},409);
 if(!device.online)return json({ok:false,code:"COMPUTER_OFFLINE"},409);
 let effectiveAction=action;
 let effectivePayload=payload;
 if(action==="system.exec"){
  if(a.kind!=="owner")return json({ok:false,code:"POWERSHELL_OWNER_AUTH_REQUIRED"},403);
  if(device.metadata?.remote_access_enabled!==true)return json({ok:false,code:"REMOTE_ACCESS_DISABLED_LOCALLY"},403);
  if(!device.allowed_apps.includes("powershell"))return json({ok:false,code:"POWERSHELL_LOCAL_OPT_IN_REQUIRED"},403);
  const engineSeen=Number(device.metadata?.engine_heartbeat_at);
  const now=Date.now();
  if(!Number.isFinite(engineSeen)||engineSeen<=0||engineSeen>now||now-engineSeen>20_000)
   return json({ok:false,code:"COMPUTER_ENGINE_OFFLINE"},409);
  const command=typeof payload.command==="string"?payload.command:"";
  if(!command.trim()||command.length>8192)return json({ok:false,code:"POWERSHELL_COMMAND_INVALID"},400);
  const timeout=payload.timeout_ms===undefined?20_000:payload.timeout_ms;
  if(!Number.isSafeInteger(timeout)||timeout<500||timeout>600_000)
   return json({ok:false,code:"POWERSHELL_TIMEOUT_INVALID"},400);
  effectivePayload={
   command,
   timeout_ms:timeout,
   require_success_exit:payload.require_success_exit===true,
   require_local_powershell_permission:true
  };
 }
 if(["mini.readonly.discover","mini.readonly.backup.audit"].includes(action)&&device.metadata?.remote_access_enabled!==true)return json({ok:false,code:"REMOTE_ACCESS_DISABLED_LOCALLY"},403);
 if(["mini.maintenance.assess","mini.android.ble.diagnose","mini.maintenance.stage","android.maintenance.assess","android.maintenance.stage","android.maintenance.install"].includes(action)&&device.metadata?.remote_access_enabled!==true)return json({ok:false,code:"REMOTE_ACCESS_DISABLED_LOCALLY"},403);
 if(device.metadata?.remote_access_enabled!==true&&a.kind!=="github-oidc")return json({ok:false,code:"REMOTE_ACCESS_DISABLED_LOCALLY"},403);
 if(a.kind==="github-oidc"){
  if(action==="serial.read"){
   const port=safe(payload.port,16).toUpperCase();
   if(!/^COM\d{1,3}$/.test(port))return json({ok:false,code:"SERIAL_PORT_INVALID"},400);
   const durationMs=Math.max(250,Math.min(3000,Number(payload.duration_ms)||1500));
   effectivePayload={port,baud:115200,duration_ms:durationMs};
  }else if(action==="serial.inspect"){
   const port=safe(payload.port,16).toUpperCase();
   if(!/^COM\d{1,3}$/.test(port))return json({ok:false,code:"SERIAL_PORT_INVALID"},400);
   effectiveAction="system.exec";
   const escaped=port.replace(/'/g,"''");
   effectivePayload={
    command:`$port='${escaped}';$pnp=@(Get-CimInstance Win32_PnPEntity -ErrorAction SilentlyContinue | Where-Object { ([string]$_.Name) -like "*($port)*" -or ([string]$_.Caption) -like "*($port)*" } | Select-Object -First 5 Name,Caption,PNPDeviceID,Manufacturer,Status,Service,ClassGuid);$serial=@(Get-CimInstance Win32_SerialPort -ErrorAction SilentlyContinue | Where-Object { ([string]$_.DeviceID).ToUpperInvariant() -eq $port } | Select-Object -First 5 DeviceID,Name,PNPDeviceID,ProviderType,Status);$py=@(Get-Command py,python,python3 -ErrorAction SilentlyContinue | Select-Object -First 3 Name,Source);[ordered]@{action='serial.inspect';port=$port;pnp=$pnp;serial=$serial;python=$py}|ConvertTo-Json -Depth 5 -Compress`,
    timeout_ms:15000
   };
  }else if(action==="android.maintenance.assess"){
   effectiveAction="system.exec";
   effectivePayload={...androidMaintenancePcCommand(action),require_success_exit:true};
  }else if(action==="mini.android.ble.diagnose"){
   const port=safe(payload.port,16).toUpperCase();
   if(!/^COM\d{1,3}$/.test(port))return json({ok:false,code:"MINI_DIAGNOSTICS_PORT_INVALID"},400);
   effectiveAction="system.exec";
   effectivePayload=companionBleDiagnosticsCommand(port);
  }else if(action==="mini.maintenance.assess"){
   effectiveAction="system.exec";
   effectivePayload=miniMaintenanceAssessCommand();
  }else if(action==="mini.readonly.backup.audit"){
   effectiveAction="system.exec";
   effectivePayload=miniReadOnlyPcCommand(action,"COM3");
  }else if(action==="mini.readonly.discover"){
   const port=safe(payload.port,16).toUpperCase();
   if(!/^COM\d{1,3}$/.test(port))return json({ok:false,code:"SERIAL_PORT_INVALID"},400);
   effectiveAction="system.exec";
   effectivePayload=miniReadOnlyPcCommand(action,port);
  }else{
   effectivePayload={};
  }
 }
 if(action==="taskmarket.readonly.probe"&&a.kind==="owner"){
  effectiveAction="system.exec";
  effectivePayload=taskmarketReadonlyPcCommand();
 }else if(action==="mini.android.ble.diagnose"&&a.kind==="owner"){
  const port=safe(payload.port,16).toUpperCase();
  if(!/^COM\d{1,3}$/.test(port))return json({ok:false,code:"MINI_DIAGNOSTICS_PORT_INVALID"},400);
  effectiveAction="system.exec";
  effectivePayload=companionBleDiagnosticsCommand(port);
 }else if(action==="android.maintenance.assess"&&a.kind==="owner"){
  effectiveAction="system.exec";
  effectivePayload={...androidMaintenancePcCommand(action),require_success_exit:true};
 }else if(action==="android.maintenance.stage"&&a.kind==="owner"){
  effectiveAction="system.exec";
  effectivePayload={...androidStagePcCommand({filename:safe(payload.filename,125),sha256:safe(payload.sha256,64)}),require_success_exit:true};
 }else if(action==="android.maintenance.install"&&a.kind==="owner"){
  effectiveAction="system.exec";
  effectivePayload={...androidMaintenancePcCommand(action,{serial:safe(payload.serial,32),sha256:safe(payload.sha256,64)}),require_success_exit:true};
 }else if(action==="mini.maintenance.stage"&&a.kind==="owner"){
  effectiveAction="system.exec";
  effectivePayload={...miniFirmwareStageCommand({filename:safe(payload.filename,125),sha256:safe(payload.sha256,64)}),require_success_exit:true};
 }else if(action==="mini.maintenance.assess"&&a.kind==="owner"){
  effectiveAction="system.exec";
  effectivePayload=miniMaintenanceAssessCommand();
 }else if(action==="mini.readonly.backup.audit"&&a.kind==="owner"){
  effectiveAction="system.exec";
  effectivePayload=miniReadOnlyPcCommand(action,null);
 }else if(action.startsWith("mini.readonly.")&&a.kind==="owner"){
  if(action==="mini.readonly.backup.status"){ const jobId=safe(payload.job_id,32).toLowerCase();if(!/^[a-f0-9]{32}$/.test(jobId))return json({ok:false,code:"MINI_BACKUP_JOB_ID_INVALID"},400); }
  if(action==="mini.readonly.backup"&&payload.ack_local_backup!==true)return json({ok:false,code:"MINI_BACKUP_ACK_REQUIRED"},400);
  const port=action==="mini.readonly.backup.status"?null:safe(payload.port,16).toUpperCase();
  if(port!==null&&!/^COM\d{1,3}$/.test(port))return json({ok:false,code:"MINI_READONLY_PORT_INVALID"},400);
  effectiveAction="system.exec";
  effectivePayload=miniReadOnlyPcCommand(action,port,action==="mini.readonly.backup.status"?safe(payload.job_id,32).toLowerCase():null);
 }
 if(action==="android.update"){
  if(device.metadata?.remote_access_enabled!==true)return json({ok:false,code:"REMOTE_ACCESS_DISABLED_LOCALLY"},403);
  let input;
  try{input=validateAndroidUpdateInput(payload)}catch(error){return json({ok:false,code:String(error?.message||"ANDROID_UPDATE_INPUT_INVALID")},400)}
  let apk;
  try{apk=await readPublishedAndroidApk(env)}catch(error){return json({ok:false,code:String(error?.message||"ANDROID_APK_NOT_PUBLISHED")},error?.status||503)}
  const ticket=await createDeviceFileTicket(env,apk);
  effectiveAction="system.exec";
  // No strict exit: a failed install must still return the adb log; success = installed.
  effectivePayload=androidUpdateCommand({downloadUrl:new URL(request.url).origin+COMPUTER_ROUTES.deviceFile+"?ticket="+ticket,sha256:apk.sha256,pair:input.pair,code:input.code,connect:input.connect});
 }
 if(action==="mini.ble.pair"){
  if(device.metadata?.remote_access_enabled!==true)return json({ok:false,code:"REMOTE_ACCESS_DISABLED_LOCALLY"},403);
  effectiveAction="system.exec";
  effectivePayload=miniBlePairCommand();
 }
 if(action==="mini.flash"){
  if(device.metadata?.remote_access_enabled!==true)return json({ok:false,code:"REMOTE_ACCESS_DISABLED_LOCALLY"},403);
  let firmware;
  try{firmware=await readPublishedMiniFirmware(env)}catch(error){return json({ok:false,code:String(error?.message||"MINI_FIRMWARE_NOT_PUBLISHED")},error?.status||503)}
  const ticket=await createDeviceFileTicket(env,firmware);
  effectiveAction="system.exec";
  // No strict exit: a failed flash must still return its esptool log; success = flash_verified.
  effectivePayload=miniFlashCommand({downloadUrl:new URL(request.url).origin+COMPUTER_ROUTES.deviceFile+"?ticket="+ticket,sha256:firmware.sha256});
 }
 let permissionGrantId=null,permissionOwnerId=null;
 if(effectiveAction==="system.exec"){
  if(a.kind!=="owner")return json({ok:false,code:"POWERSHELL_OWNER_AUTH_REQUIRED"},403);
  if(device.metadata?.remote_access_enabled!==true)return json({ok:false,code:"REMOTE_ACCESS_DISABLED_LOCALLY"},403);
  if(!device.allowed_apps.includes("powershell"))return json({ok:false,code:"POWERSHELL_LOCAL_OPT_IN_REQUIRED"},403);
  const engineSeen=Number(device.metadata?.engine_heartbeat_at);
  const now=Date.now();
  if(!Number.isFinite(engineSeen)||engineSeen<=0||engineSeen>now||now-engineSeen>20_000)
   return json({ok:false,code:"COMPUTER_ENGINE_OFFLINE"},409);
  effectivePayload={...(effectivePayload&&typeof effectivePayload==="object"?effectivePayload:{}),require_local_powershell_permission:true};
  const permissionOwner=mcpCall?principal.owner:authenticatedPrimaryPowerShellOwner(request,env);
  if(!permissionOwner)return json({ok:false,code:"POWERSHELL_BROKER_OWNER_AUTH_REQUIRED"},403);
  const grant=await assertPermissionGrant(env,{owner:permissionOwner,scope:"companion:powershell",resource:device.id,deviceId:device.id});
  if(!grant.ok)return json({ok:false,code:grant.code||"PERMISSION_GRANT_REQUIRED"},403);
  permissionGrantId=grant.grant_id;
  permissionOwnerId=permissionOwner;
 }
 const session=safe(b.session_id)||crypto.randomUUID();
 const cid=crypto.randomUUID();
 const plan={schema:"mel.devices.pc-control.v1",owner_authorized:true,...(permissionGrantId?{permission_grant_id:permissionGrantId,permission_owner_id:permissionOwnerId}:{}),steps:[{id:"pc-control-1",action:effectiveAction,payload:effectivePayload}]};
 if(action==="system.exec"&&requestKey!==null){
  if(!/^[A-Za-z0-9._:-]{8,128}$/.test(requestKey))return json({ok:false,code:"POWERSHELL_IDEMPOTENCY_KEY_INVALID"},400);
  return enqueueIdempotentPowerShell(env,{owner:permissionOwnerId,key:requestKey,deviceId:device.id,session,requestedSession:safe(b.session_id),plan,cid});
 }
 await env.DB.prepare("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,?,?,?,?,?)")
  .bind(cid,device.id,session,JSON.stringify(plan),"PENDING",Date.now()).run();
 return json({ok:true,command_id:cid,status:"PENDING",action,device_id:device.id},202);
}

async function ownerSovereigntyCommand(request,env){
 // Legacy device actions have no authenticated mission/lease provenance.
 if(env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true")return json({ok:false,code:"COMPANION_MISSION_ROUTE_NOT_READY"},503);
 const a=requireAuth(request,env);if(!a.ok)return a.response;await tables(env);
 const b=await request.json().catch(()=>({}));
 const id=safe(b.computer_id);
 const action=safe(b.action,160);
 const payload=b.payload&&typeof b.payload==="object"?b.payload:{};
 if(!id)return json({ok:false,code:"COMPUTER_ID_REQUIRED"},400);
 if(!isLocalSovereigntyAction(action))return json({ok:false,code:"SOVEREIGNTY_ACTION_NOT_ALLOWED"},403);
 const row=await env.DB.prepare("SELECT * FROM computer_devices WHERE id=? LIMIT 1").bind(id).first();
 const device=normalizeDevice(row);
 if(!device)return json({ok:false,code:"COMPUTER_NOT_FOUND"},404);
 if(device.halted)return json({ok:false,code:"OWNER_HALT_ACTIVE"},409);
 if(String(device.platform||"").toLowerCase()!=="windows")return json({ok:false,code:"SOVEREIGNTY_WINDOWS_REQUIRED"},409);
 if(!device.online)return json({ok:false,code:"COMPUTER_OFFLINE"},409);
 const session=safe(b.session_id)||crypto.randomUUID();
 const cid=crypto.randomUUID();
 const plan={
   schema:"mel.sovereignty.local-command/v1",
   owner_authorized:true,
   max_autonomy:b.max_autonomy===true,
   emergency:b.emergency===true,
   steps:[{
     id:"sovereignty-1",
     action,
     payload
   }]
 };
 await env.DB.prepare("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,?,?,?,?,?)")
   .bind(cid,device.id,session,JSON.stringify(plan),"PENDING",Date.now()).run();
 return json({ok:true,command_id:cid,status:"PENDING",action,device_id:device.id},202);
}

async function ownerPower(request,env){
 // Legacy device actions have no authenticated mission/lease provenance.
 if(env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true")return json({ok:false,code:"COMPANION_MISSION_ROUTE_NOT_READY"},503);
 const a=requireAuth(request,env);if(!a.ok)return a.response;await tables(env);
 const b=await request.json().catch(()=>({}));
 const id=safe(b.computer_id),action=safe(b.action,64),confirmation=safe(b.confirmation,128);
 if(!id)return json({ok:false,code:"COMPUTER_ID_REQUIRED"},400);
 if(!requiredPowerConfirmation(action))return json({ok:false,code:"POWER_ACTION_INVALID"},400);
 if(confirmation!==requiredPowerConfirmation(action))return json({ok:false,code:"OWNER_CONFIRMATION_REQUIRED"},403);
 const row=await env.DB.prepare("SELECT * FROM computer_devices WHERE id=? LIMIT 1").bind(id).first();
 const device=normalizeDevice(row);
 if(!device)return json({ok:false,code:"COMPUTER_NOT_FOUND"},404);
 if(String(device.platform||"").toLowerCase()!=="windows")return json({ok:false,code:"POWER_PLATFORM_UNSUPPORTED"},409);
 const session=crypto.randomUUID(),cid=crypto.randomUUID();
 const plan={schema:"mel.devices.power-command.v1",owner_approved:true,steps:[{id:"power-1",action}]};
 await env.DB.prepare("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,?,?,?,?,?)").bind(cid,device.id,session,JSON.stringify(plan),"PENDING",Date.now()).run();
 return json({ok:true,command_id:cid,status:"PENDING",action,owner_approved:true},202);
}

async function ownerRevoke(request,env){if(env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true")return json({ok:false,code:"COMPANION_MISSION_REVOCATION_NOT_READY"},503);const a=requireAuth(request,env);if(!a.ok)return a.response;await tables(env);const b=await request.json().catch(()=>({}));const id=safe(b.computer_id);if(!id)return json({ok:false,code:"COMPUTER_ID_REQUIRED"},400);const row=await env.DB.prepare("SELECT id FROM computer_devices WHERE id=?").bind(id).first();if(!row)return json({ok:false,code:"COMPUTER_NOT_FOUND"},404);await proposalTables(env);await env.DB.prepare("DELETE FROM computer_signed_proposals WHERE device_id=?").bind(id).run();await env.DB.prepare("DELETE FROM computer_commands WHERE device_id=?").bind(id).run();await env.DB.prepare("DELETE FROM computer_devices WHERE id=?").bind(id).run();return json({ok:true,computer_id:id,revoked:true})}

async function asset(request,env,name,{allowDevice=false}={}){const owner=requireAuth(request,env);if(!owner.ok){if(!allowDevice)return owner.response;const device=await authDevice(request,env);if(!device.ok)return device.response}if(!env?.ASSETS?.fetch)return json({ok:false,code:"ASSETS_BINDING_UNAVAILABLE"},503);const u=new URL("/"+name,request.url);const r=await env.ASSETS.fetch(new Request(u.toString(),{method:"GET"}));if(!r.ok)return json({ok:false,code:"ASSET_NOT_FOUND"},404);const h=new Headers(r.headers);h.set("content-type","text/plain; charset=utf-8");h.set("content-disposition",`attachment; filename="${name}"`);h.set("cache-control","no-store");return new Response(r.body,{status:200,headers:h})}

async function screenshotView(request,env,url){
 const a=requireAuth(request,env);if(!a.ok)return a.response;
 if(!env?.MEDIA_BUCKET)return json({ok:false,code:"MEDIA_BUCKET_UNAVAILABLE"},503);
 const key=String(url.searchParams.get("key")||"");
 // Never treat an owner-authenticated URL as a durable access grant.
 // Resolve it to the original command/device so HALT and revocation still apply.
 const match=/^computer\/screenshots\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\.png$/.exec(key);
 if(!match||key.includes(".."))return json({ok:false,code:"SCREENSHOT_KEY_INVALID"},400);
 if(!env?.DB)return json({ok:false,code:"COMPUTER_DB_REQUIRED"},503);
 const row=await env.DB.prepare(
  "SELECT c.id,c.device_id,c.status,c.plan_json,d.halted,d.metadata FROM computer_commands c JOIN computer_devices d ON d.id=c.device_id WHERE c.id=? LIMIT 1"
 ).bind(match[2]).first();
 if(!row||
    row.device_id.replace(/[^A-Za-z0-9_.-]/g,"_")!==match[1]||
    row.id.replace(/[^A-Za-z0-9_.-]/g,"_")!==match[2]||
    ![COMPUTER_COMMAND_STATUS.RUNNING,COMPUTER_COMMAND_STATUS.SUCCEEDED].includes(row.status))
  return json({ok:false,code:"SCREENSHOT_ACCESS_REVOKED_OR_UNKNOWN"},404);
 if(Number(row.halted)===1)
  return json({ok:false,code:"SCREENSHOT_OWNER_HALT"},409);
 const metadata=parse(row.metadata,{});
 if(metadata.remote_access_enabled!==true)
  return json({ok:false,code:"SCREENSHOT_LOCAL_ACCESS_REVOKED"},409);
 const plan=parse(row.plan_json,{});
 if(plan.schema==="mel.companion.desktop-view-request/v1"||plan.action==="desktop.view.request"){
  if(plan.schema!=="mel.companion.desktop-view-request/v1"||
     plan.action!=="desktop.view.request"||plan.screen_capture_only!==true||
     plan.requires_local_stop!==true||plan.device_id!==row.device_id||
     !Number.isFinite(Number(plan.expires_at))||Number(plan.expires_at)<=Date.now())
   return json({ok:false,code:"SCREENSHOT_VIEW_EXPIRED_OR_REVOKED"},409);
 }
 let object;
 try{object=await env.MEDIA_BUCKET.get(key)}
 catch{return json({ok:false,code:"SCREENSHOT_STORAGE_UNAVAILABLE"},503)}
 if(!object)return json({ok:false,code:"SCREENSHOT_NOT_FOUND"},404);
 const objectExpiry=Date.parse(String(object.customMetadata?.expiresAt||''));
 if(Number.isFinite(objectExpiry)&&objectExpiry<=Date.now())
  return json({ok:false,code:"SCREENSHOT_VIEW_EXPIRED"},410);
 const headers=new Headers({"content-type":"image/png","cache-control":"no-store","x-content-type-options":"nosniff"});
 return new Response(object.body,{headers});
}

async function sovereigntyCodeArchive(request,env,url){
 const a=await authDevice(request,env);if(!a.ok)return a.response;
 if(a.device.halted)return json({ok:false,code:"OWNER_HALT_ACTIVE"},409);
 if(String(a.device.platform||"").toLowerCase()!=="windows")return json({ok:false,code:"SOVEREIGNTY_ARCHIVE_WINDOWS_REQUIRED"},409);
 const expected=safe(url.searchParams.get("sha"),80).toLowerCase();
 const archive=await getVerifiedShardVaultCodeArchive(env);
 if(!archive?.ok)return json({ok:false,code:archive?.status||"SOVEREIGNTY_ARCHIVE_UNAVAILABLE",details:{status:archive?.status||null}},503);
 const sourceSha=String(archive.source_sha||"").toLowerCase();
 if(expected&&expected!==sourceSha)return json({ok:false,code:"SOVEREIGNTY_ARCHIVE_SHA_MISMATCH",expected_sha:expected,source_sha:sourceSha},409);
 const headers=new Headers({
   "content-type":"application/gzip",
   "content-length":String(archive.byte_length||archive.bytes?.length||0),
   "cache-control":"no-store",
   "x-content-type-options":"nosniff",
   "x-mel-source-sha":sourceSha,
   "x-mel-archive-sha256":String(archive.sha256||""),
   "x-mel-external-reconstruction-verified":archive.external_reconstruction_verified===true?"1":"0",
   "x-mel-archive-source":"external-shards",
   "x-mel-local-copy-checked":archive.local_copy_checked===true?"1":"0",
   "x-mel-held-on":"external-shards-and-companion-pc"
 });
 return new Response(archive.bytes,{status:200,headers});
}

async function computerCompanions(env){
 const now=Date.now();
 const devices=[];
 try{
   const rows=await env.DB.prepare(`SELECT t.device_id,t.model,t.last_seen_at,t.revoked_at,
     s.payload_json,s.updated_at
     FROM device_tokens t
     LEFT JOIN device_status s ON s.device_id=t.device_id
     ORDER BY t.last_seen_at DESC LIMIT 20`).all();
   for(const row of rows.results||[]){
     let status={};try{status=JSON.parse(row.payload_json||"{}")}catch{}
     devices.push({
       device_id:row.device_id,
       name:safe(status.name,80)||"MEL MINI",
       model:safe(row.model,120)||"waveshare-terminal",
       kind:"mini",
       online:row.revoked_at==null&&now-Number(row.last_seen_at||0)<30000,
       last_seen_at:Number(row.last_seen_at||0),
       phase:safe(status.phase,40)||null,
       firmware:safe(status.firmware,80)||null,
       battery:Number.isFinite(Number(status.battery))?Number(status.battery):null,
       wifi_rssi:Number.isFinite(Number(status.wifi_rssi))?Number(status.wifi_rssi):null,
       camera:status.camera??null,
       microphone:status.microphone??null,
       speaker:status.speaker??null,
       live_stream:false
     });
   }
 }catch{}
 try{
   const rows=await env.DB.prepare(`SELECT t.device_id,t.name,t.app_version,t.last_seen_at,t.revoked_at,
     s.payload_json,s.updated_at
     FROM android_device_tokens t
     LEFT JOIN android_device_status s ON s.device_id=t.device_id
     ORDER BY t.last_seen_at DESC LIMIT 50`).all();
   const androidCandidates=(rows.results||[]).map(row=>{
     let status={};try{status=JSON.parse(row.payload_json||"{}")}catch{}
     const name=safe(row.name,80)||"MEL Android";
     return {
       device_id:row.device_id,
       name,
       model:"android-companion",
       kind:"android",
       online:row.revoked_at==null&&now-Number(row.last_seen_at||0)<ANDROID_ONLINE_MS,
       last_seen_at:Number(row.last_seen_at||0),
       phase:safe(status.phase,40)||null,
       firmware:safe(row.app_version,80)||safe(status.app_version,80)||null,
       battery:Number.isFinite(Number(status.battery))?Number(status.battery):null,
       wifi_rssi:null,
       camera:status.camera??true,
       microphone:true,
       speaker:true,
       network:safe(status.network,40)||null,
       charging:status.charging===true,
       live_stream:false,
       dedupe_key:name.toLowerCase()
     };
   });
   const activeKeys=new Set(androidCandidates.filter(device=>device.online).map(device=>device.dedupe_key));
   const keptOfflineKeys=new Set();
   for(const candidate of androidCandidates){
     if(candidate.online){
       const {dedupe_key,...device}=candidate;
       devices.push(device);
       continue;
     }
     if(activeKeys.has(candidate.dedupe_key)||keptOfflineKeys.has(candidate.dedupe_key)) continue;
     keptOfflineKeys.add(candidate.dedupe_key);
     const {dedupe_key,...device}=candidate;
     devices.push(device);
   }
 }catch{}
 const miniDevices=devices.filter(device=>device.kind==="mini")
   .sort((a,b)=>(Number(b.online)-Number(a.online))||Number(b.last_seen_at||0)-Number(a.last_seen_at||0));
 const androidDevices=devices.filter(device=>device.kind==="android")
   .sort((a,b)=>(Number(b.online)-Number(a.online))||Number(b.last_seen_at||0)-Number(a.last_seen_at||0));
 const visibleDevices=[];
 if(miniDevices[0]) visibleDevices.push(miniDevices[0]);
 if(androidDevices[0]) visibleDevices.push(androidDevices[0]);
 return json({ok:true,devices:visibleDevices});
}
// Apply only the fields published by this heartbeat to the live SQLite row.
 // JSON null must remain null and nested diagnostic objects must be replaced,
 // not recursively merged. A heartbeat can never write the archive marker.
export function heartbeatMetadataUpdate(patch){
 const base="CASE WHEN json_valid(metadata) THEN CASE WHEN json_type(metadata)='object' THEN metadata ELSE '{}' END ELSE '{}' END";
 const entries=Object.entries(patch).filter(([key,value])=>value!==undefined);
 if(entries.length>45||entries.some(([key])=>!(/^[a-z_][a-z0-9_]*$/.test(key))||key==="association_archived_at"))
  throw new Error("COMPUTER_HEARTBEAT_PATCH_INVALID");
 const bindings=entries.flatMap(([key,value])=>["$."+key,JSON.stringify(value)]);
 return {sql:entries.length?"json_set("+base+","+entries.map(()=> "?,json(?)").join(",")+")":base,bindings};
}

async function heartbeat(request,env,a){
 const b=await request.json().catch(()=>({}));
 const row=await env.DB.prepare("SELECT metadata FROM computer_devices WHERE id=? LIMIT 1").bind(a.device.id).first();
 let metadata={};try{metadata=JSON.parse(row?.metadata||"{}")}catch{}
 const remoteAccessWasEnabled=metadata.remote_access_enabled===true;
 const now=Date.now();
 const engineBeat=typeof b.engine_version==="string"&&b.engine_version.trim().length>0;
 const heartbeatApps=engineBeat?normalizeHeartbeatApps(b.allowed_apps):null;
 const supervisorBeat=!engineBeat&&b.version!==undefined;
 const patch={};
 if(supervisorBeat&&b.version!==undefined)patch.version=b.version||null;
 if(engineBeat){
  patch.engine_version=b.engine_version.trim();
  patch.local_only_ollama_contract=b.local_only_ollama_contract==="v1"?"v1":null;
  patch.local_only_model_digest_contract=versionAtLeast(patch.engine_version,"1.5.44")&&patch.local_only_ollama_contract==="v1"&&b.local_only_model_digest_contract==="v1"?"v1":null;
 }
 if(engineBeat||b.remote_access_enabled===false){
  patch.local_control_grant=engineBeat&&b.remote_access_enabled===true&&
   ["active","legacy","inactive"].includes(b.local_control_grant)?b.local_control_grant:null;
 }
 // Only the authenticated engine publishes its currently consented local roots.
 if(engineBeat&&Array.isArray(b.allowed_paths))patch.allowed_paths=b.allowed_paths.filter(p=>typeof p==="string"&&/^[A-Za-z]:\\/.test(p)&&p.length<=4096&&!p.includes("\u0000")).slice(0,64);
 if(b.engine_refresh_status!==undefined)patch.engine_refresh_status=safe(b.engine_refresh_status,80)||null;
 if(b.engine_refresh_at!==undefined&&Number.isFinite(Number(b.engine_refresh_at)))patch.engine_refresh_at=Number(b.engine_refresh_at);
 if(b.engine_refresh_error!==undefined)patch.engine_refresh_error=safe(b.engine_refresh_error,180)||null;
 if(engineBeat){
   // Server receipt time only. A fast PC clock must not look like a future
   // heartbeat, and this callback must not refresh the supervisor's presence.
   patch.engine_heartbeat_at=now;
   patch.engine_direct_heartbeat_at=now;
   // Separate from the native supervisor heartbeat; never retain an old engine diagnosis.
   patch.command_queue_diag=["starting","supervision_failed","proposal_poll_failed","journal_read_failed","journal_delivery_failed","journal_cleanup_failed","claim_failed","halted","executing","processing_failed","completed","idle"].includes(b.command_queue_state)
    ?{state:b.command_queue_state,received_at:now}:null;
   const sessionId=Number(b.windows_session_id);
   patch.windows_session_id=Number.isSafeInteger(sessionId)&&sessionId>=0?sessionId:null;
   patch.windows_interactive=b.windows_interactive===true;
 }
 if(engineBeat||b.remote_access_enabled===false){
  patch.ui_event_history=null;
  if(engineBeat&&!a.device.halted&&b.remote_access_enabled===true&&patch.windows_interactive&&patch.windows_session_id>0&&
     typeof b.ui_event_epoch==="string"&&/^[a-f0-9]{32}$/.test(b.ui_event_epoch)&&
     Array.isArray(b.ui_events)&&b.ui_events.length<=16){
   const ui_events=b.ui_events
    .filter(event=>Number.isSafeInteger(event?.sequence)&&event.sequence>0&&["foreground","focus"].includes(event.kind))
    .map(({sequence,kind})=>({sequence,kind}));
   if(ui_events.length===b.ui_events.length&&ui_events.every((event,index)=>index===0||event.sequence===ui_events[index-1].sequence+1))
    patch.ui_event_history={ui_event_epoch:b.ui_event_epoch,ui_events,received_at:now};
  }
 }
 if(engineBeat||b.remote_access_enabled===false){
  patch.signed_consent_progress=null;
  const progress=b.signed_consent_progress;
  if(engineBeat&&!a.device.halted&&b.remote_access_enabled===true&&patch.windows_interactive&&patch.windows_session_id>0&&
     typeof progress?.request_id==="string"&&/^[a-f0-9]{32}$/.test(progress.request_id)&&
     ["dialog_requested","window_foreground","window_visible_background","window_not_visible"].includes(progress.display)&&
     ["prompt_no_valid_grant","prompt_grant_not_applicable"].includes(progress.consent_path)){
   patch.signed_consent_progress={request_id:progress.request_id,display:progress.display,consent_path:progress.consent_path,
    consent_reason:["single_use_action","grant_missing_or_invalid","action_or_target_outside_grant","target_or_configuration_unreadable"].includes(progress.consent_reason)?progress.consent_reason:null,reported_at:now};
  }
 }
 if(supervisorBeat)patch.supervisor_heartbeat_at=now;
 const diag=b.heartbeat_diag;
 if(diag&&typeof diag==="object"){
  const rawCode=typeof diag.last_error_code==="string"?diag.last_error_code.replace(/[^A-Za-z0-9_]/g,"").toUpperCase().slice(0,80):"";
  const code=rawCode||null;
  const httpMs=Number(diag.http_ms);
  const failures=Number(diag.consecutive_failures);
  patch.heartbeat_diag={
   source:engineBeat?"powershell":"windows",
   ...(engineBeat&&["ack_mismatch","http_rejected","transport_or_local_failure"].includes(diag.receipt_failure)
    ?{receipt_failure:diag.receipt_failure}:{}),
   ...(engineBeat&&diag.receipt_delivery==="retry_pending"&&diag.receipt_failure==="http_rejected"&&Number.isInteger(diag.receipt_http_status)&&diag.receipt_http_status>=400&&diag.receipt_http_status<=599
    ?{receipt_http_status:diag.receipt_http_status}:{}),
   ...(engineBeat&&["acknowledged","retry_pending","expired_or_device_changed","quarantined"].includes(diag.receipt_delivery)
    ?{receipt_delivery:diag.receipt_delivery}:{}),
   ...(engineBeat&&["connected","http_fallback"].includes(diag.wake_state)?{wake_state:diag.wake_state}:{}),
   ...(engineBeat&&["socket_closed","connect_timeout","transport_failure","wake_dns_failure","wake_tls_failure","wake_http_rejected","wake_network_failure","wake_protocol_error","wake_receive_failure","wake_connect_failure"].includes(diag.wake_failure)?{wake_failure:diag.wake_failure}:{}),
   received_at:now,
   last_error_code:code,
   http_ms:Number.isFinite(httpMs)&&httpMs>=0&&httpMs<=60000?Math.round(httpMs):null,
   engine_process_running:diag.engine_process_running===true,
   consecutive_failures:Number.isSafeInteger(failures)&&failures>=0&&failures<=1000?failures:null
  };
 }
 if(b.hostname!==undefined)patch.hostname=b.hostname||null;
 if(b.user!==undefined)patch.user=b.user||null;
 // Reflect the local Companion toggle on every authenticated heartbeat.
 // Never elevate permission from a non-boolean or absent value.
 if(typeof b.remote_access_enabled==="boolean")patch.remote_access_enabled=b.remote_access_enabled;
 // Invalidate every outstanding proposal when local consent is withdrawn.
 // Before a later re-enable, clear again so a failed/late revoke cannot revive
 // a proposal issued under the previous consent epoch.
 if(b.remote_access_enabled===true&&!remoteAccessWasEnabled){
  if(!await revokeOpenCompanionProposals(env,a.device.id))
   return json({ok:false,code:"COMPANION_PROPOSAL_REVOKE_FAILED"},503);
 }
 // Local MEL development executor supervised by the Companion (owner opt-in).
 // GPT6 2026-10-21: status-only heartbeat metadata, no change in permissions.
 if(engineBeat){
  const devExecutor=String(b?.dev_executor?.status||"");
  const executorBeat=Number(b?.dev_executor?.heartbeat_at);
  const confirmed=Number.isSafeInteger(executorBeat)&&executorBeat>0&&executorBeat<=now&&now-executorBeat<60000;
  patch.dev_executor_status=/^[A-Z_]{1,40}$/.test(devExecutor)?(devExecutor==='RUNNING'&&!confirmed?'UNAVAILABLE':devExecutor):null;
  patch.dev_executor_heartbeat_at=confirmed?executorBeat:null;
 }
 // Separate, locally controlled opt-in for optional MEL compute acceleration.
 // Remote PC access permission does not imply permission to use CPU/GPU.
 // Fail closed on every heartbeat: legacy clients and malformed values cannot
 // preserve a previous opt-in after the local control disappears.
 patch.local_compute_enabled=b.local_compute_enabled===true;
 patch.local_compute_gpu_enabled=patch.local_compute_enabled&&b.local_compute_gpu_enabled===true;
 if(["light","balanced","performance"].includes(b.local_compute_profile))
   patch.local_compute_profile=b.local_compute_profile;
 const telemetry=b.local_compute_telemetry;
 if(patch.local_compute_enabled && telemetry && typeof telemetry==="object" &&
    Number.isFinite(telemetry.cpu_percent)&&telemetry.cpu_percent>=0&&telemetry.cpu_percent<=100 &&
    Number.isFinite(telemetry.free_ram_mb)&&telemetry.free_ram_mb>=0 &&
    Number.isSafeInteger(telemetry.active_jobs)&&telemetry.active_jobs>=0 &&
    typeof telemetry.on_battery==="boolean"&&typeof telemetry.user_busy==="boolean"&&
    typeof telemetry.gpu_available==="boolean"){
   patch.local_compute_telemetry={
     observed_at:now,cpu_percent:telemetry.cpu_percent,free_ram_mb:telemetry.free_ram_mb,
     on_battery:telemetry.on_battery,user_busy:telemetry.user_busy,
     gpu_available:telemetry.gpu_available,active_jobs:telemetry.active_jobs
   };
 }else if(shouldInvalidateOptionalComputeTelemetryOnHeartbeat({
   enabled:patch.local_compute_enabled,body:b
 })){
   // Native heartbeat with a missing/invalid sample invalidates it. The
   // separate PowerShell engine heartbeat carries no CPU sample and MUST NOT
   // erase a still-fresh native reading; admission still expires after 10 s.
   patch.local_compute_telemetry=null;
 }
 if(b.screen&&typeof b.screen==="object")patch.screen=b.screen;
 if(b.active_window!==undefined)patch.active_window=b.active_window||null;
 metadata={...metadata,...patch};
 const update=heartbeatMetadataUpdate(patch);
 if(supervisorBeat){
  await env.DB.prepare(`UPDATE computer_devices SET last_seen_at=?,metadata=${update.sql} WHERE id=?`)
   .bind(now,...update.bindings,a.device.id).run();
 }else if(engineBeat&&heartbeatApps!==null){
  // The authenticated Engine is the source of the owner's current application
  // allowlist. PowerShell is accepted only when explicitly present in this
  // complete local snapshot; it is never part of DEFAULT_APPS.
  await env.DB.prepare(`UPDATE computer_devices SET allowed_apps=?,metadata=${update.sql} WHERE id=?`)
   .bind(JSON.stringify(heartbeatApps),...update.bindings,a.device.id).run();
 }else{
  await env.DB.prepare(`UPDATE computer_devices SET metadata=${update.sql} WHERE id=?`)
   .bind(...update.bindings,a.device.id).run();
 }
 if(b.remote_access_enabled===false){
  if(!await revokeOpenCompanionProposals(env,a.device.id))
   return json({ok:false,code:"COMPANION_PROPOSAL_REVOKE_FAILED"},503);
 }
 const supervisorAt=Number(metadata.supervisor_heartbeat_at||0);
 const engineDirectAt=Number(metadata.engine_direct_heartbeat_at||0);
 const pcOnline=supervisorAt>0&&supervisorAt<=now&&now-supervisorAt<35000;
 const engineOnline=engineDirectAt>0&&engineDirectAt<=now&&now-engineDirectAt<35000;
 const remoteAllowed=metadata.remote_access_enabled===true;
 const computeAdmission=evaluateMeasuredOptionalCompute({
   enabled:metadata.local_compute_enabled===true,
   profile:metadata.local_compute_profile||"off",online:engineOnline,
   halted:a.device.halted===true,telemetry:metadata.local_compute_telemetry,now
 });
 const presence={
  pc_online:pcOnline,
  engine_online:engineOnline,
  remote_access_allowed:remoteAllowed,
  local_ai_ready:computeAdmission.allowed===true,
  reconnecting:pcOnline&&now-supervisorAt>20000,
  offline:!pcOnline
 };
 const engineVersion=safe(metadata.engine_version,80)||null;
 const engineUpdateRequired=!versionAtLeast(engineVersion,CURRENT_COMPANION_ENGINE_VERSION);
 const githubRelay=await readCompanionRelayPresence(env,now);
 return json({
   ok:true,
   server_time:now,
   github_relay:githubRelay,
   presence,
   engine_online:engineOnline,
   local_compute_enabled:metadata.local_compute_enabled===true,
   local_compute_gpu_enabled:metadata.local_compute_gpu_enabled===true,
   local_compute_admission:{allowed:computeAdmission.allowed,reason:computeAdmission.reason},
   engine_version:engineVersion,
   engine_last_seen_at:engineDirectAt||null,
   supervisor_last_seen_at:supervisorAt||null,
   required_engine_version:MIN_SOVEREIGN_AI_ENGINE_VERSION,
   engine_update_required:engineUpdateRequired,
   engine_refresh_status:safe(metadata.engine_refresh_status,80)||null,
   engine_refresh_at:Number(metadata.engine_refresh_at||0)||null,
   engine_refresh_error:safe(metadata.engine_refresh_error,180)||null
 })
}
async function controlState(request,env,a,url){
 // Device-authenticated, read only, and scoped to one command on this PC.
 // A new opt-in does not revive a command cancelled by a prior STOP.
 const id=safe(url.searchParams.get("command_id"));
 if(!id)return json({ok:false,code:"COMPUTER_CONTROL_COMMAND_REQUIRED"},400);
 const command=await env.DB.prepare("SELECT id,device_id,session_id,status,plan_json FROM computer_commands WHERE id=? AND device_id=? LIMIT 1")
  .bind(id,a.device.id).first();
 if(!command)return json({ok:true,permitted:false,code:"COMPUTER_CONTROL_COMMAND_NOT_RUNNING"});
 const plan=parse(command.plan_json,{});
 if(isMax2PinnedCommand(plan)){
  if(command.status!=="RUNNING")return json({ok:true,permitted:false,code:"COMPUTER_CONTROL_COMMAND_NOT_RUNNING"});
  try{
   const fence=await readMax2LocalCommandClaimFence({env,row:command,plan,mode:'running'});
   const live=fence.ok&&await env.DB.prepare("SELECT id FROM computer_commands WHERE id=? AND device_id=? AND status='RUNNING'"+fence.sql)
    .bind(id,a.device.id,...fence.bindings).first();
   if(!live)return json({ok:true,permitted:false,code:fence.code||"MAX2_LOCAL_COMMAND_AUTHORITY_REQUIRED"});
  }catch{return json({ok:true,permitted:false,code:"MAX2_LOCAL_COMMAND_AUTHORITY_REQUIRED"});}
 }
 if(requiresPowerShellPermission(plan)){
  const grant=await checkPowerShellGrant(env,a.device.id,plan);
  if(!grant.ok){
   if(command.status==="RUNNING"){
    try{await failComputerCommand(env,id,a.device.id,COMPUTER_COMMAND_STATUS.RUNNING,grant.code||"PERMISSION_GRANT_REVOKED");}
    catch{return json({ok:true,permitted:false,code:"PERMISSION_BROKER_UNAVAILABLE"});}
   }
   return json({ok:true,permitted:false,code:grant.code||"PERMISSION_GRANT_REVOKED"});
  }
 }
 const device=await env.DB.prepare("SELECT halted,metadata FROM computer_devices WHERE id=? LIMIT 1")
  .bind(a.device.id).first();
 const halted=!device||Number(device.halted)===1;
 const localEnabled=parse(device?.metadata,{})?.remote_access_enabled===true;
 const permitted=command.status==="RUNNING"&&!halted&&localEnabled;
 return json({ok:true,permitted,code:permitted?"AUTHORIZED":halted?"OWNER_HALT_ACTIVE":!localEnabled?"REMOTE_ACCESS_DISABLED_LOCALLY":"COMPUTER_CONTROL_COMMAND_NOT_RUNNING"});
}

async function claim(env,a){
 // Existing queued commands have no mission/lease binding; never deliver them in exclusive mode.
 if(env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true")return json({ok:false,code:"COMPANION_MISSION_ROUTE_NOT_READY"},503);
 if(a.device.halted)return json({ok:true,halted:true,command:null});
 const r=await env.DB.prepare("SELECT * FROM computer_commands WHERE device_id=? AND status=? ORDER BY created_at ASC LIMIT 1").bind(a.device.id,"PENDING").first();
 if(!r)return json({ok:true,halted:false,command:null});
 const plan=parse(r.plan_json,{});
 const needsPowerShell=requiresPowerShellPermission(plan);
 if(needsPowerShell){
  const grant=await checkPowerShellGrant(env,a.device.id,plan);
  if(!grant.ok){
   if(grant.unavailable)return json({ok:false,code:grant.code||"PERMISSION_BROKER_UNAVAILABLE"},503);
   const code=grant.code||"PERMISSION_GRANT_REVOKED";
   if(!await failComputerCommand(env,r.id,a.device.id,COMPUTER_COMMAND_STATUS.PENDING,code))
    return json({ok:false,code:"COMPUTER_CLAIM_REVALIDATION_RACE"},409);
   return json({ok:true,halted:false,command:null,blocked_command:{id:r.id,code}});
  }
 }
 if(await expireQueuedLocalModelCommand(env.DB, r, Date.now())) {
  return json({ok:true,halted:false,command:null,blocked_command:{id:r.id,code:"LOCAL_MODEL_REQUEST_EXPIRED"}});
 }
 // A queued GUI action must never be handed to a device after its owner has
 // disabled remote control, even if it was approved before the opt-out.
 // The Windows agent also checks the local switch before each real step.
 if(plan.schema==="mel.devices.computer-use.v1"&&a.device.metadata?.remote_access_enabled!==true){
  const rejected=await env.DB.prepare("UPDATE computer_commands SET status=?,finished_at=?,error_code=? WHERE id=? AND device_id=? AND status=?")
   .bind(COMPUTER_COMMAND_STATUS.FAILED,Date.now(),"REMOTE_ACCESS_DISABLED_LOCALLY",r.id,a.device.id,"PENDING").run();
  if(!rejected||rejected.success===false||Number(rejected.meta?.changes)!==1)
   return json({ok:false,code:"COMPUTER_CLAIM_REVALIDATION_RACE"},409);
  return json({ok:true,halted:false,command:null,blocked_command:{id:r.id,code:"REMOTE_ACCESS_DISABLED_LOCALLY"}});
 }
 const max2Claim=await readMax2LocalCommandClaimFence({env,row:r,plan});
 const computeVerdict=max2Claim.ok?evaluateQueuedOptionalComputeClaim({
   plan,device:a.device,now:Date.now()
 }):max2Claim;
 if(!computeVerdict.ok){
   const updated=await env.DB.prepare("UPDATE computer_commands SET status=?,finished_at=?,error_code=? WHERE id=? AND device_id=? AND status=?")
    .bind(COMPUTER_COMMAND_STATUS.FAILED,Date.now(),computeVerdict.code,r.id,a.device.id,"PENDING").run();
   if(!updated||updated.success===false||Number(updated.meta?.changes)!==1)
     return json({ok:false,code:"COMPUTER_CLAIM_REVALIDATION_RACE"},409);
   return json({ok:true,halted:false,command:null,blocked_command:{id:r.id,code:computeVerdict.code}});
 }
 if(plan.schema==="mel.companion.desktop-view-request/v1" || plan.action==="desktop.view.request"){
  // A previously queued request must not outlive a local opt-out reported
  // after the owner queued it but before the Windows agent claimed it.
  const verdict=a.device.metadata?.remote_access_enabled===true
   ?evaluateDesktopViewClaim({plan,device:a.device,now:Date.now()})
   :{ok:false,code:"REMOTE_ACCESS_DISABLED_LOCALLY"};
  if(!verdict.ok){
   await env.DB.prepare("UPDATE computer_commands SET status=?,finished_at=?,error_code=? WHERE id=? AND device_id=? AND status=?").bind(COMPUTER_COMMAND_STATUS.FAILED,Date.now(),verdict.code,r.id,a.device.id,"PENDING").run();
   return json({ok:true,halted:false,command:null,blocked_command:{id:r.id,code:verdict.code}});
  }
 }
 // The authenticated device snapshot is not a lock: owner STOP may race
 // between the initial SELECT and the final claim.
 const grantFence=needsPowerShell?POWER_SHELL_GRANT_FENCE:"";
 const claimBindings=["RUNNING",Date.now(),r.id,a.device.id,"PENDING",a.device.id];
 if(needsPowerShell){
  claimBindings.push(plan.permission_grant_id,plan.permission_owner_id,a.device.id,a.device.id,Date.now());
 }
 const update=await env.DB.prepare("UPDATE computer_commands SET status=?,claimed_at=? WHERE id=? AND device_id=? AND status=? AND EXISTS (SELECT 1 FROM computer_devices WHERE id=? AND halted=0)"+grantFence+max2Claim.sql)
  .bind(...claimBindings,...max2Claim.bindings).run();
 if(!update || update.success===false || Number(update.meta?.changes)!==1){
  if(needsPowerShell){
   const latestGrant=await checkPowerShellGrant(env,a.device.id,plan);
   if(!latestGrant.ok&&!latestGrant.unavailable){
    const code=latestGrant.code||"PERMISSION_GRANT_REVOKED";
    if(await failComputerCommand(env,r.id,a.device.id,COMPUTER_COMMAND_STATUS.PENDING,code))
     return json({ok:true,halted:false,command:null,blocked_command:{id:r.id,code}});
   }
  }
  return json({ok:false,code:"COMPUTER_CLAIM_NOT_CONFIRMED"},409);
 }
 return json({ok:true,halted:false,command:{id:r.id,session_id:r.session_id,plan}});
}
// A timed-out, read-only observation is no longer useful. Acknowledge its
// disposal, not its execution, to unblock legacy durable receipt journals.
// Never discard receipts for input, file operations, PowerShell or screenshots.
export function mayDiscardExpiredObservationReceipt(row){
 if(row?.status!=="FAILED"||
    !["COMPUTER_AGENT_TIMEOUT","COMPUTER_COMMAND_CANCELLED"].includes(row.error_code)||
    row.result_json!==null||!Number.isSafeInteger(row.claimed_at)||row.claimed_at<=0||
    !Number.isSafeInteger(row.finished_at)||row.finished_at<row.claimed_at)return false;
 const plan=parse(row.plan_json,{});
 return plan?.schema==="mel.devices.computer-use.v1"&&Array.isArray(plan.steps)&&
  plan.steps.length===1&&plan.steps[0]?.action==="ui.snapshot"&&!plan.cleanup_on_completion;
}
// A claimed terminal row is immutable. Recovery only instructs a newer
// engine to archive its encrypted receipt; it does not accept its contents.
export function mayQuarantineTerminalReceipt(row){
 return !!row&&["SUCCEEDED","FAILED"].includes(row.status)&&
  Number.isSafeInteger(row.claimed_at)&&row.claimed_at>0&&
  Number.isSafeInteger(row.finished_at)&&row.finished_at>=row.claimed_at;
}
async function result(request,env,a){
 const b=await request.json().catch(()=>({}));
 const id=safe(b.command_id);
 if(!id)return json({ok:false,code:"COMPUTER_RESULT_ID_REQUIRED"},400);
 // A lost HTTP acknowledgment must not turn an already recorded execution into a failure.
 const saved=await env.DB.prepare("SELECT status,result_json,error_code,plan_json,claimed_at,finished_at FROM computer_commands WHERE id=? AND device_id=? LIMIT 1").bind(id,a.device.id).first();
 if(saved&&saved.status===(b.ok===true?COMPUTER_COMMAND_STATUS.SUCCEEDED:COMPUTER_COMMAND_STATUS.FAILED)&&
    saved.result_json===JSON.stringify(b.result??null)&&
    (saved.error_code||null)===(b.error_code?safe(b.error_code):null))
   return json({ok:true,already_recorded:true});
 // Only new engines explicitly supporting ciphertext quarantine get this
 // disposition. Older engines must retain their existing refusal behavior.
 if(b.receipt_recovery==="quarantine-v1"&&typeof b.ok==="boolean"&&mayQuarantineTerminalReceipt(saved))
  return json({ok:true,command_id:id,computer_id:a.device.id,disposition:"quarantine_terminal_receipt",executed:null,verified:false});
 // The device identity and command ID are already bound by the exact SELECT.
 // Leave the FAILED row, error code and terminal timestamp unchanged; neither
 // save the expired snapshot nor treat this acknowledgement as a success.
 if(typeof b.ok==="boolean"&&mayDiscardExpiredObservationReceipt(saved))
  return json({ok:true,command_id:id,disposition:"discarded_expired_observation",executed:null});
 let resultPermissionPlan=null;
 if(b.ok===true){
  const current=await env.DB.prepare("SELECT status,plan_json FROM computer_commands WHERE id=? AND device_id=? LIMIT 1").bind(id,a.device.id).first();
  if(!current||current.status!=="RUNNING")return json({ok:false,code:"COMPUTER_RESULT_NOT_RUNNING"},409);
  const plan=parse(current.plan_json,{});
  if(requiresPowerShellPermission(plan)){
   const grant=await checkPowerShellGrant(env,a.device.id,plan);
   if(!grant.ok){
    const code=grant.code||"PERMISSION_GRANT_REVOKED";
    try{
     if(!await failComputerCommand(env,id,a.device.id,COMPUTER_COMMAND_STATUS.RUNNING,code))
      return json({ok:false,code:"COMPUTER_RESULT_NOT_RUNNING"},409);
    }catch{return json({ok:false,code:"PERMISSION_BROKER_UNAVAILABLE"},503);}
    return json({ok:false,code},409);
   }
   resultPermissionPlan=plan;
  }
  // A late Ollama result is evidence of a finished local call, NOT a timely
  // MEL response. Mark it failed instead of creating a false SUCCEEDED proof.
  const aiResultVerdict=evaluateOptionalAiResultDeadline({plan,now:Date.now()});
  if(!aiResultVerdict.ok){
   const expired=await env.DB.prepare("UPDATE computer_commands SET status=?,finished_at=?,error_code=? WHERE id=? AND device_id=? AND status=?")
    .bind(COMPUTER_COMMAND_STATUS.FAILED,Date.now(),aiResultVerdict.code,id,a.device.id,"RUNNING").run();
   if(!expired||expired.success===false||Number(expired.meta?.changes)!==1)
    return json({ok:false,code:"COMPUTER_RESULT_NOT_RUNNING"},409);
   return json({ok:false,code:aiResultVerdict.code},409);
  }
  const aiProof=evaluateOptionalAiResultProof({plan,result:b.result});
  if(!aiProof.ok){
   const denied=await env.DB.prepare("UPDATE computer_commands SET status=?,finished_at=?,error_code=? WHERE id=? AND device_id=? AND status=?")
    .bind(COMPUTER_COMMAND_STATUS.FAILED,Date.now(),aiProof.code,id,a.device.id,"RUNNING").run();
   if(!denied||denied.success===false||Number(denied.meta?.changes)!==1)
    return json({ok:false,code:"COMPUTER_RESULT_NOT_RUNNING"},409);
   return json({ok:false,code:aiProof.code},409);
  }
  // Legacy computer.quick uses the computer-use screen.capture step, not the
  // dedicated desktop.view.request plan. Its success must be equally truthful.
  const steps=Array.isArray(plan.steps)?plan.steps:[];
  if(plan.schema==="mel.devices.computer-use.v1"&&steps.some(step=>step?.action==="screen.capture")){
   const outputs=b.result?.outputs;
   const key=`computer/screenshots/${a.device.id.replace(/[^A-Za-z0-9_.-]/g,"_")}/${id.replace(/[^A-Za-z0-9_.-]/g,"_")}.png`;
   const expectedUrl=`${new URL(request.url).origin}${COMPUTER_API_BASE}/screenshot?key=${encodeURIComponent(key)}`;
   if(!Array.isArray(outputs)||outputs.length!==steps.length||
      steps.some((step,i)=>step?.action==="screen.capture"&&(
        outputs[i]?.action!=="screen.capture"||
        outputs[i]?.screenshot_key!==key||
        outputs[i]?.view_url!==expectedUrl)))
    return json({ok:false,code:"SCREENSHOT_RESULT_PROOF_INVALID"},409);
   const device=await env.DB.prepare("SELECT halted,metadata FROM computer_devices WHERE id=? LIMIT 1").bind(a.device.id).first();
   if(!device||Number(device.halted)===1||parse(device.metadata,{})?.remote_access_enabled!==true)
    return json({ok:false,code:"SCREENSHOT_RESULT_AUTH_INVALID"},409);
   if(typeof env?.MEDIA_BUCKET?.head!=="function")
    return json({ok:false,code:"SCREENSHOT_RESULT_STORAGE_UNAVAILABLE"},503);
   let image;
   try{image=await env.MEDIA_BUCKET.head(key)}
   catch{return json({ok:false,code:"SCREENSHOT_RESULT_STORAGE_UNAVAILABLE"},503)}
   if(!image||Number(image.size)<=0)
    return json({ok:false,code:"SCREENSHOT_RESULT_IMAGE_MISSING"},409);
  }
  if(plan.schema==="mel.companion.desktop-view-request/v1"||plan.action==="desktop.view.request"){
   // A device may only mark a one-shot desktop view as succeeded if the image
   // actually reached R2 under the exact device/command key.
   const device=await env.DB.prepare("SELECT halted,metadata FROM computer_devices WHERE id=? LIMIT 1").bind(a.device.id).first();
   if(!device||Number(device.halted)===1||parse(device.metadata,{})?.remote_access_enabled!==true||plan.schema!=="mel.companion.desktop-view-request/v1"||
      plan.action!=="desktop.view.request"||plan.screen_capture_only!==true||
      plan.device_id!==a.device.id||!Number.isFinite(Number(plan.expires_at))||
      Number(plan.expires_at)<=Date.now())
    return json({ok:false,code:"SCREENSHOT_RESULT_AUTH_INVALID"},409);
   const key=`computer/screenshots/${a.device.id.replace(/[^A-Za-z0-9_.-]/g,"_")}/${id.replace(/[^A-Za-z0-9_.-]/g,"_")}.png`;
   const expectedUrl=`${new URL(request.url).origin}${COMPUTER_API_BASE}/screenshot?key=${encodeURIComponent(key)}`;
   const outputs=b.result?.outputs;
   if(!Array.isArray(outputs)||outputs.length!==1||b.result?.capture_count!==1||
      outputs[0]?.action!=="desktop.view.request"||outputs[0]?.screenshot_key!==key||
      outputs[0]?.view_url!==expectedUrl)
    return json({ok:false,code:"SCREENSHOT_RESULT_PROOF_INVALID"},409);
   if(typeof env?.MEDIA_BUCKET?.head!=="function")
    return json({ok:false,code:"SCREENSHOT_RESULT_STORAGE_UNAVAILABLE"},503);
   let image;
   try{image=await env.MEDIA_BUCKET.head(key)}catch{return json({ok:false,code:"SCREENSHOT_RESULT_STORAGE_UNAVAILABLE"},503)}
   if(!image||Number(image.size)<=0)
    return json({ok:false,code:"SCREENSHOT_RESULT_IMAGE_MISSING"},409);
  }
 }
 const finishedAt=Date.now();
 const resultBindings=[b.ok===true?COMPUTER_COMMAND_STATUS.SUCCEEDED:COMPUTER_COMMAND_STATUS.FAILED,finishedAt,JSON.stringify(b.result??null),b.error_code?safe(b.error_code):null,id,a.device.id,"RUNNING",a.device.id];
 if(resultPermissionPlan)
  resultBindings.push(resultPermissionPlan.permission_grant_id,resultPermissionPlan.permission_owner_id,a.device.id,a.device.id,finishedAt);
 const update=await env.DB.prepare("UPDATE computer_commands SET status=?,finished_at=?,result_json=?,error_code=? WHERE id=? AND device_id=? AND status=? AND EXISTS (SELECT 1 FROM computer_devices WHERE id=? AND halted=0)"+(resultPermissionPlan?POWER_SHELL_GRANT_FENCE:""))
  .bind(...resultBindings).run();
 if(!update||update.success===false||Number(update.meta?.changes)!==1){
  if(resultPermissionPlan){
   const latest=await checkPowerShellGrant(env,a.device.id,resultPermissionPlan);
   if(latest.unavailable)return json({ok:false,code:latest.code||"PERMISSION_BROKER_UNAVAILABLE"},503);
   if(!latest.ok){
    const code=latest.code||"PERMISSION_GRANT_REVOKED";
    try{
     if(await failComputerCommand(env,id,a.device.id,COMPUTER_COMMAND_STATUS.RUNNING,code))
      return json({ok:false,code},409);
    }catch{return json({ok:false,code:"PERMISSION_BROKER_UNAVAILABLE"},503);}
   }
  }
  return json({ok:false,code:"COMPUTER_RESULT_NOT_RUNNING"},409);
 }
 return json({ok:true});
}
// A device token never authorizes arbitrary screenshot uploads. The queued, running
// command itself must explicitly request the image. Local device opt-in is checked separately.
function screenshotPlanAuthorized(plan,deviceId,sessionId,now){
 if(!plan||typeof plan!=="object")return false;
 if(plan.schema==="mel.companion.desktop-view-request/v1"||plan.action==="desktop.view.request")
  return plan.schema==="mel.companion.desktop-view-request/v1"&&
   plan.action==="desktop.view.request"&&plan.screen_capture_only===true&&
   plan.requires_local_stop===true&&plan.device_id===deviceId&&
   plan.session_id===sessionId&&Number.isSafeInteger(plan.expires_at)&&
   plan.expires_at>now;
 return plan.schema==="mel.devices.computer-use.v1"&&Array.isArray(plan.steps)&&
  plan.steps.some(step=>step?.action==="screen.capture");
}
async function uploadShot(request,env,a,url){
 if(!env?.MEDIA_BUCKET)return json({ok:false,code:"MEDIA_BUCKET_UNAVAILABLE"},503);
 const id=safe(url.searchParams.get("command_id"));
 if(!id)return json({ok:false,code:"SCREENSHOT_COMMAND_REQUIRED"},400);
 const command=await env.DB.prepare("SELECT id,plan_json,session_id FROM computer_commands WHERE id=? AND device_id=? AND status=? LIMIT 1").bind(id,a.device.id,"RUNNING").first();
 if(!command)return json({ok:false,code:"SCREENSHOT_COMMAND_NOT_RUNNING"},409);
 const currentDevice=await env.DB.prepare("SELECT halted,metadata FROM computer_devices WHERE id=? LIMIT 1").bind(a.device.id).first();
 if(!currentDevice||Number(currentDevice.halted)===1)return json({ok:false,code:"SCREENSHOT_OWNER_HALT"},409);
 if(parse(currentDevice.metadata,{})?.remote_access_enabled!==true)
  return json({ok:false,code:"SCREENSHOT_LOCAL_ACCESS_REVOKED"},409);
 const plan=parse(command.plan_json,{});
 if(!screenshotPlanAuthorized(plan,a.device.id,command.session_id,Date.now())){
  const view=plan.schema==="mel.companion.desktop-view-request/v1"||plan.action==="desktop.view.request";
  return json({ok:false,code:view?"SCREENSHOT_VIEW_AUTH_EXPIRED_OR_INVALID":"SCREENSHOT_PLAN_NOT_AUTHORIZED"},409);
 }
 const bytes=new Uint8Array(await request.arrayBuffer());
 if(!bytes.byteLength||bytes.byteLength>5*1024*1024)return json({ok:false,code:"SCREENSHOT_SIZE_INVALID"},413);
 const signature=[137,80,78,71,13,10,26,10];
 if(bytes.length<signature.length||!signature.every((b,i)=>bytes[i]===b))
  return json({ok:false,code:"SCREENSHOT_PNG_INVALID"},415);
 // Revalidate after reading the body: HALT or completion may occur during the upload.
 const latest=await env.DB.prepare("SELECT c.status,c.plan_json,c.session_id,d.halted,d.metadata FROM computer_commands c JOIN computer_devices d ON d.id=c.device_id WHERE c.id=? AND c.device_id=? LIMIT 1").bind(id,a.device.id).first();
 if(!latest||Number(latest.halted)===1||parse(latest.metadata,{})?.remote_access_enabled!==true||latest.status!=="RUNNING")
  return json({ok:false,code:"SCREENSHOT_AUTH_REVOKED_DURING_UPLOAD"},409);
 const latestPlan=parse(latest.plan_json,{});
 if(!screenshotPlanAuthorized(latestPlan,a.device.id,latest.session_id,Date.now()))
  return json({ok:false,code:"SCREENSHOT_AUTH_REVOKED_DURING_UPLOAD"},409);
 const key=`computer/screenshots/${a.device.id.replace(/[^A-Za-z0-9_.-]/g,"_")}/${id.replace(/[^A-Za-z0-9_.-]/g,"_")}.png`;
 const imageSha256=await shaBytes(bytes);
 const retentionExpiresAt=Number.isSafeInteger(Number(latestPlan.expires_at))
  ? Number(latestPlan.expires_at) : Date.now()+24*60*60*1000;
 await env.MEDIA_BUCKET.put(key,bytes,{
  httpMetadata:{contentType:"image/png"},
  customMetadata:{
   owner:String(env.MELITURGOS_USER||"owner"),
   commandId:id,
   deviceId:a.device.id,
   sha256:imageSha256,
   expiresAt:new Date(retentionExpiresAt).toISOString(),
   captureScope:latestPlan.action==="desktop.view.request"?"VIEW_ONLY":"SCREEN_CAPTURE"
  }
 });
 return json({ok:true,key,sha256:imageSha256,expires_at:retentionExpiresAt,view_url:`${url.origin}${COMPUTER_API_BASE}/screenshot?key=${encodeURIComponent(key)}`});
}

const PROPOSAL_SCHEMA="vi.companion.signed-request.v1";

// Prefer a dedicated proposal secret. Deployments without one derive a
// cryptographically separate master from the already-required 32-byte MEL
// backup key using HKDF-SHA256 and a protocol-specific salt/info pair. The raw
// backup key is never used directly as an HMAC key or returned to a device.
async function proposalHmacMasterBytes(env){
 const dedicated=env.COMPANION_PROPOSAL_HMAC_SECRET;
 if(typeof dedicated==="string"&&dedicated.length>=32)
  return new TextEncoder().encode(dedicated);
 const encoded=env.MEL_BACKUP_ENCRYPTION_KEY_B64;
 if(typeof encoded!=="string"||encoded.length>256
    ||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))
  return null;
 let raw;
 try{
  const binary=atob(encoded);
  if(binary.length!==32)return null;
  raw=Uint8Array.from(binary,ch=>ch.charCodeAt(0));
 }catch{return null;}
 try{
  const material=await crypto.subtle.importKey("raw",raw,"HKDF",false,["deriveBits"]);
  const derived=await crypto.subtle.deriveBits({
   name:"HKDF",hash:"SHA-256",
   salt:new TextEncoder().encode("MEL-COMPANION-PROPOSAL-HMAC-SALT-V1"),
   info:new TextEncoder().encode("MEL-COMPANION-PROPOSAL-HMAC-MASTER-V1")
  },material,256);
  return new Uint8Array(derived);
 }catch{return null;}
}

async function signedProposalDeviceKey(request,env,a){
 // Independently keyed per device. Never expose the bearer or the master key.
 // Key provisioning alone does NOT authorize proposals or native input.
 if(a.device.halted)return json({ok:false,code:"OWNER_HALT_ACTIVE"},409);
 const bytes=await proposalDeviceKey(env,a.device.id);
 if(!bytes)return json({ok:false,code:"COMPANION_PROPOSAL_SIGNING_NOT_CONFIGURED"},503);
 const hex=[...bytes].map(x=>x.toString(16).padStart(2,"0")).join("");
 return json({ok:true,schema:"vi.companion.device-key.v1",computer_id:a.device.id,key:hex,key_scope:"single_device"});
}

async function proposalDeviceKey(env,computerId){
 const masterBytes=await proposalHmacMasterBytes(env);
 if(!masterBytes||masterBytes.length<32)return null;
 const row=await env.DB.prepare("SELECT token_hash FROM computer_devices WHERE id=? AND halted=0 LIMIT 1").bind(computerId).first();
 if(!row||!(/^[0-9a-f]{64}$/.test(row.token_hash||"")))return null;
 const encoder=new TextEncoder();
 const master=await crypto.subtle.importKey("raw",masterBytes,{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const digest=await crypto.subtle.sign("HMAC",master,encoder.encode("vi.companion.device-key.v1\n"+computerId+"\n"+row.token_hash));
 return new Uint8Array(digest);
}
async function proposalSign(env,computerId,body){
 const bytes=await proposalDeviceKey(env,computerId);
 if(!bytes)return null;
 const key=await crypto.subtle.importKey("raw",bytes,{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 // Python canonical_body sorts keys recursively; JSON serialization of nested
 // payloads must follow that contract too.
 const stable=value=>Array.isArray(value)?value.map(stable):value&&typeof value==="object"
  ?Object.fromEntries(Object.keys(value).sort().map(k=>[k,stable(value[k])])):value;
 const raw=new TextEncoder().encode(JSON.stringify(stable(body)));
 const sig=new Uint8Array(await crypto.subtle.sign("HMAC",key,raw));
 return [...sig].map(x=>x.toString(16).padStart(2,"0")).join("");
}
async function proposalTables(env){
 await env.DB.prepare("CREATE TABLE IF NOT EXISTS computer_signed_proposals (nonce TEXT PRIMARY KEY,device_id TEXT NOT NULL,action TEXT NOT NULL,payload_json TEXT NOT NULL,issued_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,status TEXT NOT NULL)").run();
}
async function revokeOpenCompanionProposals(env,computerId){
 await proposalTables(env);
 const result=await env.DB.prepare(
  "UPDATE computer_signed_proposals SET status=CASE WHEN status='AUTHORIZED_ONCE' THEN 'REVOKED_AFTER_AUTHORIZATION' ELSE 'REVOKED' END WHERE device_id=? AND status IN ('PENDING','CLAIMED','AUTHORIZED_ONCE')"
 ).bind(computerId).run();
 return !!result&&result.success!==false;
}
async function ownerSubmitProposal(request,env){
 const auth=requireAuth(request,env);if(!auth.ok)return auth.response;
 if(env.COMPANION_SIGNED_PROPOSALS_ENABLED!=="true")return json({ok:false,code:"COMPANION_PROPOSALS_DISABLED"},503);
 await tables(env);await proposalTables(env);
 const b=await request.json().catch(()=>null);
 return submitSignedProposalBody(env,b,"pending_native_confirmation");
}
function proposalWakeStub(env,id){
 const namespace=env.COMPANION_PROPOSAL_WAKE;
 return namespace?.get(namespace.idFromName(id));
}

async function signalCompanionWorkReady(env,id){
 if(!env.COMPANION_PROPOSAL_WAKE)return;
 const timeout=AbortSignal.timeout(200);
 try {
  const response=await proposalWakeStub(env,id).fetch("https://companion-wake.internal/notify",{method:"POST",signal:timeout});
  if(!response.ok)console.warn("COMPANION_WAKE_NOTIFY_REJECTED");
 } catch {
  // The queued work is already durable and remains available through HTTP.
  console.warn("COMPANION_WAKE_NOTIFY_FAILED");
 }
}

async function submitSignedProposalBody(env,b,acceptedStatus="QUEUED",persistProposal){
 // Mission enforcement cannot fall back to owner-only legacy proposals.
 // Until the trusted mission route is wired, enabling this flag denies writes.
 if(env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true")return json({ok:false,code:"COMPANION_MISSION_ROUTE_NOT_READY"},503);
 if(env.COMPANION_SIGNED_PROPOSALS_ENABLED!=="true")return json({ok:false,code:"COMPANION_PROPOSALS_DISABLED"},503);
 await tables(env);await proposalTables(env);
 if(!b||typeof b!=="object"||Array.isArray(b))return json({ok:false,code:"INVALID_PROPOSAL"},400);
 const id=b.computer_id,action=b.action,payload=b.payload;
 if(typeof id!=="string"||id.length<1||id.length>128||/[^\x21-\x7e]/.test(id)
    ||typeof action!=="string"||!["windows.app.open","windows.window.activate","windows.window.close","windows.window.move","windows.window.resize","windows.input.click","windows.taskbar.click","windows.input.double_click","windows.input.right_click","windows.input.middle_click","windows.input.scroll","windows.input.horizontal_scroll","windows.input.drag","windows.input.key","windows.input.type"].includes(action)
    ||!payload||typeof payload!=="object"||Array.isArray(payload))return json({ok:false,code:"INVALID_PROPOSAL"},400);
 if(action==="windows.app.open"&&(Object.keys(payload).some(k=>k!=="app")||!validCompanionAppName(payload.app)))
  return json({ok:false,code:"INVALID_APP"},400);
 if(["windows.input.click","windows.taskbar.click","windows.input.double_click","windows.input.right_click","windows.input.middle_click","windows.input.scroll","windows.input.horizontal_scroll"].includes(action)){
  const isScroll=["windows.input.scroll","windows.input.horizontal_scroll"].includes(action);
  const fields=isScroll?["x","y","notches"]:["x","y"];
  if(Object.keys(payload).some(k=>!fields.includes(k))||!Number.isInteger(payload.x)||!Number.isInteger(payload.y)||Math.abs(payload.x)>16384||Math.abs(payload.y)>16384)
   return json({ok:false,code:"INVALID_CLICK_COORDINATES"},400);
  if(isScroll&&(!Number.isInteger(payload.notches)||payload.notches===0||Math.abs(payload.notches)>12))
   return json({ok:false,code:"INVALID_SCROLL_NOTCHES"},400);
 }
 if(action==="windows.input.drag"){
  const fields=["x","y","to_x","to_y"];
  if(Object.keys(payload).length!==fields.length ||
     !fields.every(key=>Number.isInteger(payload[key])&&Math.abs(payload[key])<=16384) ||
     (payload.x===payload.to_x&&payload.y===payload.to_y))
   return json({ok:false,code:"INVALID_DRAG_COORDINATES"},400);
 }
 if(action==="windows.input.key"&&(Object.keys(payload).some(k=>k!=="key")||typeof payload.key!=="string"||payload.key.length<1||payload.key.length>64))
  return json({ok:false,code:"INVALID_KEY"},400);
 if(action==="windows.input.type"&&(Object.keys(payload).some(k=>k!=="text")||typeof payload.text!=="string"||payload.text.length<1||payload.text.length>4000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(payload.text)))
  return json({ok:false,code:"INVALID_TYPED_TEXT"},400);
 const expected=b.expected_process;
 if(expected!==undefined&&(typeof expected!=="string"||!/^[A-Za-z0-9_.-]{1,64}$/.test(expected)))
  return json({ok:false,code:"INVALID_EXPECTED_PROCESS"},400);
 const isWindowAction=["windows.window.activate","windows.window.close","windows.window.move","windows.window.resize"].includes(action);
 const isGeometryAction=action==="windows.window.move"||action==="windows.window.resize";
 if(isWindowAction){
  const fields=action==="windows.window.move"?["x","y"]:action==="windows.window.resize"?["width","height"]:[];
  const minimum=action==="windows.window.resize"?64:-16384;
  if(expected===undefined||b.expected_window!==undefined||
     Object.keys(payload).length!==fields.length+1||typeof payload.window_handle!=="string"||
     !/^[1-9][0-9]{0,18}$/.test(payload.window_handle)||
     !fields.every(field=>Number.isInteger(payload[field])&&payload[field]>=minimum&&payload[field]<=16384))
   return json({ok:false,code:"INVALID_WINDOW_ACTIVATION_TARGET"},400);
 }
 const expectedWindow=b.expected_window;
 const isTaskbarClick=action==="windows.taskbar.click";
 const isAltTab=action==="windows.input.key"&&payload.key.toUpperCase()==="ALT+TAB";
 if((isTaskbarClick||isAltTab)&&(expectedWindow===undefined||expected===undefined))
  return json({ok:false,code:isTaskbarClick?"INVALID_TASKBAR_FOREGROUND_CONTEXT":"INVALID_EXPECTED_WINDOW"},400);
 if(expectedWindow!==undefined&&(action==="windows.app.open"||expected===undefined||
    typeof expectedWindow!=="string"||!/^[1-9][0-9]{0,18}$/.test(expectedWindow)))
  return json({ok:false,code:"INVALID_EXPECTED_WINDOW"},400);
 const expectedContext=b.expected_input_context;
 if(expectedContext!==undefined&&(action!=="windows.input.type"||expectedWindow===undefined||!/^firefox(?:\.exe)?$/i.test(expected||"")||typeof expectedContext!=="string"||!/^[a-f0-9]{64}$/.test(expectedContext)))
  return json({ok:false,code:"INVALID_EXPECTED_INPUT_CONTEXT"},400);
 const encoded=JSON.stringify({...payload,
   ...(expected===undefined?{}:{expected_process:expected}),
   ...(expectedWindow===undefined?{}:{expected_window:expectedWindow}),
   ...(expectedContext===undefined?{}:{expected_input_context:expectedContext})});
 if(new TextEncoder().encode(encoded).byteLength>20000)return json({ok:false,code:"PROPOSAL_TOO_LARGE"},413);
 const row=await env.DB.prepare("SELECT * FROM computer_devices WHERE id=? LIMIT 1").bind(id).first();
 const device=normalizeDevice(row);
 if(!device||device.halted||device.metadata?.remote_access_enabled!==true||!hasFreshComputerDeviceHeartbeat(device))
  return json({ok:false,code:"COMPANION_DEVICE_NOT_READY"},409);
 if(!hasInteractiveWindowsSession(device))
  return json({ok:false,code:"COMPANION_INTERACTIVE_SESSION_UNVERIFIED"},409);
 if(expectedWindow!==undefined||isWindowAction){
  const engineSeen=Number(device.metadata?.engine_direct_heartbeat_at);
  const now=Date.now();
  if(!versionAtLeast(device.metadata?.engine_version,expectedContext!==undefined?"1.5.36":isGeometryAction?"1.5.27":isAltTab?"1.5.26":isTaskbarClick?"1.5.25":"1.5.22")||
     !Number.isSafeInteger(engineSeen)||engineSeen<=0||engineSeen>now||now-engineSeen>=35_000)
   return json({ok:false,code:"COMPANION_EXPECTED_WINDOW_UNSUPPORTED"},409);
 }
 if(!await proposalDeviceKey(env,id))return json({ok:false,code:"COMPANION_PROPOSAL_SIGNING_NOT_CONFIGURED"},503);
 const nonce=crypto.randomUUID().replace(/-/g,""),issued=Math.floor(Date.now()/1000);
 const fields=[nonce,id,action,encoded,issued,issued+120,"PENDING"];
 if(persistProposal){
  if(!await persistProposal(fields))return json({ok:false,code:"COMPANION_IDEMPOTENCY_CONFLICT"},409);
 }else{
  await env.DB.prepare("INSERT INTO computer_signed_proposals(nonce,device_id,action,payload_json,issued_at,expires_at,status) VALUES(?,?,?,?,?,?,?)")
   .bind(...fields).run();
 }
 await signalCompanionWorkReady(env,id);
 return json({ok:true,request_id:nonce,status:acceptedStatus});
}
// Call only after the MCP gateway has verified owner identity and
// companion:control. This function does not authenticate external requests.
export async function proposeSignedCompanionActionForVerifiedOwner(env,proposal,persistProposal){
 const response=await submitSignedProposalBody(env,proposal,"QUEUED",persistProposal);
 const body=await response.json();
 if(!response.ok){
  const code=typeof body?.code==="string"&&/^[A-Z0-9_]{1,100}$/.test(body.code)?body.code:"SIGNED_PROPOSAL_REJECTED";
  throw Object.assign(new Error(code),{code});
 }
 if(body?.ok!==true||body.status!=="QUEUED")throw new Error("SIGNED_PROPOSAL_REJECTED");
 return {request_id:body.request_id,status:body.status};
}
async function deviceNextProposal(env,a,waitMs=0,signal,supportsWindowBinding=false,supportsInputContext=false){
 if(env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true")return new Response(null,{status:204,headers:{"cache-control":"no-store"}});
 if(env.COMPANION_SIGNED_PROPOSALS_ENABLED!=="true"||a.device.halted||a.device.metadata?.remote_access_enabled!==true||!hasFreshComputerDeviceHeartbeat(a.device)||!hasInteractiveWindowsSession(a.device))
  return new Response(null,{status:204,headers:{"cache-control":"no-store"}});
 await proposalTables(env);
 const deadline=Date.now()+waitMs;
 let row,nowMs,now;
 do {
  if(signal?.aborted)return new Response(null,{status:204,headers:{"cache-control":"no-store"}});
  nowMs=Date.now();now=Math.floor(nowMs/1000);
  row=await env.DB.prepare(`SELECT next.* FROM computer_signed_proposals AS next
   WHERE next.device_id=? AND next.status='PENDING' AND next.expires_at>?
   AND NOT EXISTS (SELECT 1 FROM computer_signed_proposals AS active
    WHERE active.device_id=next.device_id AND active.status IN ('CLAIMED','AUTHORIZED_ONCE') AND active.expires_at>?)
   ORDER BY next.expires_at ASC, next.nonce ASC LIMIT 1`).bind(a.device.id,now,now).first();
  if(row)break;
  const remaining=deadline-Date.now();
  if(remaining<=0)return new Response(null,{status:204,headers:{"cache-control":"no-store"}});
  await new Promise(resolve=>setTimeout(resolve,Math.min(300,remaining)));
 }while(true);
 if(signal?.aborted)return new Response(null,{status:204,headers:{"cache-control":"no-store"}});
 const payload=parse(row.payload_json,{});
 // Older motors could ignore expected_window on otherwise supported actions.
 if(!supportsWindowBinding&&(["windows.window.activate","windows.window.close","windows.window.move","windows.window.resize"].includes(row.action)||payload.expected_window!==undefined))
  return new Response(null,{status:204,headers:{"cache-control":"no-store"}});
 if(payload.expected_input_context!==undefined&&(!supportsInputContext||!versionAtLeast(a.device.metadata?.engine_version,"1.5.36")))
  return new Response(null,{status:204,headers:{"cache-control":"no-store"}});
 // Sign first so a signing failure leaves the proposal eligible for claim.
 const body={schema:PROPOSAL_SCHEMA,computer_id:a.device.id,nonce:row.nonce,issued_at:row.issued_at,action:row.action,payload};
 const signature=await proposalSign(env,a.device.id,body);
 if(!signature)return json({ok:false,code:"COMPANION_SIGNING_UNAVAILABLE"},503);
 if(signal?.aborted)return new Response(null,{status:204,headers:{"cache-control":"no-store"}});
 nowMs=Date.now();now=Math.floor(nowMs/1000);
 const changed=await env.DB.prepare("UPDATE computer_signed_proposals SET status='CLAIMED' WHERE nonce=? AND device_id=? AND status='PENDING' AND expires_at>? AND EXISTS (SELECT 1 FROM computer_devices WHERE id=? AND halted=0 AND json_extract(metadata,'$.remote_access_enabled')=1 AND json_extract(metadata,'$.windows_session_id')>0 AND json_extract(metadata,'$.windows_interactive')=1 AND last_seen_at>? AND last_seen_at<=?) AND NOT EXISTS (SELECT 1 FROM computer_signed_proposals AS active WHERE active.device_id=? AND active.status IN ('CLAIMED','AUTHORIZED_ONCE') AND active.expires_at>?)").bind(row.nonce,a.device.id,now,a.device.id,nowMs-35_000,nowMs,a.device.id,now).run();
 if(Number(changed?.meta?.changes)!==1)return new Response(null,{status:204,headers:{"cache-control":"no-store"}});
 if(signal?.aborted){
  // This handler has never returned the signed proposal. Release only its claim.
  await env.DB.prepare("UPDATE computer_signed_proposals SET status='PENDING' WHERE nonce=? AND device_id=? AND status='CLAIMED'")
   .bind(row.nonce,a.device.id).run();
  return new Response(null,{status:204,headers:{"cache-control":"no-store"}});
 }
 return json({...body,signature});
}
async function deviceProposalReceipt(request,env,a){
 if(env.COMPANION_SIGNED_PROPOSALS_ENABLED!=="true"||a.device.halted||a.device.metadata?.remote_access_enabled!==true||!hasFreshComputerDeviceHeartbeat(a.device)||!hasInteractiveWindowsSession(a.device))
  return json({ok:false,code:"OWNER_HALT_OR_DISABLED"},409);
 const b=await request.json().catch(()=>null);
 const hasVerification=b&&Object.hasOwn(b,"local_verification");
 const hasReason=b&&Object.hasOwn(b,"reason");
 const fields=["computer_id","executed","execution_verified","issued_at",...(hasVerification?["local_verification"]:[]),...(hasReason?["reason"]:[]),"request_id","schema","signature","status"];
 if(!b||typeof b!=="object"||Array.isArray(b)||Object.keys(b).sort().join(",")!==fields.join(",")
  ||b.schema!=="vi.companion.receipt.v1"||b.computer_id!==a.device.id
  ||typeof b.request_id!=="string"||!/^[0-9a-f]{32}$/.test(b.request_id)
  ||typeof b.signature!=="string"||!/^[0-9a-f]{64}$/.test(b.signature)
  ||!["queued","owner_declined","blocked","failed","completed","unverified"].includes(b.status)
  ||typeof b.issued_at!=="number"||!Number.isSafeInteger(b.issued_at)
  ||typeof b.executed!=="boolean"||typeof b.execution_verified!=="boolean"
  ||(hasReason&&(!["blocked","failed"].includes(b.status)||typeof b.reason!=="string"||!isCompanionReceiptReason(b.reason)))
  ||(hasVerification&&(b.status!=="completed"||!["matched","unconfirmed"].includes(b.local_verification)))
  ||b.executed!==(b.status==="completed")||b.execution_verified!==(b.status==="completed"))
  return json({ok:false,code:"INVALID_COMPANION_RECEIPT"},400);
 const nowMs=Date.now(),now=Math.floor(nowMs/1000);
 if(b.issued_at>now||now-b.issued_at>=300)return json({ok:false,code:"COMPANION_RECEIPT_EXPIRED"},409);
 const key=await proposalDeviceKey(env,a.device.id);
 if(!key)return json({ok:false,code:"COMPANION_RECEIPT_KEY_UNAVAILABLE"},503);
 const canonical={computer_id:b.computer_id,executed:b.executed,execution_verified:b.execution_verified,issued_at:b.issued_at,...(hasVerification?{local_verification:b.local_verification}:{}),...(hasReason?{reason:b.reason}:{}),request_id:b.request_id,schema:b.schema,status:b.status};
 const cryptoKey=await crypto.subtle.importKey("raw",key,{name:"HMAC",hash:"SHA-256"},false,["verify"]);
 const signature=new Uint8Array(b.signature.match(/../g).map(h=>parseInt(h,16)));
 const valid=await crypto.subtle.verify("HMAC",cryptoKey,signature,new TextEncoder().encode(JSON.stringify(canonical)));
 if(!valid)return json({ok:false,code:"COMPANION_RECEIPT_BAD_SIGNATURE"},403);
 await proposalTables(env);
 if(b.status==="queued"){
  const row=await env.DB.prepare("SELECT status FROM computer_signed_proposals WHERE nonce=? AND device_id=? LIMIT 1").bind(b.request_id,a.device.id).first();
  if(row?.status!=="CLAIMED"&&row?.status!=="AUTHORIZED_ONCE")
   return json({ok:false,code:"COMPANION_RECEIPT_REJECTED_OR_REPLAYED"},409);
  return json({status:"acknowledged",request_id:b.request_id,executed:false},202);
 }
 // Native attestation remains a device claim, not independent visual proof.
 // An execution report requires the one-use post-confirmation authorization.
 // Declines and blocks may be reported before authorization; they never attest input.
 const prior=b.status==="completed"||b.status==="unverified"||b.status==="failed"
  ?["AUTHORIZED_ONCE"]:["CLAIMED","AUTHORIZED_ONCE"];
 const reportedStatus="REPORTED_"+b.status.toUpperCase()+(hasVerification?(b.local_verification==="matched"?"_WINDOW_MATCHED":"_WINDOW_UNCONFIRMED"):"")+(hasReason?":"+b.reason:"");
 const placeholders=prior.map(()=>"?").join(",");
 const changed=await env.DB.prepare("UPDATE computer_signed_proposals SET status=? WHERE nonce=? AND device_id=? AND status IN ("+placeholders+") AND EXISTS (SELECT 1 FROM computer_devices WHERE id=? AND halted=0 AND json_extract(metadata,'$.windows_session_id')>0 AND json_extract(metadata,'$.windows_interactive')=1 AND json_extract(metadata,'$.remote_access_enabled')=1 AND last_seen_at>? AND last_seen_at<=?)")
  .bind(reportedStatus,b.request_id,a.device.id,...prior,a.device.id,nowMs-35_000,nowMs).run();
 if(Number(changed?.meta?.changes)!==1){
  const previous=await env.DB.prepare("SELECT status FROM computer_signed_proposals WHERE nonce=? AND device_id=? LIMIT 1").bind(b.request_id,a.device.id).first();
  if(previous?.status!==reportedStatus)return json({ok:false,code:"COMPANION_RECEIPT_REJECTED_OR_REPLAYED"},409);
 }
 return json({status:"acknowledged",request_id:b.request_id,executed:b.executed},202);
}
async function deviceProposalState(env,a,url){
 if(env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true")return json({ok:true,permitted:false,code:"COMPANION_MISSION_ROUTE_NOT_READY"});
 if(env.COMPANION_SIGNED_PROPOSALS_ENABLED!=="true"||a.device.halted||a.device.metadata?.remote_access_enabled!==true||!hasFreshComputerDeviceHeartbeat(a.device)||!hasInteractiveWindowsSession(a.device))
  return json({ok:true,permitted:false,code:"OWNER_HALT_OR_DISABLED"});
 const id=url.searchParams.get("request_id");
 if(!/^[0-9a-f]{32}$/.test(id||""))return json({ok:true,permitted:false,code:"INVALID_REQUEST_ID"});
 await proposalTables(env);
 const row=await env.DB.prepare("SELECT status,expires_at FROM computer_signed_proposals WHERE nonce=? AND device_id=? LIMIT 1").bind(id,a.device.id).first();
 const current=await env.DB.prepare("SELECT halted,metadata,last_seen_at FROM computer_devices WHERE id=? LIMIT 1").bind(a.device.id).first();
 const nowMs=Date.now(),now=Math.floor(nowMs/1000);
 const settings=parse(current?.metadata,{});
 const eligible=Number(current?.halted)===0&&settings.remote_access_enabled===true&&
  hasInteractiveWindowsSession({metadata:settings})&&
  hasFreshComputerDeviceHeartbeat({last_seen_at:Number(current?.last_seen_at||0)},nowMs)&&
  row?.status==="CLAIMED"&&Number(row.expires_at)>now;
 if(row?.status==="AUTHORIZED_ONCE")return json({ok:true,permitted:false,code:"PROPOSAL_ALREADY_CONSUMED"});
 if(!eligible)return json({ok:true,permitted:false,code:"PROPOSAL_EXPIRED_OR_REVOKED"});
 // One successful pre-input authorization per proposal. Replays fail closed.
 const used=await env.DB.prepare("UPDATE computer_signed_proposals SET status='AUTHORIZED_ONCE' WHERE nonce=? AND device_id=? AND status='CLAIMED' AND expires_at>? AND EXISTS (SELECT 1 FROM computer_devices WHERE id=? AND halted=0 AND json_extract(metadata,'$.remote_access_enabled')=1 AND json_extract(metadata,'$.windows_session_id')>0 AND json_extract(metadata,'$.windows_interactive')=1 AND last_seen_at>? AND last_seen_at<=MAX(?,COALESCE(CAST(unixepoch('subsec')*1000 AS INTEGER),0)))")
  .bind(id,a.device.id,now,a.device.id,nowMs-35_000,nowMs).run();
 if(Number(used?.meta?.changes)===1)return json({ok:true,permitted:true,code:"AUTHORIZED"});
 const latest=await env.DB.prepare("SELECT status FROM computer_signed_proposals WHERE nonce=? AND device_id=? LIMIT 1")
  .bind(id,a.device.id).first();
 return json({ok:true,permitted:false,code:latest?.status==="AUTHORIZED_ONCE"?"PROPOSAL_ALREADY_CONSUMED":"PROPOSAL_EXPIRED_OR_REVOKED"});
}
export async function maybeHandleComputerApi(request,env){
 const url=new URL(request.url);if(!url.pathname.startsWith(COMPUTER_API_BASE+"/"))return null;
 if(url.pathname===COMPUTER_ROUTES.pairCode&&request.method==="POST")return createPairCode(request,env);
 if(url.pathname===COMPUTER_ROUTES.pair&&request.method==="POST")return pair(request,env);
 if(url.pathname===COMPUTER_ROUTES.proposalSubmit&&request.method==="POST")return ownerSubmitProposal(request,env);
 if(url.pathname===COMPUTER_ROUTES.revoke&&request.method==="POST")return ownerRevoke(request,env);
 if(url.pathname===COMPUTER_ROUTES.archiveDevice&&request.method==="POST")return ownerArchiveDevice(request,env);
 if(url.pathname===COMPUTER_ROUTES.status&&request.method==="GET")return ownerStatus(request,env,url);
 if(url.pathname==="/api/computer/v1/mission-inventory"&&request.method==="GET")return ownerMissionInventory(request,env,url);
 if(url.pathname===COMPUTER_ROUTES.commands&&request.method==="POST")return ownerCommand(request,env);
 if(url.pathname===COMPUTER_ROUTES.desktopViewRequest&&request.method==="POST")return ownerDesktopViewRequest(request,env);
 if(url.pathname===COMPUTER_ROUTES.halt&&request.method==="POST")return ownerHalt(request,env,true);
 if(url.pathname===COMPUTER_ROUTES.resume&&request.method==="POST")return ownerHalt(request,env,false);
 if(url.pathname===COMPUTER_ROUTES.power&&request.method==="POST")return ownerPower(request,env);
 if(url.pathname===COMPUTER_ROUTES.sovereigntyCommand&&request.method==="POST")return ownerSovereigntyCommand(request,env);
 if(url.pathname===COMPUTER_ROUTES.pcControl+"/idempotent"&&request.method==="GET")return ownerPowerShellRequestStatus(request,env,url);
 if(url.pathname===COMPUTER_ROUTES.pcControl+"/idempotent"&&request.method==="POST")return ownerPcControl(request,env,{requireIdempotency:true});
 if(url.pathname===COMPUTER_ROUTES.pcControl&&request.method==="POST")return ownerPcControl(request,env);
 if(url.pathname===COMPUTER_ROUTES.deviceFile&&request.method==="GET")return serveDeviceFileByTicket(request,env);
 if(url.pathname===COMPUTER_ROUTES.installer&&request.method==="GET")return asset(request,env,"MEL-Computer-Setup.ps1");
 if(url.pathname===COMPUTER_ROUTES.companion&&request.method==="GET")return asset(request,env,"MEL-Computer-Companion.ps1",{allowDevice:true});
 if(url.pathname===COMPUTER_ROUTES.screenshot&&request.method==="GET")return screenshotView(request,env,url);
 if(url.pathname===COMPUTER_ROUTES.sovereigntyArchive&&request.method==="GET")return sovereigntyCodeArchive(request,env,url);
 const a=await authDevice(request,env);if(!a.ok)return a.response;
 if(url.pathname===COMPUTER_API_BASE+"/heartbeat"&&request.method==="POST")return heartbeat(request,env,a);
 if(url.pathname===COMPUTER_ROUTES.companions&&request.method==="GET")return computerCompanions(env);
 if(url.pathname===COMPUTER_ROUTES.proposalKey&&request.method==="GET")return signedProposalDeviceKey(request,env,a);
 if(url.pathname===COMPUTER_API_BASE+"/proposals/wake"&&request.method==="GET"){
  if(!env.COMPANION_PROPOSAL_WAKE||env.COMPANION_SIGNED_PROPOSALS_ENABLED!=="true")
   return json({ok:false,code:"PROPOSAL_WAKE_UNAVAILABLE"},503);
  if(a.device.halted||a.device.metadata?.remote_access_enabled!==true)
   return json({ok:false,code:"COMPANION_DEVICE_NOT_READY"},409);
  if(request.headers.get("upgrade")?.toLowerCase()!=="websocket")
   return json({ok:false,code:"WEBSOCKET_REQUIRED"},426);
  return proposalWakeStub(env,a.device.id).fetch("https://companion-wake.internal/connect",{headers:{upgrade:"websocket"}});
 }
 if(url.pathname===COMPUTER_ROUTES.proposalNext&&request.method==="GET"){
  const rawWait=url.searchParams.get("wait_ms");
  if(rawWait!==null&&(!/^\d{1,4}$/.test(rawWait)||Number(rawWait)>1200))
   return json({ok:false,code:"INVALID_PROPOSAL_WAIT"},400);
  return deviceNextProposal(env,a,Number(rawWait||0),request.signal,url.searchParams.get("window_binding")==="1",url.searchParams.get("input_context_binding")==="1");
 }
 if(url.pathname===COMPUTER_ROUTES.proposalControlState&&request.method==="GET"){
  return deviceProposalState(env,a,url);
 }
 if(url.pathname===COMPUTER_ROUTES.proposalReceipt&&request.method==="POST"){
  return deviceProposalReceipt(request,env,a);
 }
 if(url.pathname===COMPUTER_ROUTES.proposalCapabilities&&request.method==="GET"){
  // Advertise only when the owner-controlled feature flag, signing key
  // material, device pairing and local remote-access consent are all present.
  // proposalDeviceKey uses a dedicated secret or a domain-separated HKDF key.
  const deviceKeyReady=await proposalDeviceKey(env,a.device.id);
  const enabled=env.COMPANION_SIGNED_PROPOSALS_ENABLED==="true"&&
   !!deviceKeyReady&&!a.device.halted&&
   a.device.metadata?.remote_access_enabled===true&&
   hasInteractiveWindowsSession(a.device)&&
   hasFreshComputerDeviceHeartbeat(a.device);
  return json({ok:true,schema:"vi.companion.proposal-capabilities.v1",
   computer_id:a.device.id,proposals_enabled:enabled,receipt_diagnostics:true,
   required_routes:["/api/computer/v1/proposals/key",
    "/api/computer/v1/proposals/next",
    "/api/computer/v1/proposals/control-state",
    "/api/computer/v1/proposals/receipt"],
   code:enabled?"COMPANION_SIGNED_PROPOSAL_PROTOCOL_READY":"COMPANION_SIGNED_PROPOSAL_PROTOCOL_NOT_DEPLOYED"});
 }
 if(url.pathname===COMPUTER_ROUTES.controlState&&request.method==="GET")return controlState(request,env,a,url);
 if(url.pathname===COMPUTER_ROUTES.triadActivity&&request.method==="GET"){
  if(a.device.halted)return json({ok:false,code:"TRIAD_COMPANION_HALTED"},409);
  return json(await readAndroidTriadActivityForCompanion(env));
 }
 if(url.pathname===COMPUTER_ROUTES.commands&&request.method==="GET")return claim(env,a);
 if(url.pathname===COMPUTER_API_BASE+"/result"&&request.method==="POST")return result(request,env,a);
 if(url.pathname===COMPUTER_ROUTES.screenshot&&request.method==="POST")return uploadShot(request,env,a,url);
 return json({ok:false,code:"COMPUTER_ROUTE_NOT_FOUND"},404);
}

export { signalCompanionWorkReady };
){$o=[Text.Encoding]::UTF8.GetString($body)|ConvertFrom-Json;$o.model=$n;$body=[Text.Encoding]::UTF8.GetBytes(($o|ConvertTo-Json -Compress -Depth 8))}}",
   "$r=Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/chat' -Method Post -ContentType 'application/json; charset=utf-8' -Body $body -TimeoutSec 200",
   "$t=[string]$r.message.content",
   "[ordered]@{action='local.model.chat';model=[string]$r.model;text_b64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($t));eval_count=$r.eval_count}|ConvertTo-Json -Compress"
  ];
  return lines.every((line,i)=>line===fixed[i])?"EXACT_LEGACY_OLLAMA_LOOPBACK_TEMPLATE":"UNRECOGNIZED_HISTORICAL_PLAN";
 }catch{return unknown}
}

async function historicalPlanReview(request,env,url){
 // Unlike general status, do not accept relay/smoke or secondary identities.
 const owner=authenticatedPrimaryPowerShellOwner(request,env);
 const deviceId=url.searchParams.get("computer_id"),commandId=url.searchParams.get("command_id");
 if(!owner)return json({ok:false,code:"HISTORICAL_REVIEW_PRIMARY_OWNER_REQUIRED"},403);
 if(url.searchParams.getAll("historical_plan_review").length!==1||
    url.searchParams.get("historical_plan_review")!=="1"||
    url.searchParams.getAll("computer_id").length!==1||url.searchParams.getAll("command_id").length!==1||
    !/^[A-Za-z0-9._:-]{1,128}$/.test(deviceId||"")||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(commandId||""))
  return json({ok:false,code:"HISTORICAL_REVIEW_EXACT_ID_REQUIRED"},400);
 if(!permissionBrokerDeviceAllowed(env,{owner,actor:String(env.MELITURGOS_USER||"")},deviceId))
  return json({ok:false,code:"HISTORICAL_REVIEW_DEVICE_DENIED"},403);
 // Deliberately skip schema initialization and all write paths.
 let row;
 try{
  row=await env.DB.prepare("SELECT id,device_id,session_id,status,created_at,claimed_at,finished_at,error_code,plan_json FROM computer_commands WHERE id=? AND device_id=? LIMIT 1").bind(commandId,deviceId).first();
 }catch{return json({ok:false,code:"HISTORICAL_REVIEW_READ_UNAVAILABLE"},503)}
 if(!row||row.id!==commandId||row.device_id!==deviceId)return json({ok:false,code:"HISTORICAL_REVIEW_NOT_FOUND"},404);
 if(!mayQuarantineTerminalReceipt(row)||!Number.isSafeInteger(row.created_at)||row.created_at<=0||row.created_at>row.claimed_at)
  return json({ok:false,code:"HISTORICAL_REVIEW_TERMINAL_REQUIRED"},409);
 if(typeof row.plan_json!=="string"||row.plan_json.length>32768)return json({ok:false,code:"HISTORICAL_REVIEW_PLAN_UNAVAILABLE"},409);
 return json({ok:true,schema:"via.companion.historical-plan-review.v1",read_only:true,
  computer_id:deviceId,command_id:commandId,status:row.status,created_at:row.created_at,
  claimed_at:row.claimed_at,finished_at:row.finished_at,
  plan_sha256:await sha(row.plan_json),classification:classifyHistoricalLocalModelPlan(row),
  native_quiescence_proven:false,persistent_effects_reviewed:false,reconciliation_authorized:false,replay_fence_installed:false});
}

async function ownerStatus(request,env,url){
 if(url.searchParams.has("historical_plan_review"))return historicalPlanReview(request,env,url);
 const a=await authorizeOwnerOrPcProof(request,env);if(!a.ok)return a.response;await tables(env);
 const rows=await env.DB.prepare("SELECT * FROM computer_devices ORDER BY last_seen_at DESC LIMIT 20").all();
 const statusAt=Date.now();
 const devices=(rows.results||[]).map(normalizeDevice).map(device=>({
   ...device,local_compute_admission:getOwnerCompanionComputeReadiness(device,{now:statusAt})
 }));
 const id=url.searchParams.get("computer_id")||devices[0]?.id||"";let commands=[];
 const exactId=url.searchParams.get("command_id");
 if(exactId!==null&&!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(exactId))
  return json({ok:false,code:"COMPUTER_COMMAND_ID_INVALID"},400);
 if(exactId!==null&&!url.searchParams.get("computer_id"))
  return json({ok:false,code:"COMPUTER_ID_REQUIRED_FOR_COMMAND_LOOKUP"},400);
 if(id&&exactId!==null){
  // Exact owner-only command lookup: never lose a queued screenshot when more
  // than 30 unrelated commands are created before the Companion returns proof.
  // Match both device and command IDs so cross-device results never leak.
  const row=await env.DB.prepare("SELECT * FROM computer_commands WHERE id=? AND device_id=? LIMIT 1").bind(exactId,id).first();
  commands=row?[normalizeCommand(row)]:[];
 }else if(id){
  const q=await env.DB.prepare("SELECT * FROM computer_commands WHERE device_id=? ORDER BY created_at DESC LIMIT 30").bind(id).all();
  commands=(q.results||[]).map(normalizeCommand);
 }
 return json({ok:true,devices,selected_id:id||null,commands});
}

function approvals(session,steps){const sensitive=new Set(["keyboard.press","keyboard.type","browser.navigate","browser.capture","browser.click","browser.scroll","browser.type","browser.press","browser.find","browser.find-next","browser.find-previous","browser.next-tab","browser.previous-tab","browser.select-tab","browser.zoom-in","browser.zoom-out","browser.zoom-reset","browser.open-downloads","browser.open-history","browser.focus-address","browser.back","browser.new-tab","browser.close-tab","browser.reopen-tab","browser.toggle-fullscreen","browser.bookmark-page","browser.forward","browser.reload","app.open","app.close","file.open","file.close","clipboard.read","clipboard.write"]);return steps.filter(x=>sensitive.has(String(x.action||""))).map(x=>({approved:true,session_id:session,step_id:String(x.id),action:String(x.action)}))}

async function ownerCommand(request,env){
 // The legacy command queue has no immutable mission/lease provenance.
 if(env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true")return json({ok:false,code:"COMPANION_MISSION_ROUTE_NOT_READY"},503);
 const a=requireAuth(request,env);if(!a.ok)return a.response;await tables(env);const b=await request.json().catch(()=>({}));
 const id=safe(b.computer_id);const row=await env.DB.prepare("SELECT * FROM computer_devices WHERE id=? LIMIT 1").bind(id).first();const device=normalizeDevice(row);
 if(!device)return json({ok:false,code:"COMPUTER_NOT_FOUND"},404); if(device.halted)return json({ok:false,code:"OWNER_HALT_ACTIVE"},409);
 const session=safe(b.session_id)||crypto.randomUUID();const steps=(Array.isArray(b.steps)?b.steps:[]).map((x,i)=>({...x,id:String(x?.id||`step-${i+1}`)}));
 let permissionGrantId=null,permissionOwnerId=null;
 if(steps.some(step=>String(step?.action||"")==="system.exec")){
  if(device.metadata?.remote_access_enabled!==true)return json({ok:false,code:"REMOTE_ACCESS_DISABLED_LOCALLY"},403);
  if(!device.allowed_apps.includes("powershell"))return json({ok:false,code:"POWERSHELL_LOCAL_OPT_IN_REQUIRED"},403);
  const engineSeen=Number(device.metadata?.engine_heartbeat_at);
  const now=Date.now();
  if(!Number.isFinite(engineSeen)||engineSeen<=0||engineSeen>now||now-engineSeen>20_000)
   return json({ok:false,code:"COMPUTER_ENGINE_OFFLINE"},409);
  const permissionOwner=authenticatedPrimaryPowerShellOwner(request,env);
  if(!permissionOwner)return json({ok:false,code:"POWERSHELL_BROKER_OWNER_AUTH_REQUIRED"},403);
  const grant=await assertPermissionGrant(env,{owner:permissionOwner,scope:"companion:powershell",resource:device.id,deviceId:device.id});
  if(!grant.ok)return json({ok:false,code:grant.code||"PERMISSION_GRANT_REQUIRED"},403);
  permissionGrantId=grant.grant_id;
  permissionOwnerId=permissionOwner;
 }
 // Desktop control is live only when the Windows command engine, not merely
 // the Companion shell, has a recent heartbeat. Fail before queuing commands
 // that would otherwise remain PENDING and time out after 30 seconds.
 const desktopActions=new Set(["screen.capture","ui.snapshot","cursor.move","pointer.click","pointer.scroll","keyboard.press","keyboard.type"]);
 if(steps.some(step=>desktopActions.has(String(step.action||"")))){
  const now=Date.now();
  if(!device.online||device.last_seen_at>now||now-device.last_seen_at>35_000)
   return json({ok:false,code:"COMPUTER_DEVICE_OFFLINE"},409);
  if(device.metadata?.remote_access_enabled!==true)
   return json({ok:false,code:"REMOTE_ACCESS_DISABLED_LOCALLY"},403);
  const engineSeen=Number(device.metadata?.engine_heartbeat_at);
  if(!Number.isFinite(engineSeen)||engineSeen<=0||engineSeen>now||now-engineSeen>20_000)
   return json({ok:false,code:"COMPUTER_ENGINE_OFFLINE"},409);
 }
 const requestedPaths=Array.isArray(b.allowed_paths)&&b.allowed_paths.length?b.allowed_paths:device.allowed_paths;
 const pairedPaths=new Set(device.allowed_paths.map(x=>String(x).toLowerCase()));
 const effectivePaths=requestedPaths.filter(x=>pairedPaths.has(String(x).toLowerCase()));
 const plan=evaluateComputerUsePlan({session_id:session,owner_halt:false,device:{id:device.id,capabilities:device.capabilities},sandbox:{allowed_apps:device.allowed_apps,allowed_paths:effectivePaths,allowed_origins:Array.isArray(b.allowed_origins)?b.allowed_origins:[],max_steps:Math.max(1,Math.min(100,Number(b.max_steps)||20))},approvals:b.approve_sensitive===true?approvals(session,steps):(Array.isArray(b.approvals)?b.approvals:[]),steps});
 if(!plan.allowed)return json({ok:false,code:plan.reason,decisions:plan.decisions},403);const cid=crypto.randomUUID();
 const commandSteps=Array.isArray(plan.request.steps)?plan.request.steps.map(step=>
  String(step?.action||"")==="system.exec"
   ?{...step,payload:{...(step.payload&&typeof step.payload==="object"?step.payload:{}),require_local_powershell_permission:true}}
   :step):[];
 // Cleanup is an explicit, owner-authorized command boundary. Never infer
 // mission completion from a single remote observation or a reused session ID.
 if(b.cleanup_on_completion===true && b.approve_sensitive!==true)
  return json({ok:false,code:"CLEANUP_EXPLICIT_APPROVAL_REQUIRED"},403);
 const commandPlan={...plan.request,...(b.cleanup_on_completion===true?{cleanup_on_completion:true}:{}),...(permissionGrantId?{permission_grant_id:permissionGrantId,permission_owner_id:permissionOwnerId}:{}),...(commandSteps.length?{steps:commandSteps}:{})};
 await env.DB.prepare("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,?,?,?,?,?)").bind(cid,device.id,session,JSON.stringify(commandPlan),"PENDING",Date.now()).run();
 return json({ok:true,command_id:cid,status:"PENDING",decisions:plan.decisions},202);
}

async function ownerDesktopViewRequest(request,env){
 // Legacy device actions have no authenticated mission/lease provenance.
 if(env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true")return json({ok:false,code:"COMPANION_MISSION_ROUTE_NOT_READY"},503);
 const owner=requireAuth(request,env);if(!owner.ok)return owner.response;
 await tables(env);
 const b=await request.json().catch(()=>({}));
 const id=safe(b.computer_id);
 if(!id)return json({ok:false,code:"COMPUTER_ID_REQUIRED"},400);
 const row=await env.DB.prepare("SELECT * FROM computer_devices WHERE id=? LIMIT 1").bind(id).first();
 const device=normalizeDevice(row);
 if(!device)return json({ok:false,code:"COMPUTER_NOT_FOUND"},404);
 if(String(device.platform||"").toLowerCase()!=="windows")return json({ok:false,code:"DESKTOP_VIEW_WINDOWS_REQUIRED"},409);
 if(device.halted)return json({ok:false,code:"OWNER_HALT_ACTIVE"},409);
 const now=Date.now();
 // The prior grant is set locally in the Windows Companion; the caller
 // cannot authorize its own request by sending local_approved in JSON.
 // Reject stale UI heartbeat and stale engine presence independently.
 if(!device.online||device.last_seen_at>now||now-device.last_seen_at>20_000)
  return json({ok:false,code:"DESKTOP_VIEW_DEVICE_OFFLINE"},409);
 if(device.metadata?.remote_access_enabled!==true)
  return json({ok:false,code:"REMOTE_ACCESS_DISABLED_LOCALLY"},403);
 const engineSeen=Number(device.metadata?.engine_heartbeat_at);
 if(!Number.isFinite(engineSeen)||engineSeen<=0||engineSeen>now||now-engineSeen>20_000)
  return json({ok:false,code:"DESKTOP_VIEW_ENGINE_OFFLINE"},409);
 const commandId=crypto.randomUUID();
 const sessionId=crypto.randomUUID();
 const expiresAt=now+90_000;
 const plan={schema:"mel.companion.desktop-view-request/v1",action:"desktop.view.request",
  session_id:sessionId,device_id:device.id,expires_at:expiresAt,
  requires_local_stop:true,screen_capture_only:true};
 const write=await env.DB.prepare(
  "INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,?,?,?,?,?)"
 ).bind(commandId,device.id,sessionId,JSON.stringify(plan),"PENDING",now).run();
 if(!write||write.success===false||Number(write.meta?.changes)!==1)
  return json({ok:false,code:"DESKTOP_VIEW_QUEUE_WRITE_UNCONFIRMED"},503);
 return json({ok:true,command_id:commandId,computer_id:device.id,
  status:"PENDING",expires_at:expiresAt},202);
}

async function ownerArchiveDevice(request,env){
 const auth=requireAuth(request,env);
 if(!auth.ok)return auth.response;
 const input=await request.json().catch(()=>null);
 if(!input||typeof input.computer_id!=="string"||!/^[A-Za-z0-9_.-]{1,128}$/.test(input.computer_id)||
    typeof input.archived!=="boolean")
  return json({ok:false,code:"COMPUTER_ARCHIVE_INPUT_INVALID"},400);
 await tables(env);
 const id=input.computer_id;
 const now=Date.now();
 // Only explicitly stopped, inactive registrations may be archived.
 // Restoring visibility keeps the device stopped until it is rearmed separately.
 const statement=input.archived
  ? env.DB.prepare(`UPDATE computer_devices
    SET metadata=json_set(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END,
      '$.association_archived_at',COALESCE(json_extract(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END,'$.association_archived_at'),?))
    WHERE id=? AND halted=1 AND last_seen_at<=?
      AND COALESCE(json_extract(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END,'$.engine_direct_heartbeat_at'),0)<=?`)
    .bind(now,id,now-35_000,now-35_000)
  : env.DB.prepare(`UPDATE computer_devices
    SET metadata=json_remove(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END,'$.association_archived_at')
    WHERE id=? AND halted=1`).bind(id);
 const changed=await statement.run();
 if(Number(changed?.meta?.changes)!==1)return json({ok:false,code:"COMPUTER_ARCHIVE_REQUIRES_STOPPED_INACTIVE_DEVICE"},409);
 return json({ok:true,computer_id:id,archived:input.archived,halted:true});
}

async function ownerHalt(request,env,halted){
 const a=requireAuth(request,env);if(!a.ok)return a.response;await tables(env);
 const b=await request.json().catch(()=>({}));const id=safe(b.computer_id);
 if(!halted&&env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true"){
  // A quarantined or expired mission lease is not proof of native idleness.
  // Never resume the device while a mission slot remains locked.
  try{
   const locked=await env.DB.prepare("SELECT lease_id FROM companion_mission_leases WHERE device_id=? AND state IN ('ACTIVE','RELEASING') LIMIT 1").bind(id).first();
   if(locked)return json({ok:false,code:"COMPANION_MISSION_RESUME_LEASE_LOCKED"},409);
  }catch{return json({ok:false,code:"COMPANION_MISSION_RESUME_LEASE_STATE_UNAVAILABLE"},503);}
 }
 const updated=await env.DB.prepare(`UPDATE computer_devices SET halted=? WHERE id=?
   AND (?=1 OR json_extract(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END,'$.association_archived_at') IS NULL)`)
   .bind(halted?1:0,id,halted?1:0).run();
 if(!updated||updated.success===false)return json({ok:false,code:"COMPUTER_HALT_WRITE_UNCONFIRMED"},503);
 const row=await env.DB.prepare("SELECT * FROM computer_devices WHERE id=?").bind(id).first();
 if(!row)return json({ok:false,code:"COMPUTER_NOT_FOUND"},404);
 if(!halted&&Number(row.halted)===1&&parse(row.metadata,{})?.association_archived_at)
  return json({ok:false,code:"COMPUTER_ASSOCIATION_ARCHIVED"},409);
 if(halted){
  // A later RESUME must never revive an earlier signed proposal.
  if(!await revokeOpenCompanionProposals(env,id))
   return json({ok:false,code:"COMPANION_PROPOSAL_STOP_REVOCATION_FAILED"},503);
 }
 let cancelledPending=0;
 if(halted){
  // STOP is not a pause: queued work must not resume without new approval.
  // A command already RUNNING still requires cooperative local cancellation.
  const cancelled=await env.DB.prepare(
   "UPDATE computer_commands SET status=?,finished_at=?,error_code=? WHERE device_id=? AND status=?"
  ).bind(COMPUTER_COMMAND_STATUS.FAILED,Date.now(),"OWNER_HALT_ACTIVE",id,"PENDING").run();
  if(!cancelled||cancelled.success===false)
   return json({ok:false,code:"COMPUTER_HALT_QUEUE_CANCELLATION_FAILED"},503);
  cancelledPending=Number(cancelled.meta?.changes||0);
 }
 let cancelledRunning=0;
 if(halted){
  // A running command must never report SUCCESS after STOP, even after RESUME.
  // The Windows engine cooperatively checks between steps; a blocking native
  // operation may still need to return before its next checkpoint.
  const cancelled=await env.DB.prepare(
   "UPDATE computer_commands SET status=?,finished_at=?,error_code=? WHERE device_id=? AND status=?"
  ).bind(COMPUTER_COMMAND_STATUS.FAILED,Date.now(),"OWNER_HALT_ACTIVE",id,"RUNNING").run();
  if(!cancelled||cancelled.success===false)
   return json({ok:false,code:"COMPUTER_HALT_RUNNING_CANCELLATION_FAILED"},503);
  cancelledRunning=Number(cancelled.meta?.changes||0);
 }
 if(halted&&env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true"){
  // After revocation and command cancellation, quarantine the slot; never release it.
  // Missing migration or failed D1 write must be reported, not silently ignored.
  try{
   const stopAt=Date.now();
   const quarantine=await env.DB.prepare("UPDATE companion_mission_leases SET state='RELEASING',updated_at=? WHERE device_id=? AND state='ACTIVE' AND updated_at<=?")
    .bind(stopAt,id,stopAt).run();
   if(!quarantine||quarantine.success===false)return json({ok:false,code:"COMPANION_MISSION_STOP_QUARANTINE_UNCONFIRMED"},503);
  }catch{return json({ok:false,code:"COMPANION_MISSION_STOP_QUARANTINE_UNAVAILABLE"},503);}
 }
 return json({ok:true,computer:normalizeDevice(row),cancelled_pending:cancelledPending,cancelled_running:cancelledRunning});
}

const PC_CONTROL_ACTIONS=new Set([
 "serial.list","serial.read","serial.inspect","serial.hard_reset",
 "process.list","process.start","process.kill",
 "file.list","file.read_text","file.write_text",
 "system.info","system.exec","taskmarket.readonly.probe","mini.readonly.discover","mini.readonly.security","mini.readonly.backup","mini.readonly.backup.status","mini.readonly.backup.audit","mini.maintenance.assess","mini.android.ble.diagnose","mini.maintenance.stage","mini.flash","mini.ble.pair","android.update","android.maintenance.assess","android.maintenance.stage","android.maintenance.install"
]);
const PC_CONTROL_PROOF_ACTIONS=new Set(["system.info","serial.list","serial.read","serial.inspect","mini.readonly.discover","process.list","mini.readonly.backup.audit","mini.maintenance.assess","mini.android.ble.diagnose","android.maintenance.assess"]);

async function authorizeOwnerOrPcProof(request,env,{action=null}={}){
 const owner=requireAuth(request,env);if(owner.ok)return {ok:true,kind:"owner"};
 if(action&&!PC_CONTROL_PROOF_ACTIONS.has(action))return owner;
 const oidc=await authorizeGitHubActionsOidcRequest(request,env,{
  allowedWorkflows:["cloudflare-api-relay.yml"],
  allowedEvents:["workflow_dispatch","schedule","workflow_run"]
 });
 if(oidc.ok)return {ok:true,kind:"github-oidc",identity:oidc.identity};
 return owner;
}

// Keep request identities even if a device or its command rows are deleted.
 // D1 batch is transactional: only the winning request inserts a command.
async function enqueueIdempotentPowerShell(env,{owner,key,deviceId,session,requestedSession,plan,cid}){
 const fingerprint=await sha(JSON.stringify([deviceId,requestedSession,plan.steps[0].action,plan.steps[0].payload]));
 await env.DB.prepare("CREATE TABLE IF NOT EXISTS computer_powershell_requests(owner_id TEXT NOT NULL,request_key TEXT NOT NULL,request_hash TEXT NOT NULL,device_id TEXT NOT NULL,command_id TEXT NOT NULL,PRIMARY KEY(owner_id,request_key))").run();
 await env.DB.batch([
  env.DB.prepare("INSERT INTO computer_powershell_requests(owner_id,request_key,request_hash,device_id,command_id) VALUES(?,?,?,?,?) ON CONFLICT(owner_id,request_key) DO NOTHING")
   .bind(owner,key,fingerprint,deviceId,cid),
  env.DB.prepare("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) SELECT ?,?,?,?,?,? FROM computer_powershell_requests WHERE owner_id=? AND request_key=? AND command_id=?")
   .bind(cid,deviceId,session,JSON.stringify(plan),"PENDING",Date.now(),owner,key,cid)
 ]);
 const recorded=await env.DB.prepare("SELECT request_hash,device_id,command_id FROM computer_powershell_requests WHERE owner_id=? AND request_key=?").bind(owner,key).first();
 if(!recorded)return json({ok:false,code:"POWERSHELL_REQUEST_RECORD_UNAVAILABLE"},503);
 if(recorded.request_hash!==fingerprint||recorded.device_id!==deviceId)
  return json({ok:false,code:"POWERSHELL_IDEMPOTENCY_CONFLICT"},409);
 const command=await env.DB.prepare("SELECT id,status FROM computer_commands WHERE id=? AND device_id=? LIMIT 1").bind(recorded.command_id,deviceId).first();
 if(!command)return json({ok:false,code:"POWERSHELL_REQUEST_RETIRED"},410);
 const replayed=recorded.command_id!==cid;
 return json({ok:true,command_id:recorded.command_id,status:command.status,action:"system.exec",device_id:deviceId,replayed},replayed?200:202);
}

// Owner-only read-only reconciliation; never enqueue, renew a grant, or
// initialize the ledger. Absence does not prove that an in-flight POST failed.
async function ownerPowerShellRequestStatus(request,env,url){
 const principal=permissionBrokerPrincipal(request,env);
 if(!principal)return json({ok:false,code:"AUTH_REQUIRED"},401);
 const owner=authenticatedPrimaryPowerShellOwner(request,env);
 if(!owner)
  return json({ok:false,code:"POWERSHELL_OWNER_AUTH_REQUIRED"},403);
 const id=url.searchParams.get("computer_id");
 const key=request.headers.get("idempotency-key")||"";
 if(url.searchParams.getAll("computer_id").length!==1||!id||!(/^[A-Za-z0-9._:-]{1,128}$/.test(id))||!(/^[A-Za-z0-9._:-]{8,128}$/.test(key)))
  return json({ok:false,code:"POWERSHELL_REQUEST_LOOKUP_INVALID"},400);
 if(!permissionBrokerDeviceAllowed(env,principal,id))return json({ok:false,code:"POWERSHELL_OWNER_DEVICE_MISMATCH"},403);
 let row;
 try{
  row=await env.DB.prepare("SELECT p.command_id,c.status FROM computer_powershell_requests p LEFT JOIN computer_commands c ON c.id=p.command_id AND c.device_id=p.device_id WHERE p.owner_id=? AND p.request_key=? AND p.device_id=? LIMIT 1").bind(owner,key,id).first();
 }catch{return json({ok:false,code:"POWERSHELL_REQUEST_LOOKUP_UNAVAILABLE"},503);}
 if(!row)return json({ok:false,code:"POWERSHELL_REQUEST_UNCONFIRMED_DO_NOT_RETRY"},404);
 if(row.status==null)return json({ok:false,code:"POWERSHELL_REQUEST_RETIRED"},410);
 if(!["PENDING","RUNNING","SUCCEEDED","FAILED"].includes(row.status)||typeof row.command_id!=="string"||!(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(row.command_id)))
  return json({ok:false,code:"POWERSHELL_REQUEST_LOOKUP_INVALID_RECORD"},503);
 return json({ok:true,computer_id:id,request_key:key,command_id:row.command_id,status:row.status});
}

// Internal MCP adapter: no caller-provided identity, no synthetic Basic token,
// no alternate command producer. Only the exact OAuth resource is accepted.
async function authenticatedMcpPowerShellPrincipal(request,env){
 if(env?.COMPANION_MCP_POWERSHELL_ENABLED!=="true"||request.url!==env.MCP_RESOURCE_URL)return null;
 const identity=await verifyCompanionCloudflareOAuthOwner(request,env);
 return identity?.authenticated===true&&identity.owner===true&&identity.scopes.includes("companion:powershell")
  ?identity.powerShellPrincipal||null:null;
}
const mcpPowerShellId=value=>typeof value==="string"&&/^[A-Za-z0-9._:-]{1,128}$/.test(value);
const mcpPowerShellKey=value=>typeof value==="string"&&/^[A-Za-z0-9._:-]{8,128}$/.test(value);
export function validMcpPowerShellSubmit(args){
 return !!args&&typeof args==="object"&&!Array.isArray(args)&&
  Object.keys(args).every(k=>["computer_id","idempotency_key","command","timeout_ms","require_success_exit"].includes(k))&&
  mcpPowerShellId(args.computer_id)&&mcpPowerShellKey(args.idempotency_key)&&
  typeof args.command==="string"&&args.command.length<=8192&&!!args.command.trim()&&
  (args.timeout_ms===undefined||Number.isSafeInteger(args.timeout_ms)&&args.timeout_ms>=500&&args.timeout_ms<=600000)&&
  (args.require_success_exit===undefined||typeof args.require_success_exit==="boolean");
}
export function validMcpPowerShellLookup(args){
 return !!args&&typeof args==="object"&&!Array.isArray(args)&&
  Object.keys(args).sort().join(",")==="computer_id,request_key"&&
  mcpPowerShellId(args.computer_id)&&mcpPowerShellKey(args.request_key);
}
export async function submitPowerShellForMcp(request,env,args){
 if(!validMcpPowerShellSubmit(args))return {ok:false,code:"POWERSHELL_MCP_ARGUMENTS_INVALID"};
 const uncertain={ok:false,code:"MEL_POWERSHELL_SUBMIT_OUTCOME_UNKNOWN_DO_NOT_RETRY",computer_id:args.computer_id,request_key:args.idempotency_key,executed:null,verified:false};
 try{
  const response=await ownerPcControl(request,env,{requireIdempotency:true,mcpPowerShellArgs:args});
  const data=await response.json();
  if(!response.ok){
   if([400,401,403,404,409,410,422].includes(response.status)&&data?.ok===false&&typeof data.code==="string"&&/^[A-Z0-9_]{1,100}$/.test(data.code))
    return {ok:false,code:data.code,computer_id:args.computer_id,request_key:args.idempotency_key,executed:null,verified:false};
   return uncertain;
  }
  if(data?.ok!==true||data.device_id!==args.computer_id||data.action!=="system.exec"||!["PENDING","RUNNING","SUCCEEDED","FAILED"].includes(data.status)||
     typeof data.command_id!=="string"||!(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(data.command_id))||typeof data.replayed!=="boolean")return uncertain;
  return {ok:true,computer_id:args.computer_id,request_key:args.idempotency_key,command_id:data.command_id,status:data.status,replayed:data.replayed,executed:null,verified:false};
 }catch{return uncertain;}
}
// A one-shot, exact request-key read. The durable ledger binds the owner and
// device; a missing record never authorizes resubmission. Never return plans.
export async function lookupPowerShellForMcp(request,env,args){
 if(!validMcpPowerShellLookup(args))return {ok:false,code:"POWERSHELL_MCP_ARGUMENTS_INVALID"};
 const principal=await authenticatedMcpPowerShellPrincipal(request,env);
 if(!principal)return {ok:false,code:"POWERSHELL_OAUTH_SCOPE_REQUIRED"};
 if(!permissionBrokerDeviceAllowed(env,principal,args.computer_id))return {ok:false,code:"POWERSHELL_OWNER_DEVICE_MISMATCH"};
 const unavailable={ok:false,code:"POWERSHELL_REQUEST_LOOKUP_UNAVAILABLE_DO_NOT_RETRY"};
 try{
  const row=await env.DB.prepare("SELECT p.command_id,c.status,c.plan_json,c.result_json,c.error_code,c.finished_at,d.halted,d.metadata,d.allowed_apps FROM computer_powershell_requests p LEFT JOIN computer_commands c ON c.id=p.command_id AND c.device_id=p.device_id LEFT JOIN computer_devices d ON d.id=p.device_id WHERE p.owner_id=? AND p.request_key=? AND p.device_id=? LIMIT 1").bind(principal.owner,args.request_key,args.computer_id).first();
  if(!row)return {ok:false,code:"POWERSHELL_REQUEST_UNCONFIRMED_DO_NOT_RETRY"};
  if(row.status==null||row.metadata==null)return {ok:false,code:"POWERSHELL_REQUEST_RETIRED"};
  const plan=parse(row.plan_json,{}),metadata=parse(row.metadata,{});
  if(plan?.schema!=="mel.devices.pc-control.v1"||plan.permission_owner_id!==principal.owner||
     !Array.isArray(plan.steps)||plan.steps.length!==1||plan.steps[0]?.action!=="system.exec")return {ok:false,code:"POWERSHELL_OWNER_COMMAND_MISMATCH"};
  if(!["PENDING","RUNNING","SUCCEEDED","FAILED"].includes(row.status)||typeof row.command_id!=="string"||!(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(row.command_id)))return unavailable;
  const receipt={ok:true,computer_id:args.computer_id,request_key:args.request_key,command_id:row.command_id,status:row.status,executed:null,verified:false};
  const terminal=["SUCCEEDED","FAILED"].includes(row.status);
  if(!terminal)return receipt;
  // Revocation or STOP must not permit reading previously collected output.
  if(Number(row.halted)===1||metadata.association_archived_at||metadata.remote_access_enabled!==true||
     !Array.isArray(parse(row.allowed_apps,null))||!parse(row.allowed_apps,[]).includes("powershell"))return {...receipt,output_withheld:true};
  const grant=await checkPowerShellGrant(env,args.computer_id,plan);
  if(!grant.ok)return {...receipt,output_withheld:true};
  const result=parse(row.result_json,null);
  const outputs=Array.isArray(result?.outputs)?result.outputs.filter(x=>x?.action==="system.exec"):[];
  if(outputs.length===0)return {...receipt,device_reported:false};
  const output=outputs[0];
  if(outputs.length!==1||!Number.isSafeInteger(output.exit_code)||typeof output.stdout!=="string"||typeof output.stderr!=="string")return unavailable;
  return {...receipt,executed:true,device_reported:true,exit_code:output.exit_code,stdout:output.stdout.slice(0,65536),stderr:output.stderr.slice(0,32768),finished_at:Number.isSafeInteger(row.finished_at)?row.finished_at:null};
 }catch{return unavailable;}
}

async function ownerPcControl(request,env,{requireIdempotency=false,mcpPowerShellArgs=null}={}){
 // Includes MCP PowerShell: never bypass exclusive mission admission via legacy control.
 if(env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true")return json({ok:false,code:"COMPANION_MISSION_ROUTE_NOT_READY"},503);
 const mcpCall=mcpPowerShellArgs!==null;
 const principal=mcpCall?await authenticatedMcpPowerShellPrincipal(request,env):null;
 if(mcpCall&&!principal)return json({ok:false,code:"POWERSHELL_OAUTH_SCOPE_REQUIRED"},403);
 if(mcpCall&&!validMcpPowerShellSubmit(mcpPowerShellArgs))return json({ok:false,code:"POWERSHELL_MCP_ARGUMENTS_INVALID"},400);
 const b=mcpCall?{computer_id:mcpPowerShellArgs.computer_id,action:"system.exec",payload:{
  command:mcpPowerShellArgs.command,timeout_ms:mcpPowerShellArgs.timeout_ms,require_success_exit:mcpPowerShellArgs.require_success_exit
 }}:await request.json().catch(()=>({}));
 const id=safe(b.computer_id),action=safe(b.action,160);
 if(mcpCall&&!permissionBrokerDeviceAllowed(env,principal,id))return json({ok:false,code:"POWERSHELL_OWNER_DEVICE_MISMATCH"},403);
 const a=mcpCall?{ok:true,kind:"owner"}:await authorizeOwnerOrPcProof(request,env,{action});if(!a.ok)return a.response;await tables(env);
 const requestKey=mcpCall?mcpPowerShellArgs.idempotency_key:request.headers.get("idempotency-key");
 const payload=b.payload&&typeof b.payload==="object"?b.payload:{};
 if(!id)return json({ok:false,code:"COMPUTER_ID_REQUIRED"},400);
 if(!PC_CONTROL_ACTIONS.has(action))return json({ok:false,code:"PC_CONTROL_ACTION_NOT_ALLOWED"},403);
 if(requireIdempotency&&(action!=="system.exec"||!(/^[A-Za-z0-9._:-]{8,128}$/.test(requestKey||""))))return json({ok:false,code:"POWERSHELL_IDEMPOTENCY_REQUIRED"},400);
 if(action.startsWith("mini.readonly.")&&a.kind!=="owner"&&!["mini.readonly.discover","mini.readonly.backup.audit"].includes(action))return json({ok:false,code:"MINI_READONLY_OWNER_ONLY"},403);
 if((action==="mini.readonly.security"||action==="mini.readonly.backup")&&payload.ack_bootloader_reset!==true)return json({ok:false,code:"MINI_BOOTLOADER_RESET_ACK_REQUIRED"},400);
 if(action==="mini.readonly.backup"&&payload.ack_local_backup!==true)return json({ok:false,code:"MINI_BACKUP_ACK_REQUIRED"},400);
 if(action==="android.update"&&(a.kind!=="owner"||payload.confirmation!==ANDROID_UPDATE_CONFIRMATION))
  return json({ok:false,code:"ANDROID_UPDATE_OWNER_CONFIRMATION_REQUIRED"},403);
 if(action==="mini.ble.pair"&&a.kind!=="owner")return json({ok:false,code:"MINI_BLE_PAIR_OWNER_ONLY"},403);
 if(action==="mini.flash"&&(a.kind!=="owner"||payload.confirmation!==MINI_FLASH_CONFIRMATION))
  return json({ok:false,code:"MINI_FLASH_OWNER_CONFIRMATION_REQUIRED"},403);
 if(action==="mini.maintenance.stage"&&(a.kind!=="owner"||payload.ack_local_firmware_stage!==true))
  return json({ok:false,code:"MINI_FIRMWARE_STAGE_OWNER_CONFIRMATION_REQUIRED"},403);
 if(action==="android.maintenance.stage"&&
    (a.kind!=="owner"||payload.ack_local_apk_stage!==true))
  return json({ok:false,code:"ANDROID_APK_STAGE_OWNER_CONFIRMATION_REQUIRED"},403);
 if(action==="android.maintenance.install"){
  if(a.kind!=="owner")return json({ok:false,code:"ANDROID_INSTALL_OWNER_ONLY"},403);
  if(payload.confirmation!=="INSTALL_MEL_ANDROID_APPROVED"||payload.ack_wifi_adb_pairing!==true||payload.ack_local_apk_backup!==true)
   return json({ok:false,code:"ANDROID_APK_INSTALL_CONFIRMATION_REQUIRED"},403);
 }
 const row=await env.DB.prepare("SELECT * FROM computer_devices WHERE id=? LIMIT 1").bind(id).first();
 const device=normalizeDevice(row);
 if(!device)return json({ok:false,code:"COMPUTER_NOT_FOUND"},404);
 if(mcpCall&&(device.metadata?.association_archived_at||!hasFreshComputerDeviceHeartbeat(device)))return json({ok:false,code:"COMPUTER_OFFLINE"},409);
 if(device.halted)return json({ok:false,code:"OWNER_HALT_ACTIVE"},409);
 if(String(device.platform||"").toLowerCase()!=="windows")return json({ok:false,code:"PC_CONTROL_WINDOWS_REQUIRED"},409);
 if(!device.online)return json({ok:false,code:"COMPUTER_OFFLINE"},409);
 let effectiveAction=action;
 let effectivePayload=payload;
 if(action==="system.exec"){
  if(a.kind!=="owner")return json({ok:false,code:"POWERSHELL_OWNER_AUTH_REQUIRED"},403);
  if(device.metadata?.remote_access_enabled!==true)return json({ok:false,code:"REMOTE_ACCESS_DISABLED_LOCALLY"},403);
  if(!device.allowed_apps.includes("powershell"))return json({ok:false,code:"POWERSHELL_LOCAL_OPT_IN_REQUIRED"},403);
  const engineSeen=Number(device.metadata?.engine_heartbeat_at);
  const now=Date.now();
  if(!Number.isFinite(engineSeen)||engineSeen<=0||engineSeen>now||now-engineSeen>20_000)
   return json({ok:false,code:"COMPUTER_ENGINE_OFFLINE"},409);
  const command=typeof payload.command==="string"?payload.command:"";
  if(!command.trim()||command.length>8192)return json({ok:false,code:"POWERSHELL_COMMAND_INVALID"},400);
  const timeout=payload.timeout_ms===undefined?20_000:payload.timeout_ms;
  if(!Number.isSafeInteger(timeout)||timeout<500||timeout>600_000)
   return json({ok:false,code:"POWERSHELL_TIMEOUT_INVALID"},400);
  effectivePayload={
   command,
   timeout_ms:timeout,
   require_success_exit:payload.require_success_exit===true,
   require_local_powershell_permission:true
  };
 }
 if(["mini.readonly.discover","mini.readonly.backup.audit"].includes(action)&&device.metadata?.remote_access_enabled!==true)return json({ok:false,code:"REMOTE_ACCESS_DISABLED_LOCALLY"},403);
 if(["mini.maintenance.assess","mini.android.ble.diagnose","mini.maintenance.stage","android.maintenance.assess","android.maintenance.stage","android.maintenance.install"].includes(action)&&device.metadata?.remote_access_enabled!==true)return json({ok:false,code:"REMOTE_ACCESS_DISABLED_LOCALLY"},403);
 if(device.metadata?.remote_access_enabled!==true&&a.kind!=="github-oidc")return json({ok:false,code:"REMOTE_ACCESS_DISABLED_LOCALLY"},403);
 if(a.kind==="github-oidc"){
  if(action==="serial.read"){
   const port=safe(payload.port,16).toUpperCase();
   if(!/^COM\d{1,3}$/.test(port))return json({ok:false,code:"SERIAL_PORT_INVALID"},400);
   const durationMs=Math.max(250,Math.min(3000,Number(payload.duration_ms)||1500));
   effectivePayload={port,baud:115200,duration_ms:durationMs};
  }else if(action==="serial.inspect"){
   const port=safe(payload.port,16).toUpperCase();
   if(!/^COM\d{1,3}$/.test(port))return json({ok:false,code:"SERIAL_PORT_INVALID"},400);
   effectiveAction="system.exec";
   const escaped=port.replace(/'/g,"''");
   effectivePayload={
    command:`$port='${escaped}';$pnp=@(Get-CimInstance Win32_PnPEntity -ErrorAction SilentlyContinue | Where-Object { ([string]$_.Name) -like "*($port)*" -or ([string]$_.Caption) -like "*($port)*" } | Select-Object -First 5 Name,Caption,PNPDeviceID,Manufacturer,Status,Service,ClassGuid);$serial=@(Get-CimInstance Win32_SerialPort -ErrorAction SilentlyContinue | Where-Object { ([string]$_.DeviceID).ToUpperInvariant() -eq $port } | Select-Object -First 5 DeviceID,Name,PNPDeviceID,ProviderType,Status);$py=@(Get-Command py,python,python3 -ErrorAction SilentlyContinue | Select-Object -First 3 Name,Source);[ordered]@{action='serial.inspect';port=$port;pnp=$pnp;serial=$serial;python=$py}|ConvertTo-Json -Depth 5 -Compress`,
    timeout_ms:15000
   };
  }else if(action==="android.maintenance.assess"){
   effectiveAction="system.exec";
   effectivePayload={...androidMaintenancePcCommand(action),require_success_exit:true};
  }else if(action==="mini.android.ble.diagnose"){
   const port=safe(payload.port,16).toUpperCase();
   if(!/^COM\d{1,3}$/.test(port))return json({ok:false,code:"MINI_DIAGNOSTICS_PORT_INVALID"},400);
   effectiveAction="system.exec";
   effectivePayload=companionBleDiagnosticsCommand(port);
  }else if(action==="mini.maintenance.assess"){
   effectiveAction="system.exec";
   effectivePayload=miniMaintenanceAssessCommand();
  }else if(action==="mini.readonly.backup.audit"){
   effectiveAction="system.exec";
   effectivePayload=miniReadOnlyPcCommand(action,"COM3");
  }else if(action==="mini.readonly.discover"){
   const port=safe(payload.port,16).toUpperCase();
   if(!/^COM\d{1,3}$/.test(port))return json({ok:false,code:"SERIAL_PORT_INVALID"},400);
   effectiveAction="system.exec";
   effectivePayload=miniReadOnlyPcCommand(action,port);
  }else{
   effectivePayload={};
  }
 }
 if(action==="taskmarket.readonly.probe"&&a.kind==="owner"){
  effectiveAction="system.exec";
  effectivePayload=taskmarketReadonlyPcCommand();
 }else if(action==="mini.android.ble.diagnose"&&a.kind==="owner"){
  const port=safe(payload.port,16).toUpperCase();
  if(!/^COM\d{1,3}$/.test(port))return json({ok:false,code:"MINI_DIAGNOSTICS_PORT_INVALID"},400);
  effectiveAction="system.exec";
  effectivePayload=companionBleDiagnosticsCommand(port);
 }else if(action==="android.maintenance.assess"&&a.kind==="owner"){
  effectiveAction="system.exec";
  effectivePayload={...androidMaintenancePcCommand(action),require_success_exit:true};
 }else if(action==="android.maintenance.stage"&&a.kind==="owner"){
  effectiveAction="system.exec";
  effectivePayload={...androidStagePcCommand({filename:safe(payload.filename,125),sha256:safe(payload.sha256,64)}),require_success_exit:true};
 }else if(action==="android.maintenance.install"&&a.kind==="owner"){
  effectiveAction="system.exec";
  effectivePayload={...androidMaintenancePcCommand(action,{serial:safe(payload.serial,32),sha256:safe(payload.sha256,64)}),require_success_exit:true};
 }else if(action==="mini.maintenance.stage"&&a.kind==="owner"){
  effectiveAction="system.exec";
  effectivePayload={...miniFirmwareStageCommand({filename:safe(payload.filename,125),sha256:safe(payload.sha256,64)}),require_success_exit:true};
 }else if(action==="mini.maintenance.assess"&&a.kind==="owner"){
  effectiveAction="system.exec";
  effectivePayload=miniMaintenanceAssessCommand();
 }else if(action==="mini.readonly.backup.audit"&&a.kind==="owner"){
  effectiveAction="system.exec";
  effectivePayload=miniReadOnlyPcCommand(action,null);
 }else if(action.startsWith("mini.readonly.")&&a.kind==="owner"){
  if(action==="mini.readonly.backup.status"){ const jobId=safe(payload.job_id,32).toLowerCase();if(!/^[a-f0-9]{32}$/.test(jobId))return json({ok:false,code:"MINI_BACKUP_JOB_ID_INVALID"},400); }
  if(action==="mini.readonly.backup"&&payload.ack_local_backup!==true)return json({ok:false,code:"MINI_BACKUP_ACK_REQUIRED"},400);
  const port=action==="mini.readonly.backup.status"?null:safe(payload.port,16).toUpperCase();
  if(port!==null&&!/^COM\d{1,3}$/.test(port))return json({ok:false,code:"MINI_READONLY_PORT_INVALID"},400);
  effectiveAction="system.exec";
  effectivePayload=miniReadOnlyPcCommand(action,port,action==="mini.readonly.backup.status"?safe(payload.job_id,32).toLowerCase():null);
 }
 if(action==="android.update"){
  if(device.metadata?.remote_access_enabled!==true)return json({ok:false,code:"REMOTE_ACCESS_DISABLED_LOCALLY"},403);
  let input;
  try{input=validateAndroidUpdateInput(payload)}catch(error){return json({ok:false,code:String(error?.message||"ANDROID_UPDATE_INPUT_INVALID")},400)}
  let apk;
  try{apk=await readPublishedAndroidApk(env)}catch(error){return json({ok:false,code:String(error?.message||"ANDROID_APK_NOT_PUBLISHED")},error?.status||503)}
  const ticket=await createDeviceFileTicket(env,apk);
  effectiveAction="system.exec";
  // No strict exit: a failed install must still return the adb log; success = installed.
  effectivePayload=androidUpdateCommand({downloadUrl:new URL(request.url).origin+COMPUTER_ROUTES.deviceFile+"?ticket="+ticket,sha256:apk.sha256,pair:input.pair,code:input.code,connect:input.connect});
 }
 if(action==="mini.ble.pair"){
  if(device.metadata?.remote_access_enabled!==true)return json({ok:false,code:"REMOTE_ACCESS_DISABLED_LOCALLY"},403);
  effectiveAction="system.exec";
  effectivePayload=miniBlePairCommand();
 }
 if(action==="mini.flash"){
  if(device.metadata?.remote_access_enabled!==true)return json({ok:false,code:"REMOTE_ACCESS_DISABLED_LOCALLY"},403);
  let firmware;
  try{firmware=await readPublishedMiniFirmware(env)}catch(error){return json({ok:false,code:String(error?.message||"MINI_FIRMWARE_NOT_PUBLISHED")},error?.status||503)}
  const ticket=await createDeviceFileTicket(env,firmware);
  effectiveAction="system.exec";
  // No strict exit: a failed flash must still return its esptool log; success = flash_verified.
  effectivePayload=miniFlashCommand({downloadUrl:new URL(request.url).origin+COMPUTER_ROUTES.deviceFile+"?ticket="+ticket,sha256:firmware.sha256});
 }
 let permissionGrantId=null,permissionOwnerId=null;
 if(effectiveAction==="system.exec"){
  if(a.kind!=="owner")return json({ok:false,code:"POWERSHELL_OWNER_AUTH_REQUIRED"},403);
  if(device.metadata?.remote_access_enabled!==true)return json({ok:false,code:"REMOTE_ACCESS_DISABLED_LOCALLY"},403);
  if(!device.allowed_apps.includes("powershell"))return json({ok:false,code:"POWERSHELL_LOCAL_OPT_IN_REQUIRED"},403);
  const engineSeen=Number(device.metadata?.engine_heartbeat_at);
  const now=Date.now();
  if(!Number.isFinite(engineSeen)||engineSeen<=0||engineSeen>now||now-engineSeen>20_000)
   return json({ok:false,code:"COMPUTER_ENGINE_OFFLINE"},409);
  effectivePayload={...(effectivePayload&&typeof effectivePayload==="object"?effectivePayload:{}),require_local_powershell_permission:true};
  const permissionOwner=mcpCall?principal.owner:authenticatedPrimaryPowerShellOwner(request,env);
  if(!permissionOwner)return json({ok:false,code:"POWERSHELL_BROKER_OWNER_AUTH_REQUIRED"},403);
  const grant=await assertPermissionGrant(env,{owner:permissionOwner,scope:"companion:powershell",resource:device.id,deviceId:device.id});
  if(!grant.ok)return json({ok:false,code:grant.code||"PERMISSION_GRANT_REQUIRED"},403);
  permissionGrantId=grant.grant_id;
  permissionOwnerId=permissionOwner;
 }
 const session=safe(b.session_id)||crypto.randomUUID();
 const cid=crypto.randomUUID();
 const plan={schema:"mel.devices.pc-control.v1",owner_authorized:true,...(permissionGrantId?{permission_grant_id:permissionGrantId,permission_owner_id:permissionOwnerId}:{}),steps:[{id:"pc-control-1",action:effectiveAction,payload:effectivePayload}]};
 if(action==="system.exec"&&requestKey!==null){
  if(!/^[A-Za-z0-9._:-]{8,128}$/.test(requestKey))return json({ok:false,code:"POWERSHELL_IDEMPOTENCY_KEY_INVALID"},400);
  return enqueueIdempotentPowerShell(env,{owner:permissionOwnerId,key:requestKey,deviceId:device.id,session,requestedSession:safe(b.session_id),plan,cid});
 }
 await env.DB.prepare("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,?,?,?,?,?)")
  .bind(cid,device.id,session,JSON.stringify(plan),"PENDING",Date.now()).run();
 return json({ok:true,command_id:cid,status:"PENDING",action,device_id:device.id},202);
}

async function ownerSovereigntyCommand(request,env){
 // Legacy device actions have no authenticated mission/lease provenance.
 if(env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true")return json({ok:false,code:"COMPANION_MISSION_ROUTE_NOT_READY"},503);
 const a=requireAuth(request,env);if(!a.ok)return a.response;await tables(env);
 const b=await request.json().catch(()=>({}));
 const id=safe(b.computer_id);
 const action=safe(b.action,160);
 const payload=b.payload&&typeof b.payload==="object"?b.payload:{};
 if(!id)return json({ok:false,code:"COMPUTER_ID_REQUIRED"},400);
 if(!isLocalSovereigntyAction(action))return json({ok:false,code:"SOVEREIGNTY_ACTION_NOT_ALLOWED"},403);
 const row=await env.DB.prepare("SELECT * FROM computer_devices WHERE id=? LIMIT 1").bind(id).first();
 const device=normalizeDevice(row);
 if(!device)return json({ok:false,code:"COMPUTER_NOT_FOUND"},404);
 if(device.halted)return json({ok:false,code:"OWNER_HALT_ACTIVE"},409);
 if(String(device.platform||"").toLowerCase()!=="windows")return json({ok:false,code:"SOVEREIGNTY_WINDOWS_REQUIRED"},409);
 if(!device.online)return json({ok:false,code:"COMPUTER_OFFLINE"},409);
 const session=safe(b.session_id)||crypto.randomUUID();
 const cid=crypto.randomUUID();
 const plan={
   schema:"mel.sovereignty.local-command/v1",
   owner_authorized:true,
   max_autonomy:b.max_autonomy===true,
   emergency:b.emergency===true,
   steps:[{
     id:"sovereignty-1",
     action,
     payload
   }]
 };
 await env.DB.prepare("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,?,?,?,?,?)")
   .bind(cid,device.id,session,JSON.stringify(plan),"PENDING",Date.now()).run();
 return json({ok:true,command_id:cid,status:"PENDING",action,device_id:device.id},202);
}

async function ownerPower(request,env){
 // Legacy device actions have no authenticated mission/lease provenance.
 if(env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true")return json({ok:false,code:"COMPANION_MISSION_ROUTE_NOT_READY"},503);
 const a=requireAuth(request,env);if(!a.ok)return a.response;await tables(env);
 const b=await request.json().catch(()=>({}));
 const id=safe(b.computer_id),action=safe(b.action,64),confirmation=safe(b.confirmation,128);
 if(!id)return json({ok:false,code:"COMPUTER_ID_REQUIRED"},400);
 if(!requiredPowerConfirmation(action))return json({ok:false,code:"POWER_ACTION_INVALID"},400);
 if(confirmation!==requiredPowerConfirmation(action))return json({ok:false,code:"OWNER_CONFIRMATION_REQUIRED"},403);
 const row=await env.DB.prepare("SELECT * FROM computer_devices WHERE id=? LIMIT 1").bind(id).first();
 const device=normalizeDevice(row);
 if(!device)return json({ok:false,code:"COMPUTER_NOT_FOUND"},404);
 if(String(device.platform||"").toLowerCase()!=="windows")return json({ok:false,code:"POWER_PLATFORM_UNSUPPORTED"},409);
 const session=crypto.randomUUID(),cid=crypto.randomUUID();
 const plan={schema:"mel.devices.power-command.v1",owner_approved:true,steps:[{id:"power-1",action}]};
 await env.DB.prepare("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,?,?,?,?,?)").bind(cid,device.id,session,JSON.stringify(plan),"PENDING",Date.now()).run();
 return json({ok:true,command_id:cid,status:"PENDING",action,owner_approved:true},202);
}

async function ownerRevoke(request,env){if(env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true")return json({ok:false,code:"COMPANION_MISSION_REVOCATION_NOT_READY"},503);const a=requireAuth(request,env);if(!a.ok)return a.response;await tables(env);const b=await request.json().catch(()=>({}));const id=safe(b.computer_id);if(!id)return json({ok:false,code:"COMPUTER_ID_REQUIRED"},400);const row=await env.DB.prepare("SELECT id FROM computer_devices WHERE id=?").bind(id).first();if(!row)return json({ok:false,code:"COMPUTER_NOT_FOUND"},404);await proposalTables(env);await env.DB.prepare("DELETE FROM computer_signed_proposals WHERE device_id=?").bind(id).run();await env.DB.prepare("DELETE FROM computer_commands WHERE device_id=?").bind(id).run();await env.DB.prepare("DELETE FROM computer_devices WHERE id=?").bind(id).run();return json({ok:true,computer_id:id,revoked:true})}

async function asset(request,env,name,{allowDevice=false}={}){const owner=requireAuth(request,env);if(!owner.ok){if(!allowDevice)return owner.response;const device=await authDevice(request,env);if(!device.ok)return device.response}if(!env?.ASSETS?.fetch)return json({ok:false,code:"ASSETS_BINDING_UNAVAILABLE"},503);const u=new URL("/"+name,request.url);const r=await env.ASSETS.fetch(new Request(u.toString(),{method:"GET"}));if(!r.ok)return json({ok:false,code:"ASSET_NOT_FOUND"},404);const h=new Headers(r.headers);h.set("content-type","text/plain; charset=utf-8");h.set("content-disposition",`attachment; filename="${name}"`);h.set("cache-control","no-store");return new Response(r.body,{status:200,headers:h})}

async function screenshotView(request,env,url){
 const a=requireAuth(request,env);if(!a.ok)return a.response;
 if(!env?.MEDIA_BUCKET)return json({ok:false,code:"MEDIA_BUCKET_UNAVAILABLE"},503);
 const key=String(url.searchParams.get("key")||"");
 // Never treat an owner-authenticated URL as a durable access grant.
 // Resolve it to the original command/device so HALT and revocation still apply.
 const match=/^computer\/screenshots\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\.png$/.exec(key);
 if(!match||key.includes(".."))return json({ok:false,code:"SCREENSHOT_KEY_INVALID"},400);
 if(!env?.DB)return json({ok:false,code:"COMPUTER_DB_REQUIRED"},503);
 const row=await env.DB.prepare(
  "SELECT c.id,c.device_id,c.status,c.plan_json,d.halted,d.metadata FROM computer_commands c JOIN computer_devices d ON d.id=c.device_id WHERE c.id=? LIMIT 1"
 ).bind(match[2]).first();
 if(!row||
    row.device_id.replace(/[^A-Za-z0-9_.-]/g,"_")!==match[1]||
    row.id.replace(/[^A-Za-z0-9_.-]/g,"_")!==match[2]||
    ![COMPUTER_COMMAND_STATUS.RUNNING,COMPUTER_COMMAND_STATUS.SUCCEEDED].includes(row.status))
  return json({ok:false,code:"SCREENSHOT_ACCESS_REVOKED_OR_UNKNOWN"},404);
 if(Number(row.halted)===1)
  return json({ok:false,code:"SCREENSHOT_OWNER_HALT"},409);
 const metadata=parse(row.metadata,{});
 if(metadata.remote_access_enabled!==true)
  return json({ok:false,code:"SCREENSHOT_LOCAL_ACCESS_REVOKED"},409);
 const plan=parse(row.plan_json,{});
 if(plan.schema==="mel.companion.desktop-view-request/v1"||plan.action==="desktop.view.request"){
  if(plan.schema!=="mel.companion.desktop-view-request/v1"||
     plan.action!=="desktop.view.request"||plan.screen_capture_only!==true||
     plan.requires_local_stop!==true||plan.device_id!==row.device_id||
     !Number.isFinite(Number(plan.expires_at))||Number(plan.expires_at)<=Date.now())
   return json({ok:false,code:"SCREENSHOT_VIEW_EXPIRED_OR_REVOKED"},409);
 }
 let object;
 try{object=await env.MEDIA_BUCKET.get(key)}
 catch{return json({ok:false,code:"SCREENSHOT_STORAGE_UNAVAILABLE"},503)}
 if(!object)return json({ok:false,code:"SCREENSHOT_NOT_FOUND"},404);
 const objectExpiry=Date.parse(String(object.customMetadata?.expiresAt||''));
 if(Number.isFinite(objectExpiry)&&objectExpiry<=Date.now())
  return json({ok:false,code:"SCREENSHOT_VIEW_EXPIRED"},410);
 const headers=new Headers({"content-type":"image/png","cache-control":"no-store","x-content-type-options":"nosniff"});
 return new Response(object.body,{headers});
}

async function sovereigntyCodeArchive(request,env,url){
 const a=await authDevice(request,env);if(!a.ok)return a.response;
 if(a.device.halted)return json({ok:false,code:"OWNER_HALT_ACTIVE"},409);
 if(String(a.device.platform||"").toLowerCase()!=="windows")return json({ok:false,code:"SOVEREIGNTY_ARCHIVE_WINDOWS_REQUIRED"},409);
 const expected=safe(url.searchParams.get("sha"),80).toLowerCase();
 const archive=await getVerifiedShardVaultCodeArchive(env);
 if(!archive?.ok)return json({ok:false,code:archive?.status||"SOVEREIGNTY_ARCHIVE_UNAVAILABLE",details:{status:archive?.status||null}},503);
 const sourceSha=String(archive.source_sha||"").toLowerCase();
 if(expected&&expected!==sourceSha)return json({ok:false,code:"SOVEREIGNTY_ARCHIVE_SHA_MISMATCH",expected_sha:expected,source_sha:sourceSha},409);
 const headers=new Headers({
   "content-type":"application/gzip",
   "content-length":String(archive.byte_length||archive.bytes?.length||0),
   "cache-control":"no-store",
   "x-content-type-options":"nosniff",
   "x-mel-source-sha":sourceSha,
   "x-mel-archive-sha256":String(archive.sha256||""),
   "x-mel-external-reconstruction-verified":archive.external_reconstruction_verified===true?"1":"0",
   "x-mel-archive-source":"external-shards",
   "x-mel-local-copy-checked":archive.local_copy_checked===true?"1":"0",
   "x-mel-held-on":"external-shards-and-companion-pc"
 });
 return new Response(archive.bytes,{status:200,headers});
}

async function computerCompanions(env){
 const now=Date.now();
 const devices=[];
 try{
   const rows=await env.DB.prepare(`SELECT t.device_id,t.model,t.last_seen_at,t.revoked_at,
     s.payload_json,s.updated_at
     FROM device_tokens t
     LEFT JOIN device_status s ON s.device_id=t.device_id
     ORDER BY t.last_seen_at DESC LIMIT 20`).all();
   for(const row of rows.results||[]){
     let status={};try{status=JSON.parse(row.payload_json||"{}")}catch{}
     devices.push({
       device_id:row.device_id,
       name:safe(status.name,80)||"MEL MINI",
       model:safe(row.model,120)||"waveshare-terminal",
       kind:"mini",
       online:row.revoked_at==null&&now-Number(row.last_seen_at||0)<30000,
       last_seen_at:Number(row.last_seen_at||0),
       phase:safe(status.phase,40)||null,
       firmware:safe(status.firmware,80)||null,
       battery:Number.isFinite(Number(status.battery))?Number(status.battery):null,
       wifi_rssi:Number.isFinite(Number(status.wifi_rssi))?Number(status.wifi_rssi):null,
       camera:status.camera??null,
       microphone:status.microphone??null,
       speaker:status.speaker??null,
       live_stream:false
     });
   }
 }catch{}
 try{
   const rows=await env.DB.prepare(`SELECT t.device_id,t.name,t.app_version,t.last_seen_at,t.revoked_at,
     s.payload_json,s.updated_at
     FROM android_device_tokens t
     LEFT JOIN android_device_status s ON s.device_id=t.device_id
     ORDER BY t.last_seen_at DESC LIMIT 50`).all();
   const androidCandidates=(rows.results||[]).map(row=>{
     let status={};try{status=JSON.parse(row.payload_json||"{}")}catch{}
     const name=safe(row.name,80)||"MEL Android";
     return {
       device_id:row.device_id,
       name,
       model:"android-companion",
       kind:"android",
       online:row.revoked_at==null&&now-Number(row.last_seen_at||0)<ANDROID_ONLINE_MS,
       last_seen_at:Number(row.last_seen_at||0),
       phase:safe(status.phase,40)||null,
       firmware:safe(row.app_version,80)||safe(status.app_version,80)||null,
       battery:Number.isFinite(Number(status.battery))?Number(status.battery):null,
       wifi_rssi:null,
       camera:status.camera??true,
       microphone:true,
       speaker:true,
       network:safe(status.network,40)||null,
       charging:status.charging===true,
       live_stream:false,
       dedupe_key:name.toLowerCase()
     };
   });
   const activeKeys=new Set(androidCandidates.filter(device=>device.online).map(device=>device.dedupe_key));
   const keptOfflineKeys=new Set();
   for(const candidate of androidCandidates){
     if(candidate.online){
       const {dedupe_key,...device}=candidate;
       devices.push(device);
       continue;
     }
     if(activeKeys.has(candidate.dedupe_key)||keptOfflineKeys.has(candidate.dedupe_key)) continue;
     keptOfflineKeys.add(candidate.dedupe_key);
     const {dedupe_key,...device}=candidate;
     devices.push(device);
   }
 }catch{}
 const miniDevices=devices.filter(device=>device.kind==="mini")
   .sort((a,b)=>(Number(b.online)-Number(a.online))||Number(b.last_seen_at||0)-Number(a.last_seen_at||0));
 const androidDevices=devices.filter(device=>device.kind==="android")
   .sort((a,b)=>(Number(b.online)-Number(a.online))||Number(b.last_seen_at||0)-Number(a.last_seen_at||0));
 const visibleDevices=[];
 if(miniDevices[0]) visibleDevices.push(miniDevices[0]);
 if(androidDevices[0]) visibleDevices.push(androidDevices[0]);
 return json({ok:true,devices:visibleDevices});
}
// Apply only the fields published by this heartbeat to the live SQLite row.
 // JSON null must remain null and nested diagnostic objects must be replaced,
 // not recursively merged. A heartbeat can never write the archive marker.
export function heartbeatMetadataUpdate(patch){
 const base="CASE WHEN json_valid(metadata) THEN CASE WHEN json_type(metadata)='object' THEN metadata ELSE '{}' END ELSE '{}' END";
 const entries=Object.entries(patch).filter(([key,value])=>value!==undefined);
 if(entries.length>45||entries.some(([key])=>!(/^[a-z_][a-z0-9_]*$/.test(key))||key==="association_archived_at"))
  throw new Error("COMPUTER_HEARTBEAT_PATCH_INVALID");
 const bindings=entries.flatMap(([key,value])=>["$."+key,JSON.stringify(value)]);
 return {sql:entries.length?"json_set("+base+","+entries.map(()=> "?,json(?)").join(",")+")":base,bindings};
}

async function heartbeat(request,env,a){
 const b=await request.json().catch(()=>({}));
 const row=await env.DB.prepare("SELECT metadata FROM computer_devices WHERE id=? LIMIT 1").bind(a.device.id).first();
 let metadata={};try{metadata=JSON.parse(row?.metadata||"{}")}catch{}
 const remoteAccessWasEnabled=metadata.remote_access_enabled===true;
 const now=Date.now();
 const engineBeat=typeof b.engine_version==="string"&&b.engine_version.trim().length>0;
 const heartbeatApps=engineBeat?normalizeHeartbeatApps(b.allowed_apps):null;
 const supervisorBeat=!engineBeat&&b.version!==undefined;
 const patch={};
 if(supervisorBeat&&b.version!==undefined)patch.version=b.version||null;
 if(engineBeat){
  patch.engine_version=b.engine_version.trim();
  patch.local_only_ollama_contract=b.local_only_ollama_contract==="v1"?"v1":null;
  patch.local_only_model_digest_contract=versionAtLeast(patch.engine_version,"1.5.44")&&patch.local_only_ollama_contract==="v1"&&b.local_only_model_digest_contract==="v1"?"v1":null;
 }
 if(engineBeat||b.remote_access_enabled===false){
  patch.local_control_grant=engineBeat&&b.remote_access_enabled===true&&
   ["active","legacy","inactive"].includes(b.local_control_grant)?b.local_control_grant:null;
 }
 // Only the authenticated engine publishes its currently consented local roots.
 if(engineBeat&&Array.isArray(b.allowed_paths))patch.allowed_paths=b.allowed_paths.filter(p=>typeof p==="string"&&/^[A-Za-z]:\\/.test(p)&&p.length<=4096&&!p.includes("\u0000")).slice(0,64);
 if(b.engine_refresh_status!==undefined)patch.engine_refresh_status=safe(b.engine_refresh_status,80)||null;
 if(b.engine_refresh_at!==undefined&&Number.isFinite(Number(b.engine_refresh_at)))patch.engine_refresh_at=Number(b.engine_refresh_at);
 if(b.engine_refresh_error!==undefined)patch.engine_refresh_error=safe(b.engine_refresh_error,180)||null;
 if(engineBeat){
   // Server receipt time only. A fast PC clock must not look like a future
   // heartbeat, and this callback must not refresh the supervisor's presence.
   patch.engine_heartbeat_at=now;
   patch.engine_direct_heartbeat_at=now;
   // Separate from the native supervisor heartbeat; never retain an old engine diagnosis.
   patch.command_queue_diag=["starting","supervision_failed","proposal_poll_failed","journal_read_failed","journal_delivery_failed","journal_cleanup_failed","claim_failed","halted","executing","processing_failed","completed","idle"].includes(b.command_queue_state)
    ?{state:b.command_queue_state,received_at:now}:null;
   const sessionId=Number(b.windows_session_id);
   patch.windows_session_id=Number.isSafeInteger(sessionId)&&sessionId>=0?sessionId:null;
   patch.windows_interactive=b.windows_interactive===true;
 }
 if(engineBeat||b.remote_access_enabled===false){
  patch.ui_event_history=null;
  if(engineBeat&&!a.device.halted&&b.remote_access_enabled===true&&patch.windows_interactive&&patch.windows_session_id>0&&
     typeof b.ui_event_epoch==="string"&&/^[a-f0-9]{32}$/.test(b.ui_event_epoch)&&
     Array.isArray(b.ui_events)&&b.ui_events.length<=16){
   const ui_events=b.ui_events
    .filter(event=>Number.isSafeInteger(event?.sequence)&&event.sequence>0&&["foreground","focus"].includes(event.kind))
    .map(({sequence,kind})=>({sequence,kind}));
   if(ui_events.length===b.ui_events.length&&ui_events.every((event,index)=>index===0||event.sequence===ui_events[index-1].sequence+1))
    patch.ui_event_history={ui_event_epoch:b.ui_event_epoch,ui_events,received_at:now};
  }
 }
 if(engineBeat||b.remote_access_enabled===false){
  patch.signed_consent_progress=null;
  const progress=b.signed_consent_progress;
  if(engineBeat&&!a.device.halted&&b.remote_access_enabled===true&&patch.windows_interactive&&patch.windows_session_id>0&&
     typeof progress?.request_id==="string"&&/^[a-f0-9]{32}$/.test(progress.request_id)&&
     ["dialog_requested","window_foreground","window_visible_background","window_not_visible"].includes(progress.display)&&
     ["prompt_no_valid_grant","prompt_grant_not_applicable"].includes(progress.consent_path)){
   patch.signed_consent_progress={request_id:progress.request_id,display:progress.display,consent_path:progress.consent_path,
    consent_reason:["single_use_action","grant_missing_or_invalid","action_or_target_outside_grant","target_or_configuration_unreadable"].includes(progress.consent_reason)?progress.consent_reason:null,reported_at:now};
  }
 }
 if(supervisorBeat)patch.supervisor_heartbeat_at=now;
 const diag=b.heartbeat_diag;
 if(diag&&typeof diag==="object"){
  const rawCode=typeof diag.last_error_code==="string"?diag.last_error_code.replace(/[^A-Za-z0-9_]/g,"").toUpperCase().slice(0,80):"";
  const code=rawCode||null;
  const httpMs=Number(diag.http_ms);
  const failures=Number(diag.consecutive_failures);
  patch.heartbeat_diag={
   source:engineBeat?"powershell":"windows",
   ...(engineBeat&&["ack_mismatch","http_rejected","transport_or_local_failure"].includes(diag.receipt_failure)
    ?{receipt_failure:diag.receipt_failure}:{}),
   ...(engineBeat&&diag.receipt_delivery==="retry_pending"&&diag.receipt_failure==="http_rejected"&&Number.isInteger(diag.receipt_http_status)&&diag.receipt_http_status>=400&&diag.receipt_http_status<=599
    ?{receipt_http_status:diag.receipt_http_status}:{}),
   ...(engineBeat&&["acknowledged","retry_pending","expired_or_device_changed","quarantined"].includes(diag.receipt_delivery)
    ?{receipt_delivery:diag.receipt_delivery}:{}),
   ...(engineBeat&&["connected","http_fallback"].includes(diag.wake_state)?{wake_state:diag.wake_state}:{}),
   ...(engineBeat&&["socket_closed","connect_timeout","transport_failure","wake_dns_failure","wake_tls_failure","wake_http_rejected","wake_network_failure","wake_protocol_error","wake_receive_failure","wake_connect_failure"].includes(diag.wake_failure)?{wake_failure:diag.wake_failure}:{}),
   received_at:now,
   last_error_code:code,
   http_ms:Number.isFinite(httpMs)&&httpMs>=0&&httpMs<=60000?Math.round(httpMs):null,
   engine_process_running:diag.engine_process_running===true,
   consecutive_failures:Number.isSafeInteger(failures)&&failures>=0&&failures<=1000?failures:null
  };
 }
 if(b.hostname!==undefined)patch.hostname=b.hostname||null;
 if(b.user!==undefined)patch.user=b.user||null;
 // Reflect the local Companion toggle on every authenticated heartbeat.
 // Never elevate permission from a non-boolean or absent value.
 if(typeof b.remote_access_enabled==="boolean")patch.remote_access_enabled=b.remote_access_enabled;
 // Invalidate every outstanding proposal when local consent is withdrawn.
 // Before a later re-enable, clear again so a failed/late revoke cannot revive
 // a proposal issued under the previous consent epoch.
 if(b.remote_access_enabled===true&&!remoteAccessWasEnabled){
  if(!await revokeOpenCompanionProposals(env,a.device.id))
   return json({ok:false,code:"COMPANION_PROPOSAL_REVOKE_FAILED"},503);
 }
 // Local MEL development executor supervised by the Companion (owner opt-in).
 // GPT6 2026-10-21: status-only heartbeat metadata, no change in permissions.
 if(engineBeat){
  const devExecutor=String(b?.dev_executor?.status||"");
  const executorBeat=Number(b?.dev_executor?.heartbeat_at);
  const confirmed=Number.isSafeInteger(executorBeat)&&executorBeat>0&&executorBeat<=now&&now-executorBeat<60000;
  patch.dev_executor_status=/^[A-Z_]{1,40}$/.test(devExecutor)?(devExecutor==='RUNNING'&&!confirmed?'UNAVAILABLE':devExecutor):null;
  patch.dev_executor_heartbeat_at=confirmed?executorBeat:null;
 }
 // Separate, locally controlled opt-in for optional MEL compute acceleration.
 // Remote PC access permission does not imply permission to use CPU/GPU.
 // Fail closed on every heartbeat: legacy clients and malformed values cannot
 // preserve a previous opt-in after the local control disappears.
 patch.local_compute_enabled=b.local_compute_enabled===true;
 patch.local_compute_gpu_enabled=patch.local_compute_enabled&&b.local_compute_gpu_enabled===true;
 if(["light","balanced","performance"].includes(b.local_compute_profile))
   patch.local_compute_profile=b.local_compute_profile;
 const telemetry=b.local_compute_telemetry;
 if(patch.local_compute_enabled && telemetry && typeof telemetry==="object" &&
    Number.isFinite(telemetry.cpu_percent)&&telemetry.cpu_percent>=0&&telemetry.cpu_percent<=100 &&
    Number.isFinite(telemetry.free_ram_mb)&&telemetry.free_ram_mb>=0 &&
    Number.isSafeInteger(telemetry.active_jobs)&&telemetry.active_jobs>=0 &&
    typeof telemetry.on_battery==="boolean"&&typeof telemetry.user_busy==="boolean"&&
    typeof telemetry.gpu_available==="boolean"){
   patch.local_compute_telemetry={
     observed_at:now,cpu_percent:telemetry.cpu_percent,free_ram_mb:telemetry.free_ram_mb,
     on_battery:telemetry.on_battery,user_busy:telemetry.user_busy,
     gpu_available:telemetry.gpu_available,active_jobs:telemetry.active_jobs
   };
 }else if(shouldInvalidateOptionalComputeTelemetryOnHeartbeat({
   enabled:patch.local_compute_enabled,body:b
 })){
   // Native heartbeat with a missing/invalid sample invalidates it. The
   // separate PowerShell engine heartbeat carries no CPU sample and MUST NOT
   // erase a still-fresh native reading; admission still expires after 10 s.
   patch.local_compute_telemetry=null;
 }
 if(b.screen&&typeof b.screen==="object")patch.screen=b.screen;
 if(b.active_window!==undefined)patch.active_window=b.active_window||null;
 metadata={...metadata,...patch};
 const update=heartbeatMetadataUpdate(patch);
 if(supervisorBeat){
  await env.DB.prepare(`UPDATE computer_devices SET last_seen_at=?,metadata=${update.sql} WHERE id=?`)
   .bind(now,...update.bindings,a.device.id).run();
 }else if(engineBeat&&heartbeatApps!==null){
  // The authenticated Engine is the source of the owner's current application
  // allowlist. PowerShell is accepted only when explicitly present in this
  // complete local snapshot; it is never part of DEFAULT_APPS.
  await env.DB.prepare(`UPDATE computer_devices SET allowed_apps=?,metadata=${update.sql} WHERE id=?`)
   .bind(JSON.stringify(heartbeatApps),...update.bindings,a.device.id).run();
 }else{
  await env.DB.prepare(`UPDATE computer_devices SET metadata=${update.sql} WHERE id=?`)
   .bind(...update.bindings,a.device.id).run();
 }
 if(b.remote_access_enabled===false){
  if(!await revokeOpenCompanionProposals(env,a.device.id))
   return json({ok:false,code:"COMPANION_PROPOSAL_REVOKE_FAILED"},503);
 }
 const supervisorAt=Number(metadata.supervisor_heartbeat_at||0);
 const engineDirectAt=Number(metadata.engine_direct_heartbeat_at||0);
 const pcOnline=supervisorAt>0&&supervisorAt<=now&&now-supervisorAt<35000;
 const engineOnline=engineDirectAt>0&&engineDirectAt<=now&&now-engineDirectAt<35000;
 const remoteAllowed=metadata.remote_access_enabled===true;
 const computeAdmission=evaluateMeasuredOptionalCompute({
   enabled:metadata.local_compute_enabled===true,
   profile:metadata.local_compute_profile||"off",online:engineOnline,
   halted:a.device.halted===true,telemetry:metadata.local_compute_telemetry,now
 });
 const presence={
  pc_online:pcOnline,
  engine_online:engineOnline,
  remote_access_allowed:remoteAllowed,
  local_ai_ready:computeAdmission.allowed===true,
  reconnecting:pcOnline&&now-supervisorAt>20000,
  offline:!pcOnline
 };
 const engineVersion=safe(metadata.engine_version,80)||null;
 const engineUpdateRequired=!versionAtLeast(engineVersion,CURRENT_COMPANION_ENGINE_VERSION);
 const githubRelay=await readCompanionRelayPresence(env,now);
 return json({
   ok:true,
   server_time:now,
   github_relay:githubRelay,
   presence,
   engine_online:engineOnline,
   local_compute_enabled:metadata.local_compute_enabled===true,
   local_compute_gpu_enabled:metadata.local_compute_gpu_enabled===true,
   local_compute_admission:{allowed:computeAdmission.allowed,reason:computeAdmission.reason},
   engine_version:engineVersion,
   engine_last_seen_at:engineDirectAt||null,
   supervisor_last_seen_at:supervisorAt||null,
   required_engine_version:MIN_SOVEREIGN_AI_ENGINE_VERSION,
   engine_update_required:engineUpdateRequired,
   engine_refresh_status:safe(metadata.engine_refresh_status,80)||null,
   engine_refresh_at:Number(metadata.engine_refresh_at||0)||null,
   engine_refresh_error:safe(metadata.engine_refresh_error,180)||null
 })
}
async function controlState(request,env,a,url){
 // Device-authenticated, read only, and scoped to one command on this PC.
 // A new opt-in does not revive a command cancelled by a prior STOP.
 const id=safe(url.searchParams.get("command_id"));
 if(!id)return json({ok:false,code:"COMPUTER_CONTROL_COMMAND_REQUIRED"},400);
 const command=await env.DB.prepare("SELECT id,device_id,session_id,status,plan_json FROM computer_commands WHERE id=? AND device_id=? LIMIT 1")
  .bind(id,a.device.id).first();
 if(!command)return json({ok:true,permitted:false,code:"COMPUTER_CONTROL_COMMAND_NOT_RUNNING"});
 const plan=parse(command.plan_json,{});
 if(isMax2PinnedCommand(plan)){
  if(command.status!=="RUNNING")return json({ok:true,permitted:false,code:"COMPUTER_CONTROL_COMMAND_NOT_RUNNING"});
  try{
   const fence=await readMax2LocalCommandClaimFence({env,row:command,plan,mode:'running'});
   const live=fence.ok&&await env.DB.prepare("SELECT id FROM computer_commands WHERE id=? AND device_id=? AND status='RUNNING'"+fence.sql)
    .bind(id,a.device.id,...fence.bindings).first();
   if(!live)return json({ok:true,permitted:false,code:fence.code||"MAX2_LOCAL_COMMAND_AUTHORITY_REQUIRED"});
  }catch{return json({ok:true,permitted:false,code:"MAX2_LOCAL_COMMAND_AUTHORITY_REQUIRED"});}
 }
 if(requiresPowerShellPermission(plan)){
  const grant=await checkPowerShellGrant(env,a.device.id,plan);
  if(!grant.ok){
   if(command.status==="RUNNING"){
    try{await failComputerCommand(env,id,a.device.id,COMPUTER_COMMAND_STATUS.RUNNING,grant.code||"PERMISSION_GRANT_REVOKED");}
    catch{return json({ok:true,permitted:false,code:"PERMISSION_BROKER_UNAVAILABLE"});}
   }
   return json({ok:true,permitted:false,code:grant.code||"PERMISSION_GRANT_REVOKED"});
  }
 }
 const device=await env.DB.prepare("SELECT halted,metadata FROM computer_devices WHERE id=? LIMIT 1")
  .bind(a.device.id).first();
 const halted=!device||Number(device.halted)===1;
 const localEnabled=parse(device?.metadata,{})?.remote_access_enabled===true;
 const permitted=command.status==="RUNNING"&&!halted&&localEnabled;
 return json({ok:true,permitted,code:permitted?"AUTHORIZED":halted?"OWNER_HALT_ACTIVE":!localEnabled?"REMOTE_ACCESS_DISABLED_LOCALLY":"COMPUTER_CONTROL_COMMAND_NOT_RUNNING"});
}

async function claim(env,a){
 // Existing queued commands have no mission/lease binding; never deliver them in exclusive mode.
 if(env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true")return json({ok:false,code:"COMPANION_MISSION_ROUTE_NOT_READY"},503);
 if(a.device.halted)return json({ok:true,halted:true,command:null});
 const r=await env.DB.prepare("SELECT * FROM computer_commands WHERE device_id=? AND status=? ORDER BY created_at ASC LIMIT 1").bind(a.device.id,"PENDING").first();
 if(!r)return json({ok:true,halted:false,command:null});
 const plan=parse(r.plan_json,{});
 const needsPowerShell=requiresPowerShellPermission(plan);
 if(needsPowerShell){
  const grant=await checkPowerShellGrant(env,a.device.id,plan);
  if(!grant.ok){
   if(grant.unavailable)return json({ok:false,code:grant.code||"PERMISSION_BROKER_UNAVAILABLE"},503);
   const code=grant.code||"PERMISSION_GRANT_REVOKED";
   if(!await failComputerCommand(env,r.id,a.device.id,COMPUTER_COMMAND_STATUS.PENDING,code))
    return json({ok:false,code:"COMPUTER_CLAIM_REVALIDATION_RACE"},409);
   return json({ok:true,halted:false,command:null,blocked_command:{id:r.id,code}});
  }
 }
 if(await expireQueuedLocalModelCommand(env.DB, r, Date.now())) {
  return json({ok:true,halted:false,command:null,blocked_command:{id:r.id,code:"LOCAL_MODEL_REQUEST_EXPIRED"}});
 }
 // A queued GUI action must never be handed to a device after its owner has
 // disabled remote control, even if it was approved before the opt-out.
 // The Windows agent also checks the local switch before each real step.
 if(plan.schema==="mel.devices.computer-use.v1"&&a.device.metadata?.remote_access_enabled!==true){
  const rejected=await env.DB.prepare("UPDATE computer_commands SET status=?,finished_at=?,error_code=? WHERE id=? AND device_id=? AND status=?")
   .bind(COMPUTER_COMMAND_STATUS.FAILED,Date.now(),"REMOTE_ACCESS_DISABLED_LOCALLY",r.id,a.device.id,"PENDING").run();
  if(!rejected||rejected.success===false||Number(rejected.meta?.changes)!==1)
   return json({ok:false,code:"COMPUTER_CLAIM_REVALIDATION_RACE"},409);
  return json({ok:true,halted:false,command:null,blocked_command:{id:r.id,code:"REMOTE_ACCESS_DISABLED_LOCALLY"}});
 }
 const max2Claim=await readMax2LocalCommandClaimFence({env,row:r,plan});
 const computeVerdict=max2Claim.ok?evaluateQueuedOptionalComputeClaim({
   plan,device:a.device,now:Date.now()
 }):max2Claim;
 if(!computeVerdict.ok){
   const updated=await env.DB.prepare("UPDATE computer_commands SET status=?,finished_at=?,error_code=? WHERE id=? AND device_id=? AND status=?")
    .bind(COMPUTER_COMMAND_STATUS.FAILED,Date.now(),computeVerdict.code,r.id,a.device.id,"PENDING").run();
   if(!updated||updated.success===false||Number(updated.meta?.changes)!==1)
     return json({ok:false,code:"COMPUTER_CLAIM_REVALIDATION_RACE"},409);
   return json({ok:true,halted:false,command:null,blocked_command:{id:r.id,code:computeVerdict.code}});
 }
 if(plan.schema==="mel.companion.desktop-view-request/v1" || plan.action==="desktop.view.request"){
  // A previously queued request must not outlive a local opt-out reported
  // after the owner queued it but before the Windows agent claimed it.
  const verdict=a.device.metadata?.remote_access_enabled===true
   ?evaluateDesktopViewClaim({plan,device:a.device,now:Date.now()})
   :{ok:false,code:"REMOTE_ACCESS_DISABLED_LOCALLY"};
  if(!verdict.ok){
   await env.DB.prepare("UPDATE computer_commands SET status=?,finished_at=?,error_code=? WHERE id=? AND device_id=? AND status=?").bind(COMPUTER_COMMAND_STATUS.FAILED,Date.now(),verdict.code,r.id,a.device.id,"PENDING").run();
   return json({ok:true,halted:false,command:null,blocked_command:{id:r.id,code:verdict.code}});
  }
 }
 // The authenticated device snapshot is not a lock: owner STOP may race
 // between the initial SELECT and the final claim.
 const grantFence=needsPowerShell?POWER_SHELL_GRANT_FENCE:"";
 const claimBindings=["RUNNING",Date.now(),r.id,a.device.id,"PENDING",a.device.id];
 if(needsPowerShell){
  claimBindings.push(plan.permission_grant_id,plan.permission_owner_id,a.device.id,a.device.id,Date.now());
 }
 const update=await env.DB.prepare("UPDATE computer_commands SET status=?,claimed_at=? WHERE id=? AND device_id=? AND status=? AND EXISTS (SELECT 1 FROM computer_devices WHERE id=? AND halted=0)"+grantFence+max2Claim.sql)
  .bind(...claimBindings,...max2Claim.bindings).run();
 if(!update || update.success===false || Number(update.meta?.changes)!==1){
  if(needsPowerShell){
   const latestGrant=await checkPowerShellGrant(env,a.device.id,plan);
   if(!latestGrant.ok&&!latestGrant.unavailable){
    const code=latestGrant.code||"PERMISSION_GRANT_REVOKED";
    if(await failComputerCommand(env,r.id,a.device.id,COMPUTER_COMMAND_STATUS.PENDING,code))
     return json({ok:true,halted:false,command:null,blocked_command:{id:r.id,code}});
   }
  }
  return json({ok:false,code:"COMPUTER_CLAIM_NOT_CONFIRMED"},409);
 }
 return json({ok:true,halted:false,command:{id:r.id,session_id:r.session_id,plan}});
}
// A timed-out, read-only observation is no longer useful. Acknowledge its
// disposal, not its execution, to unblock legacy durable receipt journals.
// Never discard receipts for input, file operations, PowerShell or screenshots.
export function mayDiscardExpiredObservationReceipt(row){
 if(row?.status!=="FAILED"||
    !["COMPUTER_AGENT_TIMEOUT","COMPUTER_COMMAND_CANCELLED"].includes(row.error_code)||
    row.result_json!==null||!Number.isSafeInteger(row.claimed_at)||row.claimed_at<=0||
    !Number.isSafeInteger(row.finished_at)||row.finished_at<row.claimed_at)return false;
 const plan=parse(row.plan_json,{});
 return plan?.schema==="mel.devices.computer-use.v1"&&Array.isArray(plan.steps)&&
  plan.steps.length===1&&plan.steps[0]?.action==="ui.snapshot"&&!plan.cleanup_on_completion;
}
// A claimed terminal row is immutable. Recovery only instructs a newer
// engine to archive its encrypted receipt; it does not accept its contents.
export function mayQuarantineTerminalReceipt(row){
 return !!row&&["SUCCEEDED","FAILED"].includes(row.status)&&
  Number.isSafeInteger(row.claimed_at)&&row.claimed_at>0&&
  Number.isSafeInteger(row.finished_at)&&row.finished_at>=row.claimed_at;
}
async function result(request,env,a){
 const b=await request.json().catch(()=>({}));
 const id=safe(b.command_id);
 if(!id)return json({ok:false,code:"COMPUTER_RESULT_ID_REQUIRED"},400);
 // A lost HTTP acknowledgment must not turn an already recorded execution into a failure.
 const saved=await env.DB.prepare("SELECT status,result_json,error_code,plan_json,claimed_at,finished_at FROM computer_commands WHERE id=? AND device_id=? LIMIT 1").bind(id,a.device.id).first();
 if(saved&&saved.status===(b.ok===true?COMPUTER_COMMAND_STATUS.SUCCEEDED:COMPUTER_COMMAND_STATUS.FAILED)&&
    saved.result_json===JSON.stringify(b.result??null)&&
    (saved.error_code||null)===(b.error_code?safe(b.error_code):null))
   return json({ok:true,already_recorded:true});
 // Only new engines explicitly supporting ciphertext quarantine get this
 // disposition. Older engines must retain their existing refusal behavior.
 if(b.receipt_recovery==="quarantine-v1"&&typeof b.ok==="boolean"&&mayQuarantineTerminalReceipt(saved))
  return json({ok:true,command_id:id,computer_id:a.device.id,disposition:"quarantine_terminal_receipt",executed:null,verified:false});
 // The device identity and command ID are already bound by the exact SELECT.
 // Leave the FAILED row, error code and terminal timestamp unchanged; neither
 // save the expired snapshot nor treat this acknowledgement as a success.
 if(typeof b.ok==="boolean"&&mayDiscardExpiredObservationReceipt(saved))
  return json({ok:true,command_id:id,disposition:"discarded_expired_observation",executed:null});
 let resultPermissionPlan=null;
 if(b.ok===true){
  const current=await env.DB.prepare("SELECT status,plan_json FROM computer_commands WHERE id=? AND device_id=? LIMIT 1").bind(id,a.device.id).first();
  if(!current||current.status!=="RUNNING")return json({ok:false,code:"COMPUTER_RESULT_NOT_RUNNING"},409);
  const plan=parse(current.plan_json,{});
  if(requiresPowerShellPermission(plan)){
   const grant=await checkPowerShellGrant(env,a.device.id,plan);
   if(!grant.ok){
    const code=grant.code||"PERMISSION_GRANT_REVOKED";
    try{
     if(!await failComputerCommand(env,id,a.device.id,COMPUTER_COMMAND_STATUS.RUNNING,code))
      return json({ok:false,code:"COMPUTER_RESULT_NOT_RUNNING"},409);
    }catch{return json({ok:false,code:"PERMISSION_BROKER_UNAVAILABLE"},503);}
    return json({ok:false,code},409);
   }
   resultPermissionPlan=plan;
  }
  // A late Ollama result is evidence of a finished local call, NOT a timely
  // MEL response. Mark it failed instead of creating a false SUCCEEDED proof.
  const aiResultVerdict=evaluateOptionalAiResultDeadline({plan,now:Date.now()});
  if(!aiResultVerdict.ok){
   const expired=await env.DB.prepare("UPDATE computer_commands SET status=?,finished_at=?,error_code=? WHERE id=? AND device_id=? AND status=?")
    .bind(COMPUTER_COMMAND_STATUS.FAILED,Date.now(),aiResultVerdict.code,id,a.device.id,"RUNNING").run();
   if(!expired||expired.success===false||Number(expired.meta?.changes)!==1)
    return json({ok:false,code:"COMPUTER_RESULT_NOT_RUNNING"},409);
   return json({ok:false,code:aiResultVerdict.code},409);
  }
  const aiProof=evaluateOptionalAiResultProof({plan,result:b.result});
  if(!aiProof.ok){
   const denied=await env.DB.prepare("UPDATE computer_commands SET status=?,finished_at=?,error_code=? WHERE id=? AND device_id=? AND status=?")
    .bind(COMPUTER_COMMAND_STATUS.FAILED,Date.now(),aiProof.code,id,a.device.id,"RUNNING").run();
   if(!denied||denied.success===false||Number(denied.meta?.changes)!==1)
    return json({ok:false,code:"COMPUTER_RESULT_NOT_RUNNING"},409);
   return json({ok:false,code:aiProof.code},409);
  }
  // Legacy computer.quick uses the computer-use screen.capture step, not the
  // dedicated desktop.view.request plan. Its success must be equally truthful.
  const steps=Array.isArray(plan.steps)?plan.steps:[];
  if(plan.schema==="mel.devices.computer-use.v1"&&steps.some(step=>step?.action==="screen.capture")){
   const outputs=b.result?.outputs;
   const key=`computer/screenshots/${a.device.id.replace(/[^A-Za-z0-9_.-]/g,"_")}/${id.replace(/[^A-Za-z0-9_.-]/g,"_")}.png`;
   const expectedUrl=`${new URL(request.url).origin}${COMPUTER_API_BASE}/screenshot?key=${encodeURIComponent(key)}`;
   if(!Array.isArray(outputs)||outputs.length!==steps.length||
      steps.some((step,i)=>step?.action==="screen.capture"&&(
        outputs[i]?.action!=="screen.capture"||
        outputs[i]?.screenshot_key!==key||
        outputs[i]?.view_url!==expectedUrl)))
    return json({ok:false,code:"SCREENSHOT_RESULT_PROOF_INVALID"},409);
   const device=await env.DB.prepare("SELECT halted,metadata FROM computer_devices WHERE id=? LIMIT 1").bind(a.device.id).first();
   if(!device||Number(device.halted)===1||parse(device.metadata,{})?.remote_access_enabled!==true)
    return json({ok:false,code:"SCREENSHOT_RESULT_AUTH_INVALID"},409);
   if(typeof env?.MEDIA_BUCKET?.head!=="function")
    return json({ok:false,code:"SCREENSHOT_RESULT_STORAGE_UNAVAILABLE"},503);
   let image;
   try{image=await env.MEDIA_BUCKET.head(key)}
   catch{return json({ok:false,code:"SCREENSHOT_RESULT_STORAGE_UNAVAILABLE"},503)}
   if(!image||Number(image.size)<=0)
    return json({ok:false,code:"SCREENSHOT_RESULT_IMAGE_MISSING"},409);
  }
  if(plan.schema==="mel.companion.desktop-view-request/v1"||plan.action==="desktop.view.request"){
   // A device may only mark a one-shot desktop view as succeeded if the image
   // actually reached R2 under the exact device/command key.
   const device=await env.DB.prepare("SELECT halted,metadata FROM computer_devices WHERE id=? LIMIT 1").bind(a.device.id).first();
   if(!device||Number(device.halted)===1||parse(device.metadata,{})?.remote_access_enabled!==true||plan.schema!=="mel.companion.desktop-view-request/v1"||
      plan.action!=="desktop.view.request"||plan.screen_capture_only!==true||
      plan.device_id!==a.device.id||!Number.isFinite(Number(plan.expires_at))||
      Number(plan.expires_at)<=Date.now())
    return json({ok:false,code:"SCREENSHOT_RESULT_AUTH_INVALID"},409);
   const key=`computer/screenshots/${a.device.id.replace(/[^A-Za-z0-9_.-]/g,"_")}/${id.replace(/[^A-Za-z0-9_.-]/g,"_")}.png`;
   const expectedUrl=`${new URL(request.url).origin}${COMPUTER_API_BASE}/screenshot?key=${encodeURIComponent(key)}`;
   const outputs=b.result?.outputs;
   if(!Array.isArray(outputs)||outputs.length!==1||b.result?.capture_count!==1||
      outputs[0]?.action!=="desktop.view.request"||outputs[0]?.screenshot_key!==key||
      outputs[0]?.view_url!==expectedUrl)
    return json({ok:false,code:"SCREENSHOT_RESULT_PROOF_INVALID"},409);
   if(typeof env?.MEDIA_BUCKET?.head!=="function")
    return json({ok:false,code:"SCREENSHOT_RESULT_STORAGE_UNAVAILABLE"},503);
   let image;
   try{image=await env.MEDIA_BUCKET.head(key)}catch{return json({ok:false,code:"SCREENSHOT_RESULT_STORAGE_UNAVAILABLE"},503)}
   if(!image||Number(image.size)<=0)
    return json({ok:false,code:"SCREENSHOT_RESULT_IMAGE_MISSING"},409);
  }
 }
 const finishedAt=Date.now();
 const resultBindings=[b.ok===true?COMPUTER_COMMAND_STATUS.SUCCEEDED:COMPUTER_COMMAND_STATUS.FAILED,finishedAt,JSON.stringify(b.result??null),b.error_code?safe(b.error_code):null,id,a.device.id,"RUNNING",a.device.id];
 if(resultPermissionPlan)
  resultBindings.push(resultPermissionPlan.permission_grant_id,resultPermissionPlan.permission_owner_id,a.device.id,a.device.id,finishedAt);
 const update=await env.DB.prepare("UPDATE computer_commands SET status=?,finished_at=?,result_json=?,error_code=? WHERE id=? AND device_id=? AND status=? AND EXISTS (SELECT 1 FROM computer_devices WHERE id=? AND halted=0)"+(resultPermissionPlan?POWER_SHELL_GRANT_FENCE:""))
  .bind(...resultBindings).run();
 if(!update||update.success===false||Number(update.meta?.changes)!==1){
  if(resultPermissionPlan){
   const latest=await checkPowerShellGrant(env,a.device.id,resultPermissionPlan);
   if(latest.unavailable)return json({ok:false,code:latest.code||"PERMISSION_BROKER_UNAVAILABLE"},503);
   if(!latest.ok){
    const code=latest.code||"PERMISSION_GRANT_REVOKED";
    try{
     if(await failComputerCommand(env,id,a.device.id,COMPUTER_COMMAND_STATUS.RUNNING,code))
      return json({ok:false,code},409);
    }catch{return json({ok:false,code:"PERMISSION_BROKER_UNAVAILABLE"},503);}
   }
  }
  return json({ok:false,code:"COMPUTER_RESULT_NOT_RUNNING"},409);
 }
 return json({ok:true});
}
// A device token never authorizes arbitrary screenshot uploads. The queued, running
// command itself must explicitly request the image. Local device opt-in is checked separately.
function screenshotPlanAuthorized(plan,deviceId,sessionId,now){
 if(!plan||typeof plan!=="object")return false;
 if(plan.schema==="mel.companion.desktop-view-request/v1"||plan.action==="desktop.view.request")
  return plan.schema==="mel.companion.desktop-view-request/v1"&&
   plan.action==="desktop.view.request"&&plan.screen_capture_only===true&&
   plan.requires_local_stop===true&&plan.device_id===deviceId&&
   plan.session_id===sessionId&&Number.isSafeInteger(plan.expires_at)&&
   plan.expires_at>now;
 return plan.schema==="mel.devices.computer-use.v1"&&Array.isArray(plan.steps)&&
  plan.steps.some(step=>step?.action==="screen.capture");
}
async function uploadShot(request,env,a,url){
 if(!env?.MEDIA_BUCKET)return json({ok:false,code:"MEDIA_BUCKET_UNAVAILABLE"},503);
 const id=safe(url.searchParams.get("command_id"));
 if(!id)return json({ok:false,code:"SCREENSHOT_COMMAND_REQUIRED"},400);
 const command=await env.DB.prepare("SELECT id,plan_json,session_id FROM computer_commands WHERE id=? AND device_id=? AND status=? LIMIT 1").bind(id,a.device.id,"RUNNING").first();
 if(!command)return json({ok:false,code:"SCREENSHOT_COMMAND_NOT_RUNNING"},409);
 const currentDevice=await env.DB.prepare("SELECT halted,metadata FROM computer_devices WHERE id=? LIMIT 1").bind(a.device.id).first();
 if(!currentDevice||Number(currentDevice.halted)===1)return json({ok:false,code:"SCREENSHOT_OWNER_HALT"},409);
 if(parse(currentDevice.metadata,{})?.remote_access_enabled!==true)
  return json({ok:false,code:"SCREENSHOT_LOCAL_ACCESS_REVOKED"},409);
 const plan=parse(command.plan_json,{});
 if(!screenshotPlanAuthorized(plan,a.device.id,command.session_id,Date.now())){
  const view=plan.schema==="mel.companion.desktop-view-request/v1"||plan.action==="desktop.view.request";
  return json({ok:false,code:view?"SCREENSHOT_VIEW_AUTH_EXPIRED_OR_INVALID":"SCREENSHOT_PLAN_NOT_AUTHORIZED"},409);
 }
 const bytes=new Uint8Array(await request.arrayBuffer());
 if(!bytes.byteLength||bytes.byteLength>5*1024*1024)return json({ok:false,code:"SCREENSHOT_SIZE_INVALID"},413);
 const signature=[137,80,78,71,13,10,26,10];
 if(bytes.length<signature.length||!signature.every((b,i)=>bytes[i]===b))
  return json({ok:false,code:"SCREENSHOT_PNG_INVALID"},415);
 // Revalidate after reading the body: HALT or completion may occur during the upload.
 const latest=await env.DB.prepare("SELECT c.status,c.plan_json,c.session_id,d.halted,d.metadata FROM computer_commands c JOIN computer_devices d ON d.id=c.device_id WHERE c.id=? AND c.device_id=? LIMIT 1").bind(id,a.device.id).first();
 if(!latest||Number(latest.halted)===1||parse(latest.metadata,{})?.remote_access_enabled!==true||latest.status!=="RUNNING")
  return json({ok:false,code:"SCREENSHOT_AUTH_REVOKED_DURING_UPLOAD"},409);
 const latestPlan=parse(latest.plan_json,{});
 if(!screenshotPlanAuthorized(latestPlan,a.device.id,latest.session_id,Date.now()))
  return json({ok:false,code:"SCREENSHOT_AUTH_REVOKED_DURING_UPLOAD"},409);
 const key=`computer/screenshots/${a.device.id.replace(/[^A-Za-z0-9_.-]/g,"_")}/${id.replace(/[^A-Za-z0-9_.-]/g,"_")}.png`;
 const imageSha256=await shaBytes(bytes);
 const retentionExpiresAt=Number.isSafeInteger(Number(latestPlan.expires_at))
  ? Number(latestPlan.expires_at) : Date.now()+24*60*60*1000;
 await env.MEDIA_BUCKET.put(key,bytes,{
  httpMetadata:{contentType:"image/png"},
  customMetadata:{
   owner:String(env.MELITURGOS_USER||"owner"),
   commandId:id,
   deviceId:a.device.id,
   sha256:imageSha256,
   expiresAt:new Date(retentionExpiresAt).toISOString(),
   captureScope:latestPlan.action==="desktop.view.request"?"VIEW_ONLY":"SCREEN_CAPTURE"
  }
 });
 return json({ok:true,key,sha256:imageSha256,expires_at:retentionExpiresAt,view_url:`${url.origin}${COMPUTER_API_BASE}/screenshot?key=${encodeURIComponent(key)}`});
}

const PROPOSAL_SCHEMA="vi.companion.signed-request.v1";

// Prefer a dedicated proposal secret. Deployments without one derive a
// cryptographically separate master from the already-required 32-byte MEL
// backup key using HKDF-SHA256 and a protocol-specific salt/info pair. The raw
// backup key is never used directly as an HMAC key or returned to a device.
async function proposalHmacMasterBytes(env){
 const dedicated=env.COMPANION_PROPOSAL_HMAC_SECRET;
 if(typeof dedicated==="string"&&dedicated.length>=32)
  return new TextEncoder().encode(dedicated);
 const encoded=env.MEL_BACKUP_ENCRYPTION_KEY_B64;
 if(typeof encoded!=="string"||encoded.length>256
    ||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))
  return null;
 let raw;
 try{
  const binary=atob(encoded);
  if(binary.length!==32)return null;
  raw=Uint8Array.from(binary,ch=>ch.charCodeAt(0));
 }catch{return null;}
 try{
  const material=await crypto.subtle.importKey("raw",raw,"HKDF",false,["deriveBits"]);
  const derived=await crypto.subtle.deriveBits({
   name:"HKDF",hash:"SHA-256",
   salt:new TextEncoder().encode("MEL-COMPANION-PROPOSAL-HMAC-SALT-V1"),
   info:new TextEncoder().encode("MEL-COMPANION-PROPOSAL-HMAC-MASTER-V1")
  },material,256);
  return new Uint8Array(derived);
 }catch{return null;}
}

async function signedProposalDeviceKey(request,env,a){
 // Independently keyed per device. Never expose the bearer or the master key.
 // Key provisioning alone does NOT authorize proposals or native input.
 if(a.device.halted)return json({ok:false,code:"OWNER_HALT_ACTIVE"},409);
 const bytes=await proposalDeviceKey(env,a.device.id);
 if(!bytes)return json({ok:false,code:"COMPANION_PROPOSAL_SIGNING_NOT_CONFIGURED"},503);
 const hex=[...bytes].map(x=>x.toString(16).padStart(2,"0")).join("");
 return json({ok:true,schema:"vi.companion.device-key.v1",computer_id:a.device.id,key:hex,key_scope:"single_device"});
}

async function proposalDeviceKey(env,computerId){
 const masterBytes=await proposalHmacMasterBytes(env);
 if(!masterBytes||masterBytes.length<32)return null;
 const row=await env.DB.prepare("SELECT token_hash FROM computer_devices WHERE id=? AND halted=0 LIMIT 1").bind(computerId).first();
 if(!row||!(/^[0-9a-f]{64}$/.test(row.token_hash||"")))return null;
 const encoder=new TextEncoder();
 const master=await crypto.subtle.importKey("raw",masterBytes,{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const digest=await crypto.subtle.sign("HMAC",master,encoder.encode("vi.companion.device-key.v1\n"+computerId+"\n"+row.token_hash));
 return new Uint8Array(digest);
}
async function proposalSign(env,computerId,body){
 const bytes=await proposalDeviceKey(env,computerId);
 if(!bytes)return null;
 const key=await crypto.subtle.importKey("raw",bytes,{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 // Python canonical_body sorts keys recursively; JSON serialization of nested
 // payloads must follow that contract too.
 const stable=value=>Array.isArray(value)?value.map(stable):value&&typeof value==="object"
  ?Object.fromEntries(Object.keys(value).sort().map(k=>[k,stable(value[k])])):value;
 const raw=new TextEncoder().encode(JSON.stringify(stable(body)));
 const sig=new Uint8Array(await crypto.subtle.sign("HMAC",key,raw));
 return [...sig].map(x=>x.toString(16).padStart(2,"0")).join("");
}
async function proposalTables(env){
 await env.DB.prepare("CREATE TABLE IF NOT EXISTS computer_signed_proposals (nonce TEXT PRIMARY KEY,device_id TEXT NOT NULL,action TEXT NOT NULL,payload_json TEXT NOT NULL,issued_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,status TEXT NOT NULL)").run();
}
async function revokeOpenCompanionProposals(env,computerId){
 await proposalTables(env);
 const result=await env.DB.prepare(
  "UPDATE computer_signed_proposals SET status=CASE WHEN status='AUTHORIZED_ONCE' THEN 'REVOKED_AFTER_AUTHORIZATION' ELSE 'REVOKED' END WHERE device_id=? AND status IN ('PENDING','CLAIMED','AUTHORIZED_ONCE')"
 ).bind(computerId).run();
 return !!result&&result.success!==false;
}
async function ownerSubmitProposal(request,env){
 const auth=requireAuth(request,env);if(!auth.ok)return auth.response;
 if(env.COMPANION_SIGNED_PROPOSALS_ENABLED!=="true")return json({ok:false,code:"COMPANION_PROPOSALS_DISABLED"},503);
 await tables(env);await proposalTables(env);
 const b=await request.json().catch(()=>null);
 return submitSignedProposalBody(env,b,"pending_native_confirmation");
}
function proposalWakeStub(env,id){
 const namespace=env.COMPANION_PROPOSAL_WAKE;
 return namespace?.get(namespace.idFromName(id));
}

async function signalCompanionWorkReady(env,id){
 if(!env.COMPANION_PROPOSAL_WAKE)return;
 const timeout=AbortSignal.timeout(200);
 try {
  const response=await proposalWakeStub(env,id).fetch("https://companion-wake.internal/notify",{method:"POST",signal:timeout});
  if(!response.ok)console.warn("COMPANION_WAKE_NOTIFY_REJECTED");
 } catch {
  // The queued work is already durable and remains available through HTTP.
  console.warn("COMPANION_WAKE_NOTIFY_FAILED");
 }
}

async function submitSignedProposalBody(env,b,acceptedStatus="QUEUED",persistProposal){
 // Mission enforcement cannot fall back to owner-only legacy proposals.
 // Until the trusted mission route is wired, enabling this flag denies writes.
 if(env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true")return json({ok:false,code:"COMPANION_MISSION_ROUTE_NOT_READY"},503);
 if(env.COMPANION_SIGNED_PROPOSALS_ENABLED!=="true")return json({ok:false,code:"COMPANION_PROPOSALS_DISABLED"},503);
 await tables(env);await proposalTables(env);
 if(!b||typeof b!=="object"||Array.isArray(b))return json({ok:false,code:"INVALID_PROPOSAL"},400);
 const id=b.computer_id,action=b.action,payload=b.payload;
 if(typeof id!=="string"||id.length<1||id.length>128||/[^\x21-\x7e]/.test(id)
    ||typeof action!=="string"||!["windows.app.open","windows.window.activate","windows.window.close","windows.window.move","windows.window.resize","windows.input.click","windows.taskbar.click","windows.input.double_click","windows.input.right_click","windows.input.middle_click","windows.input.scroll","windows.input.horizontal_scroll","windows.input.drag","windows.input.key","windows.input.type"].includes(action)
    ||!payload||typeof payload!=="object"||Array.isArray(payload))return json({ok:false,code:"INVALID_PROPOSAL"},400);
 if(action==="windows.app.open"&&(Object.keys(payload).some(k=>k!=="app")||!validCompanionAppName(payload.app)))
  return json({ok:false,code:"INVALID_APP"},400);
 if(["windows.input.click","windows.taskbar.click","windows.input.double_click","windows.input.right_click","windows.input.middle_click","windows.input.scroll","windows.input.horizontal_scroll"].includes(action)){
  const isScroll=["windows.input.scroll","windows.input.horizontal_scroll"].includes(action);
  const fields=isScroll?["x","y","notches"]:["x","y"];
  if(Object.keys(payload).some(k=>!fields.includes(k))||!Number.isInteger(payload.x)||!Number.isInteger(payload.y)||Math.abs(payload.x)>16384||Math.abs(payload.y)>16384)
   return json({ok:false,code:"INVALID_CLICK_COORDINATES"},400);
  if(isScroll&&(!Number.isInteger(payload.notches)||payload.notches===0||Math.abs(payload.notches)>12))
   return json({ok:false,code:"INVALID_SCROLL_NOTCHES"},400);
 }
 if(action==="windows.input.drag"){
  const fields=["x","y","to_x","to_y"];
  if(Object.keys(payload).length!==fields.length ||
     !fields.every(key=>Number.isInteger(payload[key])&&Math.abs(payload[key])<=16384) ||
     (payload.x===payload.to_x&&payload.y===payload.to_y))
   return json({ok:false,code:"INVALID_DRAG_COORDINATES"},400);
 }
 if(action==="windows.input.key"&&(Object.keys(payload).some(k=>k!=="key")||typeof payload.key!=="string"||payload.key.length<1||payload.key.length>64))
  return json({ok:false,code:"INVALID_KEY"},400);
 if(action==="windows.input.type"&&(Object.keys(payload).some(k=>k!=="text")||typeof payload.text!=="string"||payload.text.length<1||payload.text.length>4000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(payload.text)))
  return json({ok:false,code:"INVALID_TYPED_TEXT"},400);
 const expected=b.expected_process;
 if(expected!==undefined&&(typeof expected!=="string"||!/^[A-Za-z0-9_.-]{1,64}$/.test(expected)))
  return json({ok:false,code:"INVALID_EXPECTED_PROCESS"},400);
 const isWindowAction=["windows.window.activate","windows.window.close","windows.window.move","windows.window.resize"].includes(action);
 const isGeometryAction=action==="windows.window.move"||action==="windows.window.resize";
 if(isWindowAction){
  const fields=action==="windows.window.move"?["x","y"]:action==="windows.window.resize"?["width","height"]:[];
  const minimum=action==="windows.window.resize"?64:-16384;
  if(expected===undefined||b.expected_window!==undefined||
     Object.keys(payload).length!==fields.length+1||typeof payload.window_handle!=="string"||
     !/^[1-9][0-9]{0,18}$/.test(payload.window_handle)||
     !fields.every(field=>Number.isInteger(payload[field])&&payload[field]>=minimum&&payload[field]<=16384))
   return json({ok:false,code:"INVALID_WINDOW_ACTIVATION_TARGET"},400);
 }
 const expectedWindow=b.expected_window;
 const isTaskbarClick=action==="windows.taskbar.click";
 const isAltTab=action==="windows.input.key"&&payload.key.toUpperCase()==="ALT+TAB";
 if((isTaskbarClick||isAltTab)&&(expectedWindow===undefined||expected===undefined))
  return json({ok:false,code:isTaskbarClick?"INVALID_TASKBAR_FOREGROUND_CONTEXT":"INVALID_EXPECTED_WINDOW"},400);
 if(expectedWindow!==undefined&&(action==="windows.app.open"||expected===undefined||
    typeof expectedWindow!=="string"||!/^[1-9][0-9]{0,18}$/.test(expectedWindow)))
  return json({ok:false,code:"INVALID_EXPECTED_WINDOW"},400);
 const expectedContext=b.expected_input_context;
 if(expectedContext!==undefined&&(action!=="windows.input.type"||expectedWindow===undefined||!/^firefox(?:\.exe)?$/i.test(expected||"")||typeof expectedContext!=="string"||!/^[a-f0-9]{64}$/.test(expectedContext)))
  return json({ok:false,code:"INVALID_EXPECTED_INPUT_CONTEXT"},400);
 const encoded=JSON.stringify({...payload,
   ...(expected===undefined?{}:{expected_process:expected}),
   ...(expectedWindow===undefined?{}:{expected_window:expectedWindow}),
   ...(expectedContext===undefined?{}:{expected_input_context:expectedContext})});
 if(new TextEncoder().encode(encoded).byteLength>20000)return json({ok:false,code:"PROPOSAL_TOO_LARGE"},413);
 const row=await env.DB.prepare("SELECT * FROM computer_devices WHERE id=? LIMIT 1").bind(id).first();
 const device=normalizeDevice(row);
 if(!device||device.halted||device.metadata?.remote_access_enabled!==true||!hasFreshComputerDeviceHeartbeat(device))
  return json({ok:false,code:"COMPANION_DEVICE_NOT_READY"},409);
 if(!hasInteractiveWindowsSession(device))
  return json({ok:false,code:"COMPANION_INTERACTIVE_SESSION_UNVERIFIED"},409);
 if(expectedWindow!==undefined||isWindowAction){
  const engineSeen=Number(device.metadata?.engine_direct_heartbeat_at);
  const now=Date.now();
  if(!versionAtLeast(device.metadata?.engine_version,expectedContext!==undefined?"1.5.36":isGeometryAction?"1.5.27":isAltTab?"1.5.26":isTaskbarClick?"1.5.25":"1.5.22")||
     !Number.isSafeInteger(engineSeen)||engineSeen<=0||engineSeen>now||now-engineSeen>=35_000)
   return json({ok:false,code:"COMPANION_EXPECTED_WINDOW_UNSUPPORTED"},409);
 }
 if(!await proposalDeviceKey(env,id))return json({ok:false,code:"COMPANION_PROPOSAL_SIGNING_NOT_CONFIGURED"},503);
 const nonce=crypto.randomUUID().replace(/-/g,""),issued=Math.floor(Date.now()/1000);
 const fields=[nonce,id,action,encoded,issued,issued+120,"PENDING"];
 if(persistProposal){
  if(!await persistProposal(fields))return json({ok:false,code:"COMPANION_IDEMPOTENCY_CONFLICT"},409);
 }else{
  await env.DB.prepare("INSERT INTO computer_signed_proposals(nonce,device_id,action,payload_json,issued_at,expires_at,status) VALUES(?,?,?,?,?,?,?)")
   .bind(...fields).run();
 }
 await signalCompanionWorkReady(env,id);
 return json({ok:true,request_id:nonce,status:acceptedStatus});
}
// Call only after the MCP gateway has verified owner identity and
// companion:control. This function does not authenticate external requests.
export async function proposeSignedCompanionActionForVerifiedOwner(env,proposal,persistProposal){
 const response=await submitSignedProposalBody(env,proposal,"QUEUED",persistProposal);
 const body=await response.json();
 if(!response.ok){
  const code=typeof body?.code==="string"&&/^[A-Z0-9_]{1,100}$/.test(body.code)?body.code:"SIGNED_PROPOSAL_REJECTED";
  throw Object.assign(new Error(code),{code});
 }
 if(body?.ok!==true||body.status!=="QUEUED")throw new Error("SIGNED_PROPOSAL_REJECTED");
 return {request_id:body.request_id,status:body.status};
}
async function deviceNextProposal(env,a,waitMs=0,signal,supportsWindowBinding=false,supportsInputContext=false){
 if(env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true")return new Response(null,{status:204,headers:{"cache-control":"no-store"}});
 if(env.COMPANION_SIGNED_PROPOSALS_ENABLED!=="true"||a.device.halted||a.device.metadata?.remote_access_enabled!==true||!hasFreshComputerDeviceHeartbeat(a.device)||!hasInteractiveWindowsSession(a.device))
  return new Response(null,{status:204,headers:{"cache-control":"no-store"}});
 await proposalTables(env);
 const deadline=Date.now()+waitMs;
 let row,nowMs,now;
 do {
  if(signal?.aborted)return new Response(null,{status:204,headers:{"cache-control":"no-store"}});
  nowMs=Date.now();now=Math.floor(nowMs/1000);
  row=await env.DB.prepare(`SELECT next.* FROM computer_signed_proposals AS next
   WHERE next.device_id=? AND next.status='PENDING' AND next.expires_at>?
   AND NOT EXISTS (SELECT 1 FROM computer_signed_proposals AS active
    WHERE active.device_id=next.device_id AND active.status IN ('CLAIMED','AUTHORIZED_ONCE') AND active.expires_at>?)
   ORDER BY next.expires_at ASC, next.nonce ASC LIMIT 1`).bind(a.device.id,now,now).first();
  if(row)break;
  const remaining=deadline-Date.now();
  if(remaining<=0)return new Response(null,{status:204,headers:{"cache-control":"no-store"}});
  await new Promise(resolve=>setTimeout(resolve,Math.min(300,remaining)));
 }while(true);
 if(signal?.aborted)return new Response(null,{status:204,headers:{"cache-control":"no-store"}});
 const payload=parse(row.payload_json,{});
 // Older motors could ignore expected_window on otherwise supported actions.
 if(!supportsWindowBinding&&(["windows.window.activate","windows.window.close","windows.window.move","windows.window.resize"].includes(row.action)||payload.expected_window!==undefined))
  return new Response(null,{status:204,headers:{"cache-control":"no-store"}});
 if(payload.expected_input_context!==undefined&&(!supportsInputContext||!versionAtLeast(a.device.metadata?.engine_version,"1.5.36")))
  return new Response(null,{status:204,headers:{"cache-control":"no-store"}});
 // Sign first so a signing failure leaves the proposal eligible for claim.
 const body={schema:PROPOSAL_SCHEMA,computer_id:a.device.id,nonce:row.nonce,issued_at:row.issued_at,action:row.action,payload};
 const signature=await proposalSign(env,a.device.id,body);
 if(!signature)return json({ok:false,code:"COMPANION_SIGNING_UNAVAILABLE"},503);
 if(signal?.aborted)return new Response(null,{status:204,headers:{"cache-control":"no-store"}});
 nowMs=Date.now();now=Math.floor(nowMs/1000);
 const changed=await env.DB.prepare("UPDATE computer_signed_proposals SET status='CLAIMED' WHERE nonce=? AND device_id=? AND status='PENDING' AND expires_at>? AND EXISTS (SELECT 1 FROM computer_devices WHERE id=? AND halted=0 AND json_extract(metadata,'$.remote_access_enabled')=1 AND json_extract(metadata,'$.windows_session_id')>0 AND json_extract(metadata,'$.windows_interactive')=1 AND last_seen_at>? AND last_seen_at<=?) AND NOT EXISTS (SELECT 1 FROM computer_signed_proposals AS active WHERE active.device_id=? AND active.status IN ('CLAIMED','AUTHORIZED_ONCE') AND active.expires_at>?)").bind(row.nonce,a.device.id,now,a.device.id,nowMs-35_000,nowMs,a.device.id,now).run();
 if(Number(changed?.meta?.changes)!==1)return new Response(null,{status:204,headers:{"cache-control":"no-store"}});
 if(signal?.aborted){
  // This handler has never returned the signed proposal. Release only its claim.
  await env.DB.prepare("UPDATE computer_signed_proposals SET status='PENDING' WHERE nonce=? AND device_id=? AND status='CLAIMED'")
   .bind(row.nonce,a.device.id).run();
  return new Response(null,{status:204,headers:{"cache-control":"no-store"}});
 }
 return json({...body,signature});
}
async function deviceProposalReceipt(request,env,a){
 if(env.COMPANION_SIGNED_PROPOSALS_ENABLED!=="true"||a.device.halted||a.device.metadata?.remote_access_enabled!==true||!hasFreshComputerDeviceHeartbeat(a.device)||!hasInteractiveWindowsSession(a.device))
  return json({ok:false,code:"OWNER_HALT_OR_DISABLED"},409);
 const b=await request.json().catch(()=>null);
 const hasVerification=b&&Object.hasOwn(b,"local_verification");
 const hasReason=b&&Object.hasOwn(b,"reason");
 const fields=["computer_id","executed","execution_verified","issued_at",...(hasVerification?["local_verification"]:[]),...(hasReason?["reason"]:[]),"request_id","schema","signature","status"];
 if(!b||typeof b!=="object"||Array.isArray(b)||Object.keys(b).sort().join(",")!==fields.join(",")
  ||b.schema!=="vi.companion.receipt.v1"||b.computer_id!==a.device.id
  ||typeof b.request_id!=="string"||!/^[0-9a-f]{32}$/.test(b.request_id)
  ||typeof b.signature!=="string"||!/^[0-9a-f]{64}$/.test(b.signature)
  ||!["queued","owner_declined","blocked","failed","completed","unverified"].includes(b.status)
  ||typeof b.issued_at!=="number"||!Number.isSafeInteger(b.issued_at)
  ||typeof b.executed!=="boolean"||typeof b.execution_verified!=="boolean"
  ||(hasReason&&(!["blocked","failed"].includes(b.status)||typeof b.reason!=="string"||!isCompanionReceiptReason(b.reason)))
  ||(hasVerification&&(b.status!=="completed"||!["matched","unconfirmed"].includes(b.local_verification)))
  ||b.executed!==(b.status==="completed")||b.execution_verified!==(b.status==="completed"))
  return json({ok:false,code:"INVALID_COMPANION_RECEIPT"},400);
 const nowMs=Date.now(),now=Math.floor(nowMs/1000);
 if(b.issued_at>now||now-b.issued_at>=300)return json({ok:false,code:"COMPANION_RECEIPT_EXPIRED"},409);
 const key=await proposalDeviceKey(env,a.device.id);
 if(!key)return json({ok:false,code:"COMPANION_RECEIPT_KEY_UNAVAILABLE"},503);
 const canonical={computer_id:b.computer_id,executed:b.executed,execution_verified:b.execution_verified,issued_at:b.issued_at,...(hasVerification?{local_verification:b.local_verification}:{}),...(hasReason?{reason:b.reason}:{}),request_id:b.request_id,schema:b.schema,status:b.status};
 const cryptoKey=await crypto.subtle.importKey("raw",key,{name:"HMAC",hash:"SHA-256"},false,["verify"]);
 const signature=new Uint8Array(b.signature.match(/../g).map(h=>parseInt(h,16)));
 const valid=await crypto.subtle.verify("HMAC",cryptoKey,signature,new TextEncoder().encode(JSON.stringify(canonical)));
 if(!valid)return json({ok:false,code:"COMPANION_RECEIPT_BAD_SIGNATURE"},403);
 await proposalTables(env);
 if(b.status==="queued"){
  const row=await env.DB.prepare("SELECT status FROM computer_signed_proposals WHERE nonce=? AND device_id=? LIMIT 1").bind(b.request_id,a.device.id).first();
  if(row?.status!=="CLAIMED"&&row?.status!=="AUTHORIZED_ONCE")
   return json({ok:false,code:"COMPANION_RECEIPT_REJECTED_OR_REPLAYED"},409);
  return json({status:"acknowledged",request_id:b.request_id,executed:false},202);
 }
 // Native attestation remains a device claim, not independent visual proof.
 // An execution report requires the one-use post-confirmation authorization.
 // Declines and blocks may be reported before authorization; they never attest input.
 const prior=b.status==="completed"||b.status==="unverified"||b.status==="failed"
  ?["AUTHORIZED_ONCE"]:["CLAIMED","AUTHORIZED_ONCE"];
 const reportedStatus="REPORTED_"+b.status.toUpperCase()+(hasVerification?(b.local_verification==="matched"?"_WINDOW_MATCHED":"_WINDOW_UNCONFIRMED"):"")+(hasReason?":"+b.reason:"");
 const placeholders=prior.map(()=>"?").join(",");
 const changed=await env.DB.prepare("UPDATE computer_signed_proposals SET status=? WHERE nonce=? AND device_id=? AND status IN ("+placeholders+") AND EXISTS (SELECT 1 FROM computer_devices WHERE id=? AND halted=0 AND json_extract(metadata,'$.windows_session_id')>0 AND json_extract(metadata,'$.windows_interactive')=1 AND json_extract(metadata,'$.remote_access_enabled')=1 AND last_seen_at>? AND last_seen_at<=?)")
  .bind(reportedStatus,b.request_id,a.device.id,...prior,a.device.id,nowMs-35_000,nowMs).run();
 if(Number(changed?.meta?.changes)!==1){
  const previous=await env.DB.prepare("SELECT status FROM computer_signed_proposals WHERE nonce=? AND device_id=? LIMIT 1").bind(b.request_id,a.device.id).first();
  if(previous?.status!==reportedStatus)return json({ok:false,code:"COMPANION_RECEIPT_REJECTED_OR_REPLAYED"},409);
 }
 return json({status:"acknowledged",request_id:b.request_id,executed:b.executed},202);
}
async function deviceProposalState(env,a,url){
 if(env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true")return json({ok:true,permitted:false,code:"COMPANION_MISSION_ROUTE_NOT_READY"});
 if(env.COMPANION_SIGNED_PROPOSALS_ENABLED!=="true"||a.device.halted||a.device.metadata?.remote_access_enabled!==true||!hasFreshComputerDeviceHeartbeat(a.device)||!hasInteractiveWindowsSession(a.device))
  return json({ok:true,permitted:false,code:"OWNER_HALT_OR_DISABLED"});
 const id=url.searchParams.get("request_id");
 if(!/^[0-9a-f]{32}$/.test(id||""))return json({ok:true,permitted:false,code:"INVALID_REQUEST_ID"});
 await proposalTables(env);
 const row=await env.DB.prepare("SELECT status,expires_at FROM computer_signed_proposals WHERE nonce=? AND device_id=? LIMIT 1").bind(id,a.device.id).first();
 const current=await env.DB.prepare("SELECT halted,metadata,last_seen_at FROM computer_devices WHERE id=? LIMIT 1").bind(a.device.id).first();
 const nowMs=Date.now(),now=Math.floor(nowMs/1000);
 const settings=parse(current?.metadata,{});
 const eligible=Number(current?.halted)===0&&settings.remote_access_enabled===true&&
  hasInteractiveWindowsSession({metadata:settings})&&
  hasFreshComputerDeviceHeartbeat({last_seen_at:Number(current?.last_seen_at||0)},nowMs)&&
  row?.status==="CLAIMED"&&Number(row.expires_at)>now;
 if(row?.status==="AUTHORIZED_ONCE")return json({ok:true,permitted:false,code:"PROPOSAL_ALREADY_CONSUMED"});
 if(!eligible)return json({ok:true,permitted:false,code:"PROPOSAL_EXPIRED_OR_REVOKED"});
 // One successful pre-input authorization per proposal. Replays fail closed.
 const used=await env.DB.prepare("UPDATE computer_signed_proposals SET status='AUTHORIZED_ONCE' WHERE nonce=? AND device_id=? AND status='CLAIMED' AND expires_at>? AND EXISTS (SELECT 1 FROM computer_devices WHERE id=? AND halted=0 AND json_extract(metadata,'$.remote_access_enabled')=1 AND json_extract(metadata,'$.windows_session_id')>0 AND json_extract(metadata,'$.windows_interactive')=1 AND last_seen_at>? AND last_seen_at<=MAX(?,COALESCE(CAST(unixepoch('subsec')*1000 AS INTEGER),0)))")
  .bind(id,a.device.id,now,a.device.id,nowMs-35_000,nowMs).run();
 if(Number(used?.meta?.changes)===1)return json({ok:true,permitted:true,code:"AUTHORIZED"});
 const latest=await env.DB.prepare("SELECT status FROM computer_signed_proposals WHERE nonce=? AND device_id=? LIMIT 1")
  .bind(id,a.device.id).first();
 return json({ok:true,permitted:false,code:latest?.status==="AUTHORIZED_ONCE"?"PROPOSAL_ALREADY_CONSUMED":"PROPOSAL_EXPIRED_OR_REVOKED"});
}
export async function maybeHandleComputerApi(request,env){
 const url=new URL(request.url);if(!url.pathname.startsWith(COMPUTER_API_BASE+"/"))return null;
 if(url.pathname===COMPUTER_ROUTES.pairCode&&request.method==="POST")return createPairCode(request,env);
 if(url.pathname===COMPUTER_ROUTES.pair&&request.method==="POST")return pair(request,env);
 if(url.pathname===COMPUTER_ROUTES.proposalSubmit&&request.method==="POST")return ownerSubmitProposal(request,env);
 if(url.pathname===COMPUTER_ROUTES.revoke&&request.method==="POST")return ownerRevoke(request,env);
 if(url.pathname===COMPUTER_ROUTES.archiveDevice&&request.method==="POST")return ownerArchiveDevice(request,env);
 if(url.pathname===COMPUTER_ROUTES.status&&request.method==="GET")return ownerStatus(request,env,url);
 if(url.pathname==="/api/computer/v1/mission-inventory"&&request.method==="GET")return ownerMissionInventory(request,env,url);
 if(url.pathname===COMPUTER_ROUTES.commands&&request.method==="POST")return ownerCommand(request,env);
 if(url.pathname===COMPUTER_ROUTES.desktopViewRequest&&request.method==="POST")return ownerDesktopViewRequest(request,env);
 if(url.pathname===COMPUTER_ROUTES.halt&&request.method==="POST")return ownerHalt(request,env,true);
 if(url.pathname===COMPUTER_ROUTES.resume&&request.method==="POST")return ownerHalt(request,env,false);
 if(url.pathname===COMPUTER_ROUTES.power&&request.method==="POST")return ownerPower(request,env);
 if(url.pathname===COMPUTER_ROUTES.sovereigntyCommand&&request.method==="POST")return ownerSovereigntyCommand(request,env);
 if(url.pathname===COMPUTER_ROUTES.pcControl+"/idempotent"&&request.method==="GET")return ownerPowerShellRequestStatus(request,env,url);
 if(url.pathname===COMPUTER_ROUTES.pcControl+"/idempotent"&&request.method==="POST")return ownerPcControl(request,env,{requireIdempotency:true});
 if(url.pathname===COMPUTER_ROUTES.pcControl&&request.method==="POST")return ownerPcControl(request,env);
 if(url.pathname===COMPUTER_ROUTES.deviceFile&&request.method==="GET")return serveDeviceFileByTicket(request,env);
 if(url.pathname===COMPUTER_ROUTES.installer&&request.method==="GET")return asset(request,env,"MEL-Computer-Setup.ps1");
 if(url.pathname===COMPUTER_ROUTES.companion&&request.method==="GET")return asset(request,env,"MEL-Computer-Companion.ps1",{allowDevice:true});
 if(url.pathname===COMPUTER_ROUTES.screenshot&&request.method==="GET")return screenshotView(request,env,url);
 if(url.pathname===COMPUTER_ROUTES.sovereigntyArchive&&request.method==="GET")return sovereigntyCodeArchive(request,env,url);
 const a=await authDevice(request,env);if(!a.ok)return a.response;
 if(url.pathname===COMPUTER_API_BASE+"/heartbeat"&&request.method==="POST")return heartbeat(request,env,a);
 if(url.pathname===COMPUTER_ROUTES.companions&&request.method==="GET")return computerCompanions(env);
 if(url.pathname===COMPUTER_ROUTES.proposalKey&&request.method==="GET")return signedProposalDeviceKey(request,env,a);
 if(url.pathname===COMPUTER_API_BASE+"/proposals/wake"&&request.method==="GET"){
  if(!env.COMPANION_PROPOSAL_WAKE||env.COMPANION_SIGNED_PROPOSALS_ENABLED!=="true")
   return json({ok:false,code:"PROPOSAL_WAKE_UNAVAILABLE"},503);
  if(a.device.halted||a.device.metadata?.remote_access_enabled!==true)
   return json({ok:false,code:"COMPANION_DEVICE_NOT_READY"},409);
  if(request.headers.get("upgrade")?.toLowerCase()!=="websocket")
   return json({ok:false,code:"WEBSOCKET_REQUIRED"},426);
  return proposalWakeStub(env,a.device.id).fetch("https://companion-wake.internal/connect",{headers:{upgrade:"websocket"}});
 }
 if(url.pathname===COMPUTER_ROUTES.proposalNext&&request.method==="GET"){
  const rawWait=url.searchParams.get("wait_ms");
  if(rawWait!==null&&(!/^\d{1,4}$/.test(rawWait)||Number(rawWait)>1200))
   return json({ok:false,code:"INVALID_PROPOSAL_WAIT"},400);
  return deviceNextProposal(env,a,Number(rawWait||0),request.signal,url.searchParams.get("window_binding")==="1",url.searchParams.get("input_context_binding")==="1");
 }
 if(url.pathname===COMPUTER_ROUTES.proposalControlState&&request.method==="GET"){
  return deviceProposalState(env,a,url);
 }
 if(url.pathname===COMPUTER_ROUTES.proposalReceipt&&request.method==="POST"){
  return deviceProposalReceipt(request,env,a);
 }
 if(url.pathname===COMPUTER_ROUTES.proposalCapabilities&&request.method==="GET"){
  // Advertise only when the owner-controlled feature flag, signing key
  // material, device pairing and local remote-access consent are all present.
  // proposalDeviceKey uses a dedicated secret or a domain-separated HKDF key.
  const deviceKeyReady=await proposalDeviceKey(env,a.device.id);
  const enabled=env.COMPANION_SIGNED_PROPOSALS_ENABLED==="true"&&
   !!deviceKeyReady&&!a.device.halted&&
   a.device.metadata?.remote_access_enabled===true&&
   hasInteractiveWindowsSession(a.device)&&
   hasFreshComputerDeviceHeartbeat(a.device);
  return json({ok:true,schema:"vi.companion.proposal-capabilities.v1",
   computer_id:a.device.id,proposals_enabled:enabled,receipt_diagnostics:true,
   required_routes:["/api/computer/v1/proposals/key",
    "/api/computer/v1/proposals/next",
    "/api/computer/v1/proposals/control-state",
    "/api/computer/v1/proposals/receipt"],
   code:enabled?"COMPANION_SIGNED_PROPOSAL_PROTOCOL_READY":"COMPANION_SIGNED_PROPOSAL_PROTOCOL_NOT_DEPLOYED"});
 }
 if(url.pathname===COMPUTER_ROUTES.controlState&&request.method==="GET")return controlState(request,env,a,url);
 if(url.pathname===COMPUTER_ROUTES.triadActivity&&request.method==="GET"){
  if(a.device.halted)return json({ok:false,code:"TRIAD_COMPANION_HALTED"},409);
  return json(await readAndroidTriadActivityForCompanion(env));
 }
 if(url.pathname===COMPUTER_ROUTES.commands&&request.method==="GET")return claim(env,a);
 if(url.pathname===COMPUTER_API_BASE+"/result"&&request.method==="POST")return result(request,env,a);
 if(url.pathname===COMPUTER_ROUTES.screenshot&&request.method==="POST")return uploadShot(request,env,a,url);
 return json({ok:false,code:"COMPUTER_ROUTE_NOT_FOUND"},404);
}

export { signalCompanionWorkReady };
