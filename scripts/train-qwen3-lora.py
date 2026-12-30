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


def verify_mimo_prompt_separation(train_rows, eval_rows):
    # A user request can appear in a different turn or conversation context.
    # Keep exact numbers, as distinct examples may vary only by their inputs.
    def prompts(rows):
        for row in rows:
            for message in row["messages"]:
                if message["role"] == "user":
                    yield " ".join(unicodedata.normalize("NFKC", message["content"]).casefold().split())

    if not set(prompts(eval_rows)).isdisjoint(prompts(train_rows)):
        raise ValueError("MIMO_TRAIN_EVAL_PROMPT_OVERLAP")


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


def load_mimo_snapshot_manifest(path, expected_digest):
    """The expected hash must come from an independently reviewed inventory."""
    file = Path(path)
    if (not isinstance(expected_digest, str) or not re.fullmatch(r"sha256:[0-9a-f]{64}", expected_digest)
            or not file.is_file() or file.is_symlink() or not 0 < file.stat().st_size <= 4 * 1024**2):
        raise ValueError("MIMO_SNAPSHOT_MANIFEST_REQUIRED")
    raw = file.read_bytes()
    if len(raw) > 4 * 1024**2 or "sha256:" + hashlib.sha256(raw).hexdigest() != expected_digest:
        raise ValueError("MIMO_SNAPSHOT_MANIFEST_DIGEST_MISMATCH")
    def unique(pairs):
        obj = {}
        for key, value in pairs:
            if key in obj:
                raise ValueError("MIMO_SNAPSHOT_MANIFEST_DUPLICATE_KEY")
            obj[key] = value
        return obj
    doc = json.loads(raw, object_pairs_hook=unique)
    if (not isinstance(doc, dict) or doc.get("schema") != "mel-mimo-snapshot-manifest/v1"
            or doc.get("source_model") != MIMO_MODEL or doc.get("source_revision") != MIMO_REVISION
            or not isinstance(doc.get("files"), list) or not 1 <= len(doc["files"]) <= 4096):
        raise ValueError("MIMO_SNAPSHOT_MANIFEST_IDENTITY_MISMATCH")
    files = {}
    folded = set()
    for entry in doc["files"]:
        if not isinstance(entry, dict):
            raise ValueError("MIMO_SNAPSHOT_MANIFEST_FILE_INVALID")
        name, size, digest = entry.get("path"), entry.get("size"), entry.get("sha256")
        if (not isinstance(name, str) or len(name) > 512 or any(
                not re.fullmatch(r"[A-Za-z0-9_.-]+", part) or part in {".", ".."}
                for part in name.split("/")) or name.casefold() in folded
                or type(size) is not int or not 0 <= size <= 64 * 1024**3
                or not isinstance(digest, str) or not re.fullmatch(r"sha256:[0-9a-f]{64}", digest)):
            raise ValueError("MIMO_SNAPSHOT_MANIFEST_FILE_INVALID")
        if name.lower().endswith((".bin",".pt",".pth",".pkl",".pickle",".gguf")):
            raise ValueError("MIMO_SNAPSHOT_UNSUPPORTED_WEIGHT_FORMAT")
        folded.add(name.casefold())
        files[name] = (size, digest)
    required = {"config.json", "tokenizer.json", "tokenizer_config.json"}
    weights = {name for name in files if name.endswith(".safetensors")}
    if not required <= files.keys() or not weights or any(files[name][0] <= 0 for name in required | weights):
        raise ValueError("MIMO_SNAPSHOT_MANIFEST_INCOMPLETE")
    if sum(size for size, _ in files.values()) > 64 * 1024**3:
        raise ValueError("MIMO_SNAPSHOT_MANIFEST_SIZE_LIMIT")
    if len(weights) > 1 and "model.safetensors.index.json" not in files:
        raise ValueError("MIMO_SNAPSHOT_MANIFEST_INDEX_REQUIRED")
    if (len(weights) == 1 and weights != {"model.safetensors"}
            and "model.safetensors.index.json" not in files):
        raise ValueError("MIMO_SNAPSHOT_MANIFEST_INDEX_REQUIRED")
    return files


