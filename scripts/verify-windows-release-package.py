"""Read-only verification of the exact signed-build ZIP and manifest inventory.

Authenticode validity is established by the trusted Windows build job, not by
this byte-level verifier. Never treat this check as an authorization to sign.
"""
import argparse
import hashlib
import json
import re
import os
import shutil
import subprocess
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

ENGINE_NAME = "MEL-Computer-Companion.ps1"
MAX_DIST_BYTES = 2 * 1024**3
MAX_DIST_FILES = 20000


def source_inventory(root, *, engine_withdrawn=False):
    """Bounded inventory; Windows packages require the engine by default.

    Only the explicit Cloudflare withdrawal check may require its absence.
    """
    require(isinstance(engine_withdrawn, bool), "WINDOWS_PACKAGE_DIST_MODE_INVALID")
    require(root.is_dir() and not root.is_symlink(), "WINDOWS_PACKAGE_DIST_INVALID")
    entries = {}
    total = 0
    def walk_error(error):
        raise ValueError('WINDOWS_PACKAGE_DIST_PATH_INVALID') from error
    for directory, dirs, files in os.walk(root, followlinks=False, onerror=walk_error):
        for name in sorted(dirs):
            path = Path(directory) / name
            require(not path.is_symlink() and path.is_dir(),
                    "WINDOWS_PACKAGE_DIST_PATH_INVALID")
        for name in sorted(files):
            path = Path(directory) / name
            info = path.lstat()
            require(stat.S_ISREG(info.st_mode), "WINDOWS_PACKAGE_DIST_PATH_INVALID")
            relative = path.relative_to(root).as_posix()
            require(len(relative.split("/")) <= 32 and
                    not any(ord(ch) < 32 or ch == "\\" for ch in relative),
                    "WINDOWS_PACKAGE_DIST_PATH_INVALID")
            total += info.st_size
            require(len(entries) < MAX_DIST_FILES and total <= MAX_DIST_BYTES,
                    "WINDOWS_PACKAGE_DIST_LIMIT")
            with path.open("rb") as stream:
                size, digest = hash_stream(stream, info.st_size)
            after = path.lstat()
            require(size == info.st_size and (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns) ==
                    (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns),
                    "WINDOWS_PACKAGE_DIST_CHANGED")
            entries[relative] = (size, digest)
    if engine_withdrawn:
        require(ENGINE_NAME not in entries, "WINDOWS_PACKAGE_DIST_ENGINE_NOT_WITHDRAWN")
    else:
        require(ENGINE_NAME in entries, "WINDOWS_PACKAGE_DIST_ENGINE_MISSING")
    return entries


