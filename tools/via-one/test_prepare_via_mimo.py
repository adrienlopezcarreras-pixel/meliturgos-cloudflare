import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest
from prepare_via_mimo import *

BASE = os.environ.get('VIA_6012_INPUTS')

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
        cls.manifest=prepare(cls.inputs,cls.out)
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
        with self.assertRaises(ValueError):prepare(self.inputs,self.out)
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

if __name__=='__main__':unittest.main()
