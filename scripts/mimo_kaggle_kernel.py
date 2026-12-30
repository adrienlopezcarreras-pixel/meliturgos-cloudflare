"""Offline compiler for one private MiMo T4 daily experiment.

Input is the in-process result of the independent bundle verifier. The
dispatcher owns signature verification, provider identity, exact private
version, quota, STOP, reservation and submission. A build grants no authority.
The emitted kernel contains pinned trainer sources and input hashes only.
"""
import base64
import hashlib
import inspect
import json
from pathlib import Path
import re
import zlib

SCRIPTS = Path(__file__).resolve().parent
PINS = {
    "train-qwen3-lora.py": "546de34dba3bf43bea26c4d8cf59dbf9c4bb7237673eb6cccff67bf54ca24329",
    "verify-mimo-local-artifacts.py": "d65f3f5837bdeddae6346ec5f5bf20648502a9f83acecb352a1d6d28b417650b",
    "build-mimo-snapshot-inventory.py": "25275f060f855a74561a044de5fb92c8459fba07530b7662705a1d4cf9112d5a",
}
HOLDOUT = "sha256:3b0e49c08c7c6879abe09f25123662aba5da80d040c57783f2e51159d632e492"
SNAPSHOT = "sha256:baecc493c49fa432e2cf8073e99938938634d981ff9bebbba6770450b0192e2c"
MODEL = "XiaomiMiMo/MiMo-V2.6-Distill-Qwen-9B"
REVISION = "1f09ddcc1a0ea45751ae0dfe2af20d533168c46f"


def _require(ok, code):
    if not ok:
        raise ValueError("MIMO_KERNEL_" + code)


