import importlib.util
import json
from pathlib import Path
import struct
import subprocess
import unittest
from types import SimpleNamespace
import test_mimo_local_merge as merge

spec=importlib.util.spec_from_file_location('mimo_gguf',merge.SCRIPTS/'convert-mimo-local-gguf.py')
G=importlib.util.module_from_spec(spec)
spec.loader.exec_module(G)


def gguf(architecture='qwen35',dtype=30,duplicate=False,offset=0):
    def s(value):
        data=value.encode()
        return struct.pack('<Q',len(data))+data
    def kv(name,typ,payload):
        return s(name)+struct.pack('<I',typ)+payload
    meta=[kv('general.architecture',8,s(architecture)),kv('general.type',8,s('model')),
          kv('qwen35.block_count',4,struct.pack('<I',1)),
          kv('tokenizer.ggml.tokens',9,struct.pack('<IQ',8,3)+b''.join(s(x) for x in ('a','b','c'))),
          kv('general.alignment',4,struct.pack('<I',32))]
    if duplicate:
        meta.append(meta[0])
    header=b'GGUF'+struct.pack('<IQQ',3,1,len(meta))+b''.join(meta)
    header+=s('blk.0.attn_q.weight')+struct.pack('<IQQIQ',2,2,2,dtype,offset)
    return header+b'\0'*(-len(header)%32)+struct.pack('<4H',0x3f80,0x3f80,0x3f80,0x3f80)


class MimoGgufTests(unittest.TestCase):
    def setUp(self):
        fixture=merge.MiMoMergeTests()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        self.fixture=fixture
        root=fixture.root
        self.root=root
        config=fixture.snapshot/'config.json'
        cfg=json.loads(config.read_text())
        cfg['text_config']={'num_hidden_layers':1,'vocab_size':3}
        config.write_text(json.dumps(cfg))
        manifest=json.loads(fixture.manifest.read_text())
        for row in manifest['files']:
            if row['path']=='config.json':
                row.update(size=config.stat().st_size,sha256=G.V.digest(config))
        fixture.manifest.write_text(json.dumps(manifest))
        fixture.args.snapshot_manifest_sha256=G.V.digest(fixture.manifest)
        cmd=list(fixture.fixture.plan_command)
        cmd[cmd.index('--mimo-snapshot-manifest')+1]=str(fixture.manifest)
        cmd[cmd.index('--mimo-snapshot-manifest-sha256')+1]=fixture.args.snapshot_manifest_sha256
        r=subprocess.run(cmd+['--output',str(root/'unwritten')],capture_output=True,check=True)
        fixture.fixture.plan_path.write_bytes(r.stdout)
        fixture.args.expected_plan_sha256=G.V.digest(fixture.fixture.plan_path)
        plan=json.loads(r.stdout)
        fixture.fixture.proof.update(plan,status='TRAINED_UNBENCHMARKED',snapshot_integrity_observed=True,
            snapshot_verified_files=plan['snapshot_files'],snapshot_verified_bytes=plan['snapshot_bytes'])
        fixture.fixture.write()
        merge.M.run(fixture.args)
        checkout=root/'converter'
        checkout.mkdir()
        self.checkout=checkout
        self.git('init','-q')
        self.git('config','user.name','GGUF fixture')
        self.git('config','user.email','fixture@example.test')
        (checkout/'helper.py').write_text('# tracked fixture\n')
        self.args=SimpleNamespace(merged=fixture.args.output,
            merge_evidence_sha256=G.V.digest(fixture.args.output/'merge-evidence.json'),adapter_dir=fixture.args.adapter_dir,
            expected_plan=fixture.args.expected_plan,expected_plan_sha256=fixture.args.expected_plan_sha256,
            snapshot_manifest=fixture.manifest,snapshot_manifest_sha256=fixture.args.snapshot_manifest_sha256,
            converter_checkout=checkout,output=root/'gguf-output',preflight_only=False,consent=G.CONSENT)
        self.converter(gguf())

    def git(self,*args):
        return subprocess.check_output(['git','-C',str(self.checkout),*args],stderr=subprocess.STDOUT).decode().strip()

    def converter(self,data):
        script=self.checkout/'convert_hf_to_gguf.py'
        script.write_text('import sys\nfrom pathlib import Path\n'
            'assert Path(sys.argv[1],"config.json").is_file()\n'
            'assert sys.argv[sys.argv.index("--outtype")+1]=="bf16"\n'
            'Path(sys.argv[sys.argv.index("--outfile")+1]).write_bytes('+repr(data)+')\n')
        self.git('add','.')
        self.git('commit','-qm','synthetic converter fixture')
        self.args.converter_commit=self.git('rev-parse','HEAD')
        self.args.converter_script_sha256=G.V.digest(script)

    def test_preflight_then_actual_fixture_subprocess(self):
        self.args.preflight_only=True
        self.args.consent=None
        self.assertEqual(G.run(self.args)['status'],'MIMO_GGUF_INPUTS_VALIDATED_UNRUN')
        self.assertFalse(self.args.output.exists())
        self.args.preflight_only=False
        with self.assertRaisesRegex(ValueError,'CONSENT_REQUIRED'):
            G.run(self.args)
        self.args.consent=G.CONSENT
        result=G.run(self.args)
        self.assertEqual(result['status'],'MIMO_GGUF_CONVERTED_UNQUALIFIED')
        evidence=json.loads((self.args.output/'conversion-evidence.json').read_text())
        self.assertEqual(evidence['gguf_sha256'],G.V.digest(self.args.output/'model-bf16.gguf'))
        self.assertEqual(evidence['tensor_types'],{'30':1})
        self.assertTrue(all(evidence[k] is False for k in G.REQUIRED_FALSE))
        self.assertFalse((self.args.output/'INCOMPLETE').exists())
        self.assertEqual((self.fixture.snapshot/self.fixture.name).read_bytes(),self.fixture.source_bytes)

    def test_tampered_model_rejected_before_output(self):
        file=self.args.merged/'model'/self.fixture.name
        file.write_bytes(file.read_bytes()+b'!')
        with self.assertRaisesRegex(ValueError,'MERGED_BYTES_CHANGED'):
            G.run(self.args)
        self.assertFalse(self.args.output.exists())

    def test_dirty_and_hidden_tracked_converter_changes_rejected(self):
        helper=self.checkout/'helper.py'
        helper.write_text('modified')
        with self.assertRaisesRegex(ValueError,'CHECKOUT_CHANGED'):
            G.run(self.args)
        self.git('restore','helper.py')
        self.git('update-index','--assume-unchanged','helper.py')
        helper.write_text('modified')
        with self.assertRaisesRegex(ValueError,'TREE_CHANGED'):
            G.run(self.args)
        self.assertFalse(self.args.output.exists())

    def test_invalid_conversion_leaves_incomplete_marker(self):
        self.converter(b'invalid')
        with self.assertRaises(ValueError):
            G.run(self.args)
        self.assertTrue((self.args.output/'INCOMPLETE').exists())
        self.assertFalse((self.args.output/'conversion-evidence.json').exists())

    def test_structural_refusals(self):
        file=self.root/'inspect.gguf'
        for content in (gguf(architecture='other'),gguf(duplicate=True),gguf(dtype=1),
                        gguf(offset=32),gguf()[:-1],gguf()+b'!'):
            with self.subTest(content=content[:40]):
                file.write_bytes(content)
                with self.assertRaises(ValueError):
                    G.inspect_gguf(file,1,3)

if __name__=='__main__':
    unittest.main()