def verify_mimo_snapshot(snapshot, expected_files):
    """Read/hash an already local snapshot; never download or load a model."""
    root = Path(snapshot)
    if root.name != MIMO_REVISION or root.is_symlink() or not root.is_dir():
        raise ValueError("MIMO_PINNED_LOCAL_SNAPSHOT_REQUIRED")
    root = root.resolve()
    # Hugging Face caches expose file-level symlinks to their sibling blobs
    # directory. No directory symlink or unrelated external file is admitted.
    blobs = root.parent.parent / "blobs" if root.parent.name == "snapshots" else None
    if blobs is not None and (not blobs.is_dir() or blobs.is_symlink()):
        blobs = None
    actual = {}
    for index, file in enumerate(root.rglob("*")):
        if index >= 16384:
            raise ValueError("MIMO_SNAPSHOT_FILE_INVENTORY_LIMIT")
        if file.is_symlink():
            resolved = file.resolve(strict=True)
            if blobs is None or not resolved.is_relative_to(blobs.resolve()) or not resolved.is_file():
                raise ValueError("MIMO_SNAPSHOT_LINK_OUTSIDE_CACHE")
        elif file.is_dir():
            continue
        if not file.is_file():
            raise ValueError("MIMO_SNAPSHOT_FILE_REQUIRED")
        name = file.relative_to(root).as_posix()
        if name not in expected_files:
            raise ValueError("MIMO_SNAPSHOT_FILE_INVENTORY_MISMATCH")
        actual[name] = file
    if set(actual) != set(expected_files):
        raise ValueError("MIMO_SNAPSHOT_FILE_INVENTORY_MISMATCH")
    for name in sorted(actual):
        file = actual[name]
        expected_size, expected_hash = expected_files[name]
        before = file.stat()
        if before.st_size != expected_size or sha256(file) != expected_hash:
            raise ValueError("MIMO_SNAPSHOT_FILE_DIGEST_MISMATCH:" + name)
        after = file.stat()
        identity = lambda st: (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)
        if identity(before) != identity(after):
            raise ValueError("MIMO_SNAPSHOT_FILE_CHANGED_DURING_READ:" + name)
    # Check that every declared shard is referenced, and that tokenizer chat
    # formatting is actually present. Hash checks alone do not prove this.
    def read_small_json(name):
        if expected_files[name][0] > 32 * 1024**2:
            raise ValueError("MIMO_SNAPSHOT_JSON_SIZE_LIMIT:" + name)
        raw = actual[name].read_bytes()
        if len(raw) != expected_files[name][0] or "sha256:" + hashlib.sha256(raw).hexdigest() != expected_files[name][1]:
            raise ValueError("MIMO_SNAPSHOT_FILE_CHANGED_DURING_READ:" + name)
        obj = json.loads(raw)
        if not isinstance(obj, dict):
            raise ValueError("MIMO_SNAPSHOT_JSON_OBJECT_REQUIRED:" + name)
        return obj
    config = read_small_json("config.json")
    if (config.get("model_type") != "qwen3_5" or not isinstance(config.get("architectures"),list)
            or "Qwen3_5ForConditionalGeneration" not in config["architectures"]):
        raise ValueError("MIMO_CHECKPOINT_ARCHITECTURE_MISMATCH")
    tokenizer = read_small_json("tokenizer_config.json")
    if not tokenizer.get("chat_template") and not any(
            name.endswith(".jinja") and ("chat_template" in name) and expected_files[name][0] > 0
            for name in actual):
        raise ValueError("MIMO_SNAPSHOT_CHAT_TEMPLATE_MISSING")
    if "model.safetensors.index.json" in actual:
        index = read_small_json("model.safetensors.index.json")
        weight_map = index.get("weight_map")
        weights = {name for name in actual if name.endswith(".safetensors")}
        if (not isinstance(weight_map, dict) or not weight_map
                or not all(isinstance(value, str) for value in weight_map.values())
                or set(weight_map.values()) != weights):
            raise ValueError("MIMO_SNAPSHOT_WEIGHT_INDEX_MISMATCH")
    return {"snapshot_integrity_observed": True,
            "snapshot_verified_files": len(actual),
            "snapshot_verified_bytes": sum(size for size, _ in expected_files.values())}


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


KAGGLE_MULTISTEP_CONSENT = "ISOLATED_KAGGLE_T4_EXPERIMENT_ONLY"
KAGGLE_MULTISTEP_MAX_STEPS = 32


