import importlib.util
import pathlib
import unittest

PATH = pathlib.Path(__file__).resolve().parents[2] / "scripts/windows/assess-companion-lab-stability.py"
SPEC = importlib.util.spec_from_file_location("assessment", PATH)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)
PIN = "a" * 64


def fixture():
    return dict(schema="via.companion.lab-stability-evidence.v1",
                candidate_sha256=PIN, isolated_lab=True, production_connected=False,
                scan_completed=True, detection_count=0, crash_count=0, restart_count=0,
                samples=[dict(elapsed_seconds=t, pid=123, alive=True,
                              heartbeat=True, protection_active=True)
                         for t in range(0, 1801, 15)])


class StabilityTests(unittest.TestCase):
    def assert_rejected(self, evidence, reason):
        result = MODULE.assess(evidence, PIN)
        self.assertIn(reason, result["blockers"])
        self.assertEqual(result["state"], "EVIDENCE_INCONSISTENT")
        self.assertIs(result["release_approved"], False)

    def test_complete_record_not_an_approval(self):
        result = MODULE.assess(fixture(), PIN)
        self.assertEqual(result["state"], "CONSISTENT_FOR_REVIEW")
        for field in ("authenticated", "malware_clearance", "release_approved"):
            self.assertIs(result[field], False)

    def test_short_run(self):
        data = fixture()
        data["samples"] = data["samples"][:9]
        self.assert_rejected(data, "DURATION_INSUFFICIENT")

    def test_gap(self):
        data = fixture()
        del data["samples"][5:8]
        self.assert_rejected(data, "OBSERVATION_GAP_OR_ORDER")

    def test_duplicate_time(self):
        data = fixture()
        data["samples"][3]["elapsed_seconds"] = 30
        self.assert_rejected(data, "OBSERVATION_GAP_OR_ORDER")

    def test_pid_change(self):
        data = fixture()
        data["samples"][50]["pid"] = 456
        self.assert_rejected(data, "PROCESS_IDENTITY_CHANGED")

    def test_heartbeat_lost(self):
        data = fixture()
        data["samples"][8]["heartbeat"] = False
        self.assert_rejected(data, "LIVENESS_UNCONFIRMED")

    def test_protection_disabled(self):
        data = fixture()
        data["samples"][8]["protection_active"] = False
        self.assert_rejected(data, "PROTECTION_UNCONFIRMED")

    def test_detection(self):
        data = fixture()
        data["detection_count"] = 1
        self.assert_rejected(data, "SCAN_EVIDENCE_INCOMPLETE")

    def test_scan_not_completed(self):
        data = fixture()
        data["scan_completed"] = False
        self.assert_rejected(data, "SCAN_EVIDENCE_INCOMPLETE")

    def test_wrong_digest(self):
        data = fixture()
        data["candidate_sha256"] = "b" * 64
        self.assert_rejected(data, "CANDIDATE_MISMATCH")

    def test_production_connected(self):
        data = fixture()
        data["production_connected"] = True
        self.assert_rejected(data, "ISOLATION_UNCONFIRMED")

    def test_crash_and_restart(self):
        data = fixture()
        data.update(crash_count=1, restart_count=1)
        self.assert_rejected(data, "CRASH_EVIDENCE_INCOMPLETE")
        self.assert_rejected(data, "RESTART_EVIDENCE_INCOMPLETE")

    def test_missing_and_malformed(self):
        self.assert_rejected(None, "SCHEMA_INVALID")
        data = fixture()
        data["samples"][0] = None
        self.assert_rejected(data, "SAMPLE_INVALID")

    def test_duplicate_json_keys(self):
        with self.assertRaises(ValueError):
            MODULE.unique_pairs([("a", 1), ("a", 2)])


if __name__ == "__main__":
    unittest.main()
