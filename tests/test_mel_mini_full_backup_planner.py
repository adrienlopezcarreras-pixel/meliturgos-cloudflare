import hashlib
import pathlib
import struct
import sys
import tempfile
import unittest
import zlib

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "tools" / "mini-updater"))
from plan_ota_upgrade import prepare_full_dump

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

if __name__ == "__main__":
    unittest.main()
