#!/usr/bin/env python3
"""Verify Mozilla-returned bytes and normal Firefox signature/restart on a new profile.
Refuses to run if an existing VIA native messaging registration could be contacted.
Never alters the owner's profile, registry, trust settings or signed host.
"""
import argparse, hashlib, json, pathlib, subprocess, time
from test_firefox_session_lifecycle import Marionette, port
from stage_mozilla_firefox import verify_payload
from stage_classic_firefox_425 import NAMES
UNSIGNED="fbf8b3235676f8c1e18611ebabf87875390b5ee087966b9b671e3cc3f42a0dfa"
ADDON_ID="via-one-test@local.example"
def sha(b):return hashlib.sha256(b).hexdigest()
def no_native_registration():
    import winreg
    key=r"SOFTWARE\Mozilla\NativeMessagingHosts\org.via.one_missions"
    for hive in (winreg.HKEY_CURRENT_USER,winreg.HKEY_LOCAL_MACHINE):
        for view in (winreg.KEY_WOW64_32KEY,winreg.KEY_WOW64_64KEY):
            try:
                with winreg.OpenKey(hive,key,0,winreg.KEY_READ|view):
                    raise RuntimeError("NATIVE_BRIDGE_REGISTERED: isolated normal signed test withheld")
            except FileNotFoundError:pass
def qualify(firefox,unsigned,returned,out):
    base=unsigned.read_bytes();candidate=returned.read_bytes();digest=sha(candidate)
    if sha(base)!=UNSIGNED or out.exists() or not firefox.is_file():raise RuntimeError("INPUT_INVALID")
    metadata=verify_payload(base,candidate,digest)
    no_native_registration()
    out.mkdir();profile=(out/"profile").resolve();profile.mkdir()
    mp=port();(profile/"user.js").write_text(f'user_pref("marionette.port", {mp});\n',encoding="utf-8")
    result={"version":"4.2.5","xpi_sha256":digest,"unsigned_sha256":UNSIGNED,"payload_matches":True,"signature_metadata":metadata,"normal_profile_touched":False,"native_registry_present":False,"live_send":False,"normal_install_verified":False,"normal_restart_verified":False}
    proc=None;client=None
    def launch(i):
        with (out/f"firefox-{i}.log").open("wb") as log:
            return subprocess.Popen([str(firefox),"-headless","-no-remote","-profile",str(profile),"-marionette","about:blank"],stdout=log,stderr=subprocess.STDOUT)
    def inspect():
        deadline=time.monotonic()+20
        while time.monotonic()<deadline:
            try:
                items=json.loads((profile/"extensions.json").read_text(encoding="utf-8"))["addons"]
                matches=[x for x in items if x.get("id")==ADDON_ID]
                if len(matches)==1 and matches[0].get("active"):
                    m=matches[0];stored=profile/"extensions"/(ADDON_ID+".xpi")
                    if m.get("version")=="4.2.5" and isinstance(m.get("signedState"),int) and m["signedState"]>=2 and stored.is_file() and sha(stored.read_bytes())==digest:
                        return {"version":m["version"],"active":True,"signedState":m["signedState"],"sha256":digest}
            except (OSError,ValueError,KeyError):pass
            time.sleep(.25)
        raise RuntimeError("SIGNED_XPI_NOT_ACTIVE_OR_WRONG_BYTES")
    def finish(p,c):
        try:c.call("Marionette:Quit",{"flags":["eAttemptQuit"]})
        except (OSError,RuntimeError):pass
        finally:c.close()
        p.wait(timeout=20)
        if p.returncode!=0:raise RuntimeError("BROWSER_EXIT_NONZERO")
    try:
        proc=launch(1);client=Marionette(mp,proc)
        result["install_response"]=client.call("Addon:Install",{"path":str(returned.resolve()),"temporary":False})
        stored=profile/"extensions"/(ADDON_ID+".xpi")
        if not stored.is_file() or sha(stored.read_bytes())!=digest:
            raise RuntimeError("INSTALL_XPI_BYTES_MISMATCH")
        # Firefox persists extensions.json on a clean shutdown. Read that
        # authoritative index only after the first process has exited normally.
        finish(proc,client);proc=None;client=None
        result["normal_install"]=inspect();result["normal_install_verified"]=True
        no_native_registration()
        proc=launch(2);client=Marionette(mp,proc)
        result["after_restart"]=inspect();result["normal_restart_verified"]=True
        finish(proc,client);proc=None;client=None
        result["normal_exit_both"]=True;result["pass"]=True
    except Exception as e:result["error"]=str(e);raise
    finally:
        if client:
            try:client.close()
            except OSError:pass
        if proc and proc.poll() is None:proc.terminate();proc.wait(timeout=10)
        (out/"receipt.json").write_text(json.dumps(result,indent=2),encoding="utf-8")
        print(json.dumps(result,ensure_ascii=True))
    return result
if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("firefox",type=pathlib.Path);p.add_argument("unsigned",type=pathlib.Path);p.add_argument("returned",type=pathlib.Path);p.add_argument("out",type=pathlib.Path);a=p.parse_args();qualify(a.firefox,a.unsigned,a.returned,a.out)
