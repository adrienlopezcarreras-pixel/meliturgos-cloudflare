#!/usr/bin/env python3
"""Synthetic anchor and qualification gate tests; no real signature claimed."""
import json, tempfile, unittest
from pathlib import Path
from unittest.mock import patch
import stage_via_green_427_host as s

class Stage427Tests(unittest.TestCase):
    def setUp(self):
        self.cs=b" ".join([b'"4.2.5"']*5+[s.OLD_XPI.encode()]+[s.OLD_COMPONENT.encode()]*2+[b'"1.5.50"'])
        self.digest="a"*64
        self.meta=["META-INF/manifest.mf","META-INF/mozilla.rsa","META-INF/mozilla.sf"]
        row={"version":"4.2.7","active":True,"signedState":2,"sha256":self.digest}
        self.receipt=dict(version="4.2.7",xpi_sha256=self.digest,unsigned_sha256=s.UNSIGNED,signature_metadata=self.meta,
            payload_matches=True,normal_install_verified=True,normal_restart_verified=True,normal_exit_both=True,
            firefox_authenticode_valid=True,defender_active=True,
            normal_profile_touched=False,native_registry_present=False,live_send=False,
            normal_install=row.copy(),after_restart_live_index=row.copy(),after_restart=row.copy(),**{"pass":True})
    def verify(self,r):
        raw=json.dumps(r).encode();return s.verify_receipt(raw,s.sha(raw),self.digest,self.meta)
    def test_exact_anchors(self):
        changed,c=s.bind_anchors(self.cs,self.digest)
        self.assertEqual(changed.count(b'"4.2.7"'),5)
        self.assertEqual(changed.count(c.encode()),2)
        self.assertEqual(changed.count(b'"1.5.50"'),1)
        self.assertNotIn(s.OLD_COMPONENT.encode(),changed)
    def test_additional_anchors_refused(self):
        for extra in (b'"4.2.5"',b'"4.2.7"',s.OLD_COMPONENT.encode(),s.OLD_XPI.encode(),self.digest.encode()):
            with self.subTest(extra=extra),self.assertRaises(ValueError):s.bind_anchors(self.cs+b" "+extra,self.digest)
    def test_reject_unsigned_old_or_invalid_hash(self):
        for d in (s.OLD_XPI,s.UNSIGNED,"invalid"):
            with self.subTest(d=d),self.assertRaises(ValueError):s.bind_anchors(self.cs,d)
    def test_positive_receipt_shape_only(self):self.assertEqual(self.verify(self.receipt),self.receipt)
    def test_all_integrity_and_antivirus_flags_required(self):
        for key in ("pass","payload_matches","normal_install_verified","normal_restart_verified","normal_exit_both","firefox_authenticode_valid","defender_active"):
            with self.subTest(key=key),self.assertRaises(ValueError):self.verify(dict(self.receipt,**{key:False}))
    def test_three_index_checks_required(self):
        for key in ("normal_install","after_restart_live_index","after_restart"):
            for state in (0,1,True,"2"):
                with self.subTest(key=key,state=state),self.assertRaises(ValueError):
                    self.verify(dict(self.receipt,**{key:dict(self.receipt[key],signedState=state)}))
    def test_wrong_version_and_bytes_rejected(self):
        for row in (dict(self.receipt["after_restart"],sha256="b"*64),dict(self.receipt["after_restart"],version="4.2.5")):
            with self.assertRaises(ValueError):self.verify(dict(self.receipt,after_restart=row))
    def test_profile_registry_and_send_isolation(self):
        for key in ("normal_profile_touched","native_registry_present","live_send"):
            with self.subTest(key=key),self.assertRaises(ValueError):self.verify(dict(self.receipt,**{key:True}))
    def test_duplicate_json_rejected(self):
        raw=b'{"version":"4.2.7","version":"4.2.5"}'
        with self.assertRaisesRegex(ValueError,"DUPLICATE_KEY"):s.verify_receipt(raw,s.sha(raw),self.digest,self.meta)
    def test_wrong_receipt_digest(self):
        with self.assertRaises(ValueError):s.verify_receipt(json.dumps(self.receipt).encode(),"b"*64,self.digest,self.meta)
    def test_prepared_unsigned_cannot_write_host_even_with_fake_receipt(self):
        with patch.object(s,"APPROVED_SIGNED_SHA",None),patch.object(s,"APPROVED_RECEIPT_SHA",None):
            self.assertFalse(s.pins_ready())
            with tempfile.TemporaryDirectory() as root:
                out=Path(root)/"not-created"
                with patch.object(s,"verify_payload") as payload:
                    with self.assertRaisesRegex(ValueError,"QUALIFICATION_NOT_PINNED"):
                        s.stage(Path(root),Path(root)/"unsigned",Path(root)/"claimed-signed",Path(root)/"receipt",out)
                    payload.assert_not_called()
                self.assertFalse(out.exists())
    def test_pins_cannot_be_old_or_unsigned(self):
        for known in (s.OLD_XPI,s.UNSIGNED):
            with patch.object(s,"APPROVED_SIGNED_SHA",known),patch.object(s,"APPROVED_RECEIPT_SHA","b"*64):
                self.assertFalse(s.pins_ready())

if __name__=="__main__":unittest.main()
