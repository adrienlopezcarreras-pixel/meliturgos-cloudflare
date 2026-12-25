#!/usr/bin/env python3
"""Read-only preflight for VIA's next integrated Companion build.

Uses the existing independently reviewed deployment pins, not caller-supplied
signer/engine pins. Run from the final integrated repository checkout, with
the exact release files obtained through its approved release workflow.
Passing is NOT signing, qualification, installation or activation approval.
"""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import stat
import subprocess
import sys
import unittest

ENGINE = "MEL-Computer-Companion.ps1"
MIN_VERSION = (1, 5, 52)
REPO = Path(__file__).resolve().parents[2]


def require(condition, code):
    if not condition:
        raise ValueError(code)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def read_plain(path, limit):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= limit,
            "VIA_FINAL_FILE_INVALID:" + path.name)
    with path.open("rb") as stream:
        raw = stream.read(limit + 1)
    require(len(raw) == info.st_size, "VIA_FINAL_FILE_CHANGED:" + path.name)
    return raw


def announced_version(api):
    matches = re.findall(rb'(?m)^\s*(?:export\s+)?const\s+CURRENT_COMPANION_ENGINE_VERSION\s*=\s*["\']([0-9]+\.[0-9]+\.[0-9]+)["\']\s*;', api)
    require(len(matches) == 1, "VIA_FINAL_ENGINE_ANNOUNCEMENT_INVALID")
    return matches[0].decode("ascii")


def validate_target(api, source, dist, approved_version, approved_body):
    version = announced_version(api)
    require(tuple(map(int, version.split("."))) >= MIN_VERSION,
            "VIA_FINAL_ENGINE_TOO_OLD")
    require(version == approved_version, "VIA_FINAL_ENGINE_NOT_APPROVED")
    require(source.startswith(b"\xef\xbb\xbf"), "VIA_FINAL_SOURCE_ENCODING_INVALID")
    versions = re.findall(rb'(?m)^\s*\$Version\s*=\s*"([0-9]+\.[0-9]+\.[0-9]+)"[ \t]*\r?$', source[3:])
    require(versions == [version.encode("ascii")], "VIA_FINAL_SOURCE_VERSION_MISMATCH")
    require(source == dist, "VIA_FINAL_SOURCE_DIST_DIVERGENCE")
    require(digest(source) == approved_body, "VIA_FINAL_BODY_NOT_APPROVED")
    return version


def git(*args):
    return subprocess.check_output(["git", "-C", str(REPO), *args])


def committed(path, target, limit):
    raw = read_plain(REPO / path, limit)
    require(raw == git("show", target + ":" + path),
            "VIA_FINAL_CHECKOUT_CHANGED:" + path)
    return raw


