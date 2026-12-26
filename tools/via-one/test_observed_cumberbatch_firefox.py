#!/usr/bin/env python3
"""Real Firefox DOM insertion on a disposable profile and a loopback-only fixture.

Reads the exact reviewed content.js, extracts the actual composer/draft/insert
functions. No ChatGPT page, extension installation, live account, or send click.
"""
import argparse
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import secrets
import subprocess
import threading
import time

SOURCES = {
    "155a89bfb73bcfc1b107e83fcd07244a6b47924d4b9d7c414b590160cebd497e",
    "bb75733ebd013805540fcb34a4dd744ff3610903251513e72469a3f318538837",
    "60f5eab119135c3b55211b7af21bd6ae25eda92a0461090e554573520b33d0c3",
    "72556fd8b90b61150cd64f169b9f5ef969bd44e4f0e13c370b582705a0c22af1",
}

def take(s, first, last):
    if s.count(first)!=1 or s.count(last)!=1:
        raise ValueError("UNEXPECTED_SOURCE_SHAPE")
    a=s.index(first)
    return s[a:s.index(last,a)]

def fixture(raw, route):
    src=raw.decode("utf-8")
    helpers=take(src,"  const norm =","  const label =")
    composer=take(src,"  function composer() {","  function composerButtons() {")
    end="  function clearOwnDraft(c) {" if "  function clearOwnDraft(c) {" in src else "  function saved() {"
    insert=take(src,"  function insert(c, value) {",end)
    body=r"""
const results={};
const ghost='<span class="ProseMirror-widget" contenteditable="false" aria-hidden="true" role="presentation" style="pointer-events:none">Suggestion synthétique</span>';
const observed='<span class="ProseMirror-widget" data-cumberbatch="" inert="" aria-hidden="true" contenteditable="false" style="pointer-events:none">Suggestion observée</span>';
const br='<br class="ProseMirror-trailingBreak">';
const box=document.querySelector('#fixture'),value='Continue sur le projet';
function setup(markup){
 box.innerHTML='<form><div id="prompt-textarea" class="ProseMirror" contenteditable="true" role="textbox">'+markup+'</div></form>';
 const c=document.getElementById('prompt-textarea');
 // Build the real nested DOM programmatically: parsing it as HTML would
 // auto-close the outer paragraph and misrepresent ProseMirror's decoration.
 for(const marker of c.querySelectorAll('[data-test-real-marker]')){
   const root=document.createElement('span');root.className='select-none ProseMirror-widget';
   root.setAttribute('data-cumberbatch','');root.setAttribute('inert','');
   root.setAttribute('aria-hidden','true');root.setAttribute('contenteditable','false');
   root.style.pointerEvents='none';
   const body=document.createElement('span');body.className='cumberbatch-content';
   const p=document.createElement('p'),leaf=document.createElement('span');
   leaf.textContent='Suggestion synthétique';p.append(leaf);body.append(p);root.append(body);
   const variant=marker.getAttribute('data-test-real-marker');
   if(variant==='link')leaf.append(document.createElement('a'));
   if(variant==='id')leaf.setAttribute('data-id','draft');
   if(variant==='unknown')body.className='unknown';
   marker.replaceWith(root);
 }
 return c;
}
function positive(name,markup,hasGhost){
 const c=setup(markup),before=c.querySelector('.ProseMirror-widget')?.outerHTML;
 const initial=inspectDraft(c).kind;
 const ok=insert(c,value);
 const after=c.querySelector('.ProseMirror-widget')?.outerHTML;
 results[name]={pass:initial==='empty'&&ok&&draft(c)===value&&(!hasGhost||before===after),initial,inserted:ok,exact:draft(c)===value,ghostPreserved:!hasGhost||before===after};
}
function negative(name,markup){
 const c=setup(markup),before=c.innerHTML;
 const initial=draftKind(c),ok=insert(c,value);
 results[name]={pass:!ok&&before===c.innerHTML&&initial!=='empty',initial,inserted:ok,unchanged:before===c.innerHTML};
}
try{
 positive('empty-editor','<p class="placeholder">'+br+'</p>',false);
 positive('css-placeholder','<p class="placeholder" data-placeholder="Suggestion grise">'+br+'</p>',false);
 positive('ghost-in-paragraph','<p>'+ghost+br+'</p>',true);
 positive('ghost-at-root',ghost+'<p>'+br+'</p>',true);
 positive('ghost-after-break','<p>'+br+ghost+'</p>',true);
 positive('observed-in-paragraph','<p data-placeholder="grise">'+observed+br+'</p>',true);
 positive('observed-at-root',observed+'<p data-placeholder="grise">'+br+'</p>',true);
 positive('observed-after-break','<p data-placeholder="grise">'+br+observed+'</p>',true);
 positive('observed-passive-descendant','<p>'+observed.replace('Suggestion observée','<span>Suggestion observée</span>')+br+'</p>',true);
 negative('observed-without-inert','<p>'+observed.replace(' inert=""','')+br+'</p>');
 negative('observed-without-marker','<p>'+observed.replace(' data-cumberbatch=""','')+br+'</p>');
 negative('observed-with-pointer-events','<p>'+observed.replace('pointer-events:none','pointer-events:auto')+br+'</p>');
 negative('observed-with-real-draft','<p>Véritable brouillon'+observed+br+'</p>');
 negative('observed-with-interactive-child','<p>'+observed.replace('Suggestion observée','<button>Suggestion</button>')+br+'</p>');
 positive('live-nested-structure','<p data-empty-paragraph="true" data-placeholder="grise"><span data-test-real-marker=""></span>'+br+'</p>',true);
 negative('live-nested-with-user-draft','<p>Véritable brouillon<span data-test-real-marker=""></span>'+br+'</p>');
 negative('live-nested-link','<p><span data-test-real-marker="link"></span>'+br+'</p>');
 negative('live-nested-embedded-id','<p><span data-test-real-marker="id"></span>'+br+'</p>');
 negative('live-nested-unknown-class','<p><span data-test-real-marker="unknown"></span>'+br+'</p>');
 negative('real-draft','<p>Texte utilisateur</p>');
 negative('ghost-and-real-draft','<p>Texte utilisateur'+ghost+br+'</p>');
 negative('unknown-suggestion','<p><span contenteditable="false">Suggestion non identifiée</span>'+br+'</p>');
 negative('real-text-in-placeholder','<p class="placeholder" data-placeholder="Texte utilisateur">Texte utilisateur'+br+'</p>');
 negative('attachment','<p><span contenteditable="false" data-attachment-id="f">Fichier</span>'+br+'</p>');
 const c=setup('<p>'+br+'</p>');box.firstElementChild.append(c.cloneNode(true));
 const before=c.innerHTML;results['ambiguous-editor']={pass:composer()===null&&!insert(c,value)&&c.innerHTML===before};
}catch(e){results.error={pass:false,message:String(e)}}
fetch(ROUTE,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(results)}).catch(()=>{});
"""
    body=body.replace("ROUTE",json.dumps(route))
    return ('<!doctype html><meta charset="utf-8"><style>.placeholder:empty:before,.placeholder[data-placeholder]:before{content:attr(data-placeholder);color:#999;pointer-events:none}</style><main><div id="fixture"></div></main><script>'+helpers+composer+insert+body+'</script>').encode("utf-8")

