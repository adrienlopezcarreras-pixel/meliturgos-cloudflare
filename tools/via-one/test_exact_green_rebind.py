"""Private exact-green rebind regression; no qualified engine or candidate is written.

Usage: python test_exact_green_rebind.py GREEN_REVIEW_APPROVED_INPUTS SIGNED_4_2_5_XPI OLD_4_2_4_XPI
Uses only a synthetic engine in memory. Never invokes the final release preflight
or prepares/compiles/signs/installs an actual candidate.
"""
import json, pathlib, sys
sys.dont_write_bytecode=True
import rebind_final_companion as r
def read(p,limit):
    assert p.is_file() and not p.is_symlink() and p.stat().st_size <= limit
    return p.read_bytes()
def main():
    if not __debug__:
        raise SystemExit("Run without -O: assertions are required for this regression")
    if len(sys.argv) != 4:
        raise SystemExit(__doc__)
    root=pathlib.Path(sys.argv[1])
    xpi=pathlib.Path(sys.argv[2]).read_bytes()
    oldxpi=pathlib.Path(sys.argv[3]).read_bytes()
    m, cs, resources=r.verify_green_review(root,read)
    fixture=b"synthetic unsigned test bytes - do not render or install"
    s, component, output=r.rebind_green(m,cs,resources,fixture,xpi)
    assert r.digest(cs)==r.GREEN_REVIEW_SOURCE
    assert len(output)==33
    assert sum(output[k]!=v for k,v in resources.items())==1
    assert output[r.HTML_RESOURCE]==resources[r.HTML_RESOURCE]
    assert output[r.XPI_RESOURCE]==xpi
    assert output["via."+r.ENGINE]==fixture
    assert component!=r.GREEN_REVIEW_COMPONENT
    checks=["pinned green review accepted","only engine resource changes","exact green HTML and signed XPI preserved","component identity regenerated"]
    for bad in (oldxpi,b"wrong or empty"):
        try:r.rebind_green(m,cs,resources,fixture,bad)
        except ValueError as e:assert "GREEN_XPI_MISMATCH" in str(e)
        else:raise AssertionError("incorrect XPI accepted")
    checks.append("old 4.2.4 and wrong XPI refused")
    bad=dict(resources);bad[r.HTML_RESOURCE]=bad[r.HTML_RESOURCE]+b"test"
    try:r.rebind_green(m,cs,bad,fixture,xpi)
    except ValueError as e:assert "GREEN_INVENTORY_MISMATCH" in str(e)
    else:raise AssertionError("modified HTML accepted")
    checks.append("modified HTML refused")
    badm=dict(m,host_signed=True)
    try:r.rebind_green(badm,cs,resources,fixture,xpi)
    except ValueError as e:assert "GREEN_INPUT_MISMATCH" in str(e)
    else:raise AssertionError("modified manifest accepted")
    checks.append("modified approval flags refused")
    try:r.rebind_green(m,cs,resources,resources["via."+r.ENGINE],xpi)
    except ValueError as e:assert "ENGINE_UNCHANGED" in str(e)
    else:raise AssertionError("unchanged engine accepted")
    checks.append("same engine rejected")
    print(json.dumps({"passed":len(checks),"checks":checks,"actualPinnedManifest":r.digest(r.canonical(m)),"actualHtml":r.digest(output[r.HTML_RESOURCE]),"actualXpi":r.digest(output[r.XPI_RESOURCE]),"syntheticEngineOnly":True,"compiled":False,"writtenCandidate":False,"signed":False}))

if __name__ == "__main__":
    main()
