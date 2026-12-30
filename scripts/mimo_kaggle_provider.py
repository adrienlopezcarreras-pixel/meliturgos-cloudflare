"""Kaggle v2.2.6 boundary for a single private MiMo experiment.

The dispatcher verifies the signed bundle, builds and checks the exact kernel,
and owns STOP and the durable single-flight reservation. No account is accessed
until preflight or status. No fallback to paid compute, local GPUs or legacy keys.
"""
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import re
import stat
from zipfile import ZipFile, ZIP_DEFLATED, ZIP_STORED

CLI_VERSION = "2.2.6"
MAX_FILE = 20_000_000
MAX_ZIP = 3 * MAX_FILE + 1_000_000
FILES = {"train.jsonl": "dataset_sha256", "eval.jsonl": "eval_dataset_sha256",
         "manifest.json": "manifest_sha256"}
SLUG = re.compile(r"[a-z0-9_-]{1,64}/[a-z0-9_-]{1,100}")
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")


class ProviderError(RuntimeError):
    """Fixed diagnostic codes only. SDK exceptions may contain credentials."""


def _check(ok, code):
    if not ok:
        raise ProviderError("MIMO_KAGGLE_" + code)


def _identity(receipt):
    slug, version = receipt.get("dataset_slug"), receipt.get("dataset_version")
    _check(isinstance(slug, str) and SLUG.fullmatch(slug)
           and type(version) is int and version > 0, "DATASET_IDENTITY")
    pins = [receipt.get(field) for field in FILES.values()]
    _check(all(isinstance(pin, str) and DIGEST.fullmatch(pin) for pin in pins)
           and len(set(pins)) == len(pins), "DATASET_PINS")
    return slug, version


def verify_dataset_zip(archive, receipt):
    """Check all three exact members in memory. Never extract untrusted paths."""
    _identity(receipt)
    try:
        _check(isinstance(archive, (bytes, bytearray)) and 0 < len(archive) <= MAX_ZIP, "ZIP_SIZE")
        with ZipFile(BytesIO(archive)) as bundle:
            members = bundle.infolist()
            _check(len(members) == len(FILES) and {e.filename for e in members} == set(FILES), "ZIP_MEMBERS")
            for entry in members:
                kind = stat.S_IFMT(entry.external_attr >> 16)
                _check(entry.orig_filename == entry.filename and kind in (0, stat.S_IFREG)
                       and not entry.flag_bits & 1 and entry.compress_type in (ZIP_STORED, ZIP_DEFLATED)
                       and 0 < entry.file_size <= MAX_FILE, "ZIP_ENTRY")
                with bundle.open(entry) as stream:
                    raw = stream.read(MAX_FILE + 1)
                _check(len(raw) == entry.file_size
                       and "sha256:" + sha256(raw).hexdigest() == receipt[FILES[entry.filename]], "ZIP_DIGEST")
        return True
    except ProviderError:
        raise
    except Exception:
        raise ProviderError("MIMO_KAGGLE_ZIP_INVALID") from None


