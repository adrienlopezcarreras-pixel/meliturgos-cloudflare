import test from 'node:test';
import assert from 'node:assert/strict';
import {assessMissionProposalAdmission as assess} from '../src/devices/companion-mission-proposal-admission.js';
const nowMs=1800000000000;
const fixture=()=>({nowMs,device:{halted:0,remote_access_enabled:true,windows_interactive:true,windows_session_id:1,last_seen_at:nowMs-1000},missionId:'02',deviceId:'pc-1',leaseId:'lease-1',capabilityHash:'secret',lease:{lease_id:'lease-1',device_id:'pc-1',mission_id:'02',capability_hash:'secret',state:'ACTIVE',issued_at:nowMs-1000,heartbeat_at:nowMs-1000,expires_at:nowMs+30000},proposal:{nonce:'a'.repeat(32),device_id:'pc-1',status:'CLAIMED',issued_at:Math.floor(nowMs/1000)-1,expires_at:Math.floor(nowMs/1000)+30},binding:{proposal_nonce:'a'.repeat(32),lease_id:'lease-1',device_id:'pc-1',mission_id:'02',bound_at:nowMs-500}});
test('read-only admission recognizes existing proposal seconds and lease milliseconds',()=>{
 assert.equal(assess(fixture()).eligibleForTrustedAuthorization,true);
 for(const [key,value] of [['missionId','03'],['capabilityHash','wrong'],['nowMs',nowMs+30000]]){
  assert.equal(assess({...fixture(),[key]:value}).eligibleForTrustedAuthorization,false,key);
 }
 assert.equal(assess({...fixture(),proposal:{...fixture().proposal,status:'PENDING'}}).eligibleForTrustedAuthorization,false);
 assert.equal(assess({...fixture(),binding:{...fixture().binding,mission_id:'01'}}).eligibleForTrustedAuthorization,false);
 assert.equal(assess({...fixture(),proposal:{...fixture().proposal,expires_at:Math.floor(nowMs/1000)}}).eligibleForTrustedAuthorization,false);
 assert.equal(assess({...fixture(),nowMs:0}).eligibleForTrustedAuthorization,false);
 for(const device of [
  {...fixture().device,halted:1},
  {...fixture().device,remote_access_enabled:false},
  {...fixture().device,windows_interactive:false},
  {...fixture().device,windows_session_id:0},
  {...fixture().device,last_seen_at:nowMs-36000},
  {...fixture().device,last_seen_at:nowMs+1},
  undefined,
 ])assert.equal(assess({...fixture(),device}).eligibleForTrustedAuthorization,false);
 assert.equal(assess({...fixture(),lease:{...fixture().lease,heartbeat_at:nowMs-36000}}).eligibleForTrustedAuthorization,false);

 assert.ok(assess({...fixture(),lease:{...fixture().lease,heartbeat_at:nowMs-2000}}).reasons.includes('LEASE_TIME_INVALID'),'heartbeat cannot predate lease issuance');
 assert.ok(assess({...fixture(),lease:{...fixture().lease,expires_at:nowMs+3600001}}).reasons.includes('LEASE_TIME_INVALID'),'lease lifetime cannot exceed one hour');

});
