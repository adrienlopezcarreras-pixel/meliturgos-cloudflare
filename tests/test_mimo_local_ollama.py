import importlib.util
import json
import os
import socket
from pathlib import Path
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import patch
import test_mimo_local_gguf as fixture_gguf

spec=importlib.util.spec_from_file_location('mimo_ollama',fixture_gguf.merge.SCRIPTS/'qualify-mimo-local-ollama.py')
O=importlib.util.module_from_spec(spec);spec.loader.exec_module(O)

# This deliberately synthetic executable implements only the local test
# protocol. It has no weights/inference and is not an Ollama distribution.
FAKE=r'''
import hashlib,json,os,sys,shutil
from pathlib import Path
from http.server import BaseHTTPRequestHandler,HTTPServer
root=Path(os.environ['OLLAMA_MODELS'])
if sys.argv[1]=='create':
 tag=sys.argv[2];name,revision=tag.split(':')
 assert os.environ['OLLAMA_NO_CLOUD']=='1'
 assert Path(sys.argv[4]).read_text()=='FROM ./model-bf16.gguf\n'
 source=Path('model-bf16.gguf');data=source.read_bytes();sha=hashlib.sha256(data).hexdigest()
 blob=root/'blobs'/('sha256-'+sha);blob.parent.mkdir();shutil.copyfile(source,blob)
 manifest=root/'manifests'/'registry.ollama.ai'/'library'/name/revision;manifest.parent.mkdir(parents=True)
 cfg=b'{}';cfgsha=hashlib.sha256(cfg).hexdigest();(root/'blobs'/('sha256-'+cfgsha)).write_bytes(cfg)
 manifest.write_text(json.dumps({'schemaVersion':2,'config':{'mediaType':'application/vnd.docker.container.image.v1+json','digest':'sha256:'+cfgsha,'size':len(cfg)},'layers':[{'mediaType':'application/vnd.ollama.image.model','digest':'sha256:'+sha,'size':len(data)}]}))
 sys.exit(0)
class Handler(BaseHTTPRequestHandler):
 def send_json(self,value):
  raw=json.dumps(value).encode();self.send_response(200);self.send_header('Content-Length',str(len(raw)));self.end_headers();self.wfile.write(raw)
 def do_GET(self):
  manifests=[p for p in (root/'manifests').rglob('*') if p.is_file()]
  if self.path=='/api/version':self.send_json({'version':'1.2.3'})
  elif self.path=='/api/status':self.send_json({'cloud':{'disabled':True}})
  elif self.path=='/api/tags':self.send_json({'models':[{'name':p.parent.name+':'+p.name,'digest':hashlib.sha256(p.read_bytes()).hexdigest()} for p in manifests]})
  elif self.path=='/api/ps':self.send_json({'models':[]})
  else:self.send_error(404)
 def do_POST(self):
  if self.path!='/api/generate':self.send_error(404);return
  body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
  assert body['options']['num_gpu']==0 and body['options']['num_predict']==32 and body['keep_alive']==0
  self.send_json({'model':body['model'],'done':True,'done_reason':'stop','response':'OK','prompt_eval_count':7,'eval_count':1})
port=int(os.environ['OLLAMA_HOST'].split(':')[1]);Path(os.environ['HOME'],'fixture-server.json').write_text(json.dumps({'pid':os.getpid(),'port':port}))
HTTPServer(('127.0.0.1',port),Handler).serve_forever()
'''

