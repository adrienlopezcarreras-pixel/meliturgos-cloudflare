"""Exact anchor, inverse and refresh regression tests (source only)."""
import unittest
import prepare_via_simple_home_613 as s, prepare_via_green_home_review as g, prepare_via_focused_relance_613 as f

class Home(unittest.TestCase):
 def test_source_inverse_and_refresh(self):
    raw=(g.JS+'show(0);if(port){}\n').encode()+s.REFRESH
    raw=raw.replace(f.ROUTE,b' focusedClassic613(i);\n'+f.ROUTE)
    out=s.simplify(raw)
    self.assertIn(s.REFRESH_NEW,out)
    self.assertIn(b' simpleHome613(i);',out)
    self.assertIn(b'focusedClassic613(i);',out)
    with self.assertRaises(ValueError):s.simplify(raw.replace(s.REFRESH,b'unknown'))
    with self.assertRaises(ValueError):s.simplify(out)

if __name__=='__main__':unittest.main()
