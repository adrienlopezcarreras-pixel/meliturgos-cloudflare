import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace
import unittest
import test_mimo_local_gguf as fixture_gguf

spec=importlib.util.spec_from_file_location('baseline_gguf',fixture_gguf.merge.SCRIPTS/'convert-mimo-baseline-gguf.py')
B=importlib.util.module_from_spec(spec);spec.loader.exec_module(B)


class BaselineTests(unittest.TestCase):
    def setUp(self):
        fixture=fixture_gguf.MimoGgufTests();fixture.setUp();self.addCleanup(fixture.doCleanups)
        self.fixture=fixture
        self.root=fixture.root
        self.source=fixture.fixture.snapshot
        self.args=SimpleNamespace(**vars(fixture.args))
        self.args.base_model_path=self.source
        self.args.output=self.root/'baseline-output'
        self.args.consent=B.CONSENT
        self.args.baseline_folder=self.args.output

    def converter(self,same=False,mutate=False):
        baseline=fixture_gguf.gguf()
        candidate=baseline if same else baseline[:-2]+b'\x00\x40'
        path=self.fixture.checkout/'convert_hf_to_gguf.py'
        path.write_text('import sys\nfrom pathlib import Path\n'
            'source=Path(sys.argv[1]);out=Path(sys.argv[sys.argv.index("--outfile")+1])\n'
            'assert sys.argv[sys.argv.index("--outtype")+1]=="bf16"\n'
            'assert (source/"model.safetensors").is_file()\n'
            'is_base=source.name=='+repr(B.V.MIMO_REVISION)+'\n'
            'if is_base: assert source.parent.name=="staged"\n'
            +('if is_base: (source/"config.json").write_text("{}")\n' if mutate else '')+
            'out.write_bytes('+repr(baseline)+' if is_base else '+repr(candidate)+')\n')
        self.fixture.git('add','.')
        self.fixture.git('commit','-qm','same pinned converter fixture for both arms')
        for args in (self.args,self.fixture.args):
            args.converter_commit=self.fixture.git('rev-parse','HEAD')
            args.converter_script_sha256=B.V.digest(path)

    def convert_pair(self,same=False):
        self.converter(same=same)
        candidate=fixture_gguf.G.run(self.fixture.args)
        baseline=B.convert(self.args)
        self.args.baseline_evidence_sha256=baseline['evidence_sha256']
        self.args.converted=self.fixture.args.output
        self.args.conversion_evidence_sha256=candidate['evidence_sha256']
        exe=self.root/'fixture-never-executed';exe.write_text('#!/bin/sh\nexit 99\n');exe.chmod(0o700)
        self.args.ollama_executable=exe;self.args.ollama_sha256=B.V.digest(exe);self.args.ollama_version='1.2.3'
        return baseline,candidate

    def test_exact_source_control_and_distinct_pair(self):
        source_before=B.V.digest(self.source/'model.safetensors')
        baseline,candidate=self.convert_pair()
        self.assertNotEqual(baseline['gguf_sha256'],candidate['gguf_sha256'])
        self.assertEqual(B.V.digest(self.source/'model.safetensors'),source_before)
        self.assertFalse((self.args.output/'staged').exists())
        self.assertFalse((self.args.output/'INCOMPLETE').exists())
        result=B.verify_pair(self.args)
        self.assertEqual(result['status'],'MIMO_GGUF_PAIR_CONSISTENT_UNBENCHMARKED')
        self.assertTrue(all(result[k] is False for k in B.G.REQUIRED_FALSE))
        self.assertEqual(result['candidate_gguf_sha256'],candidate['gguf_sha256'])

    def test_identity_pair_refused(self):
        self.convert_pair(same=True)
        with self.assertRaisesRegex(ValueError,'PAIR_INCOMPATIBLE'):B.verify_pair(self.args)

    def test_rehashed_forged_receipt_and_tampered_logs_refused(self):
        self.convert_pair()
        log=self.args.output/'conversion.log';original=log.read_bytes();log.write_bytes(original+b'changed')
        with self.assertRaisesRegex(ValueError,'RECEIPT_INVALID'):B.verify_pair(self.args)
        log.write_bytes(original)
        path=self.args.output/'baseline-evidence.json'
        receipt=json.loads(path.read_text());receipt['adapter_applied']=True
        path.write_text(json.dumps(receipt));self.args.baseline_evidence_sha256=B.V.digest(path)
        with self.assertRaisesRegex(ValueError,'RECEIPT_INVALID'):B.verify_pair(self.args)

    def test_preflight_consent_and_source_guard(self):
        self.args.preflight_only=True;self.args.consent=None
        self.assertEqual(B.convert(self.args)['status'],'MIMO_BASELINE_INPUTS_VALIDATED_UNRUN')
        self.assertFalse(self.args.output.exists())
        self.args.preflight_only=False
        with self.assertRaisesRegex(ValueError,'CONSENT_REQUIRED'):B.convert(self.args)
        self.args.consent=B.CONSENT
        self.args.output=self.source/'unsafe'
        with self.assertRaisesRegex(ValueError,'OUTPUT_REQUIRED'):B.convert(self.args)
        self.args.output=self.root/'baseline-output'
        source=self.source/'model.safetensors';source.write_bytes(source.read_bytes()+b'!')
        with self.assertRaisesRegex(ValueError,'DIGEST_MISMATCH'):B.convert(self.args)
        self.assertFalse(self.args.output.exists())

    def test_converter_mutates_only_private_stage_and_fails(self):
        self.converter(mutate=True)
        original=(self.source/'config.json').read_bytes()
        with self.assertRaisesRegex(ValueError,'DIGEST_MISMATCH'):B.convert(self.args)
        self.assertEqual((self.source/'config.json').read_bytes(),original)
        self.assertTrue((self.args.output/'INCOMPLETE').exists())
        self.assertFalse((self.args.output/'baseline-evidence.json').exists())
