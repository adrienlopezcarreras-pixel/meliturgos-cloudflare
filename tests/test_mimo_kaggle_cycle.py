"""Offline daily cycle. Disposable OpenSSL key, synthetic data and fake services."""
from copy import deepcopy
import importlib.util
from io import BytesIO
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
SPEC = importlib.util.spec_from_file_location("cycle", SCRIPTS / "run-mimo-kaggle-cycle.py")
C = importlib.util.module_from_spec(SPEC)
with patch.object(sys, "path", [str(SCRIPTS), *sys.path]):
    SPEC.loader.exec_module(C)
B = C.bundle
SHA = "a" * 40
DRAFT = "mimo-daily-draft:" + "b" * 64


def openssl(*args, data=None):
    return subprocess.run(["openssl", *args], input=data, capture_output=True, check=True, timeout=10).stdout


def fixture():
    # Match the bundle packager's signed format. No actual held-out text is used.
    def rows(label, count):
        return b"".join(B.canonical({"messages": [{"role": "user", "content": f"{label} {i}"},
                         {"role": "assistant", "content": "synthetic-only"}]}) for i in range(count))
    train, ev = rows("learn", 70), rows("validate", 5)
    lineage = B.canonical([{"review_id": f"fixture-{i}"} for i in range(20)])
    source = {"id": "test", "revision": "v1", "license": "synthetic"}
    approved = {"schema": "mel.mimo-feedback-training-manifest/v1",
                "dataset_sha256": B.sha(train), "eval_dataset_sha256": B.sha(ev),
                "sources": [source], "eval_sources": [source], "train_examples": 70, "evaluation_examples": 5,
                "license_review_passed": True, "eval_license_review_passed": True,
                "production_qualified": False, "training_authorized_by_task": True,
                "external_holdout_sha256": C.HOLDOUT, "external_holdout_count": 48,
                "feedback_lineage_sha256": B.sha(lineage)}
    request = {"schema": "mel.mimo-feedback-bundle-authorization/v1", "purpose": "PRIVATE_KAGGLE_TRAINING_ONLY",
               "kaggle_dataset_slug": "owner/private-bundle", "kaggle_dataset_version": 1,
               "dataset_sha256": B.sha(train), "eval_dataset_sha256": B.sha(ev),
               "base_manifest_sha256": B.sha(b"base"), "holdout_sha256": C.HOLDOUT,
               "lessons_sha256": B.sha(rows("new", 20)), "new_verified_examples": 20,
               "lineage_sha256": B.sha(lineage), "manifest_sha256": B.sha(B.canonical(approved)),
               "draft_manifest": dict(approved, training_authorized_by_task=False, license_review_passed=False),
               "scope": {"independent_review_required": True, "license_and_privacy_review_required": True,
                         "no_paid_compute": True, "no_activation": True}}
    return request, {"train.jsonl": train, "eval.jsonl": ev, "feedback-lineage.json": lineage}


class FakeProvider:
    def __init__(self):
        self.events = []
        self.precheck = {"owner": "owner", "private": True, "dataset_version": 1, "remaining_seconds": 3600}
        self.replies = ["COMPLETE"]
        self.submission = {}
        self.records = []
        self.override = {}
        self.fail_push = False

    def preflight(self, receipt):
        self.events.append("preflight")
        return self.precheck

    def record(self, body):
        action = body["action"]
        self.records.append(body)
        self.events.append(action)
        expected = {"RESERVE": "RESERVED", "CLAIM": "CLAIMED"}.get(action, action)
        return {"ok": True, "status": expected, "activation_authorized": False, **self.override.get(action, {})}

    def push(self, folder, kid, *, before_push):
        self.events.append("recheck")
        self.metadata = json.loads((folder / "kernel-metadata.json").read_bytes())
        self.folder = folder
        if before_push() is not True:
            raise AssertionError("claim did not authorize submission")
        self.events.append("send")
        if self.fail_push:
            raise TimeoutError("simulated acknowledgement loss")
        return {"kernel_id": kid, "version": 1, **self.submission}

    def status(self, kid):
        self.events.append("poll")
        return self.replies.pop(0)


class CycleTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.root = Path(tmp.name)
        cls.key = str(cls.root / "ephemeral.pem")
        openssl("ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", cls.key)
        cls.pub = openssl("ec", "-in", cls.key, "-pubout")
        cls.request, cls.data = fixture()
        cls.raw = B.canonical(cls.request)
        cls.sig = openssl("dgst", "-sha256", "-sign", cls.key, data=cls.raw)
        cls.receipt, cls.lessons = C.verified_receipt(cls.raw, cls.sig, cls.pub, B.sha(cls.pub), B.sha(cls.raw))

    def submit(self, fake, **changes):
        args = dict(provider=fake, record=fake.record, receipt=deepcopy(self.receipt), lessons_sha=self.lessons,
                    draft_id=DRAFT, owner="owner", source_sha=SHA, clock=lambda: 200000,
                    wait=lambda seconds: self.assertEqual(seconds, 45), max_polls=3)
        return C.dispatch(**{**args, **changes})

    def test_signed_receipt_matches_actual_packager_authorization(self):
        folder = self.root / "bundle"
        folder.mkdir()
        for name, data in {**self.data, "approval-request.json": self.raw}.items():
            (folder / name).write_bytes(data)
        public, signature = self.root / "public.pem", self.root / "signature.bin"
        public.write_bytes(self.pub)
        signature.write_bytes(self.sig)
        approved = B.authorize(folder=folder, signature=signature, public_key=public,
                               expected_key_sha256=B.sha(self.pub), expected_request_sha256=B.sha(self.raw))
        self.assertEqual(approved, self.receipt)
        self.assertEqual(self.lessons, self.request["lessons_sha256"])

    def test_changed_request_reused_signature_and_wrong_pins_are_rejected(self):
        changed = B.canonical(dict(self.request, kaggle_dataset_version=2))
        for raw, sig, key_pin, request_pin, code in [
            (changed, self.sig, B.sha(self.pub), B.sha(changed), "SIGNATURE"),
            (self.raw, b"wrong", B.sha(self.pub), B.sha(self.raw), "SIGNATURE"),
            (self.raw, self.sig, B.sha(b"untrusted"), B.sha(self.raw), "PINS"),
            (self.raw, self.sig, B.sha(self.pub), B.sha(changed), "PINS"),
            (self.raw + b" ", self.sig, B.sha(self.pub), B.sha(self.raw + b" "), "SCOPE")]:
            with self.subTest(code=code), self.assertRaisesRegex(ValueError, code):
                C.verified_receipt(raw, sig, self.pub, key_pin, request_pin)

    def test_even_signed_requests_require_exact_scope_count_lineage_and_manifest(self):
        for change in [{"scope": dict(self.request["scope"], no_paid_compute=1)},
                       {"scope": dict(self.request["scope"], no_activation=False)},
                       {"new_verified_examples": 19}, {"new_verified_examples": 101},
                       {"kaggle_dataset_version": True}, {"kaggle_dataset_slug": "owner/../../bad"},
                       {"manifest_sha256": B.sha(b"other")}, {"lineage_sha256": B.sha(b"other")},
                       {"holdout_sha256": B.sha(b"other")}, {"dataset_sha256": B.sha(b"other")},
                       {"draft_manifest": dict(self.request["draft_manifest"], production_qualified=True)}]:
            raw = B.canonical({**self.request, **change})
            sig = openssl("dgst", "-sha256", "-sign", self.key, data=raw)
            with self.subTest(field=next(iter(change))), self.assertRaisesRegex(ValueError, "SCOPE|BINDING"):
                C.verified_receipt(raw, sig, self.pub, B.sha(self.pub), B.sha(raw))

    def test_exact_cycle_claims_once_after_remote_recheck_before_send(self):
        fake = FakeProvider()
        fake.replies = ["ACTIVE", "UNKNOWN", "COMPLETE"]
        result = self.submit(fake)
        self.assertEqual(fake.events, ["preflight", "RESERVE", "recheck", "CLAIM", "send",
                                       "SUBMITTED", "poll", "poll", "poll", "COMPLETE"])
        self.assertEqual(fake.records[0]["lessons_sha256"], self.lessons)
        self.assertEqual(fake.records[0]["draft_id"], DRAFT)
        self.assertEqual(fake.records[0]["bundle"], self.receipt)
        self.assertEqual(fake.records[0]["observed_at"], 200000000)
        self.assertTrue(all(b["kernel_id"] == fake.metadata["id"] for b in fake.records))
        self.assertEqual(fake.metadata["dataset_sources"], ["owner/private-bundle"])
        self.assertIs(fake.metadata["is_private"], True)
        self.assertNotIn("synthetic-only", json.dumps(fake.records))
        self.assertFalse(fake.folder.exists())
        self.assertEqual(result["status"], "MIMO_PROVIDER_COMPLETE_UNVERIFIED")
        self.assertEqual(result["source_sha"], SHA)
        self.assertIs(result["activation_authorized"], False)
        self.assertIs(result["training_verified"], False)

    def test_invalid_draft_or_lessons_prevent_any_provider_contact(self):
        for change in [{"draft_id": "invalid"}, {"lessons_sha": "bad"}]:
            fake = FakeProvider()
            with self.assertRaisesRegex(ValueError, "CYCLE_DRAFT"):
                self.submit(fake, **change)
            self.assertEqual(fake.events, [])

    def test_quota_owner_private_and_version_required_before_reserving(self):
        for change in [{"owner": "other"}, {"private": 1}, {"private": False}, {"dataset_version": 2},
                       {"dataset_version": True},
                       {"remaining_seconds": 3599}, {"remaining_seconds": 108001}, {"remaining_seconds": 4000.0}]:
            fake = FakeProvider()
            fake.precheck.update(change)
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "CYCLE_PROVIDER"):
                self.submit(fake)
            self.assertEqual(fake.events, ["preflight"])

    def test_reservation_or_last_moment_stop_never_sends(self):
        for action in ("RESERVE", "CLAIM"):
            for denied in [{"ok": False}, {"status": "STOPPED"}, {"activation_authorized": True}]:
                fake = FakeProvider()
                fake.override[action] = denied
                with self.subTest(action=action, denied=denied), self.assertRaises(ValueError):
                    self.submit(fake)
                self.assertEqual(fake.events[-1], action)
                self.assertNotIn("send", fake.events)

    def test_stale_or_reversed_clock_prevents_submission(self):
        for seconds in (121, -1):
            fake = FakeProvider()
            readings = iter([200000, 200000 + seconds])
            with self.assertRaisesRegex(ValueError, "STALE"):
                self.submit(fake, clock=lambda: next(readings))
            self.assertNotIn("send", fake.events)

    def test_missing_duplicate_or_expired_claim_cannot_record_a_submission(self):
        for attempts, code in [(0, "CLAIM_REQUIRED"), (2, "STALE")]:
            fake = FakeProvider()
            def invalid(folder, kid, *, before_push):
                for _ in range(attempts):
                    before_push()
                return {"kernel_id": kid, "version": 1}
            fake.push = invalid
            with self.assertRaisesRegex(ValueError, code):
                self.submit(fake)
            self.assertEqual(fake.events.count("CLAIM"), min(attempts, 1))
            self.assertNotIn("SUBMITTED", fake.events)
        fake = FakeProvider()
        readings = iter([200000, 200001, 200002, 200121])
        with self.assertRaisesRegex(ValueError, "STALE"):
            self.submit(fake, clock=lambda: next(readings))
        self.assertEqual(fake.events[-1], "CLAIM")
        self.assertNotIn("send", fake.events)

    def test_kernel_or_metadata_changed_after_preflight_refused_before_claim(self):
        for changed in ("main.py", "kernel-metadata.json"):
            fake = FakeProvider()
            def tamper(folder, kid, *, before_push):
                (folder / changed).write_bytes(b"edited")
                before_push()
                raise AssertionError("modified bytes accepted")
            fake.push = tamper
            with self.assertRaisesRegex(ValueError, "KERNEL_CHANGED"):
                self.submit(fake)
            self.assertEqual(fake.events, ["preflight", "RESERVE"])

    def test_lost_or_mismatched_submission_never_retries(self):
        for reply in [None, {"kernel_id": "owner/wrong"}, {"version": True}, {"version": 2}]:
            fake = FakeProvider()
            fake.fail_push = reply is None
            fake.submission = reply or {}
            with self.subTest(reply=reply), self.assertRaises((ValueError, TimeoutError)):
                self.submit(fake)
            self.assertEqual(fake.events.count("send"), 1)
            self.assertEqual(fake.events.count("CLAIM"), 1)
            self.assertNotIn("SUBMITTED", fake.events)
            self.assertNotIn("poll", fake.events)

    def test_failed_or_uncertain_terminal_status_never_becomes_success(self):
        for terminal in ["CANCELLED", "ERROR", "UNKNOWN"]:
            fake = FakeProvider()
            fake.replies = [terminal] * 3
            with self.subTest(terminal=terminal), self.assertRaisesRegex(
                    (RuntimeError, ValueError), "RECONCILIATION_REQUIRED|CYCLE_UNSUCCESSFUL"):
                self.submit(fake)
            self.assertEqual(fake.events.count("send"), 1)
            self.assertNotIn("COMPLETE", fake.events)
            self.assertEqual(fake.records[-1]["action"], "SUBMITTED" if terminal == "UNKNOWN" else terminal)

    def test_ledger_reply_loss_after_send_does_not_repeat_or_report_success(self):
        for action in ["SUBMITTED", "COMPLETE"]:
            fake = FakeProvider()
            fake.override[action] = {"ok": False}
            with self.assertRaisesRegex(ValueError, "RESERVATION_OR_STATE"):
                self.submit(fake)
            self.assertEqual(fake.events.count("send"), 1)
            self.assertEqual(fake.events[-1], action)

    def test_main_fences_reruns_forks_disabled_and_unapproved_sources_before_signature(self):
        context = {"GITHUB_ACTIONS": "true", "GITHUB_REF": "refs/heads/main",
                   "GITHUB_REPOSITORY": "adrienlopezcarreras-pixel/meliturgos-cloudflare",
                   "GITHUB_EVENT_NAME": "schedule", "GITHUB_RUN_ATTEMPT": "1",
                   "MEL_MIMO_KAGGLE_ENABLED": "true", "GITHUB_SHA": SHA, "MEL_MIMO_KAGGLE_SOURCE_SHA": SHA}
        for key, bad in [("GITHUB_RUN_ATTEMPT", "2"), ("GITHUB_REPOSITORY", "other/fork"),
                         ("GITHUB_EVENT_NAME", "pull_request"), ("GITHUB_REF", "refs/heads/dev"),
                         ("MEL_MIMO_KAGGLE_ENABLED", "false"), ("MEL_MIMO_KAGGLE_SOURCE_SHA", "b"*40)]:
            with patch.dict(os.environ, {**context, key: bad}, clear=True), self.assertRaisesRegex(ValueError, "CONTEXT"):
                C.main()

    def test_oidc_separation_no_redirect_or_foreign_token_endpoint(self):
        opener = Mock()
        env = {"ACTIONS_ID_TOKEN_REQUEST_TOKEN": "fixture-local",
               "ACTIONS_ID_TOKEN_REQUEST_URL": "https://example.actions.githubusercontent.com/token?job=fixture"}
        with patch.object(C.urllib.request, "build_opener", return_value=opener), patch.dict(os.environ, env):
            for url in ["http://example.actions.githubusercontent.com/token",
                        "https://example.actions.githubusercontent.com.untrusted.invalid/token",
                        "https://user@example.actions.githubusercontent.com/token"]:
                with patch.dict(os.environ, {"ACTIONS_ID_TOKEN_REQUEST_URL": url}), self.assertRaisesRegex(
                        ValueError, "OIDC_ORIGIN"):
                    C.worker({"action": "CLAIM"})
            opener.open.assert_not_called()
            opener.open.side_effect = [BytesIO(b'{"value":"fixture-oidc"}'), BytesIO(b'{"ok":true}')]
            self.assertEqual(C.worker({"action": "CLAIM"}), {"ok": True})
            first, second = [call.args[0] for call in opener.open.call_args_list]
            self.assertTrue(first.full_url.endswith("&audience=mel-mimo-kaggle-v1"))
            self.assertEqual(first.get_header("Authorization"), "Bearer fixture-local")
            self.assertEqual(second.full_url, C.ENDPOINT)
            self.assertEqual(second.get_header("X-mel-github-oidc"), "fixture-oidc")
            self.assertIsNone(second.get_header("Authorization"))
            self.assertIsNone(C.NoRedirect().redirect_request())


if __name__ == "__main__":
    unittest.main()
