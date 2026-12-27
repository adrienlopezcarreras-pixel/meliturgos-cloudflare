"""MiMo external-holdout benchmark: local generation, no scoring or activation.

The owner-supplied holdout and independent plan are read-only inputs. A paired
answer packet is not an independent review, a signed receipt or Ollama proof.
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import re
import unicodedata
from collections import Counter
from pathlib import Path

HOLDOUT_SHA = "sha256:3b0e49c08c7c6879abe09f25123662aba5da80d040c57783f2e51159d632e492"
GROUPS = {"code": 24, "logic": 8, "arithmetic": 8, "ops": 8}
CONSENT = "ISOLATED_LOCAL_GPU_BENCHMARK"
MAX_NEW_TOKENS = 256


def require(condition, code):
    if not condition:
        raise ValueError(code)


def sha_bytes(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def sibling(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_holdout(path, expected_sha):
    path = Path(path)
    require(path.is_file() and not path.is_symlink() and 0 < path.stat().st_size <= 1024**2,
            "MIMO_BENCHMARK_HOLDOUT_REQUIRED")
    raw = path.read_bytes()
    require(len(raw) <= 1024**2 and sha_bytes(raw) == expected_sha, "MIMO_BENCHMARK_HOLDOUT_DIGEST_MISMATCH")
    def unique(pairs):
        values = {}
        for key, value in pairs:
            require(key not in values, "MIMO_BENCHMARK_HOLDOUT_DUPLICATE_KEY")
            values[key] = value
        return values
    obj = json.loads(raw, object_pairs_hook=unique)
    require(isinstance(obj, dict) and obj.get("status") == "FROZEN_EXTERNAL_EVALUATION_ONLY"
            and isinstance(obj.get("system"), str) and 0 < len(obj["system"]) <= 4096
            and isinstance(obj.get("cases"), list) and len(obj["cases"]) == sum(GROUPS.values()),
            "MIMO_BENCHMARK_HOLDOUT_SCHEMA")
    ids = set()
    prompts = set()
    groups = Counter()
    for case in obj["cases"]:
        require(isinstance(case, dict) and set(case) == {"id", "group", "prompt", "expected"}
                and all(isinstance(case[k], str) and case[k].strip() and len(case[k]) <= 4096 for k in case)
                and re.fullmatch(r"[A-Za-z0-9_-]{1,96}",case["id"]) is not None
                and case["id"] not in ids and exact_normalize(case["prompt"]) not in prompts,
                "MIMO_BENCHMARK_HOLDOUT_CASE_INVALID")
        ids.add(case["id"])
        prompts.add(exact_normalize(case["prompt"]))
        groups[case["group"]] += 1
    require(dict(groups) == GROUPS, "MIMO_BENCHMARK_HOLDOUT_GROUPS")
    return obj


def exact_normalize(value):
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def normalize(value):
    return re.sub(r"\d+", "<n>", exact_normalize(value))


def verify_separation(holdout, train_rows, eval_rows):
    prompts = {normalize(row["prompt"]) for row in holdout["cases"]}
    for rows in (train_rows, eval_rows):
        overlap = prompts & {normalize(m["content"]) for row in rows
                             for m in row["messages"] if m["role"] == "user"}
        require(not overlap, "MIMO_BENCHMARK_DATASET_OVERLAP")


def checked_inputs(args):
    verify = sibling("verify-mimo-local-artifacts.py")
    train = sibling("train-qwen3-lora.py")
    require(args.mimo_holdout_sha256 == HOLDOUT_SHA, "MIMO_BENCHMARK_FROZEN_HOLDOUT_REQUIRED")
    holdout = load_holdout(args.mimo_holdout, args.mimo_holdout_sha256)
    consistency = verify.verify(args.adapter_dir,args.mimo_expected_plan,args.mimo_expected_plan_sha256)
    plan, plan_digest = verify.json_file(Path(args.mimo_expected_plan))
    require(plan_digest == consistency["expected_plan_sha256"],"MIMO_BENCHMARK_PLAN_CHANGED")
    for path, key in ((args.mimo_train_dataset,"dataset_sha256"),(args.mimo_eval_dataset,"eval_dataset_sha256")):
        path = Path(path)
        require(path.is_file() and not path.is_symlink() and train.sha256(path)==plan[key],
                "MIMO_BENCHMARK_DATASET_DIGEST_MISMATCH")
    rows = train.read_corpus(Path(args.mimo_train_dataset))
    eval_rows = train.read_corpus(Path(args.mimo_eval_dataset),minimum=5)
    require(len(rows)==plan["train_examples"] and len(eval_rows)==plan["evaluation_examples"]
            and train.sha256(Path(args.mimo_train_dataset))==plan["dataset_sha256"]
            and train.sha256(Path(args.mimo_eval_dataset))==plan["eval_dataset_sha256"],
            "MIMO_BENCHMARK_DATASET_CHANGED")
    verify_separation(holdout,rows,eval_rows)
    require(args.mimo_snapshot_manifest_sha256==plan["snapshot_manifest_sha256"],
            "MIMO_BENCHMARK_SNAPSHOT_PLAN_MISMATCH")
    files = train.load_mimo_snapshot_manifest(args.mimo_snapshot_manifest,args.mimo_snapshot_manifest_sha256)
    snapshot = train.verify_mimo_snapshot(args.base_model_path,files)
    require(snapshot["snapshot_verified_files"]==plan["snapshot_files"]
            and snapshot["snapshot_verified_bytes"]==plan["snapshot_bytes"],
            "MIMO_BENCHMARK_SNAPSHOT_PLAN_MISMATCH")
    return holdout,plan,consistency,train,verify


def collect_answers(holdout, generate):
    rows = []
    for case in holdout["cases"]:
        # Never pass the expected answer or the reference grade to inference.
        answer, tokens = generate(holdout["system"],case["prompt"])
        require(isinstance(answer,str) and answer.strip() and len(answer)<=65536
                and type(tokens) is int and 0<tokens<=MAX_NEW_TOKENS,"MIMO_BENCHMARK_RESPONSE_INVALID")
        rows.append({"id":case["id"],"group":case["group"],"answer":answer,
                     "answer_sha256":sha_bytes(answer.encode("utf-8")),"generated_tokens":tokens,
                     "token_limit_reached":tokens==MAX_NEW_TOKENS})
    return rows


def review_packet(holdout,plan,consistency,baseline,candidate):
    wanted=[(c["id"],c["group"]) for c in holdout["cases"]]
    require(all([(r["id"],r["group"]) for r in rows]==wanted for rows in (baseline,candidate)),
            "MIMO_BENCHMARK_INCOMPLETE_PAIR")
    return {"schema":"mel.mimo-external-benchmark/v1","status":"MIMO_PAIRED_ANSWERS_UNREVIEWED",
            "expected_plan_sha256":consistency["expected_plan_sha256"],
            "snapshot_manifest_sha256":consistency["snapshot_manifest_sha256"],
            "adapter_sha256":consistency["adapter_sha256"],
            "training_evidence_sha256":consistency["training_evidence_sha256"],
            "holdout_sha256":HOLDOUT_SHA,"trainer_sha256":plan.get("trainer_sha256"),
            "benchmark_runner_sha256":sha_bytes(Path(__file__).read_bytes()),
            "benchmark_entry_sha256":sha_bytes(Path(__file__).with_name("run-local-lora-impact.py").read_bytes()),
            "dataset_sha256":plan.get("dataset_sha256"),"eval_dataset_sha256":plan.get("eval_dataset_sha256"),
            "base_model":plan["base_model"],"base_revision":plan["base_revision"],
            "compute_profile":plan["compute_profile"],"seed":plan["seed"],
            "max_input_tokens":plan["max_length"],"max_new_tokens":MAX_NEW_TOKENS,"do_sample":False,
            "cases":len(wanted),"numeric_template_count":len({normalize(c["prompt"]) for c in holdout["cases"]}),
            "semantic_separation_verified":False,"baseline":baseline,"candidate":candidate,"raw_responses_persisted":True,
            "benchmark_verified":False,"independent_review_verified":False,"physical_training_verified":False,
            "gpu_qualified":False,"ollama_compatibility_verified":False,"registry_admitted":False,
            "activation_qualified":False,"activated":False}


def real_generation(args,holdout,plan,train):
    # Refuse before importing or touching the GPU when explicit approval is absent.
    require(args.mimo_gpu_consent==CONSENT,"MIMO_BENCHMARK_GPU_CONSENT_REQUIRED")
    os.environ.update({"HF_HUB_OFFLINE":"1","TRANSFORMERS_OFFLINE":"1","HF_DATASETS_OFFLINE":"1"})
    import torch
    from peft import PeftModel
    from transformers import AutoTokenizer,BitsAndBytesConfig,Qwen3_5ForConditionalGeneration
    require(torch.cuda.is_available() and torch.cuda.device_count()==1
            and os.environ.get("WORLD_SIZE","1")=="1"
            and os.environ.get("LOCAL_RANK","-1") in ("-1","0"),"MIMO_BENCHMARK_SINGLE_GPU_REQUIRED")
    if plan["compute_profile"]=="t4-fp16-experimental":
        train.t4_gpu_preflight(torch)
        dtype=torch.float16
    else:
        require(torch.cuda.is_bf16_supported(),"MIMO_BENCHMARK_BF16_REQUIRED")
        require(torch.cuda.mem_get_info(0)[0]>=10*1024**3,"MIMO_INSUFFICIENT_FREE_GPU_MEMORY")
        dtype=torch.bfloat16
    tokenizer=AutoTokenizer.from_pretrained(args.base_model_path,local_files_only=True,trust_remote_code=False)
    if tokenizer.pad_token_id is None:
        tokenizer.pad_token=tokenizer.eos_token
    require(tokenizer.pad_token_id is not None,"MIMO_BENCHMARK_PAD_TOKEN_REQUIRED")
    quant=BitsAndBytesConfig(load_in_4bit=True,bnb_4bit_quant_type="nf4",
        bnb_4bit_use_double_quant=True,bnb_4bit_compute_dtype=dtype)
    torch.manual_seed(plan["seed"])
    model=Qwen3_5ForConditionalGeneration.from_pretrained(args.base_model_path,local_files_only=True,
        trust_remote_code=False,device_map={"":0},torch_dtype=dtype,quantization_config=quant).eval()
    def require_cuda_model(current):
        parameters=list(current.parameters())
        require(bool(parameters) and all(p.device.type=="cuda" and p.device.index==0 for p in parameters),
                "MIMO_BENCHMARK_OFFLOAD_REFUSED")
    require_cuda_model(model)
    def generate(current,system,prompt):
        rendered=tokenizer.apply_chat_template([{"role":"system","content":system},{"role":"user","content":prompt}],
            tokenize=False,add_generation_prompt=True)
        encoded=tokenizer(rendered,return_tensors="pt",add_special_tokens=False,truncation=False)
        size=encoded["input_ids"].shape[-1]
        require(0<size<=plan["max_length"],"MIMO_BENCHMARK_PROMPT_TOO_LONG")
        encoded={k:v.to("cuda:0") for k,v in encoded.items()}
        with torch.inference_mode():
            result=current.generate(**encoded,do_sample=False,max_new_tokens=MAX_NEW_TOKENS,pad_token_id=tokenizer.pad_token_id)
        generated=result[0,size:]
        return tokenizer.decode(generated,skip_special_tokens=True),int(generated.shape[0])
    baseline=collect_answers(holdout,lambda s,p:generate(model,s,p))
    torch.manual_seed(plan["seed"])
    adapter=PeftModel.from_pretrained(model,args.adapter_dir,is_trainable=False,local_files_only=True).eval()
    require_cuda_model(adapter)
    candidate=collect_answers(holdout,lambda s,p:generate(adapter,s,p))
    return baseline,candidate


def run_mimo(args):
    for key in ("mimo_holdout","mimo_holdout_sha256","mimo_expected_plan","mimo_expected_plan_sha256",
                "mimo_train_dataset","mimo_eval_dataset","mimo_snapshot_manifest","mimo_snapshot_manifest_sha256"):
        require(getattr(args,key,None),"MIMO_BENCHMARK_INPUT_REQUIRED:"+key)
    if not args.mimo_preflight_only:
        require(args.mimo_gpu_consent==CONSENT,"MIMO_BENCHMARK_GPU_CONSENT_REQUIRED")
    output=Path(args.output)
    require(not output.exists() and not output.is_symlink() and output.parent.is_dir()
            and all(not output.resolve().is_relative_to(Path(p).resolve()) for p in (args.base_model_path,args.adapter_dir)),
            "MIMO_BENCHMARK_OUTPUT_MUST_BE_NEW_AND_SEPARATE")
    holdout,plan,consistency,train,verify=checked_inputs(args)
    if args.mimo_preflight_only:
        print(json.dumps({"status":"MIMO_BENCHMARK_INPUTS_VALIDATED_UNRUN","cases":len(holdout["cases"]),
                          "numeric_template_count":len({normalize(c["prompt"]) for c in holdout["cases"]}),
                          "semantic_separation_verified":False,"benchmark_verified":False,"activated":False}))
        return 0
    baseline,candidate=real_generation(args,holdout,plan,train)
    require(verify.verify(args.adapter_dir,args.mimo_expected_plan,args.mimo_expected_plan_sha256)==consistency,
            "MIMO_BENCHMARK_ADAPTER_CHANGED")
    packet=review_packet(holdout,plan,consistency,baseline,candidate)
    # Write only a complete paired packet; no answer text appears in stdout.
    raw=(json.dumps(packet,ensure_ascii=False,indent=2)+"\n").encode("utf-8")
    fd=os.open(output,os.O_WRONLY|os.O_CREAT|os.O_EXCL|getattr(os,"O_NOFOLLOW",0),0o600)
    with os.fdopen(fd,"wb") as stream:
        stream.write(raw)
    print(json.dumps({"status":packet["status"],"cases":packet["cases"],"packet_sha256":sha_bytes(raw),
                      "benchmark_verified":False,"activated":False}))
    return 0
