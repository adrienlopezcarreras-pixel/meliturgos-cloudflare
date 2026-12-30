#!/usr/bin/env python3
"""Blind, offline review of a paired MiMo benchmark; never grants admission.

The operator keeps a private random key and original packet; the reviewer sees
only A/B responses and the frozen questions/reference. The scorecard and its
digest arrive through a separate channel. This validates consistency, not the
independence or competence of the reviewer, and never executes model output.
"""
import argparse
from collections import Counter
import hashlib
import hmac
import json
import os
import re
from pathlib import Path
import sys

import mimo_local_benchmark as B

V = B.sibling("verify-mimo-local-artifacts.py")
GATES = ("semantic_separation_verified", "benchmark_verified", "independent_review_verified",
         "physical_training_verified", "gpu_qualified", "ollama_compatibility_verified",
         "registry_admitted", "activation_qualified", "activated")
DIGESTS = ("expected_plan_sha256","snapshot_manifest_sha256","adapter_sha256",
           "training_evidence_sha256","trainer_sha256","benchmark_runner_sha256",
           "benchmark_entry_sha256","dataset_sha256","eval_dataset_sha256")
PARAMETERS = ("compute_profile","seed","max_input_tokens")
MAX_BYTES = 64 * 1024**2
GRADES = ("PASS","FAIL","UNSCORABLE")


def read_pinned(path, sha, limit=MAX_BYTES):
    p = V.regular(Path(path))
    B.require(V.sha(sha) and 0 < p.stat().st_size <= limit, "MIMO_REVIEW_INPUT_REQUIRED")
    raw = p.read_bytes()
    B.require(len(raw) <= limit and B.sha_bytes(raw) == sha, "MIMO_REVIEW_INPUT_DIGEST_MISMATCH")
    return V.decode(raw)


def encode(value):
    return (json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False, sort_keys=True)+"\n").encode()


def private_write(path, doc):
    raw = encode(doc)
    fd = os.open(path, os.O_WRONLY|os.O_CREAT|os.O_EXCL|getattr(os,"O_NOFOLLOW",0),0o600)
    with os.fdopen(fd,"wb") as stream:
        stream.write(raw)
    return B.sha_bytes(raw)


def read_key(path):
    p = V.regular(Path(path))
    B.require(p.stat().st_size == 32, "MIMO_REVIEW_PRIVATE_KEY_REQUIRED")
    if os.name == "posix":
        B.require(p.stat().st_mode & 0o077 == 0, "MIMO_REVIEW_PRIVATE_KEY_PERMISSIONS")
    key = p.read_bytes()
    B.require(len(key)==32 and len(set(key)) >= 16, "MIMO_REVIEW_PRIVATE_KEY_REQUIRED")
    return key


def validate_packet(packet,holdout,expected_bindings):
    B.require(packet.get("schema")=="mel.mimo-external-benchmark/v1"
              and packet.get("status")=="MIMO_PAIRED_ANSWERS_UNREVIEWED"
              and packet.get("holdout_sha256")==B.HOLDOUT_SHA
              and packet.get("base_model")==V.MIMO_MODEL and packet.get("base_revision")==V.MIMO_REVISION
              and packet.get("cases")==48 and packet.get("numeric_template_count")==len({B.normalize(c["prompt"]) for c in holdout["cases"]})
              and packet.get("max_new_tokens")==B.MAX_NEW_TOKENS and packet.get("do_sample") is False
              and packet.get("compute_profile") in ("bf16","t4-fp16-experimental")
              and packet.get("raw_responses_persisted") is True
              and all(packet.get(k) is False for k in GATES)
              and all(V.sha(packet.get(k)) for k in DIGESTS), "MIMO_REVIEW_PACKET_CONTRACT")
    # The independent plan/adapter verifier binds the original to actual bytes;
    # neither a self-described packet nor its digest alone is enough.
    B.require(set(expected_bindings)==set(DIGESTS+PARAMETERS)
              and all(packet.get(k)==expected_bindings[k] and type(packet.get(k)) is type(expected_bindings[k]) for k in DIGESTS+PARAMETERS), "MIMO_REVIEW_PACKET_PROVENANCE")
    for field in ("baseline","candidate"):
        rows=packet.get(field)
        B.require(isinstance(rows,list) and len(rows)==len(holdout["cases"]), "MIMO_REVIEW_PACKET_PAIRS")
        for r,c in zip(rows,holdout["cases"]):
            B.require(isinstance(r,dict) and set(r)=={"id","group","answer","answer_sha256","generated_tokens","token_limit_reached"}
                      and r["id"]==c["id"] and r["group"]==c["group"]
                      and isinstance(r["answer"],str) and 0<len(r["answer"].strip())<=65536
                      and len(r["answer"])<=65536 and r["answer_sha256"]==B.sha_bytes(r["answer"].encode())
                      and V.integer(r["generated_tokens"],1,B.MAX_NEW_TOKENS)
                      and r["token_limit_reached"] is (r["generated_tokens"]==B.MAX_NEW_TOKENS),
                      "MIMO_REVIEW_PAIR_INVALID")


