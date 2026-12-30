#!/usr/bin/env python3
"""Read-only, offline validation of a MiMo pilot artifact against an independent dry-run plan.

A successful result attests only byte/structure consistency, never the truth of
trainer-supplied GPU telemetry, custody, a real optimizer event or authorization.
"""
import argparse
from array import array
import hashlib
import json
import math
import os
import re
import struct
import sys
from pathlib import Path

SHA = re.compile(r"sha256:[0-9a-f]{64}")
TARGET = re.compile(r"(?:[a-zA-Z0-9_]+\.)*language_model\.layers\.\d+\.self_attn\.(q_proj|v_proj)")
MAX_JSON = 4 * 1024 * 1024
MAX_WEIGHTS = 1024 * 1024 * 1024
MIMO_MODEL = "XiaomiMiMo/MiMo-V2.6-Distill-Qwen-9B"
MIMO_REVISION = "1f09ddcc1a0ea45751ae0dfe2af20d533168c46f"
RUNTIME_MODEL = "mimo-v2.6:9b-q4_K_M"
RUNTIME_DIGEST = "sha256:cc58eacf0e3e4a96556657fe6f29c80ca38401bf242eec83f4eee074dd02bc86"


def check(ok, code):
    if not ok:
        raise ValueError(code)


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(chunk)
    return "sha256:" + h.hexdigest()


def pairs_unique(pairs):
    result = {}
    for key, value in pairs:
        check(key not in result, "MIMO_ARTIFACT_DUPLICATE_JSON_KEY")
        result[key] = value
    return result


def decode(raw):
    obj = json.loads(raw, object_pairs_hook=pairs_unique,
                     parse_constant=lambda _: check(False, "MIMO_ARTIFACT_NONFINITE_JSON"))
    check(isinstance(obj, dict), "MIMO_ARTIFACT_OBJECT_REQUIRED")
    return obj


def regular(path):
    check(not path.is_symlink() and path.is_file(), "MIMO_ARTIFACT_FILE_REQUIRED:" + path.name)
    return path


def json_file(path):
    path = regular(path)
    check(0 < path.stat().st_size <= MAX_JSON, "MIMO_ARTIFACT_JSON_SIZE:" + path.name)
    raw = path.read_bytes()
    check(len(raw) <= MAX_JSON, "MIMO_ARTIFACT_JSON_SIZE:" + path.name)
    return decode(raw), "sha256:" + hashlib.sha256(raw).hexdigest()


def integer(value, low, high):
    return type(value) is int and low <= value <= high


def sha(value):
    return isinstance(value, str) and SHA.fullmatch(value) is not None


def number(value):
    return type(value) in (int, float) and math.isfinite(value) and value >= 0


def verify_adapter_config(config, proof):
    targets = proof.get("target_modules")
    check(isinstance(targets, list) and 0 < len(targets) <= 1024
          and all(isinstance(t, str) and TARGET.fullmatch(t) for t in targets)
          and len(set(targets)) == len(targets)
          and {t.rsplit(".", 1)[-1] for t in targets} == {"q_proj", "v_proj"},
          "MIMO_ARTIFACT_TARGET_SCOPE")
    found = config.get("target_modules")
    check(isinstance(found, list) and all(isinstance(t, str) for t in found)
          and len(found) == len(targets) and set(found) == set(targets),
          "MIMO_ARTIFACT_CONFIG_TARGET_MISMATCH")
    check(config.get("peft_type") == "LORA" and config.get("task_type") == "CAUSAL_LM"
          and config.get("bias") == "none"
          and type(config.get("r")) is int and config["r"] == proof["rank"]
          and type(config.get("lora_alpha")) is int and config["lora_alpha"] == proof["alpha"]
          and not config.get("modules_to_save") and not config.get("rank_pattern")
          and not config.get("alpha_pattern") and not config.get("use_dora")
          and not config.get("use_rslora") and not config.get("lora_bias")
          and not config.get("target_parameters"), "MIMO_ARTIFACT_CONFIG_SCOPE")
    return set(targets)