class MimoOllamaTests(unittest.TestCase):
    def setUp(self):
        fixture=fixture_gguf.MimoGgufTests();fixture.setUp();self.addCleanup(fixture.doCleanups)
        self.fixture=fixture
        conversion=fixture_gguf.G.run(fixture.args)
        values=vars(fixture.args).copy()
        values.update(converted=fixture.args.output,conversion_evidence_sha256=conversion['evidence_sha256'],
            output=fixture.root/'ollama-output',ollama_version='1.2.3',consent=O.CONSENT)
        self.exe=fixture.root/'fixture-ollama'
        self.exe.write_text('#!'+sys.executable+'\n'+FAKE);self.exe.chmod(0o700)
        values.update(ollama_executable=self.exe,ollama_sha256=O.V.digest(self.exe))
        self.args=SimpleNamespace(**values)

    def test_preflight_consistent_no_write_and_no_consent_refusal(self):
        self.args.preflight_only=True;self.args.consent=None
        self.assertEqual(O.run(self.args)['status'],'MIMO_OLLAMA_INPUTS_VALIDATED_UNRUN')
        self.assertFalse(self.args.output.exists())
        self.args.preflight_only=False
        with self.assertRaisesRegex(ValueError,'CONSENT_REQUIRED'):O.run(self.args)
        self.assertFalse(self.args.output.exists())

    def test_actual_local_fixture_process_import_generate_cleanup(self):
        # Only the outer isolation/RAM checks are simulated, because CI is
        # not a dedicated network namespace nor a 9B inference host.
        with patch.object(O,'isolated_network'),patch.object(O,'check_resources'):
            result=O.run(self.args)
        self.assertEqual(result['status'],'MIMO_OLLAMA_SMOKE_OBSERVED_UNATTESTED')
        evidence=json.loads((self.args.output/'ollama-evidence.json').read_text())
        self.assertTrue(evidence['smoke']['exact_ok'])
        self.assertIs(evidence['daemon_cloud_disabled_observed'],True)
        self.assertTrue(all(evidence[k] is False for k in O.G.REQUIRED_FALSE))
        self.assertFalse((self.args.output/'INCOMPLETE').exists())
        self.assertEqual(evidence['gguf_sha256'],O.V.digest(self.args.converted/'model-bf16.gguf'))
        server=json.loads((self.args.output/'home'/'fixture-server.json').read_text())
        with self.assertRaises(ProcessLookupError):os.kill(server['pid'],0)
        with socket.socket() as sock:
            self.assertNotEqual(sock.connect_ex(('127.0.0.1',server['port'])),0)

    def test_invalid_runtime_generation_leaves_incomplete(self):
        self.exe.write_text(self.exe.read_text().replace("'eval_count':1", "'eval_count':0"))
        self.args.ollama_sha256=O.V.digest(self.exe)
        with patch.object(O,'isolated_network'),patch.object(O,'check_resources'):
            with self.assertRaisesRegex(ValueError,'GENERATION_INVALID'):O.run(self.args)
        self.assertTrue((self.args.output/'INCOMPLETE').exists())
        self.assertFalse((self.args.output/'ollama-evidence.json').exists())

    def test_tampered_gguf_or_executable_refused_before_output(self):
        file=self.args.converted/'model-bf16.gguf';original=file.read_bytes();file.write_bytes(original+b'!')
        with self.assertRaises(ValueError):O.run(self.args)
        file.write_bytes(original);self.exe.write_text(self.exe.read_text()+'\n# tampered')
        with self.assertRaisesRegex(ValueError,'EXECUTABLE_PIN_REQUIRED'):O.run(self.args)
        self.assertFalse(self.args.output.exists())

    def test_wrong_blob_refused(self):
        self.exe.write_text(self.exe.read_text().replace('shutil.copyfile(source,blob)','blob.write_bytes(data+b"!")'))
        self.args.ollama_sha256=O.V.digest(self.exe)
        with patch.object(O,'isolated_network'),patch.object(O,'check_resources'):
            with self.assertRaisesRegex(ValueError,'MODEL_BLOB_MISMATCH'):O.run(self.args)
        self.assertTrue((self.args.output/'INCOMPLETE').exists())

    def test_nonempty_server_store_refused_before_create(self):
        self.exe.write_text(self.exe.read_text().replace("for p in manifests]}","for p in manifests] or [{'name':'foreign:latest'}]}"))
        self.args.ollama_sha256=O.V.digest(self.exe)
        with patch.object(O,'isolated_network'),patch.object(O,'check_resources'):
            with self.assertRaisesRegex(ValueError,'STORE_NOT_EMPTY'):O.run(self.args)
        self.assertFalse((self.args.output/'create.log').exists())

    def test_missing_false_or_string_cloud_disable_refused_before_import(self):
        original=self.exe.read_text()
        for value in ("{}", "{'cloud':{'disabled':False}}", "{'cloud':{'disabled':'true'}}"):
            with self.subTest(value=value):
                self.args.output=self.fixture.root/('denied-'+str(len(value)))
                self.exe.write_text(original.replace("{'cloud':{'disabled':True}}",value))
                self.args.ollama_sha256=O.V.digest(self.exe)
                with patch.object(O,'isolated_network'),patch.object(O,'check_resources'):
                    with self.assertRaisesRegex(ValueError,'CLOUD_DISABLED_UNCONFIRMED'):O.run(self.args)
                self.assertTrue((self.args.output/'INCOMPLETE').exists())
                self.assertFalse((self.args.output/'create.log').exists())

    def test_real_guard_rejects_non_loopback_interfaces(self):
        with patch.object(O.os,'geteuid',return_value=1000),patch.object(O.os,'listdir',return_value=['lo','eth0']):
            with self.assertRaisesRegex(ValueError,'LOOPBACK_ONLY_REQUIRED'):O.isolated_network()

if __name__=='__main__':unittest.main()
