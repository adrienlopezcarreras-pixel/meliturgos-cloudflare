#!/usr/bin/env python3
"""Offline MINI OTA upgrade assessment. Never connects, resets, writes or flashes."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sys

from inspect_partitions import inspect as inspect_partitions
from inspect_ota_backup import inspect_backup
from inspect_ota_state import analyze as inspect_ota
from inspect_image import inspect_bytes as inspect_image_bytes
from local_readonly_preflight import assess_security_and_identity

MAX_APP_BYTES = 16 * 1024 * 1024
HEX_SHA256 = re.compile(r"^[0-9a-fA-F]{64}$")


def sha256(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def read_limited(path: Path, maximum: int) -> bytes:
    if not path.is_file() or not 0 < path.stat().st_size <= maximum:
        raise ValueError("MINI_PROOF_FILE_MISSING_OR_SIZE_INVALID:" + path.name)
    content = path.read_bytes()
    if not 0 < len(content) <= maximum:
        raise ValueError('MINI_PROOF_FILE_CHANGED_DURING_READ:' + path.name)
    return content


def prepare(backup_dir: Path, firmware: Path, expected_sha256: str) -> dict:
    if not HEX_SHA256.fullmatch(expected_sha256):
        raise ValueError("MINI_EXPECTED_FIRMWARE_SHA256_REQUIRED")

    # Never trust a claimed SUCCESS without matching the bytes on disk.
    status = json.loads(read_limited(backup_dir / "status.json", 131072).decode("utf-8"))
    if status.get("schema") != "mel-mini-ota-backup-job-v1" or status.get("state") != "SUCCESS":
        raise ValueError("MINI_BACKUP_NOT_SUCCESSFULLY_COMPLETED")
    if status.get("flash_performed") is not False or status.get("flash_allowed") is not False:
        raise ValueError("MINI_BACKUP_JOB_MUTATION_FLAG_UNSAFE")

    partitions = read_limited(backup_dir / "partitions.bin", 4096)
    otadata = read_limited(backup_dir / "otadata.bin", 8192)
    previous_image = read_limited(backup_dir / "ota_0.bin", MAX_APP_BYTES)
    original_sha = sha256(previous_image)
    if str(status.get("backup_sha256", "")).lower() != original_sha or status.get("backup_bytes") != len(previous_image):
        raise ValueError("MINI_BACKUP_SHA256_OR_SIZE_MISMATCH")

    proof_saved = json.loads(read_limited(backup_dir / "verification.json", 131072).decode("utf-8"))
    parsed = inspect_backup(partitions, otadata, previous_image, "ota_0")
    proof_fields = (
        "full_backup_sha256", "app_image_sha256", "app_image_size_bytes",
        "partition_size_bytes", "partition_offset", "source_slot",
        "app_structure_valid", "app_checksum_valid",
        "app_embedded_sha256_valid", "trailing_bytes_all_ff",
        "ota_metadata_selection",
    )
    if any(proof_saved.get(key) != parsed.get(key) for key in proof_fields):
        raise ValueError("MINI_BACKUP_SAVED_VERIFICATION_DISAGREES_WITH_BYTES")
    if not all(parsed.get(k) is True for k in (
        "app_structure_valid", "app_checksum_valid", "app_embedded_sha256_valid",
        "trailing_bytes_all_ff",
    )):
        raise ValueError("MINI_BACKUP_APP_INTEGRITY_NOT_PROVEN")

    return prepare_material(partitions, otadata, previous_image, firmware, expected_sha256,
                            status.get("partition_offset"), status.get("partition_size_bytes"))


def prepare_full_dump(backup: Path, expected_backup_sha256: str, firmware: Path, expected_sha256: str) -> dict:
    """Accept an independently pinned complete physical readback, not a fabricated worker receipt."""
    if not HEX_SHA256.fullmatch(expected_backup_sha256):
        raise ValueError("MINI_EXPECTED_BACKUP_SHA256_REQUIRED")
    raw = read_limited(backup, MAX_APP_BYTES)
    if len(raw) != MAX_APP_BYTES or sha256(raw) != expected_backup_sha256.lower():
        raise ValueError("MINI_FULL_BACKUP_SHA256_OR_SIZE_MISMATCH")
    partitions = raw[0x8000:0x9000]
    table = inspect_partitions(partitions)["partitions"]
    meta = [p for p in table if p["type"] == 1 and p["subtype"] == 0]
    slots = [p for p in table if p["type"] == 0 and p["name"] == "ota_0" and p["subtype"] == 0x10]
    if len(meta) != 1 or meta[0]["size"] != 8192 or len(slots) != 1:
        raise ValueError("MINI_FULL_BACKUP_PARTITION_LAYOUT_INVALID")
    m, slot = meta[0], slots[0]
    for part in table:
        if part["offset"] < 0 or part["offset"] + part["size"] > len(raw):
            raise ValueError("MINI_FULL_BACKUP_PARTITION_OUT_OF_BOUNDS")
    otadata = raw[m["offset"]:m["offset"] + m["size"]]
    previous_image = raw[slot["offset"]:slot["offset"] + slot["size"]]
    parsed = inspect_backup(partitions, otadata, previous_image, "ota_0")
    if not all(parsed.get(k) is True for k in (
        "app_structure_valid", "app_checksum_valid", "app_embedded_sha256_valid", "trailing_bytes_all_ff",
    )):
        raise ValueError("MINI_BACKUP_APP_INTEGRITY_NOT_PROVEN")
    plan = prepare_material(partitions, otadata, previous_image, firmware, expected_sha256,
                            hex(slot["offset"]), slot["size"])
    plan["backup_source"] = "sha256_pinned_full_flash_dump"
    plan["full_flash_backup_sha256"] = sha256(raw)
    return plan


def prepare_material(partitions, otadata, previous_image, firmware, expected_sha256,
                     partition_offset, partition_size):
    if not HEX_SHA256.fullmatch(expected_sha256):
        raise ValueError("MINI_EXPECTED_FIRMWARE_SHA256_REQUIRED")
    original_sha = sha256(previous_image)
    ota_proof = inspect_ota(partitions, otadata)
    if ota_proof["selected_boot_slot_from_otadata"] != "ota_0":
        raise ValueError("MINI_OTA_SOURCE_NOT_PROVEN_SELECTED")
    if ota_proof["alternative_slot"] != "ota_1":
        raise ValueError("MINI_OTA_INACTIVE_SLOT_NOT_PROVEN")
    slots = [p for p in inspect_partitions(partitions)["partitions"]
             if p["type"] == 0 and p["name"] == "ota_1" and p["subtype"] == 0x11]
    if len(slots) != 1:
        raise ValueError("MINI_INACTIVE_PARTITION_LAYOUT_INVALID")
    inactive = slots[0]
    current_slots = [p for p in inspect_partitions(partitions)["partitions"]
                     if p["type"] == 0 and p["name"] == "ota_0" and p["subtype"] == 0x10]
    if len(current_slots) != 1:
        raise ValueError("MINI_CURRENT_PARTITION_LAYOUT_INVALID")
    if partition_offset != hex(current_slots[0]["offset"]) or partition_size != current_slots[0]["size"]:
        raise ValueError("MINI_BACKUP_PARTITION_METADATA_MISMATCH")

    fw = read_limited(firmware, MAX_APP_BYTES)
    actual_fw_sha256 = sha256(fw)
    if actual_fw_sha256 != expected_sha256.lower():
        raise ValueError("MINI_FIRMWARE_SHA256_MISMATCH")
    image = inspect_image_bytes(fw, filename=firmware.name)
    if image["chip_id"] != 9 or image.get("embedded_sha256_valid") is not True or image.get("checksum_valid") is not True:
        raise ValueError("MINI_FIRMWARE_CHIP_OR_INTEGRITY_UNVERIFIED")
    if image["size_bytes"] > inactive["size"]:
        raise ValueError("MINI_FIRMWARE_EXCEEDS_INACTIVE_PARTITION")

    return {
        "schema": "mel-mini-ota-write-plan/v1",
        "status": "OFFLINE_PLAN_VERIFIED_FLASH_BLOCKED",
        "partition_table_sha256": sha256(partitions),
        "otadata_sha256": sha256(otadata),
        "current_slot_from_metadata": "ota_0",
        "inactive_slot_candidate": "ota_1",
        "inactive_offset": hex(inactive["offset"]),
        "inactive_size_bytes": inactive["size"],
        "existing_backup_sha256": original_sha,
        "existing_backup_size_bytes": len(previous_image),
        "candidate_firmware_sha256": actual_fw_sha256,
        "candidate_firmware_size_bytes": image["size_bytes"],
        "backup_verified_offline": True,
        "firmware_verified_offline": True,
        "running_slot_verified_on_device": False,
        "flash_encryption_and_secure_boot_verified": False,
        "bootloader_compatibility_verified": False,
        "ota_rollback_on_real_device_verified": False,
        "operator_present": False,
        "flash_allowed": False,
        "flash_performed": False,
        "next_required_proof": "PHYSICAL_CHIP_SECURITY_RUNNING_SLOT_AND_RECOVERY",
    }


def assess_remote_recovery(plan: dict, preflight_dir: Path, recovery_dir: Path) -> dict:
    """Check remote recovery preparation against actual readback and pinned backup bytes.

    This is not a trusted execution receipt or permission to write. A working USB
    bootloader read does not prove that the previous application can be restored.
    """
    live = json.loads(read_limited(preflight_dir / "preflight.json", 131072).decode("utf-8"))
    manifest = json.loads(read_limited(recovery_dir / "recovery-manifest.json", 131072).decode("utf-8"))
    if (live.get("schema") != "mel-mini-live-readonly-preflight/v2"
            or live.get("read_only") is not True or live.get("flash_performed") is not False
            or live.get("flash_allowed") is not False or live.get("error")
            or live.get("partition_valid") is not True or live.get("ota_metadata_unambiguous") is not True):
        raise ValueError("MINI_REMOTE_PREFLIGHT_INVALID")
    if manifest.get("schema") != "mel.mini.recovery-preparation/v1":
        raise ValueError("MINI_REMOTE_RECOVERY_MANIFEST_INVALID")
    if (not plan.get("full_flash_backup_sha256")
            or manifest.get("backup_sha256") != plan["full_flash_backup_sha256"]
            or manifest.get("candidate_sha256") != plan["candidate_firmware_sha256"]
            or live.get("candidate", {}).get("sha256") != plan["candidate_firmware_sha256"]):
        raise ValueError("MINI_REMOTE_RECOVERY_DIGEST_MISMATCH")
    parts = read_limited(preflight_dir / "partitions-0x8000.bin", 4096)
    ota = read_limited(preflight_dir / "otadata.bin", 8192)
    if (len(parts) != 4096 or len(ota) != 8192
            or sha256(parts) != plan["partition_table_sha256"]
            or sha256(ota) != plan["otadata_sha256"]):
        raise ValueError("MINI_REMOTE_LIVE_READBACK_CHANGED")
    for key in ("chip_id", "flash_id", "partition_readback", "ota_readback"):
        exit_code = live.get(key, {}).get("exit_code")
        if type(exit_code) is not int or exit_code != 0:
            raise ValueError("MINI_REMOTE_USB_PROBE_FAILED:" + key)
    if (live["partition_readback"].get("sha256") != sha256(parts)
            or live["ota_readback"].get("sha256") != sha256(ota)
            or live.get("ota_slot_from_metadata") != plan["current_slot_from_metadata"]
            or inspect_ota(parts, ota)["selected_boot_slot_from_otadata"] != plan["current_slot_from_metadata"]):
        raise ValueError("MINI_REMOTE_LIVE_READBACK_CHANGED")
    material = {}
    for name in ("partitions.bin", "otadata.bin", "ota_0.bin", "ota0-recovery-app.bin"):
        data = read_limited(recovery_dir / name, MAX_APP_BYTES)
        claim = manifest.get("files", {}).get(name, {})
        if claim.get("bytes") != len(data) or claim.get("sha256") != sha256(data):
            raise ValueError("MINI_REMOTE_RECOVERY_FILE_MISMATCH:" + name)
        material[name] = data
    previous = material["ota_0.bin"]
    app = material["ota0-recovery-app.bin"]
    if (material["partitions.bin"] != parts or material["otadata.bin"] != ota
            or len(previous) != plan["existing_backup_size_bytes"]
            or sha256(previous) != plan["existing_backup_sha256"]
            or not previous.startswith(app)
            or any(byte != 0xff for byte in previous[len(app):])):
        raise ValueError("MINI_REMOTE_RECOVERY_NOT_BOUND_TO_BACKUP")
    image = inspect_image_bytes(app, filename="ota0-recovery-app.bin")
    if (image.get("chip_id") != 9 or image.get("size_bytes") != len(app)
            or image.get("checksum_valid") is not True
            or image.get("embedded_sha256_valid") is not True):
        raise ValueError("MINI_REMOTE_RECOVERY_APP_INVALID")
    security = None
    if live.get("live_security") is not None or "security_info" in live:
        security = assess_security_and_identity(live)
        if live.get("live_security") != security or not security["unprotected_flash_layout_compatible"]:
            raise ValueError("MINI_REMOTE_LIVE_SECURITY_MISMATCH")
    return {
        **plan,
        "flash_encryption_and_secure_boot_verified": security is not None,
        "live_security": security,
        "recovery_mode": "remote_usb",
        "physical_operator_required": True,
        "remote_usb_readback_matches_backup": True,
        "remote_recovery_material_verified": True,
        "remote_restore_exercised": False,
        "remote_write_authorization_verified": False,
        "remote_power_and_reconnect_verified": False,
        "flash_allowed": False,
        "flash_performed": False,
        "next_required_proof": "LIVE_SECURITY_RUNNING_SLOT_REMOTE_POWER_AUTHORIZATION_AND_RESTORE",
    }


def assess_installer_compatibility(plan, backup, installer, expected_installer_sha256):
    """Compare pinned installer bytes with the saved physical flash, without writing."""
    if not HEX_SHA256.fullmatch(expected_installer_sha256):
        raise ValueError("MINI_EXPECTED_INSTALLER_SHA256_REQUIRED")
    raw = read_limited(backup, MAX_APP_BYTES)
    merged = read_limited(installer, MAX_APP_BYTES)
    if len(raw) != MAX_APP_BYTES or sha256(raw) != plan.get("full_flash_backup_sha256"):
        raise ValueError("MINI_INSTALLER_BACKUP_MISMATCH")
    if sha256(merged) != expected_installer_sha256.lower():
        raise ValueError("MINI_INSTALLER_SHA256_MISMATCH")
    table = raw[0x8000:0x9000]
    slots = [p for p in inspect_partitions(table)["partitions"]
             if p["type"] == 0 and p["name"] == plan["current_slot_from_metadata"]]
    if len(slots) != 1:
        raise ValueError("MINI_INSTALLER_SLOT_INVALID")
    offset = slots[0]["offset"]
    if (offset < 0x9000 or len(merged) != offset + plan["candidate_firmware_size_bytes"]
            or merged[:0x8000] != raw[:0x8000]
            or merged[0x8000:0x9000] != table
            or sha256(merged[offset:]) != plan["candidate_firmware_sha256"]
            or raw[0] != 0xe9):
        raise ValueError("MINI_INSTALLER_BOOT_LAYOUT_OR_APP_MISMATCH")
    return {**plan, "bootloader_compatibility_verified": True,
            "installer_sha256": sha256(merged),
            "bootloader_region_sha256": sha256(raw[:0x8000]),
            "installer_partition_table_matches_backup": True,
            "installer_app_matches_candidate": True}


def assess_runtime_boot_log(plan, backup, boot_log, expected_log_sha256, expected_version):
    """Validate a pinned capture. The file alone is not an authenticated live receipt."""
    if not HEX_SHA256.fullmatch(expected_log_sha256) or not re.fullmatch(r"[A-Za-z0-9._+-]{1,80}", expected_version):
        raise ValueError("MINI_EXPECTED_BOOT_LOG_IDENTITY_REQUIRED")
    data = read_limited(boot_log, 262144)
    if sha256(data) != expected_log_sha256.lower():
        raise ValueError("MINI_BOOT_LOG_SHA256_MISMATCH")
    raw = read_limited(backup, MAX_APP_BYTES)
    if len(raw) != MAX_APP_BYTES or sha256(raw) != plan.get("full_flash_backup_sha256"):
        raise ValueError("MINI_BOOT_LOG_BACKUP_MISMATCH")
    table = inspect_partitions(raw[0x8000:0x9000])["partitions"]
    slots = [p for p in table if p["type"] == 0 and p["name"] == plan["current_slot_from_metadata"]]
    if len(slots) != 1:
        raise ValueError("MINI_BOOT_LOG_SLOT_INVALID")
    log = data.decode("utf-8", "replace")
    # Bind the four observations to one boot, in sequence. A reset after
    # app_main invalidates the apparent success even if the second boot fails.
    resets = list(re.finditer(r"(?m)^rst:[^\r\n]*", log))
    offsets = list(re.finditer(r"(?m)^I \(\d+\) boot: Loaded app from partition at offset (0x[0-9a-fA-F]+)\s*$", log))
    versions = list(re.finditer(r"(?m)^I \(\d+\) app_init: App version:\s*([^\s]+)\s*$", log))
    done = list(re.finditer(r"(?m)^I \(\d+\) main_task: Returned from app_main\(\)\s*$", log))
    if (any(len(group) != 1 for group in (resets, offsets, versions, done))
            or not re.fullmatch(r"rst:0x[0-9a-fA-F]+ .*boot:0x[0-9a-fA-F]+ \(SPI_FAST_FLASH_BOOT\)", resets[0].group())
            or not resets[0].start() < offsets[0].start() < versions[0].start() < done[0].start()
            or int(offsets[0][1], 16) != slots[0]["offset"] or versions[0][1] != expected_version):
        raise ValueError("MINI_BOOT_LOG_RUNTIME_NOT_PROVEN")
    return {**plan, "runtime_boot_log_matches_expected": True,
            "runtime_boot_log_sha256": sha256(data),
            "runtime_boot_log_slot": slots[0]["name"],
            "runtime_boot_log_version": expected_version,
            "runtime_boot_log_authenticated_live_receipt": False}


def assess_inactive_recovery_drill(plan, backup, drill_dir):
    """Revalidate the captured physical readbacks, not a claimed success flag."""
    raw = read_limited(backup, MAX_APP_BYTES)
    if len(raw) != MAX_APP_BYTES or sha256(raw) != plan.get("full_flash_backup_sha256"):
        raise ValueError("MINI_DRILL_BACKUP_MISMATCH")
    if plan.get("remote_recovery_material_verified") is not True:
        raise ValueError("MINI_DRILL_REMOTE_PREPARATION_REQUIRED")
    parts = inspect_partitions(raw[0x8000:0x9000])["partitions"]
    by_name = {part["name"]: part for part in parts}
    active = by_name[plan["current_slot_from_metadata"]]
    inactive = by_name[plan["inactive_slot_candidate"]]
    metas = [p for p in parts if p["type"] == 1 and p["subtype"] == 0]
    if len(metas) != 1 or active["size"] != plan["existing_backup_size_bytes"]:
        raise ValueError("MINI_DRILL_LAYOUT_MISMATCH")
    meta = metas[0]
    recovery_image = inspect_backup(raw[0x8000:0x9000],
        raw[meta["offset"]:meta["offset"]+meta["size"]],
        raw[active["offset"]:active["offset"]+active["size"]], active["name"])
    app_size = recovery_image["app_image_size_bytes"]
    active_bytes = raw[active["offset"]:active["offset"]+app_size]
    inactive_bytes = raw[inactive["offset"]:inactive["offset"]+inactive["size"]]
    meta_bytes = raw[meta["offset"]:meta["offset"]+meta["size"]]
    if any(v != 0xff for v in inactive_bytes):
        raise ValueError("MINI_DRILL_INACTIVE_NOT_ORIGINALLY_ERASED")
    expected = {"active": active_bytes, "inactive": inactive_bytes,
                "meta": meta_bytes, "boot": raw[:0x9000]}
    for region, value in expected.items():
        for phase in ("before", "after"):
            if read_limited(drill_dir / (phase+"-"+region+".bin"), MAX_APP_BYTES) != value:
                raise ValueError("MINI_DRILL_READBACK_MISMATCH:"+phase+"-"+region)
    if read_limited(drill_dir / "read-inactive-recovery.bin", MAX_APP_BYTES) != active_bytes:
        raise ValueError("MINI_DRILL_WRITTEN_IMAGE_MISMATCH")
    if read_limited(drill_dir / "meta-before-cleanup.bin", 8192) != meta_bytes:
        raise ValueError("MINI_DRILL_META_CHANGED_BEFORE_CLEANUP")
    state = json.loads(read_limited(drill_dir / "state.json", 131072).decode("utf-8"))
    fields = ("remote_usb_write_readback_verified", "inactive_original_restored",
              "active_app_unchanged", "ota_metadata_unchanged",
              "bootloader_and_partitions_unchanged")
    if (state.get("phase") != "INACTIVE_RECOVERY_DRILL_VERIFIED"
            or any(state.get(k) is not True for k in fields)
            or state.get("boot_slot_switch_performed") is not False
            or state.get("full_boot_rollback_tested") is not False):
        raise ValueError("MINI_DRILL_STATE_MISMATCH")
    return {**plan, "inactive_recovery_drill_readbacks_verified": True,
            "inactive_recovery_image_sha256": sha256(active_bytes),
            "inactive_restored_sha256": sha256(inactive_bytes),
            "inactive_recovery_drill_authenticated_live_receipt": False,
            "ota_rollback_on_real_device_verified": False,
            "flash_allowed": False, "flash_performed": False}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--backup-dir", type=Path)
    source.add_argument("--full-backup", type=Path)
    parser.add_argument("--expected-backup-sha256")
    parser.add_argument("--firmware", type=Path, required=True)
    parser.add_argument("--expected-sha256", required=True)
    parser.add_argument("--remote-preflight-dir", type=Path)
    parser.add_argument("--remote-recovery-dir", type=Path)
    parser.add_argument("--candidate-installer", type=Path)
    parser.add_argument("--expected-installer-sha256")
    parser.add_argument("--runtime-boot-log", type=Path)
    parser.add_argument("--expected-boot-log-sha256")
    parser.add_argument("--expected-running-version")
    parser.add_argument("--inactive-recovery-drill-dir", type=Path)
    args = parser.parse_args()
    try:
        if args.inactive_recovery_drill_dir and (args.full_backup is None or not args.remote_preflight_dir):
            raise ValueError("MINI_DRILL_REMOTE_PREPARATION_REQUIRED")
        if bool(args.candidate_installer) != bool(args.expected_installer_sha256):
            raise ValueError("MINI_INSTALLER_PAIR_REQUIRED")
        boot_args = (args.runtime_boot_log, args.expected_boot_log_sha256, args.expected_running_version)
        if any(boot_args) and not all(boot_args):
            raise ValueError("MINI_BOOT_LOG_ARGUMENTS_REQUIRED")
        if (args.candidate_installer or args.runtime_boot_log) and args.full_backup is None:
            raise ValueError("MINI_BOOT_ARTIFACTS_FULL_BACKUP_REQUIRED")
        if bool(args.remote_preflight_dir) != bool(args.remote_recovery_dir):
            raise ValueError("MINI_REMOTE_RECOVERY_BOTH_DIRECTORIES_REQUIRED")
        if args.remote_preflight_dir and args.full_backup is None:
            raise ValueError("MINI_REMOTE_RECOVERY_FULL_BACKUP_REQUIRED")
        if args.full_backup is not None:
            if not args.expected_backup_sha256:
                raise ValueError("MINI_EXPECTED_BACKUP_SHA256_REQUIRED")
            result = prepare_full_dump(args.full_backup, args.expected_backup_sha256, args.firmware, args.expected_sha256)
        else:
            if args.expected_backup_sha256 is not None:
                raise ValueError("MINI_FULL_BACKUP_REQUIRED_FOR_SHA256")
            result = prepare(args.backup_dir, args.firmware, args.expected_sha256)
        if args.remote_preflight_dir:
            result = assess_remote_recovery(result, args.remote_preflight_dir, args.remote_recovery_dir)
        if args.candidate_installer:
            result = assess_installer_compatibility(result, args.full_backup, args.candidate_installer,
                                                   args.expected_installer_sha256)
        if args.runtime_boot_log:
            result = assess_runtime_boot_log(result, args.full_backup, args.runtime_boot_log,
                                             args.expected_boot_log_sha256, args.expected_running_version)
        if args.inactive_recovery_drill_dir:
            result = assess_inactive_recovery_drill(result, args.full_backup, args.inactive_recovery_drill_dir)
    except (ValueError, OSError, KeyError, TypeError, AttributeError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        print(json.dumps({"status": "FAIL_CLOSED", "reason": str(exc),
                          "flash_allowed": False, "flash_performed": False}), file=sys.stderr)
        return 2
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
