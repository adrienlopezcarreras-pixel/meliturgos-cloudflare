#!/usr/bin/env python3
"""Materialize a separate, unquantized MiMo candidate from exact local bytes.

This is a CPU conversion step, not training, Ollama import, or activation.
Apply only the independently checked q/v LoRA matrices to the pinned source.
The merged full-precision base is not the NF4 benchmark base; it requires new
independent runtime qualification. No source/cache/active tag is modified.
"""
import argparse
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import shutil
import struct
import sys

CONSENT="ISOLATED_LOCAL_CPU_MERGE"
WIDTHS={"BF16":2,"F16":2,"F32":4,"F64":8,"I64":8,"I32":4,"I16":2,"I8":1,"U64":8,"U32":4,"U16":2,"U8":1,"BOOL":1}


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


def header(stream,size):
    prefix=stream.read(8)
    require(len(prefix)==8,"MIMO_MERGE_HEADER_INVALID")
    n=struct.unpack("<Q",prefix)[0]
    require(2<=n<=16*1024**2 and 8+n<size,"MIMO_MERGE_HEADER_INVALID")
    raw=stream.read(n)
    require(len(raw)==n,"MIMO_MERGE_HEADER_INVALID")
    obj=V.decode(raw)
    meta=obj.pop("__metadata__",{})
    require(isinstance(meta,dict) and all(isinstance(v,str) for v in meta.values())
            and 0<len(obj)<=100000,"MIMO_MERGE_HEADER_INVALID")
    ranges=[]
    for name,row in obj.items():
        require(isinstance(row,dict) and set(row)=={"dtype","shape","data_offsets"}
                and isinstance(row["dtype"],str) and row["dtype"] in WIDTHS
                and isinstance(row["shape"],list) and len(row["shape"])<=8
                and all(V.integer(d,1,1000000000) for d in row["shape"])
                and isinstance(row["data_offsets"],list) and len(row["data_offsets"])==2
                and all(V.integer(d,0,size) for d in row["data_offsets"]),
                "MIMO_MERGE_TENSOR_HEADER")
        a,b=row["data_offsets"]
        require(b-a==math.prod(row["shape"])*WIDTHS[row["dtype"]],"MIMO_MERGE_TENSOR_SIZE")
        ranges.append((a,b))
    end=0
    for a,b in sorted(ranges):
        require(a==end and b>a,"MIMO_MERGE_TENSOR_OFFSETS")
        end=b
    require(end==size-8-n,"MIMO_MERGE_TENSOR_SIZE")
    return obj,8+n


def checked_inputs(args):
    receipt=V.verify(args.adapter_dir,args.expected_plan,args.expected_plan_sha256)
    plan,digest=V.json_file(Path(args.expected_plan))
    require(digest==receipt["expected_plan_sha256"] and args.snapshot_manifest_sha256==plan["snapshot_manifest_sha256"],
            "MIMO_MERGE_PLAN_MISMATCH")
    files=T.load_mimo_snapshot_manifest(args.snapshot_manifest,args.snapshot_manifest_sha256)
    root=Path(args.base_model_path).resolve()
    verified=T.verify_mimo_snapshot(args.base_model_path,files)
    require(verified["snapshot_verified_files"]==plan["snapshot_files"] and verified["snapshot_verified_bytes"]==plan["snapshot_bytes"],
            "MIMO_MERGE_SNAPSHOT_MISMATCH")
    config_path=Path(args.adapter_dir)/"adapter_config.json"
    cfg,sha=V.json_file(config_path)
    require(sha==receipt["adapter_config_sha256"] and not any(cfg.get(k) for k in
            ("fan_in_fan_out","use_qalora","layer_replication","megatron_config","use_dora","use_rslora")),
            "MIMO_MERGE_ADAPTER_SCOPE")
    base_cfg=V.decode((root/"config.json").read_bytes())
    require(not base_cfg.get("quantization_config"),"MIMO_MERGE_QUANTIZED_SOURCE_REFUSED")
    adapter=Path(args.adapter_dir)/"adapter_model.safetensors"
    require(adapter.stat().st_size<=512*1024**2,"MIMO_MERGE_ADAPTER_LIMIT")
    raw=adapter.read_bytes()
    require("sha256:"+hashlib.sha256(raw).hexdigest()==receipt["adapter_sha256"],"MIMO_MERGE_ADAPTER_CHANGED")
    import io
    tensors,offset=header(io.BytesIO(raw),len(raw))
    layouts={}
    all_names={}
    targets={name+".weight" for name in cfg["target_modules"]}
    for name in sorted(p for p in files if p.endswith(".safetensors")):
        with (root/name).open("rb") as stream:
            rows,base=header(stream,files[name][0])
        for key,row in rows.items():
            require(key not in all_names,"MIMO_MERGE_DUPLICATE_SOURCE_TENSOR")
            all_names[key]=name
            if key not in targets:
                continue
            target=key[:-len(".weight")]
            a=tensors["base_model.model."+target+".lora_A.weight"]
            b=tensors["base_model.model."+target+".lora_B.weight"]
            require(row["dtype"] in ("BF16","F16","F32") and len(row["shape"])==2
                    and a["shape"]==[plan["rank"],row["shape"][1]]
                    and b["shape"]==[row["shape"][0],plan["rank"]],"MIMO_MERGE_TARGET_SHAPE")
            layouts[key]=(name,row,base,a,b)
    require(set(layouts)==targets,"MIMO_MERGE_MISSING_TARGET")
    if "model.safetensors.index.json" in files:
        idx=V.decode((root/"model.safetensors.index.json").read_bytes())
        require(idx.get("weight_map")==all_names,"MIMO_MERGE_SOURCE_INDEX_MISMATCH")
    return root,files,receipt,plan,layouts,raw,offset


