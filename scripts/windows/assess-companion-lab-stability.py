"""Offline consistency check of synthetic or independently collected lab logs.

Never runs a candidate, connects to a device, signs, deploys or authorizes a
release. Matching records are not authenticated or malware clearance.
"""
import argparse
import json
import re
from pathlib import Path

MAX_RECORD_BYTES = 2 * 1024 * 1024
MIN_DURATION_SECONDS = 1800
MAX_OBSERVATION_GAP_SECONDS = 30
MAX_SAMPLES = 10000
DIGEST = re.compile(r"[0-9a-f]{64}")


def unique_pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("DUPLICATE_KEY")
        result[key] = value
    return result


def assess(record, expected_sha256):
    errors = []
    def require(condition, reason):
        if not condition and reason not in errors:
            errors.append(reason)

    require(isinstance(expected_sha256, str) and DIGEST.fullmatch(expected_sha256),
            "EXPECTED_DIGEST_INVALID")
    if not isinstance(record, dict):
        record = {}
    require(record.get("schema") == "via.companion.lab-stability-evidence.v1",
            "SCHEMA_INVALID")
    require(record.get("candidate_sha256") == expected_sha256, "CANDIDATE_MISMATCH")
    require(record.get("isolated_lab") is True and record.get("production_connected") is False,
            "ISOLATION_UNCONFIRMED")
    require(record.get("scan_completed") is True and record.get("detection_count") == 0
            and type(record.get("detection_count")) is int, "SCAN_EVIDENCE_INCOMPLETE")
    require(record.get("crash_count") == 0 and type(record.get("crash_count")) is int,
            "CRASH_EVIDENCE_INCOMPLETE")
    require(record.get("restart_count") == 0 and type(record.get("restart_count")) is int,
            "RESTART_EVIDENCE_INCOMPLETE")

    samples = record.get("samples")
    if not isinstance(samples, list) or not 2 <= len(samples) <= MAX_SAMPLES:
        require(False, "SAMPLE_COUNT_INVALID")
        samples = []
    timestamps = []
    pids = set()
    for sample in samples:
        if not isinstance(sample, dict):
            require(False, "SAMPLE_INVALID")
            continue
        t = sample.get("elapsed_seconds")
        pid = sample.get("pid")
        require(type(t) is int and t >= 0, "SAMPLE_TIME_INVALID")
        require(type(pid) is int and pid > 0, "SAMPLE_PROCESS_INVALID")
        if type(t) is int and t >= 0:
            timestamps.append(t)
        if type(pid) is int and pid > 0:
            pids.add(pid)
        require(sample.get("alive") is True and sample.get("heartbeat") is True,
                "LIVENESS_UNCONFIRMED")
        require(sample.get("protection_active") is True, "PROTECTION_UNCONFIRMED")
    if timestamps:
        require(timestamps[0] == 0 and timestamps[-1] >= MIN_DURATION_SECONDS,
                "DURATION_INSUFFICIENT")
        require(all(0 < b - a <= MAX_OBSERVATION_GAP_SECONDS
                    for a, b in zip(timestamps, timestamps[1:])),
                "OBSERVATION_GAP_OR_ORDER")
    else:
        require(False, "DURATION_INSUFFICIENT")
    require(len(pids) == 1, "PROCESS_IDENTITY_CHANGED")
    return {
        "schema": "via.companion.lab-stability-assessment.v1",
        "state": "EVIDENCE_INCONSISTENT" if errors else "CONSISTENT_FOR_REVIEW",
        "blockers": errors,
        "authenticated": False,
        "malware_clearance": False,
        "release_approved": False,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("record", type=Path)
    parser.add_argument("--expected-sha256", required=True)
    args = parser.parse_args()
    with args.record.open("rb") as stream:
        raw = stream.read(MAX_RECORD_BYTES + 1)
    if len(raw) > MAX_RECORD_BYTES:
        parser.error("RECORD_SIZE_LIMIT")
    try:
        record = json.loads(raw, object_pairs_hook=unique_pairs)
    except (ValueError, UnicodeError) as exc:
        parser.error(str(exc))
    result = assess(record, args.expected_sha256)
    print(json.dumps(result, indent=2))
    return 1 if result["blockers"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
