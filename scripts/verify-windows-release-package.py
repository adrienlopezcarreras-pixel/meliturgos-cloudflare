"""Read-only verification of the exact signed-build ZIP and manifest inventory.

Authenticode validity is established by the trusted Windows build job, not by
this byte-level verifier. Never treat this check as an authorization to sign.
"""
import argparse
import hashlib
import json
import re
import stat
import zipfile
from pathlib import Path

MAX_ARCHIVE = 256 * 1024 * 1024
MAX_ENTRY = 64 * 1024 * 1024
MAX_MANIFEST = 1024 * 1024
MAX_FILES = 256
REQUIRED = {"MEL-Companion.exe", "MEL-Computer-Companion.ps1",
            "Update-MEL-Computer-Companion.ps1"}
SHA = re.compile(r"[0-9a-f]{40}")
DIGEST = re.compile(r"[0-9a-f]{64}")
VERSION = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+")
NAME = re.compile(r"[A-Za-z0-9_.-]+")


def require(condition, code):
    if not condition:
        raise ValueError(code)


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "WINDOWS_PACKAGE_JSON_DUPLICATE_KEY")
        result[key] = value
    return result


def parse_json(raw):
    obj = json.loads(raw.decode("utf-8-sig"), object_pairs_hook=unique_object)
    require(isinstance(obj, dict), "WINDOWS_PACKAGE_JSON_INVALID")
    return obj


def hash_stream(stream, limit):
    digest = hashlib.sha256()
    size = 0
    while True:
        chunk = stream.read(65536)
        if not chunk:
            break
        size += len(chunk)
        require(size <= limit, "WINDOWS_PACKAGE_SIZE_LIMIT")
        digest.update(chunk)
    return size, digest.hexdigest()


def valid_name(name):
    return (isinstance(name, str) and len(name) <= 128 and
            NAME.fullmatch(name) is not None and name not in {".", ".."} and
            not name.endswith(".") and
            name.split(".", 1)[0].upper() not in {
                "CON", "PRN", "AUX", "NUL",
                *(f"COM{i}" for i in range(1, 10)),
                *(f"LPT{i}" for i in range(1, 10))})