def verify_safetensor_header(path, targets, rank):
    """Check that the header describes only paired FP32 q/v LoRA matrices."""
    with regular(path).open("rb") as f:
        before = os.fstat(f.fileno())
        size = before.st_size
        check(8 < size <= MAX_WEIGHTS, "MIMO_ARTIFACT_TENSOR_SIZE")
        prefix = f.read(8)
        check(len(prefix) == 8, "MIMO_ARTIFACT_TENSOR_HEADER")
        length = struct.unpack("<Q", prefix)[0]
        check(2 <= length <= MAX_JSON and length + 8 < size, "MIMO_ARTIFACT_TENSOR_HEADER")
        raw_header = f.read(length)
        check(len(raw_header) == length, "MIMO_ARTIFACT_TENSOR_HEADER")
        header = decode(raw_header)
        weights_hash = hashlib.sha256(prefix + raw_header)
        count = 0
        for data in iter(lambda: f.read(1024 * 1024), b""):
            weights_hash.update(data)
            count += len(data)
            check(count <= size - length - 8 and len(data) % 4 == 0,
                  "MIMO_ARTIFACT_TENSOR_SIZE")
            words = array("I")
            check(words.itemsize == 4, "MIMO_ARTIFACT_PLATFORM_UNSUPPORTED")
            words.frombytes(data)
            if sys.byteorder != "little":
                words.byteswap()
            check(not any((word & 0x7f800000) == 0x7f800000 for word in words),
                  "MIMO_ARTIFACT_TENSOR_NONFINITE")
        after = os.fstat(f.fileno())
        current = regular(path).stat()
        identity = lambda st: (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)
        check(identity(before) == identity(after) == identity(current) and count == size-length-8,
              "MIMO_ARTIFACT_CHANGED_DURING_READ")
    meta = header.pop("__metadata__", {})
    check(isinstance(meta, dict) and all(isinstance(v, str) for v in meta.values()),
          "MIMO_ARTIFACT_TENSOR_METADATA")
    check(len(header) == 2 * len(targets), "MIMO_ARTIFACT_TENSOR_COUNT")
    ranges = []
    observed = set()
    for name, info in header.items():
        match = re.fullmatch(r"base_model\.model\.(.+)\.lora_([AB])\.weight", name)
        check(match is not None and match[1] in targets and isinstance(info, dict),
              "MIMO_ARTIFACT_TENSOR_SCOPE")
        target, side = match.groups()
        shape, offsets = info.get("shape"), info.get("data_offsets")
        check(info.get("dtype") == "F32" and isinstance(shape, list) and len(shape) == 2
              and all(integer(v, 1, 1000000) for v in shape)
              and shape[0 if side == "A" else 1] == rank
              and isinstance(offsets, list) and len(offsets) == 2
              and all(integer(v, 0, size) for v in offsets)
              and offsets[1] - offsets[0] == 4 * shape[0] * shape[1],
              "MIMO_ARTIFACT_TENSOR_SHAPE")
        observed.add((target, side))
        ranges.append(tuple(offsets))
    check(observed == {(t, side) for t in targets for side in "AB"}, "MIMO_ARTIFACT_TENSOR_PAIRS")
    end = 0
    for a, b in sorted(ranges):
        check(a == end and b > a, "MIMO_ARTIFACT_TENSOR_OFFSETS")
        end = b
    check(end == size - length - 8, "MIMO_ARTIFACT_TENSOR_SIZE")
    return "sha256:" + weights_hash.hexdigest()


