import hashlib
import json
import pathlib
import struct
import sys
import tempfile
import unittest
import zlib

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "tools" / "mini-updater"))
from plan_ota_upgrade import prepare_full_dump, assess_remote_recovery
from local_readonly_preflight import assess_security_and_identity

def sha(b):
    return hashlib.sha256(b).hexdigest()

def image():
    header = bytearray(24)
    header[0], header[1], header[12], header[23] = 0xe9, 1, 9, 1
    data = b"\x01\x02\x03\x04"
    blob = bytes(header) + struct.pack("<II", 0x3fc90000, len(data)) + data
    blob += bytes((15 - len(blob) % 16) % 16) + bytes([0xef ^ 1 ^ 2 ^ 3 ^ 4])
    return blob + hashlib.sha256(blob).digest()

def dump(outside=False):
    raw = bytearray(b"\xff" * (16 * 1024 * 1024))
    entries = [
        (1, 0, 0xf000, 8192, b"otadata"),
        (0, 0x10, 0x20000, 0x600000, b"ota_0"),
        (0, 0x11, 0x1000000 if outside else 0x620000, 0x600000, b"ota_1"),
    ]
    table = b"".join(struct.pack("<2sBBII16sI", b"\xaa\x50", t, s, o, n, label, 0) for t,s,o,n,label in entries)
    raw[0x8000:0x8000+len(table)] = table
    entry = bytearray(b"\xff" * 32)
    struct.pack_into("<I", entry, 0, 1)
    struct.pack_into("<II", entry, 24, 2, zlib.crc32(entry[:4], 0xffffffff))
    raw[0xf000:0xf020] = entry
    app = image()
    raw[0x20000:0x20000+len(app)] = app
    return bytes(raw)

class FullBackupPlannerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.backup = pathlib.Path(self.temp.name) / "flash.bin"
        self.fw = pathlib.Path(self.temp.name) / "candidate.bin"
        self.fw.write_bytes(image())

    def plan(self, data, expected=None, fw_sha=None):
        self.backup.write_bytes(data)
        return prepare_full_dump(self.backup, expected if expected is not None else sha(data),
                                 self.fw, fw_sha if fw_sha is not None else sha(image()))

    def test_verified_full_dump_preserves_all_write_gates(self):
        plan = self.plan(dump())
        self.assertEqual(plan["backup_source"], "sha256_pinned_full_flash_dump")
        self.assertEqual(plan["inactive_offset"], "0x620000")
        for key in ("flash_allowed","flash_performed","running_slot_verified_on_device","operator_present","ota_rollback_on_real_device_verified"):
            self.assertIs(plan[key], False)

    def test_wrong_hash(self):
        with self.assertRaisesRegex(ValueError, "FULL_BACKUP_SHA256_OR_SIZE_MISMATCH"):
            self.plan(dump(), "0"*64)

    def test_truncated(self):
        with self.assertRaisesRegex(ValueError, "FULL_BACKUP_SHA256_OR_SIZE_MISMATCH"):
            self.plan(dump()[:-1])

    def test_inactive_partition_outside_dump(self):
        with self.assertRaisesRegex(ValueError, "FULL_BACKUP_PARTITION_OUT_OF_BOUNDS"):
            self.plan(dump(True))

    def test_invalid_firmware_hash(self):
        with self.assertRaisesRegex(ValueError, "FIRMWARE_SHA256_MISMATCH"):
            self.plan(dump(), fw_sha="0"*64)

    def test_corrupted_previous_image(self):
        data = bytearray(dump())
        data[0x20020] ^= 1
        with self.assertRaises(ValueError):
            self.plan(bytes(data))


    def remote_fixture(self):
        raw = dump()
        plan = self.plan(raw)
        live_dir = pathlib.Path(self.temp.name) / "live"
        recovery_dir = pathlib.Path(self.temp.name) / "recovery"
        live_dir.mkdir()
        recovery_dir.mkdir()
        parts, ota = raw[0x8000:0x9000], raw[0xf000:0x11000]
        previous = raw[0x20000:0x620000]
        live = {
            "schema": "mel-mini-live-readonly-preflight/v2",
            "read_only": True, "flash_performed": False, "flash_allowed": False,
            "partition_valid": True, "ota_metadata_unambiguous": True,
            "ota_slot_from_metadata": "ota_0",
            "candidate": {"sha256": plan["candidate_firmware_sha256"]},
            "chip_id": {"exit_code": 0}, "flash_id": {"exit_code": 0},
            "partition_readback": {"exit_code": 0, "sha256": sha(parts)},
            "ota_readback": {"exit_code": 0, "sha256": sha(ota)},
        }
        (live_dir / "preflight.json").write_text(json.dumps(live))
        (live_dir / "partitions-0x8000.bin").write_bytes(parts)
        (live_dir / "otadata.bin").write_bytes(ota)
        material = {"partitions.bin": parts, "otadata.bin": ota,
                    "ota_0.bin": previous, "ota0-recovery-app.bin": image()}
        manifest = {"schema": "mel.mini.recovery-preparation/v1",
                    "backup_sha256": plan["full_flash_backup_sha256"],
                    "candidate_sha256": plan["candidate_firmware_sha256"],
                    "files": {}}
        for name, data in material.items():
            (recovery_dir / name).write_bytes(data)
            manifest["files"][name] = {"bytes": len(data), "sha256": sha(data)}
        (recovery_dir / "recovery-manifest.json").write_text(json.dumps(manifest))
        return plan, live_dir, recovery_dir


    def add_security(self, live):
        p = live / "preflight.json"
        e = json.loads(p.read_text())
        common = "Chip type: ESP32-S3 (QFN56)\nMAC: 02:00:00:00:00:01\n"
        for key in ("chip_id", "flash_id", "partition_readback", "ota_readback"):
            e[key]["stdout"] = common
        e["flash_id"]["stdout"] += "Detected flash size: 16MB\n"
        e["security_info"] = {"exit_code": 0, "stdout": common +
            "Chip ID: 9\nSecure Boot: Disabled\nFlash Encryption: Disabled\n"}
        e["live_security"] = assess_security_and_identity(e)
        p.write_text(json.dumps(e))
        return p, e

    def test_remote_security_bound_to_one_chip(self):
        plan, live, recovery = self.remote_fixture()
        self.add_security(live)
        result = assess_remote_recovery(plan, live, recovery)
        self.assertIs(result["flash_encryption_and_secure_boot_verified"], True)
        self.assertIs(result["live_security"]["same_chip_across_usb_probes"], True)
        self.assertIs(result["flash_allowed"], False)

    def test_remote_rejects_changed_chip(self):
        plan, live, recovery = self.remote_fixture()
        p, e = self.add_security(live)
        e["ota_readback"]["stdout"] = e["ota_readback"]["stdout"].replace("00:01", "00:02")
        p.write_text(json.dumps(e))
        with self.assertRaisesRegex(ValueError, "MINI_LIVE_CHIP_IDENTITY_CHANGED"):
            assess_remote_recovery(plan, live, recovery)

    def test_remote_rejects_protected_flash(self):
        plan, live, recovery = self.remote_fixture()
        p, e = self.add_security(live)
        e["security_info"]["stdout"] = e["security_info"]["stdout"].replace("Flash Encryption: Disabled", "Flash Encryption: Enabled")
        e["live_security"] = assess_security_and_identity(e)
        p.write_text(json.dumps(e))
        with self.assertRaisesRegex(ValueError, "MINI_REMOTE_LIVE_SECURITY_MISMATCH"):
            assess_remote_recovery(plan, live, recovery)

    def test_remote_rejects_forged_security_summary(self):
        plan, live, recovery = self.remote_fixture()
        p, e = self.add_security(live)
        e["live_security"]["device_mac_sha256"] = "0"*64
        p.write_text(json.dumps(e))
        with self.assertRaisesRegex(ValueError, "MINI_REMOTE_LIVE_SECURITY_MISMATCH"):
            assess_remote_recovery(plan, live, recovery)

    def test_remote_mode_does_not_require_physical_operator(self):
        plan = assess_remote_recovery(*self.remote_fixture())
        self.assertIs(plan["physical_operator_required"], False)
        self.assertIs(plan["remote_recovery_material_verified"], True)
        self.assertIs(plan["remote_usb_readback_matches_backup"], True)
        for key in ("flash_allowed", "flash_performed", "remote_restore_exercised",
                    "running_slot_verified_on_device", "remote_write_authorization_verified"):
            self.assertIs(plan[key], False)

    def test_remote_rejects_changed_live_bytes(self):
        plan, live, recovery = self.remote_fixture()
        p = live / "otadata.bin"
        data = bytearray(p.read_bytes())
        data[-1] ^= 1
        p.write_bytes(data)
        with self.assertRaisesRegex(ValueError, "MINI_REMOTE_LIVE_READBACK_CHANGED"):
            assess_remote_recovery(plan, live, recovery)

    def test_remote_rejects_corrupted_recovery_app(self):
        plan, live, recovery = self.remote_fixture()
        p = recovery / "ota0-recovery-app.bin"
        p.write_bytes(b"bad")
        with self.assertRaisesRegex(ValueError, "MINI_REMOTE_RECOVERY_FILE_MISMATCH"):
            assess_remote_recovery(plan, live, recovery)

    def test_remote_rejects_wrong_candidate(self):
        plan, live, recovery = self.remote_fixture()
        p = live / "preflight.json"
        evidence = json.loads(p.read_text())
        evidence["candidate"]["sha256"] = "0"*64
        p.write_text(json.dumps(evidence))
        with self.assertRaisesRegex(ValueError, "MINI_REMOTE_RECOVERY_DIGEST_MISMATCH"):
            assess_remote_recovery(plan, live, recovery)

    def test_remote_rejects_failed_usb_probe(self):
        plan, live, recovery = self.remote_fixture()
        p = live / "preflight.json"
        evidence = json.loads(p.read_text())
        evidence["chip_id"]["exit_code"] = 1
        p.write_text(json.dumps(evidence))
        with self.assertRaisesRegex(ValueError, "MINI_REMOTE_USB_PROBE_FAILED"):
            assess_remote_recovery(plan, live, recovery)


if __name__ == "__main__":
    unittest.main()
