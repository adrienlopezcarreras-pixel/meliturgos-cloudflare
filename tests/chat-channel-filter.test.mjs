import test from 'node:test';
import assert from 'node:assert/strict';
import {mountChatChannelFilter,CHAT_CHANNEL_SOURCE,CHAT_CHANNEL_MARKUP,CHAT_CHANNEL_CSS} from '../src/pages/chat-channel-filter.js';

function setup(initial='all',broken=false){
 const buttons=['mel','chat','all'].map(chatChannel=>({
  dataset:{chatChannel},attributes:{},classList:{toggle(){}},
  setAttribute(k,v){this.attributes[k]=v;},addEventListener(k,fn){this[k]=fn;}
 }));
 const badges={mel:{},chat:{}},controls={
  querySelectorAll:()=>buttons,
  querySelector:s=>badges[s.includes('"mel"')?'mel':'chat']
 };
 const log={dataset:{},children:[],scrollTop:0,scrollHeight:100};
 const storage={value:initial,getItem(){if(broken)throw Error('disabled');return this.value;},
  setItem(k,v){if(broken)throw Error('disabled');this.value=v;}};
 const changes=[];
 const controller=mountChatChannelFilter({log,controls,storage,onChange:mode=>changes.push(mode)});
 return {log,buttons,badges,storage,controller,changes};
}
test('channel selection is persistent and never removes or replaces history',()=>{
 const f=setup('mel'),{controller:c,log,buttons,badges,storage,changes}=f;
 const chat={dataset:{}},core={dataset:{coreKey:'incident'}},approval={dataset:{}};
 log.children.push(chat,core,approval);c.refresh();
 assert.equal(log.dataset.channelView,'mel');
 assert.equal(c.latestVisible(),core);
 assert.equal(c.latestChat(),approval);
 assert.equal(badges.mel.textContent,'1');
 c.incomingChat();c.incomingChat();
 assert.equal(badges.chat.textContent,'2');
 buttons[1].click();
 assert.equal(storage.value,'chat');assert.equal(c.latestVisible(),approval);
 assert.equal(badges.chat.hidden,true);assert.equal(badges.mel.hidden,false);
 assert.equal(buttons[1].attributes['aria-pressed'],'true');
 assert.deepEqual(log.children,[chat,core,approval]);
 buttons[2].click();assert.equal(c.latestVisible(),approval);
 assert.deepEqual(changes,['chat','all']);
 assert.deepEqual(log.children,[chat,core,approval]);
});
test('unread core counts follow the canonical feed; switching and resetting chat cannot read core',()=>{
 const {controller:c,log,badges}=setup();
 const a={dataset:{coreKey:'a'}},b={dataset:{coreKey:'b'}};
 log.children.push(a,b);c.refresh();assert.equal(badges.mel.textContent,'2');
 c.select('chat');c.resetChat();assert.equal(badges.mel.textContent,'2');
 log.children.splice(0,1);c.refresh();assert.equal(badges.mel.textContent,'1');
 c.select('mel');assert.equal(c.latestVisible(),b);
});
test('corrupt or denied storage has safe default and no network dependency',()=>{
 for(const f of [setup('unknown'),setup('mel',true)]){
  assert.equal(f.controller.mode,'all');f.controller.select('mel');
  assert.equal(f.controller.mode,'mel');
  f.controller.select('invalid');assert.equal(f.controller.mode,'mel');
 }
 assert.doesNotThrow(()=>new Function(CHAT_CHANNEL_SOURCE));
 assert.match(CHAT_CHANNEL_MARKUP,/aria-controls="chatlog"/);
 assert.match(CHAT_CHANNEL_CSS,/data-channel-view="mel".*data-core-key/);
 assert.match(CHAT_CHANNEL_CSS,/data-channel-view="chat".*data-core-key/);
});
