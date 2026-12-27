#!/usr/bin/env python3
"""Offline blind scoring for the GGUF runtime pair, not the NF4 benchmark."""
import argparse
import json
from pathlib import Path
import re
import sys
import mimo_local_benchmark as B

P=B.sibling('benchmark-mimo-ollama-pair.py')
R=P.R
V=P.V
require=P.require


def checked_packet(args):
    folder=Path(args.paired_dir).absolute()
    require(folder.resolve()==folder and folder.is_dir() and not (folder/'INCOMPLETE').exists(),
            'MIMO_GGUF_REVIEW_INCOMPLETE')
    packet=R.read_pinned(folder/'paired-answers.json',args.packet_sha256)
    pair,holdout,plan,consistency,_,base,_,adapted,_=P.inputs(args)
    fixed={'schema':'mel.mimo-gguf-paired-answers/v1','status':'MIMO_GGUF_PAIRED_ANSWERS_UNREVIEWED',
        'pair':pair,'source_revision':V.MIMO_REVISION,'expected_plan_sha256':consistency['expected_plan_sha256'],
        'snapshot_manifest_sha256':consistency['snapshot_manifest_sha256'],'adapter_sha256':consistency['adapter_sha256'],
        'dataset_sha256':plan['dataset_sha256'],'eval_dataset_sha256':plan['eval_dataset_sha256'],
        'holdout_sha256':args.holdout_sha256,'ollama_sha256':args.ollama_sha256,'ollama_version':args.ollama_version,
        'runner_sha256':V.digest(Path(P.__file__)),'ollama_wrapper_sha256':V.digest(Path(P.O.__file__)),
        'options':P.OPTIONS,'cases':len(holdout['cases']),'cloud_disabled_observed':True,
        'network_scope':'loopback-only-observed','raw_responses_persisted':True,
        'semantic_separation_verified':False,'independent_review_verified':False,'reviewer_independence_attested':False,
        'gpu_qualified':False,'activation_qualified':False,**{k:False for k in P.O.G.REQUIRED_FALSE}}
    require(isinstance(packet,dict) and set(packet)==set(fixed)|{'arms'} and
            all(R.encode(packet[k])==R.encode(v) for k,v in fixed.items()),'MIMO_GGUF_REVIEW_PACKET_PROVENANCE')
    arms=packet['arms']
    require(isinstance(arms,dict) and set(arms)=={'baseline','candidate'},'MIMO_GGUF_REVIEW_ARMS')
    for name,expected in (('baseline',base),('candidate',adapted)):
        arm=arms[name];path=folder/name
        tag=P.O.TAG_PREFIX+expected['gguf_sha256'][7:23]
        require(path.resolve()==path and path.is_dir() and not (path/'INCOMPLETE').exists() and
                isinstance(arm,dict) and set(arm)=={'rows','tag','manifest_sha256','prompt_layers','server_log_sha256','create_log_sha256'}
                and arm['tag']==tag and P.O.checked_manifest(path/'models',tag,expected)==arm['manifest_sha256']
                and P.prompt_layers(path,tag,expected)==arm['prompt_layers']
                and V.digest(V.regular(path/'model-bf16.gguf'))==expected['gguf_sha256']
                and V.digest(V.regular(path/'server.log'))==arm['server_log_sha256']
                and V.digest(V.regular(path/'create.log'))==arm['create_log_sha256'],
                'MIMO_GGUF_REVIEW_ARM_BYTES')
        rows=arm['rows']
        require(isinstance(rows,list) and len(rows)==len(holdout['cases']),'MIMO_GGUF_REVIEW_PAIRS')
        for r,c in zip(rows,holdout['cases']):
            require(isinstance(r,dict) and set(r)=={'id','group','answer','answer_sha256','prompt_tokens','generated_tokens','done_reason','token_limit_reached'}
                    and r['id']==c['id'] and r['group']==c['group']
                    and isinstance(r['answer'],str) and 0<len(r['answer'].strip())<=65536 and len(r['answer'])<=65536
                    and r['answer_sha256']==B.sha_bytes(r['answer'].encode())
                    and V.integer(r['prompt_tokens'],1,P.CONTEXT-B.MAX_NEW_TOKENS)
                    and V.integer(r['generated_tokens'],1,B.MAX_NEW_TOKENS) and r['done_reason'] in ('stop','length')
                    and r['token_limit_reached'] is (r['generated_tokens']==B.MAX_NEW_TOKENS),
                    'MIMO_GGUF_REVIEW_PAIR_INVALID')
    require(arms['baseline']['prompt_layers']==arms['candidate']['prompt_layers'] and
            [r['prompt_tokens'] for r in arms['baseline']['rows']]==[r['prompt_tokens'] for r in arms['candidate']['rows']],
            'MIMO_GGUF_REVIEW_NOT_COMPARABLE')
    return packet,holdout