def merge_tensor(stream,row,base,a,b,raw,offset,scale,np):
    dtype=row["dtype"]
    rows,cols=row["shape"]
    def matrix(info):
        start,end=info["data_offsets"]
        return np.frombuffer(raw,dtype="<f4",count=(end-start)//4,offset=offset+start).reshape(info["shape"])
    A,B=matrix(a),matrix(b)
    width=WIDTHS[dtype]
    # Bound temporary matrix size; keep only one row-block in FP32.
    block=max(1,min(128,8*1024**2//max(cols*4,1)))
    start=base+row["data_offsets"][0]
    changed=False
    for i in range(0,rows,block):
        stop=min(rows,i+block)
        pos=start+i*cols*width
        stream.seek(pos)
        before=stream.read((stop-i)*cols*width)
        require(len(before)==(stop-i)*cols*width,"MIMO_MERGE_SOURCE_CHANGED")
        if dtype=="BF16":
            full=(np.frombuffer(before,dtype="<u2").astype(np.uint32)<<16).view(np.float32)
        else:
            full=np.frombuffer(before,dtype="<f2" if dtype=="F16" else "<f4").astype(np.float32)
        full=full.reshape((stop-i,cols))
        require(np.isfinite(full).all(),"MIMO_MERGE_SOURCE_NONFINITE")
        with np.errstate(over="ignore",invalid="ignore"):
            merged=full+(B[i:stop]@A)*np.float32(scale)
            require(np.isfinite(merged).all(),"MIMO_MERGE_NONFINITE")
            if dtype=="BF16":
                # IEEE round-to-nearest-even; no truncation or silent overflow.
                bits=merged.view(np.uint32)
                rounded=((bits+np.uint32(0x7fff)+((bits>>16)&1))>>16).astype("<u2")
                require(((rounded&0x7f80)!=0x7f80).all(),"MIMO_MERGE_NONFINITE")
            else:
                rounded=merged.astype("<f2" if dtype=="F16" else "<f4")
                require(np.isfinite(rounded).all(),"MIMO_MERGE_NONFINITE")
        after=rounded.tobytes(order="C")
        require(len(after)==len(before),"MIMO_MERGE_TENSOR_SIZE")
        changed=changed or after!=before
        stream.seek(pos)
        stream.write(after)
    return changed


def run(args):
    output=Path(args.output)
    require(not output.exists() and not output.is_symlink() and output.parent.is_dir()
            and all(not output.resolve().is_relative_to(Path(p).resolve()) for p in (args.base_model_path,args.adapter_dir)),
            "MIMO_MERGE_OUTPUT_REQUIRED")
    require(args.preflight_only or args.consent==CONSENT,"MIMO_MERGE_CONSENT_REQUIRED")
    root,files,receipt,plan,layouts,raw,offset=checked_inputs(args)
    if args.preflight_only:
        return {"status":"MIMO_MERGE_INPUTS_VALIDATED_UNRUN","targets":len(layouts),"activated":False,
                "ollama_compatibility_verified":False}
    require(sys.byteorder=="little","MIMO_MERGE_PLATFORM_UNSUPPORTED")
    # Limit BLAS threads for this explicitly authorized isolated conversion.
    os.environ.update(OPENBLAS_NUM_THREADS="2",OMP_NUM_THREADS="2",MKL_NUM_THREADS="2")
    import numpy as np
    require(shutil.disk_usage(output.parent).free>=plan["snapshot_bytes"]+1024**3,"MIMO_MERGE_DISK_REQUIRED")
    output.mkdir(mode=0o700)
    incomplete=output/"INCOMPLETE"
    incomplete.write_text("No candidate may be imported before a complete receipt.\n")
    model=output/"model"
    model.mkdir(mode=0o700)
    changed=[]
    for name,(size,digest) in files.items():
        dest=model/name
        dest.parent.mkdir(parents=True,exist_ok=True)
        shutil.copyfile(root/name,dest)
        require(dest.stat().st_size==size and V.digest(dest)==digest,"MIMO_MERGE_SOURCE_CHANGED")
        targets=[(key,layout) for key,layout in layouts.items() if layout[0]==name]
        if targets:
            with dest.open("r+b") as stream:
                for key,(_,row,base,a,b) in targets:
                    if merge_tensor(stream,row,base,a,b,raw,offset,plan["alpha"]/plan["rank"],np):
                        changed.append(key)
    require(changed,"MIMO_MERGE_NO_WEIGHT_CHANGE")
    require(V.verify(args.adapter_dir,args.expected_plan,args.expected_plan_sha256)==receipt,
            "MIMO_MERGE_ADAPTER_CHANGED")
    T.verify_mimo_snapshot(args.base_model_path,files)
    result={"schema":"mel.mimo-merged-candidate/v1","status":"MIMO_MERGED_SAFETENSORS_UNQUALIFIED",
            "source_model":V.MIMO_MODEL,"source_revision":V.MIMO_REVISION,"expected_plan_sha256":receipt["expected_plan_sha256"],
            "snapshot_manifest_sha256":receipt["snapshot_manifest_sha256"],"adapter_sha256":receipt["adapter_sha256"],
            "training_evidence_sha256":receipt["training_evidence_sha256"],"merge_script_sha256":V.digest(Path(__file__)),
            "numpy_version":np.__version__,"targets":sorted(layouts),"changed_targets":sorted(changed),
            "files":[{"path":name,"size":(model/name).stat().st_size,"sha256":V.digest(model/name)}
                     for name in sorted(files)],
            "physical_training_verified":False,"benchmark_verified":False,"merged_runtime_benchmark_verified":False,
            "ollama_compatibility_verified":False,"registry_admitted":False,"activated":False}
    with (output/"merge-evidence.json").open("x",encoding="utf-8") as stream:
        json.dump(result,stream,indent=2,sort_keys=True)
        stream.write("\n")
    incomplete.unlink()
    return {"status":result["status"],"targets":len(layouts),"changed_targets":len(changed),
            "evidence_sha256":V.digest(output/"merge-evidence.json"),"activated":False,
            "ollama_compatibility_verified":False}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ("base-model-path","adapter-dir","expected-plan","expected-plan-sha256",
                 "snapshot-manifest","snapshot-manifest-sha256","output"):
        parser.add_argument("--"+name,required=True)
    parser.add_argument("--preflight-only",action="store_true")
    parser.add_argument("--consent")
    print(json.dumps(run(parser.parse_args())))


if __name__=="__main__":
    try:
        main()
    except (ValueError,OSError,ImportError) as exc:
        # Keep a partial output visibly incomplete; do not retry/activate it.
        print(str(exc) if str(exc).startswith("MIMO_") and str(exc).replace("_","").isalnum() else "MIMO_MERGE_FAILED",file=sys.stderr)
        sys.exit(1)
