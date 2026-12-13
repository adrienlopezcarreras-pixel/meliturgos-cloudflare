import base64
import hashlib
import importlib.util
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "stage_signed", Path(__file__).resolve().parents[2] / "scripts/stage-approved-companion-engine.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class SignedDeploymentInputTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / module.ENGINE
        self.original = b'\xef\xbb\xbfparam()\n$Version = "1.5.46"\n'
        self.signed = (self.original + b"# SIG # Begin signature block\n# " +
                       base64.b64encode(b"synthetic envelope") + b"\n# SIG # End signature block\n")
        self.path.write_bytes(self.original)
        self.body_pin = hashlib.sha256(self.original).hexdigest()
        self.signed_pin = hashlib.sha256(self.signed).hexdigest()
    def apply(self, signed=None, body_pin=None, signed_pin=None):
        module.replace_engine(self.path, self.original,
            self.signed if signed is None else signed,
            body_sha=self.body_pin if body_pin is None else body_pin,
            signed_sha=self.signed_pin if signed_pin is None else signed_pin)
    def test_exact_overlay_preserves_bytes_and_other_files(self):
        other = self.path.with_name("other.txt")
        other.write_bytes(b"untouched")
        self.apply()
        self.assertEqual(self.path.read_bytes(), self.signed)
        self.assertEqual(other.read_bytes(), b"untouched")
        self.assertEqual({p.name for p in self.path.parent.iterdir()}, {self.path.name, other.name})
    def test_wrong_signed_pin_rejected(self):
        with self.assertRaisesRegex(ValueError, "PIN_MISMATCH"):
            self.apply(signed_pin="0" * 64)
        self.assertEqual(self.path.read_bytes(), self.original)
    def test_wrong_body_pin_rejected(self):
        with self.assertRaisesRegex(ValueError, "PIN_MISMATCH"):
            self.apply(body_pin="0" * 64)
    def test_modified_body_rejected_even_with_matching_signed_pin(self):
        other = self.signed.replace(b"1.5.46", b"1.5.45")
        with self.assertRaisesRegex(ValueError, "SCRIPT_BODY_MISMATCH"):
            self.apply(signed=other, signed_pin=hashlib.sha256(other).hexdigest())
        self.assertEqual(self.path.read_bytes(), self.original)
    def test_dirty_dist_rejected(self):
        self.path.write_bytes(b"unexpected")
        with self.assertRaisesRegex(ValueError, "WORKTREE_CHANGED"):
            self.apply()
        self.assertEqual(self.path.read_bytes(), b"unexpected")
    def test_new_engine_not_downgraded(self):
        newer = self.original.replace(b"1.5.46", b"1.5.47")
        self.assertEqual(module.classify(newer, newer, self.body_pin), "UNPINNED_ENGINE")
    def test_withdraw_unpinned_distribution_preserves_source_and_other_assets(self):
        assets = self.path.parent / "assets"
        dist = self.path.parent / "dist"
        assets.mkdir()
        dist.mkdir()
        source = assets / module.ENGINE
        candidate = dist / module.ENGINE
        source.write_bytes(self.original)
        candidate.write_bytes(self.original)
        other = dist / "other.txt"
        other.write_bytes(b"untouched")
        inventory = module.withdraw_unpinned_engine(source, candidate, self.original)
        self.assertFalse(candidate.exists())
        self.assertEqual(source.read_bytes(), self.original)
        self.assertEqual(other.read_bytes(), b"untouched")
        self.assertEqual(inventory, module.verify.inventory_digest(module.verify.source_inventory(dist, engine_expected=False)))
        with self.assertRaisesRegex(ValueError, "DIST_ENGINE_MISSING"):
            module.verify.source_inventory(dist)
        candidate.write_bytes(self.original)
        with self.assertRaisesRegex(ValueError, "DIST_ENGINE_NOT_WITHDRAWN"):
            module.verify.source_inventory(dist, engine_expected=False)
        self.assertEqual(module.verify.source_inventory(dist)[module.ENGINE],
                         (len(self.original), self.body_pin))

    def test_withdraw_refuses_changed_candidate(self):
        assets = self.path.parent / "assets"
        dist = self.path.parent / "dist"
        assets.mkdir()
        dist.mkdir()
        source = assets / module.ENGINE
        candidate = dist / module.ENGINE
        source.write_bytes(self.original)
        candidate.write_bytes(self.signed)
        with self.assertRaisesRegex(ValueError, "WORKTREE_CHANGED"):
            module.withdraw_unpinned_engine(source, candidate, self.original)
        self.assertEqual(candidate.read_bytes(), self.signed)
        self.assertEqual(source.read_bytes(), self.original)

    def test_exact_source(self):
        self.assertEqual(module.classify(self.original, self.original, self.body_pin), "EXACT_BODY_MATCH")
    def test_divergence(self):
        with self.assertRaisesRegex(ValueError, "DIVERGENCE"):
            module.classify(self.original, self.signed, self.body_pin)

if __name__ == "__main__":
    unittest.main()
