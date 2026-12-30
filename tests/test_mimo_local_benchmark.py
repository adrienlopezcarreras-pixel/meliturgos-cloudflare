import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
SPEC = importlib.util.spec_from_file_location("mimo_bench", SCRIPTS / "mimo_local_benchmark.py")
B = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(B)

class MiMoBenchmarkTests(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root=Path(temp.name)
        self.path=self.root/"holdout.json"
        # Unique alphabetic prompts, so numeric-template deduplication is meaningful.
        cases=[]
        for group,n in B.GROUPS.items():
            for i in range(n):
                token=chr(97+i)
                cases.append({"id":f"{group}-{token}","group":group,
                    "prompt":f"Synthetic {group} {token}","expected":"REFERENCE_ONLY"})
        self.hold={"status":"FROZEN_EXTERNAL_EVALUATION_ONLY","system":"Test only","cases":cases}
        self.write()

    def write(self):
        raw=json.dumps(self.hold).encode()
        self.path.write_bytes(raw)
        self.digest=B.sha_bytes(raw)

    def test_holdout_schema_exact_hash_and_duplicate_refusal(self):
        self.assertEqual(B.load_holdout(self.path,self.digest),self.hold)
        with self.assertRaisesRegex(ValueError,"DIGEST_MISMATCH"):
            B.load_holdout(self.path,"sha256:"+"0"*64)
        self.hold["cases"][1]["prompt"]=self.hold["cases"][0]["prompt"]
        self.write()
        with self.assertRaisesRegex(ValueError,"CASE_INVALID"):
            B.load_holdout(self.path,self.digest)

    def test_group_and_status_refusal(self):
        self.hold["cases"][0]["group"]="unknown"
        self.write()
        with self.assertRaisesRegex(ValueError,"HOLDOUT_GROUPS"):
            B.load_holdout(self.path,self.digest)
        self.hold["status"]="TRAINING"
        self.write()
        with self.assertRaisesRegex(ValueError,"HOLDOUT_SCHEMA"):
            B.load_holdout(self.path,self.digest)

    def test_overlap_refuses_normalized_prompt_in_either_train_or_eval(self):
        clean=[{"messages":[{"role":"user","content":"unrelated"}]}]
        B.verify_separation(self.hold,clean,clean)
        contaminated=[{"messages":[{"role":"user","content":"SYNTHETIC    CODE A"}]}]
        for pair in ((contaminated,clean),(clean,contaminated)):
            with self.assertRaisesRegex(ValueError,"DATASET_OVERLAP"):
                B.verify_separation(self.hold,*pair)

    def test_reference_is_not_passed_and_only_full_pairs_form_unreviewed_packet(self):
        seen=[]
        def generate(system,prompt):
            seen.append((system,prompt))
            return "answer for "+prompt,12
        baseline=B.collect_answers(self.hold,generate)
        candidate=B.collect_answers(self.hold,generate)
        self.assertEqual(len(seen),96)
        self.assertTrue(all("REFERENCE_ONLY" not in p for pair in seen for p in pair))
        self.assertEqual(baseline[0]["answer_sha256"],B.sha_bytes(baseline[0]["answer"].encode()))
        plan={"base_model":"MIMO","base_revision":"fixture","compute_profile":"bf16","seed":42,"max_length":512}
        receipt={k:"sha256:"+"a"*64 for k in ("expected_plan_sha256","snapshot_manifest_sha256","adapter_sha256","training_evidence_sha256")}
        result=B.review_packet(self.hold,plan,receipt,baseline,candidate)
        self.assertEqual(result["status"],"MIMO_PAIRED_ANSWERS_UNREVIEWED")
        self.assertEqual(result["cases"],48)
        for key in ("benchmark_verified","independent_review_verified","physical_training_verified",
                    "gpu_qualified","ollama_compatibility_verified","registry_admitted","activation_qualified","activated"):
            self.assertIs(result[key],False)
        with self.assertRaisesRegex(ValueError,"INCOMPLETE_PAIR"):
            B.review_packet(self.hold,plan,receipt,baseline,candidate[:-1])

    def test_empty_or_overlong_generation_refused(self):
        for result in (("",1),("answer",0),("answer",257),("answer",True)):
            with self.assertRaisesRegex(ValueError,"RESPONSE_INVALID"):
                B.collect_answers(self.hold,lambda *_:result)

    def test_preflight_executes_real_trainer_snapshot_and_artifact_verifiers_on_fixtures(self):
        from types import SimpleNamespace
        from unittest.mock import patch
        from contextlib import redirect_stdout
        from io import StringIO
        from test_mimo_local_artifacts import TestMimoProof
        fixture=TestMimoProof()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        snapshot=fixture.root/"1f09ddcc1a0ea45751ae0dfe2af20d533168c46f"
        snapshot.mkdir()
        (snapshot/"config.json").write_text(json.dumps({"model_type":"qwen3_5",
            "architectures":["Qwen3_5ForConditionalGeneration"]}))
        (snapshot/"tokenizer_config.json").write_text(json.dumps({"chat_template":"synthetic"}))
        (snapshot/"tokenizer.json").write_text("{}")
        (snapshot/"model.safetensors").write_bytes(b"synthetic model fixture, never loaded")
        manifest=fixture.root/"snapshot-inventory.json"
        manifest.write_text(json.dumps({"schema":"mel-mimo-snapshot-manifest/v1",
            "source_model":"XiaomiMiMo/MiMo-V2.6-Distill-Qwen-9B","source_revision":snapshot.name,
            "files":[{"path":f.name,"size":f.stat().st_size,"sha256":B.sha_bytes(f.read_bytes())}
                     for f in sorted(snapshot.iterdir())]}))
        digest=B.sha_bytes(manifest.read_bytes())
        cmd=list(fixture.plan_command)
        cmd[cmd.index("--mimo-snapshot-manifest-sha256")+1]=digest
        # CPU dry-run uses a new output directory; no actual training.
        result=subprocess.run(cmd+["--output",str(fixture.root/"unused")],check=True,capture_output=True)
        fixture.plan_path.write_bytes(result.stdout)
        plan=json.loads(result.stdout)
        fixture.proof.update(plan,status="TRAINED_UNBENCHMARKED",
            snapshot_integrity_observed=True,snapshot_verified_files=plan["snapshot_files"],
            snapshot_verified_bytes=plan["snapshot_bytes"])
        fixture.write()
        output=fixture.root/"benchmark.json"
        args=SimpleNamespace(base_model_path=str(snapshot),adapter_dir=str(fixture.folder),output=str(output),
            mimo_holdout=str(self.path),mimo_holdout_sha256=self.digest,
            mimo_expected_plan=str(fixture.plan_path),mimo_expected_plan_sha256=B.sha_bytes(result.stdout),
            mimo_train_dataset=str(fixture.root/"train.jsonl"),mimo_eval_dataset=str(fixture.root/"eval.jsonl"),
            mimo_snapshot_manifest=str(manifest),mimo_snapshot_manifest_sha256=digest,
            mimo_gpu_consent=None,mimo_preflight_only=True)
        stdout=StringIO()
        with patch.object(B,"HOLDOUT_SHA",self.digest), redirect_stdout(stdout):
            self.assertEqual(B.run_mimo(args),0)
            self.assertFalse(output.exists())
            original_weights = (snapshot/"model.safetensors").read_bytes()
            (snapshot/"model.safetensors").write_bytes(b"tampered")
            with self.assertRaisesRegex(ValueError,"MIMO_SNAPSHOT_FILE_DIGEST_MISMATCH"):
                B.run_mimo(args)
            (snapshot/"model.safetensors").write_bytes(original_weights)
            # Even consistent plan and receipt digests cannot certify that the
            # training questions are absent from multi-turn evaluation rows.
            evaluation = Path(args.mimo_eval_dataset)
            rows = [json.loads(line) for line in evaluation.read_text().splitlines()]
            rows[0]["messages"] += [{"role": "user", "content": "Train Fixture 0"},
                                    {"role": "assistant", "content": "Different answer"}]
            evaluation.write_text("".join(json.dumps(row) + "\n" for row in rows))
            plan["eval_dataset_sha256"] = B.sha_bytes(evaluation.read_bytes())
            fixture.plan_path.write_text(json.dumps(plan))
            args.mimo_expected_plan_sha256 = B.sha_bytes(fixture.plan_path.read_bytes())
            fixture.proof.update(eval_dataset_sha256=plan["eval_dataset_sha256"])
            fixture.write()
            with self.assertRaisesRegex(ValueError, "MIMO_TRAIN_EVAL_PROMPT_OVERLAP"):
                B.run_mimo(args)
        result=json.loads(stdout.getvalue())
        self.assertEqual(result["status"],"MIMO_BENCHMARK_INPUTS_VALIDATED_UNRUN")
        self.assertIs(result["benchmark_verified"],False)
        self.assertFalse(output.exists())

    def test_cli_mimo_refuses_without_expected_inputs_or_gpu_consent(self):
        output=self.root/"packet.json"
        command=[sys.executable,str(SCRIPTS/"run-local-lora-impact.py"),"--base-model-path",str(self.root/"snapshot"),
            "--adapter-dir",str(self.root/"adapter"),"--output",str(output),"--model-profile","mimo"]
        fail=subprocess.run(command,capture_output=True,text=True)
        self.assertNotEqual(fail.returncode,0)
        self.assertIn("MIMO_BENCHMARK_INPUT_REQUIRED",fail.stderr)
        self.assertFalse(output.exists())
        for arg in ("holdout","holdout-sha256","expected-plan","expected-plan-sha256","train-dataset",
                    "eval-dataset","snapshot-manifest","snapshot-manifest-sha256"):
            command.extend(["--mimo-"+arg,"fixture"])
        fail=subprocess.run(command,capture_output=True,text=True)
        self.assertNotEqual(fail.returncode,0)
        self.assertIn("MIMO_BENCHMARK_GPU_CONSENT_REQUIRED",fail.stderr)
        self.assertFalse(output.exists())
        fail=subprocess.run(command+["--mimo-preflight-only"],capture_output=True,text=True)
        self.assertNotEqual(fail.returncode,0)
        self.assertIn("MIMO_BENCHMARK_FROZEN_HOLDOUT_REQUIRED",fail.stderr)
        self.assertFalse(output.exists())

if __name__=="__main__":
    unittest.main()
