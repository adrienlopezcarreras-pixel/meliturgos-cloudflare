#!/usr/bin/env python3
"""Prepare private VIA ONE 6.0.13 source review from pinned 6.0.12 inputs.
Never signs, compiles, installs, runs or changes the live application.
"""
import argparse
import hashlib
import json
import re
from pathlib import Path

MODEL = 'mimo-v2.6:9b-q4_K_M'
SOURCE = 'VIA.6012.signed-engine.review.cs'
SOURCE_SHA = '1ad8024e5970eeafed6e8f26093193818a16979ca819bc79b3cde802f8b93923'
HTML_SHA = '6fdd920049ce37e69d9fdcffcf67ee9be16fea16b6a9592ffcd64161242f8a13'
ENGINE_SHA = 'c307b4bf00b20fb6f016c22f7357c8f47305666edc45a3fd4f49db6d64dbc3d7'
OLD_ID = 'af99d53a024891c1'

def sha(data): return hashlib.sha256(data).hexdigest()
def replace(s, old, new, n=1):
    if s.count(old) != n:
        raise ValueError('Unexpected source shape: ' + old[:100])
    return s.replace(old, new)

def transform(cs_bytes, html_bytes):
    if sha(cs_bytes) != SOURCE_SHA or sha(html_bytes) != HTML_SHA:
        raise ValueError('Wrong baseline: only the exact 6.0.12 signed-engine review inputs are accepted')
    cs, html = cs_bytes.decode('utf-8'), html_bytes.decode('utf-8')
    # Missing distribution is a recoverable, truthful failure. Never bypass engine pins.
    cs = replace(cs,
        'if ((!force || EngineRefreshRestartPending || LastEngineRefreshStatus == "SIGNATURE_REJECTED" || LastEngineRefreshStatus == "INTEGRATED_PACKAGE_REQUIRED") && LastEngineRefreshUtc != DateTime.MinValue && utcNow.Subtract(LastEngineRefreshUtc).TotalSeconds < 30.0)',
        'if (LastEngineRefreshUtc != DateTime.MinValue && utcNow.Subtract(LastEngineRefreshUtc).TotalSeconds < ((!force && LastEngineRefreshError == "ENGINE_DOWNLOAD_HTTP_404") ? 300.0 : 30.0))')
    cs = replace(cs, '\t\t\tcatch (DecoderFallbackException)\n\t\t\t{\n\t\t\t\tLastEngineRefreshStatus = "INVALID_REMOTE_PAYLOAD";\n\t\t\t\treturn false;\n\t\t\t}',
        '\t\t\tcatch (DecoderFallbackException)\n\t\t\t{\n\t\t\t\tLastEngineRefreshStatus = "INVALID_REMOTE_PAYLOAD";\n\t\t\t\treturn false;\n\t\t\t}\n'
        '\t\t\tcatch (WebException ex)\n\t\t\t{\n'
        '\t\t\t\tLastEngineRefreshStatus = "FAILED";\n'
        '\t\t\t\tusing (WebResponse response = ex.Response)\n\t\t\t\t{\n'
        '\t\t\t\t\tHttpWebResponse http = response as HttpWebResponse;\n'
        '\t\t\t\t\tLastEngineRefreshError = http != null ? "ENGINE_DOWNLOAD_HTTP_" + (int)http.StatusCode : "ENGINE_DOWNLOAD_TRANSPORT_FAILED";\n'
        '\t\t\t\t}\n\t\t\t\treturn false;\n\t\t\t}')
    cs = replace(cs, '\t\t\t\tMaybeRefreshCompanionEngine(force: true);', '\t\t\t\tMaybeRefreshCompanionEngine(force: false);')
    cs = replace(cs, '\t\t\tMessageBox.Show(text, "MEL Companion");',
        '\t\t\tif (MelApp.LastEngineRefreshStatus == "FAILED" && MelApp.LastEngineRefreshError == "ENGINE_DOWNLOAD_HTTP_404")\n'
        '\t\t\t{\n\t\t\t\ttext += "\\nLe moteur demandé n’est pas distribué par le serveur. Le moteur intégré actuel est conservé. Un paquet complet avec moteur approuvé est nécessaire.";\n\t\t\t}\n'
        '\t\t\tMessageBox.Show(text, "MEL Companion");')
    # The automatic route never guesses or loads a different installed model.
    start = cs.index('\tinternal static string Choose608(bool dev)')
    end = cs.index('\n\tinternal static void Warm610', start)
    cs = cs[:start] + '''\tinternal const string PreferredModel = "mimo-v2.6:9b-q4_K_M";

\tinternal static string Choose608(bool dev)
\t{
\t\treturn Models().Contains(PreferredModel, StringComparer.Ordinal) ? PreferredModel : null;
\t}
''' + cs[end:]
    start = cs.index('\tinternal static string Fast609(bool dev)')
    end = cs.index('\n\tinternal static string Ask(', start)
    cs = cs[:start] + '''\tinternal static string Fast609(bool dev)
\t{
\t\treturn Choose608(dev);
\t}
''' + cs[end:]
    cs = replace(cs, 'num_predict = ((!brief) ? 1800 : 160),', 'num_ctx = 8192,\n\t\t\t\tnum_predict = ((!brief) ? 1800 : 160),')
    cs = replace(cs, 'if (!true.Equals(dictionary2["done"]) || (dictionary2.ContainsKey("done_reason") && object.Equals(dictionary2["done_reason"], "length")))', '''if (!dictionary2.TryGetValue("model", out object returnedModel) || !string.Equals(returnedModel as string, model, StringComparison.Ordinal) ||
\t\t\t!dictionary2.TryGetValue("done", out object done) || !true.Equals(done) ||
\t\t\t!dictionary2.TryGetValue("done_reason", out object reason) || !object.Equals(reason, "stop"))''')
    cs = replace(cs, 'bool dev608 = MissionHub.Str(dictionary, "task") == "dev";', 'bool dev608 = MissionHub.Str(dictionary, "task") == "dev";\n\t\t\t\t\tbool direct608 = MissionHub.Str(dictionary, "task") == "direct";')
    cs = replace(cs, 'value608 = Local603.Advice609(model608, prompt608);', 'value608 = direct608 ? Local603.Ask(model608, prompt608) : Local603.Advice609(model608, prompt608);')
    cs = replace(cs, 'Aucun modèle texte local compatible. Ouvre Ollama.', 'MiMo local est absent ou indisponible : mimo-v2.6:9b-q4_K_M. Aucun autre modèle ne sera utilisé.')
    # Warm requests share the same gate as inference (also for legacy callers).
    cs = replace(cs, 'if (!warm610)\n\t\t\t\t\t\t{\n\t\t\t\t\t\t\tlocalBusy603 = true;\n\t\t\t\t\t\t}', 'localBusy603 = true;')
    cs = replace(cs, 'if (!warm610)\n\t\t\t\t\t\t\t\t\t{\n\t\t\t\t\t\t\t\t\t\tlocalBusy603 = false;\n\t\t\t\t\t\t\t\t\t}', 'localBusy603 = false;')
    # Existing saved development jobs pinned to a different model must stop, not migrate silently.
    cs = replace(cs, 'value606 = Auto606.Step(model606, kind606, ctx606, src606, draft606, review606);', '''if ((area606 == "development" || area606 == "games") && model606 != Local603.PreferredModel)
										throw new InvalidDataException("Ce travail utilise un ancien modèle. Crée une nouvelle copie avec MiMo ; la copie existante reste intacte.");
									value606 = Auto606.Step(model606, kind606, ctx606, src606, draft606, review606);''')
    # Keep manual non-development model choices available, but don't silently select one.
    html = replace(html, "const preferred=choices.find(x=>ram>=15&&dev&&/coder.*7b/i.test(x))||choices.find(x=>ram>=15&&!dev&&/^qwen3:8b$/i.test(x))||choices.find(x=>/^qwen2.5:1.5b/i.test(x));\n    if(preferred)el('model').value=preferred;", "const preferred=choices.find(x=>x==='mimo-v2.6:9b-q4_K_M');\n    if(preferred)el('model').value=preferred;else el('model').selectedIndex=-1;")
    html = replace(html, "el('run').disabled=!el('model').value;\n    state(!m.models?", "el('run').disabled=!el('model').value;el('model').onchange=()=>{el('run').disabled=!el('model').value};\n    state(!m.models?")
    html = replace(html, "for(const name of r.models||[])models.add(new Option(name,name));\n  box.refresh();", "for(const name of r.models||[])models.add(new Option(name,name));\n  if((r.models||[]).includes('mimo-v2.6:9b-q4_K_M'))models.value='mimo-v2.6:9b-q4_K_M';else models.selectedIndex=-1;\n  box.refresh();")
    html = replace(html, "for(const name of r.models||[])models.add(new Option(name,name));", "for(const name of r.models||[])if(!['Jeu vidéo','Logiciel','Site internet'].includes(p.kind)||name==='mimo-v2.6:9b-q4_K_M')models.add(new Option(name,name));")
    html = replace(html, "if(!model&&queued)model=running606?.p.job606.model||jobs611[0].model||'@auto';", "if(!model&&queued)model='mimo-v2.6:9b-q4_K_M';")
    # No invisible warm-up; explicit direct request bypasses canned navigation responses.
    html = replace(html, "  native604('advice608','warm',{prompt:''}).then(r=>{\n   if(panel.isConnected&&output.textContent===message&&!r.error&&r.model)output.textContent=message+' · '+r.model+' prêt'\n  })", "  // No inference or model warm-up until an explicit request.")
    html = replace(html, '<button id="ask608">Me conseiller</button>', '<button id="ask608">Interroger MiMo (local)</button>')
    html = replace(html, "request=p&&!p.job606?p.next.trim():field.value.trim()", "request=field.value.trim()||(p&&!p.job606?p.next.trim():'')")
    html = replace(html, "(p&&!p.job606&&request!==p.next.trim())||include&&context605", "(request!==(field.value.trim()||(p&&!p.job606?p.next.trim():'')))||include&&context605")
    html = replace(html, "  const quick=include?'':instant610(i,p,request);\n  if(quick){answer.textContent=quick+'\\n\\nGuide intégré · immédiat';return}", "  if(!request){answer.textContent='Écris une demande pour MiMo.';return}")
    html = replace(html, "native604('advice608',[14,15].includes(i)?'dev':'general',{prompt})", "native604('advice608','direct',{prompt})")
    # Avoid an old Qwen recommendation and an unqualified download estimate.
    a = html.index('   const speed=Number(el(\'speed\').value),tier=ram>=16?2:ram>=8?1:0;')
    b = html.index('\n  }', a)
    html = html[:a] + "   el('advice').textContent=(ram?ram+' Go de mémoire. ':'Mémoire inconnue. ')+'MiMo 2.6 9B Q4 est le moteur automatique. Le modèle doit être installé localement.';" + html[b:]
    html = html.replace('6.0.12', '6.0.13')
    cs = cs.replace('6.0.12', '6.0.13')
    h = sha(html.encode('utf-8'))
    cs = replace(cs, HTML_SHA, h)
    blank = replace(cs, OLD_ID, '0'*16, 2)
    component_id = sha((blank+'\n'+ENGINE_SHA).encode('utf-8'))[:16]
    cs = replace(cs, OLD_ID, component_id, 2)
    return cs.encode('utf-8'), html.encode('utf-8'), component_id

