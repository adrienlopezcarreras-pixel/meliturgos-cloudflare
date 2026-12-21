"""Negative cases for the isolated pre-signing evidence, never run the engine."""
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("integrated", ROOT / "scripts/windows/prepare_integrated_max2.py")
qa = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(qa)
PROOF = "152e1ff77fbafd00f7abb01a50fb5e2f16611be96356d02ef8d666c3bf0520d8"


class IntegratedReview(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # The release workflow checks out the original repository separately.
        cls.source = (Path(os.environ.get("MAX2_REVIEW_SOURCE", ROOT)) / "assets" / qa.NAME).read_bytes()
        if qa.sha(cls.source) != qa.UPSTREAM:
            raise ValueError("tests require the pinned 1.5.50 source checkout")

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve() / "review"
        self.engine = self.root / "stage" / qa.NAME
        self.proof = self.root / qa.MANIFEST
        self.assertEqual(PROOF, qa.prepare(self.root, self.source))

    def test_only_three_path_changes_and_exact_reversal(self):
        data = self.engine.read_bytes()
        self.assertEqual(435096, len(data))
        self.assertIn(b'$Version = "1.5.50"', data)
        self.assertIn(b"max2_observed_cpu_guard_contract = 'v3'", data)
        self.assertEqual(self.source, data.replace(b"VIA ONE\\Companion", b"MEL"))
        self.assertEqual([11, 2900, 6166], [
            i for i, (a, b) in enumerate(zip(self.source.splitlines(), data.splitlines()), 1) if a != b
        ])
        self.assertEqual(3, (self.root / qa.PATCH).read_bytes().count(b"@@ -"))
        self.assertEqual(PROOF, qa.verify(self.root, self.source))
        proof = json.loads(self.proof.read_bytes())
        self.assertEqual([{"name": qa.NAME, "bytes": len(data), "sha256": qa.sha(data)}], proof["files"])
        for flag in ["independent_security_approved", "signing_approved", "release_approved", "signed"]:
            self.assertIs(proof[flag], False)

    def test_existing_stage_never_rewritten(self):
        with self.assertRaises(FileExistsError):
            qa.prepare(self.root, self.source)
        self.assertEqual(PROOF, qa.verify(self.root, self.source))

    def test_changed_source_rejected_before_creation(self):
        dest = self.root.parent / "other"
        for data in (self.source + b" ", self.source[:-1], self.engine.read_bytes(), self.source.replace(b"v3", b"v2")):
            with self.assertRaises(ValueError):
                qa.prepare(dest, data)
            self.assertFalse(dest.exists())

    def invalid(self):
        with self.assertRaises(ValueError):
            qa.verify(self.root, self.source)

    def test_changed_engine(self):
        self.engine.write_bytes(self.source)
        self.invalid()

    def test_standalone_or_self_approved_manifest(self):
        proof = json.loads(self.proof.read_bytes())
        for edit in [{"files": [{"name": qa.NAME, "sha256": qa.UPSTREAM}]}, {"release_approved": True},
                     {"files": proof["files"] * 2}, {"source_sha": "0" * 40}]:
            self.proof.write_bytes((json.dumps({**proof, **edit}, indent=2, sort_keys=True) + "\n").encode())
            self.invalid()

    def test_extra_file_including_hidden(self):
        (self.engine.parent / ".other").write_bytes(b"added")
        self.invalid()

    def test_changed_diff(self):
        (self.root / qa.PATCH).write_bytes(b"")
        self.invalid()

    def test_wrong_archive_content_or_inventory(self):
        with zipfile.ZipFile(self.root / qa.ARCHIVE, "w") as archive:
            archive.writestr(qa.NAME, b"x" * self.engine.stat().st_size)
        self.invalid()
        with zipfile.ZipFile(self.root / qa.ARCHIVE, "w") as archive:
            archive.writestr(qa.NAME, self.engine.read_bytes())
            archive.writestr("other", b"other")
        self.invalid()

    def test_hardlink_rejected(self):
        os.link(self.engine, self.root.parent / "alias")
        self.invalid()

    def test_path_escape(self):
        with self.assertRaises(ValueError):
            qa.prepare(self.root / ".." / "other", self.source)

    @unittest.skipIf(os.name == "nt", "Windows symlinks require additional privilege")
    def test_redirected_parent(self):
        alias = self.root.parent / "redirect"
        alias.symlink_to(self.root, target_is_directory=True)
        with self.assertRaises(ValueError):
            qa.prepare(alias / "unwanted", self.source)
        self.assertFalse((self.root / "unwanted").exists())


if __name__ == "__main__":
    unittest.main()