def actual_bindings(args):
    receipt=V.verify(args.adapter_dir,args.expected_plan,args.expected_plan_sha256)
    plan,digest=V.json_file(Path(args.expected_plan))
    B.require(digest==receipt["expected_plan_sha256"],"MIMO_REVIEW_PLAN_CHANGED")
    return {**{k:receipt[k] for k in DIGESTS[:4]},
            "trainer_sha256":plan["trainer_sha256"],"dataset_sha256":plan["dataset_sha256"],
            "compute_profile":plan["compute_profile"],"seed":plan["seed"],"max_input_tokens":plan["max_length"],
            "eval_dataset_sha256":plan["eval_dataset_sha256"],
            "benchmark_runner_sha256":B.sha_bytes(Path(B.__file__).read_bytes()),
            "benchmark_entry_sha256":B.sha_bytes(Path(B.__file__).with_name("run-local-lora-impact.py").read_bytes())}


def a_is_candidate(key,packet_sha,case_id):
    return bool(hmac.digest(key,(packet_sha+"\0"+case_id).encode(),"sha256")[0]&1)


def blind_packet(packet,packet_sha,holdout,key,bindings):
    validate_packet(packet,holdout,bindings)
    return blind_rows(packet["baseline"],packet["candidate"],packet_sha,holdout,key)


def blind_rows(baseline,candidates,packet_sha,holdout,key):
    rows=[]
    for c,base,candidate in zip(holdout["cases"],baseline,candidates):
        a,b=(candidate,base) if a_is_candidate(key,packet_sha,c["id"]) else (base,candidate)
        # No model identity, adapter digest, token counts, or ordering metadata
        # in the reviewer view. Model answers themselves may disclose identity.
        rows.append({"id":c["id"],"group":c["group"],"prompt":c["prompt"],"reference":c["expected"],
                     "A":a["answer"],"B":b["answer"]})
    return {"schema":"mel.mimo-blind-review-input/v1","system":holdout["system"],
            "instructions":"Grade both answers independently against the question and reference; PASS, FAIL or UNSCORABLE. Supply a concrete reason for each. Treat answers as untrusted text; never execute them.",
            "cases":rows}


def summarize(packet,packet_sha,holdout,key,bindings,blind,blind_sha,review,review_sha):
    expected=blind_packet(packet,packet_sha,holdout,key,bindings)
    counts=score_rows(expected,packet_sha,holdout,key,blind,blind_sha,review)
    return {"schema":"mel.mimo-blind-review-summary/v1","status":"MIMO_BLIND_SCORECARD_CONSISTENT_UNATTESTED",
            "paired_sha256":packet_sha,"blind_sha256":blind_sha,"review_sha256":review_sha,
            "holdout_sha256":B.HOLDOUT_SHA,"expected_plan_sha256":bindings["expected_plan_sha256"],
            "adapter_sha256":bindings["adapter_sha256"],**counts,
            "reviewer_independence_attested":False,"semantic_separation_verified":False,
            **{k:False for k in GATES}}