def validate_t4_experiment(args):
    multi = getattr(args, "mimo_kaggle_multistep_consent", None)
    if args.mimo_compute_profile == "bf16":
        if multi is not None:
            raise ValueError("MIMO_KAGGLE_MULTISTEP_REQUIRES_T4")
        return False
    if args.model_profile != "mimo":
        raise ValueError("MIMO_T4_REQUIRES_MIMO_PROFILE")
    if multi is not None:
        if (multi != KAGGLE_MULTISTEP_CONSENT or not 2 <= args.max_steps <= KAGGLE_MULTISTEP_MAX_STEPS
                or args.max_length > 512 or args.rank > 16):
            raise ValueError("MIMO_KAGGLE_MULTISTEP_EXPERIMENT_LIMIT")
    elif args.max_steps != 1 or args.max_length > 512 or args.rank > 16:
        raise ValueError("MIMO_T4_ONE_STEP_PILOT_LIMIT")
    return True


def require_kaggle_multistep_workspace(args):
    # Accident-prevention scope guard, NOT a provider attestation or cost receipt.
    # No live use on the owner PC. The launcher must separately prove free quota.
    input_root, working_root = Path("/kaggle/input"), Path("/kaggle/working")
    # The existing private dataset contains a notebook packaging reviewed JSONL.
    # An owner-only temporary staging directory permits extracting exact pinned
    # bytes without placing corpus or full checkpoint in saved notebook outputs.
    staging = getattr(args, "mimo_kaggle_private_staging", None)
    if staging:
        path = Path(staging)
        tmp = Path("/tmp").resolve()
        resolved = path.resolve()
        if (os.name != "posix" or path.is_symlink() or not path.is_dir()
                or resolved.parent != tmp or not resolved.name.startswith("mel-mimo-")
                or path.stat().st_uid != os.getuid() or path.stat().st_mode & 0o077):
            raise RuntimeError("MIMO_KAGGLE_PRIVATE_STAGING_REQUIRED")
        staging = resolved
    corpus_roots = (input_root,) + ((staging,) if staging else ())
    model_roots = (input_root, working_root) + ((staging,) if staging else ())
    output = Path(args.output).resolve()
    snapshot = Path(args.mimo_local_snapshot).resolve() if args.mimo_local_snapshot else None
    if (os.name != "posix" or not input_root.is_dir() or not working_root.is_dir()
            or input_root.is_symlink() or working_root.is_symlink()
            or any(not value or not any(Path(value).resolve().is_relative_to(root) for root in corpus_roots)
                   for value in (args.dataset, args.eval_dataset, args.manifest))
            or not args.mimo_snapshot_manifest
            or not any(Path(args.mimo_snapshot_manifest).resolve().is_relative_to(root) for root in model_roots)
            or not snapshot or not any(snapshot.is_relative_to(root) for root in model_roots)
            or not output.is_relative_to(working_root) or output == working_root
            or output.is_relative_to(snapshot) or snapshot.is_relative_to(output)):
        raise RuntimeError("MIMO_KAGGLE_MULTISTEP_WORKSPACE_REQUIRED")


class T4StepChain:
    """Fail closed for every optimizer update, not merely the final counter."""
    def __init__(self, initial, expected_steps):
        self.initial = self.last = initial
        self.expected_steps = expected_steps
        self.pending = False
        self.rows = []

    def pre(self, global_step, observed_before):
        if (type(global_step) is not int or global_step != len(self.rows) or self.pending
                or global_step >= self.expected_steps or observed_before != self.last):
            raise RuntimeError("MIMO_T4_STEP_SEQUENCE_INVALID")
        self.pending = True

    def post(self, global_step, observed_after, skipped):
        if (not self.pending or type(global_step) is not int
                or global_step != len(self.rows) + 1 or global_step > self.expected_steps):
            raise RuntimeError("MIMO_T4_STEP_SEQUENCE_INVALID")
        validate_mimo_update(self.last, observed_after, global_step, skipped, global_step)
        self.rows.append({"step": global_step, "before_sha256": self.last,
                          "after_sha256": observed_after, "finite_nonzero_gradients": True,
                          "optimizer_step_skipped": False})
        self.last = observed_after
        self.pending = False

    def finish(self, final, global_step):
        if (self.pending or type(global_step) is not int or global_step != self.expected_steps
                or len(self.rows) != self.expected_steps or final != self.last):
            raise RuntimeError("MIMO_T4_STEP_CHAIN_INCOMPLETE")
        return list(self.rows)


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


