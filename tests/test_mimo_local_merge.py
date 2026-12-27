import importlib.util
import json
from pathlib import Path
import struct
import subprocess
import unittest
from types import SimpleNamespace
import numpy as np

SCRIPTS=Path(__file__).resolve().parents[1]/"scripts"
spec=importlib.util.spec_from_file_location("mimo_merge",SCRIPTS/"merge-mimo-local-adapter.py")
M=importlib.util.module_from_spec(spec)
spec.loader.exec_module(M)


class MiMoMergeTests(unittest.TestCase):
    def setUp(self):
        from test_mimo_local_artifacts import TestMimoProof
        fixture=TestMimoProof()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        self.root=fixture.root
        self.snapshot=self.root/M.V.MIMO_REVISION
        self.snapshot.mkdir()
        (self.snapshot/"config.json").write_text(json.dumps({"model_type":"qwen3_5","architectures":["Qwen3_5ForConditionalGeneration"]}))
        (self.snapshot/"tokenizer_config.json").write_text('{"chat_template":"test fixture"}')
        (self.snapshot/"tokenizer.json").write_text("{}")
        self.name="model.safetensors"
        self.q,self.v=[t+".weight" for t in fixture.targets]
        self.untouched="model.visual.fixture.weight"
        self.base_header={}
        payload=bytearray()
        for name,dtype,data in ((self.q,"BF16",np.full((4,4),0x3f80,dtype="<u2").tobytes()),
                                (self.v,"F16",np.full((4,4),1,dtype="<f2").tobytes()),
                                (self.untouched,"F32",np.full((4,4),9,dtype="<f4").tobytes())):
            start=len(payload)
            payload.extend(data)
            self.base_header[name]={"dtype":dtype,"shape":[4,4],"data_offsets":[start,len(payload)]}
        raw=json.dumps(self.base_header,separators=(",",":")).encode()
        raw+=b" "*((-len(raw))%8)
        self.source_bytes=struct.pack("<Q",len(raw))+raw+payload
        (self.snapshot/self.name).write_bytes(self.source_bytes)
        self.manifest=self.root/"real-fixture-inventory.json"
        self.manifest.write_text(json.dumps({"schema":"mel-mimo-snapshot-manifest/v1",
            "source_model":M.V.MIMO_MODEL,"source_revision":M.V.MIMO_REVISION,
            "files":[{"path":p.name,"size":p.stat().st_size,"sha256":M.V.digest(p)} for p in self.snapshot.iterdir()]}))
        manifest_sha=M.V.digest(self.manifest)
        cmd=list(fixture.plan_command)
        cmd[cmd.index("--mimo-snapshot-manifest")+1]=str(self.manifest)
        cmd[cmd.index("--mimo-snapshot-manifest-sha256")+1]=manifest_sha
        run=subprocess.run(cmd+["--output",str(self.root/"unwritten")],capture_output=True,check=True)
        fixture.plan_path.write_bytes(run.stdout)
        self.plan=json.loads(run.stdout)
        fixture.proof.update(self.plan,status="TRAINED_UNBENCHMARKED",
            snapshot_integrity_observed=True,snapshot_verified_files=self.plan["snapshot_files"],
            snapshot_verified_bytes=self.plan["snapshot_bytes"])
        fixture.write()
        self.fixture=fixture
        self.args=SimpleNamespace(base_model_path=self.snapshot,adapter_dir=fixture.folder,
            expected_plan=fixture.plan_path,expected_plan_sha256=M.V.digest(fixture.plan_path),
            snapshot_manifest=self.manifest,snapshot_manifest_sha256=manifest_sha,
            output=self.root/"merged",preflight_only=False,consent=M.CONSENT)

    def test_real_math_and_complete_candidate_without_modifying_input(self):
        result=M.run(self.args)
        self.assertEqual(result["changed_targets"],2)
        self.assertFalse(result["ollama_compatibility_verified"])
        self.assertFalse(result["activated"])
        after=(self.args.output/"model"/self.name).read_bytes()
        from io import BytesIO
        header,offset=M.header(BytesIO(after),len(after))
        self.assertEqual(header,self.base_header)
        # Exact delta: alpha/r=2; eight products .125*.125 -> .25.
        def get(name,dtype):
            a,b=header[name]["data_offsets"]
            return np.frombuffer(after[offset+a:offset+b],dtype=dtype)
        self.assertTrue(np.all(get(self.q,"<u2")==0x3fa0))
        self.assertTrue(np.all(get(self.v,"<f2")==1.25))
        self.assertTrue(np.all(get(self.untouched,"<f4")==9))
        self.assertEqual((self.snapshot/self.name).read_bytes(),self.source_bytes)
        evidence=json.loads((self.args.output/"merge-evidence.json").read_text())
        self.assertFalse(evidence["merged_runtime_benchmark_verified"])
        self.assertFalse((self.args.output/"INCOMPLETE").exists())
        self.assertEqual(evidence["changed_targets"],sorted([self.q,self.v]))
        for row in evidence["files"]:
            self.assertEqual(M.V.digest(self.args.output/"model"/row["path"]),row["sha256"])

    def test_preflight_has_no_output_and_real_merge_requires_consent(self):
        self.args.preflight_only=True
        self.args.consent=None
        self.assertEqual(M.run(self.args)["status"],"MIMO_MERGE_INPUTS_VALIDATED_UNRUN")
        self.assertFalse(self.args.output.exists())
        self.args.preflight_only=False
        with self.assertRaisesRegex(ValueError,"MERGE_CONSENT_REQUIRED"):
            M.run(self.args)
        self.assertFalse(self.args.output.exists())

    def test_tampered_snapshot_and_fan_in_fan_out_refused_before_output(self):
        file=self.snapshot/self.name
        file.write_bytes(self.source_bytes+b"!")
        with self.assertRaisesRegex(ValueError,"SNAPSHOT_FILE_DIGEST_MISMATCH"):
            M.run(self.args)
        file.write_bytes(self.source_bytes)
        self.fixture.config["fan_in_fan_out"]=True
        self.fixture.write()
        with self.assertRaisesRegex(ValueError,"MERGE_ADAPTER_SCOPE"):
            M.run(self.args)
        self.assertFalse(self.args.output.exists())

    def test_source_target_mapping_requires_exact_tensor(self):
        # Even with a separately reissued fixture plan/manifest, a wrong
        # tensor mapping cannot be used with the checked PEFT adapter.
        changed=self.source_bytes.replace(self.q.encode(),self.q.replace("q_proj","k_proj").encode())
        file=self.snapshot/self.name
        file.write_bytes(changed)
        manifest=json.loads(self.manifest.read_text())
        for row in manifest["files"]:
            if row["path"]==self.name:
                row["sha256"]=M.V.digest(file)
        self.manifest.write_text(json.dumps(manifest))
        self.args.snapshot_manifest_sha256=M.V.digest(self.manifest)
        cmd=list(self.fixture.plan_command)
        cmd[cmd.index("--mimo-snapshot-manifest")+1]=str(self.manifest)
        cmd[cmd.index("--mimo-snapshot-manifest-sha256")+1]=self.args.snapshot_manifest_sha256
        r=subprocess.run(cmd+["--output",str(self.root/"unwritten")],capture_output=True,check=True)
        self.fixture.plan_path.write_bytes(r.stdout)
        self.args.expected_plan_sha256=M.V.digest(self.fixture.plan_path)
        plan=json.loads(r.stdout)
        self.fixture.proof.update(plan,status="TRAINED_UNBENCHMARKED",
            snapshot_integrity_observed=True,snapshot_verified_files=plan["snapshot_files"],
            snapshot_verified_bytes=plan["snapshot_bytes"])
        self.fixture.write()
        with self.assertRaisesRegex(ValueError,"MERGE_MISSING_TARGET"):
            M.run(self.args)
        self.assertFalse(self.args.output.exists())

    def test_no_weight_change_leaves_explicit_incomplete_candidate(self):
        self.fixture.payload=bytearray(len(self.fixture.payload))
        self.fixture.write()
        with self.assertRaisesRegex(ValueError,"MERGE_NO_WEIGHT_CHANGE"):
            M.run(self.args)
        self.assertTrue((self.args.output/"INCOMPLETE").exists())
        self.assertFalse((self.args.output/"merge-evidence.json").exists())
        self.assertEqual((self.snapshot/self.name).read_bytes(),self.source_bytes)
        with self.assertRaisesRegex(ValueError,"MERGE_OUTPUT_REQUIRED"):
            M.run(self.args)


if __name__=="__main__":
    unittest.main()
