"""Read-only exact-commit compatibility check before signed engine activation."""
import argparse
import hashlib
import json
import re
import subprocess
from pathlib import Path

SHA = re.compile(r"[0-9a-f]{40}")
DIGEST = re.compile(r"[0-9a-f]{64}")
VERSION = re.compile(rb'(?m)^\s*\$Version\s*=\s*"([0-9]+\.[0-9]+\.[0-9]+)"[ \t]*\r?$')
ENGINE = "MEL-Computer-Companion.ps1"

def sha256(data):
    return hashlib.sha256(data).hexdigest()

def version(data):
    matches = VERSION.findall(data)
    if len(matches) != 1:
        raise ValueError("ACTIVATION_ENGINE_VERSION_INVALID")
    return matches[0].decode("ascii")

def classify(receipt, target_sha, asset, dist):
    if (receipt.get("schema") != "mel.signed-engine-dist-candidate.v1"
        or not SHA.fullmatch(receipt.get("source_sha", ""))
        or not SHA.fullmatch(target_sha)
        or not DIGEST.fullmatch(receipt.get("source_engine_sha256", ""))
        or not DIGEST.fullmatch(receipt.get("engine_sha256", ""))
        or receipt.get("source_engine_sha256") != receipt.get("signed_script_body_sha256")
        or receipt.get("source_script_body_preserved") is not True
        or receipt.get("original_dist_unchanged") is not True
        or receipt.get("production_deployed") is not False
        or receipt.get("activation_approved") is not False):
        raise ValueError("ACTIVATION_CANDIDATE_RECEIPT_INVALID")
    if len(asset) > 4 * 1024 * 1024 or len(dist) > 4 * 1024 * 1024:
        raise ValueError("ACTIVATION_ENGINE_SIZE_INVALID")
    if asset != dist:
        status = "TARGET_ENGINE_ASSET_DIST_DIVERGED"
    elif sha256(asset) == receipt["source_engine_sha256"] and version(asset) == receipt["engine_version"]:
        status = "EXACT_BODY_MATCH"
    elif sha256(asset) == receipt["engine_sha256"] and version(asset) == receipt["engine_version"]:
        status = "ALREADY_SIGNED_EXACT_BYTES"
    else:
        status = "TARGET_ENGINE_CHANGED"
    return {
        "schema": "mel.signed-engine-activation-readiness.v1",
        "source_sha": receipt["source_sha"], "target_sha": target_sha,
        "signed_engine_version": receipt["engine_version"],
        "target_engine_version": version(asset),
        "target_asset_sha256": sha256(asset), "target_dist_sha256": sha256(dist),
        "signed_engine_sha256": receipt["engine_sha256"],
        "status": status, "body_compatible": status in {"EXACT_BODY_MATCH", "ALREADY_SIGNED_EXACT_BYTES"},
        "production_deployed": False, "activation_approved": False,
        "authenticode_verified_by_this_tool": False
    }

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--receipt", required=True, type=Path)
    parser.add_argument("--target-sha", required=True)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    if not SHA.fullmatch(args.target_sha):
        raise ValueError("ACTIVATION_TARGET_SHA_INVALID")
    if args.receipt.stat().st_size > 65536:
        raise ValueError("ACTIVATION_RECEIPT_SIZE_INVALID")
    receipt = json.loads(args.receipt.read_bytes())
    if not SHA.fullmatch(receipt.get("source_sha", "")):
        raise ValueError("ACTIVATION_SOURCE_SHA_INVALID")
    subprocess.run(["git", "merge-base", "--is-ancestor", receipt["source_sha"], args.target_sha], check=True)
    def blob(path):
        spec = f"{args.target_sha}:{path}/{ENGINE}"
        size = int(subprocess.check_output(["git", "cat-file", "-s", spec]))
        if size > 4 * 1024 * 1024:
            raise ValueError("ACTIVATION_ENGINE_SIZE_INVALID")
        return subprocess.check_output(["git", "cat-file", "blob", spec])
    result = classify(receipt, args.target_sha, blob("assets"), blob("dist"))
    with args.output.open("x", encoding="utf-8") as file:
        json.dump(result, file, sort_keys=True)
    print(json.dumps(result, sort_keys=True))

if __name__ == "__main__":
    main()
