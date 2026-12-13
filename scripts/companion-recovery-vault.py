#!/usr/bin/env python3
"""Independent recovery vault. Verify and preserve; never deploy or execute."""
import argparse
import importlib.util
import json
import re
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("release_verifier", HERE / "verify-windows-release-package.py")
verifier = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verifier)


def recovery_receipt(proof, stage_receipt, *, sha, publisher, engine_hash, package_hash):
    if not (re.fullmatch(r"[0-9a-f]{40}", sha)
            and re.fullmatch(r"[0-9A-F]{40}", publisher)
            and re.fullmatch(r"[0-9a-f]{64}", engine_hash)
            and re.fullmatch(r"[0-9a-f]{64}", package_hash)):
        raise ValueError("RECOVERY_PIN_INVALID")
    if (proof.get("source_sha") != sha
            or proof.get("engine_stage_verified") is not True
            or proof.get("engine_sha256") != engine_hash
            or proof.get("package_sha256") != package_hash
            or stage_receipt.get("package_signer_thumbprint") != publisher
            or stage_receipt.get("authenticode_valid") is not True):
        raise ValueError("RECOVERY_PIN_MISMATCH")
    return {
        "schema": "mel.companion-recovery-vault.v1",
        "source_sha": sha,
        "desktop_version": proof["version"],
        "engine_version": proof["engine_version"],
        "engine_sha256": engine_hash,
        "package_sha256": package_hash,
        "approved_publisher": publisher,
        "archive_integrity_verified": True,
        "prior_signing_receipt_verified": True,
        "authenticode_verified_by_this_tool": False,
        "installed_publisher_verified": False,
        "activation_approved": False,
        "production_deployed": False,
        "remote_execution_verified": False,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-sha", required=True)
    parser.add_argument("--version", required=True)
    parser.add_argument("--publisher", required=True)
    parser.add_argument("--engine-sha256", required=True)
    parser.add_argument("--package-sha256", required=True)
    parser.add_argument("--release-dir", type=Path, required=True)
    parser.add_argument("--repo-root", type=Path, required=True)
    parser.add_argument("--release-info", type=Path, required=True)
    parser.add_argument("--tag-commit", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    # Check release and tag identity before resolving any asset names.
    if args.release_info.stat().st_size > verifier.MAX_MANIFEST:
        raise ValueError("RECOVERY_RELEASE_INFO_LIMIT")
    verifier.verify_release_identity(verifier.parse_json(args.release_info.read_bytes()),
                                     args.source_sha, args.version, args.tag_commit)
    package = args.release_dir / f"MEL-Windows-{args.version}.zip"
    metadata = args.release_dir / f"MEL-Windows-{args.version}.release.json"
    stage = args.release_dir / "engine-stage"
    proof = verifier.verify_package(package, metadata, args.source_sha, args.version)
    proof = verifier.verify_engine_stage(stage, proof)
    stage_receipt = verifier.parse_json((stage / "signed-engine-receipt.json").read_bytes())
    # Read historical committed bytes without checkout or changing Grok's update.
    def git(*parts):
        return subprocess.check_output(["git", "-C", str(args.repo_root), *parts])
    source = git("show", args.source_sha + ":assets/MEL-Computer-Companion.ps1")
    if source != git("show", args.source_sha + ":dist/MEL-Computer-Companion.ps1"):
        raise ValueError("RECOVERY_SOURCE_MISMATCH")
    verifier.verify_signed_script_body(source, (stage / "MEL-Computer-Companion.ps1").read_bytes())
    receipt = recovery_receipt(proof, stage_receipt, sha=args.source_sha, publisher=args.publisher,
                               engine_hash=args.engine_sha256, package_hash=args.package_sha256)
    with args.output.open("x", encoding="utf-8") as out:
        json.dump(receipt, out, indent=2)
        out.write("\n")


if __name__ == "__main__":
    main()
