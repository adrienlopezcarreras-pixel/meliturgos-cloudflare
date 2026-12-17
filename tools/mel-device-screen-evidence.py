#!/usr/bin/env python3
"""Local, opt-in MEL device screen evidence. No desktop capture or flash."""
import argparse
import base64
import binascii
import hashlib
import json
import os
import re
import struct
import subprocess
import time
import zlib
from pathlib import Path

PACKAGE = "fr.veriteinterdite.mel"
WIDTH, HEIGHT = 320, 480
SIZE = WIDTH * HEIGHT * 3
CHUNK = 240
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"

def fnv1a(data):
    value = 2166136261
    for byte in data:
        value = ((value ^ byte) * 16777619) & 0xffffffff
    return value

class MiniFrame:
    """Strict single-frame decoder; unrelated console logs are never saved."""
    def __init__(self):
        self.data = bytearray()
        self.started = False
        self.sequence = 0
        self.protocol = None

    def current_frame(self, line):
        # The ESP32-S3 sends LVGL RGB565 with CONFIG_LV_COLOR_16_SWAP=y.
        # The USB record carries an absolute byte offset, not a sequence.
        if line == b"MELCAP BEGIN 320 480 307200":
            if self.started:
                raise ValueError("duplicate frame header")
            self.started = True
            self.protocol = "MELCAP"
            return None
        chunk = re.fullmatch(rb"MELCAP DATA ([0-9]{1,6}) ([0-9a-fA-F]{1,64})", line)
        if not self.started:
            if chunk or line == b"MELCAP END 307200":
                return None
            raise ValueError("missing frame header")
        if chunk:
            if int(chunk[1]) != len(self.data) or len(chunk[2]) != 64 or len(self.data) >= WIDTH * HEIGHT * 2:
                raise ValueError("invalid RGB565 offset or length")
            self.data.extend(bytes.fromhex(chunk[2].decode("ascii")))
            return None
        if line != b"MELCAP END 307200" or len(self.data) != WIDTH * HEIGHT * 2:
            raise ValueError("incomplete or corrupt RGB565 frame")
        rgb = bytearray()
        for (pixel,) in struct.iter_unpack(">H", self.data):
            r, g, b = pixel >> 11, (pixel >> 5) & 63, pixel & 31
            rgb.extend(((r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2)))
        return rgb_png(bytes(rgb))


    def feed(self, raw):
        line = raw.strip()
        if line.startswith(b"MELCAP "):
            if self.protocol == "MELSCREEN":
                raise ValueError("mixed capture protocols")
            return self.current_frame(line)
        if not line.startswith(b"MELSCREEN "):
            return None
        if self.protocol == "MELCAP":
            raise ValueError("mixed capture protocols")
        if line.startswith(b"MELSCREEN ERROR "):
            raise ValueError("MINI refused capture")
        if line == b"MELSCREEN BEGIN 1 320 480 RGB888 460800":
            if self.started:
                raise ValueError("duplicate frame header")
            self.started = True
            self.protocol = "MELSCREEN"
            return None
        if not self.started:
            # Joining an active local session mid-frame: wait for a fresh header.
            if re.fullmatch(rb"MELSCREEN (?:DATA [0-9]{1,5} [A-Za-z0-9+/=]{1,320}|END [0-9]{1,5} [0-9a-f]{8})", line):
                return None
            raise ValueError("missing frame header")
        match = re.fullmatch(rb"MELSCREEN DATA ([0-9]{1,5}) ([A-Za-z0-9+/=]{1,320})", line)
        if match:
            if int(match[1]) != self.sequence:
                raise ValueError("frame sequence mismatch")
            chunk = base64.b64decode(match[2], validate=True)
            if len(chunk) != min(CHUNK, SIZE - len(self.data)) or not chunk:
                raise ValueError("frame chunk length mismatch")
            self.data.extend(chunk)
            self.sequence += 1
            return None
        match = re.fullmatch(rb"MELSCREEN END ([0-9]{1,5}) ([0-9a-f]{8})", line)
        if match:
            if (int(match[1]) != self.sequence or len(self.data) != SIZE
                    or int(match[2], 16) != fnv1a(self.data)):
                raise ValueError("incomplete or corrupt frame")
            return rgb_png(bytes(self.data))
        raise ValueError("invalid frame record")

def png_chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", binascii.crc32(kind + data) & 0xffffffff)

def rgb_png(rgb):
    if len(rgb) != SIZE:
        raise ValueError("invalid RGB size")
    stride = WIDTH * 3
    rows = b"".join(b"\0" + rgb[i:i+stride] for i in range(0, SIZE, stride))
    return (PNG_MAGIC + png_chunk(b"IHDR", struct.pack(">IIBBBBB", WIDTH, HEIGHT, 8, 2, 0, 0, 0))
            + png_chunk(b"IDAT", zlib.compress(rows, 6)) + png_chunk(b"IEND", b""))