def preflight(target, release):
    require(re.fullmatch(r"[0-9a-f]{40}", target) is not None and
            git("rev-parse", "HEAD").decode().strip() == target,
            "VIA_FINAL_TARGET_MISMATCH")
    # Use the same constants and verifier as the existing deployment stage.
    # Never accept replacement pins from CLI, ZIP, or receipt.
    stage_script = "scripts/stage-approved-companion-engine.py"
    for path in (stage_script, "scripts/verify-windows-release-package.py"):
        committed(path, target, 1024 * 1024)
    sys.dont_write_bytecode = True
    spec = importlib.util.spec_from_file_location("approved_stage", REPO / stage_script)
    stage = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(stage)
    source = committed("assets/" + ENGINE, target, 4 * 1024 * 1024)
    dist = committed("dist/" + ENGINE, target, 4 * 1024 * 1024)
    api = committed("src/devices/computer-companion-api.js", target, 4 * 1024 * 1024)
    version = validate_target(api, source, dist, stage.ENGINE_VERSION, stage.BODY_SHA)
    subprocess.run(["git", "-C", str(REPO), "merge-base", "--is-ancestor",
                    stage.SOURCE, target], check=True)
    require(not release.is_symlink() and release.is_dir(), "VIA_FINAL_RELEASE_INVALID")
    package = "MEL-Windows-" + stage.VERSION + ".zip"
    metadata = "MEL-Windows-" + stage.VERSION + ".release.json"
    native = "signed-engine-receipt.json"
    expected = {package, metadata, ENGINE, native}
    require(set(stage.PINS) == expected, "VIA_FINAL_RELEASE_PIN_INVENTORY_INVALID")
    # Input layout mirrors the existing deployment stage; no extraction here.
    engine_stage = release / "engine"
    require(engine_stage.is_dir() and not engine_stage.is_symlink(),
            "VIA_FINAL_STAGE_INVALID")
    for name in sorted(expected):
        path = (engine_stage if name in {ENGINE, native} else release) / name
        limit = stage.verify.MAX_ARCHIVE if name == package else (
            4 * 1024 * 1024 if name == ENGINE else stage.verify.MAX_MANIFEST)
        require(digest(read_plain(path, limit)) == stage.PINS[name],
                "VIA_FINAL_RELEASE_PIN_MISMATCH:" + name)
    proof = stage.verify.verify_package(release / package, release / metadata,
                                       stage.SOURCE, stage.VERSION)
    verified = stage.verify.verify_engine_stage(engine_stage, proof)
    receipt = stage.verify.parse_json((engine_stage / native).read_bytes())
    require(receipt["package_signer_thumbprint"] == stage.PUBLISHER and
            verified["engine_version"] == version and
            verified["engine_sha256"] == stage.PINS[ENGINE],
            "VIA_FINAL_NATIVE_RECEIPT_MISMATCH")
    signed = read_plain(engine_stage / ENGINE, 4 * 1024 * 1024)
    require(digest(signed) == stage.PINS[ENGINE] and
            stage.verify.verify_signed_script_body(source, signed) == stage.BODY_SHA,
            "VIA_FINAL_SIGNED_BODY_MISMATCH")
    return {
        "status": "VIA_FINAL_ENGINE_INPUT_VERIFIED",
        "target_sha": target,
        "release_source_sha": stage.SOURCE,
        "engine_version": version,
        "source_engine_sha256": stage.BODY_SHA,
        "signed_engine_sha256": stage.PINS[ENGINE],
        "native_receipt_sha256": stage.PINS[native],
        "package_sha256": stage.PINS[package],
        "authenticode_verified_by_this_tool": False,
        "host_rebuilt": False, "host_signed": False,
        "release_approved": False, "installed": False,
    }


class TargetTests(unittest.TestCase):
    def setUp(self):
        self.api = b'const CURRENT_COMPANION_ENGINE_VERSION = "1.5.52";\n'
        self.body = b'\xef\xbb\xbf$Version = "1.5.52"\r\n'
        self.sha = digest(self.body)

    def test_exact(self):
        self.assertEqual(validate_target(self.api, self.body, self.body, "1.5.52", self.sha), "1.5.52")

    def test_higher_final_version(self):
        api, body = (s.replace(b"1.5.52", b"1.5.53") for s in (self.api, self.body))
        self.assertEqual(validate_target(api, body, body, "1.5.53", digest(body)), "1.5.53")

    def test_old(self):
        with self.assertRaisesRegex(ValueError, "TOO_OLD"):
            validate_target(self.api.replace(b"52", b"51"), self.body, self.body, "1.5.51", self.sha)

    def test_unapproved(self):
        with self.assertRaisesRegex(ValueError, "NOT_APPROVED"):
            validate_target(self.api, self.body, self.body, "1.5.46", self.sha)

    def test_wrong_source_version(self):
        with self.assertRaisesRegex(ValueError, "SOURCE_VERSION"):
            validate_target(self.api, self.body.replace(b"52", b"51"), self.body, "1.5.52", self.sha)

    def test_dist_divergence(self):
        with self.assertRaisesRegex(ValueError, "DIST_DIVERGENCE"):
            validate_target(self.api, self.body, self.body + b"# change", "1.5.52", self.sha)

    def test_wrong_digest(self):
        with self.assertRaisesRegex(ValueError, "BODY_NOT_APPROVED"):
            validate_target(self.api, self.body, self.body, "1.5.52", "0" * 64)

    def test_duplicate_announcement(self):
        with self.assertRaisesRegex(ValueError, "ANNOUNCEMENT_INVALID"):
            announced_version(self.api * 2)

    def test_missing_bom(self):
        with self.assertRaisesRegex(ValueError, "SOURCE_ENCODING"):
            validate_target(self.api, self.body[3:], self.body, "1.5.52", self.sha)

    def test_duplicate_source_version(self):
        with self.assertRaisesRegex(ValueError, "SOURCE_VERSION"):
            validate_target(self.api, self.body + self.body[3:], self.body, "1.5.52", self.sha)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target")
    parser.add_argument("--release", type=Path)
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        if args.target or args.release:
            parser.error("--self-test is isolated from release inputs")
        unittest.main(argv=[__file__], verbosity=2)
    else:
        if not args.target or args.release is None:
            parser.error("--target and --release are required")
        print(json.dumps(preflight(args.target, args.release), indent=2))