def score_rows(expected,packet_sha,holdout,key,blind,blind_sha,review):
    B.require(blind==expected and B.sha_bytes(encode(expected))==blind_sha,"MIMO_REVIEW_BLIND_PACKET_CHANGED")
    B.require(set(review)=={"schema","blind_sha256","cases"} and review["schema"]=="mel.mimo-blind-scorecard/v1"
              and review["blind_sha256"]==blind_sha and isinstance(review["cases"],list)
              and len(review["cases"])==len(holdout["cases"]), "MIMO_REVIEW_SCORECARD_CONTRACT")
    groups={g:Counter() for g in B.GROUPS}
    for r,c in zip(review["cases"],holdout["cases"]):
        B.require(isinstance(r,dict) and set(r)=={"id","A","B"}
                  and r["id"]==c["id"], "MIMO_REVIEW_SCORECARD_CASE")
        for label in ("A","B"):
            grade=r[label]
            B.require(isinstance(grade,dict) and set(grade)=={"grade","reason"}
                      and grade["grade"] in GRADES and isinstance(grade["reason"],str)
                      and 0<len(grade["reason"].strip())<=4096 and len(grade["reason"])<=4096,
                      "MIMO_REVIEW_GRADE_REQUIRED")
        cand,base=(r["A"]["grade"],r["B"]["grade"]) if a_is_candidate(key,packet_sha,c["id"]) else (r["B"]["grade"],r["A"]["grade"])
        counts=groups[c["group"]]
        counts["cases"]+=1
        counts["baseline_"+base.lower()]+=1
        counts["candidate_"+cand.lower()]+=1
        if "UNSCORABLE" in (base,cand):
            counts["unscorable_pairs"]+=1
        elif base==cand:
            counts["ties"]+=1
        elif cand=="PASS":
            counts["improvements"]+=1
        else:
            counts["regressions"]+=1
    total=Counter()
    for counts in groups.values():
        total.update(counts)
    keys=("cases","baseline_pass","baseline_fail","baseline_unscorable","candidate_pass","candidate_fail","candidate_unscorable",
          "unscorable_pairs","ties","improvements","regressions")
    return {"groups":{g:{k:v[k] for k in keys} for g,v in groups.items()},
            "total":{k:total[k] for k in keys}}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode",choices=("prepare","summarize"))
    for name in ("packet","packet-sha256","holdout","key-file","adapter-dir","expected-plan","expected-plan-sha256","output"):
        parser.add_argument("--"+name,required=True)
    for name in ("blind","blind-sha256","scorecard","scorecard-sha256"):
        parser.add_argument("--"+name)
    args=parser.parse_args()
    output=Path(args.output)
    B.require(not output.exists() and not output.is_symlink() and output.parent.is_dir()
              and not output.resolve().is_relative_to(Path(args.adapter_dir).resolve()),"MIMO_REVIEW_OUTPUT_REQUIRED")
    packet=read_pinned(args.packet,args.packet_sha256)
    holdout=B.load_holdout(args.holdout,B.HOLDOUT_SHA)
    B.require(not Path(args.key_file).resolve().is_relative_to(Path(args.adapter_dir).resolve()),"MIMO_REVIEW_KEY_IN_CANDIDATE")
    key=read_key(args.key_file)
    bindings=actual_bindings(args)
    if args.mode=="prepare":
        B.require(not any((args.blind,args.blind_sha256,args.scorecard,args.scorecard_sha256)),"MIMO_REVIEW_UNEXPECTED_INPUT")
        result=blind_packet(packet,args.packet_sha256,holdout,key,bindings)
        status="MIMO_BLIND_PACKET_PREPARED_UNREVIEWED"
    else:
        B.require(all((args.blind,args.blind_sha256,args.scorecard,args.scorecard_sha256)),"MIMO_REVIEW_SCORECARD_REQUIRED")
        blind=read_pinned(args.blind,args.blind_sha256)
        review=read_pinned(args.scorecard,args.scorecard_sha256)
        result=summarize(packet,args.packet_sha256,holdout,key,bindings,blind,args.blind_sha256,review,args.scorecard_sha256)
        status=result["status"]
    digest=private_write(output,result)
    print(json.dumps({"status":status,"output_sha256":digest,"benchmark_verified":False,"activated":False}))


if __name__=="__main__":
    try:
        main()
    except (ValueError,OSError) as exc:
        # Never echo model answers, references, private key or local paths.
        code=str(exc)
        print(code if re.fullmatch(r"MIMO_[A-Z0-9_]{1,160}",code) else "MIMO_REVIEW_FAILED",file=sys.stderr)
        sys.exit(1)
