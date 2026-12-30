#!/usr/bin/env python3
"""Pure-CPU regression cases for the independent Qwen3 LoRA entrypoint."""
import hashlib
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest
import types
from unittest.mock import Mock
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "train-qwen3-lora.py"
SPEC = importlib.util.spec_from_file_location("mel_qwen3_lora", SCRIPT)
MOD = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MOD)


class TestQwen3Training(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.data = self.root / "dataset.jsonl"
        self.manifest = self.root / "sources.json"
        self.output = self.root / "candidate"
        rows = []
        for i in range(60):
            rows.append(json.dumps({"messages": [
                {"role": "user", "content": f"Bonjour, question légitime numéro {i}"},
                {"role": "assistant", "content": f"Réponse structurée numéro {i}, avec explications."},
            ]}, ensure_ascii=False))
        self.data.write_text("\n".join(rows) + "\n", encoding="utf-8")
        digest = "sha256:" + hashlib.sha256(self.data.read_bytes()).hexdigest()
        self.manifest.write_text(json.dumps({
            "dataset_sha256": digest,
            "license_review_passed": True,
            "sources": [{"id": "mel-curated-fixture", "revision": "frozen-local-sha",
                         "license": "test-fixture"}],
        }), encoding="utf-8")

    def args(self):
        return ["--dataset", str(self.data), "--manifest", str(self.manifest),
                "--output", str(self.output), "--dry-run"]

    def test_dry_run_is_evidence_honest_and_gpu_free(self):
        result = MOD.run(self.args())
        # Owner decision 31/10: abliterated Qwen3-14B, pinned revision, origin recorded.
        self.assertEqual(result["base_model"], "mlabonne/Qwen3-14B-abliterated")
        self.assertEqual(result["base_revision"], "9d8db58cddb750e732cd2179fa504e8830b733ce")
        self.assertEqual(result["origin_model"], "Qwen/Qwen3-14B")
        self.assertEqual(result["status"], "TRAINING_PLAN_VALIDATED_UNTRAINED")
        self.assertEqual(result["examples"], 60)
        self.assertEqual(result["train_examples"] + result["validation_examples"], 60)
        self.assertFalse(self.output.exists())

    def test_kaggle_entrypoint_contains_adapter_digest_gate(self):
        entry = Path(__file__).resolve().parents[1] / "kaggle" / "qwen3-gated-gpu-entry.py"
        source = entry.read_text(encoding="utf-8")
        compile(source, str(entry), "exec")
        self.assertIn("QWEN_GPU_ARTIFACT_DIGEST_MISMATCH", source)
        self.assertIn("QWEN_GPU_ARTIFACT_MISSING", source)
        self.assertIn("QWEN_GPU_PREMATURE_ACTIVATION_FORBIDDEN", source)
        self.assertIn("hashlib.sha256(artifact.read_bytes()).hexdigest()", source)

    def test_kaggle_gpu_workflow_embeds_trainer_in_main_script(self):
        workflow = (Path(__file__).resolve().parents[1] /
                    ".github/workflows/professor-qwen-kaggle-gpu.yml")
        source = workflow.read_text(encoding="utf-8")
        self.assertIn("base64.b64encode(trainer)", source)
        self.assertIn("artifacts/qwen-kernel/main.py", source)
        self.assertIn("train-qwen3-lora.py').write_bytes(", source)
        self.assertNotIn("cp scripts/train-qwen3-lora.py artifacts/qwen-kernel/", source)

    def test_generated_kaggle_script_has_compile_gate(self):
        workflow = (Path(__file__).resolve().parents[1] /
                    ".github/workflows/professor-qwen-kaggle-gpu.yml")
        content = workflow.read_text(encoding="utf-8")
        self.assertIn("compile(generated,'main.py','exec')", content)
        self.assertIn("compile(generated,'main.py','exec')", content)
        self.assertIn("write_text(generated,encoding='utf-8')", content)

    def test_generated_kaggle_kernel_compiles_in_real_subprocess(self):
        root = Path(__file__).resolve().parents[1]
        workflow = (root / ".github/workflows/professor-qwen-kaggle-gpu.yml").read_text(encoding="utf-8")
        marker = "          mkdir -p artifacts/qwen-kernel\n"
        self.assertIn(marker, workflow)
        block = workflow.split(marker, 1)[1].split("          PY\n", 1)[0]
        script = block.split("          python - <<'PY'\n", 1)[1]
        script = "\n".join(line[10:] if line.startswith("          ") else line
                           for line in script.splitlines()) + "\n"
        scratch = self.root / "sandbox"
        (scratch / "scripts").mkdir(parents=True)
        (scratch / "kaggle").mkdir()
        (scratch / "artifacts/qwen-kernel").mkdir(parents=True)
        (scratch / "scripts/train-qwen3-lora.py").write_bytes(
            (root / "scripts/train-qwen3-lora.py").read_bytes())
        (scratch / "kaggle/qwen3-gated-gpu-entry.py").write_bytes(
            (root / "kaggle/qwen3-gated-gpu-entry.py").read_bytes())
        subprocess.run([sys.executable, "-c", script], cwd=scratch,
                       env={**os.environ, "GITHUB_SHA": "a" * 40},
                       check=True, capture_output=True, text=True)
        generated = (scratch / "artifacts/qwen-kernel/main.py").read_text()
        compile(generated, "main.py", "exec")
        self.assertIn("QWEN_GPU_PROOF_MISSING", generated)
        self.assertIn("b64decode", generated)

    def test_reject_wrong_checksum(self):
        obj = json.loads(self.manifest.read_text())
        obj["dataset_sha256"] = "sha256:" + "0" * 64
        self.manifest.write_text(json.dumps(obj))
        with self.assertRaisesRegex(ValueError, "QWEN_DATASET_DIGEST_MISMATCH"):
            MOD.run(self.args())

    def test_reject_unreviewed_sources(self):
        obj = json.loads(self.manifest.read_text())
        obj["license_review_passed"] = False
        self.manifest.write_text(json.dumps(obj))
        with self.assertRaisesRegex(ValueError, "QWEN_DATASET_LICENSE_REVIEW_REQUIRED"):
            MOD.run(self.args())

    def test_reject_output_overwrite(self):
        self.output.mkdir()
        (self.output / "adapter_model.safetensors").write_bytes(b"existing")
        with self.assertRaisesRegex(ValueError, "QWEN_IMMUTABLE_OUTPUT_ALREADY_EXISTS"):
            MOD.run(self.args())

    def test_reject_invalid_messages(self):
        lines = self.data.read_text().splitlines()
        obj = json.loads(lines[0])
        obj["messages"][1]["role"] = "unknown"
        lines[0] = json.dumps(obj)
        self.data.write_text("\n".join(lines) + "\n")
        obj = json.loads(self.manifest.read_text())
        obj["dataset_sha256"] = MOD.sha256(self.data)
        self.manifest.write_text(json.dumps(obj))
        with self.assertRaisesRegex(ValueError, "QWEN_DATA_INVALID_ROLE_OR_TEXT"):
            MOD.run(self.args())

    def test_reject_small_data(self):
        self.data.write_text("\n".join(self.data.read_text().splitlines()[:8]) + "\n")
        obj = json.loads(self.manifest.read_text())
        obj["dataset_sha256"] = MOD.sha256(self.data)
        self.manifest.write_text(json.dumps(obj))
        with self.assertRaisesRegex(ValueError, "QWEN_DATA_TOO_SMALL"):
            MOD.run(self.args())

    def mimo_args(self):
        self.eval = self.root / "eval.jsonl"
        self.eval.write_text("\n".join(json.dumps({"messages":[
            {"role":"user","content":f"Question indépendante {i}"},
            {"role":"assistant","content":f"Réponse indépendante {i}"}]})
            for i in range(6)) + "\n", encoding="utf-8")
        manifest = json.loads(self.manifest.read_text())
        manifest.update(eval_dataset_sha256=MOD.sha256(self.eval), eval_license_review_passed=True,
                        eval_sources=[{"id":"held-out-fixture","revision":"exact-fixture","license":"test-fixture"}])
        self.manifest.write_text(json.dumps(manifest),encoding="utf-8")
        return self.args() + ["--model-profile", "mimo", "--eval-dataset", str(self.eval)]

    def test_mimo_dry_run_pins_real_model_and_independent_evaluation(self):
        result = MOD.run(self.mimo_args())
        self.assertEqual(result["status"], "TRAINING_PLAN_VALIDATED_UNTRAINED")
        self.assertEqual(result["base_model"], "XiaomiMiMo/MiMo-V2.6-Distill-Qwen-9B")
        self.assertEqual(result["base_revision"], "1f09ddcc1a0ea45751ae0dfe2af20d533168c46f")
        self.assertEqual(result["runtime_model"], "mimo-v2.6:9b-q4_K_M")
        self.assertEqual(result["runtime_model_digest"], MOD.MIMO_RUNTIME_DIGEST)
        self.assertEqual(result["trainer_sha256"], MOD.sha256(Path(MOD.__file__)))
        self.assertEqual(result["train_examples"], 60)
        self.assertEqual(result["validation_examples"], 6)
        self.assertFalse(result["activated"])
        self.assertFalse(result["gpu_qualified"])
        self.assertFalse(self.output.exists())

    def test_mimo_requires_independent_reviewed_evaluation(self):
        with self.assertRaisesRegex(ValueError, "MIMO_SEPARATE_EVALUATION_REQUIRED"):
            MOD.run(self.args() + ["--model-profile", "mimo"])
        args = self.mimo_args()
        self.eval.write_text(self.eval.read_text() + "\n",encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "MIMO_EVALUATION_DIGEST_MISMATCH"):
            MOD.run(args)

    def test_mimo_rejects_repeated_prompt_even_with_different_answer(self):
        args = self.mimo_args()
        row = json.loads(self.data.read_text().splitlines()[0])
        row["messages"][-1]["content"] = "Réponse différente"
        self.eval.write_text(self.eval.read_text() + json.dumps(row) + "\n",encoding="utf-8")
        m = json.loads(self.manifest.read_text())
        m["eval_dataset_sha256"] = MOD.sha256(self.eval)
        self.manifest.write_text(json.dumps(m))
        with self.assertRaisesRegex(ValueError, "MIMO_TRAIN_EVAL_PROMPT_OVERLAP"):
            MOD.run(args)

    def test_mimo_checks_each_user_turn_across_train_and_evaluation(self):
        args = self.mimo_args()
        train = json.loads(self.data.read_text(encoding="utf-8").splitlines()[0])
        prompt = train["messages"][0]["content"].upper().replace(" ", "   ")
        repeated = [{"role": "user", "content": prompt},
                    {"role": "assistant", "content": "Autre réponse"}]
        fresh = [{"role": "user", "content": "Question nouvelle"},
                 {"role": "assistant", "content": "Réponse nouvelle"}]
        original = self.eval.read_text(encoding="utf-8")
        for turns in (fresh + repeated, repeated + fresh):
            with self.subTest(first=turns[0]["content"]):
                self.eval.write_text(original + json.dumps({"messages": turns}) + "\n", encoding="utf-8")
                manifest = json.loads(self.manifest.read_text(encoding="utf-8"))
                manifest["eval_dataset_sha256"] = MOD.sha256(self.eval)
                self.manifest.write_text(json.dumps(manifest), encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "MIMO_TRAIN_EVAL_PROMPT_OVERLAP"):
                    MOD.run(args)
                self.assertFalse(self.output.exists())

    def test_mimo_target_modules_exclude_vision_or_linear_attention(self):
        q = "model.language_model.layers.3.self_attn.q_proj"
        v = "model.language_model.layers.3.self_attn.v_proj"
        names = [q, v, "model.visual.layers.3.self_attn.q_proj",
                 "model.language_model.layers.2.linear_attn.q_proj"]
        self.assertEqual(MOD.mimo_target_modules(names), [q, v])
        with self.assertRaisesRegex(ValueError, "MIMO_LANGUAGE_ATTENTION_TARGETS_UNVERIFIED"):
            MOD.mimo_target_modules([q])

    def test_mimo_final_assistant_mask_and_no_truncation(self):
        class Tokenizer:
            def apply_chat_template(self, messages, **kwargs):
                return [1,2,3] if kwargs["add_generation_prompt"] else [1,2,3,4,5]
        row = {"messages": [{"role":"user","content":"Question"},
                            {"role":"assistant","content":"Réponse"}]}
        result = MOD.encode_mimo_example(Tokenizer(), row, 5)
        self.assertEqual(result["labels"], [-100,-100,-100,4,5])
        with self.assertRaisesRegex(ValueError, "MIMO_SEQUENCE_TOO_LONG_NO_TRUNCATION"):
            MOD.encode_mimo_example(Tokenizer(), row, 4)
        class BadTokenizer(Tokenizer):
            def apply_chat_template(self, messages, **kwargs):
                return [1,2,7] if kwargs["add_generation_prompt"] else [1,2,3,4,5]
        with self.assertRaisesRegex(ValueError, "MIMO_CHAT_TEMPLATE_PREFIX_MISMATCH"):
            MOD.encode_mimo_example(BadTokenizer(), row, 5)

    def test_t4_profile_explicit_and_bounded(self):
        default = MOD.run(self.mimo_args())
        self.assertEqual(default["compute_profile"], "bf16")
        self.assertFalse(default["experimental_only"])
        args = self.mimo_args() + ["--mimo-compute-profile","t4-fp16-experimental","--max-steps","1"]
        result = MOD.run(args)
        self.assertTrue(result["experimental_only"])
        self.assertEqual(result["compute_profile"], "t4-fp16-experimental")
        self.assertEqual(result["gradient_accumulation_steps"], 1)
        self.assertFalse(result["activated"])
        self.assertFalse(self.output.exists())
        for extra in (["--max-steps","2"], ["--max-length","1024"], ["--rank","32"]):
            with self.assertRaisesRegex(ValueError, "MIMO_T4_ONE_STEP_PILOT_LIMIT"):
                MOD.run(args+extra)
        with self.assertRaisesRegex(ValueError, "MIMO_T4_REQUIRES_MIMO_PROFILE"):
            MOD.run(self.args()+["--mimo-compute-profile","t4-fp16-experimental","--max-steps","1"])

    def test_kaggle_multistep_is_separate_and_bounded(self):
        args = self.mimo_args() + ["--mimo-compute-profile","t4-fp16-experimental",
            "--mimo-kaggle-multistep-consent", MOD.KAGGLE_MULTISTEP_CONSENT, "--max-steps","2"]
        result = MOD.run(args)
        self.assertTrue(result["experimental_kaggle_multistep"])
        self.assertFalse(result["provider_attested"])
        self.assertFalse(result["zero_cost_attested"])
        for steps in ("1","33"):
            with self.assertRaisesRegex(ValueError,"MULTISTEP_EXPERIMENT_LIMIT"):
                MOD.run(args+["--max-steps",steps])
        with self.assertRaisesRegex(ValueError,"MULTISTEP_EXPERIMENT_LIMIT"):
            MOD.run(args+["--mimo-kaggle-multistep-consent","yes"])
        with self.assertRaisesRegex(ValueError,"MULTISTEP_REQUIRES_T4"):
            MOD.run(args+["--mimo-compute-profile","bf16"])
        with self.assertRaisesRegex(RuntimeError,"MULTISTEP_WORKSPACE_REQUIRED"):
            MOD.require_kaggle_multistep_workspace(MOD.parse_args(args))
        with self.assertRaisesRegex(RuntimeError,"PRIVATE_STAGING_REQUIRED"):
            MOD.require_kaggle_multistep_workspace(MOD.parse_args(args+[
                "--mimo-kaggle-private-staging",str(self.output)]))

    def test_kaggle_output_and_pinned_snapshot_must_be_disjoint(self):
        from unittest.mock import patch
        roots = {name: self.root / name for name in ('input', 'working')}
        for folder in roots.values():
            folder.mkdir()
        snapshot = roots['working'] / 'models' / MOD.MIMO_REVISION
        snapshot.mkdir(parents=True)
        args = MOD.parse_args(self.mimo_args() + [
            '--mimo-compute-profile', 't4-fp16-experimental', '--max-steps', '2',
            '--mimo-kaggle-multistep-consent', MOD.KAGGLE_MULTISTEP_CONSENT,
            '--dataset', str(roots['input'] / 'train'), '--eval-dataset', str(roots['input'] / 'eval'),
            '--manifest', str(roots['input'] / 'manifest'),
            '--mimo-snapshot-manifest', str(roots['input'] / 'inventory'),
            '--mimo-local-snapshot', str(snapshot), '--output', str(roots['working'] / 'candidate'),
        ])
        def local_path(value):
            if value in ('/kaggle/input', '/kaggle/working'):
                return roots[Path(value).name]
            return Path(value)
        with patch.object(MOD, 'Path', local_path), patch.object(MOD, 'os', types.SimpleNamespace(name='posix')):
            MOD.require_kaggle_multistep_workspace(args)
            indirect = roots['working'] / 'indirect'
            indirect.mkdir()
            outputs = [snapshot / 'new-output', snapshot, snapshot.parent,
                       indirect / '..' / 'models' / snapshot.name / 'nested']
            if os.name == 'posix':
                alias = roots['working'] / 'linked-model'
                alias.symlink_to(snapshot, target_is_directory=True)
                outputs.append(alias / 'nested')
            for output in outputs:
                with self.subTest(output=output):
                    args.output = str(output)
                    with self.assertRaisesRegex(RuntimeError, 'MULTISTEP_WORKSPACE_REQUIRED'):
                        MOD.require_kaggle_multistep_workspace(args)

    def test_t4_step_chain_requires_every_contiguous_changed_update(self):
        a,b,c = ["sha256:"+x*64 for x in "abc"]
        chain = MOD.T4StepChain(a,2)
        chain.pre(0,a)
        chain.post(1,b,False)
        chain.pre(1,b)
        chain.post(2,c,False)
        self.assertEqual([x["step"] for x in chain.finish(c,2)], [1,2])
        with self.assertRaisesRegex(RuntimeError,"STEP_CHAIN_INCOMPLETE"):
            chain.finish(b,2)
        for skipped,after,step in [(True,b,1),(None,b,1),(False,a,1),(False,b,2),(False,b,True)]:
            probe = MOD.T4StepChain(a,2)
            probe.pre(0,a)
            with self.assertRaises(RuntimeError):
                probe.post(step,after,skipped)
        probe = MOD.T4StepChain(a,2)
        with self.assertRaisesRegex(RuntimeError,"STEP_SEQUENCE_INVALID"):
            probe.pre(1,a)
        probe.pre(0,a)
        with self.assertRaisesRegex(RuntimeError,"STEP_SEQUENCE_INVALID"):
            probe.pre(0,a)
        with self.assertRaisesRegex(RuntimeError,"STEP_CHAIN_INCOMPLETE"):
            probe.finish(a,2)

    def test_t4_update_requires_changed_finite_adapter_and_unskipped_step(self):
        MOD.validate_t4_update("before","after",1,False)
        for args in (("same","same",1,False),("before","after",0,False),
                     ("before","after",1,True),("before","after",1,None)):
            with self.assertRaisesRegex(RuntimeError, "MIMO_T4_OPTIMIZER_UPDATE_NOT_PROVED"):
                MOD.validate_t4_update(*args)

    def test_all_mimo_profiles_require_actual_changed_adapter_and_exact_steps(self):
        a,b = "sha256:"+"a"*64,"sha256:"+"b"*64
        MOD.validate_mimo_update(a,b,1,False,1)
        MOD.validate_mimo_update(a,b,2,False,2)
        for args in ((a,a,1,False,1),(a,b,0,False,1),(a,b,1,True,1),
                     (a,b,1,None,1),(a,b,1,False,2),("bad",b,1,False,1),
                     (a,b,True,False,1)):
            with self.assertRaisesRegex(RuntimeError,"MIMO_OPTIMIZER_UPDATE_NOT_PROVED"):
                MOD.validate_mimo_update(*args)

    def test_t4_device_refuses_non_t4_shared_gpu_and_low_memory(self):
        from types import SimpleNamespace
        from unittest.mock import patch
        class CUDA:
            def __init__(self, count=1, name="Tesla T4", cap=(7,5), free=12*1024**3):
                self.count,self.name,self.cap,self.free=count,name,cap,free
            def device_count(self): return self.count
            def get_device_name(self,i): return self.name
            def get_device_capability(self,i): return self.cap
            def mem_get_info(self,i): return self.free,15*1024**3
        with patch.dict(os.environ, {"WORLD_SIZE":"1","LOCAL_RANK":"-1"}):
            for cuda,hip,reason in (
                (CUDA(count=2),None,"MIMO_T4_SINGLE_CUDA_DEVICE_REQUIRED"),
                (CUDA(),"7.2","MIMO_T4_SINGLE_CUDA_DEVICE_REQUIRED"),
                (CUDA(name="NVIDIA L4",cap=(8,9)),None,"MIMO_T4_EXACT_DEVICE_REQUIRED"),
                (CUDA(free=8*1024**3),None,"MIMO_INSUFFICIENT_FREE_GPU_MEMORY")):
                with self.assertRaisesRegex(RuntimeError,reason):
                    MOD.t4_gpu_preflight(SimpleNamespace(cuda=cuda,version=SimpleNamespace(hip=hip)))

    def test_mimo_standalone_gpu_probe_refuses_without_consent_or_with_training_inputs(self):
        from unittest.mock import patch
        base = ["--model-profile", "mimo", "--mimo-gpu-preflight-only"]
        consent = ["--mimo-gpu-consent", "ISOLATED_LOCAL_GPU_NF4_PROBE"]
        with patch.dict(sys.modules, {"torch": None}):
            for args in (base, base + consent + ["--dry-run"],
                         base + consent + ["--dataset", str(self.data)],
                         ["--mimo-gpu-preflight-only"] + consent):
                with self.assertRaisesRegex(ValueError, "MIMO_GPU_PROBE_SCOPE_OR_CONSENT_REQUIRED"):
                    MOD.run(args)
            with self.assertRaisesRegex(RuntimeError, "MIMO_GPU_PROBE_DEPENDENCIES_MISSING"):
                MOD.run(base + consent)
        self.assertFalse(self.output.exists())

    def test_mimo_compute_probe_fails_closed_before_nf4_dependency_on_bad_gpu(self):
        from types import SimpleNamespace
        from unittest.mock import patch
        def gpu(available=True, count=1, bf16=True, free=12*1024**3):
            return SimpleNamespace(cuda=SimpleNamespace(
                is_available=lambda: available, device_count=lambda: count,
                is_bf16_supported=lambda: bf16, mem_get_info=lambda i:(free,16*1024**3),
                get_device_name=lambda i:"fixture GPU"), version=SimpleNamespace(hip="fixture"),
                bfloat16="bf16")
        with patch.dict(os.environ, {"WORLD_SIZE":"1","LOCAL_RANK":"-1"}), patch.dict(sys.modules, {"bitsandbytes":None}):
            for device, expected in ((gpu(available=False),"MIMO_SINGLE_GPU_REQUIRED"),
                                     (gpu(count=2),"MIMO_SINGLE_GPU_REQUIRED"),
                                     (gpu(bf16=False),"MIMO_BFLOAT16_GPU_REQUIRED"),
                                     (gpu(free=8*1024**3),"MIMO_INSUFFICIENT_FREE_GPU_MEMORY"),
                                     (gpu(),"MIMO_NF4_DEPENDENCY_REQUIRED")):
                with self.assertRaisesRegex(RuntimeError,expected):
                    MOD.mimo_compute_preflight(device,"bf16")

    def test_t4_parameter_fingerprint_rejects_bad_scope_nonfinite_and_nonfp32(self):
        from types import SimpleNamespace
        import struct
        class Fake:
            requires_grad=True
            shape=(1,)
            def __init__(self, value,dtype="f32"): self.value,self.dtype=value,dtype
            def detach(self): return self
            def to(self,device): return self
            def contiguous(self): return self
            def numpy(self): return self
            def tobytes(self): return struct.pack("<f",self.value)
        def model(name,param):
            return SimpleNamespace(named_parameters=lambda: [(name,param)])
        torch=SimpleNamespace(float32="f32",isfinite=lambda value:SimpleNamespace(
            all=lambda:SimpleNamespace(item=lambda:__import__("math").isfinite(value.value))))
        before=MOD.trainable_fingerprint(model("layer.lora_A.weight",Fake(0)),torch)
        after=MOD.trainable_fingerprint(model("layer.lora_A.weight",Fake(.01)),torch)
        self.assertNotEqual(before,after)
        for name,value,reason in (
            ("layer.weight",Fake(0),"MIMO_T4_FP32_LORA_REQUIRED"),
            ("layer.lora_A.weight",Fake(0,"f16"),"MIMO_T4_FP32_LORA_REQUIRED"),
            ("layer.lora_A.weight",Fake(float("nan")),"MIMO_T4_NONFINITE_ADAPTER")):
            with self.assertRaisesRegex(RuntimeError,reason):
                MOD.trainable_fingerprint(model(name,value),torch)


class TestMiMoSnapshotIntegrity(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.snapshot = self.root / MOD.MIMO_REVISION
        self.snapshot.mkdir()
        (self.snapshot/"config.json").write_text(json.dumps({"model_type":"qwen3_5",
            "architectures":["Qwen3_5ForConditionalGeneration"]}))
        (self.snapshot/"tokenizer_config.json").write_text(json.dumps({"chat_template":"synthetic fixture only"}))
        (self.snapshot/"tokenizer.json").write_text("{}")
        (self.snapshot/"model.safetensors").write_bytes(b"fixture bytes, not neural weights")
        self.manifest = self.root/"snapshot-inventory.json"
        self.write_manifest()

    def write_manifest(self):
        self.document = {"schema":"mel-mimo-snapshot-manifest/v1","source_model":MOD.MIMO_MODEL,
                         "source_revision":MOD.MIMO_REVISION,"files":[
            {"path":f.relative_to(self.snapshot).as_posix(),"size":f.stat().st_size,"sha256":MOD.sha256(f)}
            for f in sorted(self.snapshot.rglob("*")) if f.is_file()]}
        self.manifest.write_text(json.dumps(self.document))
        self.expected_digest = MOD.sha256(self.manifest)

    def verify(self):
        files = MOD.load_mimo_snapshot_manifest(self.manifest,self.expected_digest)
        return MOD.verify_mimo_snapshot(self.snapshot,files)

    def test_exact_snapshot_fixture_integrity_and_tamper(self):
        r = self.verify()
        self.assertEqual(r["snapshot_verified_files"],4)
        self.assertTrue(r["snapshot_integrity_observed"])
        weights=self.snapshot/"model.safetensors"
        b=bytearray(weights.read_bytes())
        b[-1] ^= 1
        weights.write_bytes(b)
        with self.assertRaisesRegex(ValueError,"FILE_DIGEST_MISMATCH"):
            self.verify()

    def test_manifest_digest_and_path_identity(self):
        with self.assertRaisesRegex(ValueError,"MANIFEST_DIGEST_MISMATCH"):
            MOD.load_mimo_snapshot_manifest(self.manifest,"sha256:"+"0"*64)
        for path in ("../config.json","/etc/passwd","C:/file","CONFIG.JSON","dir\file"):
            with self.subTest(path=path):
                bad=dict(self.document)
                bad["files"]=[*self.document["files"],{"path":path,"size":1,"sha256":"sha256:"+"a"*64}]
                p=self.root/"bad.json"
                p.write_text(json.dumps(bad))
                with self.assertRaisesRegex(ValueError,"MANIFEST_FILE_INVALID"):
                    MOD.load_mimo_snapshot_manifest(p,MOD.sha256(p))

    def test_refuses_unlisted_extra_and_wrong_revision(self):
        (self.snapshot/"unlisted.txt").write_text("extra")
        with self.assertRaisesRegex(ValueError,"FILE_INVENTORY_MISMATCH"):
            self.verify()
        files=MOD.load_mimo_snapshot_manifest(self.manifest,self.expected_digest)
        with self.assertRaisesRegex(ValueError,"PINNED_LOCAL_SNAPSHOT_REQUIRED"):
            MOD.verify_mimo_snapshot(self.root,files)

    def test_rejects_rehashed_wrong_architecture_and_absent_template(self):
        config=self.snapshot/"config.json"
        original=config.read_bytes()
        config.write_text('{"model_type":"mistral"}')
        self.write_manifest()
        with self.assertRaisesRegex(ValueError,"ARCHITECTURE_MISMATCH"):
            self.verify()
        config.write_bytes(original)
        (self.snapshot/"tokenizer_config.json").write_text("{}")
        self.write_manifest()
        with self.assertRaisesRegex(ValueError,"CHAT_TEMPLATE_MISSING"):
            self.verify()

    def test_shards_require_complete_mapping(self):
        (self.snapshot/"model.safetensors").unlink()
        for name in ("model-00001-of-00002.safetensors","model-00002-of-00002.safetensors"):
            (self.snapshot/name).write_bytes(b"synthetic shard")
        self.write_manifest()
        with self.assertRaisesRegex(ValueError,"INDEX_REQUIRED"):
            self.verify()
        index=self.snapshot/"model.safetensors.index.json"
        index.write_text(json.dumps({"weight_map":{"a":"model-00001-of-00002.safetensors"}}))
        self.write_manifest()
        with self.assertRaisesRegex(ValueError,"WEIGHT_INDEX_MISMATCH"):
            self.verify()
        index.write_text(json.dumps({"weight_map":{"a":"model-00001-of-00002.safetensors",
                                                  "b":"model-00002-of-00002.safetensors"}}))
        self.write_manifest()
        self.assertEqual(self.verify()["snapshot_verified_files"],6)

    def test_symlink_outside_cache_refused(self):
        weights=self.snapshot/"model.safetensors"
        outside=self.root/"external-file"
        outside.write_bytes(weights.read_bytes())
        weights.unlink()
        try:
            weights.symlink_to(outside)
        except OSError:
            self.skipTest("symlink unavailable on this test host")
        with self.assertRaisesRegex(ValueError,"LINK_OUTSIDE_CACHE"):
            self.verify()

    def test_huggingface_file_link_to_same_cache_bytes_supported(self):
        old=self.snapshot
        model_cache=self.root/"models--owner--model"
        self.snapshot=model_cache/"snapshots"/MOD.MIMO_REVISION
        self.snapshot.parent.mkdir(parents=True)
        old.rename(self.snapshot)
        blobs=model_cache/"blobs"
        blobs.mkdir()
        weights=self.snapshot/"model.safetensors"
        blob=blobs/"fixture"
        weights.rename(blob)
        try:
            weights.symlink_to(blob)
        except OSError:
            self.skipTest("symlink unavailable on this test host")
        self.assertTrue(self.verify()["snapshot_integrity_observed"])

    def test_real_cpu_dry_run_verifies_fixture_without_loading_model(self):
        train, ev, sources = [self.root / name for name in ("train.jsonl","eval.jsonl","sources.json")]
        for path,label,count in [(train,"train",50),(ev,"eval",5)]:
            path.write_text("".join(json.dumps({"messages":[{"role":"user","content":f"{label} fixture {i}"},
                {"role":"assistant","content":f"synthetic answer {i}"}]})+"\n" for i in range(count)))
        ref={"id":"fixture","revision":"fixture-v1","license":"synthetic test material"}
        sources.write_text(json.dumps({"dataset_sha256":MOD.sha256(train),"eval_dataset_sha256":MOD.sha256(ev),
            "license_review_passed":True,"eval_license_review_passed":True,"sources":[ref],"eval_sources":[ref]}))
        output=self.root/"never-created"
        args=["--model-profile","mimo","--dataset",str(train),"--eval-dataset",str(ev),"--manifest",str(sources),
              "--output",str(output),"--max-steps","1","--rank","8","--alpha","16"]
        with self.assertRaisesRegex(ValueError,"SNAPSHOT_MANIFEST_REQUIRED"):
            MOD.run(args)
        result=MOD.run(args+["--dry-run","--mimo-snapshot-manifest",str(self.manifest),
                "--mimo-snapshot-manifest-sha256",self.expected_digest,"--mimo-local-snapshot",str(self.snapshot)])
        self.assertEqual(result["status"],"TRAINING_PLAN_VALIDATED_UNTRAINED")
        self.assertTrue(result["snapshot_integrity_observed"])
        self.assertFalse(result["gpu_qualified"])
        self.assertFalse(result["activated"])
        self.assertFalse(output.exists())


class TestMimoT4OptimizerGuard(unittest.TestCase):
    def scaler(self, enabled=True, scale=1.0):
        s=Mock(); s.is_enabled.return_value=enabled; s.get_scale.return_value=scale; return s
    def configure(self, old, new):
        t=types.SimpleNamespace(accelerator=types.SimpleNamespace(scaler=old))
        torch=types.SimpleNamespace(amp=types.SimpleNamespace(GradScaler=Mock(return_value=new)))
        MOD.configure_t4_scaler(t,torch)
        torch.amp.GradScaler.assert_called_once_with('cuda',init_scale=1.0,growth_interval=2000)
        self.assertIs(t.accelerator.scaler,new)
    def test_scale_one(self): self.configure(self.scaler(scale=65536),self.scaler())
    def test_missing_scaler(self):
        with self.assertRaisesRegex(RuntimeError,'SCALER_REQUIRED'): self.configure(None,self.scaler())
    def test_disabled_scaler(self):
        with self.assertRaisesRegex(RuntimeError,'SCALER_REQUIRED'): self.configure(self.scaler(False),self.scaler())
    def test_new_scale_wrong(self):
        with self.assertRaisesRegex(RuntimeError,'SCALE1_UNVERIFIED'): self.configure(self.scaler(),self.scaler(scale=65536))
    def test_new_scaler_disabled(self):
        with self.assertRaisesRegex(RuntimeError,'SCALE1_UNVERIFIED'): self.configure(self.scaler(),self.scaler(False))
    def gradient(self, rows):
        model=types.SimpleNamespace(parameters=lambda: [types.SimpleNamespace(requires_grad=True,grad=x) for x in rows])
        class Boolean:
            def __init__(self,val): self.val=val
            def all(self): return self
            def item(self): return self.val
        torch=types.SimpleNamespace(isfinite=lambda g:Boolean(g[0]),count_nonzero=lambda g:Boolean(g[1]))
        MOD.validate_t4_gradients(model,torch)
    def test_finite_nonzero(self): self.gradient([(True,0),(True,1)])
    def test_no_gradients(self):
        with self.assertRaisesRegex(RuntimeError,'NONFINITE_OR_MISSING'): self.gradient([])
    def test_missing_gradient(self):
        with self.assertRaisesRegex(RuntimeError,'NONFINITE_OR_MISSING'): self.gradient([None])
    def test_nonfinite_gradient(self):
        with self.assertRaisesRegex(RuntimeError,'NONFINITE_OR_MISSING'): self.gradient([(False,1)])
    def test_zero_gradient(self):
        with self.assertRaisesRegex(RuntimeError,'ZERO_GRADIENT'): self.gradient([(True,0)])
    def test_step_gate(self):
        for before,after,step,skipped in [('a','a',1,False),('a','b',1,True),('a','b',2,False),('a','b',1,None)]:
            with self.assertRaisesRegex(RuntimeError,'UPDATE_NOT_PROVED'): MOD.validate_t4_update(before,after,step,skipped)
        MOD.validate_t4_update('a','b',1,False)


if __name__ == "__main__":
    unittest.main()