def mimo_compute_preflight(torch, profile):
    """Observe a tiny NF4 forward/backward on one GPU, never load a model."""
    if (not torch.cuda.is_available() or torch.cuda.device_count() != 1
            or os.environ.get("WORLD_SIZE", "1") != "1"
            or os.environ.get("LOCAL_RANK", "-1") not in {"-1", "0"}):
        raise RuntimeError("MIMO_SINGLE_GPU_REQUIRED")
    if profile == "t4-fp16-experimental":
        observed = t4_gpu_preflight(torch)
        dtype = torch.float16
    elif profile == "bf16":
        if not torch.cuda.is_bf16_supported():
            raise RuntimeError("MIMO_BFLOAT16_GPU_REQUIRED")
        free, total = torch.cuda.mem_get_info(0)
        if free < 10 * 1024**3:
            raise RuntimeError("MIMO_INSUFFICIENT_FREE_GPU_MEMORY")
        observed = {"gpu_name": torch.cuda.get_device_name(0),
                    "free_gpu_bytes": free, "total_gpu_bytes": total,
                    "bf16_supported": True}
        dtype = torch.bfloat16
    else:
        raise RuntimeError("MIMO_UNKNOWN_COMPUTE_PROFILE")
    try:
        import bitsandbytes as bnb
    except ImportError as exc:
        raise RuntimeError("MIMO_NF4_DEPENDENCY_REQUIRED") from exc
    # A deterministic 64x64 synthetic layer with two distinct scales.
    # No model weights, optimizer, external data, or model download.
    try:
        layer = bnb.nn.Linear4bit(64, 64, bias=False, compute_dtype=dtype,
                                  compress_statistics=True, quant_type="nf4")
        with torch.no_grad():
            layer.weight[:32].fill_(0.5)
            layer.weight[32:].fill_(1.0)
        layer = layer.to("cuda:0")
        state = layer.weight.quant_state
        if (layer.weight.device.type != "cuda" or layer.weight.device.index != 0
                or state is None or state.quant_type != "nf4" or not state.nested
                or layer.weight.requires_grad):
            raise RuntimeError("MIMO_NF4_QUANTIZATION_UNVERIFIED")
        x = torch.ones((2, 64), device="cuda:0", dtype=dtype, requires_grad=True)
        y = layer(x)
        expected = torch.cat((torch.full((2, 32), 32.0, device="cuda:0", dtype=dtype),
                              torch.full((2, 32), 64.0, device="cuda:0", dtype=dtype)), dim=1)
        if (y.device != x.device or y.dtype != dtype or not torch.isfinite(y).all().item()
                or not torch.allclose(y, expected, rtol=0.03, atol=0.25)):
            raise RuntimeError("MIMO_NF4_FORWARD_FAILED")
        y.sum().backward()
        torch.cuda.synchronize()
        if (x.grad is None or x.grad.device != x.device or not torch.isfinite(x.grad).all().item()
                or not torch.allclose(x.grad, torch.full_like(x, 48.0), rtol=0.03, atol=0.25)):
            raise RuntimeError("MIMO_NF4_BACKWARD_FAILED")
    except Exception as exc:
        if isinstance(exc, RuntimeError) and str(exc).startswith("MIMO_NF4_"):
            raise
        raise RuntimeError("MIMO_NF4_KERNEL_EXECUTION_FAILED") from exc
    return {**observed, "backend": "rocm" if torch.version.hip else "cuda",
            "torch_version": str(torch.__version__), "bitsandbytes_version": str(bnb.__version__),
            "nf4_double_quant_observed": True, "nf4_forward_observed": True,
            "nf4_backward_observed": True}


