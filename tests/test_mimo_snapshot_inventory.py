import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from contextlib import redirect_stdout
from io import StringIO

SCRIPTS=Path(__file__).resolve().parents[1]/"scripts"
spec=importlib.util.spec_from_file_location("mimo_inventory",SCRIPTS/"build-mimo-snapshot-inventory.py")
I=importlib.util.module_from_spec(spec)
spec.loader.exec_module(I)


class MiMoInventoryTests(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root=Path(temp.name)
        self.repo=self.root/"source"
        self.repo.mkdir()
        self.git("init","-q")
        self.git("config","user.name","Fixture")
        self.git("config","user.email","fixture@example.invalid")
        self.git("config","commit.gpgsign","false")
        self.git("config","core.autocrlf","false")
        self.weight=b"fixture weight bytes, never downloaded or loaded"
        self.files={"config.json":b'{"model_type":"qwen3_5","architectures":["Qwen3_5ForConditionalGeneration"]}',
                    "tokenizer.json":b'{}',"tokenizer_config.json":b'{"chat_template":"test fixture"}',
                    "nested/reference.txt":b"reference\n",
                    "model.safetensors":self.pointer(self.weight)}
        for path,data in self.files.items():
            dest=self.repo/path
            dest.parent.mkdir(parents=True,exist_ok=True)
            dest.write_bytes(data)
        self.revision=self.commit("fixture commit")

    def git(self,*args):
        return subprocess.run(["git","-C",str(self.repo),*args],capture_output=True,check=True).stdout.decode().strip()

    def commit(self,message):
        self.git("add","-A")
        self.git("commit","-qm",message)
        return self.git("rev-parse","HEAD")

    def pointer(self,data):
        return f"version https://git-lfs.github.com/spec/v1\noid {I.sha256(data)}\nsize {len(data)}\n".encode()

    def test_exact_commit_ignores_modified_checkout_and_derives_real_expected_bytes(self):
        (self.repo/"config.json").write_text("uncommitted corruption")
        manifest,stats=I.build(self.repo,self.revision)
        files={f["path"]:f for f in manifest["files"]}
        self.assertEqual(len(files),5)
        self.assertEqual(files["model.safetensors"]["sha256"],I.sha256(self.weight))
        self.assertEqual(files["model.safetensors"]["size"],len(self.weight))
        self.assertEqual(files["config.json"]["sha256"],I.sha256(self.files["config.json"]))
        self.assertEqual(stats["lfs_files"],1)
        self.assertEqual(stats["regular_files"],4)
        self.assertEqual(stats["git_tree_oid"],self.git("rev-parse",self.revision+"^{tree}"))

    def test_cli_uses_real_trainer_parser_and_candidate_verifier(self):
        trainer=I.trainer_module()
        output=self.root/"manifest.json"
        # Test-only identity substitution; production CLI has immutable source pin.
        with patch.object(I,"REVISION",self.revision),patch.object(trainer,"MIMO_REVISION",self.revision),              patch.object(I,"trainer_module",return_value=trainer),              patch.object(sys,"argv",["inventory","--source-git",str(self.repo),"--output",str(output)]),              redirect_stdout(StringIO()) as out:
            I.main()
        status=json.loads(out.getvalue())
        self.assertEqual(status["status"],"MIMO_SOURCE_GIT_INVENTORY_BUILT_UNATTESTED")
        self.assertFalse(status["source_custody_attested"])
        self.assertFalse(status["snapshot_verified"])
        self.assertFalse(status["gpu_qualified"])
        with patch.object(trainer,"MIMO_REVISION",self.revision):
            expected=trainer.load_mimo_snapshot_manifest(output,status["manifest_sha256"])
            snapshot=self.root/self.revision
            for name,data in self.files.items():
                target=snapshot/name
                target.parent.mkdir(parents=True,exist_ok=True)
                target.write_bytes(self.weight if name=="model.safetensors" else data)
            checked=trainer.verify_mimo_snapshot(snapshot,expected)
            self.assertEqual(checked["snapshot_verified_files"],5)
            (snapshot/"config.json").write_text("tampered")
            with self.assertRaisesRegex(ValueError,"SNAPSHOT_FILE_DIGEST_MISMATCH"):
                trainer.verify_mimo_snapshot(snapshot,expected)

    def test_refuses_missing_pinned_commit_and_ignores_git_replacement(self):
        (self.repo/"config.json").write_text("different")
        other=self.commit("different")
        self.git("replace",self.revision,other)
        manifest,_=I.build(self.repo,self.revision)
        self.assertEqual(next(row["sha256"] for row in manifest["files"] if row["path"]=="config.json"),
                         I.sha256(self.files["config.json"]))
        with self.assertRaisesRegex(ValueError,"GIT_OBJECT_UNAVAILABLE"):
            I.build(self.repo,"0"*40)

    def test_rejects_malformed_pointer_non_lfs_weight_and_unsupported_tree_mode(self):
        file=self.repo/"model.safetensors"
        file.write_bytes(b"version https://git-lfs.github.com/spec/v1\noid sha256:invalid\nsize 12\n")
        bad=self.commit("bad pointer")
        with self.assertRaisesRegex(ValueError,"LFS_POINTER_UNSUPPORTED"):
            I.build(self.repo,bad)
        file.write_bytes(self.weight)
        bad=self.commit("raw weights")
        with self.assertRaisesRegex(ValueError,"WEIGHT_NOT_LFS_POINTER"):
            I.build(self.repo,bad)
        file.write_bytes(self.pointer(self.weight))
        try:
            (self.repo/"symlink").symlink_to("config.json")
        except OSError:
            self.skipTest("symlink not available")
        bad=self.commit("symlink")
        with self.assertRaisesRegex(ValueError,"TREE_ENTRY_UNSUPPORTED"):
            I.build(self.repo,bad)

    def test_cli_refuses_existing_or_in_source_output_and_wrong_commit(self):
        for output in (self.repo/"manifest.json",self.root/"existing.json"):
            if not output.is_relative_to(self.repo):
                output.write_text("untouched")
            with patch.object(sys,"argv",["inventory","--source-git",str(self.repo),"--output",str(output)]):
                with self.assertRaisesRegex(ValueError,"OUTPUT_REQUIRED"):
                    I.main()
        target=self.root/"missing.json"
        with patch.object(sys,"argv",["inventory","--source-git",str(self.repo),"--output",str(target)]):
            with self.assertRaisesRegex(ValueError,"GIT_OBJECT_UNAVAILABLE"):
                I.main()
        self.assertFalse(target.exists())


if __name__=="__main__":
    unittest.main()
