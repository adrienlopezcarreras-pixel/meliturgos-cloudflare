#!/usr/bin/env python3
"""Collect paired GGUF answers in disposable local Ollama instances.

No scoring, independent attestation, registry admission or activation.
The two arms use identical inputs and parameters, not the NF4 packet schema.
"""
import argparse
import http.client
import importlib.util
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
from types import SimpleNamespace
import mimo_local_benchmark as B

spec=importlib.util.spec_from_file_location('mimo_baseline',Path(__file__).with_name('convert-mimo-baseline-gguf.py'))
P=importlib.util.module_from_spec(spec);spec.loader.exec_module(P)
O=P.O
V=O.V
R=B.sibling('review-mimo-local-benchmark.py')
require=O.require
CONSENT='ISOLATED_LOOPBACK_ONLY_OLLAMA_PAIRED_BENCHMARK'
CONTEXT=8192
TOTAL_SECONDS=4*60*60
OPTIONS={'num_predict':B.MAX_NEW_TOKENS,'num_ctx':CONTEXT,'temperature':0,'seed':42,'num_gpu':0,'num_thread':2}


def inputs(args):
    pair=P.verify_pair(args)
    holdout,plan,consistency,_,_=B.checked_inputs(SimpleNamespace(
        adapter_dir=args.adapter_dir,mimo_expected_plan=args.expected_plan,
        mimo_expected_plan_sha256=args.expected_plan_sha256,mimo_holdout=args.holdout,
        mimo_holdout_sha256=args.holdout_sha256,mimo_train_dataset=args.train_dataset,
        mimo_eval_dataset=args.eval_dataset,mimo_snapshot_manifest=args.snapshot_manifest,
        mimo_snapshot_manifest_sha256=args.snapshot_manifest_sha256,base_model_path=args.base_model_path))
    require(all(len((holdout['system']+c['prompt']).encode('utf-8'))<=CONTEXT-B.MAX_NEW_TOKENS-1024
                for c in holdout['cases']),'MIMO_GGUF_BENCHMARK_INPUT_BUDGET')
    _,_,_,_,text=P.source_inputs(args)
    baseline=V.regular(Path(args.baseline_folder).resolve()/'model-bf16.gguf')
    base=O.G.inspect_gguf(baseline,text['num_hidden_layers'],text['vocab_size'])
    candidate,adapted,exe=O.checked_inputs(args)
    require(base['gguf_sha256']==pair['baseline_gguf_sha256'] and
            adapted['gguf_sha256']==pair['candidate_gguf_sha256'],'MIMO_GGUF_BENCHMARK_PAIR_CHANGED')
    return pair,holdout,plan,consistency,baseline,base,candidate,adapted,exe


def collect(port,tag,holdout,deadline):
    rows=[]
    for case in holdout['cases']:
        require(time.monotonic()<deadline,'MIMO_GGUF_BENCHMARK_TIMEOUT')
        O.require_cloud_disabled(port)
        # Expected answers and scoring are never included in the request.
        result=O.request(port,'POST','/api/generate',{'model':tag,'system':holdout['system'],
            'prompt':case['prompt'],'stream':False,'keep_alive':0,'options':OPTIONS},
            timeout=min(900,max(1,deadline-time.monotonic())))
        require(result.get('model')==tag and result.get('done') is True and result.get('done_reason') in ('stop','length')
                and V.integer(result.get('prompt_eval_count'),1,CONTEXT-B.MAX_NEW_TOKENS)
                and V.integer(result.get('eval_count'),1,B.MAX_NEW_TOKENS)
                and isinstance(result.get('response'),str) and 0<len(result['response'].strip())<=65536
                and len(result['response'])<=65536 and not result.get('error'),'MIMO_GGUF_BENCHMARK_RESPONSE')
        answer=result['response']
        rows.append({'id':case['id'],'group':case['group'],'answer':answer,
            'answer_sha256':B.sha_bytes(answer.encode()),'prompt_tokens':result['prompt_eval_count'],
            'generated_tokens':result['eval_count'],'done_reason':result['done_reason'],
            'token_limit_reached':result['eval_count']==B.MAX_NEW_TOKENS})
        O.require_cloud_disabled(port)
    return rows


def prompt_layers(folder,tag,expected):
    # The model blob differs, but imported prompt/template/params/system and
    # other non-model layers must be byte-identical for a comparable pair.
    manifest_sha=O.checked_manifest(folder/'models',tag,expected)
    paths=[p for p in (folder/'models'/'manifests').rglob('*') if p.is_file()]
    manifest,digest=V.json_file(paths[0])
    require(digest==manifest_sha,'MIMO_GGUF_BENCHMARK_MANIFEST_CHANGED')
    return [r for r in manifest['layers'] if r['mediaType']!='application/vnd.ollama.image.model']


