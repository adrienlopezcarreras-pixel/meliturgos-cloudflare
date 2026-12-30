#!/usr/bin/env python3
"""Convert a verified merged MiMo text candidate with a reviewed local llama.cpp.

Never fetch tools/models, quantize, import into Ollama, or activate a tag.
A structurally valid GGUF and provenance receipt are not runtime evidence.
Execute only in an externally network-denied isolated environment.
"""
import argparse
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys

CONSENT="ISOLATED_NETWORK_DENIED_CPU_GGUF_CONVERSION"
WIDTHS={0:4,1:2,30:2}
SCALARS={0:"B",1:"b",2:"H",3:"h",4:"I",5:"i",6:"f",7:"B",10:"Q",11:"q",12:"d"}
HEADER_LIMIT=128*1024**2
REQUIRED_FALSE=("physical_training_verified","benchmark_verified","merged_runtime_benchmark_verified",
                "ollama_compatibility_verified","registry_admitted","activated")


def sibling(name):
    spec=importlib.util.spec_from_file_location(name,Path(__file__).with_name(name))
    module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


V=sibling("verify-mimo-local-artifacts.py")
T=sibling("train-qwen3-lora.py")


def require(ok,code):
    if not ok:
        raise ValueError(code)


def checked_model(args):
    folder=Path(args.merged).resolve()
    require(folder.is_dir() and not Path(args.merged).is_symlink()
            and not (folder/"INCOMPLETE").exists(), "MIMO_GGUF_MERGE_INCOMPLETE")
    evidence,sha=V.json_file(folder/"merge-evidence.json")
    require(sha==args.merge_evidence_sha256 and V.sha(sha)
            and evidence.get("schema")=="mel.mimo-merged-candidate/v1"
            and evidence.get("status")=="MIMO_MERGED_SAFETENSORS_UNQUALIFIED"
            and evidence.get("source_model")==V.MIMO_MODEL and evidence.get("source_revision")==V.MIMO_REVISION
            and evidence.get("merge_script_sha256")==V.digest(Path(__file__).with_name("merge-mimo-local-adapter.py"))
            and all(evidence.get(k) is False for k in REQUIRED_FALSE),"MIMO_GGUF_MERGE_EVIDENCE_INVALID")
    receipt=V.verify(args.adapter_dir,args.expected_plan,args.expected_plan_sha256)
    require(all(evidence.get(k)==receipt[k] for k in ("expected_plan_sha256","snapshot_manifest_sha256",
            "adapter_sha256","training_evidence_sha256"))
            and args.snapshot_manifest_sha256==receipt["snapshot_manifest_sha256"],"MIMO_GGUF_PROVENANCE_MISMATCH")
    cfg,cfgsha=V.json_file(Path(args.adapter_dir)/"adapter_config.json")
    targets=sorted(x+".weight" for x in cfg["target_modules"])
    delta=evidence.get("changed_targets")
    require(cfgsha==receipt["adapter_config_sha256"] and evidence.get("targets")==targets
            and isinstance(delta,list) and delta and all(isinstance(x,str) for x in delta)
            and len(set(delta))==len(delta) and all(x in targets for x in delta),"MIMO_GGUF_TARGET_SCOPE")
    source=T.load_mimo_snapshot_manifest(args.snapshot_manifest,args.snapshot_manifest_sha256)
    model=folder/"model"
    require(model.is_dir() and not model.is_symlink(),"MIMO_GGUF_MERGED_MODEL_REQUIRED")
    rows=evidence.get("files")
    require(isinstance(rows,list) and len(rows)==len(source),"MIMO_GGUF_FILE_INVENTORY")
    expected={}
    changed_weights=0
    for row in rows:
        require(isinstance(row,dict) and set(row)=={"path","size","sha256"}
                and isinstance(row["path"],str) and row["path"] in source and row["path"] not in expected
                and type(row["size"]) is int and row["size"]==source[row["path"]][0] and V.sha(row["sha256"]),
                "MIMO_GGUF_FILE_INVENTORY")
        name=row["path"]
        if row["sha256"]!=source[name][1]:
            require(name.endswith(".safetensors"),"MIMO_GGUF_NONWEIGHT_CHANGED")
            changed_weights+=1
        expected[name]=row
    require(changed_weights and set(expected)==set(source),"MIMO_GGUF_NO_MERGED_WEIGHTS")
    actual={}
    for i,p in enumerate(model.rglob("*")):
        require(i<16384 and not p.is_symlink(),"MIMO_GGUF_FILE_INVENTORY")
        if p.is_dir():
            continue
        name=p.relative_to(model).as_posix()
        require(p.is_file() and name in expected,"MIMO_GGUF_FILE_INVENTORY")
        before=p.stat()
        require(before.st_size==expected[name]["size"] and V.digest(p)==expected[name]["sha256"],
                "MIMO_GGUF_MERGED_BYTES_CHANGED")
        after=p.stat()
        require((before.st_size,before.st_ino,before.st_mtime_ns)==(after.st_size,after.st_ino,after.st_mtime_ns),
                "MIMO_GGUF_MERGED_BYTES_CHANGED")
        actual[name]=p
    require(set(actual)==set(expected),"MIMO_GGUF_FILE_INVENTORY")
    config,_=V.json_file(model/"config.json")
    text=config.get("text_config")
    require(config.get("model_type")=="qwen3_5" and isinstance(text,dict)
            and V.integer(text.get("num_hidden_layers"),1,1024)
            and V.integer(text.get("vocab_size"),1,2000000),"MIMO_GGUF_CONFIG_SCOPE")
    return model,evidence,receipt,text


