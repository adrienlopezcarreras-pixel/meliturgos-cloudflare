#!/usr/bin/env python3
"""Import and smoke-test a pinned GGUF in a disposable, loopback-only Ollama.

Linux isolated namespace only; never use the owner's Ollama server or a cloud
model. A local smoke receipt is not independent physical/benchmark evidence.
"""
import argparse
import http.client
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import subprocess
import sys
import time

spec=importlib.util.spec_from_file_location('mimo_gguf',Path(__file__).with_name('convert-mimo-local-gguf.py'))
G=importlib.util.module_from_spec(spec)
spec.loader.exec_module(G)
V=G.V
require=G.require
CONSENT='ISOLATED_LOOPBACK_ONLY_OLLAMA_SMOKE'
PROMPT='Réponds uniquement par le mot OK.'
TAG_PREFIX='mimo-local-qualification:'
MAX_BODY=1024**2


def checked_inputs(args):
    model,merge,adapter,config=G.checked_model(args)
    G.checked_converter(args)
    folder=Path(args.converted).resolve()
    require(folder.is_dir() and not Path(args.converted).is_symlink() and not (folder/'INCOMPLETE').exists(),
            'MIMO_OLLAMA_CONVERSION_INCOMPLETE')
    receipt,digest=V.json_file(folder/'conversion-evidence.json')
    require(digest==args.conversion_evidence_sha256 and V.sha(digest)
            and receipt.get('schema')=='mel.mimo-gguf-conversion/v1'
            and receipt.get('status')=='MIMO_GGUF_CONVERTED_UNQUALIFIED'
            and receipt.get('source_revision')==V.MIMO_REVISION
            and receipt.get('merge_evidence_sha256')==args.merge_evidence_sha256
            and receipt.get('expected_plan_sha256')==adapter['expected_plan_sha256']
            and receipt.get('adapter_sha256')==adapter['adapter_sha256']
            and receipt.get('converter_commit')==args.converter_commit
            and receipt.get('converter_script_sha256')==args.converter_script_sha256
            and receipt.get('converter_wrapper_sha256')==V.digest(Path(__file__).with_name('convert-mimo-local-gguf.py'))
            and receipt.get('text_only') is True and all(receipt.get(k) is False for k in G.REQUIRED_FALSE),
            'MIMO_OLLAMA_CONVERSION_RECEIPT_INVALID')
    source=V.regular(folder/'model-bf16.gguf')
    actual=G.inspect_gguf(source,config['num_hidden_layers'],config['vocab_size'])
    require(all(receipt.get(k)==v for k,v in actual.items())
            and receipt.get('conversion_log_sha256')==V.digest(V.regular(folder/'conversion.log')),
            'MIMO_OLLAMA_CONVERSION_BYTES_CHANGED')
    exe=Path(args.ollama_executable)
    require(exe.is_absolute() and exe.resolve()==exe and exe.is_file() and os.access(exe,os.X_OK)
            and V.sha(args.ollama_sha256) and V.digest(exe)==args.ollama_sha256,
            'MIMO_OLLAMA_EXECUTABLE_PIN_REQUIRED')
    require(re.fullmatch(r'\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]{1,40})?',args.ollama_version) is not None,
            'MIMO_OLLAMA_VERSION_PIN_REQUIRED')
    return source,actual,exe


def isolated_network():
    # Refuse the normal owner network or a container with any non-loopback
    # interface. The outer sandbox still must deny namespace changes and access
    # to host services/credentials. This check is not an isolation attestation.
    require(sys.platform=='linux' and not os.geteuid()==0,'MIMO_OLLAMA_ISOLATED_LINUX_REQUIRED')
    require(set(os.listdir('/sys/class/net'))=={'lo'},'MIMO_OLLAMA_LOOPBACK_ONLY_REQUIRED')


def check_resources(output,size):
    require(shutil.disk_usage(output.parent).free>=2*size+1024**3,'MIMO_OLLAMA_DISK_REQUIRED')
    mem=Path('/proc/meminfo').read_text()
    row=re.search(r'^MemAvailable:\s+(\d+) kB$',mem,re.M)
    require(row is not None and int(row[1])*1024>=size+4*1024**3,'MIMO_OLLAMA_RAM_REQUIRED')
    # cgroup v2 may enforce a smaller memory budget than host MemAvailable.
    limit=Path('/sys/fs/cgroup/memory.max');used=Path('/sys/fs/cgroup/memory.current')
    if limit.is_file() and used.is_file():
        value=limit.read_text().strip()
        require(value=='max' or int(value)-int(used.read_text())>=size+4*1024**3,'MIMO_OLLAMA_RAM_REQUIRED')


