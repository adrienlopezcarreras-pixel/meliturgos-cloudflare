#!/usr/bin/env python3
"""Offline, private, immutable MiMo feedback corpus assembly.

No model calls, no upload, no GPU, no deployment. An independently signed
approval is required before writing a trainer-admissible manifest.
"""
import argparse
import hashlib
import json
import re
import subprocess
import tempfile
import unicodedata
from pathlib import Path

SHA = re.compile(r"sha256:[0-9a-f]{64}\Z")
ID = re.compile(r"[A-Za-z0-9_.:@/-]{1,200}\Z")
GIT = re.compile(r"[a-f0-9]{40}\Z")
KAGGLE_SLUG = re.compile(r"[a-z0-9_-]{1,64}/[a-z0-9_-]{1,100}")
SECRET = re.compile(r"(bearer\s+[a-z0-9._~+/=-]{8,}|\bsk-[a-z0-9_-]{8,}|\bgh[pousr]_[a-z0-9]{12,}|(?:api[_ -]?key|token|password|secret|cookie|otp)\s*[:=]\s*[^\s,;]{6,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)",re.I)
HOLDOUT = "sha256:3b0e49c08c7c6879abe09f25123662aba5da80d040c57783f2e51159d632e492"
MAX_BYTES = 20_000_000

def require(ok, code):
    if not ok: raise ValueError(code)

