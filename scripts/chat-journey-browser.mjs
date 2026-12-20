// Companion to the existing isolated media check. All files and messages
// belong to a disposable SQL archive. Never run this against the live chat.
import assert from 'node:assert/strict';
import {codeChatTransport} from '../tests/helpers/code-chat-transport.mjs';
import {migrate} from '../src/persistence/migrations.js';
import {createConversationService} from '../src/conversations/conversation-service.js';
import {chatJourneyReceipt} from './ui-production-audit.mjs';

export async function verifyLocalChatJourney({env,send,origin,evaluate,until}) {
  assert.match(origin,/^http:\/\/127\.0\.0\.1:\d+$/);
  const db=env.DB;
  await migrate(db);
  const service=createConversationService({DB:db});
  const prior=env.AI;
  let truncate=false,streams=0;
  try {
    // The local provider fixture controls the finish reason. The actual
    // worker must propagate it through NDJSON, SQL and the restored UI.
    env.AI={async run(_model,input){
      if(!input?.stream)return {response:'Réponse du fournisseur de test.'};
      streams++;
      const reason=truncate?'length':'stop';
      const bytes=new TextEncoder();
      return new ReadableStream({start(controller){
        for(const row of [{response:'Premier fragment. '},{response:'Second fragment.'},{response:'',finish_reason:reason}])
          controller.enqueue(bytes.encode('data: '+JSON.stringify(row)+'\n\n'));
        controller.enqueue(bytes.encode('data: [DONE]\n\n'));
        controller.close();
      }});
    }};
    await send('Page.navigate',{url:origin+'/professor?view=chat'});
    await until("document.readyState==='complete' && !!document.querySelector('#chatSend') && typeof window.melUploadChatFiles==='function'");
    const steps=[];
    const last="document.querySelector('#chatlog .msg.mel[data-outcome]')";
    async function read(step,mode,failed,attachment=false){
      const bubble=await until('(()=>{const el='+last+';if(!el)return null;return {mode:el.dataset.mode,outcome:el.dataset.outcome,text:el.innerText}})()');
      const [conversation]=await service.list({owner:env.MELITURGOS_USER});
      const rows=await service.getMessages(conversation.id,{latest:true,limit:3});
      assert.equal(rows.length,2,step);
      const [user,answer]=rows;
      assert.equal(user.role,'user');
      assert.equal(answer.role,'assistant');
      assert.equal(answer.metadata.mode,mode);
      assert.equal(user.metadata.mode,mode);
      assert.equal(answer.metadata.client_message_id,user.metadata.client_message_id);
      assert.ok(answer.content.trim() && bubble.text.replace(/\s+/g,' ').includes(answer.content.trim().replace(/\s+/g,' ')),step);
      const refs=attachment?['notes.txt']:[];
      const shown=await evaluate("document.querySelector('#chatlog .msg.user')?.textContent");
      if(attachment)assert.ok(user.content.includes('FICHIER_TEST_42'),'Missing extracted file content');
      steps.push({step,requested_mode:mode,mode:bubble.mode,failed,outcome:bubble.outcome,
        sent_references:refs,references:refs.filter(name=>shown.includes(name)&&user.content.includes(name)),
        archived_outcome:answer.metadata.outcome});
    }
    const click=id=>evaluate('document.getElementById('+JSON.stringify(id)+').click()');
    for(const [step,mode,question] of [
      ['send','code','Combien de conversations avons-nous échangées ?'],
      ['stream','conversation','Écris un haïku sur la brise marine.'],
      ['interrupt','conversation','Écris un haïku sur la brise marine.'],
      ['attachment','code','Résume ce document.'],
    ]){
      await click('newCleanChat');
      await until('!'+last);
      await click(mode==='code'?'melRoleCode':'melRoleAssistant');
      assert.equal(await evaluate("document.getElementById('melRoleStatus').hidden"),mode!=='code');
      assert.equal(await evaluate("document.getElementById('melConversationModels').hidden"),mode==='code');
      const local=step==='attachment'?await codeChatTransport(env,'Résumé du document.'):null;
      if(step==='attachment'){
        const result=await send('Runtime.evaluate',{awaitPromise:true,returnByValue:true,
          expression:"window.melUploadChatFiles([new File(['FICHIER_TEST_42'],'notes.txt',{type:'text/plain'})]).then(()=>true)"});
        assert.equal(result.result.value,true,'Upload did not complete');
      }
      truncate=step==='interrupt';
      const before=streams;
      await evaluate("document.getElementById('chatInput').value="+JSON.stringify(question));
      await click('chatSend');
      await read(step,mode,truncate,step==='attachment');
      if(local){
        assert.equal((await local()).length,1);
        assert.equal(streams,before,'Code must not call the stream provider');
      }
      if(step==='stream'||truncate)assert.equal(streams-before,1,step);
      if(truncate){
        await click('newCleanChat');
        await until('!'+last);
        await click('resumeLatestChat');
        await read('resume',mode,true);
        assert.equal(streams-before,1,'Resume must not send another request');
      }
    }
    const receipt=chatJourneyReceipt(steps);
    assert.equal(receipt.pass,5,JSON.stringify(receipt));
    return receipt;
  } finally {
    env.AI=prior;
  }
}