def tool_environment():
    env={k:v for k,v in os.environ.items() if k.upper() in
         ("PATH","SYSTEMROOT","WINDIR","COMSPEC","PATHEXT","TMP","TEMP","TMPDIR","LANG","LC_ALL")}
    env.update(GIT_CONFIG_NOSYSTEM="1",GIT_CONFIG_GLOBAL=os.devnull,GIT_CONFIG_SYSTEM=os.devnull,
               GIT_NO_REPLACE_OBJECTS="1",GIT_NO_LAZY_FETCH="1",GIT_TERMINAL_PROMPT="0",GIT_ALLOW_PROTOCOL="",
               GIT_OPTIONAL_LOCKS="0",HF_HUB_OFFLINE="1",TRANSFORMERS_OFFLINE="1",HF_DATASETS_OFFLINE="1",
               HF_HUB_DISABLE_TELEMETRY="1",PYTHONDONTWRITEBYTECODE="1",PYTHONNOUSERSITE="1",
               OPENBLAS_NUM_THREADS="2",OMP_NUM_THREADS="2",MKL_NUM_THREADS="2")
    return env


def checked_converter(args):
    root=Path(args.converter_checkout).resolve(strict=True)
    require(root.is_dir() and re.fullmatch(r"[0-9a-f]{40}",args.converter_commit) is not None
            and V.sha(args.converter_script_sha256),"MIMO_GGUF_CONVERTER_PIN_REQUIRED")
    env=tool_environment()
    def git(*cmd):
        p=subprocess.run(["git","--no-replace-objects","-c","protocol.allow=never","-c","core.fsmonitor=false",
                          "-C",str(root),*cmd],env=env,capture_output=True,timeout=30)
        require(p.returncode==0,"MIMO_GGUF_CONVERTER_GIT_REQUIRED")
        return p.stdout
    require(git("rev-parse","HEAD").decode().strip()==args.converter_commit
            and not git("status","--porcelain","--untracked-files=all","--ignored=matching"),
            "MIMO_GGUF_CONVERTER_CHECKOUT_CHANGED")
    script=root/"convert_hf_to_gguf.py"
    require(script.is_file() and not script.is_symlink() and V.digest(script)==args.converter_script_sha256,
            "MIMO_GGUF_CONVERTER_SCRIPT_CHANGED")
    # Do not rely on Git stat-cache or assume-unchanged flags for executable
    # source. Hash every checked-out regular file against the pinned tree.
    entries=git("ls-tree","-r","-z","--full-tree",args.converter_commit).split(b"\0")
    require(1<len(entries)<=100001 and entries[-1]==b"","MIMO_GGUF_CONVERTER_TREE_REQUIRED")
    total=0
    for entry in entries[:-1]:
        fields,name=entry.split(b"\t",1)
        mode,kind,oid=fields.split(b" ")
        rel=Path(name.decode("utf-8"))
        require(mode in (b"100644",b"100755") and kind==b"blob"
                and not rel.is_absolute() and ".." not in rel.parts,"MIMO_GGUF_CONVERTER_TREE_UNSUPPORTED")
        p=root/rel
        require(p.is_file() and not p.is_symlink() and p.resolve()==p.absolute(),"MIMO_GGUF_CONVERTER_TREE_CHANGED")
        size=p.stat().st_size
        total+=size
        require(total<=1024**3,"MIMO_GGUF_CONVERTER_TREE_LIMIT")
        h=hashlib.sha1(b"blob "+str(size).encode()+b"\0")
        with p.open("rb") as f:
            for chunk in iter(lambda:f.read(1024**2),b""):
                h.update(chunk)
        require(h.hexdigest().encode()==oid,"MIMO_GGUF_CONVERTER_TREE_CHANGED")
    raw=git("show",args.converter_commit+":convert_hf_to_gguf.py")
    require(raw==script.read_bytes(),"MIMO_GGUF_CONVERTER_SCRIPT_CHANGED")
    return root,script,env