def standalone_mimo_gpu_probe(args):
    if (args.model_profile != "mimo" or args.dry_run
            or args.mimo_gpu_consent != "ISOLATED_LOCAL_GPU_NF4_PROBE"
            or any((args.dataset, args.manifest, args.output, args.eval_dataset,
                    args.mimo_snapshot_manifest, args.mimo_snapshot_manifest_sha256,
                    args.mimo_local_snapshot))):
        raise ValueError("MIMO_GPU_PROBE_SCOPE_OR_CONSENT_REQUIRED")
    # No implicit download; imports are only of installed local dependencies.
    os.environ.update({"HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1",
                       "HF_DATASETS_OFFLINE": "1"})
    try:
        import torch
        import peft
        import accelerate
        import transformers
        from transformers import Qwen3_5ForConditionalGeneration
    except ImportError as exc:
        raise RuntimeError("MIMO_GPU_PROBE_DEPENDENCIES_MISSING") from exc
    probe = mimo_compute_preflight(torch, args.mimo_compute_profile)
    result = {"status": "MIMO_NF4_KERNELS_OBSERVED_UNATTESTED",
              "trainer_sha256": sha256(Path(__file__)),
              "compute_profile": args.mimo_compute_profile, "gpu_preflight": probe,
              "peft_version": str(peft.__version__), "accelerate_version": str(accelerate.__version__),
              "transformers_version": str(transformers.__version__),
              "model_loaded": False, "training_performed": False,
              "gpu_qualified": False, "physical_training_verified": False, "activated": False}
    print(json.dumps(result, sort_keys=True))
    return result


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


def configure_t4_scaler(trainer, torch):
    """The one-step FP16 pilot must start at scale 1, never disable AMP."""
    original = getattr(trainer.accelerator, "scaler", None)
    if original is None or not original.is_enabled():
        raise RuntimeError("MIMO_T4_FP16_SCALER_REQUIRED")
    trainer.accelerator.scaler = torch.amp.GradScaler("cuda", init_scale=1.0, growth_interval=2000)
    scaler = trainer.accelerator.scaler
    if not scaler.is_enabled() or scaler.get_scale() != 1.0:
        raise RuntimeError("MIMO_T4_FP16_SCALE1_UNVERIFIED")


def validate_t4_gradients(model, torch):
    gradients = [p.grad for p in model.parameters() if p.requires_grad]
    if not gradients or any(g is None or not torch.isfinite(g).all().item() for g in gradients):
        raise RuntimeError("MIMO_T4_NONFINITE_OR_MISSING_GRADIENT")
    if not any(torch.count_nonzero(g).item() for g in gradients):
        raise RuntimeError("MIMO_T4_ZERO_GRADIENT")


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
    ap.add_argument("--mimo-snapshot-manifest", help="Independent exact inventory of local checkpoint files")
    ap.add_argument("--mimo-snapshot-manifest-sha256", help="Expected independent manifest SHA-256")
    ap.add_argument("--mimo-local-snapshot", help="Explicit local snapshot; --dry-run verifies bytes if provided")
    ap.add_argument("--dataset")
    ap.add_argument("--manifest", help="Reviewed source manifest with dataset_sha256")
    ap.add_argument("--output")
    ap.add_argument("--mimo-gpu-preflight-only", action="store_true", help="Synthetic NF4 GPU kernel probe; no model or training")
    ap.add_argument("--mimo-gpu-consent", help="Explicit consent for isolated GPU probe only")
    ap.add_argument("--mimo-kaggle-multistep-consent", help="Separate bounded Kaggle experiment; never a deployment authorization")
    ap.add_argument("--mimo-kaggle-private-staging", help="Optional owner-only /tmp/mel-mimo-* staging for pinned inputs; no saved corpus")
    ap.add_argument("--dry-run", action="store_true", help="Validate only, no model download or GPU")
    ap.add_argument("--max-steps", type=int, default=50)
    ap.add_argument("--max-length", type=int, default=512)
    ap.add_argument("--rank", type=int, default=16)
    ap.add_argument("--alpha", type=int, default=32)
    ap.add_argument("--learning-rate", type=float, default=2e-4)
    ap.add_argument("--seed", type=int, default=42)
    args = ap.parse_args(argv)
    if args.mimo_kaggle_private_staging and not args.mimo_kaggle_multistep_consent:
        ap.error("private staging is scoped to the Kaggle multi-step experiment")
    if not args.mimo_gpu_preflight_only and (not all((args.dataset, args.manifest, args.output)) or args.mimo_gpu_consent):
        ap.error("training/dry-run requires --dataset, --manifest, --output and no standalone GPU consent")
    return args


