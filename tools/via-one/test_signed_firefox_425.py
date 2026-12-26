"""Reproduce the 18 isolated tests on the exact approved VIA Firefox 4.2.5 XPI.

Run from any directory: python test_signed_firefox_425.py /path/to/approved.xpi
No Firefox launch, native registry edits, network requests or real messages.
This verifies exact reviewed bytes and mocked API behavior, not a Mozilla
cryptographic verification or a live end-to-end Firefox qualification.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import zipfile

XPI_SHA = "fc7c4a6b5b1172dda19c8c6be7377e2f5affc9f4bbe8327966658ddcce2acfca"
ENTRY_TESTS = (
    ("classic.js", "a0bf5d68f57964e272e42148a6705414c67d64fea61acbddc894a92e05da488f",
     "test_classic_cold_recovery.cjs", "fc862ab30e179aa749aa954fc3fcad501bfdac02669177f3c314d5c581489bbc", 8),
    ("background.js", "bbd3a8dac6d862eb5b9a5bd942c2636cdaa2409c55e671ccf588702fd88f9766",
     "test_classic_session_persistence.cjs", "11dca05ff077a8110af1bbb5b363927cc48b8e4677c38fe2e2a7e25e6edaf4e6", 10),
)

def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()

def require(condition: bool, message: str) -> None:
    if not condition:
        raise SystemExit(message)

def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("xpi", type=Path)
    args = parser.parse_args()
    require(args.xpi.is_file(), "XPI file missing")
    require(sha(args.xpi.read_bytes()) == XPI_SHA, "Wrong XPI SHA-256")
    node = shutil.which("node")
    require(node is not None, "Node.js not found on PATH")
    root = Path(__file__).resolve().parent
    receipts = []
    with zipfile.ZipFile(args.xpi) as z, tempfile.TemporaryDirectory(prefix="via425-review-") as directory:
        names = z.namelist()
        require(len(names) == len(set(names)), "Duplicate XPI entry")
        manifest = json.loads(z.read("manifest.json"))
        gecko = manifest.get("browser_specific_settings", {}).get("gecko", {})
        require(manifest.get("version") == "4.2.5" and gecko.get("id") == "via-one-test@local.example",
                "Unexpected manifest identity")
        for entry, entry_sha, harness_name, harness_sha, count in ENTRY_TESTS:
            source = z.read(entry)
            require(sha(source) == entry_sha, f"Wrong source SHA-256: {entry}")
            harness = root / harness_name
            require(harness.is_file() and sha(harness.read_bytes()) == harness_sha,
                    f"Wrong harness SHA-256: {harness_name}")
            fixture = Path(directory) / entry
            fixture.write_bytes(source)
            result = subprocess.run([node, str(harness), str(fixture)], check=True,
                                    capture_output=True, text=True, timeout=30)
            receipt = json.loads(result.stdout)
            require(receipt.get("version") == "4.2.5" and receipt.get("sourceSha256") == entry_sha
                    and receipt.get("passed") == count and len(receipt.get("tests", [])) == count
                    and receipt.get("actualBrowser") is False and receipt.get("actualSends") == 0,
                    f"Unexpected receipt: {entry}")
            receipts.append(receipt)
    print(json.dumps({"xpiSha256": XPI_SHA, "version": "4.2.5", "passed": sum(x["passed"] for x in receipts),
                      "actualBrowser": False, "actualSends": 0, "suites": receipts}, indent=2))

if __name__ == "__main__":
    main()