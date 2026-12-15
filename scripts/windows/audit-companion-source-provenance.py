"""Read-only comparison of Windows release inputs against an approved Git commit.

This tool does not compile, execute, sign or distribute software. A match is
not an assessment of code safety, compiler integrity or malware clearance.
"""
import argparse
import hashlib
import json
import re
import stat
import subprocess
from pathlib import Path

INPUTS = (
    "scripts/build-windows-release.ps1",
    "scripts/sign-windows-release.ps1",
    "assets/MEL-Computer-Setup.ps1",
    "assets/MEL-Computer-Companion.ps1",
    "windows-companion/Update-MEL-Computer-Companion.ps1",
    "windows-companion/Mettre-a-jour-MEL.cmd",
    "windows-companion/MEL-PowerShell-Engine.psm1",
    "windows-companion/MEL-PowerShell-Worker.ps1",
    "windows-companion/Test-MEL-PowerShell-Engine.ps1",
    "tools/android-companion/MEL-Android-WiFi-Pairing.ps1",
    "tools/mini-updater/local_readonly_preflight.py",
    "tools/mini-updater/inspect_partitions.py",
    "tools/mini-updater/inspect_ota_state.py",
    "tools/mini-updater/inspect_image.py",
    "windows-companion/MEL-MINI-USB-Preflight.ps1",
    "windows-companion/MEL-MINI-USB-Backup.ps1",
    "dist/MEL-Waveshare-Flash.ps1",
    "windows-companion/Start-MEL-Companion-MCP.ps1",
    "tools/mel-companion-mcp.mjs",
    "docs/MEL-COMPANION-MCP-WINDOWS-LAUNCH.md",
    "scripts/companion-local-ai-benchmark.ps1",
    "scripts/windows/register-companion-catalog-app.ps1",
    "windows-companion/MEL-Packaged-Catalog.ps1",
    "windows-companion/MEL-Packaged-Process-Identity.ps1",
    "windows-companion/MEL-Packaged-Local-Launch.ps1",
    "windows-companion/Applications-Store-MEL.cmd",
    "windows-companion/MEL-Grand-Nettoyage.ps1",
    "windows-companion/MEL-Nettoyage-GitHub.ps1",
    "windows-companion/MEL-Restaurer-Branches.ps1",
    "windows-companion/MEL-Sauvegarde-Locale-D1.ps1",
    "windows-companion/MEL-Companion.cs",
    "windows-companion/MEL-portrait.png",
    "windows-companion/MEL-ADB-WiFi.ps1",
    "windows-companion/ViaLocalActionReceiptContract.cs",
    "windows-companion/ViaLocalActionJournal.cs",
    "windows-companion/ViaLocalImmediateConsentStore.cs",
)
LIMIT = 16 * 1024 * 1024


def git(root, *args):
    return subprocess.check_output(["git", "-C", str(root), *args],
                                   stderr=subprocess.DEVNULL, timeout=30)


def plain_file(root, name):
    node = root
    for part in name.split("/"):
        node = node / part
        info = node.lstat()
        if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
            raise ValueError("REDIRECTED_INPUT")
    if not stat.S_ISREG(info.st_mode):
        raise ValueError("NONREGULAR_INPUT")
    if info.st_size > LIMIT:
        raise ValueError("SIZE_LIMIT")
    with node.open("rb") as stream:
        raw = stream.read(LIMIT + 1)
    if len(raw) > LIMIT:
        raise ValueError("SIZE_LIMIT")
    return raw


def assess(root, commit, names=INPUTS):
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise ValueError("EXACT_COMMIT_REQUIRED")
    root = Path(root).resolve(strict=True)
    head = git(root, "rev-parse", "HEAD").decode("ascii").strip()
    resolved = git(root, "rev-parse", "--verify", commit + "^{commit}").decode("ascii").strip()
    if resolved != commit:
        raise ValueError("COMMIT_MISMATCH")
    rows = []
    for name in names:
        if not re.fullmatch(r"[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*", name) or any(
                p in {".", ".."} for p in name.split("/")):
            raise ValueError("INPUT_PATH_INVALID")
        row = {"path": name}
        try:
            entry = git(root, "ls-tree", commit, "--", name).decode("utf-8").strip()
            mode, kind, oid = entry.split("\t", 1)[0].split()
            if mode not in {"100644", "100755"} or kind != "blob":
                raise ValueError("GIT_INPUT_NOT_REGULAR")
            if int(git(root, "cat-file", "-s", oid)) > LIMIT:
                raise ValueError("SIZE_LIMIT")
            expected = git(root, "cat-file", "blob", oid)
            actual = plain_file(root, name)
            row.update(expected_sha256=hashlib.sha256(expected).hexdigest(),
                       actual_sha256=hashlib.sha256(actual).hexdigest(),
                       exact_match=actual == expected)
        except (OSError, ValueError, subprocess.SubprocessError) as exc:
            row.update(exact_match=False, error=type(exc).__name__)
        rows.append(row)
    ok = head == commit and bool(rows) and all(r["exact_match"] for r in rows)
    return dict(schema="via.companion.source-provenance-audit.v1",
                approved_commit=commit, observed_head=head, inputs=rows,
                state="EXACT_INPUT_MATCH" if ok else "SOURCE_MISMATCH",
                compiler_verified=False, malware_clearance=False,
                release_approved=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("."))
    parser.add_argument("--commit", required=True)
    args = parser.parse_args()
    result = assess(args.root, args.commit)
    print(json.dumps(result, indent=2))
    return 0 if result["state"] == "EXACT_INPUT_MATCH" else 1


if __name__ == "__main__":
    raise SystemExit(main())
