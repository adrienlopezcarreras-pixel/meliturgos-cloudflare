#!/usr/bin/env python3
"""Stage and test only the classic reply-detection source, from the exact Mozilla
4.2.3 payload. Never modify, repackage, install or claim to sign the input XPI.
The output is a private review input, not an installable extension.
"""
import argparse
import hashlib
import pathlib
import subprocess
import tempfile
import zipfile

XPI_SHA = "775d09d1adca3e96a1a138555df06990035a63f6ec0ff4ef5b87ce1962805bfe"
CONTENT_SHA = "ff00526dd20e83c475d47732f286017fc5062c53d858dfe6fd698a18d66d1aff"
def sha(raw): return hashlib.sha256(raw).hexdigest()
def need(x, why):
    if not x: raise ValueError(why)
def segment(s, start, end):
    need(s.count(start)==1 and s.count(end)==1,"CLASSIC_SOURCE_SHAPE")
    a=s.index(start); b=s.index(end,a)
    return s[a:b]

SNAP = """  function snapshot() {
    // Use the same bounded author/turn proof as the managed path.
    // Generic visible page text is diagnostic only, never send authorization.
    const rows=turns();
    const latest=rows.at(-1), previous=rows.at(-2);
    const lastText=roleOf(latest)==='assistant'&&roleOf(previous)==='user'
      ? answer().slice(-5000) : '';
    const count=lastText?rows.filter(el=>roleOf(el)==='assistant').length:0;
    const userCount=rows.filter(el=>roleOf(el)==='user').length;
    const bodyText=transcript();
    // Signature independent of old selector/count and virtualization changes.
    const assistant=count?'verified:'+hash(lastText):'';
    const sig=assistant||(bodyText.length>70?'texte:'+hash(bodyText):'');
    const mode=count?'réponse assistant identifiée':bodyText.length>70
      ?'texte visible de secours (non autorisant)':'aucune réponse identifiable';
    return {sig,assistant,lastText,count,textLength:bodyText.length,transcript:bodyText,
      userCount,mode,evidence:!!sig,bodyLength:bodyText.length};
  }
  function isResponseNew(before, after, msg) {
    // Old persisted receipts lack this provenance: keep the cycle unresolved;
    // do not infer a new answer from a selector change or generic page text.
    return !!(before?.assistant?.startsWith('verified:') &&
      after.count>0 && after.assistant.startsWith('verified:') &&
      after.assistant!==before.assistant && after.lastText.length>=80);
  }
"""
OLD_GUARD = "    if(!snap.count || snap.lastText.length<80 || !answer() || viaInsufficientProgress(snap.lastText))return;"
NEW_GUARD = """    if(!snap.count||!answer()){
      setPhase('pause','Dernière réponse assistant non identifiée : aucune relance automatique.');
      return;
    }
    if(snap.lastText.length<80||viaInsufficientProgress(snap.lastText)){
      setPhase('pause','Réponse trop courte ou sans progression confirmée : relance suspendue.');
      return;
    }"""

def transform(raw):
    need(sha(raw)==CONTENT_SHA,"CLASSIC_CONTENT_SHA")
    s=raw.decode("utf-8")
    old=segment(s,"  function snapshot() {","  function sendButton() {")
    need(s.count(OLD_GUARD)==1,"CLASSIC_GUARD_SHAPE")
    # Keep sendNow, draft checks, busy detection, in-flight processing,
    # refusal filter and managed-message handling byte-for-byte unchanged.
    return s.replace(old,SNAP).replace(OLD_GUARD,NEW_GUARD)

