import hashlib
import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "activation", Path(__file__).resolve().parents[2] / "scripts/check-signed-engine-activation.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class SignedActivationCompatibilityTest(unittest.TestCase):
    def setUp(self):
        self.body = b'\xef\xbb\xbfparam()\n$Version = "1.5.45"\n'
        self.signed = self.body + b'# signature fixture\n'
        self.receipt = {
            "schema": "mel.signed-engine-dist-candidate.v1",
            "source_sha": "a" * 40,
            "source_engine_sha256": hashlib.sha256(self.body).hexdigest(),
            "signed_script_body_sha256": hashlib.sha256(self.body).hexdigest(),
            "engine_sha256": hashlib.sha256(self.signed).hexdigest(),
            "engine_version": "1.5.45",
            "source_script_body_preserved": True,
            "original_dist_unchanged": True,
            "production_deployed": False, "activation_approved": False
        }
    def classify(self, asset, dist):
        return module.classify(self.receipt, "b" * 40, asset, dist)
    def test_exact_body(self):
        result = self.classify(self.body, self.body)
        self.assertEqual(result["status"], "EXACT_BODY_MATCH")
        self.assertTrue(result["body_compatible"])
        self.assertFalse(result["activation_approved"])
        self.assertFalse(result["production_deployed"])
    def test_exact_signed(self):
        self.assertEqual(self.classify(self.signed, self.signed)["status"], "ALREADY_SIGNED_EXACT_BYTES")
    def test_new_engine(self):
        newer = self.body.replace(b'1.5.45', b'1.5.46')
        result = self.classify(newer, newer)
        self.assertEqual(result["status"], "TARGET_ENGINE_CHANGED")
        self.assertFalse(result["body_compatible"])
        self.assertEqual(result["target_engine_version"], "1.5.46")
    def test_same_version_changed_code(self):
        other = self.body + b'# different source\n'
        self.assertFalse(self.classify(other, other)["body_compatible"])
    def test_divergence(self):
        self.assertEqual(self.classify(self.body, self.signed)["status"], "TARGET_ENGINE_ASSET_DIST_DIVERGED")
    def test_fabricated_approval_rejected(self):
        self.receipt["activation_approved"] = True
        with self.assertRaisesRegex(ValueError, "RECEIPT_INVALID"):
            self.classify(self.body, self.body)
    def test_wrong_digest_rejected(self):
        self.receipt["signed_script_body_sha256"] = "0" * 64
        with self.assertRaisesRegex(ValueError, "RECEIPT_INVALID"):
            self.classify(self.body, self.body)
    def test_no_version_rejected(self):
        with self.assertRaisesRegex(ValueError, "VERSION_INVALID"):
            self.classify(b'param()', b'param()')
if __name__ == "__main__":
    unittest.main()