def run(source, firefox, output, *, expected_sha="155a89bfb73bcfc1b107e83fcd07244a6b47924d4b9d7c414b590160cebd497e", fixture_builder=fixture):
    raw=source.read_bytes()
    sha=hashlib.sha256(raw).hexdigest()
    if sha != expected_sha: raise ValueError("SOURCE_IDENTITY_MISMATCH")
    if not firefox.is_file() or output.exists() or output.is_symlink(): raise ValueError("INPUT_OR_OUTPUT_INVALID")
    output.mkdir()
    profile=output/"profile";profile.mkdir()
    route="/receipt-"+secrets.token_hex(16)
    page=fixture_builder(raw,route)
    (output/"fixture.html").write_bytes(page)
    received=threading.Event()
    receipt={}
    class Handler(BaseHTTPRequestHandler):
        def log_message(self,*_): pass
        def do_GET(self):
            if self.path!="/fixture": self.send_error(404);return
            self.send_response(200);self.send_header("Content-Type","text/html; charset=utf-8");self.send_header("Cache-Control","no-store");self.end_headers();self.wfile.write(page)
        def do_POST(self):
            n=int(self.headers.get("Content-Length","0"))
            if self.path!=route or not 0<n<=32768 or received.is_set(): self.send_error(400);return
            try: receipt.update(json.loads(self.rfile.read(n)))
            except (ValueError,TypeError): self.send_error(400);return
            self.send_response(204);self.end_headers();received.set()
    server=HTTPServer(("127.0.0.1",0),Handler)
    thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
    proc=None
    try:
        with (output/"firefox.log").open("wb") as log:
            proc=subprocess.Popen([str(firefox),"-headless","-no-remote","-profile",str(profile.resolve()),f"http://127.0.0.1:{server.server_port}/fixture"],stdout=log,stderr=subprocess.STDOUT)
            deadline=time.monotonic()+35
            while not received.wait(.2) and proc.poll() is None and time.monotonic()<deadline: pass
    finally:
        if proc and proc.poll() is None:
            proc.terminate()
            try:proc.wait(timeout=10)
            except subprocess.TimeoutExpired:proc.kill();proc.wait(timeout=5)
        server.shutdown();server.server_close();thread.join(timeout=3)
    proof={"source_sha256":sha,"browser":"Firefox isolated profile","live_chat":False,"extension_installed":False,"results":receipt}
    (output/"receipt.json").write_text(json.dumps(proof,indent=2)+"\n",encoding="utf-8")
    print(json.dumps(proof))
    if not received.is_set() or len(receipt)!=25 or not all(isinstance(v,dict) and v.get("pass") is True for v in receipt.values()):raise RuntimeError("INSERTION_TEST_FAILED")

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("source",type=Path);p.add_argument("firefox",type=Path);p.add_argument("output",type=Path)
    a=p.parse_args();run(a.source,a.firefox,a.output)
