"""Stage an independently pinned published Windows engine in the deployment dist only.

The Git source, release approvals and worker deployment identity are unchanged.
No local key, signing, remote inference, or production API mutation occurs here.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import stat
import subprocess
import tempfile

spec = importlib.util.spec_from_file_location(
    "release_verifier", Path(__file__).with_name("verify-windows-release-package.py"))
verify = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verify)

SOURCE = "786d42cfde7381547de26a4f6f7153dc7771f7b5"
VERSION = "2.3.23"
ENGINE_VERSION = "1.5.46"
TAG = "mel-companion-windows-v2.3.23-786d42cfde73"
PUBLISHER = "65137AB5DD46893F01B4995DA97B0443AB442849"
BODY_SHA = "2e99c54e212b3d8ef4d21a2398ceea83e3bced4da14fdb612dd224e601702203"
ENGINE = "MEL-Computer-Companion.ps1"
PINS = {
    "MEL-Windows-2.3.23.zip": "fe14f10efdcf1262cb53694742716e2c736076e48ab77d2f57b3669a9f019a51",
    "MEL-Windows-2.3.23.release.json": "159844a6071d6d61beb7979bb115ecf704a743fbe11c27009c441652b56af7fa",
    ENGINE: "d61ae15bbef1bda622ac211d9fcd3b088c365720643e65cbc30388d92be65808",
    "signed-engine-receipt.json": "5709fbab57659ec47d5b747ab3a0a906f29540aea06cecc6ccc363b7a55819f8",
}

def digest(raw):
    return hashlib.sha256(raw).hexdigest()

def read_plain(path, limit):
    st = path.lstat()
    if not stat.S_ISREG(st.st_mode) or not 0 < st.st_size <= limit:
        raise ValueError("SIGNED_DEPLOY_ASSET_INVALID")
    with path.open("rb") as stream:
        raw = stream.read(limit + 1)
    if len(raw) != st.st_size:
        raise ValueError("SIGNED_DEPLOY_ASSET_CHANGED")
    return raw

def classify(asset, dist, body_sha=BODY_SHA):
    if asset != dist:
        raise ValueError("SIGNED_DEPLOY_SOURCE_DIST_DIVERGENCE")
    return "EXACT_BODY_MATCH" if digest(asset) == body_sha else "UNPINNED_ENGINE"

def replace_engine(path, original, signed, *, body_sha=BODY_SHA, signed_sha=PINS[ENGINE]):
    if digest(original) != body_sha or digest(signed) != signed_sha:
        raise ValueError("SIGNED_DEPLOY_PIN_MISMATCH")
    if verify.verify_signed_script_body(original, signed) != body_sha:
        raise ValueError("SIGNED_DEPLOY_BODY_MISMATCH")
    if read_plain(path, 4 * 1024 * 1024) != original:
        raise ValueError("SIGNED_DEPLOY_WORKTREE_CHANGED")
    fd, name = tempfile.mkstemp(prefix=".signed-companion-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(signed)
        os.chmod(name, stat.S_IMODE(path.stat().st_mode))
        os.replace(name, path)
        if read_plain(path, 4 * 1024 * 1024) != signed:
            raise ValueError("SIGNED_DEPLOY_READBACK_FAILED")
    finally:
        if os.path.exists(name):
            os.unlink(name)

def withdraw_unpinned_engine(source, distribution, original):
    """Withdraw only the unapproved deployment copy; retain the Git source."""
    if source.name != ENGINE or distribution.name != ENGINE or source.parent.name != "assets" or distribution.parent.name != "dist":
        raise ValueError("SIGNED_DEPLOY_WITHDRAW_PATH_INVALID")
    if source.resolve() == distribution.resolve() or os.path.samefile(source, distribution):
        raise ValueError("SIGNED_DEPLOY_WITHDRAW_ALIAS")
    if read_plain(source, 4 * 1024 * 1024) != original or read_plain(distribution, 4 * 1024 * 1024) != original:
        raise ValueError("SIGNED_DEPLOY_WORKTREE_CHANGED")
    before = verify.source_inventory(distribution.parent)
    if before.get(ENGINE) != (len(original), digest(original)):
        raise ValueError("SIGNED_DEPLOY_WITHDRAW_INVENTORY_MISMATCH")
    distribution.unlink()
    expected = dict(before)
    del expected[ENGINE]
    if verify.source_inventory(distribution.parent, engine_withdrawn=True) != expected or read_plain(source, 4 * 1024 * 1024) != original:
        raise ValueError("SIGNED_DEPLOY_OTHER_FILES_CHANGED")
    return verify.inventory_digest(expected)

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--expected-sha", required=True)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--receipt", required=True, type=Path)
    parser.add_argument("--require-signed", action="store_true")
    args = parser.parse_args()
    if (args.repo != "adrienlopezcarreras-pixel/meliturgos-cloudflare"
            or not verify.SHA.fullmatch(args.expected_sha)
            or args.receipt.exists() or args.receipt.is_symlink()):
        raise ValueError("SIGNED_DEPLOY_INPUT_INVALID")
    def git(*argv):
        return subprocess.check_output(["git", *argv])
    if git("rev-parse", "HEAD").decode().strip() != args.expected_sha:
        raise ValueError("SIGNED_DEPLOY_TARGET_SHA_MISMATCH")
    paths = [Path("assets") / ENGINE, Path("dist") / ENGINE]
    raw = [read_plain(path, 4 * 1024 * 1024) for path in paths]
    if any(data != git("show", args.expected_sha + ":" + path.as_posix())
           for path, data in zip(paths, raw)):
        raise ValueError("SIGNED_DEPLOY_WORKTREE_CHANGED")
    status = classify(*raw)
    receipt = {"schema": "mel.signed-engine-deployment-input.v1",
               "target_sha": args.expected_sha, "status": status,
               "source_engine_sha256": digest(raw[0]), "production_deployed": False,
               "authenticode_verified_by_this_tool": False, "signed_overlay_applied": False}
    if status == "UNPINNED_ENGINE":
        if args.require_signed:
            raise ValueError("SIGNED_DEPLOY_NO_MATCHING_APPROVED_ENGINE")
        # Do not publish an unpinned candidate to any Windows device. The installed
        # signed engine is not touched; a later independently approved signed
        # release can restore distribution through the existing verified path.
        inventory = withdraw_unpinned_engine(paths[0], paths[1], raw[0])
        receipt.update(status="UNPINNED_ENGINE_WITHDRAWN", distribution_withdrawn=True,
                       dist_inventory_sha256=inventory)
    else:
        subprocess.run(["git", "merge-base", "--is-ancestor", SOURCE, args.expected_sha], check=True)
        tag_commit = git("rev-parse", "--verify", "refs/tags/" + TAG + "^{commit}").decode().strip()
        info = json.loads(subprocess.check_output(
            ["gh", "release", "view", TAG, "--repo", args.repo,
             "--json", "tagName,isDraft,isPrerelease,assets"]))
        verify.verify_release_identity(info, SOURCE, VERSION, tag_commit)
        before = verify.source_inventory(Path("dist"))
        with tempfile.TemporaryDirectory(prefix="mel-signed-release-") as directory:
            root = Path(directory)
            stage = root / "engine"
            stage.mkdir()
            for name in PINS:
                destination = stage if name in {ENGINE, "signed-engine-receipt.json"} else root
                subprocess.run(["gh", "release", "download", TAG, "--repo", args.repo,
                                "--pattern", name, "--dir", str(destination)], check=True)
                limit = verify.MAX_ARCHIVE if name.endswith(".zip") else (4 * 1024 * 1024 if name == ENGINE else verify.MAX_MANIFEST)
                if digest(read_plain(destination / name, limit)) != PINS[name]:
                    raise ValueError("SIGNED_DEPLOY_RELEASE_PIN_MISMATCH:" + name)
            proof = verify.verify_package(root / ("MEL-Windows-" + VERSION + ".zip"),
                                          root / ("MEL-Windows-" + VERSION + ".release.json"),
                                          SOURCE, VERSION)
            verified = verify.verify_engine_stage(stage, proof)
            native = verify.parse_json((stage / "signed-engine-receipt.json").read_bytes())
            if (native["package_signer_thumbprint"] != PUBLISHER
                    or verified["engine_version"] != ENGINE_VERSION
                    or verified["engine_sha256"] != PINS[ENGINE]):
                raise ValueError("SIGNED_DEPLOY_NATIVE_RECEIPT_MISMATCH")
            signed = read_plain(stage / ENGINE, 4 * 1024 * 1024)
            replace_engine(paths[1], raw[1], signed)
            expected = dict(before)
            expected[ENGINE] = (len(signed), PINS[ENGINE])
            if verify.source_inventory(Path("dist")) != expected or read_plain(paths[0], 4 * 1024 * 1024) != raw[0]:
                raise ValueError("SIGNED_DEPLOY_OTHER_FILES_CHANGED")
            receipt.update(status="SIGNED_OVERLAY_STAGED", signed_overlay_applied=True,
                           release_tag=TAG, release_source_sha=SOURCE, engine_version=ENGINE_VERSION,
                           signed_engine_sha256=PINS[ENGINE], native_receipt_sha256=PINS["signed-engine-receipt.json"],
                           dist_inventory_sha256=verify.inventory_digest(expected))
    with args.receipt.open("x", encoding="utf-8") as out:
        json.dump(receipt, out, sort_keys=True)
    print(json.dumps(receipt, sort_keys=True))

if __name__ == "__main__":
    main()