def verify(folder, plan_path, expected_plan_sha):
    folder, plan_path = Path(folder), Path(plan_path)
    check(folder.is_dir() and not folder.is_symlink(), "MIMO_ARTIFACT_FOLDER_REQUIRED")
    check(not plan_path.resolve().is_relative_to(folder.resolve()), "MIMO_INDEPENDENT_PLAN_REQUIRED")
    plan, plan_digest = json_file(plan_path)
    check(sha(expected_plan_sha) and plan_digest == expected_plan_sha, "MIMO_PLAN_DIGEST_MISMATCH")
    id_fields = {
        "model_profile": "mimo", "base_model": MIMO_MODEL, "base_revision": MIMO_REVISION,
        "runtime_model": RUNTIME_MODEL, "runtime_model_digest": RUNTIME_DIGEST,
        "origin_model": "Qwen/Qwen3.5-9B", "training_mode": "qlora-4bit-nf4",
        "target_modules_policy": "language_model_self_attention_q_v_only",
        "labels_policy": "final_assistant_only", "local_files_only": True,
        "resumes_other_adapter": False, "gpu_qualified": False, "activation_qualified": False,
        "promoted": False, "activated": False,
    }
    check(plan.get("status") == "TRAINING_PLAN_VALIDATED_UNTRAINED"
          and all(type(plan.get(k)) is type(v) and plan[k] == v for k, v in id_fields.items()),
          "MIMO_PLAN_IDENTITY_MISMATCH")
    for field in ("dataset_sha256", "eval_dataset_sha256", "source_manifest_sha256", "trainer_sha256","snapshot_manifest_sha256"):
        check(sha(plan.get(field)), "MIMO_PLAN_PROVENANCE:" + field)
    check(plan["trainer_sha256"] == digest(Path(__file__).with_name("train-qwen3-lora.py")),
          "MIMO_PLAN_TRAINER_MISMATCH")
    check(plan["dataset_sha256"] != plan["eval_dataset_sha256"], "MIMO_PLAN_DATASET_OVERLAP")
    for key, low, high in (("train_examples",50,25000000),("evaluation_examples",5,25000000),
                           ("rank",1,16),("alpha",1,1024),("max_length",128,512),
                           ("source_count",1,250000),("eval_source_count",1,250000),
                           ("seed",0,2**32-1),("snapshot_files",4,4096),("snapshot_bytes",1,64*1024**3)):
        check(integer(plan.get(key),low,high),"MIMO_PLAN_PARAMETER:" + key)
    multi = plan.get("experimental_kaggle_multistep") is True
    if multi:
        check(plan.get("compute_profile") == "t4-fp16-experimental"
              and plan.get("execution_scope") == "ISOLATED_KAGGLE_T4_EXPERIMENT_ONLY"
              and plan.get("provider_attested") is False and plan.get("zero_cost_attested") is False,
              "MIMO_PLAN_KAGGLE_EXPERIMENT_SCOPE")
    else:
        check(not any(k in plan for k in ("experimental_kaggle_multistep", "execution_scope",
                                           "provider_attested", "zero_cost_attested")),
              "MIMO_PLAN_KAGGLE_EXPERIMENT_SCOPE")
    check(type(plan.get("max_steps")) is int and (2 <= plan["max_steps"] <= 32 if multi else plan["max_steps"] == 1)
          and type(plan.get("examples")) is int and plan["examples"] == plan["train_examples"]
          and type(plan.get("validation_examples")) is int and plan["validation_examples"] == plan["evaluation_examples"]
          and number(plan.get("learning_rate")) and 1e-7 <= plan["learning_rate"] <= 1e-3,
          "MIMO_PLAN_PILOT_REQUIRED")
    t4 = plan.get("compute_profile") == "t4-fp16-experimental"
    check(plan.get("compute_profile") in ("bf16","t4-fp16-experimental")
          and plan.get("experimental_only") is t4
          and type(plan.get("gradient_accumulation_steps")) is int
          and plan["gradient_accumulation_steps"] == (1 if t4 else 8), "MIMO_PLAN_COMPUTE_PROFILE")
    proof, evidence_digest = json_file(folder / "training-evidence.json")
    check(proof.get("status") == "TRAINED_UNBENCHMARKED", "MIMO_TRAINER_RECEIPT_REQUIRED")
    check(all(k in proof and type(proof[k]) is type(v) and proof[k] == v
              for k,v in plan.items() if k != "status"), "MIMO_RECEIPT_PLAN_MISMATCH")
    check(proof.get("snapshot_integrity_observed") is True
          and type(proof.get("snapshot_verified_files")) is int
          and proof["snapshot_verified_files"] == plan["snapshot_files"]
          and type(proof.get("snapshot_verified_bytes")) is int
          and proof["snapshot_verified_bytes"] == plan["snapshot_bytes"],
          "MIMO_RECEIPT_SNAPSHOT_UNPROVEN")
    check(proof.get("training_step_observed") is True
          and type(proof.get("steps_executed")) is int and proof["steps_executed"] == plan["max_steps"]
          and proof.get("optimizer_update_observed") is True
          and proof.get("optimizer_step_skipped") is False
          and sha(proof.get("adapter_before_sha256")) and sha(proof.get("adapter_after_sha256"))
          and proof["adapter_before_sha256"] != proof["adapter_after_sha256"]
          and proof.get("ollama_adapter_compatibility") == "UNVERIFIED","MIMO_RECEIPT_UPDATE_UNPROVEN")
    if multi:
        chain = proof.get("optimizer_step_chain")
        check(isinstance(chain, list) and len(chain) == plan["max_steps"]
              and proof.get("finite_nonzero_gradients_observed") is True, "MIMO_RECEIPT_T4_STEP_CHAIN")
        previous = proof["adapter_before_sha256"]
        for index, row in enumerate(chain, 1):
            check(isinstance(row, dict) and set(row) == {"step", "before_sha256", "after_sha256",
                    "finite_nonzero_gradients", "optimizer_step_skipped"}
                  and type(row["step"]) is int and row["step"] == index
                  and row["before_sha256"] == previous and sha(row["after_sha256"])
                  and row["after_sha256"] != previous and row["finite_nonzero_gradients"] is True
                  and row["optimizer_step_skipped"] is False, "MIMO_RECEIPT_T4_STEP_CHAIN")
            previous = row["after_sha256"]
        check(previous == proof["adapter_after_sha256"], "MIMO_RECEIPT_T4_STEP_CHAIN")
    check(proof.get("cuda_available") is True and proof.get("backend") in ("rocm","cuda")
          and isinstance(proof.get("gpu_name"), str) and proof["gpu_name"].strip()
          and integer(proof.get("peak_cuda_memory_mb"),1,1024*1024)
          and all(number(proof.get(k)) for k in ("train_loss","baseline_eval_loss","trained_eval_loss")),
          "MIMO_RECEIPT_GPU_FIELDS_INCOMPLETE")
    gpu = proof.get("gpu_preflight")
    check(isinstance(gpu,dict) and isinstance(gpu.get("gpu_name"),str)
          and gpu["gpu_name"].upper() == proof["gpu_name"].strip().upper()
          and integer(gpu.get("free_gpu_bytes"),10*1024**3,1024**5)
          and integer(gpu.get("total_gpu_bytes"),gpu["free_gpu_bytes"],1024**5),
          "MIMO_RECEIPT_GPU_PREFLIGHT_UNPROVEN")
    check(gpu.get("backend") == proof["backend"]
          and all(gpu.get(k) is True for k in ("nf4_double_quant_observed","nf4_forward_observed","nf4_backward_observed"))
          and all(isinstance(gpu.get(k),str) and gpu[k].strip() for k in ("torch_version","bitsandbytes_version")),
          "MIMO_RECEIPT_NF4_KERNEL_PREFLIGHT_UNPROVEN")
    if t4:
        check(proof["backend"] == "cuda" and gpu["gpu_name"].upper() in ("TESLA T4","NVIDIA T4","T4")
              and gpu.get("fp16_kernel_observed") is True and gpu.get("compute_capability") == [7,5],
              "MIMO_RECEIPT_T4_PREFLIGHT_UNPROVEN")
    else:
        check(gpu.get("bf16_supported") is True,"MIMO_RECEIPT_BF16_PREFLIGHT_UNPROVEN")
    config, config_digest = json_file(folder / "adapter_config.json")
    check(config_digest == proof.get("adapter_config_sha256"), "MIMO_ARTIFACT_CONFIG_DIGEST_MISMATCH")
    targets = verify_adapter_config(config,proof)
    weights = regular(folder / "adapter_model.safetensors")
    weights_digest = verify_safetensor_header(weights,targets,proof["rank"])
    check(weights_digest == proof.get("adapter_sha256"), "MIMO_ARTIFACT_ADAPTER_DIGEST_MISMATCH")
    return {"status":"MIMO_ARTIFACT_BYTES_MATCH_PLAN_UNATTESTED","model_profile":"mimo",
            "expected_plan_sha256":plan_digest,"trainer_sha256":plan["trainer_sha256"],
            "training_evidence_sha256":evidence_digest,"adapter_sha256":proof["adapter_sha256"],
            "snapshot_manifest_sha256":plan["snapshot_manifest_sha256"],"snapshot_independently_attested":False,
            "adapter_config_sha256":config_digest,"tensor_scope_checked":True,
            "artifact_consistency_verified":True,"physical_training_verified":False,
            "independent_attestation_verified":False,"gpu_qualified":False,
            "benchmark_verified":False,"ollama_compatibility_verified":False,
            "registry_admitted":False,"activation_qualified":False,"promoted":False,"activated":False}


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder")
    parser.add_argument("--expected-plan",required=True)
    parser.add_argument("--expected-plan-sha256",required=True)
    args=parser.parse_args()
    try:
        print(json.dumps(verify(args.folder,args.expected_plan,args.expected_plan_sha256),sort_keys=True))
    except (ValueError,OSError) as exc:
        raise SystemExit(str(exc)) from exc
