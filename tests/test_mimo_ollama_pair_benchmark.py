import importlib.util
import json
import os
from pathlib import Path
import socket
import sys
import unittest
from unittest.mock import patch
import test_mimo_baseline_gguf as baseline
import test_mimo_local_ollama as fixture_ollama

SCRIPTS=baseline.fixture_gguf.merge.SCRIPTS
sys.path.insert(0,str(SCRIPTS))
spec=importlib.util.spec_from_file_location('pair_benchmark',SCRIPTS/'benchmark-mimo-ollama-pair.py')
P=importlib.util.module_from_spec(spec);spec.loader.exec_module(P)

FAKE=fixture_ollama.FAKE.replace("body['options']['num_predict']==32","body['options']['num_predict']==256")
FAKE=FAKE.replace("self.send_json({'model':body['model'],'done':True,'done_reason':'stop','response':'OK','prompt_eval_count':7,'eval_count':1})",
"""assert body['system']=='Fixture system' and body['prompt'].startswith('Fixture question')
  assert 'reference never sent' not in json.dumps(body)
  assert body['options']=={'num_predict':256,'num_ctx':8192,'temperature':0,'seed':42,'num_gpu':0,'num_thread':2}
  self.send_json({'model':body['model'],'done':True,'done_reason':'stop','response':body['model'],'prompt_eval_count':7,'eval_count':1})""")


