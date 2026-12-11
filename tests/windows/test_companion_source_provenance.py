import importlib.util
import pathlib
import subprocess
import tempfile
import unittest

PATH = pathlib.Path(__file__).resolve().parents[2] / "scripts/windows/audit-companion-source-provenance.py"
SPEC = importlib.util.spec_from_file_location("provenance", PATH)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class ProvenanceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = pathlib.Path(self.temp.name)
        self.git("init", "-q")
        self.git("config", "user.name", "Fixture")
        self.git("config", "user.email", "fixture@example.invalid")
        self.git("config", "core.autocrlf", "false")
        self.name = "sources/fixture.txt"
        self.path = self.root / self.name
        self.path.parent.mkdir()
        self.path.write_bytes(b"fixture\n")
        self.git("add", ".")
        self.git("commit", "-qm", "fixture")
        self.commit = self.git("rev-parse", "HEAD").decode().strip()

    def git(self, *args):
        return subprocess.check_output(["git", "-C", str(self.root), *args],
                                       stderr=subprocess.DEVNULL)

    def assess(self, names=None, commit=None):
        result = MODULE.assess(self.root, self.commit if commit is None else commit,
                               (self.name,) if names is None else names)
        self.assertIs(result["release_approved"], False)
        self.assertIs(result["malware_clearance"], False)
        self.assertIs(result["compiler_verified"], False)
        return result

    def test_exact_input(self):
        self.assertEqual(self.assess()["state"], "EXACT_INPUT_MATCH")

    def test_modified_input(self):
        self.path.write_bytes(b"modified")
        self.assertEqual(self.assess()["state"], "SOURCE_MISMATCH")

    def test_crlf_conversion(self):
        self.path.write_bytes(b"fixture\r\n")
        self.assertEqual(self.assess()["state"], "SOURCE_MISMATCH")

    def test_missing_input(self):
        self.path.unlink()
        self.assertEqual(self.assess()["state"], "SOURCE_MISMATCH")

    def test_untracked_input(self):
        (self.root / "other.txt").write_text("extra")
        self.assertEqual(self.assess(("other.txt",))["state"], "SOURCE_MISMATCH")

    def test_empty_inventory(self):
        self.assertEqual(self.assess(())["state"], "SOURCE_MISMATCH")

    def test_other_head(self):
        (self.root / "other.txt").write_text("extra")
        self.git("add", ".")
        self.git("commit", "-qm", "other")
        self.assertEqual(self.assess()["state"], "SOURCE_MISMATCH")

    def test_bad_commit(self):
        with self.assertRaises(ValueError):
            self.assess(commit="HEAD")

    def test_path_escape(self):
        with self.assertRaises(ValueError):
            self.assess(("../fixture.txt",))

    def test_symbolic_link(self):
        original = self.root / "original.txt"
        original.write_bytes(self.path.read_bytes())
        self.path.unlink()
        try:
            self.path.symlink_to(original)
        except (OSError, NotImplementedError):
            self.skipTest("symlink unavailable")
        self.assertEqual(self.assess()["state"], "SOURCE_MISMATCH")

    def test_inventory(self):
        self.assertEqual(len(MODULE.INPUTS), 35)
        self.assertEqual(len(set(MODULE.INPUTS)), 35)


if __name__ == "__main__":
    unittest.main()
