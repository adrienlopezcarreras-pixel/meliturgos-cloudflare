import json,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
import stage_via_focused_427_host as s
import prepare_via_focused_relance_613 as t
class Stage(unittest.TestCase):
 def test_only_layout_changes(self):
    with tempfile.TemporaryDirectory() as td:
        root=Path(td)/'base';root.mkdir();(root/'resources').mkdir()
        html=b'<html>'+t.ANCHOR+b'\n'+t.ROUTE+b'</html>'
        pins={'via.VIA-ONE.html':html,'via.VIA-Firefox.xpi':b'xpi','via.MEL-Computer-Companion.ps1':b'engine'}
        pins.update({f'via.resource-{i}':str(i).encode() for i in range(30)})
        old_html=s.sha(html);engine=s.sha(b'engine');xpi=s.sha(b'xpi')
        cs=b'|'.join([old_html.encode(),s.COMPONENT.encode(),s.COMPONENT.encode()])
        p=dict(source_sha256=s.sha(cs),engine_sha256=engine,component_id=s.COMPONENT,
               resources={k:s.sha(v) for k,v in pins.items()},green_ui_review={},
               firefox_release=dict(version='4.2.7',xpi_sha256=xpi,qualification_receipt_sha256=s.RECEIPT,mozilla_signature_verified=True,live_via_qualified=False),
               **{k:False for k in s.FLAGS})
        (root/s.SOURCE).write_bytes(cs);(root/'input-proof.json').write_text(json.dumps(p))
        for k,v in pins.items():(root/'resources'/k[4:]).write_bytes(v)
        with patch.multiple(s,BASE_SOURCE=s.sha(cs),HTML_BASE=old_html,ENGINE=engine,XPI=xpi),patch.object(t,'BASE',old_html):
            out=Path(td)/'out';q=s.stage(root,out)
            self.assertEqual({k for k in q['resources'] if q['resources'][k]!=p['resources'][k]}, {s.HTML})
            self.assertTrue(q['focused_relance_review']['only_html_resource_changed'])
            self.assertFalse(q['focused_relance_review']['native_qualified'])
            self.assertNotEqual(q['component_id'],s.COMPONENT)
            self.assertEqual((out/'resources'/'VIA-Firefox.xpi').read_bytes(),b'xpi')
            with self.assertRaises(ValueError):s.stage(root,out)
            (root/'resources'/'VIA-Firefox.xpi').write_bytes(b'tampered')
            with self.assertRaises(ValueError):s.stage(root,Path(td)/'tampered')
if __name__=='__main__':unittest.main()
