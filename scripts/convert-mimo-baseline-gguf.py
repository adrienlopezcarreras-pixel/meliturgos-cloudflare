#!/usr/bin/env python3
"""Materialize the pinned unadapted BF16 comparison model, never activate it.

The candidate and baseline must use the exact same source inventory and
reviewed converter. A pair preflight validates bytes, not benchmark quality.
Run conversion only in an externally isolated, network-denied environment.
"""
import argparse
import importlib.util
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys

spec=importlib.util.spec_from_file_location('mimo_ollama',Path(__file__).with_name('qualify-mimo-local-ollama.py'))
O=importlib.util.module_from_spec(spec);spec.loader.exec_module(O)
G=O.G
V=O.V
T=G.T
require=G.require
CONSENT='ISOLATED_NETWORK_DENIED_CPU_BASELINE_GGUF'


def source_inputs(args):
    # Check the merged sibling even though the converter will receive only
    # original source bytes. This couples the control to the same experiment.
    _, merge, adapter, text=G.checked_model(args)
    source=Path(args.base_model_path).absolute()
    manifest=T.load_mimo_snapshot_manifest(args.snapshot_manifest,args.snapshot_manifest_sha256)
    observed=T.verify_mimo_snapshot(source,manifest)
    require(source.resolve()==source and observed['snapshot_verified_files']==len(manifest)
            and observed['snapshot_verified_bytes']==sum(x[0] for x in manifest.values()),
            'MIMO_BASELINE_SOURCE_SCOPE')
    cfg,cfg_digest=V.json_file((source/'config.json').resolve())
    require(cfg_digest==manifest['config.json'][1] and cfg.get('model_type')=='qwen3_5' and cfg.get('text_config')==text
            and not cfg.get('quantization_config') and not text.get('quantization_config'),
            'MIMO_BASELINE_SOURCE_CONFIG')
    return source,manifest,merge,adapter,text


def protected_output(args,source):
    out=Path(args.output).absolute()
    protected=[source,Path(args.merged).resolve(),Path(args.adapter_dir).resolve(),Path(args.converter_checkout).resolve()]
    if source.parent.name=='snapshots':protected.append(source.parent.parent)
    require(out.parent.is_dir() and out.parent.resolve()==out.parent and not out.exists() and not out.is_symlink()
            and all(not out.is_relative_to(p) for p in protected),'MIMO_BASELINE_OUTPUT_REQUIRED')
    return out


def expected_fields(args,adapter):
    return {'schema':'mel.mimo-baseline-gguf/v1','status':'MIMO_BASELINE_GGUF_UNQUALIFIED',
            'source_model':V.MIMO_MODEL,'source_revision':V.MIMO_REVISION,
            'snapshot_manifest_sha256':args.snapshot_manifest_sha256,
            'expected_plan_sha256':adapter['expected_plan_sha256'],
            'merge_evidence_sha256':args.merge_evidence_sha256,
            'candidate_adapter_sha256':adapter['adapter_sha256'],
            'converter_commit':args.converter_commit,
            'converter_script_sha256':args.converter_script_sha256,
            'converter_wrapper_sha256':V.digest(Path(__file__)),
            'text_only':True,'adapter_applied':False,
            **{k:False for k in G.REQUIRED_FALSE}}


def convert(args):
    source,manifest,merge,adapter,text=source_inputs(args)
    output=protected_output(args,source)
    require(args.preflight_only or args.consent==CONSENT,'MIMO_BASELINE_CONSENT_REQUIRED')
    root,script,env=G.checked_converter(args)
    if args.preflight_only:return {'status':'MIMO_BASELINE_INPUTS_VALIDATED_UNRUN','activated':False}
    require(shutil.disk_usage(output.parent).free>=2*sum(x[0] for x in manifest.values())+1024**3,
            'MIMO_BASELINE_DISK_REQUIRED')
    output.mkdir(mode=0o700)
    marker=output/'INCOMPLETE';marker.write_text('Incomplete baseline conversion.\n')
    # Copy, do not hardlink or pass an owner/cache path to the executable.
    stage=output/'staged'/V.MIMO_REVISION;stage.mkdir(parents=True,mode=0o700)
    for name in sorted(manifest):
        target=stage/name;target.parent.mkdir(parents=True,exist_ok=True)
        shutil.copyfile(source/name,target)
    T.verify_mimo_snapshot(stage,manifest)
    target=output/'model-bf16.gguf'
    with (output/'conversion.log').open('xb') as log:
        proc=subprocess.run([sys.executable,'-B',str(script),str(stage),'--outfile',str(target),'--outtype','bf16'],
                            cwd=root,env=env,stdout=log,stderr=subprocess.STDOUT,timeout=7200)
    require(proc.returncode==0 and target.is_file() and not target.is_symlink(),'MIMO_BASELINE_CONVERSION_FAILED')
    result=G.inspect_gguf(target,text['num_hidden_layers'],text['vocab_size'])
    T.verify_mimo_snapshot(stage,manifest)
    require(source_inputs(args)==(source,manifest,merge,adapter,text),'MIMO_BASELINE_INPUT_CHANGED')
    G.checked_converter(args)
    # Delete only the private staging subtree after successful revalidation.
    shutil.rmtree(output/'staged')
    result.update(expected_fields(args,adapter),conversion_log_sha256=V.digest(output/'conversion.log'),
                  python_version=sys.version.split()[0])
    with (output/'baseline-evidence.json').open('x',encoding='utf-8') as f:
        json.dump(result,f,indent=2,sort_keys=True);f.write('\n')
    marker.unlink()
    return {'status':result['status'],'gguf_sha256':result['gguf_sha256'],
            'evidence_sha256':V.digest(output/'baseline-evidence.json'),'activated':False}


