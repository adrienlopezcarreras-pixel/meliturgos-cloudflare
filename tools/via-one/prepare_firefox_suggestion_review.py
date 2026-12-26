#!/usr/bin/env python3
"""Propose a read-only source review for Firefox composer suggestion handling.

Inputs are the exact private review XPI. Outputs are JS sources, not an XPI.
No installation, browser action, signature, release or change to a live profile.
The passive-ghost contract must be checked against the real DOM before packaging.
"""
import argparse
import hashlib
import json
from pathlib import Path
import zipfile

XPI_SHA = "2a2e46f1d2d7ba5502f83bd7695bedbf4115381d16ce737ae97eb42acebe2375"

GHOST = """      const passiveGhost=el=>{
        if(!el.matches('span.ProseMirror-widget[contenteditable=false][aria-hidden=true],div.ProseMirror-widget[contenteditable=false][aria-hidden=true]'))return false;
        if(!el.matches('[role=presentation],[role=none]')||getComputedStyle(el).pointerEvents!=='none')return false;
        const unsafe='[tabindex],[data-value],[aria-label],[title],[contenteditable=true],[role=button],[role=link],[role=img],a,button,input,textarea,select,img,svg,video,audio,canvas,iframe,object,[draggable=true]';
        if(el.matches(unsafe)||el.querySelector(unsafe))return false;
        if([...el.attributes].some(a=>!['class','style','contenteditable','aria-hidden','role'].includes(a.name)))return false;
        // Only passive text/formatting, not a clickable suggestion or document node.
        return [...el.querySelectorAll('*')].every(n=>n.matches('span,div,strong,em,b,i,br')&&
          (!n.hasAttribute('role')||n.matches('[role=presentation],[role=none]'))&&getComputedStyle(n).pointerEvents==='none'&&
          [...n.attributes].every(a=>['class','style','aria-hidden','role'].includes(a.name)))
      };
      const ghosts=widgets.filter(passiveGhost);
"""

def need(ok, message):
    if not ok:
        raise ValueError(message)

def swap(s, a, b):
    need(s.count(a) == 1, "UNEXPECTED_SOURCE_SHAPE: " + a[:100])
    return s.replace(a, b)

def transform_draft(s):
    # Existing media/mention/input checks execute first and remain untouched.
    s = swap(s, "      const p=c.querySelector(':scope > p');", GHOST + "      const p=c.querySelector(':scope > p');")
    s = swap(s, "      for(const el of widgets){\n        const hidden=", "      for(const el of widgets){\n        if(ghosts.includes(el))continue;\n        const hidden=")
    s = swap(s,
        "        if(widgets.length&&(!emptyLine||clean.querySelectorAll('br').length!==1||clean.children.length!==1||!clean.firstElementChild.matches('p')))return blocked('widget');",
        """        const ghostLine=ghosts.length>0&&p&&p.querySelector(br)&&clean.querySelectorAll('br').length===1&&clean.children.length===1&&clean.firstElementChild.matches('p');
        if(widgets.length&&(!(emptyLine||ghostLine)||clean.querySelectorAll('br').length!==1||clean.children.length!==1||!clean.firstElementChild.matches('p')))return blocked('widget');""")
    s = swap(s, "return {kind:'empty',text:'',p:emptyLine?p:null};",
                "return {kind:'empty',text:'',p:emptyLine||ghostLine?p:null,ghost:!!ghostLine};")
    return s

def transform_content(s):
    s = transform_draft(s)
    s = swap(s, "if(p && p.tagName==='P' && !p.textContent && p.querySelector('br') && draftKind(c)==='empty'){",
                "if(p && p.tagName==='P' && (!p.textContent||inspectDraft(c).ghost===true) && p.querySelector('br') && draftKind(c)==='empty'){")
    # Do not select/delete the entire decorated composer during cleanup.
    s = swap(s, "    } else {\n      const selection=document.getSelection(); const range=document.createRange();\n      range.selectNodeContents(c);",
                "    } else {\n      if(c.querySelector('[contenteditable=false]'))return; // Preserve decorations and ambiguous content.\n      const selection=document.getSelection(); const range=document.createRange();\n      range.selectNodeContents(c);")
    # Just before a classic send, recheck the same input and user attachment state.
    s = swap(s, "      if (busy().value) throw new Error('Nouvelle génération détectée : envoi non effectué.');",
                """      if (!st.active||!c.isConnected||composer()!==c||draft(c)!==norm(st.message)||attached())throw new Error('Champ modifie : envoi non effectue.');
      if (busy().value) throw new Error('Nouvelle génération détectée : envoi non effectué.');""")
    return s

def prepare(xpi, output):
    need(xpi.is_file() and not xpi.is_symlink(), "INPUT_NOT_REGULAR")
    need(hashlib.sha256(xpi.read_bytes()).hexdigest() == XPI_SHA, "XPI_IDENTITY_MISMATCH")
    need(not output.exists() and not output.is_symlink(), "OUTPUT_EXISTS")
    with zipfile.ZipFile(xpi) as z:
        need(len(z.namelist()) == len(set(z.namelist())), "DUPLICATE_ENTRIES")
        baseline = {name:z.read(name).decode("utf-8") for name in ("content.js","read-test.js")}
    patched = {"content.js":transform_content(baseline["content.js"]),
               "read-test.js":transform_draft(baseline["read-test.js"])}
    def digest(s): return hashlib.sha256(s.encode("utf-8")).hexdigest()
    proof = {"review_xpi_sha256":XPI_SHA, "sources":{name:{"before":digest(baseline[name]),"after":digest(s)} for name,s in patched.items()},
             "installed":False,"signed":False,"release_approved":False,"live_markup_verified":False}
    output.mkdir()
    for name,s in patched.items(): (output/name).write_bytes(s.encode("utf-8"))
    (output/"proof.json").write_text(json.dumps(proof,indent=2)+"\n",encoding="utf-8")
    return proof

if __name__ == "__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("xpi",type=Path);p.add_argument("output",type=Path)
    a=p.parse_args()
    print(json.dumps(prepare(a.xpi,a.output),indent=2))
