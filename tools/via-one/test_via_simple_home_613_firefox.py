#!/usr/bin/env python3
"""Real Firefox DOM fixture in an isolated profile. No actual VIA or sends."""
import argparse,pathlib,json,subprocess,os
from test_firefox_session_lifecycle import Marionette,port
from qualify_mozilla_428_runtime import verified_firefox,no_native_registration
from prepare_via_simple_home_613 import SIMPLE
HTML='''<!doctype html><html><head><meta charset="utf-8"><style>small{color:#566470}</style></head><body><aside><nav><button>Accueil</button></nav></aside><main><article id="view"><header><h1>Accueil</h1><p></p><span class="badge">Session Companion</span></header><section id="queue">File MEL <button id="start">Démarrer</button></section><section class="banner">Bienvenue</section><h2>Mes outils</h2><section class="tools"><button id="oldtool">Outil existant</button></section><div role="alert" id="critical">Signature non valide</div></article><section id="mel608"><button id="toggle608" aria-expanded="false">Ouvrir</button><textarea hidden></textarea></section></main><script>'''
TEST=r'''
const result={};const q=s=>document.querySelector(s);const visible=e=>!!e&&e.getClientRects().length>0;
let routes=[],sends=0;function has(){return true}function show(i){routes.push(i)}function hub608(){routes.push('projects')}
const original=q('#start');original.onclick=()=>sends++;q('#toggle608').onclick=e=>{e.target.setAttribute('aria-expanded','true');q('textarea').hidden=false};
function check(name,condition){result[name]=!!condition;if(!condition)throw Error(name)}
try{
 simpleHome613(0);
 check('four-actions',document.querySelectorAll('#via613-home-actions button').length===4);
 check('primary-description-contrast',getComputedStyle(q('#via613-home-actions button:first-child small')).color==='rgb(255, 255, 255)'&&getComputedStyle(q('#via613-home-actions button:first-child small')).opacity==='1');
 check('critical-status-visible',visible(q('#critical'))&&visible(q('header .badge')));
 check('mel-hidden',!visible(q('#mel608')));
 check('queue-collapsed',!visible(q('#queue')));
 check('native-original-preserved',q('#via613-home-more #start')===original&&sends===0);
 q('#via613-home-actions button:nth-child(1)').click();
 check('mel-opened-and-field-focused',visible(q('#mel608'))&&q('textarea')===document.activeElement&&sends===0);
 q('#via613-home-actions button:nth-child(2)').click();q('#via613-home-actions button:nth-child(3)').click();q('#via613-home-actions button:nth-child(4)').click();
 check('existing-routes-only',JSON.stringify(routes)==='[6,"projects",4]');
 q('#via613-home-more summary').click();q('#start').click();check('native-handler-retained',sends===1);
 simpleHome613(0);check('decorator-idempotent',document.querySelectorAll('#via613-home-actions').length===1);
 q('#view').innerHTML='<header><h1>Accueil</h1></header><section class="banner">Bienvenue</section><section id="queue">File</section>';
 simpleHome613(0);
 check('refresh-recreates-compact-home',document.querySelectorAll('#via613-home-actions button').length===4&&!visible(q('#queue')));
 simpleHome613(6);check('other-page-not-hidden',!document.body.classList.contains('via613-home')&&!document.body.classList.contains('via613-home-mel'));
 result.pass=true;
}catch(e){result.error=String(e);result.pass=false}
document.documentElement.dataset.result=JSON.stringify(result);
'''
def main():
 p=argparse.ArgumentParser(description=__doc__);p.add_argument('firefox',type=pathlib.Path);p.add_argument('out',type=pathlib.Path);a=p.parse_args()
 # Use only native Windows PowerShell module paths for the trust subprocess.
 # The parent is pwsh; its PSModulePath otherwise shadows Windows 5.1 modules.
 if os.name!="nt":raise RuntimeError("WINDOWS_FIXTURE_REQUIRED")
 os.environ["PSModulePath"]=os.pathsep.join([str(pathlib.Path(os.environ["SystemRoot"])/"System32"/"WindowsPowerShell"/"v1.0"/"Modules"),str(pathlib.Path(os.environ["ProgramFiles"])/"WindowsPowerShell"/"Modules")])
 try:verified_firefox(a.firefox)
 except subprocess.CalledProcessError as e:
  print("FIREFOX_TRUST_CHECK_STDOUT:",e.stdout or "")
  print("FIREFOX_TRUST_CHECK_STDERR:",e.stderr or "")
  raise
 no_native_registration()
 a.out.mkdir();profile=a.out/'profile';profile.mkdir();mp=port()
 (profile/'user.js').write_text(f'user_pref("marionette.port", {mp});\n',encoding='utf-8')
 fixture=a.out/'fixture.html';fixture.write_text(HTML+SIMPLE+'\n'+TEST+'</script>',encoding='utf-8')
 proc=None;client=None
 try:
  with (a.out/'firefox.log').open('wb') as log:
   proc=subprocess.Popen([str(a.firefox),'-headless','-no-remote','-profile',str(profile.resolve()),'-marionette',fixture.resolve().as_uri()],stdout=log,stderr=subprocess.STDOUT)
  client=Marionette(mp,proc)
  client.call('WebDriver:Navigate',{'url':fixture.resolve().as_uri()})
  result=client.call('WebDriver:ExecuteScript',{'script':'return JSON.parse(document.documentElement.dataset.result);','args':[],'newSandbox':True})
  result=result.get('value') if isinstance(result,dict) and 'value' in result else result
  print(json.dumps(result,ensure_ascii=True))
  if not result.get('pass') or len(result)!=13:raise RuntimeError('HOME_FIXTURE_FAILED')
  (a.out/'receipt.json').write_text(json.dumps(result,indent=2),encoding='utf-8')
  client.call('Marionette:Quit',{'flags':['eAttemptQuit']});client.close();client=None;proc.wait(timeout=20)
  if proc.returncode!=0:raise RuntimeError('FIREFOX_EXIT_NONZERO')
 finally:
  if client:client.close()
  if proc and proc.poll() is None:proc.terminate();proc.wait(timeout=10)
if __name__=='__main__':main()
