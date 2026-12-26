#!/usr/bin/env python3
"""Port the reviewed composer contract to the pinned legacy Auto-Relance 1.4.0.

Produces a source-only review, not a loaded extension. Keep existing sessions
unchanged; no installation, signature, release or chat action.
"""
import argparse
import hashlib
import json
from pathlib import Path

LEGACY_SHA = "aca596af75bc8b947840672272fa76377a4a15617b97c80321650be88e378094"
# Exact prepared VIA source qualified on synthetic DOM fixtures.
VIA_REVIEW_SHA = "bb75733ebd013805540fcb34a4dd744ff3610903251513e72469a3f318538837"


def digest(raw): return hashlib.sha256(raw).hexdigest()


def need(ok, message):
    if not ok:
        raise ValueError(message)


def take(s, first, last):
    need(s.count(first)==1 and s.count(last)==1, "UNEXPECTED_SOURCE_SHAPE")
    a=s.index(first)
    b=s.index(last,a)
    return s[a:b]


def swap(s, a, b):
    need(s.count(a)==1,"UNEXPECTED_SOURCE_SHAPE: "+a[:80])
    return s.replace(a,b)


def transform(legacy, reviewed):
    need(digest(legacy)==LEGACY_SHA,"LEGACY_IDENTITY_MISMATCH")
    need(digest(reviewed)==VIA_REVIEW_SHA,"VIA_REVIEW_IDENTITY_MISMATCH")
    s=legacy.decode("utf-8")
    r=reviewed.decode("utf-8")
    # Use the same verified editor discrimination, including the passive-ghost path.
    for first,last in (("  function composer() {","  function composerButtons() {"),
                       ("  function insert(c, value) {","  function clearOwnDraft(c) {")):
        s=swap(s,take(s,first,last),take(r,first,last))
    # Legacy code used to delete the whole composer on a failed insertion.
    # Preserve the remaining material for review instead of clearing a user draft.
    s=swap(s,take(s,"  function clearOwnDraft(c) {","  function saved() {"),
           "")
    attachment=take(r,"  const attached=()=>","  const echoOf=")
    s=swap(s,"  async function sendNow() {",attachment+"  async function sendNow() {")
    s=swap(s,"    if (busy().value) return {ok:false,error:'ChatGPT répond encore.'};",
           "    if (busy().value) return {ok:false,error:'ChatGPT répond encore.'};\n"
           "    if(!CHAT_HOST.test(location.href)||key()!==st.conversation||attached())return {ok:false,error:'Conversation ou pièce jointe à vérifier.'};")
    s=swap(s,"      if (busy().value) throw new Error('Nouvelle génération détectée : envoi non effectué.');",
           "      if(!st.active||!c.isConnected||composer()!==c||draft(c)!==norm(st.message)||attached()||key()!==st.conversation||!s.el.isConnected)throw new Error('Champ ou conversation modifié : envoi non effectué.');\n"
           "      if (busy().value) throw new Error('Nouvelle génération détectée : envoi non effectué.');")
    s=swap(s,"      if (st.cycle && !st.cycle.received) st.cycle=null;\n      clearOwnDraft(c);",
           "      // If the click may have happened, preserve the cycle for receipt reconciliation.\n"
           "      if(st.cycle){setPhase('attente réponse','Envoi incertain : vérification nécessaire, aucun renvoi.');remember();return {ok:false,error:'Envoi incertain.'};}\n"
           "      // Do not delete the composer on an insertion failure.")
    s=swap(s,"if (draft(c)) {setPhase('pause','Un texte existe déjà dans le champ : aucune relance.');",
           "if (draft(c)) {setPhase('pause','Champ bloqué ('+draftKind(c)+') : aucune relance.');")
    s=swap(s,"if (draft(c)) {setPhase('pause','Champ de saisie non vide : relance suspendue.');",
           "if (draft(c)) {setPhase('pause','Champ bloqué ('+draftKind(c)+') : relance suspendue.');")
    s=swap(s,"composer:!!c, draftLength:draft(c).length, sendVisible:!!sendButton().el,",
           "composer:!!c, draftKind:draftKind(c), draftLength:draft(c).length, sendVisible:!!sendButton().el,")
    # Refuse a new start/resume that would erase an unconfirmed in-flight receipt.
    s=swap(s,"    if (msg.type==='start') {",
           "    if (msg.type==='start') {\n      if(st.writing||st.cycle)return Promise.resolve({ok:false,error:'Relance précédente à vérifier.'});")
    s=swap(s,"      st.cycle=null;st.retryAt=0;st.stableAt=now();setPhase('repris'",
           "      if(st.writing||st.cycle)return Promise.resolve({ok:false,error:'Relance précédente à vérifier.'});\n      st.retryAt=0;st.stableAt=now();setPhase('repris'")
    return s.encode("utf-8")


def prepare(legacy, reviewed, output):
    for p in (legacy,reviewed):
        need(p.is_file() and not p.is_symlink(),"INPUT_NOT_REGULAR")
    need(not output.exists() and not output.is_symlink(),"OUTPUT_EXISTS")
    changed=transform(legacy.read_bytes(),reviewed.read_bytes())
    proof={"baseline_sha256":LEGACY_SHA,"via_review_source_sha256":VIA_REVIEW_SHA,
           "patched_sha256":digest(changed),"source_only":True,"installed":False,
           "live_markup_verified":False,"release_approved":False}
    output.mkdir()
    (output/"content.js").write_bytes(changed)
    (output/"proof.json").write_text(json.dumps(proof,indent=2)+"\n",encoding="utf-8")
    return proof


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("legacy",type=Path)
    p.add_argument("reviewed",type=Path)
    p.add_argument("output",type=Path)
    a=p.parse_args()
    print(json.dumps(prepare(a.legacy,a.reviewed,a.output),indent=2))
