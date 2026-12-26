#!/usr/bin/env python3
"""Verify Mozilla-returned bytes and normal Firefox signature/restart on a new profile.
Refuses to run if an existing VIA native messaging registration could be contacted.
Never alters the owner's profile, registry, trust settings or signed host.
"""
import argparse, hashlib, json, os, pathlib, re, subprocess, time
from test_firefox_session_lifecycle import Marionette, port
from stage_mozilla_firefox import verify_payload
from stage_via_green_host_review import read
from stage_mozilla_firefox import MAX_XPI
UNSIGNED="0d03b86b0e28cb735a86fb4b03bb6512efde824b111e685e2d93e01a17baf1fe"
ADDON_ID="via-one-test@local.example"
def sha(b):return hashlib.sha256(b).hexdigest()
def verified_candidate(path,digest):
    if sha(read(path,MAX_XPI))!=digest:
        raise RuntimeError("REVIEW_XPI_BYTES_MISMATCH")
    return path

def stage_exact_candidate(out,candidate,digest):
    # Install only the exact bytes that passed payload comparison, not the
    # mutable original download path. Exclusive creation forbids overwrite.
    if sha(candidate)!=digest:
        raise RuntimeError("REVIEW_XPI_BYTES_MISMATCH")
    path=out/"mozilla-reviewed-4.2.8.xpi"
    with path.open("xb") as f:
        f.write(candidate)
    return verified_candidate(path,digest)

def no_native_registration():
    import winreg
    key=r"SOFTWARE\Mozilla\NativeMessagingHosts\org.via.one_missions"
    for hive in (winreg.HKEY_CURRENT_USER,winreg.HKEY_LOCAL_MACHINE):
        for view in (winreg.KEY_WOW64_32KEY,winreg.KEY_WOW64_64KEY):
            try:
                with winreg.OpenKey(hive,key,0,winreg.KEY_READ|view):
                    raise RuntimeError("NATIVE_BRIDGE_REGISTERED: isolated normal signed test withheld")
            except FileNotFoundError:pass
def verified_firefox(firefox):
    if os.name!="nt" or not firefox.is_file() or firefox.is_symlink():raise RuntimeError("WINDOWS_FIREFOX_REQUIRED")
    env=dict(os.environ,VIA_QUALIFY_FIREFOX=str(firefox.resolve()))
    command=r"""
$ErrorActionPreference='Stop'
$mp=Get-MpComputerStatus
if(!$mp.AntivirusEnabled -or !$mp.RealTimeProtectionEnabled -or !$mp.OnAccessProtectionEnabled){throw 'DEFENDER_NOT_ACTIVE'}
$sig=Get-AuthenticodeSignature -LiteralPath $env:VIA_QUALIFY_FIREFOX
if($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'Mozilla'){throw 'FIREFOX_SIGNATURE_INVALID'}
if((Get-Item -LiteralPath $env:VIA_QUALIFY_FIREFOX).VersionInfo.FileMajorPart -lt 142){throw 'FIREFOX_TOO_OLD'}
Write-Output 'VIA_TRUSTED_FIREFOX'
"""
    ps=pathlib.Path(os.environ["SystemRoot"])/"System32"/"WindowsPowerShell"/"v1.0"/"powershell.exe"
    if not ps.is_absolute() or not ps.is_file():raise RuntimeError("SYSTEM_POWERSHELL_REQUIRED")
    result=subprocess.run([str(ps),"-NoProfile","-NonInteractive","-Command",command],
                          env=env,capture_output=True,text=True,timeout=40,check=True)
    if result.stdout.strip()!="VIA_TRUSTED_FIREFOX":raise RuntimeError("FIREFOX_TRUST_NOT_CONFIRMED")
def qualify(firefox,unsigned,returned,expected_sha,out):
    base=read(unsigned,MAX_XPI);candidate=read(returned,MAX_XPI);digest=sha(candidate)
    if sha(base)!=UNSIGNED or out.exists() or out.is_symlink() or not firefox.is_file() or not re.fullmatch(r"[0-9a-f]{64}",expected_sha) or digest!=expected_sha:raise RuntimeError("INPUT_INVALID")
    metadata=verify_payload(base,candidate,digest)
    verified_firefox(firefox)
    no_native_registration()
    out.mkdir();review_xpi=stage_exact_candidate(out,candidate,digest)
    profile=(out/"profile").resolve();profile.mkdir()
    mp=port();(profile/"user.js").write_text(f'user_pref("marionette.port", {mp});\n',encoding="utf-8")
    result={"version":"4.2.8","xpi_sha256":digest,"unsigned_sha256":UNSIGNED,"payload_matches":True,"signature_metadata":metadata,"firefox_authenticode_valid":True,"defender_active":True,"normal_profile_touched":False,"native_registry_present":False,"live_send":False,"normal_install_verified":False,"normal_restart_verified":False}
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
                if len(matches)==1 and matches[0].get("active") is True:
                    m=matches[0];stored=profile/"extensions"/(ADDON_ID+".xpi")
                    if m.get("version")=="4.2.8" and type(m.get("signedState")) is int and m["signedState"]>=2 and stored.is_file() and not stored.is_symlink() and sha(read(stored,MAX_XPI))==digest:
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
        verified_candidate(review_xpi,digest)
        no_native_registration()
        result["install_response"]=client.call("Addon:Install",{"path":str(review_xpi.resolve()),"temporary":False})
        verified_candidate(review_xpi,digest)
        stored=profile/"extensions"/(ADDON_ID+".xpi")
        if not stored.is_file() or stored.is_symlink() or sha(read(stored,MAX_XPI))!=digest:
            raise RuntimeError("INSTALL_XPI_BYTES_MISMATCH")
        # Firefox persists extensions.json on a clean shutdown. Read that
        # authoritative index only after the first process has exited normally.
        finish(proc,client);proc=None;client=None
        result["normal_install"]=inspect();result["normal_install_verified"]=True
        no_native_registration()
        verified_firefox(firefox)
        proc=launch(2);client=Marionette(mp,proc)
        result["after_restart_live_index"]=inspect()
        finish(proc,client);proc=None;client=None
        result["after_restart"]=inspect();result["normal_restart_verified"]=True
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
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("firefox",type=pathlib.Path);p.add_argument("unsigned",type=pathlib.Path);p.add_argument("returned",type=pathlib.Path);p.add_argument("expected_sha");p.add_argument("out",type=pathlib.Path);a=p.parse_args();qualify(a.firefox,a.unsigned,a.returned,a.expected_sha,a.out)