class _SDK:
    """Only official kaggle and kagglesdk requests. No credentials in outputs."""

    def __init__(self):
        from importlib.metadata import version
        token = os.environ.get("KAGGLE_API_TOKEN", "")
        _check(token and token == token.strip() and not os.getenv("KAGGLE_API_ENVIRONMENT")
               and not os.getenv("KAGGLE_KEY"), "TOKEN_REQUIRED")
        _check(version("kaggle") == CLI_VERSION, "CLI_VERSION")
        from kagglesdk.kaggle_client import KaggleClient
        from kagglesdk.kaggle_creds import KaggleCredentials
        with KaggleClient(user_agent="mel-mimo-private/1.0") as client:
            owner = KaggleCredentials(client=client, access_token=token).introspect()
        _check(isinstance(owner, str) and re.fullmatch(r"[a-z0-9_-]{1,64}", owner), "ACCOUNT_INVALID")
        from kaggle import KaggleApi
        self.api = KaggleApi()
        self.api.authenticate()
        _check(self.api.config_values.get(self.api.CONFIG_NAME_TOKEN) == token
               and self.api.config_values.get(self.api.CONFIG_NAME_USER) == owner, "ACCOUNT_MISMATCH")
        self.owner = owner

    def dataset(self, slug):
        from kagglesdk.datasets.types.dataset_api_service import ApiGetDatasetRequest, ApiGetDatasetMetadataRequest
        request = ApiGetDatasetRequest()
        request.owner_slug, request.dataset_slug = slug.split("/")
        with self.api.build_kaggle_client() as client:
            api = client.datasets.dataset_api_client
            dataset = api.get_dataset(request)
            _check(dataset.ref == slug, "DATASET_OWNER")
            private = getattr(dataset, "is_private", None)
            if private is None:
                metadata = ApiGetDatasetMetadataRequest()
                metadata.owner_slug, metadata.dataset_slug = slug.split("/")
                response = api.get_dataset_metadata(metadata)
                _check(not response.error_message and response.info.id == slug, "DATASET_METADATA")
                private = response.info.is_private
            return private, dataset.current_version_number

    def archive(self, slug, version):
        from kagglesdk.datasets.types.dataset_api_service import ApiDownloadDatasetRequest
        request = ApiDownloadDatasetRequest()
        request.owner_slug, request.dataset_slug = slug.split("/")
        request.dataset_version_number = version
        with self.api.build_kaggle_client() as client:
            response = client.datasets.dataset_api_client.download_dataset(request)
            try:
                _check(response.status_code == 200, "ZIP_HTTP")
                raw = bytearray()
                for chunk in response.iter_content(65536):
                    _check(len(raw) + len(chunk) <= MAX_ZIP, "ZIP_SIZE")
                    raw.extend(chunk)
                return raw
            finally:
                response.close()

    def require_absent(self, kernel_id):
        # Session status alone cannot rule out a saved, never-run notebook.
        from requests.exceptions import HTTPError
        from kagglesdk.kernels.types.kernels_api_service import ApiGetKernelRequest
        request = ApiGetKernelRequest()
        request.user_name, request.kernel_slug = kernel_id.split("/")
        with self.api.build_kaggle_client() as client:
            try:
                client.kernels.kernels_api_client.get_kernel(request)
            except HTTPError as error:
                if error.response is not None and error.response.status_code == 404:
                    return
                raise ProviderError("MIMO_KAGGLE_KERNEL_LOOKUP_UNCERTAIN") from None
        raise ProviderError("MIMO_KAGGLE_KERNEL_EXISTS")

    def kernel_metadata(self, kernel_id, version):
        from kagglesdk.kernels.types.kernels_api_service import ApiGetKernelRequest
        request = ApiGetKernelRequest()
        request.user_name, request.kernel_slug = kernel_id.split("/")
        request.version_label = f"v{version}"
        with self.api.build_kaggle_client() as client:
            return client.kernels.kernels_api_client.get_kernel(request).metadata


def _remote(sdk, slug, version):
    _check(sdk.owner == slug.split("/")[0], "ACCOUNT_MISMATCH")
    private, current = sdk.dataset(slug)
    _check(private is True and type(current) is int and current == version, "PRIVATE_VERSION_REQUIRED")
    response = sdk.api.quota_view()
    refresh = response.quota_refresh_time
    _check(isinstance(refresh, datetime), "QUOTA_REFRESH")
    if refresh.utcoffset() is None:
        refresh = refresh.replace(tzinfo=timezone.utc)
    _check(refresh > datetime.now(timezone.utc), "QUOTA_REFRESH")
    quota = response.gpu_quota
    used, total = quota.time_used, quota.total_time_allowed
    _check(isinstance(used, timedelta) and isinstance(total, timedelta)
           and timedelta() <= used < total <= timedelta(hours=30)
           and total - used >= timedelta(hours=1), "FREE_QUOTA_REQUIRED")
    return {"owner": sdk.owner, "remaining_seconds": int((total - used).total_seconds()),
            "dataset_version": current, "private": True}


def _metadata(folder, expected_id, slug, approval):
    _check(isinstance(approval, str) and DIGEST.fullmatch(approval), "APPROVAL_DIGEST")
    suffix = approval[7:23]
    _check(expected_id == slug.split("/")[0] + "/mel-mimo-" + suffix, "KERNEL_ID")
    folder = Path(folder)
    _check(not folder.is_symlink() and folder.is_dir()
           and {entry.name for entry in folder.iterdir()} == {"kernel-metadata.json", "main.py"}
           and all(f.is_file() and not f.is_symlink() for f in folder.iterdir()), "KERNEL_FILES")
    path = folder / "kernel-metadata.json"
    _check(0 < path.stat().st_size <= 65536 and (folder / "main.py").stat().st_size > 0, "KERNEL_FILES")
    def unique(pairs):
        obj = dict(pairs)
        _check(len(obj) == len(pairs), "DUPLICATE_METADATA")
        return obj
    meta = json.loads(path.read_bytes(), object_pairs_hook=unique)
    _check(meta == {"id": expected_id, "title": "MEL MiMo " + suffix, "code_file": "main.py",
                    "language": "python", "kernel_type": "script", "is_private": True, "enable_gpu": True,
                    "enable_internet": True, "machine_shape": "NvidiaTeslaT4", "dataset_sources": [slug],
                    "competition_sources": [], "kernel_sources": [], "model_sources": []}
           and all(meta[k] is True for k in ("is_private", "enable_gpu", "enable_internet")), "KERNEL_METADATA")