def prepare(inputs, output, *, expected_input_proof_sha256):
    if output.exists(): raise ValueError('Output already exists')
    if not isinstance(expected_input_proof_sha256, str) or not re.fullmatch(r'[0-9a-f]{64}', expected_input_proof_sha256):
        raise ValueError('Independent input proof SHA-256 required')
    proof_path = inputs/'input-proof.json'
    if proof_path.is_symlink() or not proof_path.is_file():
        raise ValueError('Input proof is not a regular file')
    # The caller must receive the pin independently of the input directory.
    # Check and parse the same bytes; never re-read a mutable manifest.
    proof_bytes = proof_path.read_bytes()
    if sha(proof_bytes) != expected_input_proof_sha256:
        raise ValueError('Independent input proof SHA-256 mismatch')
    proof = json.loads(proof_bytes)
    resources = inputs/'resources'
    if resources.is_symlink() or not resources.is_dir():
        raise ValueError('Resource inventory mismatch')
    entries = list(resources.iterdir())
    if len(entries)!=33 or any(p.is_symlink() or not p.is_file() for p in entries):
        raise ValueError('Resource inventory mismatch')
    # Publish only the same bytes whose hashes were checked. Never copy a
    # mutable directory tree again after verification.
    snapshot = {p.name: p.read_bytes() for p in entries}
    actual = {'via.'+name: sha(data) for name,data in snapshot.items()}
    if actual!=proof['resources'] or actual.get('via.MEL-Computer-Companion.ps1')!=ENGINE_SHA or proof['source_sha256']!=SOURCE_SHA:
        raise ValueError('Resource inventory mismatch')
    cs, html, build = transform((inputs/SOURCE).read_bytes(), snapshot['VIA-ONE.html'])
    output.mkdir(parents=True)
    (output/'resources').mkdir()
    for name,data in snapshot.items():
        (output/'resources'/name).write_bytes(data)
    (output/'resources'/'VIA-ONE.html').write_bytes(html)
    (output/'VIA.6013.mimo.review.cs').write_bytes(cs)
    manifest={'baseline_input_proof_sha256':expected_input_proof_sha256,'baseline_source_sha256':SOURCE_SHA,'source_sha256':sha(cs),'engine_sha256':ENGINE_SHA,'component_id':build,'resources':dict(actual, **{'via.VIA-ONE.html':sha(html)}),'host_compiled':False,'host_signed':False,'release_approved':False,'installed':False,'model':MODEL}
    (output/'input-proof.json').write_text(json.dumps(manifest,indent=2)+'\n')
    return manifest

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('inputs',type=Path);parser.add_argument('output',type=Path)
    parser.add_argument('--expected-input-proof-sha256', required=True, help='Independent SHA-256 of exact baseline input-proof.json bytes')
    args=parser.parse_args();print(json.dumps(prepare(args.inputs,args.output,expected_input_proof_sha256=args.expected_input_proof_sha256),indent=2))