def _sha(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def _bind_dataset(root, work, spec):
    """Allow the two Kaggle mount layouts. Never open extra inputs."""
    owner, slug = spec["dataset_slug"].split("/")
    layouts = ((slug,), ("datasets", owner, slug))
    parts = ()
    current = root
    while parts not in layouts:
        _require(current.is_dir() and not current.is_symlink(), "MOUNT_REQUIRED")
        entries = list(current.iterdir())
        _require(len(entries) == 1, "UNEXPECTED_INPUT")
        current = entries[0]
        parts += (current.name,)
        _require(any(layout[:len(parts)] == parts for layout in layouts), "MOUNT_PATH")
    _require(current.is_dir() and not current.is_symlink(), "MOUNT_REQUIRED")
    pins = {"train.jsonl": spec["dataset_sha256"], "eval.jsonl": spec["eval_dataset_sha256"],
            "manifest.json": spec["manifest_sha256"]}
    _require({x.name for x in current.iterdir()} == set(pins), "BUNDLE_LAYOUT")
    for name, pin in pins.items():
        source = current / name
        _require(source.is_file() and not source.is_symlink()
                 and 0 < source.stat().st_size <= 20_000_000, "BUNDLE_FILE")
        with source.open("rb") as stream:
            raw = stream.read(20_000_001)
        _require(len(raw) <= 20_000_000 and _sha(raw) == pin, "BUNDLE_DIGEST")
        with (work / name).open("xb") as stream:
            stream.write(raw)
    manifest = json.loads((work / "manifest.json").read_bytes())
    _require(manifest.get("schema") == "mel.mimo-feedback-training-manifest/v1"
             and manifest.get("production_qualified") is False
             and manifest.get("training_authorized_by_task") is True
             and manifest.get("license_review_passed") is True
             and manifest.get("eval_license_review_passed") is True
             and manifest.get("dataset_sha256") == pins["train.jsonl"]
             and manifest.get("eval_dataset_sha256") == pins["eval.jsonl"]
             and manifest.get("external_holdout_sha256") == spec["holdout_sha256"]
             and manifest.get("external_holdout_count") == 48, "BUNDLE_BINDING")


def _materialize(cache, local, destination, entries):
    """Resolve Xet cache links only within this job, streaming exact Git/LFS bytes."""
    cache = cache.resolve(strict=True)
    _require(local.resolve(strict=True).is_relative_to(cache)
             and {p.name for p in local.iterdir()} == {entry["path"] for entry in entries},
             "SNAPSHOT_LAYOUT")
    destination.mkdir(mode=0o700, parents=True, exist_ok=False)
    for entry in entries:
        name = entry["path"]
        _require(name not in ("", ".", "..") and Path(name).name == name, "SNAPSHOT_PATH")
        src = (local / name).resolve(strict=True)
        _require(src.is_relative_to(cache) and src.is_file()
                 and src.stat().st_size == entry["size"], "SNAPSHOT_SOURCE")
        checksum = hashlib.sha256()
        count = 0
        target = destination / name
        with src.open("rb") as reader, target.open("xb") as writer:
            for chunk in iter(lambda: reader.read(8 * 1024**2), b""):
                count += len(chunk)
                _require(count <= entry["size"], "SNAPSHOT_SIZE")
                checksum.update(chunk)
                writer.write(chunk)
        _require(count == entry["size"] and "sha256:" + checksum.hexdigest() == entry["sha256"],
                 "SNAPSHOT_DIGEST")
        target.chmod(0o400)


def _run(spec, sources, pins):
    import os
    import shutil
    import subprocess
    import sys
    import tempfile

    def execute(command, gate, env, timeout=300, parse=True):
        result = subprocess.run(command, env=env, timeout=timeout,
                                stdout=subprocess.PIPE if parse else subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL)
        _require(result.returncode == 0, gate)
        return json.loads(result.stdout) if parse else None

    _require(Path("/kaggle/working").is_dir() and Path("/kaggle/input").is_dir(), "KAGGLE_REQUIRED")
    result_dir = Path("/kaggle/working") / spec["kernel_id"].split("/")[1]
    result_dir.mkdir(mode=0o700, exist_ok=False)
    with tempfile.TemporaryDirectory(prefix="mel-mimo-", dir="/tmp") as tmp:
        work = Path(tmp)
        _bind_dataset(Path("/kaggle/input"), work, spec)
        _require(set(sources) == set(pins), "SCRIPTS")
        for name, encoded in sources.items():
            raw = zlib.decompress(base64.b64decode(encoded, validate=True))
            _require(_sha(raw) == "sha256:" + pins[name], "SCRIPT_PIN")
            with (work / name).open("xb") as stream:
                stream.write(raw)
        online = {k: os.environ[k] for k in ("PATH", "LD_LIBRARY_PATH", "CUDA_HOME", "LANG")
                  if k in os.environ}
        online.update(HOME=tmp, HF_HOME=str(work / "hf-home"), HF_HUB_DISABLE_IMPLICIT_TOKEN="1",
                      HF_HUB_DISABLE_TELEMETRY="1", GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull,
                      GIT_LFS_SKIP_SMUDGE="1", GIT_NO_REPLACE_OBJECTS="1", GIT_TERMINAL_PROMPT="0")
        offline = dict(online, CUDA_VISIBLE_DEVICES="0", WORLD_SIZE="1", LOCAL_RANK="-1",
                       HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_DATASETS_OFFLINE="1",
                       TOKENIZERS_PARALLELISM="false", PYTORCH_CUDA_ALLOC_CONF="expandable_segments:True")
        trainer = [sys.executable, "-B", str(work / "train-qwen3-lora.py"),
                   "--model-profile", "mimo", "--mimo-compute-profile", "t4-fp16-experimental"]
        output = result_dir / "candidate"
        job = trainer + ["--dataset", str(work / "train.jsonl"), "--eval-dataset", str(work / "eval.jsonl"),
                         "--manifest", str(work / "manifest.json"), "--output", str(output),
                         "--mimo-kaggle-private-staging", tmp, "--max-steps", "16",
                         "--mimo-kaggle-multistep-consent", "ISOLATED_KAGGLE_T4_EXPERIMENT_ONLY",
                         "--max-length", "512", "--rank", "8", "--alpha", "16",
                         "--learning-rate", "5e-5", "--seed", "42"]
        basic = execute(job + ["--dry-run"], "CORPUS_PREFLIGHT", offline)
        _require(basic["dataset_sha256"] == spec["dataset_sha256"]
                 and basic["eval_dataset_sha256"] == spec["eval_dataset_sha256"]
                 and basic["source_manifest_sha256"] == spec["manifest_sha256"], "CORPUS_CHANGED")
        _require(shutil.disk_usage(tmp).free > 41 * 1024**3, "DISK_SPACE")
        repo = work / "public.git"
        execute(["git", "init", "--bare", str(repo)], "GIT_INIT", online, parse=False)
        execute(["git", "-C", str(repo), "fetch", "--depth=1", "https://huggingface.co/" + spec["model"],
                 spec["revision"]], "GIT_FETCH", online, parse=False)
        inventory = result_dir / "snapshot-inventory.json"
        inv = execute([sys.executable, "-B", str(work / "build-mimo-snapshot-inventory.py"),
                       "--source-git", str(repo), "--output", str(inventory)], "INVENTORY", offline)
        inv_bytes = inventory.read_bytes()
        _require(inv["files"] == 17 and inv["total_expected_bytes"] == 18849871987
                 and inv["source_revision"] == spec["revision"]
                 and inv["manifest_sha256"] == _sha(inv_bytes) == spec["snapshot_sha256"], "INVENTORY_PIN")
        execute([sys.executable, "-m", "pip", "install", "--quiet", "--disable-pip-version-check",
                 "--index-url", "https://pypi.org/simple", "transformers==5.20.2", "peft==0.21.2",
                 "accelerate==1.15.0", "bitsandbytes==0.51.0", "safetensors==0.8.0",
                 "huggingface_hub==1.33.0", "datasets>=3,<5"], "DEPENDENCIES", online, 600, False)
        probe = execute(trainer + ["--mimo-gpu-preflight-only", "--mimo-gpu-consent",
                                   "ISOLATED_LOCAL_GPU_NF4_PROBE"], "GPU_PREFLIGHT", offline)
        _require(probe["gpu_preflight"]["nf4_backward_observed"] is True
                 and probe["trainer_sha256"] == "sha256:" + pins["train-qwen3-lora.py"], "GPU_RECEIPT")
        (result_dir / "gpu-probe.json").write_text(json.dumps(probe, sort_keys=True))
        cache = work / "hf"
        fetch = ("from huggingface_hub import snapshot_download; import sys,json; "
                 "print(json.dumps(snapshot_download(repo_id=sys.argv[1],revision=sys.argv[2],"
                 "cache_dir=sys.argv[3],token=False,max_workers=4)))")
        local = Path(execute([sys.executable, "-c", fetch, spec["model"], spec["revision"], str(cache)],
                             "SNAPSHOT_DOWNLOAD", online, 1200))
        _require(local.name == spec["revision"], "SNAPSHOT_REVISION")
        dest = work / "model" / spec["revision"]
        _materialize(cache, local, dest, json.loads(inv_bytes)["files"])
        job.extend(["--mimo-local-snapshot", str(dest), "--mimo-snapshot-manifest", str(inventory),
                    "--mimo-snapshot-manifest-sha256", spec["snapshot_sha256"]])
        plan = execute(job + ["--dry-run"], "TRAINER_PLAN", offline)
        _require(plan["snapshot_integrity_observed"] is True and plan["max_steps"] == 16
                 and all(plan[k] == v for k, v in basic.items()), "PLAN_MISMATCH")
        plan_path = result_dir / "expected-plan.json"
        plan_bytes = (json.dumps(plan, sort_keys=True, indent=2) + "\n").encode()
        plan_path.write_bytes(plan_bytes)
        execute(job, "TRAINING", offline, 1200, False)
        check = execute([sys.executable, "-B", str(work / "verify-mimo-local-artifacts.py"), str(output),
                         "--expected-plan", str(plan_path), "--expected-plan-sha256", _sha(plan_bytes)],
                        "ARTIFACT_CHECK", offline)
        _require(check["status"] == "MIMO_ARTIFACT_BYTES_MATCH_PLAN_UNATTESTED"
                 and check["artifact_consistency_verified"] is True and check["activated"] is False
                 and check["promoted"] is False, "ARTIFACT_RECEIPT")
        (result_dir / "artifact-receipt.json").write_text(json.dumps(check, sort_keys=True))
        receipt = dict(spec, status="MIMO_KAGGLE_T4_16_STEPS_UNBENCHMARKED",
                       training_evidence_sha256=check["training_evidence_sha256"],
                       adapter_sha256=check["adapter_sha256"], plan_sha256=_sha(plan_bytes),
                       provider_attested=False, zero_cost_attested=False, benchmark_verified=False,
                       activated=False, promoted=False)
        (result_dir / "run.json").write_text(json.dumps(receipt, sort_keys=True))
        print(json.dumps(receipt, sort_keys=True))


def build_kernel(*, receipt, source_sha, owner, output):
    """Build only. The caller must pass the verified in-process authorization."""
    _require(type(source_sha) is str and re.fullmatch(r"[a-f0-9]{40}", source_sha), "SOURCE_SHA")
    _require(type(owner) is str and re.fullmatch(r"[a-z0-9_-]{1,64}", owner), "OWNER")
    _require(type(receipt) is dict and receipt.get("status") == "INDEPENDENTLY_REVIEWED_PRIVATE_BUNDLE"
             and receipt.get("platform") == "KAGGLE" and receipt.get("activation_authorized") is False
             and all(receipt.get(k) is True for k in ("independent_review_verified", "private_export_authorized",
                  "holdout_separate", "training_authorized", "zero_cost_only")), "AUTHORIZATION")
    slug = receipt.get("dataset_slug")
    _require(type(slug) is str and re.fullmatch(re.escape(owner) + r"/[a-z0-9_-]{1,100}", slug)
             and type(receipt.get("dataset_version")) is int and receipt["dataset_version"] > 0,
             "DATASET_IDENTITY")
    _require(type(receipt.get("new_verified_examples")) is int
             and 20 <= receipt["new_verified_examples"] <= 100, "DAILY_COUNT")
    fields = ("dataset_sha256", "eval_dataset_sha256", "manifest_sha256",
              "approval_request_sha256", "review_key_sha256", "holdout_sha256")
    _require(all(type(receipt.get(k)) is str and re.fullmatch(r"sha256:[a-f0-9]{64}", receipt[k])
                 for k in fields) and len({receipt[k] for k in fields}) == len(fields)
             and receipt["holdout_sha256"] == HOLDOUT, "RECEIPT_PINS")
    suffix = receipt["approval_request_sha256"][7:23]
    kernel_id = owner + "/mel-mimo-" + suffix
    spec = {name: receipt[name] for name in (*fields, "dataset_slug", "dataset_version", "new_verified_examples")}
    spec.update(source_sha=source_sha, kernel_id=kernel_id, model=MODEL, revision=REVISION, snapshot_sha256=SNAPSHOT)
    meta = {"id": kernel_id, "title": "MEL MiMo " + suffix, "code_file": "main.py",
            "language": "python", "kernel_type": "script", "is_private": True, "enable_gpu": True,
            "enable_internet": True, "machine_shape": "NvidiaTeslaT4", "dataset_sources": [slug],
            "competition_sources": [], "kernel_sources": [], "model_sources": []}
    sources = {}
    for name, pin in PINS.items():
        path = SCRIPTS / name
        _require(not path.is_symlink() and path.is_file(), "SOURCE_FILE")
        raw = path.read_bytes()
        _require(_sha(raw) == "sha256:" + pin, "SOURCE_PIN")
        sources[name] = base64.b64encode(zlib.compress(raw, 9)).decode("ascii")
    code = "import base64, hashlib, json, zlib\nfrom pathlib import Path\n\n"
    code += "\n\n".join(inspect.getsource(f) for f in (_require, _sha, _bind_dataset, _materialize, _run))
    code += "\n\nif __name__ == '__main__':\n    _run(" + repr(spec) + ", " + repr(sources) + ", " + repr(PINS) + ")\n"
    compile(code, "main.py", "exec")
    output = Path(output)
    output.mkdir(mode=0o700, exist_ok=False)
    source = code.encode()
    metadata = (json.dumps(meta, sort_keys=True, indent=2) + "\n").encode()
    for name, data in (("main.py", source), ("kernel-metadata.json", metadata)):
        with (output / name).open("xb") as stream:
            stream.write(data)
    return {"status": "MIMO_KAGGLE_KERNEL_BUILT_UNDISPATCHED", "dispatched": False, "kernel_id": kernel_id,
            "source_sha": source_sha, "code_sha256": _sha(source), "metadata_sha256": _sha(metadata)}