def request(port,method,path,body=None,timeout=10):
    require(path in ('/api/version','/api/status','/api/tags','/api/generate','/api/ps'),'MIMO_OLLAMA_ROUTE_SCOPE')
    conn=http.client.HTTPConnection('127.0.0.1',port,timeout=timeout)
    try:
        raw=json.dumps(body).encode() if body is not None else None
        conn.request(method,path,body=raw,headers={'Content-Type':'application/json'} if raw else {})
        res=conn.getresponse()
        require(res.status==200,'MIMO_OLLAMA_HTTP_FAILURE')
        data=res.read(MAX_BODY+1)
        require(len(data)<=MAX_BODY,'MIMO_OLLAMA_RESPONSE_LIMIT')
        return V.decode(data)
    finally:
        conn.close()


def require_cloud_disabled(port):
    # The canonical strict-local contract requires the daemon's own explicit
    # boolean, not an assumption from OLLAMA_NO_CLOUD or localhost binding.
    status=request(port,'GET','/api/status')
    require(isinstance(status.get('cloud'),dict) and status['cloud'].get('disabled') is True,
            'MIMO_OLLAMA_CLOUD_DISABLED_UNCONFIRMED')


def private_env(output,port):
    env=G.tool_environment()
    env.update(HOME=str(output/'home'),XDG_CONFIG_HOME=str(output/'home'),XDG_CACHE_HOME=str(output/'home'),
        OLLAMA_HOST=f'127.0.0.1:{port}',OLLAMA_MODELS=str(output/'models'),OLLAMA_NO_CLOUD='1',
        OLLAMA_NUM_PARALLEL='1',OLLAMA_MAX_LOADED_MODELS='1',OLLAMA_KEEP_ALIVE='0',
        CUDA_VISIBLE_DEVICES='-1',ROCR_VISIBLE_DEVICES='-1',HIP_VISIBLE_DEVICES='-1',
        GGML_VK_VISIBLE_DEVICES='-1',NO_PROXY='127.0.0.1,localhost')
    return env


def checked_manifest(store,tag,expected):
    # No pull or quantization is authorized: the exact GGUF must occur as the
    # sole model layer, with the on-disk blob independently hashed.
    manifests=store/'manifests'
    require(manifests.is_dir() and not manifests.is_symlink(),'MIMO_OLLAMA_MANIFEST_REQUIRED')
    files=[]
    for p in manifests.rglob('*'):
        require(not p.is_symlink(),'MIMO_OLLAMA_STORE_SCOPE')
        if p.is_file(): files.append(p)
    require(len(files)==1 and files[0].name==tag.split(':')[1] and files[0].parent.name==TAG_PREFIX[:-1],
            'MIMO_OLLAMA_MANIFEST_SCOPE')
    manifest,sha=V.json_file(files[0])
    require(manifest.get('schemaVersion')==2 and isinstance(manifest.get('layers'),list),'MIMO_OLLAMA_MANIFEST_INVALID')
    allowed={'application/vnd.ollama.image.model','application/vnd.ollama.image.template',
        'application/vnd.ollama.image.params','application/vnd.ollama.image.license',
        'application/vnd.ollama.image.system','application/vnd.ollama.image.messages'}
    rows=manifest['layers']
    require(1<=len(rows)<=64 and all(isinstance(x,dict) and x.get('mediaType') in allowed for x in rows),
            'MIMO_OLLAMA_LAYER_SCOPE')
    layers=[x for x in rows if x['mediaType']=='application/vnd.ollama.image.model']
    require(len(layers)==1 and layers[0].get('digest')==expected['gguf_sha256'] and layers[0].get('size')==expected['gguf_size'],
            'MIMO_OLLAMA_MODEL_LAYER_MISMATCH')
    config=manifest.get('config')
    require(isinstance(config,dict) and config.get('mediaType')=='application/vnd.docker.container.image.v1+json',
            'MIMO_OLLAMA_CONFIG_REQUIRED')
    for layer in [config,*rows]:
        is_model=layer is layers[0]
        require(V.sha(layer.get('digest')) and V.integer(layer.get('size'),1,
                expected['gguf_size'] if is_model else MAX_BODY),'MIMO_OLLAMA_LAYER_DESCRIPTOR')
        blob=store/'blobs'/layer['digest'].replace(':','-')
        require(blob.resolve()==blob and V.regular(blob).stat().st_size==layer['size']
                and V.digest(blob)==layer['digest'],'MIMO_OLLAMA_MODEL_BLOB_MISMATCH' if is_model else 'MIMO_OLLAMA_LAYER_BLOB_MISMATCH')
    return sha


