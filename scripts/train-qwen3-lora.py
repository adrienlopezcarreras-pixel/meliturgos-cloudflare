#!/usr/bin/env python3
"""MEL QLoRA trainer: pinned Qwen3 or MiMo profile, evidence-first, never promotes a model.

GPU dependencies are lazy-imported, so --dry-run validates the dataset on CPU.
This entrypoint never loads or modifies Mistral checkpoints. It requires a
reviewed dataset manifest with an exact SHA-256 before starting a GPU job.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import random
import re
import unicodedata
from pathlib import Path

# Owner decision 31/10: free Kaggle GPUs cannot abliterate a 14B model (needs
# >=40 GB). Train on Maxime Labonne's published abliteration of Qwen3-14B
# (Apache-2.0), pinned to an immutable revision.
BASE_MODEL = "mlabonne/Qwen3-14B-abliterated"
BASE_REVISION = "9d8db58cddb750e732cd2179fa504e8830b733ce"
ORIGIN_MODEL = "Qwen/Qwen3-14B"
ROLES = {"system", "user", "assistant"}
MIN_ROWS = 50
MIMO_MODEL = "XiaomiMiMo/MiMo-V2.6-Distill-Qwen-9B"
# Ollama's license blob identifies this exact upstream snapshot.
MIMO_REVISION = "1f09ddcc1a0ea45751ae0dfe2af20d533168c46f"
MIMO_RUNTIME = "mimo-v2.6:9b-q4_K_M"
MIMO_RUNTIME_DIGEST = "sha256:cc58eacf0e3e4a96556657fe6f29c80ca38401bf242eec83f4eee074dd02bc86"
MIMO_TARGET_RE = re.compile(r"(?:^|\.)language_model\.layers\.\d+\.self_attn\.(q_proj|v_proj)$")


def mimo_target_modules(names):
    targets = sorted({name for name in names if MIMO_TARGET_RE.search(name)})
    if not targets or {name.rsplit(".", 1)[-1] for name in targets} != {"q_proj", "v_proj"}:
        raise ValueError("MIMO_LANGUAGE_ATTENTION_TARGETS_UNVERIFIED")
    return targets


def prompt_fingerprint(row):
    # Detect repeated user requests even if the answer/system prompt differs.
    normalized = [unicodedata.normalize("NFKC", m["content"]).casefold().split()
                  for m in row["messages"] if m["role"] == "user"]
    return json.dumps(normalized, ensure_ascii=False)


def encode_mimo_example(tokenizer, item, max_length):
    # Train only the final assistant completion, never owner/system instructions.
    messages = item["messages"]
    if messages[-1]["role"] != "assistant" or messages[-2]["role"] != "user":
        raise ValueError("MIMO_FINAL_USER_ASSISTANT_PAIR_REQUIRED")
    def tokens(part, generate):
        ids = tokenizer.apply_chat_template(part, tokenize=True,
            add_generation_prompt=generate, enable_thinking=False, return_dict=False)
        if not isinstance(ids, list) or not ids or any(type(x) is not int for x in ids):
            raise ValueError("MIMO_CHAT_TEMPLATE_TOKEN_IDS_REQUIRED")
        return ids
    prefix = tokens(messages[:-1], True)
    full = tokens(messages, False)
    if full[:len(prefix)] != prefix or len(full) <= len(prefix):
        raise ValueError("MIMO_CHAT_TEMPLATE_PREFIX_MISMATCH")
    if len(full) > max_length:
        raise ValueError("MIMO_SEQUENCE_TOO_LONG_NO_TRUNCATION")
    return {"input_ids": full, "attention_mask": [1] * len(full),
            "labels": [-100] * len(prefix) + full[len(prefix):]}


def sha256(path: Path) -> str:
    hasher = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            hasher.update(block)
    return "sha256:" + hasher.hexdigest()


def read_corpus(path: Path, minimum=MIN_ROWS):
    rows = []
    seen = set()
    with path.open("r", encoding="utf-8") as handle:
        for line_no, raw in enumerate(handle, 1):
            if not raw.strip():
                continue
            if len(raw) > 131072:
                raise ValueError(f"QWEN_DATA_ROW_TOO_LARGE:{line_no}")
            try:
                data = json.loads(raw)
            except json.JSONDecodeError as exc:
                raise ValueError(f"QWEN_DATA_INVALID_JSON:{line_no}") from exc
            messages = data.get("messages") if isinstance(data, dict) else None
            if not isinstance(messages, list) or len(messages) < 2 or len(messages) > 40:
                raise ValueError(f"QWEN_DATA_INVALID_MESSAGES:{line_no}")
            if any(not isinstance(m, dict) or m.get("role") not in ROLES
                   or not isinstance(m.get("content"), str) or not m["content"].strip()
                   or len(m["content"]) > 32000 for m in messages):
                raise ValueError(f"QWEN_DATA_INVALID_ROLE_OR_TEXT:{line_no}")
            if not any(m["role"] == "user" for m in messages) or not any(
                    m["role"] == "assistant" for m in messages):
                raise ValueError(f"QWEN_DATA_MISSING_USER_OR_ASSISTANT:{line_no}")
            canonical = [{"role": m["role"], "content": m["content"]} for m in messages]
            fingerprint = hashlib.sha256(json.dumps(canonical, sort_keys=True,
                                                     ensure_ascii=False).encode("utf-8")).hexdigest()
            if fingerprint in seen:
                continue
            seen.add(fingerprint)
            rows.append({"messages": canonical})
    if len(rows) < minimum:
        raise ValueError(f"QWEN_DATA_TOO_SMALL:{len(rows)}:{minimum}")
    return rows


def validate_manifest(path: Path, dataset_digest: str):
    manifest = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(manifest, dict) or manifest.get("dataset_sha256") != dataset_digest:
        raise ValueError("QWEN_DATASET_DIGEST_MISMATCH")
    if manifest.get("license_review_passed") is not True:
        raise ValueError("QWEN_DATASET_LICENSE_REVIEW_REQUIRED")
    sources = manifest.get("sources")
    if not isinstance(sources, list) or not sources:
        raise ValueError("QWEN_DATASET_SOURCES_REQUIRED")
    for src in sources:
        if not isinstance(src, dict) or not isinstance(src.get("id"), str) or not src["id"].strip() \
                or not isinstance(src.get("revision"), str) or not src["revision"].strip() \
                or not isinstance(src.get("license"), str) or not src["license"].strip():
            raise ValueError("QWEN_DATASET_SOURCE_PROVENANCE_REQUIRED")
    return manifest


def validate_t4_experiment(args):
    if args.mimo_compute_profile == "bf16":
        return False
    if args.model_profile != "mimo":
        raise ValueError("MIMO_T4_REQUIRES_MIMO_PROFILE")
    if args.max_steps != 1 or args.max_length > 512 or args.rank > 16:
        raise ValueError("MIMO_T4_ONE_STEP_PILOT_LIMIT")
    return True


def t4_gpu_preflight(torch):
    # Never combine two T4s into an imaginary contiguous pool.
    if (torch.version.hip or torch.cuda.device_count() != 1
            or os.environ.get("WORLD_SIZE", "1") != "1"
            or os.environ.get("LOCAL_RANK", "-1") not in {"-1", "0"}):
        raise RuntimeError("MIMO_T4_SINGLE_CUDA_DEVICE_REQUIRED")
    name = torch.cuda.get_device_name(0).strip().upper()
    if name not in {"TESLA T4", "NVIDIA T4", "T4"} or torch.cuda.get_device_capability(0) != (7, 5):
        raise RuntimeError("MIMO_T4_EXACT_DEVICE_REQUIRED")
    free, total = torch.cuda.mem_get_info(0)
    if free < 10 * 1024**3:
        raise RuntimeError("MIMO_INSUFFICIENT_FREE_GPU_MEMORY")
    x = torch.ones((16, 16), dtype=torch.float16, device="cuda:0")
    y = x @ x
    torch.cuda.synchronize()
    if y[0, 0].item() != 16.0:
        raise RuntimeError("MIMO_T4_FP16_KERNEL_TEST_FAILED")
    del x, y
    return {"gpu_name": name, "compute_capability": [7, 5],
            "free_gpu_bytes": free, "total_gpu_bytes": total,
            "fp16_kernel_observed": True}


def trainable_fingerprint(model, torch, *, t4=True):
    """Fingerprint actual finite FP32 LoRA tensors, not global_step alone."""
    prefix = "MIMO_T4" if t4 else "MIMO"
    h = hashlib.sha256()
    count = 0
    for name, parameter in sorted(model.named_parameters(), key=lambda pair: pair[0]):
        if not parameter.requires_grad:
            continue
        if ".lora_" not in name or parameter.dtype != torch.float32:
            raise RuntimeError(prefix + "_FP32_LORA_REQUIRED")
        value = parameter.detach().to("cpu").contiguous()
        if not bool(torch.isfinite(value).all().item()):
            raise RuntimeError(prefix + "_NONFINITE_ADAPTER")
        h.update(json.dumps([name, list(value.shape)], ensure_ascii=False).encode("utf-8"))
        h.update(value.numpy().tobytes())
        count += 1
    if not count:
        raise RuntimeError(prefix + "_NO_TRAINABLE_ADAPTER")
    return "sha256:" + h.hexdigest()


def validate_t4_update(before, after, global_step, skipped):
    if global_step != 1 or skipped is not False or before == after:
        raise RuntimeError("MIMO_T4_OPTIMIZER_UPDATE_NOT_PROVED")


def validate_mimo_update(before, after, global_step, skipped, expected_steps):
    """A step counter alone is not evidence that an adapter was changed."""
    if (type(global_step) is not int or type(expected_steps) is not int
            or expected_steps < 1 or global_step != expected_steps
            or skipped is not False
            or any(not isinstance(value, str) or not re.fullmatch(r"sha256:[0-9a-f]{64}", value)
                   for value in (before, after))
            or before == after):
        raise RuntimeError("MIMO_OPTIMIZER_UPDATE_NOT_PROVED")


def parse_args(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--model-profile", choices=("qwen3", "mimo"), default="qwen3")
    ap.add_argument("--mimo-compute-profile", choices=("bf16", "t4-fp16-experimental"), default="bf16")
    ap.add_argument("--eval-dataset", help="Separate reviewed MiMo holdout JSONL (never trained on)")
    ap.add_argument("--dataset", required=True)
    ap.add_argument("--manifest", required=True, help="Reviewed source manifest with dataset_sha256")
    ap.add_argument("--output", required=True)
    ap.add_argument("--dry-run", action="store_true", help="Validate only, no model download or GPU")
    ap.add_argument("--max-steps", type=int, default=50)
    ap.add_argument("--max-length", type=int, default=512)
    ap.add_argument("--rank", type=int, default=16)
    ap.add_argument("--alpha", type=int, default=32)
    ap.add_argument("--learning-rate", type=float, default=2e-4)
    ap.add_argument("--seed", type=int, default=42)
    return ap.parse_args(argv)


def run(argv=None):
    args = parse_args(argv)
    t4 = validate_t4_experiment(args)
    dataset = Path(args.dataset).resolve()
    source_manifest = Path(args.manifest).resolve()
    output = Path(args.output).resolve()
    if not dataset.is_file() or not source_manifest.is_file():
        raise ValueError("QWEN_DATASET_OR_MANIFEST_MISSING")
    if not (1 <= args.max_steps <= 250000 and 128 <= args.max_length <= 8192
            and 1 <= args.rank <= 64 and 1 <= args.alpha <= 1024
            and 1e-7 <= args.learning_rate <= 1e-3 and 0 <= args.seed <= 2**32 - 1):
        raise ValueError("QWEN_INVALID_TRAINING_PARAMETERS")
    if output.exists() and (not output.is_dir() or any(output.iterdir())):
        raise ValueError("QWEN_IMMUTABLE_OUTPUT_ALREADY_EXISTS")

    digest = sha256(dataset)
    manifest = validate_manifest(source_manifest, digest)
    rows = read_corpus(dataset)
    mimo = args.model_profile == "mimo"
    if mimo:
        if not args.eval_dataset:
            raise ValueError("MIMO_SEPARATE_EVALUATION_REQUIRED")
        eval_path = Path(args.eval_dataset).resolve()
        if not eval_path.is_file() or eval_path == dataset:
            raise ValueError("MIMO_SEPARATE_EVALUATION_REQUIRED")
        eval_digest = sha256(eval_path)
        if manifest.get("eval_dataset_sha256") != eval_digest:
            raise ValueError("MIMO_EVALUATION_DIGEST_MISMATCH")
        if manifest.get("eval_license_review_passed") is not True:
            raise ValueError("MIMO_EVALUATION_LICENSE_REVIEW_REQUIRED")
        eval_sources = manifest.get("eval_sources")
        if not isinstance(eval_sources, list) or not eval_sources or any(
                not isinstance(src, dict) or any(not isinstance(src.get(key), str) or not src[key].strip()
                for key in ("id", "revision", "license")) for src in eval_sources):
            raise ValueError("MIMO_EVALUATION_SOURCE_PROVENANCE_REQUIRED")
        eval_rows = read_corpus(eval_path, minimum=5)
        train_rows = rows
        if {prompt_fingerprint(r) for r in train_rows} & {prompt_fingerprint(r) for r in eval_rows}:
            raise ValueError("MIMO_TRAIN_EVAL_PROMPT_OVERLAP")
        for r in train_rows + eval_rows:
            if r["messages"][-1]["role"] != "assistant" or r["messages"][-2]["role"] != "user":
                raise ValueError("MIMO_FINAL_USER_ASSISTANT_PAIR_REQUIRED")
        random.Random(args.seed).shuffle(train_rows)
    else:
        if args.eval_dataset:
            raise ValueError("QWEN_UNEXPECTED_EVALUATION_DATASET")
        random.Random(args.seed).shuffle(rows)
        validation_count = max(5, len(rows) // 10)
        train_rows = rows[validation_count:]
        eval_rows = rows[:validation_count]
    plan = {
        "status": "TRAINING_PLAN_VALIDATED_UNTRAINED",
        "base_model": MIMO_MODEL if mimo else BASE_MODEL,
        "base_revision": MIMO_REVISION if mimo else BASE_REVISION,
        "origin_model": "Qwen/Qwen3.5-9B" if mimo else ORIGIN_MODEL,
        "training_mode": "qlora-4bit-nf4",
        "dataset_sha256": digest,
        "source_manifest_sha256": sha256(source_manifest),
        "source_count": len(manifest["sources"]),
        "examples": len(rows),
        "train_examples": len(train_rows),
        "validation_examples": len(eval_rows),
        "rank": args.rank,
        "alpha": args.alpha,
        "max_steps": args.max_steps,
        "max_length": args.max_length,
        "learning_rate": args.learning_rate,
        "seed": args.seed,
    }
    if mimo:
        plan.update({"model_profile": "mimo", "runtime_model": MIMO_RUNTIME,
            "runtime_model_digest": MIMO_RUNTIME_DIGEST,
            "eval_dataset_sha256": eval_digest, "evaluation_examples": len(eval_rows),
            "eval_source_count": len(eval_sources),
            "target_modules_policy": "language_model_self_attention_q_v_only",
            "local_files_only": True, "activation_qualified": False,
            "trainer_sha256": sha256(Path(__file__)),
            "labels_policy": "final_assistant_only", "resumes_other_adapter": False,
            "gpu_qualified": False, "promoted": False, "activated": False})
    if mimo:
        plan.update({"compute_profile": args.mimo_compute_profile,
                     "experimental_only": t4, "gradient_accumulation_steps": 1 if t4 else 8})
    if args.dry_run:
        print(json.dumps(plan, ensure_ascii=False, sort_keys=True))
        return plan

    try:
        import torch
        from transformers import AutoTokenizer, AutoModelForCausalLM, BitsAndBytesConfig, Trainer, TrainingArguments
        from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
        from datasets import Dataset
    except ImportError as exc:
        raise RuntimeError("QWEN_GPU_DEPENDENCIES_MISSING") from exc

    if not torch.cuda.is_available():
        raise RuntimeError("QWEN_CUDA_REQUIRED")
    if mimo:
        try:
            from transformers import Qwen3_5ForConditionalGeneration
            from huggingface_hub import snapshot_download
        except ImportError as exc:
            raise RuntimeError("MIMO_QWEN35_DEPENDENCIES_REQUIRED") from exc
        if t4:
            plan["gpu_preflight"] = t4_gpu_preflight(torch)
        elif not torch.cuda.is_bf16_supported():
            raise RuntimeError("MIMO_BFLOAT16_GPU_REQUIRED")
        # No download, cloud dispatch, CPU offload or implicit model substitution.
        # This conservative memory floor is a precheck, not proof of feasibility.
        free, total = torch.cuda.mem_get_info(0)
        if free < 10 * 1024**3:
            raise RuntimeError("MIMO_INSUFFICIENT_FREE_GPU_MEMORY")
        if not t4:
            plan["gpu_preflight"] = {"gpu_name": torch.cuda.get_device_name(0),
                                     "free_gpu_bytes": free, "total_gpu_bytes": total,
                                     "bf16_supported": True}
        try:
            snapshot = Path(snapshot_download(repo_id=MIMO_MODEL, revision=MIMO_REVISION,
                                              local_files_only=True))
        except Exception as exc:
            raise RuntimeError("MIMO_PINNED_LOCAL_SNAPSHOT_REQUIRED") from exc
        if snapshot.name != MIMO_REVISION:
            raise RuntimeError("MIMO_PINNED_LOCAL_SNAPSHOT_REQUIRED")
        config = json.loads((snapshot / "config.json").read_text(encoding="utf-8"))
        if config.get("model_type") != "qwen3_5" or "Qwen3_5ForConditionalGeneration" not in config.get("architectures", []):
            raise RuntimeError("MIMO_CHECKPOINT_ARCHITECTURE_MISMATCH")
        tokenizer = AutoTokenizer.from_pretrained(str(snapshot), local_files_only=True, trust_remote_code=False)
        model_class = Qwen3_5ForConditionalGeneration
        model_source = str(snapshot)
        model_kwargs = {"local_files_only": True}
        dtype = torch.float16 if t4 else torch.bfloat16
    else:
        tokenizer = AutoTokenizer.from_pretrained(BASE_MODEL, revision=BASE_REVISION, trust_remote_code=False)
        model_class = AutoModelForCausalLM
        model_source = BASE_MODEL
        model_kwargs = {"revision": BASE_REVISION}
        dtype = torch.float16
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token
    model = model_class.from_pretrained(
        model_source, **model_kwargs,
        quantization_config=BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4",
                                                bnb_4bit_use_double_quant=True,
                                                bnb_4bit_compute_dtype=dtype),
        device_map={"": 0} if mimo else "auto", torch_dtype=dtype, trust_remote_code=False,
    )
    if mimo and not getattr(model, "is_loaded_in_4bit", False):
        raise RuntimeError("MIMO_4BIT_LOAD_UNVERIFIED")
    model.config.use_cache = False
    model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=True)
    targets = (mimo_target_modules(name for name, _ in model.named_modules()) if mimo
               else ["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"])
    model = get_peft_model(model, LoraConfig(
        r=args.rank, lora_alpha=args.alpha, lora_dropout=0.05, bias="none",
        task_type="CAUSAL_LM", target_modules=targets
    ))
    if mimo:
        trainable = [name for name, p in model.named_parameters() if p.requires_grad]
        if not trainable or any(".lora_" not in name or not any(
                f"{target}.lora_" in name for target in targets) for name in trainable):
            raise RuntimeError("MIMO_TRAINABLE_PARAMETER_SCOPE_MISMATCH")
        plan["target_modules"] = targets
        before = trainable_fingerprint(model, torch, t4=t4)

    def encode(item):
        if mimo:
            return encode_mimo_example(tokenizer, item, args.max_length)
        text = tokenizer.apply_chat_template(item["messages"], tokenize=False,
                                             add_generation_prompt=False)
        encoded = tokenizer(text, truncation=True, max_length=args.max_length)
        encoded["labels"] = list(encoded["input_ids"])
        return encoded

    class PaddedCausalCollator:
        def __call__(self, batch):
            longest = max(len(row["input_ids"]) for row in batch)
            ids, masks, labels = [], [], []
            for row in batch:
                length = longest - len(row["input_ids"])
                ids.append(row["input_ids"] + [tokenizer.pad_token_id] * length)
                masks.append(row["attention_mask"] + [0] * length)
                labels.append(row["labels"] + [-100] * length)
            return {"input_ids": torch.tensor(ids), "attention_mask": torch.tensor(masks),
                    "labels": torch.tensor(labels)}

    train_ds = Dataset.from_list(train_rows).map(encode, remove_columns=["messages"])
    eval_ds = Dataset.from_list(eval_rows).map(encode, remove_columns=["messages"])
    if not all(len(row["input_ids"]) >= 8 for row in train_ds):
        raise ValueError("QWEN_TOKENIZED_SEQUENCE_TOO_SHORT")
    if any(all(label == tokenizer.pad_token_id for label in row["labels"]) for row in train_ds):
        raise ValueError("QWEN_TOKENIZED_SEQUENCE_EMPTY")

    output.mkdir(parents=True, exist_ok=True)
    kwargs = dict(
        output_dir=str(output), max_steps=args.max_steps, per_device_train_batch_size=1,
        per_device_eval_batch_size=1, gradient_accumulation_steps=1 if t4 else 8, learning_rate=args.learning_rate,
        logging_steps=1 if t4 else 5, save_strategy="no", fp16=not mimo or t4, bf16=mimo and not t4, gradient_checkpointing=True,
        seed=args.seed, report_to="none", remove_unused_columns=False,
    )
    if t4:
        kwargs["logging_nan_inf_filter"] = False
    trainer = Trainer(model=model, args=TrainingArguments(**kwargs),
                      train_dataset=train_ds, eval_dataset=eval_ds,
                      data_collator=PaddedCausalCollator())
    baseline = trainer.evaluate()
    if mimo and not math.isfinite(float(baseline.get("eval_loss", float("nan")))):
        raise RuntimeError("MIMO_T4_BASELINE_LOSS_NOT_FINITE" if t4 else "MIMO_BASELINE_LOSS_NOT_FINITE")
    trained = trainer.train()
    if mimo:
        after_fingerprint = trainable_fingerprint(model, torch, t4=t4)
        skipped = getattr(trainer.accelerator, "optimizer_step_was_skipped", None)
        if t4:
            validate_t4_update(before, after_fingerprint, int(trainer.state.global_step), skipped)
        validate_mimo_update(before, after_fingerprint, trainer.state.global_step, skipped, args.max_steps)
        plan.update({"adapter_before_sha256": before, "adapter_after_sha256": after_fingerprint,
                     "optimizer_step_skipped": skipped, "optimizer_update_observed": True})
    after = trainer.evaluate()
    if mimo and not all(math.isfinite(float(value)) for value in (
            trained.training_loss, baseline.get("eval_loss", float("nan")), after.get("eval_loss", float("nan")))):
        raise RuntimeError("MIMO_TRAINING_LOSS_NOT_FINITE")
    model.save_pretrained(str(output), safe_serialization=True)
    tokenizer.save_pretrained(str(output))
    weights = output / "adapter_model.safetensors"
    config = output / "adapter_config.json"
    if not weights.is_file() or not config.is_file() or int(trainer.state.global_step) < 1:
        raise RuntimeError("QWEN_TRAINED_ARTIFACTS_NOT_PROVED")
    proof = dict(plan)
    if mimo:
        proof.update({"gpu_qualified": False, "backend": "rocm" if torch.version.hip else "cuda",
                      "training_step_observed": True, "ollama_adapter_compatibility": "UNVERIFIED"})
    proof.update({
        "status": "TRAINED_UNBENCHMARKED",
        "cuda_available": True,
        "gpu_name": torch.cuda.get_device_name(0),
        "steps_executed": int(trainer.state.global_step),
        "train_loss": float(trained.training_loss),
        "baseline_eval_loss": float(baseline.get("eval_loss", -1)),
        "trained_eval_loss": float(after.get("eval_loss", -1)),
        "adapter_sha256": sha256(weights),
        "adapter_config_sha256": sha256(config),
        "peak_cuda_memory_mb": int(torch.cuda.max_memory_allocated() / (1024 * 1024)),
        "promoted": False,
        "activated": False,
    })
    (output / "training-evidence.json").write_text(json.dumps(proof, indent=2,
        ensure_ascii=False, sort_keys=True) + "\n", encoding="utf-8")
    print(json.dumps(proof, ensure_ascii=False, sort_keys=True))
    return proof


if __name__ == "__main__":
    try:
        run()
    except (ValueError, RuntimeError) as exc:
        raise SystemExit(str(exc)) from exc
