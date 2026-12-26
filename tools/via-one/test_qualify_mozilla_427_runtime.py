#!/usr/bin/env python3
"""Local tests of the exact reviewed-byte staging; no Mozilla signature asserted."""
import tempfile,unittest
from pathlib import Path
from qualify_mozilla_427_runtime import stage_exact_candidate,verified_candidate,sha

class ReviewedXpiTests(unittest.TestCase):
    def test_exact_copy_independent_of_original(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);original=root/'download.xpi';raw=b'reviewed fixture';original.write_bytes(raw)
            staged=stage_exact_candidate(root,original.read_bytes(),sha(raw))
            original.write_bytes(b'changed source')
            self.assertEqual(staged.read_bytes(),raw)
            self.assertEqual(verified_candidate(staged,sha(raw)),staged)
    def test_original_hash_mismatch_never_creates_copy(self):
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaisesRegex(RuntimeError,'REVIEW_XPI_BYTES_MISMATCH'):
                stage_exact_candidate(Path(d),b'wrong',sha(b'correct'))
            self.assertEqual(list(Path(d).iterdir()),[])
    def test_existing_copy_not_overwritten(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'mozilla-reviewed-4.2.7.xpi';p.write_bytes(b'existing')
            with self.assertRaises(FileExistsError):stage_exact_candidate(Path(d),b'new',sha(b'new'))
            self.assertEqual(p.read_bytes(),b'existing')
    def test_modified_staged_copy_rejected_before_installation(self):
        with tempfile.TemporaryDirectory() as d:
            raw=b'reviewed fixture';p=stage_exact_candidate(Path(d),raw,sha(raw));p.write_bytes(b'tampered')
            with self.assertRaisesRegex(RuntimeError,'REVIEW_XPI_BYTES_MISMATCH'):verified_candidate(p,sha(raw))
    def test_symlink_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            raw=b'reviewed fixture';root=Path(d);p=root/'source';p.write_bytes(raw);q=root/'link';q.symlink_to(p)
            with self.assertRaises(ValueError):verified_candidate(q,sha(raw))
if __name__=='__main__':unittest.main()
