#!/usr/bin/env python3
"""Read-only inventory; no tokenizer execution, model loading or inference."""
import argparse
import hashlib
import json
import re
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

SHA256 = re.compile(r"[0-9a-f]{64}\Z")
SOURCE_SHA = re.compile(r"[0-9a-f]{40}\Z")
MODEL = re.compile(r"[A-Za-z0-9_.:/-]{1,120}\Z")
MAX_JSON = 4 * 1024 * 1024


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        fail("OLLAMA_REDIRECT_REFUSED")


def fail(code):
    raise ValueError(code)


def hash_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as stream:
        while chunk := stream.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def local_ollama(route, payload=None):
    if route not in ("version", "tags", "show", "ps"):
        fail("OLLAMA_ROUTE_INVALID")
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(
        "http://127.0.0.1:11434/api/" + route, data=data,
        headers={"Content-Type": "application/json"},
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    with opener.open(request, timeout=5) as response:
        if response.status != 200 or response.geturl() != request.full_url:
            fail("OLLAMA_RESPONSE_INVALID")
        raw = response.read(MAX_JSON + 1)
    if len(raw) > MAX_JSON:
        fail("OLLAMA_RESPONSE_TOO_LARGE")
    value = json.loads(raw.decode("utf-8"))
    if not isinstance(value, dict):
        fail("OLLAMA_RESPONSE_INVALID")
    return value


def inventory(*, source_sha, actual_source_sha, model, model_digest, ollama_version,
              executable, executable_sha, dll, dll_sha, gguf, gguf_sha, fetch=local_ollama):
    if not SOURCE_SHA.fullmatch(source_sha) or source_sha != actual_source_sha:
        fail("SOURCE_SHA_MISMATCH")
    if not MODEL.fullmatch(model) or "cloud" in model.lower():
        fail("MODEL_INVALID")
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", ollama_version):
        fail("OLLAMA_VERSION_INVALID")
    if not all(SHA256.fullmatch(value) for value in (model_digest, executable_sha, dll_sha, gguf_sha)):
        fail("EXPECTED_HASH_INVALID")
    verified = {}
    for label, path, expected in (("executable", executable, executable_sha),
                                  ("dll", dll, dll_sha), ("gguf", gguf, gguf_sha)):
        actual = hash_file(path)
        if actual != expected:
            fail(label.upper() + "_HASH_MISMATCH")
        verified[label + "_sha256"] = actual
    version = fetch("version")
    if version.get("version") != ollama_version:
        fail("OLLAMA_VERSION_MISMATCH")
    tags = fetch("tags").get("models")
    if not isinstance(tags, list):
        fail("OLLAMA_MODELS_INVALID")
    matches = [row for row in tags if isinstance(row, dict) and row.get("name") == model]
    if len(matches) != 1 or matches[0].get("digest") not in (model_digest, "sha256:" + model_digest):
        fail("MODEL_DIGEST_MISMATCH")
    show = fetch("show", {"model": model})
    template = show.get("template")
    if not isinstance(template, str) or not template:
        fail("TEMPLATE_UNAVAILABLE")
    resident = fetch("ps").get("models")
    if not isinstance(resident, list):
        fail("OLLAMA_RESIDENT_INVALID")
    active = [row for row in resident if isinstance(row, dict) and row.get("name") == model]
    if len(active) > 1:
        fail("OLLAMA_RESIDENT_AMBIGUOUS")
    allocation = {"status": "NOT_OBSERVED"}
    if active:
        row = active[0]
        if row.get("digest") not in (model_digest, "sha256:" + model_digest):
            fail("RESIDENT_DIGEST_MISMATCH")
        context = row.get("context_length")
        if type(context) is not int or context <= 0:
            fail("RESIDENT_CONTEXT_UNAVAILABLE")
        allocation = {"status": "OBSERVED", "context_tokens": context}
    return {"schema": "mel.max2.physical-inventory/v1", "source_sha": source_sha,
            "model": model, "model_digest": model_digest, "ollama_version": ollama_version,
            **verified, "template_sha256": hashlib.sha256(template.encode("utf-8")).hexdigest(),
            "allocation": allocation, "preflight_authorized": False,
            "operational_qualification": False, "inference_performed": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("source-sha", "model", "model-digest", "ollama-version",
                 "executable", "executable-sha", "dll", "dll-sha", "gguf", "gguf-sha"):
        parser.add_argument("--" + name, required=True)
    args = vars(parser.parse_args())
    try:
        repo = Path(__file__).resolve().parent.parent
        sha = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"],
                             check=True, capture_output=True, text=True, timeout=10).stdout.strip()
        dirty = subprocess.run(["git", "-C", str(repo), "status", "--porcelain"],
                               check=True, capture_output=True, text=True, timeout=10).stdout
        if dirty:
            fail("SOURCE_WORKTREE_DIRTY")
        result = inventory(**args, actual_source_sha=sha)
        print(json.dumps(result, ensure_ascii=True, separators=(",", ":")))
        return 0
    except (OSError, ValueError, UnicodeError, subprocess.SubprocessError,
            urllib.error.URLError, json.JSONDecodeError) as error:
        code = str(error) if isinstance(error, ValueError) and re.fullmatch(r"[A-Z0-9_]{1,80}", str(error)) else "INVENTORY_UNAVAILABLE"
        print(json.dumps({"schema": "mel.max2.physical-inventory/v1",
                          "status": "ERROR", "code": code, "preflight_authorized": False,
                          "operational_qualification": False, "inference_performed": False}))
        return 1


if __name__ == "__main__":
    sys.exit(main())
