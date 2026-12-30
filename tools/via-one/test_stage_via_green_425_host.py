#!/usr/bin/env python3
"""Pure negative and anchor tests. No real signature or receipt is asserted."""
import json
import unittest
import stage_via_green_425_host as s

class Stage425Tests(unittest.TestCase):
    def setUp(self):
        self.cs=b' '.join([b'"4.2.4"']*5+[s.OLD_XPI.encode()]+[s.OLD_COMPONENT.encode()]*2+[b'"1.6.14"'])
        self.digest='a'*64
        self.meta=['META-INF/manifest.mf']
        self.row={'version':'4.2.5','active':True,'signedState':2,'sha256':self.digest}
        self.receipt=dict(version='4.2.5',xpi_sha256=self.digest,unsigned_sha256=s.UNSIGNED,signature_metadata=self.meta,
                          payload_matches=True,normal_install_verified=True,normal_restart_verified=True,normal_exit_both=True,
                          normal_profile_touched=False,native_registry_present=False,live_send=False,
                          normal_install=self.row.copy(),after_restart=self.row.copy(),**{'pass':True})
    def verify(self,r):
        raw=json.dumps(r).encode();return s.verify_receipt(raw,s.sha(raw),self.digest,self.meta)
    def test_exact_anchors(self):
        output,c=s.bind_anchors(self.cs,self.digest)
        self.assertEqual(output.count(b'"4.2.5"'),5)
        self.assertEqual(output.count(b'"1.6.14"'),1)
        self.assertEqual(output.count(c.encode()),2)
        self.assertNotIn(s.OLD_COMPONENT.encode(),output)
    def test_extra_anchor_rejected(self):
        for extra in (b'"4.2.4"',s.OLD_COMPONENT.encode(),s.OLD_XPI.encode()):
            with self.subTest(extra=extra),self.assertRaises(ValueError):s.bind_anchors(self.cs+b' '+extra,self.digest)
    def test_wrong_digest_rejected(self):
        for d in (s.OLD_XPI,s.UNSIGNED,'not-a-digest'):
            with self.subTest(d=d),self.assertRaises(ValueError):s.bind_anchors(self.cs,d)
    def test_positive_receipt_shape_only(self):
        self.assertEqual(self.verify(self.receipt),self.receipt)
    def test_restart_required(self):
        self.receipt['normal_restart_verified']=False
        with self.assertRaises(ValueError):self.verify(self.receipt)
    def test_signature_state_required(self):
        for state in (0,1,True,'2'):
            self.receipt['after_restart']['signedState']=state
            with self.subTest(state=state),self.assertRaises(ValueError):self.verify(self.receipt)
    def test_wrong_bytes_rejected(self):
        self.receipt['after_restart']['sha256']='b'*64
        with self.assertRaises(ValueError):self.verify(self.receipt)
    def test_live_profile_or_registry_rejected(self):
        for key in ('normal_profile_touched','native_registry_present','live_send'):
            r=dict(self.receipt,**{key:True})
            with self.subTest(key=key),self.assertRaises(ValueError):self.verify(r)
    def test_wrong_receipt_digest(self):
        with self.assertRaises(ValueError):s.verify_receipt(json.dumps(self.receipt).encode(),'b'*64,self.digest,self.meta)

if __name__=='__main__':unittest.main()
