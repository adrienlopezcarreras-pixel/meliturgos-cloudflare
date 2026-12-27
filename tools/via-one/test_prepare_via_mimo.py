import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest
from prepare_via_mimo import *

BASE = os.environ.get('VIA_6012_INPUTS')
INPUT_PROOF_PIN = os.environ.get('VIA_6012_INPUT_PROOF_SHA256')

class Contracts(unittest.TestCase):
    def test_hash_rejection(self):
        with self.assertRaisesRegex(ValueError,'Wrong baseline'):
            transform(b'wrong',b'wrong')
    def test_replacement_drift(self):
        for s in ('missing','old old'):
            with self.assertRaises(ValueError): replace(s,'old','new')

@unittest.skipUnless(BASE,'Provide exact private VIA_6012_INPUTS to exercise source transformations')
class Integration(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp=tempfile.TemporaryDirectory()
        cls.inputs=Path(BASE)
        cls.out=Path(cls.tmp.name)/'candidate'
        cls.manifest=prepare(cls.inputs,cls.out,expected_input_proof_sha256=INPUT_PROOF_PIN)
        cls.cs=(cls.out/'VIA.6013.mimo.review.cs').read_text(encoding='utf-8')
        cls.html=(cls.out/'resources'/'VIA-ONE.html').read_text(encoding='utf-8')
    @classmethod
    def tearDownClass(cls): cls.tmp.cleanup()
    def test_exact_model_no_fallback(self):
        choice=self.cs.split('internal static string Choose608(bool dev)',1)[1].split('internal static void Warm610',1)[0]
        fast=self.cs.split('internal static string Fast609(bool dev)',1)[1].split('internal static string Ask',1)[0]
        self.assertIn('Contains(PreferredModel, StringComparer.Ordinal) ? PreferredModel : null',choice)
        self.assertIn('return Choose608(dev);',fast)
        self.assertNotIn('FirstOrDefault',choice+fast)
        self.assertIn('model606 != Local603.PreferredModel',self.cs)
    def test_local_and_receipt(self):
        local=self.cs.split('internal static class Local603',1)[1].split('internal sealed class MissionHub',1)[0]
        for contract in ('http://127.0.0.1:11434/api/','Proxy = null','AllowAutoRedirect = false','remote_host','remote_model','num_ctx = 8192','TryGetValue("model"','StringComparison.Ordinal','TryGetValue("done"','object.Equals(reason, "stop")'):
            self.assertIn(contract,local)
    def test_direct_and_no_background_call(self):
        self.assertIn('direct608 ? Local603.Ask',self.cs)
        self.assertIn("native604('advice608','direct',{prompt})",self.html)
        self.assertNotIn("native604('advice608','warm'",self.html)
        self.assertIn("else el('model').selectedIndex=-1",self.html)
        self.assertIn('Interroger MiMo (local)',self.html)
    def test_manifest_and_unchanged_engine(self):
        self.assertEqual(self.manifest['source_sha256'],sha((self.out/'VIA.6013.mimo.review.cs').read_bytes()))
        resources={ 'via.'+p.name: sha(p.read_bytes()) for p in (self.out/'resources').iterdir() }
        self.assertEqual(resources,self.manifest['resources'])
        self.assertEqual(resources['via.MEL-Computer-Companion.ps1'],ENGINE_SHA)
        self.assertIn(resources['via.VIA-ONE.html'],self.cs)
        self.assertEqual(self.cs.count(self.manifest['component_id']),2)
        self.assertNotIn(OLD_ID,self.cs)
        for k in ('host_compiled','host_signed','release_approved','installed'):
            self.assertIs(self.manifest[k],False)
    def test_repeatable(self):
        cs,html,build=transform((self.inputs/SOURCE).read_bytes(),(self.inputs/'resources'/'VIA-ONE.html').read_bytes())
        self.assertEqual(sha(cs),self.manifest['source_sha256'])
        self.assertEqual(sha(html),self.manifest['resources']['via.VIA-ONE.html'])
        self.assertEqual(build,self.manifest['component_id'])
        with self.assertRaises(ValueError):prepare(self.inputs,self.out,expected_input_proof_sha256=INPUT_PROOF_PIN)
    def test_refresh_missing_asset_is_truthful_and_throttled(self):
        refresh=self.cs.split('public static bool MaybeRefreshCompanionEngine(bool force)',1)[1].split('private static bool FinishEngineRefresh()',1)[0]
        self.assertIn('catch (WebException ex)',refresh)
        self.assertIn('LastEngineRefreshStatus = "FAILED";',refresh)
        self.assertIn('"ENGINE_DOWNLOAD_HTTP_" + (int)http.StatusCode',refresh)
        self.assertIn('"ENGINE_DOWNLOAD_TRANSPORT_FAILED"',refresh)
        self.assertIn('!force && LastEngineRefreshError == "ENGINE_DOWNLOAD_HTTP_404") ? 300.0 : 30.0',refresh)
        self.assertIn('MaybeRefreshCompanionEngine(force: false);',self.cs)
        self.assertIn('MelApp.MaybeRefreshCompanionEngine(force: true)',self.cs)
        self.assertIn('Le moteur demandé n’est pas distribué par le serveur',self.cs)
    def test_refresh_security_gates_preserved(self):
        refresh=self.cs.split('public static bool MaybeRefreshCompanionEngine(bool force)',1)[1].split('private static bool FinishEngineRefresh()',1)[0]
        for gate in ('ViaHome.MatchesIntegratedEngine(a)','ValidateEnginePublisher(CompanionPath)','ValidateEnginePublisher(text2)','ValidatePowerShellFile(text2)','File.Replace(text2, CompanionPath, text3, ignoreMetadataErrors: true)'):
            self.assertIn(gate,refresh)
        self.assertLess(refresh.index('ViaHome.MatchesIntegratedEngine(a)'),refresh.index('File.WriteAllBytes(text2, bytes)'))
        self.assertLess(refresh.index('ValidateEnginePublisher(text2)'),refresh.index('File.Replace(text2, CompanionPath, text3, ignoreMetadataErrors: true)'))
        self.assertLess(refresh.index('ValidatePowerShellFile(text2)'),refresh.index('File.Replace(text2, CompanionPath, text3, ignoreMetadataErrors: true)'))
    def test_javascript_syntax(self):
        scripts=re.findall(r'<script(?:\s[^>]*)?>(.*?)</script>',self.html,re.S)
        self.assertEqual(len(scripts),1)
        p=Path(self.tmp.name)/'page.js';p.write_text(scripts[0],encoding='utf-8');subprocess.run(['node','--check',str(p)],check=True)


class ResourceInventoryContracts(unittest.TestCase):
    def setUp(self):
        from unittest.mock import patch
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        self.inputs=self.root/'inputs'
        self.resources=self.inputs/'resources'
        self.resources.mkdir(parents=True)
        self.out=self.root/'candidate'
        self.data={'VIA-ONE.html':b'html fixture','MEL-Computer-Companion.ps1':b'engine fixture'}
        self.data.update({f'file-{i}.txt':f'fixture {i}'.encode() for i in range(31)})
        for name,value in self.data.items():
            (self.resources/name).write_bytes(value)
        (self.inputs/SOURCE).write_bytes(b'source fixture')
        (self.inputs/'input-proof.json').write_text(json.dumps({
            'source_sha256':SOURCE_SHA,'resources':{'via.'+n:sha(v) for n,v in self.data.items()}}))
        self.proof_pin=sha((self.inputs/'input-proof.json').read_bytes())
        self.addCleanup(patch.stopall)
        patch('prepare_via_mimo.ENGINE_SHA',sha(self.data['MEL-Computer-Companion.ps1'])).start()
        self.transform=patch('prepare_via_mimo.transform',return_value=(b'new source',b'new html','fixture-build')).start()

    def test_extra_directory_is_not_an_unlisted_package_resource(self):
        extra=self.resources/'unexpected'
        extra.mkdir()
        (extra/'private.txt').write_text('fixture only')
        with self.assertRaises(ValueError):
            prepare(self.inputs,self.out,expected_input_proof_sha256=self.proof_pin)
        self.assertFalse(self.out.exists())

    def test_unlisted_symlink_is_rejected_not_followed(self):
        external=self.root/'outside.txt'
        external.write_text('fixture only')
        (self.resources/'unexpected.txt').symlink_to(external)
        with self.assertRaises(ValueError):
            prepare(self.inputs,self.out,expected_input_proof_sha256=self.proof_pin)
        self.assertFalse(self.out.exists())

    def test_substituted_resource_and_manifest_are_refused(self):
        manifest_path=self.inputs/'input-proof.json'
        changed=b'substituted resource fixture'
        (self.resources/'file-0.txt').write_bytes(changed)
        manifest=json.loads(manifest_path.read_text())
        manifest['resources']['via.file-0.txt']=sha(changed)
        manifest_path.write_text(json.dumps(manifest))
        with self.assertRaisesRegex(ValueError,'Independent input proof SHA-256 mismatch'):
            prepare(self.inputs,self.out,expected_input_proof_sha256=self.proof_pin)
        self.assertFalse(self.out.exists())
        self.transform.assert_not_called()

    def test_missing_or_invalid_pin_is_refused(self):
        for pin in (None, '', 'z'*64, 'A'*64, 123):
            with self.subTest(pin=pin), self.assertRaisesRegex(ValueError,'Independent input proof SHA-256 required'):
                prepare(self.inputs,self.out,expected_input_proof_sha256=pin)
        self.assertFalse(self.out.exists())

    def test_resource_copy_uses_verified_snapshot_not_changed_input(self):
        def changed(*args):
            (self.resources/'file-0.txt').write_bytes(b'changed after verification')
            return b'new source',b'new html','fixture-build'
        self.transform.side_effect=changed
        manifest=prepare(self.inputs,self.out,expected_input_proof_sha256=self.proof_pin)
        output_files={ 'via.'+p.name:sha(p.read_bytes()) for p in (self.out/'resources').iterdir()}
        self.assertEqual(manifest['baseline_input_proof_sha256'],self.proof_pin)
        self.assertEqual(output_files,manifest['resources'])
        self.assertEqual((self.out/'resources'/'file-0.txt').read_bytes(),self.data['file-0.txt'])

if __name__=='__main__':unittest.main()
