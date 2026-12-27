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


if __name__ == "__main__":
    unittest.main()
