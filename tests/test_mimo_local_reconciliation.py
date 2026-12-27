import importlib.util
import json
import unittest
from pathlib import Path
from unittest.mock import patch
import test_mimo_local_ollama as fixture_ollama
O=fixture_ollama.O
from test_mimo_local_review import R, B

spec=importlib.util.spec_from_file_location('reconcile',Path(R.__file__).with_name('reconcile-mimo-local-evidence.py'))
C=importlib.util.module_from_spec(spec)
spec.loader.exec_module(C)


class ReconcileTests(unittest.TestCase):
    def setUp(self):
        fixture=fixture_ollama.MimoOllamaTests()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        self.args=fixture.args
        with patch.object(O,'isolated_network'),patch.object(O,'check_resources'):
            result=O.run(self.args)
        self.args.ollama_dir=self.args.output
        self.args.ollama_evidence_sha256=result['evidence_sha256']
        self.root=fixture.fixture.root
        self.args.output=self.root/'reconciled.json'
        self.hold={'system':'Fixture only','status':'FROZEN_EXTERNAL_EVALUATION_ONLY','cases':[
            {'id':f'{group}-{i}','group':group,'prompt':f'Question {group} {i}','expected':'reference'}
            for group,n in B.GROUPS.items() for i in range(n)]}
        self.args.holdout=self.root/'hold.json'
        hold_sha=R.private_write(self.args.holdout,self.hold)
        p=patch.object(B,'HOLDOUT_SHA',hold_sha);p.start();self.addCleanup(p.stop)
        self.args.key_file=self.root/'key'
        key=bytes(range(32));self.args.key_file.write_bytes(key);self.args.key_file.chmod(0o600)
        bindings=R.actual_bindings(self.args)
        plan=json.loads(Path(self.args.expected_plan).read_text())
        base=B.collect_answers(self.hold,lambda *_:('baseline answer',3))
        candidate=B.collect_answers(self.hold,lambda *_:('candidate answer',4))
        packet=B.review_packet(self.hold,plan,bindings,base,candidate)
        self.write('packet',packet)
        blind=R.blind_packet(packet,self.args.packet_sha256,self.hold,key,bindings)
        self.write('blind',blind)
        scorecard={'schema':'mel.mimo-blind-scorecard/v1','blind_sha256':self.args.blind_sha256,
                   'cases':[{'id':c['id'],**{l:{'grade':'PASS','reason':'synthetic reason'} for l in ('A','B')}}
                            for c in blind['cases']]}
        self.write('scorecard',scorecard)
        summary=R.summarize(packet,self.args.packet_sha256,self.hold,key,bindings,blind,self.args.blind_sha256,
                            scorecard,self.args.scorecard_sha256)
        self.write('summary',summary)

    def write(self,name,data):
        path=self.root/(name+'.json')
        if path.exists():path.unlink()
        setattr(self.args,name,path)
        setattr(self.args,name+'_sha256',R.private_write(path,data))

    def test_exact_chain_minimum_projection_and_no_overwrite(self):
        digest=C.reconcile(self.args)
        data=R.read_pinned(self.args.output,digest)
        self.assertEqual(data['nf4_review_counts']['ties'],48)
        self.assertTrue(data['gguf_smoke_exact_ok'])
        self.assertTrue(all(data[k] is False for k in C.GATES))
        self.assertEqual(self.args.output.stat().st_mode & 0o777,0o600)
        self.assertNotIn('baseline answer',self.args.output.read_text())
        with self.assertRaisesRegex(ValueError,'OUTPUT_REQUIRED'):C.reconcile(self.args)

    def test_tampered_logs_and_candidate_model_refused(self):
        for file in ('server.log','model-bf16.gguf'):
            path=self.args.ollama_dir/file
            original=path.read_bytes()
            path.write_bytes(original+b'changed')
            with self.assertRaisesRegex(ValueError,'RUNTIME_RECEIPT'):C.reconcile(self.args)
            path.write_bytes(original)
        self.assertFalse(self.args.output.exists())

    def test_rehashed_forged_review_refused(self):
        summary=json.loads(self.args.summary.read_text())
        summary['benchmark_verified']=True
        self.write('summary',summary)
        with self.assertRaisesRegex(ValueError,'REVIEW_SUMMARY'):C.reconcile(self.args)
        self.assertFalse(self.args.output.exists())

    def test_rehashed_forged_smoke_refused(self):
        path=self.args.ollama_dir/'ollama-evidence.json'
        receipt=json.loads(path.read_text())
        receipt['daemon_cloud_disabled_observed']='true'
        path.write_text(json.dumps(receipt));self.args.ollama_evidence_sha256=O.V.digest(path)
        with self.assertRaisesRegex(ValueError,'RUNTIME_RECEIPT'):C.reconcile(self.args)

    def test_actual_manifest_blob_hash_required(self):
        blob=next((self.args.ollama_dir/'models'/'blobs').iterdir())
        blob.write_bytes(blob.read_bytes()+b'changed')
        with self.assertRaisesRegex(ValueError,'BLOB_MISMATCH'):C.reconcile(self.args)
