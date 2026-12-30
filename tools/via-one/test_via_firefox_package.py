#!/usr/bin/env python3
"""Verify the bundled VIA 4.2.3 XPI and both actual editor classifiers in Firefox."""
import argparse
from pathlib import Path
from tempfile import TemporaryDirectory
import integrate_via_firefox as bundle
import test_observed_cumberbatch_firefox as test
import rebind_final_companion as rebind

XPI_SHA="c5e8a45f749a1c05f5546ef75a97e46bd81f1b37df65fe4992c27f78e94d17b5"
CONTENT_SHA="ff00526dd20e83c475d47732f286017fc5062c53d858dfe6fd698a18d66d1aff"
READ_SHA="9ce55499a9f1032797e3a1b2843942e7200871482d6b94bf842efed78c870ac8"

def run(review,stage,firefox,output):
    manifest, cs, resources=rebind.verify_review(review,bundle.read_plain)
    xpi=bundle.read_plain(stage/"resources"/"VIA-Firefox.xpi",1024*1024)
    bundle.need(bundle.sha(xpi)==XPI_SHA,"VIA_423_XPI_PIN")
    bundle.need(bundle.build_xpi(resources[bundle.XPI])==xpi,"VIA_423_REBUILD")
    files=bundle.entries(xpi)
    bundle.need(bundle.sha(files["content.js"])==CONTENT_SHA and bundle.sha(files["read-test.js"])==READ_SHA,"VIA_423_JS_PIN")
    # Ensure host/version/permissions and unrelated resources stay coherent.
    candidate,new_resources=bundle.integrate(cs,resources)
    actual=bundle.read_plain(stage/rebind.SOURCE,rebind.LIMIT)
    import json
    proof=json.loads((stage/"input-proof.json").read_text(encoding="utf-8"))
    component=proof["component_id"]
    bundle.need(actual==bundle.swap(candidate,rebind.REVIEW_COMPONENT.encode(),component.encode(),2),"VIA_423_HOST_MISMATCH")
    bundle.need(set(proof["resources"])==set(new_resources),"VIA_423_RESOURCE_SET")
    for name,value in new_resources.items():
        bundle.need(bundle.sha(value)==proof["resources"][name] and (stage/"resources"/name[4:]).read_bytes()==value,"VIA_423_RESOURCE_CHANGED:"+name)
    bundle.need(proof["engine_sha256"]==manifest["engine_sha256"] and not any(proof[k] for k in ("host_compiled","host_signed","release_approved","installed")),"VIA_423_APPROVAL")
    for bad in (resources[bundle.XPI]+b"tamper",xpi):
        try: bundle.build_xpi(bad)
        except ValueError: pass
        else: raise AssertionError("VIA_423_ACCEPTED_WRONG_BASELINE")
    read=test.take(files["read-test.js"].decode("utf-8"),"  const norm =","  function scope() {")
    def fixture(raw,route):
        page=test.fixture(raw,route).decode("utf-8")
        page=bundle.swap(page,"const results={};","const readOnly=(()=>{"+read+"\nreturn {composer,inspectDraft};})();\nconst results={};")
        page=bundle.swap(page,"const initial=inspectDraft(c).kind;","const initial=inspectDraft(c).kind; const ro=readOnly.inspectDraft(c); const agree=ro.kind===initial&&ro.text===draft(c);")
        page=bundle.swap(page,"pass:initial==='empty'&&ok","pass:agree&&initial==='empty'&&ok")
        page=bundle.swap(page,"const initial=draftKind(c),ok=insert(c,value);","const initial=draftKind(c),ro=readOnly.inspectDraft(c),agree=ro.kind===initial&&ro.text===draft(c),ok=insert(c,value);")
        page=bundle.swap(page,"pass:!ok&&before===c.innerHTML","pass:agree&&!ok&&before===c.innerHTML")
        page=bundle.swap(page,"pass:composer()===null&&!insert","pass:composer()===null&&readOnly.composer()===null&&!insert")
        return page.encode("utf-8")
    with TemporaryDirectory() as d:
        path=Path(d)/"content.js";path.write_bytes(files["content.js"])
        test.run(path,firefox,output,expected_sha=CONTENT_SHA,fixture_builder=fixture)

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    for name in ("review","stage","firefox","output"): p.add_argument(name,type=Path)
    a=p.parse_args();run(a.review,a.stage,a.firefox,a.output)
