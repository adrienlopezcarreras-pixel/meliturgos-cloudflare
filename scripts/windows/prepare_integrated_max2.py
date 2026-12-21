"""Reproduce the unsigned MAX2 1.5.50 engine for isolated review only."""
import argparse
import difflib
import hashlib
import json
from pathlib import Path
import stat
import subprocess
import zipfile

SOURCE = "d9adc28db73a275d89596a99ceee67e4eb2a6202"
UPSTREAM = "7447b769f3c82ff1822b4d9e8e8da70bac5f1f5e2c04a81b96b81323ad8bacaa"
INTEGRATED = "aa2efe79a8596473e1d16a2c90c1e00553b955571206cb07f535362572c7de88"
NAME = "MEL-Computer-Companion.ps1"
MANIFEST = "external-signing-stage.json"
PATCH = "integrated.diff"
ARCHIVE = "integrated-review.zip"
LAYOUT = (
    (11, b'LOCALAPPDATA "MEL"', b'LOCALAPPDATA "VIA ONE\\Companion"'),
    (2900, b'"MEL\\Sovereignty"', b'"VIA ONE\\Companion\\Sovereignty"'),
    (6166, b'LOCALAPPDATA "MEL"', b'LOCALAPPDATA "VIA ONE\\Companion"'),
)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def original(repo):
    def blob(directory):
        return subprocess.check_output(
            ["git", "--no-replace-objects", "cat-file", "blob", f"{SOURCE}:{directory}/{NAME}"], cwd=repo
        )

    source = blob("assets")
    require(source == blob("dist") and sha(source) == UPSTREAM, "upstream bytes")
    return source


def derive(source):
    require(sha(source) == UPSTREAM, "upstream digest")
    lines = source.splitlines(keepends=True)
    for position, old, new in LAYOUT:
        require(lines[position - 1].count(old) == 1, "unexpected layout")
        lines[position - 1] = lines[position - 1].replace(old, new)
    engine = b"".join(lines)
    require(sha(engine) == INTEGRATED, "integrated digest")
    patch = b"".join(difflib.diff_bytes(
        difflib.unified_diff, source.splitlines(keepends=True), lines,
        b"a/assets/" + NAME.encode(), b"b/assets/" + NAME.encode(), n=0,
    ))
    proof = {
        "schema": "mel.max2.integrated-engine.review.v1",
        "variant": "VIA ONE", "version": "1.5.50", "max2_contract": "v3",
        "source_sha": SOURCE, "upstream_engine_sha256": sha(source),
        "layout_lines": [entry[0] for entry in LAYOUT], "diff_sha256": sha(patch),
        "files": [{"name": NAME, "sha256": sha(engine), "bytes": len(engine)}],
        "independent_security_approved": False, "signing_approved": False,
        "release_approved": False, "signed": False,
    }
    manifest = (json.dumps(proof, indent=2, sort_keys=True) + "\n").encode()
    return engine, patch, manifest


def regular(path, directory=False):
    info = path.lstat()
    kind = stat.S_ISDIR if directory else stat.S_ISREG
    require(kind(info.st_mode) and not getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT,
            "redirected or wrong type")
    if not directory:
        require(info.st_nlink == 1, "linked file")


def check_root(root):
    require(root.is_absolute() and ".." not in root.parts, "absolute isolated path required")
    for parent in reversed(root.parents):
        regular(parent, directory=True)


def verify(root, source):
    check_root(root)
    regular(root, directory=True)
    stage = root / "stage"
    regular(stage, directory=True)
    require(sorted(p.name for p in root.iterdir()) == sorted(["stage", MANIFEST, PATCH, ARCHIVE]), "root inventory")
    require([p.name for p in stage.iterdir()] == [NAME], "stage inventory")
    engine, patch, manifest = derive(source)
    for path, data in [(stage / NAME, engine), (root / PATCH, patch), (root / MANIFEST, manifest)]:
        regular(path)
        require(path.stat().st_size == len(data) and path.read_bytes() == data, "file mismatch")
    archive = root / ARCHIVE
    regular(archive)
    with zipfile.ZipFile(archive) as z:
        require(z.namelist() == [NAME] and z.getinfo(NAME).file_size == len(engine), "archive inventory")
        require(z.read(NAME) == engine, "archive bytes")
    require(archive.read_bytes() == archive_bytes(engine), "archive mismatch")
    return sha(manifest)


def archive_bytes(engine):
    import io
    # Stored, fixed metadata. Never publish this temporary scan input.
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        info = zipfile.ZipInfo(NAME)
        info.create_system = 3
        info.external_attr = 0o100600 << 16
        z.writestr(info, engine)
    return buf.getvalue()


def prepare(root, source):
    engine, patch, manifest = derive(source)
    check_root(root)
    root.mkdir(mode=0o700)
    stage = root / "stage"
    stage.mkdir(mode=0o700)
    for path, data in [(stage / NAME, engine), (root / PATCH, patch), (root / ARCHIVE, archive_bytes(engine)),
                       (root / MANIFEST, manifest)]:
        with path.open("xb") as handle:
            handle.write(data)
    return verify(root, source)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["prepare", "verify"])
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--root", type=Path, required=True)
    args = parser.parse_args()
    task = prepare if args.action == "prepare" else verify
    print("UNSIGNED_REVIEW_MANIFEST_SHA256=" + task(args.root, original(args.repo)))