class Reader:
    def __init__(self,f,size):
        self.f=f
        self.size=size

    def bytes(self,n):
        require(type(n) is int and 0<=n<=HEADER_LIMIT and self.f.tell()+n<=min(self.size,HEADER_LIMIT),
                "MIMO_GGUF_HEADER_LIMIT")
        raw=self.f.read(n)
        require(len(raw)==n,"MIMO_GGUF_TRUNCATED")
        return raw

    def number(self,fmt):
        return struct.unpack("<"+fmt,self.bytes(struct.calcsize("<"+fmt)))[0]

    def string(self):
        n=self.number("Q")
        require(n<=1024**2,"MIMO_GGUF_STRING_LIMIT")
        return self.bytes(n).decode("utf-8")

    def value(self,typ):
        if typ==8:
            return self.string()
        if typ in SCALARS:
            value=self.number(SCALARS[typ])
            if typ==7:
                require(value in (0,1),"MIMO_GGUF_BOOLEAN_INVALID")
            return value
        require(typ==9,"MIMO_GGUF_METADATA_TYPE")
        element=self.number("I")
        n=self.number("Q")
        require(element in SCALARS or element==8,"MIMO_GGUF_ARRAY_TYPE")
        require(n<=2000000,"MIMO_GGUF_ARRAY_LIMIT")
        if element==8:
            for _ in range(n):
                self.string()
        elif element==7:
            require(all(v in (0,1) for v in self.bytes(n)),"MIMO_GGUF_BOOLEAN_INVALID")
        else:
            self.bytes(n*struct.calcsize("<"+SCALARS[element]))
        return {"element_type":element,"count":n}


def inspect_gguf(path,layers,vocab):
    path=V.regular(Path(path))
    before=path.stat()
    with path.open("rb") as f:
        r=Reader(f,before.st_size)
        require(r.bytes(4)==b"GGUF" and r.number("I")==3,"MIMO_GGUF_VERSION")
        count,kv=r.number("Q"),r.number("Q")
        require(0<count<=100000 and 0<kv<=16384,"MIMO_GGUF_HEADER_COUNTS")
        meta={}
        for _ in range(kv):
            name=r.string()
            require(name and name not in meta,"MIMO_GGUF_DUPLICATE_METADATA")
            typ=r.number("I")
            meta[name]=(typ,r.value(typ))
        require(meta.get("general.architecture")== (8,"qwen35")
                and meta.get("general.type")== (8,"model")
                and meta.get("qwen35.block_count")== (4,layers)
                and meta.get("tokenizer.ggml.tokens")== (9,{"element_type":8,"count":vocab}),
                "MIMO_GGUF_ARCHITECTURE_MISMATCH")
        align=meta.get("general.alignment",(4,32))
        require(align[0]==4 and V.integer(align[1],1,4096) and (align[1]&(align[1]-1))==0,
                "MIMO_GGUF_ALIGNMENT")
        alignment=align[1]
        names=set();ranges=[];types={}
        for _ in range(count):
            name=r.string()
            dims=r.number("I")
            require(name and name not in names and 1<=dims<=4,"MIMO_GGUF_TENSOR_HEADER")
            names.add(name)
            shape=[r.number("Q") for _ in range(dims)]
            typ=r.number("I");offset=r.number("Q")
            require(typ in WIDTHS and all(0<d<=1000000000 for d in shape)
                    and offset%alignment==0,"MIMO_GGUF_TENSOR_FORMAT")
            size=math.prod(shape)*WIDTHS[typ]
            require(0<size<=before.st_size,"MIMO_GGUF_TENSOR_SIZE")
            ranges.append((offset,offset+size))
            types[typ]=types.get(typ,0)+1
        pad=(-f.tell())%alignment
        require(r.bytes(pad)==b"\0"*pad,"MIMO_GGUF_PADDING")
        base=f.tell()
        end=0
        for start,stop in sorted(ranges):
            require(start==(end+alignment-1)//alignment*alignment and stop+base<=before.st_size,
                    "MIMO_GGUF_TENSOR_OFFSETS")
            f.seek(base+end)
            require(f.read(start-end)==b"\0"*(start-end),"MIMO_GGUF_PADDING")
            end=stop
        trailing=before.st_size-base-end
        require(0<=trailing<alignment,"MIMO_GGUF_TRAILING_BYTES")
        f.seek(base+end)
        require(f.read(trailing)==b"\0"*trailing and types.get(30,0)>0,"MIMO_GGUF_UNEXPECTED_PRECISION")
    digest=V.digest(path)
    after=path.stat()
    require((before.st_size,before.st_ino,before.st_mtime_ns)==(after.st_size,after.st_ino,after.st_mtime_ns),
            "MIMO_GGUF_BYTES_CHANGED")
    return {"architecture":"qwen35","version":3,"tensor_count":count,"block_count":layers,
            "vocab_size":vocab,"tensor_types":{str(k):v for k,v in sorted(types.items())},
            "gguf_sha256":digest,"gguf_size":before.st_size}


