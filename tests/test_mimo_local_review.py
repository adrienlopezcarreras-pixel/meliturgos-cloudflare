import copy
import importlib.util
import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import sys

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0,str(SCRIPTS))
spec=importlib.util.spec_from_file_location("mimo_review",SCRIPTS/"review-mimo-local-benchmark.py")
R=importlib.util.module_from_spec(spec)
spec.loader.exec_module(R)
B=R.B


class MiMoReviewTests(unittest.TestCase):
    def setUp(self):
        from test_mimo_local_artifacts import TestMimoProof
        fixture=TestMimoProof()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        self.root=fixture.root
        self.args=SimpleNamespace(adapter_dir=fixture.folder,expected_plan=fixture.plan_path,
                                  expected_plan_sha256=R.V.digest(fixture.plan_path))
        self.bindings=R.actual_bindings(self.args)
        self.plan=json.loads(fixture.plan_path.read_text())
        self.hold={"system":"Fixture only","status":"FROZEN_EXTERNAL_EVALUATION_ONLY","cases":[
            {"id":f"{group}-{i}","group":group,"prompt":f"Question {group} {i}","expected":"reference"}
            for group,n in B.GROUPS.items() for i in range(n)]}
        self.hold_path=self.root/"holdout.json"
        self.hold_path.write_bytes(R.encode(self.hold))
        self.patch=patch.object(B,"HOLDOUT_SHA",B.sha_bytes(self.hold_path.read_bytes()))
        self.patch.start()
        self.addCleanup(self.patch.stop)
        self.base=B.collect_answers(self.hold,lambda *_:("baseline answer",3))
        self.candidate=B.collect_answers(self.hold,lambda *_:("candidate answer",4))
        self.packet=B.review_packet(self.hold,self.plan,self.bindings,self.base,self.candidate)
        self.packet_sha=B.sha_bytes(R.encode(self.packet))
        self.key=bytes(range(32)) # deterministic test only, never production key
        self.blind=R.blind_packet(self.packet,self.packet_sha,self.hold,self.key,self.bindings)
        self.blind_sha=B.sha_bytes(R.encode(self.blind))
        self.scorecard={"schema":"mel.mimo-blind-scorecard/v1","blind_sha256":self.blind_sha,"cases":[]}
        for c in self.blind["cases"]:
            self.scorecard["cases"].append({"id":c["id"],
                **{label:{"grade":"PASS" if c[label]=="candidate answer" else "FAIL","reason":"Fixture reason"}
                   for label in ("A","B")}})

    def summary(self,review=None,blind=None):
        review=self.scorecard if review is None else review
        blind=self.blind if blind is None else blind
        return R.summarize(self.packet,self.packet_sha,self.hold,self.key,self.bindings,
                           blind,self.blind_sha,review,B.sha_bytes(R.encode(review)))

    def test_blind_view_has_no_origin_metadata_and_unblinds_correctly(self):
        self.assertEqual(len(self.blind["cases"]),48)
        self.assertEqual(set(self.blind["cases"][0]),{"id","group","prompt","reference","A","B"})
        self.assertEqual({r["A"] for r in self.blind["cases"]},{"baseline answer","candidate answer"})
        for key in ("adapter_sha256","baseline","candidate","generated_tokens"):
            self.assertNotIn(key,self.blind)
        result=self.summary()
        self.assertEqual(result["total"]["improvements"],48)
        self.assertEqual(result["groups"]["code"]["candidate_pass"],24)
        self.assertEqual(result["total"]["baseline_pass"],0)
        self.assertEqual(result["total"]["regressions"],0)
        for k in R.GATES:
            self.assertIs(result[k],False)

    def test_unscorable_and_regressions_are_not_counted_as_improvements(self):
        r=self.scorecard["cases"][0]
        r["A"]["grade"]=r["B"]["grade"]="UNSCORABLE"
        r=self.scorecard["cases"][1]
        r["A"]["grade"],r["B"]["grade"]=r["B"]["grade"],r["A"]["grade"]
        result=self.summary()
        self.assertEqual(result["total"]["unscorable_pairs"],1)
        self.assertEqual(result["total"]["regressions"],1)
        self.assertEqual(result["total"]["improvements"],46)

    def test_refuses_wrong_hash_wrong_blind_case_and_missing_details(self):
        for mutate in (lambda r:r.update(blind_sha256="sha256:"+"0"*64),
                       lambda r:r["cases"].pop(),
                       lambda r:r["cases"][0].update(id="wrong"),
                       lambda r:r["cases"][0]["A"].update(reason=""),
                       lambda r:r["cases"][0]["B"].update(grade=True)):
            bad=copy.deepcopy(self.scorecard)
            mutate(bad)
            with self.assertRaises(ValueError):
                self.summary(review=bad)
        blind=copy.deepcopy(self.blind)
        blind["cases"][0]["A"]="changed"
        with self.assertRaisesRegex(ValueError,"BLIND_PACKET_CHANGED"):
            self.summary(blind=blind)

    def test_refuses_packet_wrong_provenance_and_answer_bytes(self):
        for mutate in (lambda p:p.update(adapter_sha256="sha256:"+"0"*64),
                       lambda p:p.update(benchmark_verified=True),
                       lambda p:p.update(seed=777),
                       lambda p:p["candidate"][0].update(answer="changed"),
                       lambda p:p["baseline"].reverse(),
                       lambda p:p["candidate"][0].update(generated_tokens=True)):
            bad=copy.deepcopy(self.packet)
            mutate(bad)
            with self.assertRaises(ValueError):
                R.blind_packet(bad,B.sha_bytes(R.encode(bad)),self.hold,self.key,self.bindings)

    def test_private_files_pinned_read_and_refusal_to_overwrite(self):
        p=self.root/"review.json"
        digest=R.private_write(p,self.blind)
        if os.name=="posix":
            self.assertEqual(p.stat().st_mode & 0o777,0o600)
        self.assertEqual(R.read_pinned(p,digest),self.blind)
        with self.assertRaises(FileExistsError):
            R.private_write(p,self.scorecard)
        p.write_text("{}")
        with self.assertRaisesRegex(ValueError,"DIGEST_MISMATCH"):
            R.read_pinned(p,digest)
        key=self.root/"private"
        key.write_bytes(self.key)
        key.chmod(0o600)
        self.assertEqual(R.read_key(key),self.key)
        if os.name=="posix":
            key.chmod(0o644)
            with self.assertRaisesRegex(ValueError,"PRIVATE_KEY_PERMISSIONS"):
                R.read_key(key)

    def test_cli_pipeline_real_local_byte_verifier_and_pinned_scorecard(self):
        from contextlib import redirect_stdout
        from io import StringIO
        packet=self.root/"pair.json"
        packet.write_bytes(R.encode(self.packet))
        key=self.root/"key"
        key.write_bytes(self.key)
        key.chmod(0o600)
        blind=self.root/"blind.json"
        base=["--packet",str(packet),"--packet-sha256",self.packet_sha,
              "--holdout",str(self.hold_path),"--key-file",str(key),
              "--adapter-dir",str(self.args.adapter_dir),"--expected-plan",str(self.args.expected_plan),
              "--expected-plan-sha256",self.args.expected_plan_sha256]
        with patch.object(sys,"argv",["review","prepare",*base,"--output",str(blind)]), redirect_stdout(StringIO()):
            R.main()
        self.assertEqual(blind.read_bytes(),R.encode(self.blind))
        scorecard=self.root/"scorecard.json"
        scorecard.write_bytes(R.encode(self.scorecard))
        result=self.root/"summary.json"
        other=["--blind",str(blind),"--blind-sha256",self.blind_sha,"--scorecard",str(scorecard),
               "--scorecard-sha256",B.sha_bytes(scorecard.read_bytes()),"--output",str(result)]
        with patch.object(sys,"argv",["review","summarize",*base,*other]), redirect_stdout(StringIO()):
            R.main()
        self.assertEqual(json.loads(result.read_bytes())["total"]["improvements"],48)
        self.assertFalse(json.loads(result.read_bytes())["benchmark_verified"])
        scorecard.write_text("{}")
        refused=self.root/"refused.json"
        other[-1]=str(refused)
        with patch.object(sys,"argv",["review","summarize",*base,*other]), self.assertRaisesRegex(ValueError,"DIGEST_MISMATCH"):
            R.main()
        self.assertFalse(refused.exists())


if __name__=="__main__":
    unittest.main()