def sha(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()

def bounded(path, expected=None, limit=MAX_BYTES):
    p=Path(path)
    require(p.is_file() and not p.is_symlink() and 0<p.stat().st_size<=limit,"MIMO_BUNDLE_INPUT_REQUIRED")
    data=p.read_bytes()
    require(len(data)<=limit and (expected is None or (SHA.fullmatch(expected) and sha(data)==expected)),
            "MIMO_BUNDLE_INPUT_DIGEST_MISMATCH")
    return data

def canonical(obj):
    return (json.dumps(obj,ensure_ascii=False,sort_keys=True,separators=(",",":"))+"\n").encode()

def object_load(raw):
    def pairs(xs):
        result={}
        for k,v in xs:
            require(k not in result,"MIMO_BUNDLE_DUPLICATE_KEY")
            result[k]=v
        return result
    return json.loads(raw,object_pairs_hook=pairs)

def lines(raw):
    return [object_load(x) for x in raw.splitlines() if x.strip()]

def normalized(text):
    return re.sub(r"\d+","<n>"," ".join(unicodedata.normalize("NFKC",text).casefold().split()))

def prompt(row):
    messages=row.get("messages")
    require(isinstance(messages,list) and len(messages)>=2 and
            messages[-1].get("role")=="assistant" and messages[-2].get("role")=="user" and
            all(isinstance(m,dict) and set(m)=={"role","content"} and m["role"] in ("system","user","assistant")
                and isinstance(m["content"],str) and m["content"].strip() for m in messages),
            "MIMO_BUNDLE_MESSAGE_SCHEMA")
    return normalized(messages[-2]["content"])

def write_new(path, data):
    with path.open("xb") as file: file.write(data)
    path.chmod(0o600)

def prepare(*, base_train, base_eval, base_manifest, lessons, holdout, pins, output, kaggle_slug, kaggle_version):
    require(isinstance(kaggle_slug,str) and KAGGLE_SLUG.fullmatch(kaggle_slug),"MIMO_BUNDLE_PRIVATE_SLUG_REQUIRED")
    require(type(kaggle_version) is int and kaggle_version > 0,"MIMO_BUNDLE_DATASET_VERSION_REQUIRED")
    tr=bounded(base_train,pins["train"]);ev=bounded(base_eval,pins["eval"])
    sm=bounded(base_manifest,pins["manifest"]);le=bounded(lessons,pins["lessons"])
    ho=bounded(holdout,HOLDOUT,1_000_000)
    manifest=object_load(sm); train=lines(tr); evaluation=lines(ev); candidates=lines(le)
    require(manifest.get("dataset_sha256")==sha(tr) and manifest.get("eval_dataset_sha256")==sha(ev)
         and manifest.get("license_review_passed") is True and manifest.get("eval_license_review_passed") is True
         and isinstance(manifest.get("sources"),list) and manifest["sources"]
         and isinstance(manifest.get("eval_sources"),list) and manifest["eval_sources"],"MIMO_BUNDLE_BASE_NOT_REVIEWED")
    require(len(train)>=50 and len(evaluation)>=5 and 0<len(candidates)<=10000,"MIMO_BUNDLE_ROW_COUNT")
    holdout_obj=object_load(ho)
    require(holdout_obj.get("status")=="FROZEN_EXTERNAL_EVALUATION_ONLY" and len(holdout_obj.get("cases",[]))==48,
            "MIMO_BUNDLE_HOLDOUT_SCHEMA")
    external={normalized(c["prompt"]) for c in holdout_obj["cases"]}
    previous={prompt(r) for r in train}; eval_prompts={prompt(r) for r in evaluation}
    require(not (previous&eval_prompts or previous&external or eval_prompts&external),"MIMO_BUNDLE_BASE_SPLIT_OVERLAP")
    ids=set(); reviews=set(); added=[]; lineage=[]
    for row in candidates:
        require(isinstance(row,dict) and set(row)=={"schema","feedback_id","source_sha","review_id","proof_sha256","synthetic","domain","messages"},
                "MIMO_BUNDLE_REVIEW_SCHEMA")
        fid=row["feedback_id"];rid=row["review_id"];source=row["source_sha"]
        require(row["schema"]=="mel.mimo-synthetic-feedback-lesson/v1" and isinstance(fid,str) and
                re.fullmatch(r"mimo-feedback:[0-9a-f]{64}",fid) and fid not in ids and
                isinstance(rid,str) and ID.fullmatch(rid) and rid not in reviews
                and isinstance(source,str) and (GIT.fullmatch(source) or SHA.fullmatch(source))
                and isinstance(row["proof_sha256"],str) and SHA.fullmatch(row["proof_sha256"])
                and row["synthetic"] is True and isinstance(row["domain"],str) and ID.fullmatch(row["domain"]),
                "MIMO_BUNDLE_REVIEW_PROVENANCE")
        require(isinstance(row["messages"],list) and len(row["messages"])==3
                and [m.get("role") for m in row["messages"]]==["system","user","assistant"],
                "MIMO_BUNDLE_SYNTHETIC_TURN_REQUIRED")
        p=prompt(row)
        require(not any(len(m["content"])>8000 or SECRET.search(m["content"]) for m in row["messages"]),
                "MIMO_BUNDLE_SENSITIVE_CONTENT")
        require(p not in previous and p not in eval_prompts and p not in external,"MIMO_BUNDLE_PROMPT_OVERLAP")
        ids.add(fid);reviews.add(rid);previous.add(p)
        added.append({"id":fid,"domain":row["domain"],"messages":row["messages"]})
        lineage.append({"feedback_id":fid,"review_id":rid,"source_sha":source,"proof_sha256":row["proof_sha256"],
                        "lesson_sha256":sha(canonical(row))})
    # Preserve the reviewed seed bytes and exact evaluation bytes.
    train_bytes=tr + (b"" if tr.endswith(b"\n") else b"\n") + b"".join(canonical(r) for r in added)
    source_digest=sha(canonical(lineage))
    approved={**manifest,"schema":"mel.mimo-feedback-training-manifest/v1",
        "dataset_sha256":sha(train_bytes),"eval_dataset_sha256":sha(ev),
        "sources":[*manifest["sources"],{"id":"MEL-MiMo-synthetic-reviewed-feedback-"+source_digest[7:19],
          "revision":source_digest,"license":"Original synthetic correction exercises; independently reviewed private use only"}],
        "train_examples":len(train)+len(added),"evaluation_examples":len(evaluation),
        "external_holdout_sha256":HOLDOUT,"external_holdout_count":48,
        "license_review_passed":True,"eval_license_review_passed":True,
        "production_qualified":False,"training_authorized_by_task":True,
        "feedback_lineage_sha256":source_digest}
    request={"schema":"mel.mimo-feedback-bundle-authorization/v1","purpose":"PRIVATE_KAGGLE_TRAINING_ONLY",
        "kaggle_dataset_slug":kaggle_slug,"kaggle_dataset_version":kaggle_version,"dataset_sha256":sha(train_bytes),"eval_dataset_sha256":sha(ev),
        "holdout_sha256":HOLDOUT,"base_manifest_sha256":sha(sm),"lessons_sha256":sha(le),
        "lineage_sha256":source_digest,"new_verified_examples":len(added),
        "manifest_sha256":sha(canonical(approved)),"draft_manifest":{**approved,"license_review_passed":False,"training_authorized_by_task":False},
        "scope":{"independent_review_required":True,"license_and_privacy_review_required":True,
                 "no_paid_compute":True,"no_activation":True}}
    out=Path(output)
    require(not out.exists() and out.parent.is_dir(),"MIMO_BUNDLE_OUTPUT_MUST_BE_NEW")
    out.mkdir(mode=0o700)
    write_new(out/"train.jsonl",train_bytes);write_new(out/"eval.jsonl",ev)
    write_new(out/"feedback-lineage.json",canonical(lineage));write_new(out/"approval-request.json",canonical(request))
    # No trainer-admissible manifest exists yet; a request is not an approval.
    return {"status":"DRAFT_PENDING_INDEPENDENT_REVIEW","new_examples":len(added),
            "request_sha256":sha(canonical(request)),"training_authorized":False,"activation_authorized":False}

def authorize(*, folder, signature, public_key, expected_key_sha256, expected_request_sha256):
    folder=Path(folder)
    require(folder.is_dir() and not folder.is_symlink() and not (folder/"manifest.json").exists(),
            "MIMO_BUNDLE_OUTPUT_MUST_BE_NEW")
    raw=bounded(folder/"approval-request.json",expected_request_sha256,2_000_000)
    key=bounded(public_key,expected_key_sha256,64_000)
    sig=bounded(signature,None,64_000)
    require(len(key)>0 and len(sig)>0,"MIMO_BUNDLE_SIGNATURE_REQUIRED")
    request=object_load(raw)
    require(raw==canonical(request) and request.get("schema")=="mel.mimo-feedback-bundle-authorization/v1"
            and request.get("purpose")=="PRIVATE_KAGGLE_TRAINING_ONLY"
            and type(request.get("kaggle_dataset_version")) is int and request["kaggle_dataset_version"]>0
            and isinstance(request.get("kaggle_dataset_slug"),str)
            and KAGGLE_SLUG.fullmatch(request["kaggle_dataset_slug"]),"MIMO_BUNDLE_APPROVAL_SCHEMA")
    # Use a separately pinned independent-review public key. The signer must
    # review the exact request, including privacy/license, proof and destination.
    with tempfile.TemporaryDirectory(prefix="mimo-review-") as tmp:
        work=Path(tmp)
        for name,data in (("public.pem",key),("approval.sig",sig),("request.json",raw)):
            write_new(work/name,data)
        result=subprocess.run(["openssl","dgst","-sha256","-verify",str(work/"public.pem"),
                               "-signature",str(work/"approval.sig"),str(work/"request.json")],
                              capture_output=True,timeout=10)
    require(result.returncode==0,"MIMO_BUNDLE_SIGNATURE_INVALID")
    require(bounded(folder/"approval-request.json",expected_request_sha256,2_000_000)==raw
            and bounded(public_key,expected_key_sha256,64_000)==key and bounded(signature,None,64_000)==sig,
            "MIMO_BUNDLE_SIGNATURE_INPUT_CHANGED")
    bounded(folder/"train.jsonl",request["dataset_sha256"])
    bounded(folder/"eval.jsonl",request["eval_dataset_sha256"])
    bounded(folder/"feedback-lineage.json",request["lineage_sha256"])
    draft=request["draft_manifest"]
    final={**draft,"license_review_passed":True,"training_authorized_by_task":True}
    require(request["holdout_sha256"]==HOLDOUT and request["manifest_sha256"]==sha(canonical(final))
            and draft["dataset_sha256"]==request["dataset_sha256"]
            and draft["eval_dataset_sha256"]==request["eval_dataset_sha256"]
            and draft.get("license_review_passed") is False and draft.get("training_authorized_by_task") is False
            and draft.get("production_qualified") is False
            and request.get("scope")=={"independent_review_required":True,"license_and_privacy_review_required":True,
                 "no_paid_compute":True,"no_activation":True},"MIMO_BUNDLE_APPROVAL_BINDING")
    write_new(folder/"manifest.json",canonical(final))
    return {"status":"INDEPENDENTLY_REVIEWED_PRIVATE_BUNDLE","platform":"KAGGLE",
            "dataset_slug":request["kaggle_dataset_slug"],"dataset_version":request["kaggle_dataset_version"],"manifest_sha256":request["manifest_sha256"],
            "dataset_sha256":request["dataset_sha256"],"eval_dataset_sha256":request["eval_dataset_sha256"],
            "holdout_sha256":HOLDOUT,"new_verified_examples":request["new_verified_examples"],
            "independent_review_verified":True,"private_export_authorized":True,"holdout_separate":True,
            "training_authorized":True,"zero_cost_only":True,"activation_authorized":False,
            "approval_request_sha256":expected_request_sha256,"review_key_sha256":expected_key_sha256}
def main():
    parser=argparse.ArgumentParser(description=__doc__)
    sub=parser.add_subparsers(dest="command",required=True)
    p=sub.add_parser("prepare")
    for x in ("base-train","base-eval","base-manifest","lessons","holdout","output","kaggle-slug",
              "train-sha256","eval-sha256","manifest-sha256","lessons-sha256"): p.add_argument("--"+x,required=True)
    p.add_argument("--kaggle-version",type=int,required=True)
    a=sub.add_parser("authorize")
    for x in ("folder","signature","public-key","expected-key-sha256","expected-request-sha256"): a.add_argument("--"+x,required=True)
    args=vars(parser.parse_args());mode=args.pop("command")
    try:
        if mode=="prepare":
            args["pins"]={k:args.pop(k+"_sha256") for k in ("train","eval","manifest","lessons")}
            result=prepare(**args)
        else: result=authorize(**args)
        print(json.dumps(result,sort_keys=True))
    except (ValueError,OSError,KeyError,TypeError,subprocess.SubprocessError) as e:
        msg=str(e)
        raise SystemExit(msg if re.fullmatch(r"MIMO_BUNDLE_[A-Z0-9_]+",msg) else "MIMO_BUNDLE_FAILED")
if __name__=="__main__": main()
