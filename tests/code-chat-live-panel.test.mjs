import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const page = await readFile(new URL('../src/pages/full-interface-v2.js', import.meta.url), 'utf8');
const stream = await readFile(new URL('../src/pages/mel-chat-stream.js', import.meta.url), 'utf8');

test('Code has a light floating activity window with drag, resize and collapse; assistant mode hides it', () => {
  assert.match(page, /id="melCodeLivePanel"/);
  assert.match(page, /id="melCodeLiveDrag"/);
  assert.match(page, /id="melCodeLiveCollapse"/);
  assert.match(page, /\.mel-code-live-panel\{position:fixed/);
  assert.match(page, /resize:both/);
  assert.match(page, /setPointerCapture\(event\.pointerId\)/);
  assert.match(page, /is-collapsed/);
  assert.match(page, /panel\.hidden=melChatRole!=='code'/);
  assert.match(page, /id="melCodeLiveEvents"/);
});

test('Code Continue and unchecked-by-default auto-continue live next to chat buttons', () => {
  const section=page.slice(page.indexOf('id="chatForm"'),page.indexOf('</form>',page.indexOf('id="chatForm"')));
  assert.match(section,/id="melCodeContinue"/);
  assert.match(section,/id="melCodeAutoContinue" type="checkbox"/);
  assert.match(section,/id="chatInterrupt"/);
  assert.ok(section.indexOf('melCodeContinue')<section.indexOf('chatInterrupt'));
  assert.match(page,/let melCodeAutoRepeatCount=0/);
  assert.doesNotMatch(page,/melCodeAutoRemaining|MEL_CODE_AUTO_MAX|5 cycles au maximum/);
  assert.match(page,/Auto-continuer activé : cycles illimités/);
  assert.match(page,/if\(d\?\.ok===false\|\|d\?\.archive_saved===false\|\|\['ERROR','PARTIAL_ERROR'\]\.includes\(d\?\.outcome\)\|\|d\?\.stream_error\|\|d\?\.response_truncated===true\|\|d\?\.approval_required/);
  assert.match(page,/if\(melCodeAutoRepeatCount>=3\)/);
  assert.match(page,/aucune progression détectée dans les réponses répétées/);
  assert.match(page,/melCodeRequestContinue\('code-auto'\)/);
  assert.match(page,/source==='code-auto'/);
});

test('unlimited auto-continue resets only on new task and keeps owner-controlled stop conditions',()=>{
  assert.match(page,/if\(qs\('#melCodeAutoContinue'\)\?\.checked\)\{melCodeAutoTaskVersion\+\+;melCodeAutoLastReply='';melCodeAutoRepeatCount=0;/);
  assert.match(page,/melCodeAutoTimer=setTimeout\(/);
  assert.match(page,/\},1500\)/);
  assert.match(page,/melCodeCancelAuto\('Chantier déclaré terminé par MEL/);
  assert.match(page,/melCodeCancelAuto\('Auto-continuer arrêté : confirmation/);
  assert.match(page,/melCodeCancelAuto\('Auto-continuer désactivé par le propriétaire/);
  assert.doesNotMatch(page,/Limite atteinte : 5 continuations/);
  assert.match(page,/async function followDurableMelGoal\(id,autoTaskVersion=null\)/);
  assert.match(page,/autoTaskVersion===melCodeAutoTaskVersion/);
  assert.match(page,/Attente de fin réelle du travail persistant avant continuation/);
  assert.match(page,/result\.complete_cycle===true/);
  assert.match(page,/result\.blocked===true/);
  assert.match(page,/followDurableMelGoal\(String\(d\.work\.id\),role==='code'/);
});

test('chat interrupt aborts the response and queued chat turns, never pauses MAX', () => {
  const start=page.indexOf("qs('#chatInterrupt').addEventListener(");
  const end=page.indexOf("qs('#chatForm').addEventListener(",start);
  assert.ok(start>0 && end>start);
  const handler=page.slice(start,end);
  assert.match(handler,/chatActiveController\.abort\(\)/);
  assert.match(handler,/chatPendingTurns\.length=0/);
  assert.match(handler,/melCodeCancelAuto\(/);
  assert.doesNotMatch(handler,/\/api\/gen2\/autonomy\/pause/);
  assert.match(handler,/Autonomie MAX inchangée/);
});

test('Code live view receives only server progress and verified tool receipts',()=>{
  assert.match(stream,/onProgress = null/);
  assert.match(stream,/if\(typeof onProgress==='function'\)onProgress/);
  assert.match(stream,/source:'server'/);
  assert.match(page,/melCodeLiveReceipt\(d\)/);
  assert.match(page,/if\(role==='code'\)melCodeLiveReceipt/);
  assert.match(page,/d\?\.tool_results/);
  assert.match(page,/result\?\.node_counts/);
});

test('Code activity has one scroll viewport and collapse overrides resized minimums', () => {
  assert.match(page, /\.mel-code-live-events\{[^}]*overflow:visible;max-height:none/);
  assert.match(page, /\.mel-code-live-panel\.is-collapsed\{[^}]*min-width:0!important;min-height:0!important/);
  assert.match(page, /if\(!panel\.classList\.contains\('is-collapsed'\)\)requestAnimationFrame\(\(\)=>\{/);
  assert.match(page, /panel\.scrollTop=panel\.scrollHeight/);
  assert.doesNotMatch(page, /host\.scrollTop=host\.scrollHeight/);
  assert.match(page, /btn\.setAttribute\('aria-expanded',String\(open\)\)/);
});


test('Code activity keeps the history, scrollable, in a window sized for the latest two events', () => {
  assert.match(page, /\.mel-code-live-panel\{[^}]*height:170px/);
  assert.match(page, /applyCollapsed\(true\)/);
  assert.doesNotMatch(page, /localStorage\.getItem\('mel\.code\.activity\.collapsed\.v1'\)/);
  assert.match(page, /qs\('#melCodeLiveCollapse'\)\.onclick=\(\)=>\{/);
  assert.match(page, /applyCollapsed\(collapsed\)/);
  assert.match(page, /while\(host\.children\.length>200\)host\.firstElementChild\.remove\(\)/);
  assert.match(page, /\.mel-code-live-panel:not\(\.is-collapsed\) #melCodePlan/);
});

// A historical response must not trigger another autonomous UI continuation.
test('archived Code replay is not a new auto-continue trigger',()=>{
 assert.match(page,/compute\.use_companion_compute===true&&d\.replayed!==true\)melCodeScheduleAuto/);
});

test('Code gives explicit recovery guidance without resubmitting an admitted turn',async()=>{
 const {runInNewContext}=await import('node:vm');
 const {MEL_CHAT_STREAM_SOURCE}=await import('../src/pages/mel-chat-stream.js');
 let calls=0;
 const ask=runInNewContext(MEL_CHAT_STREAM_SOURCE+'\nmelChatFetch',{setTimeout,clearTimeout,AbortController,
   fetch:async()=>{calls++;return Response.json({code:'LOCAL_CODE_TURN_ALREADY_ADMITTED'},{status:409});}});
 await assert.rejects(ask({text:'fixture'}),/historique.*Nouvelle conversation/);
 assert.equal(calls,1);
 assert.match(page,/id="newCleanChat"[^>]*>Nouvelle conversation</);
});

test('code auto-continue cancels before scheduling after any incomplete receipt',async()=>{
  const {runInNewContext}=await import('node:vm');
  const start=page.indexOf('function melCodeScheduleAuto(');
  const end=page.indexOf('function melCodeSetupWindow(',start);
  assert.ok(start>=0&&end>start);
  for(const receipt of [{ok:false},{archive_saved:false},{outcome:'ERROR'},{outcome:'PARTIAL_ERROR'},
    {stream_error:true},{response_truncated:true},{approval_required:true},{development_job:{id:'job'}},
    {computer_command:{command_id:'command'}}]){
    let stops=0;
    const schedule=runInNewContext(page.slice(start,end)+'\nmelCodeScheduleAuto',{
      melChatRole:'code',qs:()=>({checked:true}),melCodeInterrupted:false,
      melCodeCancelAuto:()=>{stops++},setTimeout:()=>assert.fail('continuation scheduled'),
    });
    schedule(receipt,'response','code-auto');
    assert.equal(stops,1,JSON.stringify(receipt));
  }
});