class PairTests(unittest.TestCase):
    def setUp(self):
        fixture=baseline.BaselineTests();fixture.setUp();self.addCleanup(fixture.doCleanups)
        fixture.convert_pair()
        self.fixture=fixture
        self.args=fixture.args
        self.root=fixture.root
        self.args.ollama_executable.write_text('#!'+sys.executable+'\n'+FAKE)
        self.args.ollama_sha256=P.V.digest(self.args.ollama_executable)
        self.args.output=self.root/'paired'
        self.args.train_dataset=self.root/'train.jsonl'
        self.args.eval_dataset=self.root/'eval.jsonl'
        self.args.holdout=self.root/'holdout.json'
        data={'status':'FROZEN_EXTERNAL_EVALUATION_ONLY','system':'Fixture system',
            'cases':[{'id':f'{g}-{i}','group':g,'prompt':f'Fixture question {g} {i}','expected':'reference never sent'}
                     for g,n in P.B.GROUPS.items() for i in range(n)]}
        self.args.holdout.write_text(json.dumps(data))
        self.args.holdout_sha256=P.V.digest(self.args.holdout)
        mock=patch.object(P.B,'HOLDOUT_SHA',self.args.holdout_sha256);mock.start();self.addCleanup(mock.stop)
        self.args.consent=P.CONSENT
        self.args.preflight_only=False

    def execute(self):
        # Actual fixture subprocess and HTTP loopback; emulate only physical
        # namespace/RAM preconditions because CI is not a real inference host.
        with patch.object(P.O,'isolated_network'),patch.object(P.O,'check_resources'):
            return P.run(self.args)

    def test_complete_pairs_real_fixture_transport_and_cleanup(self):
        result=self.execute()
        self.assertEqual(result['status'],'MIMO_GGUF_PAIRED_ANSWERS_UNREVIEWED')
        p=self.args.output/'paired-answers.json';packet=json.loads(p.read_text())
        self.assertEqual(P.V.digest(p),result['output_sha256'])
        self.assertEqual(p.stat().st_mode & 0o777,0o600)
        self.assertTrue(all(packet[k] is False for k in P.O.G.REQUIRED_FALSE))
        self.assertFalse(packet['independent_review_verified'])
        self.assertNotIn('reference never sent',p.read_text())
        self.assertEqual(len(packet['arms']['baseline']['rows']),48)
        self.assertEqual(len(packet['arms']['candidate']['rows']),48)
        self.assertNotEqual(packet['arms']['baseline']['rows'][0]['answer'],packet['arms']['candidate']['rows'][0]['answer'])
        self.assertFalse((self.args.output/'INCOMPLETE').exists())
        for name in ('baseline','candidate'):
            arm=self.args.output/name
            self.assertFalse((arm/'INCOMPLETE').exists())
            server=json.loads((arm/'home'/'fixture-server.json').read_text())
            with self.assertRaises(ProcessLookupError):os.kill(server['pid'],0)
            with socket.socket() as sock:self.assertNotEqual(sock.connect_ex(('127.0.0.1',server['port'])),0)

    def test_preflight_consent_and_training_bytes(self):
        self.args.preflight_only=True;self.args.consent=None
        self.assertEqual(P.run(self.args)['status'],'MIMO_GGUF_BENCHMARK_INPUTS_VALIDATED_UNRUN')
        self.assertFalse(self.args.output.exists())
        self.args.preflight_only=False
        with self.assertRaisesRegex(ValueError,'CONSENT_REQUIRED'):P.run(self.args)
        self.args.consent=P.CONSENT
        self.args.train_dataset.write_bytes(self.args.train_dataset.read_bytes()+b'\n')
        with self.assertRaisesRegex(ValueError,'DATASET_DIGEST_MISMATCH'):P.run(self.args)
        self.assertFalse(self.args.output.exists())

    def test_wrong_response_leaves_incomplete_and_no_packet(self):
        exe=self.args.ollama_executable
        exe.write_text(exe.read_text().replace("'eval_count':1","'eval_count':0"))
        self.args.ollama_sha256=P.V.digest(exe)
        with self.assertRaisesRegex(ValueError,'BENCHMARK_RESPONSE'):self.execute()
        self.assertTrue((self.args.output/'INCOMPLETE').exists())
        self.assertFalse((self.args.output/'paired-answers.json').exists())
        server=json.loads((self.args.output/'baseline'/'home'/'fixture-server.json').read_text())
        with self.assertRaises(ProcessLookupError):os.kill(server['pid'],0)

    def test_prompt_token_mismatch_rejects_complete_pairs(self):
        exe=self.args.ollama_executable
        exe.write_text(exe.read_text().replace("'prompt_eval_count':7","'prompt_eval_count':7 if Path.cwd().name=='baseline' else 8"))
        self.args.ollama_sha256=P.V.digest(exe)
        with self.assertRaisesRegex(ValueError,'PAIR_NOT_COMPARABLE'):self.execute()
        self.assertFalse((self.args.output/'paired-answers.json').exists())
        self.assertTrue((self.args.output/'INCOMPLETE').exists())

    def test_blind_gguf_scorecard_and_revalidation(self):
        result=self.execute()
        J=P.B.sibling('review-mimo-gguf-pair.py')
        self.args.paired_dir=self.args.output
        self.args.packet_sha256=result['output_sha256']
        self.args.key_file=self.root/'review-key'
        self.args.key_file.write_bytes(bytes(range(32)));self.args.key_file.chmod(0o600)
        self.args.mode='prepare'
        self.args.output=self.root/'blind.json'
        self.args.blind=self.args.blind_sha256=self.args.scorecard=self.args.scorecard_sha256=None
        prepared=J.run(self.args)
        blind=json.loads(self.args.output.read_text())
        self.assertEqual(prepared['status'],'MIMO_GGUF_BLIND_PACKET_PREPARED_UNREVIEWED')
        self.assertEqual(len(blind['cases']),48)
        self.assertEqual(set(blind['cases'][0]),{'id','group','prompt','reference','A','B'})
        self.args.blind=self.args.output;self.args.blind_sha256=prepared['output_sha256']
        self.args.scorecard=self.root/'scorecard.json'
        rows=[]
        for c in blind['cases']:
            candidate_a=J.R.a_is_candidate(bytes(range(32)),self.args.packet_sha256,c['id'])
            rows.append({'id':c['id'],'A':{'grade':'PASS' if candidate_a else 'FAIL','reason':'synthetic grade'},
                        'B':{'grade':'FAIL' if candidate_a else 'PASS','reason':'synthetic grade'}})
        self.args.scorecard_sha256=J.R.private_write(self.args.scorecard,
            {'schema':'mel.mimo-blind-scorecard/v1','blind_sha256':self.args.blind_sha256,'cases':rows})
        self.args.output=self.root/'summary.json'; self.args.mode='summarize'
        summarized=J.run(self.args)
        summary=json.loads(self.args.output.read_text())
        self.assertEqual(summarized['status'],'MIMO_GGUF_BLIND_SCORECARD_CONSISTENT_UNATTESTED')
        self.assertEqual(summary['total']['improvements'],48)
        self.assertEqual(summary['total']['candidate_pass'],48)
        self.assertTrue(all(summary[k] is False for k in J.R.GATES))
        self.assertNotIn('synthetic grade',self.args.output.read_text())
        self.args.output=self.root/'bad.json'
        log=self.args.paired_dir/'baseline'/'server.log'
        log.write_bytes(log.read_bytes()+b'changed')
        with self.assertRaisesRegex(ValueError,'ARM_BYTES'):J.run(self.args)
        self.assertFalse(self.args.output.exists())

    def test_gguf_scorecard_refuses_rehashed_gate_and_answer(self):
        result=self.execute()
        J=P.B.sibling('review-mimo-gguf-pair.py')
        self.args.paired_dir=self.args.output
        packetpath=self.args.paired_dir/'paired-answers.json'
        packet=json.loads(packetpath.read_text())
        packet['activation_qualified']=True
        packetpath.write_bytes(J.R.encode(packet))
        self.args.packet_sha256=J.V.digest(packetpath)
        with self.assertRaisesRegex(ValueError,'PACKET_PROVENANCE'):J.checked_packet(self.args)
        packet['activation_qualified']=False
        packet['arms']['candidate']['rows'][0]['answer']='tampered'
        packetpath.write_bytes(J.R.encode(packet));self.args.packet_sha256=J.V.digest(packetpath)
        with self.assertRaisesRegex(ValueError,'PAIR_INVALID'):J.checked_packet(self.args)