def valid_generation(result,tag):
    require(result.get('model')==tag and result.get('done') is True and result.get('done_reason') in ('stop','length')
            and V.integer(result.get('prompt_eval_count'),1,1024) and V.integer(result.get('eval_count'),1,32)
            and isinstance(result.get('response'),str) and 0<len(result['response'].strip())<=4096
            and not result.get('error'),'MIMO_OLLAMA_GENERATION_INVALID')
    return {'prompt_eval_count':result['prompt_eval_count'],'eval_count':result['eval_count'],
        'done_reason':result['done_reason'],'exact_ok':result['response'].strip()=='OK'}


def stop_group(proc):
    try:
        os.killpg(proc.pid,signal.SIGTERM)
    except ProcessLookupError:
        pass
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        os.killpg(proc.pid,signal.SIGKILL)
        proc.wait(timeout=10)
    # A runner may outlive its parent; close the private process group too.
    try:
        os.killpg(proc.pid,signal.SIGKILL)
    except ProcessLookupError:
        pass


def observe_isolated_model(output,source,expected,exe,version_pin,observe):
    # Shared private runtime lifecycle for smoke and paired benchmark. Keep
    # INCOMPLETE until the caller has revalidated its independent inputs.
    require(output.parent.is_dir() and output.parent.resolve()==output.parent and
            not output.exists() and not output.is_symlink(),'MIMO_OLLAMA_OUTPUT_REQUIRED')
    isolated_network()
    check_resources(output,expected['gguf_size'])
    output.mkdir(mode=0o700)
    marker=output/'INCOMPLETE';marker.write_text('Incomplete isolated runtime candidate.\n')
    for name in ('home','models'):(output/name).mkdir(mode=0o700)
    local=output/'model-bf16.gguf'
    shutil.copyfile(source,local)
    require(V.digest(local)==expected['gguf_sha256'],'MIMO_OLLAMA_STAGED_BYTES_CHANGED')
    modelfile=output/'Modelfile';modelfile.write_text('FROM ./model-bf16.gguf\n')
    tag=TAG_PREFIX+expected['gguf_sha256'][7:23]
    with socket.socket() as reserve:
        reserve.bind(('127.0.0.1',0));port=reserve.getsockname()[1]
    require(port!=11434,'MIMO_OLLAMA_PORT_SCOPE')
    env=private_env(output,port)
    with (output/'server.log').open('xb') as log:
        proc=subprocess.Popen([str(exe),'serve'],cwd=output,env=env,stdout=log,stderr=subprocess.STDOUT,start_new_session=True)
        try:
            deadline=time.monotonic()+60
            while True:
                require(proc.poll() is None and time.monotonic()<deadline,'MIMO_OLLAMA_SERVER_NOT_READY')
                try:
                    version=request(port,'GET','/api/version')
                    break
                except (OSError,http.client.HTTPException):time.sleep(.25)
            require(version.get('version')==version_pin and proc.poll() is None,'MIMO_OLLAMA_VERSION_MISMATCH')
            require_cloud_disabled(port)
            require(request(port,'GET','/api/tags').get('models')==[],'MIMO_OLLAMA_STORE_NOT_EMPTY')
            isolated_network()
            with (output/'create.log').open('xb') as create_log:
                create=subprocess.Popen([str(exe),'create',tag,'-f',str(modelfile)],cwd=output,env=env,
                    stdout=create_log,stderr=subprocess.STDOUT,start_new_session=True)
                try:
                    require(create.wait(timeout=7200)==0,'MIMO_OLLAMA_CREATE_FAILED')
                finally:
                    if create.poll() is None:stop_group(create)
            require(proc.poll() is None,'MIMO_OLLAMA_SERVER_EXITED')
            manifest_sha=checked_manifest(output/'models',tag,expected)
            tags=request(port,'GET','/api/tags').get('models')
            require(isinstance(tags,list) and len(tags)==1 and tags[0].get('name')==tag
                    and tags[0].get('digest')==manifest_sha[7:],'MIMO_OLLAMA_TAG_MISMATCH')
            require_cloud_disabled(port)
            observed=observe(port,tag)
            unload_deadline=time.monotonic()+15
            while request(port,'GET','/api/ps').get('models')!=[]:
                require(time.monotonic()<unload_deadline,'MIMO_OLLAMA_UNLOAD_UNCONFIRMED')
                time.sleep(.25)
            require_cloud_disabled(port)
            require(checked_manifest(output/'models',tag,expected)==manifest_sha,'MIMO_OLLAMA_MANIFEST_CHANGED')
            isolated_network()
        finally:stop_group(proc)
    require(V.digest(local)==expected['gguf_sha256'],'MIMO_OLLAMA_STAGED_BYTES_CHANGED')
    return observed,tag,manifest_sha


