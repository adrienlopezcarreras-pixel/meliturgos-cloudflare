#!/usr/bin/env python3
"""Generate the isolated suggestion DOM fixture from the prepared source, not a live tab."""
import argparse
import hashlib
from pathlib import Path

PREFIX = "\nconst norm=v=>String(v??'').replace(/\\s+/g,' ').trim();\nconst visible=el=>!!(el&&el.isConnected&&el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden'&&getComputedStyle(el).display!=='none');\n"
CASES = 'const ghost=\'<span class="ProseMirror-widget" contenteditable="false" aria-hidden="true" role="presentation" style="pointer-events:none">Suggestion synthétique</span>\';\nconst br=\'<br class="ProseMirror-trailingBreak">\';\nconst cases=[\n [\'empty\', \'<p class="placeholder">\'+br+\'</p>\', \'empty\'],\n [\'passive-ghost\', \'<p>\'+ghost+br+\'</p>\', \'empty\'],\n [\'passive-root-ghost\', ghost+\'<p>\'+br+\'</p>\', \'empty\'],\n [\'ghost-plus-typed-text\', \'<p>Mon vrai brouillon\'+ghost+br+\'</p>\', \'draft\',\'Mon vrai brouillon\'],\n [\'real-draft\', \'<p>Mon vrai brouillon</p>\', \'draft\',\'Mon vrai brouillon\'],\n [\'placeholder-with-real-text\', \'<p class="placeholder">Mon vrai brouillon\'+br+\'</p>\', \'placeholder_text\',\'Mon vrai brouillon\'],\n [\'unknown-widget\', \'<p><span contenteditable="false">Suggestion non identifiée</span>\'+br+\'</p>\', \'widget\'],\n [\'ghost-pointer-active\',\'<p>\'+ghost.replace(\'pointer-events:none\',\'pointer-events:auto\')+br+\'</p>\', \'widget\'],\n [\'ghost-not-hidden\',\'<p>\'+ghost.replace(\'aria-hidden="true"\',\'aria-hidden="false"\')+br+\'</p>\', \'widget\'],\n [\'ghost-nonpresentation\',\'<p>\'+ghost.replace(\'role="presentation"\',\'role="option"\')+br+\'</p>\', \'widget\'],\n [\'ghost-with-value\',\'<p>\'+ghost.replace(\'role="presentation"\',\'role="presentation" data-value="x"\')+br+\'</p>\', \'widget\'],\n [\'ghost-with-action\',\'<p>\'+ghost.replace(\'Suggestion synthétique\',\'<button>Action</button>\')+br+\'</p>\', \'embedded\'],\n [\'mention-preserved\',\'<p><span data-mention="x" contenteditable="false">Mention</span>\'+br+\'</p>\',\'embedded\'],\n [\'attachment-preserved\',\'<p><span data-attachment-id="test" contenteditable="false">Document</span>\'+br+\'</p>\',\'embedded\'],\n [\'multiple-paragraphs\',\'<p>\'+ghost+br+\'</p><p>\'+br+\'</p>\',\'widget\'],\n];\n'
SUFFIX = "\nconst results={};\nfor(const [name,markup,kind,expected] of cases){\n const c=document.getElementById('editor');\n c.innerHTML=markup;\n const before=c.innerHTML,r=inspectDraft(c);\n results[name]=r.kind===kind&&before===c.innerHTML&&(expected===undefined||r.text===expected)&&\n  (!name.startsWith('passive-')||(r.ghost&&r.p&&r.text===''));\n}\nconst out=document.createElement('pre');out.id='result';out.textContent=JSON.stringify(results);document.body.append(out);\n"

def make(source):
    raw=source.read_bytes().decode("utf-8")
    a=raw.index("  function inspectDraft(c)")
    b=raw.find("  function draftKind(c)",a)
    fn=raw[a:b if b>=0 else None]
    return ('<!doctype html><meta charset="utf-8"><div id="editor" class="ProseMirror" contenteditable="true"></div><script>'+PREFIX+fn+CASES+SUFFIX+'</script>').encode("utf-8")

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("source",type=Path)
    p.add_argument("output",type=Path)
    args=p.parse_args()
    raw=make(args.source)
    with args.output.open("xb") as f:f.write(raw)
    print(hashlib.sha256(raw).hexdigest())