def verify_package(zip_path, meta_path, expected_sha, version):
    require(SHA.fullmatch(expected_sha) and VERSION.fullmatch(version),
            "WINDOWS_PACKAGE_EXPECTED_ID_INVALID")
    require(meta_path.stat().st_size <= MAX_MANIFEST,
            "WINDOWS_PACKAGE_METADATA_LIMIT")
    meta = parse_json(meta_path.read_bytes())
    require(meta.get("schema") == "mel.windows-release.v1" and
            meta.get("source_sha") == expected_sha and meta.get("version") == version
            and meta.get("signed") is True, "WINDOWS_PACKAGE_METADATA_ID_MISMATCH")
    require(meta.get("package") == f"MEL-Windows-{version}.zip" == zip_path.name,
            "WINDOWS_PACKAGE_NAME_MISMATCH")
    require(zip_path.stat().st_size <= MAX_ARCHIVE, "WINDOWS_PACKAGE_SIZE_LIMIT")
    with zip_path.open("rb") as stream:
        _, archive_hash = hash_stream(stream, MAX_ARCHIVE)
        require(archive_hash == meta.get("package_sha256"), "WINDOWS_PACKAGE_HASH_MISMATCH")
        stream.seek(0)
        with zipfile.ZipFile(stream) as archive:
            entries = archive.infolist()
            require(1 <= len(entries) <= MAX_FILES, "WINDOWS_PACKAGE_ENTRY_LIMIT")
            names = {}
            casefolded = set()
            total = 0
            for entry in entries:
                name = entry.filename
                require(valid_name(name) and name == entry.orig_filename and not entry.is_dir(),
                        "WINDOWS_PACKAGE_PATH_INVALID")
                require(name.casefold() not in casefolded, "WINDOWS_PACKAGE_DUPLICATE_ENTRY")
                casefolded.add(name.casefold())
                require(stat.S_IFMT(entry.external_attr >> 16) in (0, stat.S_IFREG),
                        "WINDOWS_PACKAGE_NONREGULAR_ENTRY")
                require(not entry.flag_bits & 1 and 0 <= entry.file_size <= MAX_ENTRY,
                        "WINDOWS_PACKAGE_ENTRY_INVALID")
                total += entry.file_size
                require(total <= MAX_ARCHIVE, "WINDOWS_PACKAGE_SIZE_LIMIT")
                names[name] = entry
            manifest_entry = names.pop("release-manifest.json", None)
            require(manifest_entry is not None and manifest_entry.file_size <= MAX_MANIFEST,
                    "WINDOWS_PACKAGE_MANIFEST_MISSING")
            with archive.open(manifest_entry) as manifest_stream:
                raw = manifest_stream.read(MAX_MANIFEST + 1)
            require(len(raw) <= MAX_MANIFEST and
                    hashlib.sha256(raw).hexdigest() == meta.get("manifest_sha256"),
                    "WINDOWS_PACKAGE_MANIFEST_HASH_MISMATCH")
            manifest = parse_json(raw)
            require(manifest.get("schema") == "mel.windows-release-manifest.v1" and
                    manifest.get("source_sha") == expected_sha and manifest.get("version") == version
                    and manifest.get("platform") == "windows",
                    "WINDOWS_PACKAGE_MANIFEST_ID_MISMATCH")
            files = manifest.get("files")
            require(isinstance(files, list) and 1 <= len(files) < MAX_FILES,
                    "WINDOWS_PACKAGE_MANIFEST_FILES_INVALID")
            expected = {}
            for file in files:
                require(isinstance(file, dict), "WINDOWS_PACKAGE_MANIFEST_ENTRY_INVALID")
                name, size, digest = file.get("name"), file.get("bytes"), file.get("sha256")
                require(valid_name(name) and name not in expected and type(size) is int
                        and 0 <= size <= MAX_ENTRY and isinstance(digest, str)
                        and DIGEST.fullmatch(digest), "WINDOWS_PACKAGE_MANIFEST_ENTRY_INVALID")
                expected[name] = (size, digest)
            require(REQUIRED <= expected.keys() and expected.keys() == names.keys(),
                    "WINDOWS_PACKAGE_INVENTORY_MISMATCH")
            for name, (size, digest) in expected.items():
                entry = names[name]
                require(entry.file_size == size, "WINDOWS_PACKAGE_ENTRY_SIZE_MISMATCH")
                with archive.open(entry) as payload:
                    actual = hash_stream(payload, size)
                require(actual == (size, digest), "WINDOWS_PACKAGE_ENTRY_HASH_MISMATCH")
        # Detect changes while the same open archive was being inspected.
        stream.seek(0)
        require(hash_stream(stream, MAX_ARCHIVE)[1] == archive_hash,
                "WINDOWS_PACKAGE_CHANGED_DURING_READ")
    return {"schema": "mel.windows-release-inventory-proof/v1", "source_sha": expected_sha,
            "version": version, "package_sha256": archive_hash, "files_verified": len(expected),
            "engine_sha256": expected["MEL-Computer-Companion.ps1"][1],
            "engine_bytes": expected["MEL-Computer-Companion.ps1"][0],
            "package_exe_sha256": expected["MEL-Companion.exe"][1],
            "manifest_sha256": meta["manifest_sha256"],
            "inventory_verified": True, "authenticode_verified_by_this_tool": False}


