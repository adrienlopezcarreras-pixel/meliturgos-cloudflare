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


if __name__ == "__main__":
    unittest.main()
