"""CPU-only synthetic tests; no physical training or adapter compatibility claim."""
import importlib.util
import json
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
SPEC = importlib.util.spec_from_file_location("mimo_artifact_verify", SCRIPTS / "verify-mimo-local-artifacts.py")
V = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(V)


class TestMimoProof(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.folder = self.root / "candidate"
        self.plan_path = self.root / "expected-plan.json"
        train, ev, sources = [self.root / name for name in ("train.jsonl", "eval.jsonl", "sources.json")]
        for path, label, count in [(train, "train", 50), (ev, "eval", 5)]:
            path.write_text("".join(json.dumps({"messages":[{"role":"user","content":f"{label} fixture {i}"},
                         {"role":"assistant","content":f"synthetic response {i}"}]}) + "\n" for i in range(count)))
        source = {"id":"fixture","revision":"fixture-v1","license":"synthetic test material"}
        sources.write_text(json.dumps({"dataset_sha256":V.digest(train), "eval_dataset_sha256":V.digest(ev),
                  "license_review_passed":True, "eval_license_review_passed":True,
                  "sources":[source], "eval_sources":[source]}))
        # Plan produced by the actual trainer CPU dry-run, not a copied schema.
        snapshot_manifest = self.root/"snapshot-inventory.json"
        # This is a structure-only fixture; no model checkpoint is present.
        snapshot_manifest.write_text(json.dumps({"schema":"mel-mimo-snapshot-manifest/v1",
            "source_model":V.MIMO_MODEL,"source_revision":V.MIMO_REVISION,
            "files":[{"path":name,"size":128,"sha256":"sha256:"+"a"*64}
               for name in ("config.json","tokenizer.json","tokenizer_config.json","model.safetensors")]}))
        self.plan_command = [sys.executable,str(SCRIPTS/"train-qwen3-lora.py"),"--model-profile","mimo",
            "--dataset",str(train),"--eval-dataset",str(ev),"--manifest",str(sources),
            "--dry-run","--max-steps","1","--rank","8","--alpha","16",
            "--mimo-snapshot-manifest",str(snapshot_manifest),
            "--mimo-snapshot-manifest-sha256",V.digest(snapshot_manifest)]
        result = subprocess.run(self.plan_command+["--output",str(self.folder)],check=True,capture_output=True)
        self.assertFalse(self.folder.exists())
        self.plan_path.write_bytes(result.stdout)
        self.plan = json.loads(result.stdout)
        self.folder.mkdir()
        self.targets = ["model.language_model.layers.0.self_attn.q_proj",
                        "model.language_model.layers.0.self_attn.v_proj"]
        self.config = {"peft_type":"LORA","task_type":"CAUSAL_LM","bias":"none",
            "r":8,"lora_alpha":16,"target_modules":self.targets}
        self.proof = dict(self.plan,status="TRAINED_UNBENCHMARKED",training_step_observed=True,
            steps_executed=1,optimizer_update_observed=True,optimizer_step_skipped=False,
            snapshot_integrity_observed=True,snapshot_verified_files=self.plan["snapshot_files"],
            snapshot_verified_bytes=self.plan["snapshot_bytes"],
            adapter_before_sha256="sha256:"+"a"*64,adapter_after_sha256="sha256:"+"b"*64,
            ollama_adapter_compatibility="UNVERIFIED",cuda_available=True,backend="rocm",
            gpu_name="Synthetic GPU",peak_cuda_memory_mb=2048,train_loss=1.5,
            baseline_eval_loss=2.0,trained_eval_loss=1.6,target_modules=self.targets,
            gpu_preflight={"gpu_name":"Synthetic GPU","free_gpu_bytes":11*1024**3,
                           "total_gpu_bytes":16*1024**3,"bf16_supported":True,"backend":"rocm","torch_version":"fixture","bitsandbytes_version":"fixture",
                           "nf4_double_quant_observed":True,"nf4_forward_observed":True,"nf4_backward_observed":True})
        self.header = {}
        payload = bytearray()
        for target in self.targets:
            for side,shape in (("A",[8,4]),("B",[4,8])):
                start = len(payload)
                payload.extend(struct.pack("<32f", *[0.125]*32))
                self.header[f"base_model.model.{target}.lora_{side}.weight"] = {
                    "dtype":"F32","shape":shape,"data_offsets":[start,len(payload)]}
        self.payload = payload
        self.write()

    def write(self):
        config = self.folder/"adapter_config.json"
        config.write_text(json.dumps(self.config))
        body = json.dumps(self.header,separators=(",",":")).encode()
        # Real safetensors header framing and finite FP32 payload, synthetic tensors.
        body += b" " * ((-len(body)) % 8)
        weights = self.folder/"adapter_model.safetensors"
        weights.write_bytes(struct.pack("<Q",len(body))+body+self.payload)
        self.proof.update(adapter_sha256=V.digest(weights),adapter_config_sha256=V.digest(config))
        (self.folder/"training-evidence.json").write_text(json.dumps(self.proof))

    def verify(self):
        return V.verify(self.folder,self.plan_path,V.digest(self.plan_path))

    def test_exact_bytes_consistent_but_no_training_authority(self):
        result = self.verify()
        self.assertEqual(result["status"],"MIMO_ARTIFACT_BYTES_MATCH_PLAN_UNATTESTED")
        self.assertTrue(result["artifact_consistency_verified"])
        self.assertTrue(result["tensor_scope_checked"])
        for key in ["physical_training_verified","independent_attestation_verified","gpu_qualified",
            "benchmark_verified","ollama_compatibility_verified","registry_admitted","activation_qualified",
            "snapshot_independently_attested",
            "promoted","activated"]:
            self.assertIs(result[key],False,key)

    def test_refuses_untrusted_plan_identity_and_in_folder_plan(self):
        with self.assertRaisesRegex(ValueError,"PLAN_DIGEST_MISMATCH"):
            V.verify(self.folder,self.plan_path,"sha256:"+"0"*64)
        inside = self.folder/"plan.json"
        inside.write_bytes(self.plan_path.read_bytes())
        with self.assertRaisesRegex(ValueError,"INDEPENDENT_PLAN_REQUIRED"):
            V.verify(self.folder,inside,V.digest(inside))

    def test_refuses_claimed_activation_wrong_base_and_plan(self):
        for key,value in [("activated",True),("model_profile","legacy-kaggle"),
                          ("dataset_sha256","sha256:"+"0"*64),("max_steps",2),
                          ("trainer_sha256","sha256:"+"0"*64)]:
            with self.subTest(key=key):
                original = self.proof[key]
                self.proof[key] = value
                self.write()
                with self.assertRaisesRegex(ValueError,"RECEIPT_PLAN_MISMATCH"):
                    self.verify()
                self.proof[key] = original

    def test_refuses_unproven_optimizer_step(self):
        for key,value in [("optimizer_step_skipped",True),("adapter_after_sha256",self.proof["adapter_before_sha256"]),
                          ("training_step_observed",False),("steps_executed",0),("optimizer_update_observed",False)]:
            with self.subTest(key=key):
                original = self.proof[key]
                self.proof[key] = value
                self.write()
                with self.assertRaisesRegex(ValueError,"RECEIPT_UPDATE_UNPROVEN"):
                    self.verify()
                self.proof[key] = original

    def test_t4_experimental_remains_unqualified_and_requires_kernel_receipt(self):
        output = self.root/"t4-never-created"
        res = subprocess.run(self.plan_command+["--output",str(output),
            "--mimo-compute-profile","t4-fp16-experimental"],check=True,capture_output=True)
        self.assertFalse(output.exists())
        self.plan_path.write_bytes(res.stdout)
        self.proof.update(json.loads(res.stdout))
        self.proof.update(status="TRAINED_UNBENCHMARKED",backend="cuda",gpu_name="Tesla T4",
            gpu_preflight={"gpu_name":"TESLA T4","free_gpu_bytes":11*1024**3,
            "total_gpu_bytes":16*1024**3,"fp16_kernel_observed":True,"compute_capability":[7,5],"backend":"cuda","torch_version":"fixture","bitsandbytes_version":"fixture",
                           "nf4_double_quant_observed":True,"nf4_forward_observed":True,"nf4_backward_observed":True})
        self.write()
        self.assertFalse(self.verify()["gpu_qualified"])
        self.proof["gpu_preflight"]["fp16_kernel_observed"] = False
        self.write()
        with self.assertRaisesRegex(ValueError,"T4_PREFLIGHT_UNPROVEN"):
            self.verify()

    def test_t4_multistep_receipt_chain_must_match_each_update(self):
        res = subprocess.run(self.plan_command+["--output",str(self.root/"never-created"),
            "--mimo-compute-profile","t4-fp16-experimental","--max-steps","2",
            "--mimo-kaggle-multistep-consent","ISOLATED_KAGGLE_T4_EXPERIMENT_ONLY"],
            check=True,capture_output=True)
        self.plan_path.write_bytes(res.stdout)
        self.proof.update(json.loads(res.stdout))
        a,b,c = ["sha256:"+x*64 for x in "abc"]
        self.proof.update(status="TRAINED_UNBENCHMARKED",backend="cuda",gpu_name="Tesla T4",
            steps_executed=2,adapter_before_sha256=a,adapter_after_sha256=c,
            finite_nonzero_gradients_observed=True,
            optimizer_step_chain=[{"step":i,"before_sha256":x,"after_sha256":y,
              "finite_nonzero_gradients":True,"optimizer_step_skipped":False}
              for i,x,y in [(1,a,b),(2,b,c)]],
            gpu_preflight={"gpu_name":"TESLA T4","free_gpu_bytes":11*1024**3,
            "total_gpu_bytes":16*1024**3,"fp16_kernel_observed":True,"compute_capability":[7,5],
            "backend":"cuda","torch_version":"fixture","bitsandbytes_version":"fixture",
            "nf4_double_quant_observed":True,"nf4_forward_observed":True,"nf4_backward_observed":True})
        self.write()
        result = self.verify()
        self.assertFalse(result["gpu_qualified"])
        self.assertFalse(result["physical_training_verified"])
        for field,value in [("before_sha256",a),("after_sha256",b),("step",1),
                            ("step",True),("optimizer_step_skipped",True),
                            ("finite_nonzero_gradients",False)]:
            row = self.proof["optimizer_step_chain"][1]
            old = row[field];row[field]=value
            self.write()
            with self.assertRaisesRegex(ValueError,"T4_STEP_CHAIN"):
                self.verify()
            row[field]=old
        self.proof["optimizer_step_chain"].pop()
        self.write()
        with self.assertRaisesRegex(ValueError,"T4_STEP_CHAIN"):
            self.verify()

    def test_refuses_plan_from_different_trainer_even_with_new_digest(self):
        self.plan["trainer_sha256"] = "sha256:"+"0"*64
        self.plan_path.write_text(json.dumps(self.plan))
        with self.assertRaisesRegex(ValueError,"PLAN_TRAINER_MISMATCH"):
            self.verify()

    def test_refuses_receipt_without_snapshot_receipt(self):
        self.proof["snapshot_integrity_observed"] = False
        self.write()
        with self.assertRaisesRegex(ValueError,"RECEIPT_SNAPSHOT_UNPROVEN"):
            self.verify()

    def test_refuses_gpu_below_floor(self):
        self.proof["gpu_preflight"]["free_gpu_bytes"] = 8*1024**3
        self.write()
        with self.assertRaisesRegex(ValueError,"GPU_PREFLIGHT_UNPROVEN"):
            self.verify()

    def test_refuses_receipt_without_all_nf4_kernel_observations(self):
        for key in ("nf4_double_quant_observed","nf4_forward_observed","nf4_backward_observed"):
            original = self.proof["gpu_preflight"].pop(key)
            self.write()
            with self.assertRaisesRegex(ValueError,"NF4_KERNEL_PREFLIGHT_UNPROVEN"):
                self.verify()
            self.proof["gpu_preflight"][key] = original

    def test_refuses_rehashed_wrong_config(self):
        self.config["modules_to_save"] = ["lm_head"]
        self.write()
        with self.assertRaisesRegex(ValueError,"CONFIG_SCOPE"):
            self.verify()

    def test_refuses_rehashed_wrong_tensor_target(self):
        key = next(iter(self.header))
        self.header[key.replace("q_proj","k_proj")] = self.header.pop(key)
        self.write()
        with self.assertRaisesRegex(ValueError,"TENSOR_SCOPE"):
            self.verify()

    def test_refuses_rehashed_bad_offsets(self):
        self.header[next(iter(self.header))]["data_offsets"] = [128,256]
        self.write()
        with self.assertRaisesRegex(ValueError,"TENSOR_OFFSETS"):
            self.verify()

    def test_refuses_rehashed_nonfinite_tensor(self):
        self.payload[:4] = struct.pack("<f",float("nan"))
        self.write()
        with self.assertRaisesRegex(ValueError,"TENSOR_NONFINITE"):
            self.verify()

    def test_refuses_changed_bytes(self):
        weights = self.folder/"adapter_model.safetensors"
        file = bytearray(weights.read_bytes())
        file[-4:] = struct.pack("<f",0.5)
        weights.write_bytes(file)
        with self.assertRaisesRegex(ValueError,"ADAPTER_DIGEST_MISMATCH"):
            self.verify()

if __name__ == "__main__":
    unittest.main()