def run(args):
    output=Path(args.output)
    require(not output.exists() and not output.is_symlink() and output.parent.is_dir()
            and all(not output.resolve().is_relative_to(Path(p).resolve()) for p in (args.merged,args.adapter_dir,args.converter_checkout)),
            "MIMO_GGUF_OUTPUT_REQUIRED")
    require(args.preflight_only or args.consent==CONSENT,"MIMO_GGUF_CONSENT_REQUIRED")
    model,evidence,receipt,text=checked_model(args)
    root,script,env=checked_converter(args)
    if args.preflight_only:
        return {"status":"MIMO_GGUF_INPUTS_VALIDATED_UNRUN","activated":False,"ollama_compatibility_verified":False}
    require(shutil.disk_usage(output.parent).free>=sum(x["size"] for x in evidence["files"])+1024**3,
            "MIMO_GGUF_DISK_REQUIRED")
    output.mkdir(mode=0o700)
    incomplete=output/"INCOMPLETE"
    incomplete.write_text("Not a candidate until conversion receipt is complete.\n")
    target=output.resolve()/"model-bf16.gguf"
    with (output/"conversion.log").open("xb") as log:
        proc=subprocess.run([sys.executable,"-B",str(script),str(model),"--outfile",str(target),"--outtype","bf16"],
                            cwd=root,env=env,stdout=log,stderr=subprocess.STDOUT,timeout=7200)
    require(proc.returncode==0 and target.is_file() and not target.is_symlink(),"MIMO_GGUF_CONVERSION_FAILED")
    result=inspect_gguf(target,text["num_hidden_layers"],text["vocab_size"])
    require(checked_model(args)[1:]==(evidence,receipt,text),"MIMO_GGUF_INPUT_CHANGED")
    checked_converter(args)
    result.update(schema="mel.mimo-gguf-conversion/v1",status="MIMO_GGUF_CONVERTED_UNQUALIFIED",
        source_revision=V.MIMO_REVISION,merge_evidence_sha256=args.merge_evidence_sha256,
        expected_plan_sha256=receipt["expected_plan_sha256"],adapter_sha256=receipt["adapter_sha256"],
        converter_commit=args.converter_commit,converter_script_sha256=args.converter_script_sha256,
        converter_wrapper_sha256=V.digest(Path(__file__)),python_version=sys.version.split()[0],
        conversion_log_sha256=V.digest(output/"conversion.log"),text_only=True,
        **{k:False for k in REQUIRED_FALSE})
    with (output/"conversion-evidence.json").open("x",encoding="utf-8") as f:
        json.dump(result,f,indent=2,sort_keys=True)
        f.write("\n")
    incomplete.unlink()
    return {"status":result["status"],"gguf_sha256":result["gguf_sha256"],
            "evidence_sha256":V.digest(output/"conversion-evidence.json"),"activated":False,
            "ollama_compatibility_verified":False}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ("merged","merge-evidence-sha256","adapter-dir","expected-plan","expected-plan-sha256",
                 "snapshot-manifest","snapshot-manifest-sha256","converter-checkout","converter-commit",
                 "converter-script-sha256","output"):
        parser.add_argument("--"+name,required=True)
    parser.add_argument("--preflight-only",action="store_true")
    parser.add_argument("--consent")
    print(json.dumps(run(parser.parse_args())))


if __name__=="__main__":
    try:
        main()
    except (ValueError,OSError,subprocess.TimeoutExpired) as exc:
        code=str(exc)
        print(code if re.fullmatch(r"MIMO_[A-Z0-9_]{1,160}",code) else "MIMO_GGUF_FAILED",file=sys.stderr)
        sys.exit(1)
