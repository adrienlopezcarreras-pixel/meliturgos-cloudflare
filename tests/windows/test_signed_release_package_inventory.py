import hashlib
import importlib.util
import json
import tempfile
import unittest
import warnings
import zipfile
from pathlib import Path
from test_signed_engine_activation import SignedActivationCompatibilityTest
from test_signed_deployment_input import SignedDeploymentInputTest

spec = importlib.util.spec_from_file_location(
    "package_verifier", Path(__file__).resolve().parents[2] / "scripts/verify-windows-release-package.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
SHA = "a" * 40
VERSION = "2.3.23"


def digest(data):
    return hashlib.sha256(data).hexdigest()


class SignedPackageInventoryTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.zip = self.root / f"MEL-Windows-{VERSION}.zip"
        self.meta = self.root / "release.json"
        self.files = {name: name.encode() for name in module.REQUIRED}

    def fixture(self, *, payloads=None, manifest_changes=None, meta_changes=None, extra=()):
        payloads = self.files if payloads is None else payloads
        manifest = {"schema": "mel.windows-release-manifest.v1", "source_sha": SHA,
                    "version": VERSION, "platform": "windows",
                    "files": [{"name": n, "bytes": len(b), "sha256": digest(b)}
                              for n, b in self.files.items()]}
        manifest.update(manifest_changes or {})
        raw = b"\xef\xbb\xbf" + json.dumps(manifest).encode()
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            with zipfile.ZipFile(self.zip, "w") as archive:
                archive.writestr("release-manifest.json", raw)
                for name, body in list(payloads.items()) + list(extra):
                    archive.writestr(name, body)
        metadata = {"schema": "mel.windows-release.v1", "source_sha": SHA, "version": VERSION,
                    "signed": True, "package": self.zip.name, "manifest_sha256": digest(raw),
                    "package_sha256": digest(self.zip.read_bytes())}
        metadata.update(meta_changes or {})
        self.meta.write_text(json.dumps(metadata), encoding="utf-8")

    def verify(self):
        return module.verify_package(self.zip, self.meta, SHA, VERSION)

    def test_exact_inventory(self):
        self.fixture()
        result = self.verify()
        self.assertEqual(result["files_verified"], 3)
        self.assertTrue(result["inventory_verified"])
        self.assertFalse(result["authenticode_verified_by_this_tool"])
        self.assertEqual(result["engine_sha256"], digest(self.files["MEL-Computer-Companion.ps1"]))

    def test_tampered_entry_with_valid_outer_hashes(self):
        payloads = dict(self.files)
        name = "MEL-Companion.exe"
        payloads[name] = b"x" * len(payloads[name])
        self.fixture(payloads=payloads)
        with self.assertRaisesRegex(ValueError, "ENTRY_HASH_MISMATCH"):
            self.verify()

    def test_missing_and_unlisted(self):
        for payloads in [{}, dict(self.files, unexpected=b"extra")]:
            with self.subTest(payloads=payloads):
                self.fixture(payloads=payloads)
                with self.assertRaisesRegex(ValueError, "INVENTORY_MISMATCH"):
                    self.verify()

    def test_duplicate_and_case_alias(self):
        for name in ["MEL-Companion.exe", "mel-companion.exe"]:
            with self.subTest(name=name):
                self.fixture(extra=[(name, b"duplicate")])
                with self.assertRaisesRegex(ValueError, "DUPLICATE_ENTRY"):
                    self.verify()

    def test_path_escape(self):
        self.fixture(extra=[("../outside", b"no")])
        with self.assertRaisesRegex(ValueError, "PATH_INVALID"):
            self.verify()

    def test_windows_reserved_device_names(self):
        for name in ["NUL.txt", "COM1.ps1", "aux", "LPT9.exe"]:
            with self.subTest(name=name):
                self.fixture(extra=[(name, b"no")])
                with self.assertRaisesRegex(ValueError, "PATH_INVALID"):
                    self.verify()

    def test_unsigned_and_wrong_source(self):
        for change in [{"signed": False}, {"signed": "true"}, {"source_sha": "b" * 40}]:
            self.fixture(meta_changes=change)
            with self.assertRaisesRegex(ValueError, "METADATA_ID_MISMATCH"):
                self.verify()

    def test_internal_manifest_identity(self):
        self.fixture(manifest_changes={"source_sha": "b" * 40})
        with self.assertRaisesRegex(ValueError, "MANIFEST_ID_MISMATCH"):
            self.verify()

    def test_outer_digest(self):
        self.fixture(meta_changes={"package_sha256": "0" * 64})
        with self.assertRaisesRegex(ValueError, "HASH_MISMATCH"):
            self.verify()


    def engine_stage(self, **changes):
        self.files["MEL-Computer-Companion.ps1"] = (
            b'\xef\xbb\xbf$Version = "1.5.45"\r\n'
            b'# SIG # Begin signature block\r\n# YWJj\r\n# SIG # End signature block\r\n')
        self.fixture()
        proof = self.verify()
        stage = self.root / "stage"
        stage.mkdir(exist_ok=True)
        (stage / "MEL-Computer-Companion.ps1").write_bytes(self.files["MEL-Computer-Companion.ps1"])
        receipt = {"schema": "mel.windows-signed-engine-stage.v1",
                   "source_sha": SHA, "desktop_version": VERSION,
                   "engine_version": "1.5.45", "engine_sha256": proof["engine_sha256"],
                   "engine_bytes": proof["engine_bytes"],
                   "package_sha256": proof["package_sha256"],
                   "manifest_sha256": proof["manifest_sha256"],
                   "package_exe_sha256": proof["package_exe_sha256"],
                   "package_signer_thumbprint": "A" * 40,
                   "archive_entries_verified": True, "authenticode_valid": True,
                   "installed_publisher_verified": False, "production_deployed": False,
                   "activation_approved": False}
        receipt.update(changes)
        (stage / "signed-engine-receipt.json").write_text(json.dumps(receipt), encoding="utf-8")
        return stage, proof

    def test_exact_engine_stage_binding(self):
        stage, proof = self.engine_stage()
        result = module.verify_engine_stage(stage, proof)
        self.assertTrue(result["engine_stage_verified"])
        self.assertFalse(result["authenticode_verified_by_this_tool"])
        self.assertFalse(result["activation_approved"])
        self.assertEqual(result["engine_version"], "1.5.45")

    def test_engine_receipt_must_bind_exact_archive(self):
        for field in ("engine_sha256", "package_sha256", "manifest_sha256", "package_exe_sha256"):
            with self.subTest(field=field):
                stage, proof = self.engine_stage(**{field: "0" * 64})
                with self.assertRaisesRegex(ValueError, "ENGINE_RECEIPT_MISMATCH"):
                    module.verify_engine_stage(stage, proof)

    def test_engine_receipt_cannot_claim_activation_or_deployment(self):
        for changes in ({"activation_approved": True}, {"production_deployed": True},
                        {"archive_entries_verified": False}, {"authenticode_valid": "true"},
                        {"installed_publisher_verified": True}, {"package_signer_thumbprint": "A"}):
            with self.subTest(changes=changes):
                stage, proof = self.engine_stage(**changes)
                with self.assertRaisesRegex(ValueError, "ENGINE_RECEIPT_FLAGS_INVALID"):
                    module.verify_engine_stage(stage, proof)

    def test_engine_stage_rejects_tamper_and_unlisted_file(self):
        stage, proof = self.engine_stage()
        target = stage / "MEL-Computer-Companion.ps1"
        target.write_bytes(b"x" * proof["engine_bytes"])
        with self.assertRaisesRegex(ValueError, "ENGINE_STAGE_HASH_MISMATCH"):
            module.verify_engine_stage(stage, proof)
        (stage / "extra.ps1").write_text("extra", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "ENGINE_STAGE_INVENTORY_MISMATCH"):
            module.verify_engine_stage(stage, proof)

    def test_engine_version_mismatch_and_symlink(self):
        stage, proof = self.engine_stage(engine_version="1.5.46")
        with self.assertRaisesRegex(ValueError, "ENGINE_STAGE_VERSION_MISMATCH"):
            module.verify_engine_stage(stage, proof)
        stage, proof = self.engine_stage()
        target = stage / "MEL-Computer-Companion.ps1"
        real = self.root / "engine.ps1"
        target.rename(real)
        target.symlink_to(real)
        with self.assertRaisesRegex(ValueError, "ENGINE_STAGE_FILE_INVALID"):
            module.verify_engine_stage(stage, proof)


    def promotion_fixture(self):
        stage, proof = self.engine_stage()
        source = self.root / "dist"
        source.mkdir()
        (source / module.ENGINE_NAME).write_bytes(b'\xef\xbb\xbf$Version = "1.5.45"\r\n')
        (source / "other").mkdir()
        (source / "other" / "asset.txt").write_bytes(b"untouched")
        pins = {"approved_publisher": "A" * 40,
                "approved_engine_sha256": proof["engine_sha256"],
                "expected_source_engine_sha256": digest((source / module.ENGINE_NAME).read_bytes())}
        return source, stage, proof, self.root / "candidate", pins

    def test_promotion_materializes_exact_dist_without_mutating_source(self):
        source, stage, proof, output, pins = self.promotion_fixture()
        before = module.source_inventory(source)
        result = module.prepare_signed_dist(source, stage, proof, output, **pins)
        self.assertEqual(module.source_inventory(source), before)
        expected = dict(before)
        expected[module.ENGINE_NAME] = (proof["engine_bytes"], proof["engine_sha256"])
        self.assertEqual(module.source_inventory(output / "dist"), expected)
        self.assertEqual(result["candidate_inventory_sha256"], module.inventory_digest(expected))
        self.assertFalse(result["production_deployed"])
        self.assertFalse(result["activation_approved"])

    def test_promotion_rejects_wrong_publisher_or_engine_or_source_pin(self):
        source, stage, proof, output, pins = self.promotion_fixture()
        for field, value in [("approved_publisher", "B" * 40),
                             ("approved_engine_sha256", "0" * 64),
                             ("expected_source_engine_sha256", "0" * 64)]:
            with self.subTest(field=field):
                with self.assertRaisesRegex(ValueError, "PROMOTION_.*MISMATCH"):
                    module.prepare_signed_dist(source, stage, proof, output, **{**pins, field: value})
                self.assertFalse(output.exists())

    def test_promotion_rejects_existing_output_and_nested_output(self):
        source, stage, proof, output, pins = self.promotion_fixture()
        output.mkdir()
        for destination in (output, source / "candidate", stage / "candidate"):
            with self.assertRaisesRegex(ValueError, "PROMOTION_OUTPUT_INVALID"):
                module.prepare_signed_dist(source, stage, proof, destination, **pins)

    def test_promotion_rejects_version_drift_and_symlink(self):
        source, stage, proof, output, pins = self.promotion_fixture()
        engine = source / module.ENGINE_NAME
        engine.write_bytes(b'\xef\xbb\xbf$Version = "1.5.46"\r\n')
        pins["expected_source_engine_sha256"] = digest(engine.read_bytes())
        with self.assertRaisesRegex(ValueError, "PROMOTION_VERSION_MISMATCH"):
            module.prepare_signed_dist(source, stage, proof, output, **pins)
        (source / "alias.txt").symlink_to(source / "other" / "asset.txt")
        with self.assertRaisesRegex(ValueError, "DIST_PATH_INVALID"):
            module.prepare_signed_dist(source, stage, proof, output, **pins)
        self.assertFalse(output.exists())

    def test_signed_script_body_requires_exact_source_and_single_envelope(self):
        source = b'\xef\xbb\xbf$Version = "1.5.45"\r\n# original'
        envelope = b'\r\n# SIG # Begin signature block\r\n# YWJj\r\n# SIG # End signature block\r\n'
        self.assertEqual(module.verify_signed_script_body(source, source + envelope), digest(source))
        self.assertEqual(module.verify_signed_script_body(source + b"\r\n", source + envelope), digest(source + b"\r\n"))
        for signed in (source, source.replace(b"original", b"modified") + envelope,
                       source + b"\r\n# changed" + envelope, source + envelope + b"Write-Output 1",
                       source + envelope + envelope, source + envelope.replace(b"YWJj", b"!!!!"),
                       source + envelope.replace(b"YWJj", b"YWJj====")):
            with self.subTest(signed=signed):
                with self.assertRaisesRegex(ValueError, "PROMOTION_.*(MISMATCH|INVALID)"):
                    module.verify_signed_script_body(source, signed)

    def test_promotion_rejects_same_version_different_script_even_with_matching_pins(self):
        source, stage, proof, output, pins = self.promotion_fixture()
        engine = source / module.ENGINE_NAME
        engine.write_bytes(engine.read_bytes() + b"# different code\r\n")
        pins["expected_source_engine_sha256"] = digest(engine.read_bytes())
        with self.assertRaisesRegex(ValueError, "PROMOTION_SCRIPT_BODY_MISMATCH"):
            module.prepare_signed_dist(source, stage, proof, output, **pins)
        self.assertFalse(output.exists())

    def release_info(self):
        return {"tagName": f"mel-companion-windows-v{VERSION}-{SHA[:12]}",
                "isDraft": False, "isPrerelease": False,
                "assets": [{"name": name, "size": 1} for name in (
                    f"MEL-Windows-{VERSION}.zip", f"MEL-Windows-{VERSION}.release.json",
                    "MEL-Computer-Companion.ps1", "signed-engine-receipt.json")]}

    def test_release_identity_and_exact_assets(self):
        info = self.release_info()
        self.assertEqual(module.verify_release_identity(info, SHA, VERSION, SHA), info["tagName"])
        for change in ({"tagName": "other"}, {"isDraft": True}, {"isPrerelease": True}):
            with self.assertRaisesRegex(ValueError, "RELEASE_ID_MISMATCH"):
                module.verify_release_identity({**info, **change}, SHA, VERSION, SHA)
        with self.assertRaisesRegex(ValueError, "RELEASE_ID_MISMATCH"):
            module.verify_release_identity(info, SHA, VERSION, "b" * 40)

    def test_release_rejects_duplicate_unlisted_and_oversized_assets(self):
        for change in ({"name": "unknown"}, {"name": "signed-engine-receipt.json"},
                       {"size": 0}, {"size": 257 * 1024 * 1024}, {"size": True}):
            info = self.release_info()
            info["assets"][0].update(change)
            with self.assertRaisesRegex(ValueError, "RELEASE_ASSET_INVALID"):
                module.verify_release_identity(info, SHA, VERSION, SHA)
        info = self.release_info()
        info["assets"].pop()
        with self.assertRaisesRegex(ValueError, "RELEASE_INVENTORY_MISMATCH"):
            module.verify_release_identity(info, SHA, VERSION, SHA)

    def test_candidate_workflow_is_read_only_and_owner_fenced(self):
        workflow = (Path(__file__).resolve().parents[2] /
                    ".github/workflows/prepare-signed-engine-candidate.yml").read_text()
        self.assertIn("contents: read", workflow)
        self.assertNotIn("contents: write", workflow)
        self.assertNotIn("wrangler deploy", workflow)
        self.assertNotIn("CLOUDFLARE_API_TOKEN", workflow)
        self.assertLess(workflow.index("Require owner approval"),
                        workflow.index("Checkout exact source"))
        self.assertIn('test "$GITHUB_ACTOR" = "$GITHUB_REPOSITORY_OWNER"', workflow)
        self.assertIn("PREPARE_SIGNED_ENGINE", workflow)
        self.assertIn("--approved-publisher", workflow)
        self.assertIn("--approved-engine-sha256", workflow)
        self.assertIn("--release-info", workflow)
        self.assertIn("--prepare-dist", workflow)


if __name__ == "__main__":
    unittest.main()
