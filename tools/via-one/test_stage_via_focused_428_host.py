#!/usr/bin/env python3
"""Synthetic anchor and qualification gate tests; no real signature claimed."""
import json, tempfile, unittest
from pathlib import Path
from unittest.mock import patch
import stage_via_focused_428_host as s

class Stage428Tests(unittest.TestCase):
    def setUp(self):
        self.cs=b" ".join([b'"4.2.5"']*5+[s.OLD_XPI.encode(),s.GREEN.encode()]+[s.OLD_COMPONENT.encode()]*2+[b'"1.5.50"'])
        self.digest="a"*64
        self.layout="c"*64
        self.meta=["META-INF/manifest.mf","META-INF/mozilla.rsa","META-INF/mozilla.sf"]
        row={"version":"4.2.8","active":True,"signedState":2,"sha256":self.digest}
        self.receipt=dict(version="4.2.8",xpi_sha256=self.digest,unsigned_sha256=s.UNSIGNED,signature_metadata=self.meta,
            payload_matches=True,normal_install_verified=True,normal_restart_verified=True,normal_exit_both=True,
            firefox_authenticode_valid=True,defender_active=True,
            normal_profile_touched=False,native_registry_present=False,live_send=False,
            normal_install=row.copy(),after_restart_live_index=row.copy(),after_restart=row.copy(),**{"pass":True})
    def verify(self,r):
        raw=json.dumps(r).encode();return s.verify_receipt(raw,s.sha(raw),self.digest,self.meta)
    def test_current_release_pins_are_qualified(self):
        self.assertTrue(s.pins_ready())
        self.assertEqual(s.APPROVED_SIGNED_SHA,"b24dcf1c2cdd7f20053d7b4f76d0e096fd94c29d0047ec516c8e2ee69e49f37e")
        self.assertEqual(s.APPROVED_RECEIPT_SHA,"473ce806fd38f94b352050530a9f2df399ee18063bbafa07fd396f4ee7adb875")
    def test_layout_digest_must_be_new(self):
        for digest in (s.GREEN,'invalid'):
            with self.subTest(digest=digest),self.assertRaises(ValueError):s.bind_anchors(self.cs,self.digest,digest)
    def test_exact_anchors(self):
        changed,c=s.bind_anchors(self.cs,self.digest,self.layout)
        self.assertEqual(changed.count(b'"4.2.8"'),5)
        self.assertEqual(changed.count(c.encode()),2)
        self.assertIn(self.layout.encode(),changed)
        self.assertNotIn(s.GREEN.encode(),changed)
        self.assertEqual(changed.count(b'"1.5.50"'),1)
        self.assertNotIn(s.OLD_COMPONENT.encode(),changed)
    def test_additional_anchors_refused(self):
        for extra in (b'"4.2.5"',b'"4.2.8"',s.OLD_COMPONENT.encode(),s.OLD_XPI.encode(),self.digest.encode(),s.GREEN.encode(),self.layout.encode()):
            with self.subTest(extra=extra),self.assertRaises(ValueError):s.bind_anchors(self.cs+b" "+extra,self.digest,self.layout)
    def test_reject_unsigned_old_or_invalid_hash(self):
        for d in (s.OLD_XPI,s.UNSIGNED,s.PREVIOUS_SIGNED,"invalid"):
            with self.subTest(d=d),self.assertRaises(ValueError):s.bind_anchors(self.cs,d,self.layout)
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
        raw=b'{"version":"4.2.8","version":"4.2.5"}'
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
        for known in (s.OLD_XPI,s.UNSIGNED,s.PREVIOUS_SIGNED):
            with patch.object(s,"APPROVED_SIGNED_SHA",known),patch.object(s,"APPROVED_RECEIPT_SHA","b"*64):
                self.assertFalse(s.pins_ready())

    def test_joint_binding_changes_only_html_and_xpi(self):
        # Synthetic qualification inputs: exercise the exact inventory and source
        # transform; no real Mozilla approval is asserted by this fixture.
        import prepare_via_focused_relance_613 as t
        from rebind_final_companion import canonical
        html=b"<html>"+t.ANCHOR+b"\n"+t.ROUTE+b"</html>"
        old_xpi=b"old-xpi"; engine=b"engine"; unsigned=b"unsigned"; candidate=b"fixture-signed"
        h=s.sha(html); old=s.sha(old_xpi); e=s.sha(engine); d=s.sha(candidate); u=s.sha(unsigned)
        cs=b" ".join([b'"4.2.5"']*5+[old.encode(),h.encode()]+[s.OLD_COMPONENT.encode()]*2+[b'"1.5.50"'])
        resources={s.HTML:html,s.XPI:old_xpi,"via.MEL-Computer-Companion.ps1":engine}
        resources.update({f"via.fixture-{i}":str(i).encode() for i in range(30)})
        manifest=dict(component_id=s.OLD_COMPONENT,engine_sha256=e,resources={k:s.sha(v) for k,v in resources.items()},
                      green_ui_review={},classic_native_receipts_review={},direct_mimo_prompt_review={},**{k:False for k in s.FLAGS})
        row=dict(version="4.2.8",active=True,signedState=2,sha256=d)
        receipt=dict(self.receipt,xpi_sha256=d,unsigned_sha256=u,normal_install=row,after_restart_live_index=row,after_restart=row)
        raw=json.dumps(receipt).encode()
        with patch.multiple(s,GREEN=h,OLD_XPI=old,ENGINE=e,UNSIGNED=u,APPROVED_SIGNED_SHA=d,
                            APPROVED_RECEIPT_SHA=s.sha(raw),BASE_SOURCE=s.sha(cs),BASE_MANIFEST=s.sha(canonical(manifest))),\
                patch.object(t,"BASE",h),patch.object(s,"verify_payload",return_value=self.meta) as verify:
            q,changed,data=s.bind_verified(manifest,cs,resources,unsigned,candidate,raw)
            verify.assert_called_once_with(unsigned,candidate,d)
            self.assertEqual({k for k in data if data[k]!=resources[k]},{s.HTML,s.XPI})
            self.assertEqual(data[s.XPI],candidate)
            self.assertIn(s.sha(data[s.HTML]).encode(),changed)
            self.assertIn(d.encode(),changed)
            self.assertEqual(q["resources"]["via.MEL-Computer-Companion.ps1"],e)
            self.assertTrue(all(q[k] is False for k in s.FLAGS))
            self.assertFalse(q["focused_relance_review"]["native_qualified"])
            self.assertFalse(q["firefox_release"]["live_via_qualified"])
            # Changing even one unrelated resource is rejected before output.
            with self.assertRaisesRegex(ValueError,"RESOURCE_INVENTORY"):
                s.bind_verified(manifest,cs,dict(resources,**{"via.fixture-1":b"tamper"}),unsigned,candidate,raw)

if __name__=="__main__":unittest.main()
