// VIA ONE — common action sensitivity policy. Développé par Adrien Lopez.
// Advisory requirements only. This module NEVER grants or executes an action.
// Trusted executor must derive descriptors from registered operations and actual
// target/effects, not from claims in AI output or a client request.
const LEVELS=['low','moderate','high','critical'];
const rank=x=>LEVELS.indexOf(x);
const max=(a,b)=>rank(a)>=rank(b)?a:b;
const table=Object.freeze({
 'app.inspect':'low','system.health':'low','update.check':'low',
 'app.open':'moderate','app.close_owned':'moderate','file.read':'moderate',
 'file.create':'moderate','file.edit':'moderate','browser.navigate':'moderate',
 'workflow.run_typed':'moderate','support.ticket.create':'moderate',
 'clipboard.read':'high','clipboard.write':'high','screen.capture':'high',
 'file.delete':'high','file.overwrite':'high','file.export':'high',
 'app.input':'high','browser.input':'high','browser.submit':'high',
 'communication.send':'high','publication.publish':'high','support.remote_view':'high',
 'process.start':'high','process.stop':'high','update.install':'high',
 'powershell.raw':'critical','shell.raw':'critical','script.execute':'critical',
 'windows.registry.write':'critical','windows.service.change':'critical',
 'windows.driver.install':'critical','windows.admin':'critical',
 'security.policy.change':'critical','credential.access':'critical',
 'permission.grant':'critical','payment.execute':'critical',
 'support.remote_control':'critical','file.bulk_delete':'critical',
 'software.install':'critical','software.uninstall':'critical'
});
const forbidden=new Set(['security.bypass','uac.bypass','credential.exfiltrate','audit.disable','permission.bypass','cross_account.access']);
const flags=['elevated','destructive','external_transfer','secret_access','system_scope','untrusted_code','other_app_state','bulk','target_uncertain'];
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
function denied(reason){return Object.freeze({state:'denied',reason,risk:'critical',execution_authorized:false});}
export function classifyAction(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||!Object.keys(input).every(k=>['action','device_id','resource_id','application_id','effects'].includes(k))||!id(input.action)||!id(input.device_id)||!id(input.resource_id)||!id(input.application_id))return denied('ACTION_DESCRIPTOR_INVALID');
 if(forbidden.has(input.action))return denied('PROHIBITED_ACTION');
 if(!Object.hasOwn(table,input.action))return denied('ACTION_NOT_REGISTERED');
 const e=input.effects;
 if(!e||typeof e!=='object'||Array.isArray(e)||Object.keys(e).length!==flags.length||!flags.every(k=>Object.hasOwn(e,k)&&typeof e[k]==='boolean'))return denied('EFFECTS_UNVERIFIED');
 if(e.target_uncertain)return denied('TARGET_UNVERIFIED');
 let risk=table[input.action];
 if(e.destructive||e.external_transfer||e.other_app_state||e.bulk)risk=max(risk,'high');
 if(e.elevated||e.secret_access||e.system_scope||e.untrusted_code||(e.destructive&&e.bulk))risk='critical';
 const requirements=['authenticated_principal','exact_device_and_resource','broker_grant','executor_recheck','audit','bounded_execution'];
 if(rank(risk)>=rank('moderate'))requirements.push('local_opt_in','target_scope');
 if(rank(risk)>=rank('high'))requirements.push('explicit_effect_preview','recovery_plan_or_irreversibility_notice','fresh_action_bound_approval');
 if(risk==='critical')requirements.push('fresh_strong_authentication','single_use_approval','no_unattended_execution','isolated_execution_where_supported');
 if(e.elevated||e.system_scope||input.action==='windows.admin')requirements.push('windows_native_elevation_if_required','local_user_presence');
 if(input.action==='support.remote_view'||input.action==='support.remote_control')requirements.push('separate_customer_consent','visible_session','customer_stop_control');
 return Object.freeze({state:'requirements_only',risk,action:input.action,requirements:Object.freeze(requirements),execution_authorized:false});
}
export function classifyWorkflow(actions){
 if(!Array.isArray(actions)||actions.length<1||actions.length>100)return denied('WORKFLOW_INVALID');
 const steps=actions.map(classifyAction);
 if(steps.some(x=>x.state==='denied')||steps.length!==Object.keys(steps).length)return denied('WORKFLOW_STEP_DENIED');
 const risk=steps.reduce((r,s)=>max(r,s.risk),'low');
 return Object.freeze({state:'requirements_only',risk,steps:Object.freeze(steps),requirements:Object.freeze([...new Set(steps.flatMap(s=>s.requirements))]),execution_authorized:false});
}
