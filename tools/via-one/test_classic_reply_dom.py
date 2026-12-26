#!/usr/bin/env python3
"""Exercise the actual 4.2.4 turn parser and snapshot in real Firefox.
Synthetic pages only, disposable profile, HTTP loopback, no extension or send.
"""
import argparse
import hashlib
import json
from pathlib import Path
import tempfile
import zipfile

import stage_classic_firefox_424 as stage
import test_observed_cumberbatch_firefox as browser
from prepare_classic_reply_review import segment

BODY=r"""
const results={};
const root=document.querySelector('#fixture');
const reply='La réponse de développement contient un résultat vérifiable, un détail concret et des tests correctement exécutés.';
const next='La deuxième réponse présente une correction différente et des vérifications supplémentaires sur le code.';
const prompt='Un texte utilisateur ne doit pas compter comme réponse de l’assistant.';
const user='<div class="group/user-message"><div class="bg-user-message">'+prompt+'</div></div>';
const actions='<div class="turn-action-controls"><button data-testid="copy-turn-action-button">Copier</button></div>';
const head='<h2 class="sr-only">ChatGPT a dit :</h2>';
const editor='<form><div class="ProseMirror" id="prompt-textarea" contenteditable="true"><p><br class="ProseMirror-trailingBreak"></p></div></form>';
const turn=(role,text)=>'<div data-message-author-role="'+role+'"><p>'+text+'</p></div>';
const guest=(role,id,text)=>'<li id="'+id+'" data-message-role="'+role+'"><div'+(role==='assistant'?' data-assistant-markdown':'')+'><p>'+text+'</p></div></li>';
const u='11111111-1111-4111-8111-111111111111',a='22222222-2222-4222-8222-222222222222';
function setup(markup){root.innerHTML='<div class="thread-scroll-container">'+markup+editor+'</div>'}
function positive(name,markup,expected=reply){
 setup(markup);const s=snapshot();results[name]={pass:s.count>0&&s.lastText===expected&&s.assistant.startsWith('verified:'),count:s.count,exact:s.lastText===expected,mode:s.mode}
}
function negative(name,markup){
 setup(markup);const s=snapshot();results[name]={pass:s.count===0&&s.lastText===''&&s.assistant==='',count:s.count,mode:s.mode}
}
function predicate(name,p){results[name]={pass:!!p}}
try{
 positive('modern-bubble-reply-controls',user+'<div style="display:contents">'+head+'<p>'+reply+'</p>'+actions+'</div>');
 positive('modern-no-heading',user+'<div><p>'+reply+'</p>'+actions+'</div>');
 positive('modern-english-heading',user+head.replace('ChatGPT a dit :','ChatGPT said:')+'<p>'+reply+'</p>'+actions);
 positive('old-authored-roles',turn('user',prompt)+turn('assistant',reply));
 positive('guest-uuid-roles','<ol>'+guest('user',u,prompt)+guest('assistant',a,reply)+'</ol>');
 positive('modern-two-user-bubbles',user+'<p>'+next+'</p>'+actions+user+'<p>'+reply+'</p>'+actions);
 positive('modern-multiple-paragraphs',user+'<p>'+reply.split(',')[0]+',</p><p>'+reply.split(',').slice(1).join(',').trim()+'</p>'+actions);
 positive('modern-button-label',user+'<p>'+reply+'</p>'+actions.replace('data-testid="copy-turn-action-button"','aria-label="Copier la réponse"'));
 positive('sidebar-filtered',user+'<aside><p>'+next+'</p></aside><p>'+reply+'</p>'+actions);
 positive('hidden-text-filtered',user+'<div hidden>'+next+'</div><p>'+reply+'</p>'+actions);
 positive('draft-excluded',user+'<p>'+reply+'</p>'+actions);
 const c=document.querySelector('#prompt-textarea');c.textContent=next;predicate('composer-draft-not-reply',snapshot().lastText===reply&&draft(c)===next);
 negative('generic-page-only','<p>'+reply+'</p>');
 negative('user-only',user);
 negative('last-user-after-old-answer',user+'<p>'+reply+'</p>'+actions+user);
 negative('unrecognized-toolbar',user+'<p>'+reply+'</p><div class="turn-action-controls"><button>Autre commande</button></div>');
 negative('unfinished-modern-heading',user+head+'<p>'+reply+'</p>');
 negative('unfinished-modern-rendered',user+'<div data-assistant-markdown>'+reply+'</div>');
 negative('guest-invalid-id','<ol>'+guest('user','invalid',prompt)+guest('assistant',a,reply)+'</ol>');
 negative('guest-missing-markdown','<ol>'+guest('user',u,prompt)+guest('assistant',a,reply).replace(' data-assistant-markdown','')+'</ol>');
 negative('old-roles-ends-user',turn('user',prompt)+turn('assistant',reply)+turn('user',next));
 negative('hidden-assistant',turn('user',prompt)+turn('assistant',reply).replace('<div','<div hidden'));
 setup(user+'<p>'+reply+'</p>'+actions);const before=snapshot();
 setup(user+'<p>'+reply+'</p>'+actions+user+'<p>'+reply+'</p>'+actions);
 predicate('same-text-count-change-not-new',!isResponseNew(before,snapshot(),'Continue'));
 setup(user+'<p>'+next+'</p>'+actions);
 predicate('different-verified-response-is-new',isResponseNew(before,snapshot(),'Continue'));
 predicate('old-cycle-signature-not-upgraded',!isResponseNew({assistant:'1:abc',count:1},snapshot(),'Continue'));
}catch(e){results.error={pass:false,message:String(e)}}
fetch(ROUTE,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(results)}).catch(()=>{});
"""

def fixture(raw,route):
    s=raw.decode("utf-8")
    helpers=segment(s,"  const norm =","  const CHAT_HOST")
    editor=segment(s,"  function composer() {","  function composerButtons() {")
    snap=segment(s,"  function scope() {","  function sendButton() {")
    parser=segment(s,"  // On the signed-in layout","  const attached=")
    return ('<!doctype html><meta charset="utf-8"><style>.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)} .bg-user-message{display:block}</style><main><div id="fixture"></div></main><script>'+helpers+editor+snap+parser+BODY.replace("ROUTE",json.dumps(route))+'</script>').encode("utf-8")

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("signed423",type=Path);p.add_argument("firefox",type=Path);p.add_argument("output",type=Path)
    a=p.parse_args()
    raw=stage.build(a.signed423.read_bytes())
    with tempfile.TemporaryDirectory() as d:
        path=Path(d)/"content.js"
        path.write_bytes(stage.bundle.entries(raw)["content.js"])
        browser.run(path,a.firefox,a.output,expected_sha=stage.CONTENT_SHA,fixture_builder=fixture)