def inventory_digest(entries):
    rows = [[name, *entries[name]] for name in sorted(entries)]
    return hashlib.sha256(json.dumps(rows, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()


def verify_signed_script_body(source, signed):
    """Prove byte-preserved source, allowing only an appended signature block.

    The lexical envelope is not a cryptographic signature check: the Windows
    Authenticode gate and independent digest/publisher pins remain mandatory.
    Refuse signing providers that modify the script body or encoding.
    """
    begin = b"# SIG # Begin signature block"
    end = b"# SIG # End signature block"
    require(source.startswith(b"\xef\xbb\xbf") and
            len(source) <= 4 * 1024 * 1024 and len(signed) <= 4 * 1024 * 1024 and
            begin not in source and end not in source,
            "WINDOWS_PACKAGE_PROMOTION_SOURCE_SIGNATURE_INVALID")
    require(signed.startswith(source), "WINDOWS_PACKAGE_PROMOTION_SCRIPT_BODY_MISMATCH")
    suffix = signed[len(source):]
    # The signer may add a line break and one separator blank line. No
    # whitespace edits, newline normalization or code changes are permitted.
    match = re.fullmatch(
        rb'((?:\r\n|\n){0,2})# SIG # Begin signature block(?:\r\n|\n)'
        rb'((?:# [A-Za-z0-9+/=]+(?:\r\n|\n))+)'
        rb'# SIG # End signature block(?:\r\n|\n)?', suffix)
    require(match is not None, "WINDOWS_PACKAGE_PROMOTION_SIGNATURE_BLOCK_INVALID")
    require(bool(match.group(1)) or source.endswith(b"\n"),
            "WINDOWS_PACKAGE_PROMOTION_SIGNATURE_BLOCK_INVALID")
    # Require one syntactically valid base64 envelope, not arbitrary comments.
    import base64
    payload = b"".join(line[2:] for line in match.group(2).splitlines())
    try:
        decoded = base64.b64decode(payload, validate=True)
    except (ValueError, TypeError) as error:
        raise ValueError("WINDOWS_PACKAGE_PROMOTION_SIGNATURE_BLOCK_INVALID") from error
    require(bool(decoded) and base64.b64encode(decoded) == payload,
            "WINDOWS_PACKAGE_PROMOTION_SIGNATURE_BLOCK_INVALID")
    return hashlib.sha256(source).hexdigest()


def prepare_signed_dist(source, stage, proof, output, *,
                        approved_publisher, approved_engine_sha256, expected_source_engine_sha256):
    """Materialize an isolated dist candidate; never write the original dist.

    Must consume same-run trusted Windows release artifacts. Independent pins
    are required; this helper does not grant deployment or verify Authenticode.
    """
    require(re.fullmatch(r"[0-9A-F]{40}", approved_publisher or "") and
            DIGEST.fullmatch(approved_engine_sha256 or "") and
            DIGEST.fullmatch(expected_source_engine_sha256 or ""),
            "WINDOWS_PACKAGE_PROMOTION_PIN_INVALID")
    verified = verify_engine_stage(stage, proof)
    receipt = parse_json((stage / "signed-engine-receipt.json").read_bytes())
    require(receipt["package_signer_thumbprint"] == approved_publisher and
            verified["engine_sha256"] == approved_engine_sha256,
            "WINDOWS_PACKAGE_PROMOTION_PIN_MISMATCH")
    require(not source.is_symlink() and not output.exists() and not output.is_symlink(),
            "WINDOWS_PACKAGE_PROMOTION_OUTPUT_INVALID")
    source = source.resolve(strict=True)
    stage = stage.resolve(strict=True)
    output = output.resolve()
    require(output != source and source not in output.parents and
            output not in source.parents and output != stage and
            stage not in output.parents and output not in stage.parents,
            "WINDOWS_PACKAGE_PROMOTION_OUTPUT_INVALID")
    before = source_inventory(source)
    require(before[ENGINE_NAME][1] == expected_source_engine_sha256,
            "WINDOWS_PACKAGE_PROMOTION_SOURCE_ENGINE_MISMATCH")
    require(before[ENGINE_NAME][0] <= 4 * 1024 * 1024, "WINDOWS_PACKAGE_PROMOTION_SOURCE_ENGINE_MISMATCH")
    with (source / ENGINE_NAME).open("rb") as stream:
        raw_source = stream.read(4 * 1024 * 1024 + 1)
    require(len(raw_source) <= 4 * 1024 * 1024 and
            hashlib.sha256(raw_source).hexdigest() == expected_source_engine_sha256,
            "WINDOWS_PACKAGE_PROMOTION_SOURCE_ENGINE_MISMATCH")
    text = raw_source.decode("utf-8-sig", errors="strict")
    versions = re.findall(r'(?m)^\s*\$Version\s*=\s*"([0-9]+\.[0-9]+\.[0-9]+)"[ \t]*\r?$', text)
    require(len(versions) == 1 and versions[0] == verified["engine_version"],
            "WINDOWS_PACKAGE_PROMOTION_VERSION_MISMATCH")
    with (stage / ENGINE_NAME).open("rb") as stream:
        raw_signed = stream.read(4 * 1024 * 1024 + 1)
    require(len(raw_signed) == verified["engine_bytes"] and
            hashlib.sha256(raw_signed).hexdigest() == approved_engine_sha256,
            "WINDOWS_PACKAGE_PROMOTION_STAGE_CHANGED")
    body_sha = verify_signed_script_body(raw_source, raw_signed)
    output.mkdir()
    try:
        candidate = output / "dist"
        candidate.mkdir()
        expected = dict(before)
        expected[ENGINE_NAME] = (verified["engine_bytes"], approved_engine_sha256)
        for name in sorted(before):
            origin = stage / ENGINE_NAME if name == ENGINE_NAME else source / name
            target = candidate / name
            target.parent.mkdir(parents=True, exist_ok=True)
            require(stat.S_ISREG(origin.lstat().st_mode),
                    "WINDOWS_PACKAGE_DIST_PATH_INVALID")
            with origin.open("rb") as inp, target.open("xb") as out:
                digest = hashlib.sha256()
                count = 0
                while True:
                    data = inp.read(65536)
                    if not data:
                        break
                    count += len(data)
                    require(count <= expected[name][0], "WINDOWS_PACKAGE_DIST_CHANGED")
                    digest.update(data)
                    out.write(data)
                require((count, digest.hexdigest()) == expected[name],
                        "WINDOWS_PACKAGE_DIST_CHANGED")
        require(source_inventory(source) == before and source_inventory(candidate) == expected,
                "WINDOWS_PACKAGE_DIST_CHANGED")
        require(verify_engine_stage(stage, proof)["engine_sha256"] == approved_engine_sha256,
                "WINDOWS_PACKAGE_PROMOTION_STAGE_CHANGED")
        result = {"schema": "mel.signed-engine-dist-candidate.v1",
                  "source_sha": proof["source_sha"], "desktop_version": proof["version"],
                  "engine_version": verified["engine_version"],
                  "package_sha256": proof["package_sha256"],
                  "source_engine_sha256": expected_source_engine_sha256,
                  "signed_script_body_sha256": body_sha,
                  "source_script_body_preserved": True,
                  "engine_sha256": approved_engine_sha256,
                  "package_signer_thumbprint": approved_publisher,
                  "source_inventory_sha256": inventory_digest(before),
                  "candidate_inventory_sha256": inventory_digest(expected),
                  "files_verified": len(expected), "original_dist_unchanged": True,
                  "production_deployed": False, "activation_approved": False,
                  "authenticode_verified_by_this_tool": False}
        with (output / "promotion-receipt.json").open("x", encoding="utf-8") as file:
            json.dump(result, file, sort_keys=True)
        return result
    except BaseException:
        shutil.rmtree(output)
        raise


def verify_release_identity(info, source_sha, version, tag_commit):
    """Check the release/tag and bounded exact four-asset inventory."""
    require(SHA.fullmatch(source_sha) and VERSION.fullmatch(version),
            "WINDOWS_PACKAGE_EXPECTED_ID_INVALID")
    tag = f"mel-companion-windows-v{version}-{source_sha[:12]}"
    require(info.get("tagName") == tag and info.get("isDraft") is False and
            info.get("isPrerelease") is False and tag_commit == source_sha,
            "WINDOWS_PACKAGE_RELEASE_ID_MISMATCH")
    limits = {f"MEL-Windows-{version}.zip": MAX_ARCHIVE,
              f"MEL-Windows-{version}.release.json": MAX_MANIFEST,
              ENGINE_NAME: 4 * 1024 * 1024,
              "signed-engine-receipt.json": MAX_MANIFEST}
    assets = info.get("assets")
    require(isinstance(assets, list) and len(assets) == len(limits),
            "WINDOWS_PACKAGE_RELEASE_INVENTORY_MISMATCH")
    seen = set()
    for asset in assets:
        require(isinstance(asset, dict), "WINDOWS_PACKAGE_RELEASE_ASSET_INVALID")
        name, size = asset.get("name"), asset.get("size")
        require(isinstance(name, str) and name in limits and name not in seen and
                type(size) is int and 0 < size <= limits[name],
                "WINDOWS_PACKAGE_RELEASE_ASSET_INVALID")
        seen.add(name)
    require(seen == limits.keys(), "WINDOWS_PACKAGE_RELEASE_INVENTORY_MISMATCH")
    return tag


def git_source_engine(repo, sha):
    require(SHA.fullmatch(sha), "WINDOWS_PACKAGE_EXPECTED_ID_INVALID")
    def git(*args):
        return subprocess.check_output(["git", "-C", str(repo), *args], stderr=subprocess.DEVNULL)
    require(git("rev-parse", "HEAD").decode().strip() == sha,
            "WINDOWS_PACKAGE_PROMOTION_SOURCE_SHA_MISMATCH")
    raw = git("show", sha + ":dist/" + ENGINE_NAME)
    require(raw == git("show", sha + ":assets/" + ENGINE_NAME),
            "WINDOWS_PACKAGE_PROMOTION_SOURCE_ASSET_MISMATCH")
    return hashlib.sha256(raw).hexdigest()

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--zip", type=Path, required=True)
    parser.add_argument("--metadata", type=Path, required=True)
    parser.add_argument("--sha", required=True)
    parser.add_argument("--version", required=True)
    parser.add_argument("--engine-stage", type=Path)
    parser.add_argument("--prepare-dist", type=Path, help="Fresh candidate output directory; no deploy")
    parser.add_argument("--repo-root", type=Path)
    parser.add_argument("--approved-publisher")
    parser.add_argument("--approved-engine-sha256")
    parser.add_argument("--release-info", type=Path)
    parser.add_argument("--tag-commit")
    args = parser.parse_args()
    try:
        if args.release_info is not None:
            require(args.release_info.stat().st_size <= MAX_MANIFEST,
                    "WINDOWS_PACKAGE_METADATA_LIMIT")
            verify_release_identity(parse_json(args.release_info.read_bytes()),
                                    args.sha, args.version, args.tag_commit)
        elif args.tag_commit is not None:
            raise ValueError("WINDOWS_PACKAGE_RELEASE_ID_MISMATCH")
        proof = verify_package(args.zip, args.metadata, args.sha, args.version)
        if args.prepare_dist is not None:
            require(args.engine_stage is not None and args.repo_root is not None,
                    "WINDOWS_PACKAGE_PROMOTION_INPUT_MISSING")
            source_hash = git_source_engine(args.repo_root, args.sha)
            proof = prepare_signed_dist(args.repo_root / "dist", args.engine_stage, proof,
                                        args.prepare_dist,
                                        approved_publisher=args.approved_publisher,
                                        approved_engine_sha256=args.approved_engine_sha256,
                                        expected_source_engine_sha256=source_hash)
        elif args.engine_stage is not None:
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