def verify_engine_stage(stage_dir, proof):
    """Bind the Windows-job receipt and exact engine bytes to the verified ZIP.

    This is an integrity check inside the same trusted workflow run. The
    receipt is not a standalone signature verification or activation grant.
    """
    require(stage_dir.is_dir() and not stage_dir.is_symlink(),
            "WINDOWS_PACKAGE_ENGINE_STAGE_INVALID")
    names = {path.name for path in stage_dir.iterdir()}
    require(names == {"MEL-Computer-Companion.ps1", "signed-engine-receipt.json"},
            "WINDOWS_PACKAGE_ENGINE_STAGE_INVENTORY_MISMATCH")
    receipt_path = stage_dir / "signed-engine-receipt.json"
    engine_path = stage_dir / "MEL-Computer-Companion.ps1"
    for path, limit in ((receipt_path, MAX_MANIFEST), (engine_path, 4 * 1024 * 1024)):
        item = path.lstat()
        require(stat.S_ISREG(item.st_mode) and 0 < item.st_size <= limit,
                "WINDOWS_PACKAGE_ENGINE_STAGE_FILE_INVALID")
    receipt = parse_json(receipt_path.read_bytes())
    require(receipt.get("schema") == "mel.windows-signed-engine-stage.v1" and
            receipt.get("source_sha") == proof["source_sha"] and
            receipt.get("desktop_version") == proof["version"] and
            receipt.get("package_sha256") == proof["package_sha256"] and
            receipt.get("manifest_sha256") == proof["manifest_sha256"] and
            receipt.get("package_exe_sha256") == proof["package_exe_sha256"] and
            receipt.get("engine_sha256") == proof["engine_sha256"] and
            type(receipt.get("engine_bytes")) is int and
            receipt["engine_bytes"] == proof["engine_bytes"],
            "WINDOWS_PACKAGE_ENGINE_RECEIPT_MISMATCH")
    require(receipt.get("authenticode_valid") is True and
            receipt.get("archive_entries_verified") is True and
            receipt.get("installed_publisher_verified") is False and
            receipt.get("production_deployed") is False and
            receipt.get("activation_approved") is False and
            isinstance(receipt.get("package_signer_thumbprint"), str) and
            re.fullmatch(r"[0-9A-F]{40}", receipt["package_signer_thumbprint"]),
            "WINDOWS_PACKAGE_ENGINE_RECEIPT_FLAGS_INVALID")
    with engine_path.open("rb") as stream:
        raw = stream.read(4 * 1024 * 1024 + 1)
    require(len(raw) == proof["engine_bytes"] and
            hashlib.sha256(raw).hexdigest() == proof["engine_sha256"],
            "WINDOWS_PACKAGE_ENGINE_STAGE_HASH_MISMATCH")
    require(raw.startswith(b"\xef\xbb\xbf"),
            "WINDOWS_PACKAGE_ENGINE_STAGE_ENCODING_INVALID")
    text = raw.decode("utf-8-sig", errors="strict")
    versions = re.findall(r'(?m)^\s*\$Version\s*=\s*"([0-9]+\.[0-9]+\.[0-9]+)"[ \t]*\r?$', text)
    require(len(versions) == 1 and versions[0] == receipt.get("engine_version"),
            "WINDOWS_PACKAGE_ENGINE_STAGE_VERSION_MISMATCH")
    return {**proof, "engine_stage_verified": True,
            "engine_version": versions[0], "activation_approved": False,
            "authenticode_verified_by_this_tool": False}

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--zip", type=Path, required=True)
    parser.add_argument("--metadata", type=Path, required=True)
    parser.add_argument("--sha", required=True)
    parser.add_argument("--version", required=True)
    parser.add_argument("--engine-stage", type=Path)
    args = parser.parse_args()
    try:
        proof = verify_package(args.zip, args.metadata, args.sha, args.version)
        if args.engine_stage is not None:
            proof = verify_engine_stage(args.engine_stage, proof)
        print(json.dumps(proof))
    except Exception as error:
        code = str(error)
        print(code if re.fullmatch(r"WINDOWS_PACKAGE_[A-Z_]+", code)
              else "WINDOWS_PACKAGE_VERIFICATION_FAILED")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
