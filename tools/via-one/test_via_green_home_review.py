#!/usr/bin/env python3
"""Exercise the actual VIA review HTML in a disposable Firefox profile.
No native bridge, no accounts, no production profile or sends.
"""
import argparse, base64, json, pathlib, subprocess, time, sys
from test_firefox_session_lifecycle import Marionette, port

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("firefox",type=pathlib.Path);p.add_argument("html",type=pathlib.Path);p.add_argument("out",type=pathlib.Path)
    a=p.parse_args()
    if not a.firefox.is_file() or not a.html.is_file() or a.out.exists():raise RuntimeError("INPUT_INVALID")
    a.out.mkdir(); profile=(a.out/"profile").resolve();profile.mkdir()
    mp=port()
    (profile/"user.js").write_text(f'user_pref("marionette.port", {mp});\n',encoding="utf-8")
    result={"isolated_profile":True,"native_bridge":False,"live_send":False}
    proc=None;client=None
    try:
        with (a.out/"firefox.log").open("wb") as log:
            proc=subprocess.Popen([str(a.firefox),"-headless","-no-remote","-profile",str(profile),"-marionette","about:blank"],stdout=log,stderr=subprocess.STDOUT)
        client=Marionette(mp,proc)
        def js(s):return client.call("WebDriver:ExecuteScript",{"script":s,"args":[]})["value"]
        client.call("WebDriver:SetWindowRect",{"width":1280,"height":900})
        client.call("WebDriver:Navigate",{"url":a.html.resolve().as_uri()})
        for i in range(40):
            if js("return !!document.querySelector('.via612-entry')"):break
            time.sleep(.25)
        else:raise RuntimeError("UI_NOT_RENDERED")
        result["initial"]=js("""return {
           title:document.querySelector('.banner h2')?.textContent,
           cards:[...document.querySelectorAll('.via612-card strong')].map(e=>e.textContent),
           nav:[...document.querySelectorAll('nav>button')].map(e=>e.textContent.trim()),
           advancedHidden:[...document.querySelectorAll('[data-via612-advanced]')].every(e=>!e.getClientRects().length),
           toolsCollapsed:!document.querySelector('.via612-overview')?.open,
           green:getComputedStyle(document.body).getPropertyValue('--green').trim(),
           sidebar:getComputedStyle(document.querySelector('body>aside')).backgroundColor,
           overflow:document.documentElement.scrollWidth>innerWidth,
           relanceAvailable:!document.querySelector('#via612-relance').hidden,
           moreAvailable:!document.querySelector('#via612-more').hidden
        }""")
        r=result["initial"]
        if r["title"]!="Que veux-tu faire ?" or "Mes outils" not in r["cards"] or r["nav"][:3]!=["Accueil","Companion","Missions ChatGPT"] or not r["advancedHidden"] or not r["toolsCollapsed"] or r["sidebar"]!="rgb(16, 45, 50)" or r["overflow"]:raise RuntimeError("HOME_REGRESSION")
        shot=client.call("WebDriver:TakeScreenshot",{"id":None,"highlights":[],"full":False})
        (a.out/"home.png").write_bytes(base64.b64decode(shot["value"],validate=True))
        result["tools_expand"]=js("const d=document.querySelector('.via612-overview');d.querySelector('summary').click();return d.open&&d.querySelectorAll('.tools button').length>0")
        if not result["tools_expand"]:raise RuntimeError("TOOLS_REMOVED")
        if r["moreAvailable"]:
            result["advanced_toggle"]=js("const b=document.querySelector('#via612-more');b.click();const a=b.getAttribute('aria-expanded')==='true'&&!!document.querySelector('aside.via612-more-open');b.click();return a&&b.getAttribute('aria-expanded')==='false'")
            if not result["advanced_toggle"]:raise RuntimeError("ADVANCED_TOGGLE")
        if r["relanceAvailable"]:
            result["relance_route"]=js("document.querySelector('#via612-relance').click();return document.querySelector('#via612-relance').getAttribute('aria-current')==='true'&&!!document.querySelector('#view h1')&&!document.querySelector('.via612-entry')")
            if not result["relance_route"]:raise RuntimeError("RELANCE_ROUTE")
            js("document.querySelector('nav>button').click();return true")
        else:result["relance_withheld_without_permission"]=True
        result["tools_route"]=js("const b=[...document.querySelectorAll('.via612-card')].find(e=>e.querySelector('strong').textContent==='Mes outils');b.click();return document.querySelectorAll('nav>button')[4].getAttribute('aria-current')==='true'")
        if not result["tools_route"]:raise RuntimeError("TOOLS_ROUTE")
        js("document.querySelector('nav>button').click();return true")
        client.call("WebDriver:SetWindowRect",{"width":800,"height":900})
        result["compact"]=js("return {overflow:document.documentElement.scrollWidth>innerWidth,columns:getComputedStyle(document.querySelector('.via612-actions')).gridTemplateColumns}")
        if result["compact"]["overflow"]:raise RuntimeError("COMPACT_OVERFLOW")
        result["pass"]=True
    except Exception as e:result["error"]=str(e);raise
    finally:
        if client:
            try:client.call("Marionette:Quit",{"flags":["eAttemptQuit"]})
            except (OSError,RuntimeError):pass
            finally:client.close()
        if proc and proc.poll() is None:
            try:proc.wait(timeout=20)
            except subprocess.TimeoutExpired:proc.terminate();proc.wait(timeout=10)
        (a.out/"receipt.json").write_text(json.dumps(result,indent=2,ensure_ascii=False),encoding="utf-8")
        print(json.dumps(result,ensure_ascii=True))
if __name__=="__main__":main()
