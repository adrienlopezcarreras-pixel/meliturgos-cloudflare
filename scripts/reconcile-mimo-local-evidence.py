#!/usr/bin/env python3
"""Offline reconciliation of pinned MiMo artifacts; never an admission receipt."""
import argparse
import importlib.util
import json
from pathlib import Path
import re
import sys
from types import SimpleNamespace


def sibling(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name+'.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


O = sibling('qualify-mimo-local-ollama')
R = sibling('review-mimo-local-benchmark')
J = sibling('review-mimo-gguf-pair')
V = O.V
require = O.require
GATES = sorted(set(O.G.REQUIRED_FALSE + R.GATES + ('reviewer_independence_attested',)))


# All optional inputs must be present together. A historical v1 packet is
# explicitly partial and cannot masquerade as the full v2 reconciliation.
GGUF_FIELDS = ('base_model_path','baseline_folder','baseline_evidence_sha256',
               'holdout_sha256','train_dataset','eval_dataset','paired_dir',
               'gguf_packet_sha256','gguf_key_file','gguf_blind','gguf_blind_sha256',
               'gguf_scorecard','gguf_scorecard_sha256','gguf_summary','gguf_summary_sha256')


def reconcile_gguf(args, result, protected):
    require(all(not Path(key).resolve().is_relative_to(p)
                for key in (args.key_file,args.gguf_key_file) for p in protected),
            'MIMO_RECONCILE_KEY_IN_CANDIDATE')
    require(args.holdout_sha256==R.B.HOLDOUT_SHA,'MIMO_RECONCILE_HOLDOUT_MISMATCH')
    gg=SimpleNamespace(**vars(args))
    for k in ('packet_sha256','key_file','blind','blind_sha256','scorecard','scorecard_sha256'):
        setattr(gg,k,getattr(args,'gguf_'+k))
    packet,holdout=J.checked_packet(gg)
    require(packet['pair']['candidate_gguf_sha256']==result['bindings']['gguf_sha256']
            and packet['pair']['baseline_evidence_sha256']==args.baseline_evidence_sha256
            and all(packet[k]==result['bindings'][k] for k in
                    ('expected_plan_sha256','snapshot_manifest_sha256','adapter_sha256',
                     'dataset_sha256','eval_dataset_sha256','holdout_sha256','ollama_sha256')),
            'MIMO_RECONCILE_GGUF_BINDINGS')
    key=R.read_key(gg.key_file)
    view=R.blind_rows(packet['arms']['baseline']['rows'],packet['arms']['candidate']['rows'],
                      gg.packet_sha256,holdout,key)
    summary=J.summarize_checked(gg,packet,holdout,view,key)
    supplied=R.read_pinned(args.gguf_summary,args.gguf_summary_sha256)
    require(R.encode(supplied)==R.encode(summary),'MIMO_RECONCILE_GGUF_SUMMARY')
    result['schema']='mel.mimo-candidate-reconciliation/v2'
    result['gguf_review_counts']=summary['total']
    result['bindings'].update({
        'baseline_evidence_sha256':args.baseline_evidence_sha256,
        'baseline_gguf_sha256':packet['pair']['baseline_gguf_sha256'],
        'gguf_paired_sha256':args.gguf_packet_sha256,
        'gguf_blind_sha256':args.gguf_blind_sha256,
        'gguf_scorecard_sha256':args.gguf_scorecard_sha256,
        'gguf_summary_sha256':args.gguf_summary_sha256,
        'baseline_pair_manifest_sha256':packet['arms']['baseline']['manifest_sha256'],
        'candidate_pair_manifest_sha256':packet['arms']['candidate']['manifest_sha256'],
    })


def reconcile(args):
    # All inputs are read only. The runtime binary is hashed, never invoked.
    root = Path(args.ollama_dir).absolute()
    require(root.resolve() == root and root.is_dir() and not (root/'INCOMPLETE').exists()
            and not (root/'INCOMPLETE').is_symlink(), 'MIMO_RECONCILE_RUNTIME_INCOMPLETE')
    output = Path(args.output).absolute()
    provided=[getattr(args,k,None) is not None for k in GGUF_FIELDS]
    require(not any(provided) or all(provided),'MIMO_RECONCILE_GGUF_INPUTS_REQUIRED')
    full=all(provided)
    protected=[Path(p).resolve() for p in (root,args.converted,args.merged,args.adapter_dir,args.converter_checkout)]
    if full:
        protected.extend(Path(p).resolve() for p in (args.base_model_path,args.baseline_folder,args.paired_dir))
        source=Path(args.base_model_path).resolve()
        if source.parent.name=='snapshots':protected.append(source.parent.parent)
    require(output.parent.resolve() == output.parent and output.parent.is_dir()
            and not output.exists() and not output.is_symlink()
            and all(not output.is_relative_to(p) for p in protected),
            'MIMO_RECONCILE_OUTPUT_REQUIRED')
    require(not Path(args.key_file).resolve().is_relative_to(Path(args.adapter_dir).resolve()),
            'MIMO_RECONCILE_KEY_IN_CANDIDATE')
    _, gguf, _ = O.checked_inputs(args)
    receipt = R.read_pinned(root/'ollama-evidence.json', args.ollama_evidence_sha256)
    tag = O.TAG_PREFIX + gguf['gguf_sha256'][7:23]
    expected = {
        'schema':'mel.mimo-ollama-smoke/v1',
        'status':'MIMO_OLLAMA_SMOKE_OBSERVED_UNATTESTED',
        'source_revision':V.MIMO_REVISION,
        'conversion_evidence_sha256':args.conversion_evidence_sha256,
        'gguf_sha256':gguf['gguf_sha256'],
        'isolated_tag':tag,
        'manifest_sha256':O.checked_manifest(root/'models',tag,gguf),
        'ollama_sha256':args.ollama_sha256,
        'ollama_version':args.ollama_version,
        'network_scope':'loopback-only-observed',
        'wrapper_sha256':V.digest(Path(O.__file__)),
        'server_log_sha256':V.digest(V.regular(root/'server.log')),
        'create_log_sha256':V.digest(V.regular(root/'create.log')),
    }
    require(set(receipt) == set(expected) | set(O.G.REQUIRED_FALSE) |
            {'smoke','daemon_cloud_disabled_observed'}
            and all(receipt.get(k) == v for k,v in expected.items())
            and all(receipt.get(k) is False for k in O.G.REQUIRED_FALSE)
            and receipt.get('daemon_cloud_disabled_observed') is True
            and V.digest(V.regular(root/'model-bf16.gguf')) == gguf['gguf_sha256'],
            'MIMO_RECONCILE_RUNTIME_RECEIPT')
    smoke = receipt['smoke']
    require(isinstance(smoke,dict) and set(smoke)=={'prompt_eval_count','eval_count','done_reason','exact_ok'}
            and V.integer(smoke['prompt_eval_count'],1,1024)
            and V.integer(smoke['eval_count'],1,32)
            and smoke['done_reason'] in ('stop','length') and type(smoke['exact_ok']) is bool,
            'MIMO_RECONCILE_SMOKE_CONTRACT')
    bindings = R.actual_bindings(args)
    packet = R.read_pinned(args.packet,args.packet_sha256)
    blind = R.read_pinned(args.blind,args.blind_sha256)
    scorecard = R.read_pinned(args.scorecard,args.scorecard_sha256)
    holdout = R.B.load_holdout(args.holdout,R.B.HOLDOUT_SHA)
    summary = R.summarize(packet,args.packet_sha256,holdout,R.read_key(args.key_file),bindings,
                          blind,args.blind_sha256,scorecard,args.scorecard_sha256)
    supplied = R.read_pinned(args.summary,args.summary_sha256)
    # Canonical comparison distinguishes booleans from integers; never accept
    # a forged PASS summary even if its digest is supplied by the caller.
    require(R.encode(supplied)==R.encode(summary),'MIMO_RECONCILE_REVIEW_SUMMARY')
    result = {
        'schema':'mel.mimo-candidate-reconciliation/v1',
        'status':'MIMO_CANDIDATE_CONSISTENT_UNATTESTED',
        'source_revision':V.MIMO_REVISION,
        'bindings':{**{k:bindings[k] for k in R.DIGESTS},
                    'merge_evidence_sha256':args.merge_evidence_sha256,
                    'conversion_evidence_sha256':args.conversion_evidence_sha256,
                    'gguf_sha256':gguf['gguf_sha256'],
                    'ollama_evidence_sha256':args.ollama_evidence_sha256,
                    'ollama_sha256':args.ollama_sha256,
                    'manifest_sha256':expected['manifest_sha256'],
                    'holdout_sha256':R.B.HOLDOUT_SHA,
                    'paired_sha256':args.packet_sha256,
                    'blind_sha256':args.blind_sha256,
                    'scorecard_sha256':args.scorecard_sha256,
                    'summary_sha256':args.summary_sha256},
        'nf4_review_counts':summary['total'],
        'gguf_smoke_exact_ok':smoke['exact_ok'],
        **{k:False for k in GATES},
    }
    if full:reconcile_gguf(args,result,protected)
    return R.private_write(output,result)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ('converted','conversion-evidence-sha256','merged','merge-evidence-sha256','adapter-dir',
                 'expected-plan','expected-plan-sha256','snapshot-manifest','snapshot-manifest-sha256',
                 'converter-checkout','converter-commit','converter-script-sha256','ollama-executable',
                 'ollama-sha256','ollama-version','ollama-dir','ollama-evidence-sha256','packet',
                 'packet-sha256','holdout','key-file','blind','blind-sha256','scorecard','scorecard-sha256',
                 'summary','summary-sha256','output'):
        parser.add_argument('--'+name,required=True)
    for name in GGUF_FIELDS:parser.add_argument('--'+name.replace('_','-'))
    print(json.dumps({'status':'MIMO_CANDIDATE_CONSISTENT_UNATTESTED',
                      'output_sha256':reconcile(parser.parse_args()),'activated':False}))


if __name__=='__main__':
    try:
        main()
    except (ValueError,OSError) as exc:
        code=str(exc)
        print(code if re.fullmatch(r'MIMO_[A-Z0-9_]{1,160}',code) else 'MIMO_RECONCILE_FAILED',file=sys.stderr)
        sys.exit(1)
