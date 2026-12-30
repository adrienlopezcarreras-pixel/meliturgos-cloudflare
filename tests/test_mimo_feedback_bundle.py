import importlib.util
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
s=importlib.util.spec_from_file_location('builder',Path(__file__).resolve().parents[1]/'scripts/build-mimo-feedback-bundle.py')
B=importlib.util.module_from_spec(s);s.loader.exec_module(B)

class BundleTest(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        self.words=['A'+chr(65+i//26)+chr(65+i%26) for i in range(60)]
        def row(prompt):
            return {'messages':[{'role':'system','content':'Synthetic test'},{'role':'user','content':prompt},{'role':'assistant','content':'Verified response'}]}
        def put(name,data):
            p=self.root/name;p.write_bytes(data);return p
        self.train=put('train.jsonl',b''.join(B.canonical(row(w)) for w in self.words))
        self.eval=put('eval.jsonl',b''.join(B.canonical(row('eval '+w)) for w in self.words[:5]))
        self.manifest=put('manifest.json',B.canonical({'dataset_sha256':B.sha(self.train.read_bytes()),'eval_dataset_sha256':B.sha(self.eval.read_bytes()),
             'license_review_passed':True,'eval_license_review_passed':True,'sources':[{'id':'base','revision':'one','license':'original'}],
             'eval_sources':[{'id':'eval','revision':'one','license':'original'}],'production_qualified':False}))
        self.holdout=put('holdout.json',B.canonical({'status':'FROZEN_EXTERNAL_EVALUATION_ONLY','cases':[{'prompt':'held '+w} for w in self.words[:48]]}))
        self.original_holdout=B.HOLDOUT;B.HOLDOUT=B.sha(self.holdout.read_bytes());self.addCleanup(lambda:setattr(B,'HOLDOUT',self.original_holdout))
        self.lesson={'schema':'mel.mimo-synthetic-feedback-lesson/v1','feedback_id':'mimo-feedback:'+'a'*64,
          'source_sha':'b'*40,'review_id':'review-1','proof_sha256':'sha256:'+'c'*64,'synthetic':True,
          'domain':'operations','messages':row('New distinct lesson')['messages']}
        self.lessons=put('lessons.jsonl',B.canonical(self.lesson))
    def prepare(self,slug='owner/private-bundle'):
        return B.prepare(base_train=self.train,base_eval=self.eval,base_manifest=self.manifest,lessons=self.lessons,holdout=self.holdout,
            pins={k:B.sha(p.read_bytes()) for k,p in [('train',self.train),('eval',self.eval),('manifest',self.manifest),('lessons',self.lessons)]},
            output=self.root/'bundle',kaggle_slug=slug,kaggle_version=1)
    def rewrite(self,**kw):
        self.lessons.write_bytes(B.canonical({**self.lesson,**kw}))
    def test_prepare_no_manifest_no_holdout_no_raw_approval(self):
        r=self.prepare();out=self.root/'bundle'
        self.assertEqual(r['status'],'DRAFT_PENDING_INDEPENDENT_REVIEW')
        self.assertFalse((out/'manifest.json').exists())
        self.assertFalse((out/'holdout.json').exists())
        self.assertEqual((out/'eval.jsonl').read_bytes(),self.eval.read_bytes())
        self.assertTrue((out/'train.jsonl').read_bytes().startswith(self.train.read_bytes()))
        self.assertFalse(json.loads((out/'approval-request.json').read_text())['draft_manifest']['license_review_passed'])
    def test_eval_overlap(self):
        messages=self.lesson['messages'].copy();messages[1]={'role':'user','content':'eval '+self.words[0]};self.rewrite(messages=messages)
        with self.assertRaisesRegex(ValueError,'PROMPT_OVERLAP'):self.prepare()
    def test_holdout_overlap(self):
        messages=self.lesson['messages'].copy();messages[1]={'role':'user','content':'held '+self.words[0]};self.rewrite(messages=messages)
        with self.assertRaisesRegex(ValueError,'PROMPT_OVERLAP'):self.prepare()
    def test_secrets_and_non_synthetic(self):
        messages=self.lesson['messages'].copy();messages[2]={'role':'assistant','content':'token: secretvalue'};self.rewrite(messages=messages)
        with self.assertRaisesRegex(ValueError,'SENSITIVE_CONTENT'):self.prepare()
        self.rewrite(synthetic=False)
        with self.assertRaisesRegex(ValueError,'PROVENANCE'):self.prepare()
    def test_duplicate_lesson(self):
        self.lessons.write_bytes(B.canonical(self.lesson)*2)
        with self.assertRaisesRegex(ValueError,'PROVENANCE'):self.prepare()
    def test_strict_unicode_prompt_overlap(self):
        for a,b in [('Straße','Strasse'),('id ٧','id 3'),('ΟΣ','οσ'),('Deux\u0085mots','deux mots')]:
            with self.subTest(a=a,b=b):
                def lesson(prompt,letter):
                    messages=self.lesson['messages'].copy()
                    messages[1]={'role':'user','content':prompt}
                    return B.canonical(dict(self.lesson,messages=messages,review_id='review-'+letter,
                                            feedback_id='mimo-feedback:'+letter*64))
                self.lessons.write_bytes(lesson(a,'a')+lesson(b,'b'))
                with self.assertRaisesRegex(ValueError,'PROMPT_OVERLAP'):self.prepare()
    def test_reject_unroutable_dataset_before_preparation(self):
        for slug in ['Owner/private','owner/Private','a'*65+'/private','owner/'+'b'*101]:
            with self.subTest(slug=slug), self.assertRaisesRegex(ValueError,'PRIVATE_SLUG_REQUIRED'):
                self.prepare(slug)
            self.assertFalse((self.root/'bundle').exists())
        self.assertEqual(self.prepare('a'*64+'/'+'b'*100)['status'],'DRAFT_PENDING_INDEPENDENT_REVIEW')
    def test_signed_legacy_slug_incompatible_with_runner_is_refused(self):
        self.prepare()
        out=self.root/'bundle';request=out/'approval-request.json'
        data=json.loads(request.read_bytes())
        data['kaggle_dataset_slug']='owner/Private'
        request.write_bytes(B.canonical(data))
        pub,sig=self.sign(request)
        with self.assertRaisesRegex(ValueError,'APPROVAL_SCHEMA'):
            B.authorize(folder=out,signature=sig,public_key=pub,expected_key_sha256=B.sha(pub.read_bytes()),
                        expected_request_sha256=B.sha(request.read_bytes()))
        self.assertFalse((out/'manifest.json').exists())
    def sign(self,request):
        key=self.root/'key.pem';pub=self.root/'public.pem';sig=self.root/'sig.bin'
        subprocess.run(['openssl','ecparam','-name','prime256v1','-genkey','-noout','-out',str(key)],check=True,capture_output=True)
        subprocess.run(['openssl','ec','-in',str(key),'-pubout','-out',str(pub)],check=True,capture_output=True)
        subprocess.run(['openssl','dgst','-sha256','-sign',str(key),'-out',str(sig),str(request)],check=True,capture_output=True)
        return pub,sig
    def test_signature_binds_exact_review_and_data(self):
        r=self.prepare();out=self.root/'bundle';pub,sig=self.sign(out/'approval-request.json')
        result=B.authorize(folder=out,signature=sig,public_key=pub,expected_key_sha256=B.sha(pub.read_bytes()),expected_request_sha256=r['request_sha256'])
        self.assertTrue(result['training_authorized']);self.assertFalse(result['activation_authorized'])
        self.assertEqual(B.sha((out/'manifest.json').read_bytes()),result['manifest_sha256'])
    def test_tampered_train_refused(self):
        r=self.prepare();out=self.root/'bundle';pub,sig=self.sign(out/'approval-request.json')
        (out/'train.jsonl').write_bytes(b'tampered')
        with self.assertRaisesRegex(ValueError,'DIGEST_MISMATCH'):
            B.authorize(folder=out,signature=sig,public_key=pub,expected_key_sha256=B.sha(pub.read_bytes()),expected_request_sha256=r['request_sha256'])
        self.assertFalse((out/'manifest.json').exists())
    def test_wrong_signature_refused(self):
        r=self.prepare();out=self.root/'bundle';pub,sig=self.sign(out/'approval-request.json')
        sig.write_bytes(b'wrong signature')
        with self.assertRaisesRegex(ValueError,'SIGNATURE_INVALID'):
            B.authorize(folder=out,signature=sig,public_key=pub,expected_key_sha256=B.sha(pub.read_bytes()),expected_request_sha256=r['request_sha256'])
        self.assertFalse((out/'manifest.json').exists())