HARNESS = r"""
const assert=require('node:assert/strict');
let rows=[],reply='',page='Long arbitrary page text '.repeat(15), clock=10000, generating=false, blockedDraft='', attempts=0, lastPhase='', pending=null;
const norm=v=>String(v??'').trim();
const now=()=>clock, turns=()=>rows, roleOf=e=>e?.role, answer=()=>reply, transcript=()=>page;
const hash=t=>{let h=2166136261;for(let i=0;i<t.length;i++){h^=t.charCodeAt(i);h=Math.imul(h,16777619);}return(h>>>0).toString(36);};
const location={href:'https://chatgpt.com/c/fixture'};
const CHAT_HOST=/^https:\/\/chatgpt\.com\//;
const key=()=>location.href;
const composer=()=>({}),draft=()=>blockedDraft;
const busy=()=>({value:generating,reason:'fixture'});
const setPhase=(a,b)=>{lastPhase=b};
const remember=()=>{},stop=()=>{st.active=false};
const receipt=(x,n)=>{x.received=true;st.count++};
const sendNow=()=>{attempts++;return Promise.resolve({ok:true})};
const st={active:true,restoring:false,writing:false,conversation:location.href,count:0,max:1,wait:2000,retryAt:0,busySeen:false,lastBusyAt:0,stableAt:0,cycle:null,signature:''};
const user={role:'user'},assistant={role:'assistant'};
const accepted='A completed and identifiable assistant reply describing verified changes and passing tests with enough concrete details.';
const next='A second independently identified assistant response with a different result, verified tests, and sufficient evidence.';
function reset(){rows=[];reply='';clock=10000;generating=false;blockedDraft='';attempts=0;lastPhase='';Object.assign(st,{active:true,cycle:null,count:0,stableAt:0,signature:'',lastBusyAt:0});}
function ready(){st.signature=snapshot().sig;st.stableAt=0;tick()}
const results=[];
function test(name,fn){reset();fn();results.push(name)}
test('generic-visible-text-does-not-send',()=>{ready();assert.equal(snapshot().count,0);assert.equal(attempts,0);assert.match(lastPhase,/non identifiée/)});
test('recognized-pair-can-send-without-legacy-selectors',()=>{rows=[user,assistant];reply=accepted;ready();assert.equal(snapshot().count,1);assert.equal(attempts,1)});
test('user-only-does-not-send',()=>{rows=[user];reply=accepted;ready();assert.equal(attempts,0)});
test('latest-user-refuses-stale-assistant',()=>{rows=[user,assistant,user];reply=accepted;ready();assert.equal(attempts,0)});
test('empty-proven-answer-refused',()=>{rows=[user,assistant];ready();assert.equal(attempts,0)});
test('short-answer-refused',()=>{rows=[user,assistant];reply='OK';ready();assert.equal(attempts,0);assert.match(lastPhase,/trop courte/)});
test('blocked-progress-refused',()=>{rows=[user,assistant];reply='Toujours en attente du pilote. '.repeat(6);ready();assert.equal(attempts,0)});
test('stop-button-remains-blocking',()=>{rows=[user,assistant];reply=accepted;generating=true;ready();assert.equal(attempts,0)});
test('human-draft-remains-blocking',()=>{rows=[user,assistant];reply=accepted;blockedDraft='Brouillon humain';ready();assert.equal(attempts,0)});
test('old-receipt-fails-closed',()=>{rows=[user,assistant];reply=accepted;assert.equal(isResponseNew({assistant:'1:abc',count:1},snapshot(),'continue'),false)});
test('generic-page-change-not-a-reply',()=>{rows=[user,assistant];reply=accepted;const before=snapshot();rows=[user];reply='';page+=' additional text '.repeat(20);assert.equal(isResponseNew(before,snapshot(),'continue'),false)});
test('count-only-change-not-a-reply',()=>{rows=[user,assistant];reply=accepted;const before=snapshot();rows=[user,assistant,user,assistant];assert.equal(isResponseNew(before,snapshot(),'continue'),false)});
test('genuine-new-reply-recognized',()=>{rows=[user,assistant];reply=accepted;const before=snapshot();rows=[user,assistant,user,assistant];reply=next;assert.equal(isResponseNew(before,snapshot(),'continue'),true)});
test('inflight-unchanged-cannot-send',()=>{rows=[user,assistant];reply=accepted;const before=snapshot();st.cycle={before,received:true,busySeen:false,sentAt:1000,lastBusyAt:0};ready();assert.ok(st.cycle);assert.equal(attempts,0)});
test('new-reply-releases-cycle-not-immediate-resend',()=>{rows=[user,assistant];reply=accepted;const before=snapshot();reply=next;st.cycle={before,received:true,busySeen:false,sentAt:1000,lastBusyAt:0};ready();assert.equal(st.cycle,null);assert.equal(attempts,0);assert.equal(st.stableAt,clock)});
console.log(JSON.stringify({passed:results.length,tests:results,fixtureOnly:true}));
"""
def test(source):
    # Execute exact transformed functions, with deterministic synthetic turn
    # identities. This does not claim DOM or Windows end-to-end coverage.
    funcs=segment(source,"  function snapshot() {","  function sendButton() {")
    funcs+=segment(source,"  function tick() {","  function status() {")
    funcs+=segment(source,"  function viaInsufficientProgress(text){","  // On the signed-in layout")
    with tempfile.TemporaryDirectory() as d:
        path=pathlib.Path(d)/"content.js";path.write_text(source,encoding="utf-8")
        subprocess.run(["node","--check",str(path)],check=True)
        proof=pathlib.Path(d)/"classic-contract.cjs";proof.write_text(funcs+HARNESS,encoding="utf-8")
        subprocess.run(["node",str(proof)],check=True)

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("signed_xpi",type=pathlib.Path);p.add_argument("--review-source",type=pathlib.Path)
    a=p.parse_args()
    need(sha(a.signed_xpi.read_bytes())==XPI_SHA,"CLASSIC_XPI_SHA")
    with zipfile.ZipFile(a.signed_xpi) as z: raw=z.read("content.js")
    out=transform(raw);test(out)
    if a.review_source:
        with a.review_source.open("x",encoding="utf-8") as f:f.write(out)
    print("REVIEW_SOURCE_ONLY",sha(out.encode("utf-8")))
