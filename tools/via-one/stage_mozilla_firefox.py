#!/usr/bin/env python3
"""Prepare private VIA review inputs for a Mozilla-returned XPI.

Only compares archive payload and binds exact bytes. Signature metadata is not
cryptographic proof; Firefox must independently accept the XPI in a normal
profile, and the final host/engine gates remain mandatory. Never installs,
signs, modifies an existing host, or changes the Firefox security policy.
"""
import argparse
import io
import json
from pathlib import Path
import re
import stat
import zipfile

import integrate_via_firefox as bundle
import rebind_final_companion as rebind

UNSIGNED_SHA = 'c5e8a45f749a1c05f5546ef75a97e46bd81f1b37df65fe4992c27f78e94d17b5'
# Known Mozilla JAR/COSE signature records; never allow executable extras.
JAR = {'META-INF/manifest.mf', 'META-INF/mozilla.sf', 'META-INF/mozilla.rsa'}
COSE = {'META-INF/cose.manifest', 'META-INF/cose.sig'}
MAX_XPI = 2 * 1024 * 1024


def manifest_exact_or_mozilla_encoding(original, returned):
    if returned == original:
        return True
    # Mozilla's approved 4.2.3 response reserializes the exact original JSON to
    # ASCII escapes (no final LF). Accept ONLY that observed transformation.
    # Reject duplicate keys, non-finite numbers, added fields and type changes.
    def unique(pairs):
        d = {}
        for k, v in pairs:
            if k in d:
                raise ValueError('duplicate key')
            d[k] = v
        return d
    def no_constant(value):
        raise ValueError('non-finite JSON')
    try:
        obj = json.loads(original.decode('utf-8'), object_pairs_hook=unique, parse_constant=no_constant)
        canonical = json.dumps(obj, ensure_ascii=False, indent=2, allow_nan=False).encode('utf-8')
        normalized = json.dumps(obj, ensure_ascii=True, indent=2, allow_nan=False).encode('utf-8')
        return original == canonical and returned == normalized
    except (ValueError, UnicodeError, TypeError):
        return False


def verify_payload(unsigned, candidate, expected_sha):
    bundle.need(re.fullmatch(r'[0-9a-f]{64}', expected_sha) is not None, 'MOZILLA_EXPECTED_DIGEST')
    bundle.need(0 < len(candidate) <= MAX_XPI and bundle.sha(candidate) == expected_sha, 'MOZILLA_ARCHIVE_DIGEST')
    baseline = bundle.entries(unsigned)
    with zipfile.ZipFile(io.BytesIO(candidate)) as archive:
        infos = archive.infolist()
        names = {i.filename for i in infos}
        bundle.need(len(infos) == len(names), 'MOZILLA_DUPLICATE_ENTRY')
        extra = names - set(baseline)
        bundle.need(set(baseline) <= names and extra in (JAR, JAR | COSE, JAR | {'META-INF/'}, JAR | COSE | {'META-INF/'}), 'MOZILLA_ARCHIVE_INVENTORY')
        for info in infos:
            mode = info.external_attr >> 16
            bundle.need(not stat.S_ISLNK(mode) and not (info.flag_bits & 1), 'MOZILLA_ARCHIVE_ENTRY')
            if info.filename == 'META-INF/':
                bundle.need(info.is_dir() and info.file_size == 0, 'MOZILLA_METADATA_DIRECTORY')
                continue
            bundle.need(not info.is_dir() and 0 < info.file_size <= 1024 * 1024, 'MOZILLA_ARCHIVE_ENTRY')
            if info.filename in baseline:
                actual = archive.read(info)
                same = manifest_exact_or_mozilla_encoding(baseline[info.filename], actual) if info.filename == 'manifest.json' else actual == baseline[info.filename]
                bundle.need(same, 'MOZILLA_PAYLOAD_CHANGED:' + info.filename)
            else:
                bundle.need(bool(archive.read(info)), 'MOZILLA_EMPTY_METADATA')
    return sorted(extra - {'META-INF/'})


def stage(review, candidate_path, expected_sha, output):
    oldproof, cs, resources = rebind.verify_review(review, bundle.read_plain)
    changed, data = bundle.integrate(cs, resources)
    unsigned = data[bundle.XPI]
    bundle.need(bundle.sha(unsigned) == UNSIGNED_SHA, 'MOZILLA_UNSIGNED_BASE')
    candidate = bundle.read_plain(candidate_path, MAX_XPI)
    meta = verify_payload(unsigned, candidate, expected_sha)
    changed = bundle.swap(changed, UNSIGNED_SHA.encode(), expected_sha.encode())
    data[bundle.XPI] = candidate
    engine_sha = oldproof['engine_sha256']
    blank = bundle.swap(changed, rebind.REVIEW_COMPONENT.encode(), b'0' * 16, 2)
    component = bundle.sha(blank + b'\n' + engine_sha.encode())[:16]
    bundle.need(component != rebind.REVIEW_COMPONENT, 'MOZILLA_COMPONENT_COLLISION')
    changed = bundle.swap(changed, rebind.REVIEW_COMPONENT.encode(), component.encode(), 2)
    bundle.need(all(oldproof[k] is False for k in ('host_compiled', 'host_signed', 'release_approved', 'installed')), 'MOZILLA_REVIEW_ONLY')
    bundle.need(all(data[k] == resources[k] for k in resources if k != bundle.XPI), 'MOZILLA_RESOURCE_CHANGED')
    out, src = output.resolve(), review.resolve()
    bundle.need(not output.exists() and not output.is_symlink() and out != src and src not in out.parents and out not in src.parents, 'MOZILLA_OUTPUT_INVALID')
    proof = dict(oldproof, source_sha256=bundle.sha(changed), component_id=component, resources={k: bundle.sha(v) for k, v in data.items()},
                 firefox_release={'version': bundle.NEW_VERSION, 'unsigned_xpi_sha256': UNSIGNED_SHA, 'xpi_sha256': expected_sha,
                                  'payload_matches_qualified': True, 'signature_metadata': meta, 'mozilla_signature_verified': False,
                                  'signed': False, 'live_via_qualified': False, 'engine_unchanged': True})
    output.mkdir()
    (output / 'resources').mkdir()
    for key, raw in data.items():
        target = output / 'resources' / key[4:]
        target.write_bytes(raw)
        bundle.need(target.read_bytes() == raw, 'MOZILLA_RESOURCE_READBACK')
    target = output / rebind.SOURCE
    target.write_bytes(changed)
    bundle.need(target.read_bytes() == changed, 'MOZILLA_HOST_READBACK')
    (output / 'input-proof.json').write_text(json.dumps(proof, indent=2) + '\n', encoding='utf-8')
    return proof


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('review', type=Path)
    p.add_argument('candidate', type=Path)
    p.add_argument('expected_sha')
    p.add_argument('output', type=Path)
    a = p.parse_args()
    print(json.dumps(stage(a.review, a.candidate, a.expected_sha, a.output), indent=2))
