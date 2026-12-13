import importlib.util
import unittest
from pathlib import Path

path = Path(__file__).resolve().parents[1] / "scripts" / "companion-recovery-vault.py"
spec = importlib.util.spec_from_file_location("vault", path)
vault = importlib.util.module_from_spec(spec)
spec.loader.exec_module(vault)


class RecoveryVaultTests(unittest.TestCase):
    def setUp(self):
        self.pins = dict(sha="a"*40, publisher="B"*40, engine_hash="c"*64, package_hash="d"*64)
        self.proof = dict(source_sha="a"*40, engine_stage_verified=True, engine_sha256="c"*64,
                          package_sha256="d"*64, version="2.3.24", engine_version="1.5.48")
        self.stage = dict(package_signer_thumbprint="B"*40, authenticode_valid=True)

    def verify(self):
        return vault.recovery_receipt(self.proof, self.stage, **self.pins)

    def test_receipt_never_confers_authority(self):
        receipt = self.verify()
        self.assertTrue(receipt["archive_integrity_verified"])
        for name in ("activation_approved", "production_deployed", "installed_publisher_verified",
                     "authenticode_verified_by_this_tool", "remote_execution_verified"):
            self.assertIs(receipt[name], False)

    def test_wrong_pins_rejected(self):
        for name, bad in (("sha", "e"*40), ("publisher", "E"*40),
                          ("engine_hash", "e"*64), ("package_hash", "e"*64)):
            with self.subTest(name=name):
                good = self.pins[name]
                self.pins[name] = bad
                with self.assertRaisesRegex(ValueError, "RECOVERY_PIN_MISMATCH"):
                    self.verify()
                self.pins[name] = good

    def test_false_or_missing_signing_receipt_rejected(self):
        for invalid in (False, None, "true", 1):
            self.stage["authenticode_valid"] = invalid
            with self.assertRaisesRegex(ValueError, "RECOVERY_PIN_MISMATCH"):
                self.verify()

    def test_no_verified_stage_rejected(self):
        self.proof["engine_stage_verified"] = False
        with self.assertRaisesRegex(ValueError, "RECOVERY_PIN_MISMATCH"):
            self.verify()

    def test_malformed_pin_rejected(self):
        self.pins["publisher"] = "not-a-thumbprint"
        with self.assertRaisesRegex(ValueError, "RECOVERY_PIN_INVALID"):
            self.verify()


if __name__ == "__main__":
    unittest.main()