def run(argv=None):
    args = parse_args(argv)
    if args.mimo_gpu_preflight_only:
        if args.mimo_kaggle_multistep_consent is not None:
            raise ValueError("MIMO_KAGGLE_MULTISTEP_PROBE_CONFLICT")
        return standalone_mimo_gpu_probe(args)
    t4 = validate_t4_experiment(args)
    multi = args.mimo_kaggle_multistep_consent is not None
    if multi and not args.dry_run:
        require_kaggle_multistep_workspace(args)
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
    snapshot_files = None
    if any((args.mimo_snapshot_manifest,args.mimo_snapshot_manifest_sha256,args.mimo_local_snapshot)) and not mimo:
        raise ValueError("MIMO_SNAPSHOT_PROFILE_REQUIRED")
    if mimo:
        if args.mimo_snapshot_manifest or args.mimo_snapshot_manifest_sha256 or args.mimo_local_snapshot or not args.dry_run:
            if not args.mimo_snapshot_manifest or not args.mimo_snapshot_manifest_sha256:
                raise ValueError("MIMO_SNAPSHOT_MANIFEST_REQUIRED")
            snapshot_files = load_mimo_snapshot_manifest(args.mimo_snapshot_manifest,args.mimo_snapshot_manifest_sha256)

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
        verify_mimo_prompt_separation(train_rows, eval_rows)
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
    if t4:
        plan["experimental_initial_loss_scale"] = 1.0
    if multi:
        plan.update({"experimental_kaggle_multistep": True,
                     "execution_scope": KAGGLE_MULTISTEP_CONSENT,
                     "provider_attested": False, "zero_cost_attested": False})
    if snapshot_files is not None:
        plan.update({"snapshot_manifest_sha256": args.mimo_snapshot_manifest_sha256,
                     "snapshot_files": len(snapshot_files),
                     "snapshot_bytes": sum(size for size, _ in snapshot_files.values())})
    if args.dry_run:
        if args.mimo_local_snapshot:
            plan.update(verify_mimo_snapshot(args.mimo_local_snapshot,snapshot_files))
        print(json.dumps(plan, ensure_ascii=False, sort_keys=True))
        return plan

    try:
        import torch
        from transformers import AutoTokenizer, AutoModelForCausalLM, BitsAndBytesConfig, Trainer, TrainerCallback, TrainingArguments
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
        plan["gpu_preflight"] = mimo_compute_preflight(torch, args.mimo_compute_profile)
        try:
            snapshot = (Path(args.mimo_local_snapshot) if args.mimo_local_snapshot
                        else Path(snapshot_download(repo_id=MIMO_MODEL, revision=MIMO_REVISION,
                                                    local_files_only=True)))
        except Exception as exc:
            raise RuntimeError("MIMO_PINNED_LOCAL_SNAPSHOT_REQUIRED") from exc
        plan.update(verify_mimo_snapshot(snapshot,snapshot_files))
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
    gradient_checks = []
    step_chain = T4StepChain(before, args.max_steps) if multi else None
    if t4:
        configure_t4_scaler(trainer, torch)

        class VerifyT4Gradient(TrainerCallback):
            def on_pre_optimizer_step(self, args, state, control, model=None, **kwargs):
                validate_t4_gradients(model, torch)
                gradient_checks.append(True)
                if step_chain is not None:
                    step_chain.pre(state.global_step, trainable_fingerprint(model, torch))

            def on_step_end(self, args, state, control, model=None, **kwargs):
                if step_chain is not None:
                    step_chain.post(state.global_step, trainable_fingerprint(model, torch),
                                    getattr(trainer.accelerator, "optimizer_step_was_skipped", None))

        trainer.add_callback(VerifyT4Gradient())
    baseline = trainer.evaluate()
    if mimo and not math.isfinite(float(baseline.get("eval_loss", float("nan")))):
        raise RuntimeError("MIMO_T4_BASELINE_LOSS_NOT_FINITE" if t4 else "MIMO_BASELINE_LOSS_NOT_FINITE")
    trained = trainer.train()
    if mimo:
        after_fingerprint = trainable_fingerprint(model, torch, t4=t4)
        skipped = getattr(trainer.accelerator, "optimizer_step_was_skipped", None)
        if t4:
            if gradient_checks != [True] * args.max_steps:
                raise RuntimeError("MIMO_T4_GRADIENT_CHECK_NOT_PROVED")
            if step_chain is None:
                validate_t4_update(before, after_fingerprint, int(trainer.state.global_step), skipped)
            else:
                plan["optimizer_step_chain"] = step_chain.finish(after_fingerprint, trainer.state.global_step)
            plan["finite_nonzero_gradients_observed"] = True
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