def run(args):
    output=Path(args.output).absolute()
    protected=[Path(x).resolve() for x in (args.base_model_path,args.baseline_folder,args.converted,args.merged,
                                            args.adapter_dir,args.converter_checkout)]
    source=Path(args.base_model_path).resolve()
    if source.parent.name=='snapshots':protected.append(source.parent.parent)
    require(output.parent.resolve()==output.parent and output.parent.is_dir() and not output.exists() and
            not output.is_symlink() and all(not output.is_relative_to(p) for p in protected),
            'MIMO_GGUF_BENCHMARK_OUTPUT_REQUIRED')
    require(args.preflight_only or args.consent==CONSENT,'MIMO_GGUF_BENCHMARK_CONSENT_REQUIRED')
    verified=inputs(args)
    pair,holdout,plan,consistency,baseline,base,candidate,adapted,exe=verified
    if args.preflight_only:return {'status':'MIMO_GGUF_BENCHMARK_INPUTS_VALIDATED_UNRUN','activated':False}
    O.isolated_network()
    require(shutil.disk_usage(output.parent).free>=2*(base['gguf_size']+adapted['gguf_size'])+1024**3,
            'MIMO_GGUF_BENCHMARK_DISK_REQUIRED')
    output.mkdir(mode=0o700)
    marker=output/'INCOMPLETE';marker.write_text('Incomplete paired runtime benchmark.\n')
    deadline=time.monotonic()+TOTAL_SECONDS
    arms={}
    for name,file,expected in (('baseline',baseline,base),('candidate',candidate,adapted)):
        arm=output/name
        require(V.digest(exe)==args.ollama_sha256 and time.monotonic()<deadline,'MIMO_GGUF_BENCHMARK_RUNTIME_CHANGED_OR_TIMEOUT')
        rows,tag,manifest=O.observe_isolated_model(arm,file,expected,exe,args.ollama_version,
            lambda port,tag:collect(port,tag,holdout,deadline))
        layers=prompt_layers(arm,tag,expected)
        arms[name]={'rows':rows,'tag':tag,'manifest_sha256':manifest,'prompt_layers':layers,
            'server_log_sha256':V.digest(arm/'server.log'),'create_log_sha256':V.digest(arm/'create.log')}
    require(time.monotonic()<=deadline and len(arms['baseline']['rows'])==len(holdout['cases'])==len(arms['candidate']['rows'])
            and arms['baseline']['prompt_layers']==arms['candidate']['prompt_layers']
            and [r['prompt_tokens'] for r in arms['baseline']['rows']]==[r['prompt_tokens'] for r in arms['candidate']['rows']],
            'MIMO_GGUF_BENCHMARK_PAIR_NOT_COMPARABLE')
    require(inputs(args)==verified,'MIMO_GGUF_BENCHMARK_INPUTS_CHANGED')
    for name,expected in (('baseline',base),('candidate',adapted)):
        arm=output/name
        require(O.checked_manifest(arm/'models',arms[name]['tag'],expected)==arms[name]['manifest_sha256']
            and V.digest(arm/'model-bf16.gguf')==expected['gguf_sha256']
            and V.digest(arm/'server.log')==arms[name]['server_log_sha256']
            and V.digest(arm/'create.log')==arms[name]['create_log_sha256'],'MIMO_GGUF_BENCHMARK_ARM_CHANGED')
    packet={'schema':'mel.mimo-gguf-paired-answers/v1','status':'MIMO_GGUF_PAIRED_ANSWERS_UNREVIEWED',
        'pair':pair,'source_revision':V.MIMO_REVISION,'expected_plan_sha256':consistency['expected_plan_sha256'],
        'snapshot_manifest_sha256':consistency['snapshot_manifest_sha256'],'adapter_sha256':consistency['adapter_sha256'],
        'dataset_sha256':plan['dataset_sha256'],'eval_dataset_sha256':plan['eval_dataset_sha256'],
        'holdout_sha256':args.holdout_sha256,'ollama_sha256':args.ollama_sha256,'ollama_version':args.ollama_version,
        'runner_sha256':V.digest(Path(__file__)),'ollama_wrapper_sha256':V.digest(Path(O.__file__)),
        'options':OPTIONS,'cases':len(holdout['cases']),'arms':arms,
        'cloud_disabled_observed':True,'network_scope':'loopback-only-observed',
        'raw_responses_persisted':True,'semantic_separation_verified':False,
        'independent_review_verified':False,'reviewer_independence_attested':False,
        'gpu_qualified':False,'activation_qualified':False,**{k:False for k in O.G.REQUIRED_FALSE}}
    digest=R.private_write(output/'paired-answers.json',packet)
    for name in arms:(output/name/'INCOMPLETE').unlink()
    marker.unlink()
    return {'status':packet['status'],'output_sha256':digest,'cases':packet['cases'],'activated':False}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ('base-model-path','merged','merge-evidence-sha256','adapter-dir','expected-plan',
            'expected-plan-sha256','snapshot-manifest','snapshot-manifest-sha256','converter-checkout',
            'converter-commit','converter-script-sha256','baseline-folder','baseline-evidence-sha256',
            'converted','conversion-evidence-sha256','ollama-executable','ollama-sha256','ollama-version',
            'holdout','holdout-sha256','train-dataset','eval-dataset','output'):
        parser.add_argument('--'+name,required=True)
    parser.add_argument('--consent');parser.add_argument('--preflight-only',action='store_true')
    print(json.dumps(run(parser.parse_args())))


if __name__=='__main__':
    try:main()
    except (ValueError,OSError,subprocess.TimeoutExpired,http.client.HTTPException) as exc:
        code=str(exc);print(code if re.fullmatch(r'MIMO_[A-Z0-9_]{1,160}',code) else 'MIMO_GGUF_BENCHMARK_FAILED',file=sys.stderr);sys.exit(1)
