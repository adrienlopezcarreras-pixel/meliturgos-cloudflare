import test from 'node:test';
import assert from 'node:assert/strict';
import {createViaWorkspaces,transitionViaWorkspace} from '../src/devices/via-reassignable-workspaces.js';
test('six slots, revision checks, conversation transfer and fail-closed completion',()=>{
 const initial=createViaWorkspaces();
 assert.equal(initial.length,6);
 const a=transitionViaWorkspace(initial,{slotId:'00',expectedRevision:0,action:'ASSIGN',missionId:'old',title:'Old mission',conversationRef:'chat-old'});
 assert.equal(a.ok,true);
 assert.equal(transitionViaWorkspace(a.workspaces,{slotId:'00',expectedRevision:1,action:'COMPLETE'}).reason,'SERVER_VERIFIED_RELEASE_REQUIRED');
 const b=transitionViaWorkspace(a.workspaces,{slotId:'00',expectedRevision:1,action:'TRANSFER_CONVERSATION',conversationRef:'chat-new'});
 assert.equal(b.ok,true);
 assert.equal(b.workspaces[0].assignment.conversationRef,'chat-new');
 assert.equal(transitionViaWorkspace(b.workspaces,{slotId:'00',expectedRevision:1,action:'COMPLETE'}).reason,'REVISION_CONFLICT');
 assert.equal(transitionViaWorkspace(b.workspaces,{slotId:'00',expectedRevision:2,action:'COMPLETE',proof:{nativeReleased:true,ownerStopClear:true,receiptId:'forged'}}).reason,'SERVER_VERIFIED_RELEASE_REQUIRED');
 assert.equal(b.workspaces[0].assignment.missionId,'old');
 assert.equal(transitionViaWorkspace(b.workspaces,{slotId:'00',expectedRevision:2,action:'ASSIGN',missionId:'new',title:'New mission',conversationRef:'chat-next'}).reason,'SLOT_OCCUPIED');
 assert.equal(transitionViaWorkspace(b.workspaces,{slotId:'01',expectedRevision:0,action:'ASSIGN',missionId:'old',title:'Duplicate',conversationRef:'chat-dup'}).reason,'MISSION_ALREADY_ASSIGNED');
});
