import base64
import importlib.util
import pathlib
import tempfile
import unittest
from unittest.mock import patch

ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("evidence", ROOT / "tools/mel-device-screen-evidence.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

class EvidenceTests(unittest.TestCase):
    def records(self):
        raw = bytes([255, 0, 64]) * (m.WIDTH * m.HEIGHT)
        yield b"MELSCREEN BEGIN 1 320 480 RGB888 460800"
        for seq, off in enumerate(range(0, len(raw), m.CHUNK)):
            yield b"MELSCREEN DATA %d %s" % (seq, base64.b64encode(raw[off:off+m.CHUNK]))
        yield b"MELSCREEN END %d %08x" % (len(raw)//m.CHUNK, m.fnv1a(raw))

    def test_complete_frame(self):
        decoder = m.MiniFrame()
        decoder.feed(b"MELSCREEN DATA 3 AA==")
        for record in self.records():
            result = decoder.feed(record)
        self.assertEqual(m.validate_png(result), (320, 480))

    def test_checksum_known_vector(self):
        self.assertEqual(m.fnv1a(b"hello"), 0x4f9f2cab)

    def test_sequence_and_size_fail_closed(self):
        decoder = m.MiniFrame()
        decoder.feed(next(self.records()))
        with self.assertRaises(ValueError):
            decoder.feed(b"MELSCREEN DATA 1 AA==")
        with self.assertRaises(ValueError):
            decoder.feed(b"MELSCREEN DATA 0 AA==")
        with self.assertRaises(ValueError):
            decoder.feed(b"MELSCREEN END 0 811c9dc5")

    def test_bad_checksum(self):
        decoder = m.MiniFrame()
        records = list(self.records())
        for record in records[:-1]:
            decoder.feed(record)
        with self.assertRaises(ValueError):
            decoder.feed(b"MELSCREEN END 1920 00000000")

    def test_cancelled_and_duplicate(self):
        decoder = m.MiniFrame()
        decoder.feed(next(self.records()))
        with self.assertRaises(ValueError):
            decoder.feed(next(self.records()))
        with self.assertRaises(ValueError):
            decoder.feed(b"MELSCREEN ERROR CANCELLED_OR_ENCODE")

    def test_png_corruption(self):
        png = m.rgb_png(bytes(m.SIZE))
        self.assertEqual(m.validate_png(png), (320, 480))
        for bad in [png[:-1], png + b"x", png[:40] + bytes([png[40]^1]) + png[41:]]:
            with self.assertRaises(ValueError):
                m.validate_png(bad)

    def test_focus_requires_exact_package(self):
        self.assertTrue(m.mel_focused("  mCurrentFocus=Window{abc u0 fr.veriteinterdite.mel/.MainActivity}"))
        self.assertFalse(m.mel_focused("  mCurrentFocus=Window{abc u0 fr.veriteinterdite.mel.fake/.MainActivity}"))
        self.assertFalse(m.mel_focused("  mCurrentFocus=null"))

    def test_adb_capture_focus_change(self):
        png = m.rgb_png(bytes(m.SIZE))
        focused = b"mCurrentFocus=Window{abc u0 fr.veriteinterdite.mel/.MainActivity}"
        with patch.object(m, "adb_run", side_effect=[b"device", focused, png, b"mCurrentFocus=null"]):
            with self.assertRaises(RuntimeError):
                m.capture_android("adb", "test")
        with patch.object(m, "adb_run", side_effect=[b"device", focused, png, focused]):
            self.assertEqual(m.capture_android("adb", "test"), png)

    def test_android_focus_uses_full_window_dump(self):
        png = m.rgb_png(bytes(m.SIZE))
        focus = b"mCurrentFocus=Window{abc u0 fr.veriteinterdite.mel/.MainActivity}"
        with patch.object(m, "adb_run", side_effect=[b"device", focus, png, focus]) as run:
            self.assertEqual(m.capture_android("adb", "test"), png)
            for index in (1, 3):
                self.assertEqual(run.call_args_list[index].args[2:], ("shell", "dumpsys", "window"))
        self.assertFalse(m.mel_focused("mCurrentFocus=null\nmCurrentFocus=Window{abc u0 fr.veriteinterdite.mel/.MainActivity}"))

    def test_adb_stage_timeout_is_bounded_and_redacted(self):
        focused = b"mCurrentFocus=Window{abc u0 fr.veriteinterdite.mel/.MainActivity}"
        error = m.subprocess.TimeoutExpired(["adb", "private-serial"], 5, output=b"private-screen")
        with patch.object(m, "adb_run", side_effect=[b"device", focused, error]) as run:
            with self.assertRaisesRegex(RuntimeError, "^ADB_CAPTURE_TIMEOUT:screencap$"):
                m.capture_android("adb", "test")
            self.assertEqual(run.call_count, 3)
            self.assertTrue(all(0 < call.kwargs["timeout"] <= 5 for call in run.call_args_list[:2]))
            self.assertTrue(5 < run.call_args_list[2].kwargs["timeout"] <= 20)

    def test_adb_foreground_failure_does_not_capture(self):
        with patch.object(m, "adb_run", side_effect=[b"device", b"mCurrentFocus=null"]) as run:
            with self.assertRaisesRegex(RuntimeError, "foreground application"):
                m.capture_android("adb", "test")
            self.assertEqual(run.call_count, 2)

    def test_ota_version_owns_manifest_string(self):
        source = (ROOT / "firmware/waveshare-terminal/main/mel_terminal.cpp").read_text(encoding="utf-8")
        ota = source.split("static void update_task(void *) {", 1)[1].split("static void heartbeat_task", 1)[0]
        self.assertIn("const std::string ver =", ota)
        self.assertIn("ver.empty() || ver == MEL_FW_VERSION", ota)
        self.assertLess(ota.index("const std::string ver ="), ota.index("std::string update_key"))
        self.assertLess(ota.index("if (root) cJSON_Delete(root);", ota.index("std::string update_key")), ota.index("Installation verifiee de MEL"))

    def test_save_no_overwrite(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = pathlib.Path(tmp) / "screen.png"
            png = m.rgb_png(bytes(m.SIZE))
            proof = m.save_evidence(out, png, "mini")
            self.assertFalse(proof["physical_panel_verified"])
            self.assertEqual(out.read_bytes(), png)
            with self.assertRaises(FileExistsError):
                m.save_evidence(out, png, "mini")

if __name__ == "__main__":
    unittest.main()