def observe_smoke(port,tag):
    result=request(port,'POST','/api/generate',{'model':tag,'prompt':PROMPT,'stream':False,'keep_alive':0,
        'options':{'num_predict':32,'num_ctx':1024,'temperature':0,'seed':42,'num_gpu':0,'num_thread':2}},timeout=900)
    return valid_generation(result,tag)


def run(args):
    output=Path(args.output).absolute()
    require(output.parent.is_dir() and output.parent.resolve()==output.parent and not output.exists() and not output.is_symlink()
            and all(not output.is_relative_to(Path(p).resolve()) for p in (args.converted,args.merged,args.adapter_dir,args.converter_checkout)),
            'MIMO_OLLAMA_OUTPUT_REQUIRED')
    require(args.preflight_only or args.consent==CONSENT,'MIMO_OLLAMA_CONSENT_REQUIRED')
    source,expected,exe=checked_inputs(args)
    if args.preflight_only:
        return {'status':'MIMO_OLLAMA_INPUTS_VALIDATED_UNRUN','activated':False,'ollama_compatibility_verified':False}
    smoke,tag,manifest_sha=observe_isolated_model(output,source,expected,exe,args.ollama_version,observe_smoke)
    local=output/'model-bf16.gguf'
    marker=output/'INCOMPLETE'
    require(checked_inputs(args)[1:]==(expected,exe) and V.digest(local)==expected['gguf_sha256'],
            'MIMO_OLLAMA_INPUT_CHANGED')
    # The prompt outcome is recorded rather than claimed as benchmark quality.
    receipt={'schema':'mel.mimo-ollama-smoke/v1','status':'MIMO_OLLAMA_SMOKE_OBSERVED_UNATTESTED',
        'source_revision':V.MIMO_REVISION,'conversion_evidence_sha256':args.conversion_evidence_sha256,
        'gguf_sha256':expected['gguf_sha256'],'isolated_tag':tag,'manifest_sha256':manifest_sha,
        'ollama_sha256':args.ollama_sha256,'ollama_version':args.ollama_version,'smoke':smoke,
        'daemon_cloud_disabled_observed':True,'network_scope':'loopback-only-observed',
        'wrapper_sha256':V.digest(Path(__file__)),'server_log_sha256':V.digest(output/'server.log'),
        'create_log_sha256':V.digest(output/'create.log'),**{k:False for k in G.REQUIRED_FALSE}}
    with (output/'ollama-evidence.json').open('x') as f:json.dump(receipt,f,indent=2,sort_keys=True);f.write('\n')
    marker.unlink()
    return {'status':receipt['status'],'evidence_sha256':V.digest(output/'ollama-evidence.json'),'exact_ok':smoke['exact_ok'],
        'activated':False,'ollama_compatibility_verified':False}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ('converted','conversion-evidence-sha256','merged','merge-evidence-sha256','adapter-dir','expected-plan',
        'expected-plan-sha256','snapshot-manifest','snapshot-manifest-sha256','converter-checkout','converter-commit',
        'converter-script-sha256','ollama-executable','ollama-sha256','ollama-version','output'):
        parser.add_argument('--'+name,required=True)
    parser.add_argument('--preflight-only',action='store_true');parser.add_argument('--consent')
    print(json.dumps(run(parser.parse_args())))

if __name__=='__main__':
    try:main()
    except (ValueError,OSError,subprocess.TimeoutExpired,http.client.HTTPException) as exc:
        code=str(exc);print(code if re.fullmatch(r'MIMO_[A-Z0-9_]{1,160}',code) else 'MIMO_OLLAMA_FAILED',file=sys.stderr);sys.exit(1)