def verify_pair(args):
    source,manifest,merge,adapter,text=source_inputs(args)
    folder=Path(args.baseline_folder).absolute()
    require(folder.resolve()==folder and folder.is_dir() and not (folder/'INCOMPLETE').exists()
            and not (folder/'INCOMPLETE').is_symlink(),'MIMO_BASELINE_INCOMPLETE')
    receipt,digest=V.json_file(folder/'baseline-evidence.json')
    require(V.sha(args.baseline_evidence_sha256) and digest==args.baseline_evidence_sha256,
            'MIMO_BASELINE_RECEIPT_DIGEST')
    actual=G.inspect_gguf(folder/'model-bf16.gguf',text['num_hidden_layers'],text['vocab_size'])
    version=receipt.get('python_version')
    require(isinstance(version,str) and re.fullmatch(r'\d+\.\d+\.\d+(?:[a-zA-Z0-9.+-]{1,24})?',version),
            'MIMO_BASELINE_PYTHON_VERSION')
    expected={**actual,**expected_fields(args,adapter),
              'conversion_log_sha256':V.digest(V.regular(folder/'conversion.log')),
              'python_version':version}
    # Exact canonical comparison (bool/int separation and no unexpected keys).
    require(json.dumps(receipt,sort_keys=True)==json.dumps(expected,sort_keys=True),
            'MIMO_BASELINE_RECEIPT_INVALID')
    _,candidate,_=O.checked_inputs(args)
    candidate_receipt,candidate_digest=V.json_file(Path(args.converted)/'conversion-evidence.json')
    require(candidate_digest==args.conversion_evidence_sha256 and candidate_receipt.get('python_version')==version,
            'MIMO_BASELINE_PAIR_PYTHON_VERSION')
    require(candidate['gguf_sha256']!=actual['gguf_sha256']
            and all(candidate[k]==actual[k] for k in ('architecture','version','tensor_count','block_count','vocab_size','tensor_types')),
            'MIMO_BASELINE_PAIR_INCOMPATIBLE')
    return {'status':'MIMO_GGUF_PAIR_CONSISTENT_UNBENCHMARKED',
            'baseline_evidence_sha256':digest,'baseline_gguf_sha256':actual['gguf_sha256'],
            'candidate_gguf_sha256':candidate['gguf_sha256'],
            'conversion_evidence_sha256':args.conversion_evidence_sha256,
            **{k:False for k in G.REQUIRED_FALSE}}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode',choices=('convert','verify-pair'))
    for name in ('base-model-path','merged','merge-evidence-sha256','adapter-dir','expected-plan',
            'expected-plan-sha256','snapshot-manifest','snapshot-manifest-sha256','converter-checkout',
            'converter-commit','converter-script-sha256'):
        parser.add_argument('--'+name,required=True)
    for name in ('output','consent','baseline-folder','baseline-evidence-sha256','converted',
            'conversion-evidence-sha256','ollama-executable','ollama-sha256','ollama-version'):
        parser.add_argument('--'+name)
    parser.add_argument('--preflight-only',action='store_true')
    args=parser.parse_args()
    pair=(args.baseline_folder,args.baseline_evidence_sha256,args.converted,args.conversion_evidence_sha256,
          args.ollama_executable,args.ollama_sha256,args.ollama_version)
    if args.mode=='convert':
        require(args.output and not any(pair),'MIMO_BASELINE_CONVERSION_ARGUMENTS')
        result=convert(args)
    else:
        require(all(pair) and not any((args.output,args.consent,args.preflight_only)),'MIMO_BASELINE_PAIR_ARGUMENTS')
        result=verify_pair(args)
    print(json.dumps(result))


if __name__=='__main__':
    try:main()
    except (ValueError,OSError,subprocess.TimeoutExpired) as exc:
        code=str(exc);print(code if re.fullmatch(r'MIMO_[A-Z0-9_]{1,160}',code) else 'MIMO_BASELINE_FAILED',file=sys.stderr);sys.exit(1)