def run(args):
    output=Path(args.output).absolute()
    protected=[Path(getattr(args,name)).resolve() for name in
               ('adapter_dir','paired_dir','base_model_path','baseline_folder','converted','merged','converter_checkout')]
    src=Path(args.base_model_path).resolve()
    if src.parent.name=='snapshots':protected.append(src.parent.parent)
    require(output.parent.resolve()==output.parent and output.parent.is_dir() and not output.exists()
            and not output.is_symlink() and all(not output.is_relative_to(p) for p in protected),
            'MIMO_GGUF_REVIEW_OUTPUT_REQUIRED')
    key_path=Path(args.key_file).resolve()
    require(all(not key_path.is_relative_to(p) for p in protected),'MIMO_GGUF_REVIEW_KEY_IN_CANDIDATE')
    packet,holdout=checked_packet(args)
    key=R.read_key(args.key_file)
    view=R.blind_rows(packet['arms']['baseline']['rows'],packet['arms']['candidate']['rows'],args.packet_sha256,holdout,key)
    others=(args.blind,args.blind_sha256,args.scorecard,args.scorecard_sha256)
    if args.mode=='prepare':
        require(not any(others),'MIMO_GGUF_REVIEW_UNEXPECTED_INPUT')
        result=view
        status='MIMO_GGUF_BLIND_PACKET_PREPARED_UNREVIEWED'
    else:
        require(args.mode=='summarize' and all(others),'MIMO_GGUF_REVIEW_SCORECARD_REQUIRED')
        result=summarize_checked(args,packet,holdout,view,key)
        status=result['status']
    digest=R.private_write(output,result)
    return {'status':status,'output_sha256':digest,'benchmark_verified':False,'activated':False}


def summarize_checked(args,packet,holdout,view,key):
    """Recompute a summary from a checked packet and independently pinned scorecard."""
    blind=R.read_pinned(args.blind,args.blind_sha256)
    review=R.read_pinned(args.scorecard,args.scorecard_sha256)
    counts=R.score_rows(view,args.packet_sha256,holdout,key,blind,args.blind_sha256,review)
    status='MIMO_GGUF_BLIND_SCORECARD_CONSISTENT_UNATTESTED'
    result={'schema':'mel.mimo-gguf-blind-review-summary/v1','status':status,
            'paired_sha256':args.packet_sha256,'blind_sha256':args.blind_sha256,'review_sha256':args.scorecard_sha256,
            **{k:packet[k] for k in ('holdout_sha256','expected_plan_sha256','adapter_sha256')},
            'baseline_gguf_sha256':packet['pair']['baseline_gguf_sha256'],
            'candidate_gguf_sha256':packet['pair']['candidate_gguf_sha256'],
            **counts,'reviewer_independence_attested':False,**{k:False for k in R.GATES}}
    return result


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode',choices=('prepare','summarize'))
    for name in ('base-model-path','merged','merge-evidence-sha256','adapter-dir','expected-plan',
            'expected-plan-sha256','snapshot-manifest','snapshot-manifest-sha256','converter-checkout',
            'converter-commit','converter-script-sha256','baseline-folder','baseline-evidence-sha256',
            'converted','conversion-evidence-sha256','ollama-executable','ollama-sha256','ollama-version',
            'holdout','holdout-sha256','train-dataset','eval-dataset','paired-dir','packet-sha256','key-file','output'):
        parser.add_argument('--'+name,required=True)
    for name in ('blind','blind-sha256','scorecard','scorecard-sha256'):parser.add_argument('--'+name)
    print(json.dumps(run(parser.parse_args())))


if __name__=='__main__':
    try:main()
    except (ValueError,OSError) as exc:
        code=str(exc);print(code if re.fullmatch(r'MIMO_[A-Z0-9_]{1,160}',code) else 'MIMO_GGUF_REVIEW_FAILED',file=sys.stderr);sys.exit(1)
