import io
import unittest
import warnings
import zipfile

import integrate_via_firefox as bundle
import stage_mozilla_firefox as moz


def zip_bytes(items):
    b = io.BytesIO()
    with warnings.catch_warnings():
        warnings.simplefilter('ignore', UserWarning)
        with zipfile.ZipFile(b, 'w') as z:
            for k, v in items:
                z.writestr(k, v)
    return b.getvalue()


class PayloadTests(unittest.TestCase):
    def setUp(self):
        self.base = [(n, b'fixture:' + n.encode()) for n in sorted(bundle.NAMES)]
        self.unsigned = zip_bytes(self.base)
        self.meta = [(n, b'fake metadata only') for n in sorted(moz.JAR | moz.COSE)]

    def check(self, items):
        raw = zip_bytes(items)
        return moz.verify_payload(self.unsigned, raw, bundle.sha(raw))

    def test_exact_payload(self):
        self.assertEqual(self.check(self.base + self.meta), sorted(moz.JAR | moz.COSE))

    def test_jar_only(self):
        self.assertEqual(self.check(self.base + [(n, b'fixture') for n in moz.JAR]), sorted(moz.JAR))

    def test_unsigned_refused(self):
        with self.assertRaisesRegex(ValueError, 'INVENTORY'):
            self.check(self.base)

    def test_changed_script(self):
        with self.assertRaisesRegex(ValueError, 'PAYLOAD_CHANGED'):
            self.check([(k, v + b'change' if k == 'content.js' else v) for k, v in self.base] + self.meta)

    def test_changed_manifest(self):
        with self.assertRaisesRegex(ValueError, 'PAYLOAD_CHANGED'):
            self.check([(k, v + b'change' if k == 'manifest.json' else v) for k, v in self.base] + self.meta)

    def test_injected_file(self):
        with self.assertRaisesRegex(ValueError, 'INVENTORY'):
            self.check(self.base + self.meta + [('META-INF/injected.js', b'x')])

    def test_traversal(self):
        with self.assertRaisesRegex(ValueError, 'INVENTORY'):
            self.check(self.base + self.meta + [('../injected.js', b'x')])

    def test_duplicate(self):
        with self.assertRaisesRegex(ValueError, 'DUPLICATE'):
            self.check(self.base + self.meta + [self.base[0]])

    def test_digest_mismatch(self):
        raw = zip_bytes(self.base + self.meta)
        with self.assertRaisesRegex(ValueError, 'ARCHIVE_DIGEST'):
            moz.verify_payload(self.unsigned, raw, '0' * 64)

    def test_missing_payload(self):
        with self.assertRaisesRegex(ValueError, 'INVENTORY'):
            self.check(self.base[1:] + self.meta)

    def test_partial_cose(self):
        with self.assertRaisesRegex(ValueError, 'INVENTORY'):
            self.check(self.base + [(n, b'fixture') for n in moz.JAR | {'META-INF/cose.sig'}])


if __name__ == '__main__':
    unittest.main(verbosity=2)
