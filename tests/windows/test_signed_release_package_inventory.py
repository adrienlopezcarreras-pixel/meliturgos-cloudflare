import hashlib
import importlib.util
import json
import tempfile
import unittest
import warnings
import zipfile
from pathlib import Path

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
        self.files["MEL-Computer-Companion.ps1"] = b'\xef\xbb\xbf$Version = "1.5.45"\r\n'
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
        (source / module.ENGINE_NAME).write_bytes(b'\xef\xbb\xbf$Version = "1.5.45"\r\n# unsigned')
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


if __name__ == "__main__":
    unittest.main()
