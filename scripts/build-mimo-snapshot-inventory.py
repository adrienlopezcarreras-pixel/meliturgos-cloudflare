#!/usr/bin/env python3
"""Build a MiMo inventory from offline Git objects at the pinned source commit.

Git LFS pointers contain the expected weight SHA-256 and length. Regular files
are hashed from their verified Git blob bytes. No checkout, LFS smudge, network,
model loading, or candidate-cache hashing occurs. Source custody and review of
the resulting inventory remain independent requirements.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

MODEL = "XiaomiMiMo/MiMo-V2.6-Distill-Qwen-9B"
REVISION = "1f09ddcc1a0ea45751ae0dfe2af20d533168c46f"
OID = re.compile(r"[0-9a-f]{40}")
NAME = re.compile(rb"[A-Za-z0-9_.-]+")
LFS_PREFIX = b"version https://git-lfs.github.com/spec/v1"
LFS = re.compile(rb"version https://git-lfs.github.com/spec/v1\noid sha256:([0-9a-f]{64})\nsize (0|[1-9][0-9]{0,11})\n")
MAX_BLOB = 64 * 1024**2
MAX_TOTAL_BLOB = 128 * 1024**2
MAX_FILES = 4096


def require(ok, code):
    if not ok:
        raise ValueError(code)


def sha256(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def git_oid(kind, data):
    return hashlib.sha1(kind.encode()+b" "+str(len(data)).encode()+b"\0"+data).hexdigest()


class Objects:
    def __init__(self, repo):
        self.repo = Path(repo).resolve(strict=True)
        require(self.repo.is_dir(),"MIMO_INVENTORY_REPOSITORY_REQUIRED")
        self.read_bytes = 0
        # Do not inherit worktree/index/object-location overrides or Git
        # credential configuration. No protocol is permitted even if a partial
        # clone has promised objects. No checkout or hook-capable command.
        self.env = {k:v for k,v in os.environ.items()
                    if k.upper() in ("PATH","SYSTEMROOT","WINDIR","COMSPEC","PATHEXT","TMP","TEMP","TMPDIR")}
        self.env.update(GIT_CONFIG_NOSYSTEM="1",GIT_CONFIG_GLOBAL=os.devnull,GIT_CONFIG_SYSTEM=os.devnull,
                        GIT_NO_REPLACE_OBJECTS="1",GIT_NO_LAZY_FETCH="1",GIT_OPTIONAL_LOCKS="0",
                        GIT_TERMINAL_PROMPT="0",GIT_ALLOW_PROTOCOL="")

    def git(self, *args):
        p = subprocess.run(["git","--no-replace-objects","-c","protocol.allow=never","-C",str(self.repo),*args],
                           env=self.env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,timeout=20,check=False)
        require(p.returncode==0,"MIMO_INVENTORY_GIT_OBJECT_UNAVAILABLE")
        return p.stdout

    def object(self, kind, oid):
        require(OID.fullmatch(oid) is not None,"MIMO_INVENTORY_OBJECT_ID_INVALID")
        t = self.git("cat-file","-t",oid).strip()
        require(t==kind.encode(),"MIMO_INVENTORY_OBJECT_TYPE_INVALID")
        size = self.git("cat-file","-s",oid).strip()
        require(re.fullmatch(rb"[0-9]+",size) is not None and int(size)<=MAX_BLOB
                and self.read_bytes+int(size)<=MAX_TOTAL_BLOB,"MIMO_INVENTORY_GIT_OBJECT_LIMIT")
        data = self.git("cat-file",kind,oid)
        require(len(data)==int(size) and git_oid(kind,data)==oid,"MIMO_INVENTORY_GIT_OBJECT_DIGEST_MISMATCH")
        self.read_bytes += len(data)
        return data


def tree_entries(raw):
    pos=0
    while pos<len(raw):
        space=raw.find(b" ",pos)
        end=raw.find(b"\0",space+1)
        require(pos<space<end and end+21<=len(raw),"MIMO_INVENTORY_TREE_INVALID")
        mode,name=raw[pos:space],raw[space+1:end]
        require(mode in (b"40000",b"100644",b"100755") and NAME.fullmatch(name) is not None
                and name not in (b".",b".."),"MIMO_INVENTORY_TREE_ENTRY_UNSUPPORTED")
        yield mode,name.decode("ascii"),raw[end+1:end+21].hex()
        pos=end+21


def trainer_module():
    spec=importlib.util.spec_from_file_location("mimo_inventory_trainer",Path(__file__).with_name("train-qwen3-lora.py"))
    module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def build(repo,revision=REVISION):
    require(OID.fullmatch(revision) is not None,"MIMO_INVENTORY_REVISION_INVALID")
    source=Objects(repo)
    commit=source.object("commit",revision)
    first=commit.split(b"\n",1)[0]
    require(re.fullmatch(rb"tree [0-9a-f]{40}",first) is not None,"MIMO_INVENTORY_COMMIT_TREE_INVALID")
    root=first[5:].decode()
    files=[]
    paths=set()
    stats={"lfs_files":0,"regular_files":0,"git_object_bytes":0}
    entries=0
    def walk(oid,prefix="",depth=0):
        nonlocal entries
        require(depth<=16,"MIMO_INVENTORY_TREE_DEPTH")
        for mode,name,child in tree_entries(source.object("tree",oid)):
            entries+=1
            require(entries<=MAX_FILES*2,"MIMO_INVENTORY_TREE_LIMIT")
            path=prefix+name
            require(len(path)<=512 and path.casefold() not in paths,"MIMO_INVENTORY_PATH_INVALID")
            paths.add(path.casefold())
            if mode==b"40000":
                walk(child,path+"/",depth+1)
                continue
            require(len(files)<MAX_FILES,"MIMO_INVENTORY_FILE_LIMIT")
            raw=source.object("blob",child)
            pointer=LFS.fullmatch(raw) if len(raw)<=1024 else None
            if pointer:
                size=int(pointer[2])
                digest="sha256:"+pointer[1].decode()
                stats["lfs_files"]+=1
            else:
                require(not raw.startswith(LFS_PREFIX),"MIMO_INVENTORY_LFS_POINTER_UNSUPPORTED")
                require(not path.lower().endswith(".safetensors"),"MIMO_INVENTORY_WEIGHT_NOT_LFS_POINTER")
                size=len(raw)
                digest=sha256(raw)
                stats["regular_files"]+=1
            require(size<=64*1024**3,"MIMO_INVENTORY_FILE_SIZE_LIMIT")
            files.append({"path":path,"size":size,"sha256":digest})
    walk(root)
    stats["git_object_bytes"]=source.read_bytes
    manifest={"schema":"mel-mimo-snapshot-manifest/v1","source_model":MODEL,"source_revision":revision,
              "files":sorted(files,key=lambda x:x["path"])}
    return manifest,{"git_tree_oid":root,**stats}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-git",required=True)
    parser.add_argument("--output",required=True)
    args=parser.parse_args()
    output=Path(args.output)
    require(not output.exists() and not output.is_symlink() and output.parent.is_dir()
            and not output.resolve().is_relative_to(Path(args.source_git).resolve()),
            "MIMO_INVENTORY_OUTPUT_REQUIRED")
    manifest,stats=build(args.source_git,REVISION)
    raw=(json.dumps(manifest,ensure_ascii=False,indent=2,sort_keys=True)+"\n").encode()
    digest=sha256(raw)
    # Use the actual trainer's manifest parser, including format, shard index
    # and required config constraints, before writing the candidate inventory.
    with tempfile.TemporaryDirectory() as temp:
        p=Path(temp)/"manifest.json"
        p.write_bytes(raw)
        trainer_module().load_mimo_snapshot_manifest(p,digest)
    fd=os.open(output,os.O_WRONLY|os.O_CREAT|os.O_EXCL|getattr(os,"O_NOFOLLOW",0),0o600)
    with os.fdopen(fd,"wb") as stream:
        stream.write(raw)
    print(json.dumps({"status":"MIMO_SOURCE_GIT_INVENTORY_BUILT_UNATTESTED","manifest_sha256":digest,
                      "source_revision":REVISION,"files":len(manifest["files"]),
                      "total_expected_bytes":sum(f["size"] for f in manifest["files"]),**stats,
                      "source_custody_attested":False,"snapshot_verified":False,"gpu_qualified":False,
                      "activated":False}))


if __name__=="__main__":
    try:
        main()
    except (ValueError,OSError,subprocess.TimeoutExpired) as exc:
        code=str(exc)
        print(code if re.fullmatch(r"MIMO_[A-Z0-9_]{1,160}",code) else "MIMO_INVENTORY_FAILED",file=sys.stderr)
        sys.exit(1)
