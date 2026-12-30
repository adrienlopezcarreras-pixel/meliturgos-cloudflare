"""Offline compiler and generated-code checks. No external job is submitted."""
import ast
import base64
import importlib.util
import json
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zlib

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
SPEC = importlib.util.spec_from_file_location("mimo_kernel", SCRIPTS / "mimo_kaggle_kernel.py")
K = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(K)


class KernelTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.output = self.root / "build"
        self.inputs = self.root / "input"
        self.bundle = self.inputs / "private-lessons"
        self.bundle.mkdir(parents=True)
        self.work = self.root / "private"
        self.work.mkdir(mode=0o700)

        def rows(label, count):
            return b"".join((json.dumps({"messages": [
                {"role": "user", "content": f"synthetic {label} {i}"},
                {"role": "assistant", "content": "FIXTURE_RESPONSE_NEVER_EMBED"}]}) + "\n").encode()
                for i in range(count))
        self.train, self.ev = rows("train", 70), rows("eval", 5)
        source = {"id": "test", "revision": "one", "license": "synthetic"}
        self.manifest = {"schema": "mel.mimo-feedback-training-manifest/v1",
                         "production_qualified": False, "training_authorized_by_task": True,
                         "license_review_passed": True, "eval_license_review_passed": True,
                         "external_holdout_sha256": K.HOLDOUT, "external_holdout_count": 48,
                         "dataset_sha256": K._sha(self.train), "eval_dataset_sha256": K._sha(self.ev),
                         "sources": [source], "eval_sources": [source]}
        (self.bundle / "train.jsonl").write_bytes(self.train)
        (self.bundle / "eval.jsonl").write_bytes(self.ev)
        (self.bundle / "manifest.json").write_bytes(json.dumps(self.manifest).encode())
        self.receipt = {"status": "INDEPENDENTLY_REVIEWED_PRIVATE_BUNDLE", "platform": "KAGGLE",
                        "dataset_slug": "owner/private-lessons", "dataset_version": 3,
                        "manifest_sha256": K._sha((self.bundle / "manifest.json").read_bytes()),
                        "dataset_sha256": K._sha(self.train), "eval_dataset_sha256": K._sha(self.ev),
                        "holdout_sha256": K.HOLDOUT, "new_verified_examples": 20,
                        "independent_review_verified": True, "private_export_authorized": True,
                        "holdout_separate": True, "training_authorized": True, "zero_cost_only": True,
                        "activation_authorized": False, "approval_request_sha256": K._sha(b"approval"),
                        "review_key_sha256": K._sha(b"publickey"), "surplus": "PRIVATE_DATA_MUST_NOT_BE_EMBEDDED"}

    def build(self, **changes):
        return K.build_kernel(receipt={**self.receipt, **changes}, source_sha="a" * 40,
                              owner="owner", output=self.output)

    def test_exact_private_metadata_deterministic_source_and_pins(self):
        result = self.build()
        self.assertIs(result["dispatched"], False)
        code, metadata = [(self.output / n).read_bytes() for n in ("main.py", "kernel-metadata.json")]
        self.assertEqual(K._sha(code), result["code_sha256"])
        self.assertEqual(K._sha(metadata), result["metadata_sha256"])
        self.assertEqual(sorted(p.name for p in self.output.iterdir()), ["kernel-metadata.json", "main.py"])
        meta = json.loads(metadata)
        self.assertIs(meta["is_private"], True)
        self.assertEqual(meta["dataset_sources"], ["owner/private-lessons"])
        self.assertEqual(meta["id"], "owner/mel-mimo-" + self.receipt["approval_request_sha256"][7:23])
        self.assertEqual(meta["id"], result["kernel_id"])
        self.assertEqual(meta["title"].lower().replace(" ", "-"), meta["id"].split("/")[1])
        self.assertEqual(meta["machine_shape"], "NvidiaTeslaT4")
        self.assertEqual(meta["kernel_sources"] + meta["model_sources"] + meta["competition_sources"], [])
        for marker in (b"KAGGLE_API_TOKEN", b"PRIVATE_DATA_MUST_NOT_BE_EMBEDDED",
                       b"FIXTURE_RESPONSE_NEVER_EMBED", b"PRIVATE KEY", b"holdout.json"):
            self.assertNotIn(marker, code + metadata)
        call = ast.parse(code).body[-1].body[0].value
        spec, sources, pins = map(ast.literal_eval, call.args)
        self.assertEqual(spec["dataset_version"], 3)
        self.assertEqual(spec["snapshot_sha256"], K.SNAPSHOT)
        self.assertEqual(set(sources), set(K.PINS))
        self.assertEqual(pins, K.PINS)
        for name, encoded in sources.items():
            raw = zlib.decompress(base64.b64decode(encoded, validate=True))
            self.assertEqual(raw, (SCRIPTS / name).read_bytes())
            self.assertEqual(K._sha(raw), "sha256:" + pins[name])
        self.output = self.root / "new-build"
        self.assertEqual(result, self.build())
        with self.assertRaises(FileExistsError):
            self.build()

    def test_rejects_bad_scopes_wrong_owner_missing_review_and_weakened_provenance(self):
        for field, value in [("platform", "PC"), ("activation_authorized", True),
                             ("new_verified_examples", 19), ("new_verified_examples", 101),
                             ("zero_cost_only", 1), ("training_authorized", False),
                             ("private_export_authorized", False), ("holdout_separate", False),
                             ("independent_review_verified", False), ("dataset_version", True),
                             ("dataset_version", 0), ("dataset_slug", "other/private-lessons"),
                             ("dataset_slug", "owner/../../unexpected"), ("dataset_slug", "owner/abc\n"),
                             ("approval_request_sha256", "non-pin"), ("holdout_sha256", K._sha(b"other")),
                             ("dataset_sha256", self.receipt["eval_dataset_sha256"])]:
            with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                self.build(**{field: value})
            self.assertFalse(self.output.exists())

    def test_tampered_or_linked_source_refused_before_build(self):
        altered = self.root / "altered"
        altered.mkdir()
        target = altered / "train-qwen3-lora.py"
        with patch.object(K, "SCRIPTS", altered):
            target.write_bytes(b"unexpected")
            with self.assertRaisesRegex(ValueError, "SOURCE_PIN"):
                self.build()
            target.unlink()
            target.symlink_to(SCRIPTS / target.name)
            with self.assertRaisesRegex(ValueError, "SOURCE_FILE"):
                self.build()

    def test_generated_mount_copy_and_real_trainer_dry_run(self):
        self.build()
        module = runpy.run_path(str(self.output / "main.py"))
        module["_bind_dataset"](self.inputs, self.work, self.receipt)
        self.assertEqual((self.work / "train.jsonl").read_bytes(), self.train)
        result = subprocess.run([sys.executable, "-B", str(SCRIPTS / "train-qwen3-lora.py"),
            "--model-profile", "mimo", "--mimo-compute-profile", "t4-fp16-experimental",
            "--dataset", str(self.work / "train.jsonl"), "--eval-dataset", str(self.work / "eval.jsonl"),
            "--manifest", str(self.work / "manifest.json"), "--output", str(self.root / "candidate"),
            "--mimo-kaggle-private-staging", str(self.work), "--max-steps", "16",
            "--mimo-kaggle-multistep-consent", "ISOLATED_KAGGLE_T4_EXPERIMENT_ONLY",
            "--max-length", "512", "--rank", "8", "--alpha", "16", "--learning-rate", "5e-5",
            "--seed", "42", "--dry-run"], capture_output=True, check=True, timeout=30)
        plan = json.loads(result.stdout)
        self.assertEqual((plan["train_examples"], plan["evaluation_examples"], plan["max_steps"]), (70, 5, 16))
        self.assertFalse((self.root / "candidate").exists())

    def test_nested_mount_only_exact_three_files(self):
        nested = self.inputs / "datasets" / "owner"
        nested.mkdir(parents=True)
        self.bundle = self.bundle.rename(nested / self.bundle.name)
        unexpected = self.bundle / "holdout.json"
        unexpected.write_bytes(b"unused")
        with self.assertRaisesRegex(ValueError, "BUNDLE_LAYOUT"):
            K._bind_dataset(self.inputs, self.work, self.receipt)
        unexpected.unlink()
        K._bind_dataset(self.inputs, self.work, self.receipt)
        self.assertEqual({p.name for p in self.work.iterdir()}, {"train.jsonl", "eval.jsonl", "manifest.json"})

    def test_extra_mount_and_mismatched_corpus_blocked(self):
        extra = self.inputs / "other"
        extra.mkdir()
        with self.assertRaisesRegex(ValueError, "UNEXPECTED_INPUT"):
            K._bind_dataset(self.inputs, self.work, self.receipt)
        extra.rmdir()
        train = self.bundle / "train.jsonl"
        train.write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "BUNDLE_DIGEST"):
            K._bind_dataset(self.inputs, self.work, self.receipt)
        train.rename(self.root / "changed")
        train.symlink_to(self.root / "changed")
        with self.assertRaisesRegex(ValueError, "BUNDLE_FILE"):
            K._bind_dataset(self.inputs, self.work, self.receipt)

    def test_output_scope_rejected_even_when_manifest_hash_matches(self):
        self.manifest["production_qualified"] = True
        data = json.dumps(self.manifest).encode()
        (self.bundle / "manifest.json").write_bytes(data)
        with self.assertRaisesRegex(ValueError, "BUNDLE_BINDING"):
            K._bind_dataset(self.inputs, self.work, {**self.receipt, "manifest_sha256": K._sha(data)})

    def test_generated_xet_cache_materialization_and_failure_paths(self):
        self.build()
        module = runpy.run_path(str(self.output / "main.py"))
        cache, blob = self.root / "cache", self.root / "cache/blobs/aa/content"
        local = cache / "repo/snapshots" / K.REVISION
        local.mkdir(parents=True)
        blob.parent.mkdir(parents=True)
        blob.write_bytes(b"tiny")
        entry = {"path": "fixture", "size": 4, "sha256": K._sha(b"tiny")}
        link = local / "fixture"
        link.symlink_to(blob)
        dest = self.work / "model"
        copy = module["_materialize"]
        copy(cache, local, dest, [entry])
        self.assertFalse((dest / "fixture").is_symlink())
        self.assertEqual((dest / "fixture").read_bytes(), b"tiny")
        blob.write_bytes(b"oops")
        with self.assertRaisesRegex(ValueError, "SNAPSHOT_DIGEST"):
            copy(cache, local, self.work / "bad", [entry])
        link.unlink()
        link.symlink_to(dest / "fixture")
        with self.assertRaisesRegex(ValueError, "SNAPSHOT_SOURCE"):
            copy(cache, local, self.work / "outside", [entry])


if __name__ == "__main__":
    unittest.main()
