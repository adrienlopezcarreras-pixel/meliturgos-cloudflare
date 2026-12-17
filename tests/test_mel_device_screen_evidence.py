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

    def test_current_melcap_program_and_wire_format(self):
        main = (ROOT / "firmware/waveshare-terminal/main/main.cpp").read_text(encoding="utf-8")
        config = (ROOT / "firmware/waveshare-terminal/sdkconfig.defaults").read_text(encoding="utf-8")
        for flag in ["CONFIG_LV_COLOR_16_SWAP=y", "CONFIG_LV_USE_SNAPSHOT=y"]:
            self.assertIn(flag, config.splitlines())
        for record in ["MELCAP BEGIN %u %u %u", "MELCAP DATA %u %s", "MELCAP END %u"]:
            self.assertIn(record, main)
        dec = m.MiniFrame()
        self.assertIsNone(dec.feed(b"MELCAP DATA 32 0000"))
        self.assertIsNone(dec.feed(b"MELCAP END 307200"))
        dec.feed(b"MELCAP BEGIN 320 480 307200")
        raw = bytes.fromhex("f80007e0001fffff") * (320 * 480 // 4)
        for offset in range(0, len(raw), 32):
            dec.feed(b"MELCAP DATA %d %s" % (offset, raw[offset:offset+32].hex().encode()))
        png = dec.feed(b"MELCAP END 307200")
        expected = bytes.fromhex("ff000000ff000000ffffffff") * (320 * 480 // 4)
        self.assertEqual(png, m.rgb_png(expected))

    def test_current_frame_rejects_mixed_out_of_order_or_short_records(self):
        for record in (b"MELCAP BEGIN 320 480 307200", b"MELCAP DATA 1 " + b"00"*32,
                       b"MELCAP DATA 0 ff", b"MELCAP END 307200", b"MELSCREEN DATA 1 AA==",
                       b"MELCAP ERROR", b"MELCAP DATA 0 " + b"00"*33):
            with self.subTest(record=record):
                decoder = m.MiniFrame()
                decoder.feed(b"MELCAP BEGIN 320 480 307200")
                with self.assertRaises(ValueError):
                    decoder.feed(record)
        with self.assertRaises(ValueError):
            m.MiniFrame().feed(b"MELCAP BEGIN 480 320 307200")

    def test_focus_rejects_a_package_suffix_or_a_label(self):
        for line in ["mCurrentFocus=Window{abc u0 other.fr.veriteinterdite.mel/.MainActivity}",
                     "mCurrentFocus=Window{abc u0 other/.Activity fr.veriteinterdite.mel/.MainActivity}"]:
            self.assertFalse(m.mel_focused(line))

    def test_no_capture_without_consent(self):
        import contextlib
        import io
        import sys
        with tempfile.TemporaryDirectory() as tmp:
            out = pathlib.Path(tmp) / "unauthorized.png"
            argv = ["capture", "--out", str(out), "android", "--serial", "test"]
            with patch.object(sys, "argv", argv), patch.object(m, "adb_run") as call:
                with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
                    m.main()
                call.assert_not_called()
            self.assertFalse(out.exists())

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