def validate_png(data):
    if len(data) > 32 * 1024 * 1024 or not data.startswith(PNG_MAGIC):
        raise ValueError("invalid PNG")
    pos, dimensions, idat = 8, None, False
    while pos + 12 <= len(data):
        length, kind = struct.unpack_from(">I4s", data, pos)
        end = pos + 12 + length
        if end > len(data):
            raise ValueError("truncated PNG")
        payload = data[pos+8:end-4]
        if binascii.crc32(kind + payload) & 0xffffffff != struct.unpack_from(">I", data, end-4)[0]:
            raise ValueError("PNG CRC mismatch")
        if pos == 8:
            if kind != b"IHDR" or length != 13:
                raise ValueError("missing PNG header")
            dimensions = struct.unpack_from(">II", payload)
            if not all(0 < n <= 8192 for n in dimensions):
                raise ValueError("invalid PNG dimensions")
        if kind == b"IDAT":
            idat = True
        if kind == b"IEND":
            if length or end != len(data) or not idat:
                raise ValueError("invalid PNG ending")
            return dimensions
        pos = end
    raise ValueError("missing PNG ending")

def capture_mini(port, timeout):
    import serial
    from serial.tools import list_ports
    matches = [p for p in list_ports.comports() if p.device.upper() == port.upper()
               and p.vid == 0x303a and p.pid == 0x1001]
    if len(matches) != 1:
        raise RuntimeError("expected one Espressif USB serial device")
    frame = MiniFrame()
    link = serial.Serial(port=None, baudrate=115200, timeout=0.25,
                         rtscts=False, dsrdtr=False)
    try:
        # Set line states before opening. OS/device may still pulse lines.
        link.dtr = False
        link.rts = False
        link.port = port
        link.open()
        print("Lecteur prêt. Sur la MINI, appui long sur les réglages depuis l’écran principal.", flush=True)
        deadline = time.monotonic() + timeout
        pending = bytearray()
        while time.monotonic() < deadline:
            pending.extend(link.read(1024))
            if len(pending) > 8192:
                raise ValueError("oversized serial record")
            while b"\n" in pending:
                line, _, remainder = pending.partition(b"\n")
                pending = bytearray(remainder)
                result = frame.feed(line)
                if result is not None:
                    return result
    finally:
        link.close()
    raise TimeoutError("no complete fresh MINI capture")

def adb_run(adb, serial, *args, timeout=30):
    return subprocess.run([adb, "-s", serial, *args], check=True,
                          capture_output=True, timeout=timeout).stdout

def mel_focused(window_dump):
    lines = [line for line in window_dump.splitlines() if "mCurrentFocus=" in line]
    return len(lines) == 1 and bool(re.match(r"^\s*mCurrentFocus=Window\{[^\s{}]+\s+u\d+\s+" + re.escape(PACKAGE) + r"/[^\s{}]+", lines[0]))

def capture_android(adb, serial):
    # Bound the entire ADB transaction rather than allowing four independent
    # 30-second waits. Never return raw shell output or capture on a focus error.
    deadline = time.monotonic() + 30
    def run(stage, *args):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise RuntimeError("ADB_CAPTURE_TIMEOUT:" + stage)
        try:
            return adb_run(adb, serial, *args, timeout=min(remaining, 20 if stage == "screencap" else 5))
        except subprocess.TimeoutExpired:
            raise RuntimeError("ADB_CAPTURE_TIMEOUT:" + stage) from None
        except subprocess.CalledProcessError:
            raise RuntimeError("ADB_CAPTURE_COMMAND_FAILED:" + stage) from None
        except OSError:
            raise RuntimeError("ADB_CAPTURE_EXECUTION_FAILED:" + stage) from None

    if run("device_state", "get-state").strip() != b"device":
        raise RuntimeError("ADB device not authorized or online")
    def focused(stage):
        return mel_focused(run(stage, "shell", "dumpsys", "window").decode("utf-8", "replace"))
    if not focused("focus_before"):
        raise RuntimeError("MEL must be the foreground application")
    data = run("screencap", "exec-out", "screencap", "-p")
    if not focused("focus_after"):
        raise RuntimeError("foreground changed during capture; discarded")
    validate_png(data)
    return data

def save_evidence(output, data, kind):
    dimensions = validate_png(data)
    # No overwrite; no raw console logs, tokens or automatic uploads.
    with open(output, "xb", opener=lambda path, flags: os.open(path, flags, 0o600)) as target:
        target.write(data)
    return {"device": kind, "file": str(output), "width": dimensions[0],
            "height": dimensions[1], "sha256": hashlib.sha256(data).hexdigest(),
            "evidence": "lvgl_render_snapshot" if kind == "mini" else "android_adb_screen",
            "physical_panel_verified": False}

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--owner-consent", action="store_true", required=True,
                        help="owner authorizes one local capture, no sensitive screen visible")
    sub = parser.add_subparsers(dest="device", required=True)
    mini = sub.add_parser("mini")
    mini.add_argument("--port", required=True)
    mini.add_argument("--timeout", type=int, default=120, choices=range(10, 301), metavar="10..300")
    android = sub.add_parser("android")
    android.add_argument("--adb", default="adb")
    android.add_argument("--serial", required=True)
    args = parser.parse_args()
    if args.out.suffix.lower() != ".png" or args.out.exists():
        parser.error("--out must be a new .png file")
    data = capture_mini(args.port, args.timeout) if args.device == "mini" else capture_android(args.adb, args.serial)
    print(json.dumps(save_evidence(args.out, data, args.device), ensure_ascii=False))

if __name__ == "__main__":
    main()