def _positive_id(obj, snake, camel):
    value = getattr(obj, snake, getattr(obj, camel, None))
    alias = getattr(obj, camel, value)
    _check(type(value) is int and value > 0 and type(alias) is int and alias == value, "KERNEL_IDENTITY")
    return value


def _result(result, expected_id):
    _check(result is not None and not result.error, "PUSH_ERROR")
    for field in ("invalidTags", "invalidDatasetSources", "invalidCompetitionSources",
                  "invalidKernelSources", "invalidModelSources", "invalid_tags", "invalid_dataset_sources",
                  "invalid_competition_sources", "invalid_kernel_sources", "invalid_model_sources"):
        _check(not getattr(result, field, None), "PUSH_INVALID_SOURCES")
    version = _positive_id(result, "version_number", "versionNumber")
    numeric_id = _positive_id(result, "kernel_id", "kernelId")
    _check(version == 1 and result.ref == expected_id
           and result.url in ("https://www.kaggle.com/code/" + expected_id,
                              "https://www.kaggle.com/" + expected_id), "PUSH_RECEIPT")
    return expected_id, version, numeric_id


class KaggleProvider:
    def __init__(self):
        self._ready = None
        self._submitted = None

    def preflight(self, receipt):
        self._ready = None
        self._submitted = None
        try:
            slug, version = _identity(receipt)
            sdk = _SDK()
            facts = _remote(sdk, slug, version)
            verify_dataset_zip(sdk.archive(slug, version), receipt)
            self._ready = (slug, version, receipt.get("approval_request_sha256"))
            return facts
        except ProviderError:
            raise
        except (Exception, SystemExit):
            raise ProviderError("MIMO_KAGGLE_PREFLIGHT_UNAVAILABLE") from None

    def push(self, folder, expected_id, *, before_push):
        # A failed or ambiguous operation consumes this preflight. The caller
        # must retain its durable reservation and reconcile before any retry.
        ready, self._ready = self._ready, None
        _check(ready is not None, "PREFLIGHT_REQUIRED")
        slug, version, approval = ready
        try:
            _metadata(folder, expected_id, slug, approval)
            sdk = _SDK()
            _remote(sdk, slug, version)
            sdk.require_absent(expected_id)
            _check(callable(before_push) and before_push() is True, "CLAIM_REQUIRED")
            # Kaggle's save API has no atomic create-only parameter. Never
            # retry this call or infer non-execution from a timeout.
            result = sdk.api.kernels_push(str(folder), timeout="3600", acc="NvidiaTeslaT4")
            self._submitted = _result(result, expected_id)
            return {"kernel_id": expected_id, "version": self._submitted[1]}
        except ProviderError:
            raise
        except (Exception, SystemExit):
            raise ProviderError("MIMO_KAGGLE_PUSH_UNCERTAIN") from None

    def status(self, kernel_id):
        try:
            if (not isinstance(kernel_id, str) or not SLUG.fullmatch(kernel_id)
                    or not self._submitted or kernel_id != self._submitted[0]):
                return "UNKNOWN"
            _, version, numeric_id = self._submitted
            sdk = _SDK()
            if sdk.owner != kernel_id.split("/")[0]:
                return "UNKNOWN"
            # CLI 2.2.6 translates /1 to version_label=v1. Never poll latest.
            response = sdk.api.kernels_status(f"{kernel_id}/{version}")
            state = response.status
            name = getattr(state, "name", state)
            if isinstance(name, str):
                name = name.upper().removeprefix("KERNELWORKERSTATUS.").removeprefix("KERNEL_WORKER_STATUS_")
                if name in {"COMPLETE", "ERROR", "CANCELLED"}:
                    # The SDK's status normally contains only status and failure_message.
                    # Reject any conflicting hints and require independent metadata.
                    if hasattr(response, "ref") and response.ref != kernel_id:
                        return "UNKNOWN"
                    for snake, camel, expected in (("kernel_id", "kernelId", numeric_id),
                                                   ("version_number", "versionNumber", version)):
                        if ((hasattr(response, snake) or hasattr(response, camel))
                                and _positive_id(response, snake, camel) != expected):
                            return "UNKNOWN"
                    meta = sdk.kernel_metadata(kernel_id, version)
                    if (meta.ref != kernel_id or meta.is_private is not True
                            or type(meta.id) is not int or meta.id != numeric_id
                            or _positive_id(meta, "current_version_number", "currentVersionNumber") != version):
                        return "UNKNOWN"
                    return name
                if name in {"PENDING", "QUEUED", "RUNNING", "STARTING", "INITIALIZING", "CANCEL_REQUESTED"}:
                    return "ACTIVE"
        except (Exception, SystemExit):
            pass
        return "UNKNOWN"
