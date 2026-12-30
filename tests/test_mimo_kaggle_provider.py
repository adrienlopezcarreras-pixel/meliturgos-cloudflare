"""Offline SDK contract and real ZIP checks. No account, upload or GPU."""
from contextlib import nullcontext
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import importlib.util
from io import BytesIO
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace as NS
import unittest
from unittest.mock import Mock, patch
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

SPEC = importlib.util.spec_from_file_location("provider", Path(__file__).resolve().parents[1] /
                                             "scripts" / "mimo_kaggle_provider.py")
P = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(P)
FILES = {"train.jsonl": b"private train fixture", "eval.jsonl": b"private eval fixture", "manifest.json": b"{}"}
SLUG = "owner/verified-data"
KERNEL = "owner/mel-mimo-" + "a" * 16


def archive(files=None, link=False):
    stream = BytesIO()
    with ZipFile(stream, "w", compression=ZIP_DEFLATED) as z:
        for name, data in (FILES if files is None else files).items():
            entry = ZipInfo(name)
            if link and name == "manifest.json":
                entry.external_attr = 0o120777 << 16
            z.writestr(entry, data, compress_type=ZIP_DEFLATED)
    return stream.getvalue()


class TestProvider(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.folder = Path(self.tmp.name)
        (self.folder / "main.py").write_text("print('synthetic')\n")
        self.meta = {"id": KERNEL, "title": "MEL MiMo " + "a" * 16, "code_file": "main.py",
                     "language": "python", "kernel_type": "script", "is_private": True, "enable_gpu": True,
                     "enable_internet": True, "machine_shape": "NvidiaTeslaT4", "dataset_sources": [SLUG],
                     "competition_sources": [], "kernel_sources": [], "model_sources": []}
        self.write_meta(self.meta)
        self.receipt = {"dataset_slug": SLUG, "dataset_version": 2, "approval_request_sha256": "sha256:" + "a"*64,
                        **{P.FILES[name]: "sha256:" + sha256(data).hexdigest() for name, data in FILES.items()}}
        self.api = Mock()
        self.gpu = NS(time_used=timedelta(hours=1, microseconds=1), total_time_allowed=timedelta(hours=30))
        self.quota = NS(gpu_quota=self.gpu, quota_refresh_time=datetime.now(timezone.utc) + timedelta(days=1))
        self.api.quota_view.return_value = self.quota
        self.api.kernels_push.return_value = NS(ref=KERNEL, url="https://www.kaggle.com/code/" + KERNEL,
                                               kernel_id=417, versionNumber=1, error="", invalidDatasetSources=[])
        self.sdk = NS(owner="owner", api=self.api, dataset=Mock(return_value=(True,2)),
                      archive=Mock(return_value=archive()), require_absent=Mock(),
                      kernel_metadata=Mock(return_value=NS(id=417, ref=KERNEL,
                                                          current_version_number=1, is_private=True)))
        self.factory = patch.object(P, "_SDK", return_value=self.sdk)
        self.factory.start()
        self.addCleanup(self.factory.stop)
        self.provider = P.KaggleProvider()

    def write_meta(self, data):
        (self.folder / "kernel-metadata.json").write_text(json.dumps(data))

    def test_exact_private_zip_quota_then_single_push(self):
        self.assertEqual(self.provider.preflight(self.receipt), {
            "owner":"owner", "remaining_seconds":104399, "dataset_version":2, "private":True})
        self.sdk.archive.assert_called_once_with(SLUG,2)
        self.api.kernels_push.assert_not_called()
        self.assertEqual(self.provider.push(self.folder, KERNEL, before_push=lambda: True), {"kernel_id":KERNEL,"version":1})
        self.sdk.require_absent.assert_called_once_with(KERNEL)
        self.api.kernels_push.assert_called_once_with(str(self.folder),timeout="3600",acc="NvidiaTeslaT4")
        with self.assertRaisesRegex(P.ProviderError,"PREFLIGHT_REQUIRED"):
            self.provider.push(self.folder,KERNEL, before_push=lambda: True)
        self.assertEqual(self.api.quota_view.call_count,2)

    def test_requires_fresh_final_claim_after_existence_check(self):
        self.provider.preflight(self.receipt)
        def stopped():
            self.sdk.require_absent.assert_called_once_with(KERNEL)
            return False
        with self.assertRaisesRegex(P.ProviderError,'CLAIM_REQUIRED'):
            self.provider.push(self.folder,KERNEL,before_push=stopped)
        self.api.kernels_push.assert_not_called()

    def test_declines_wrong_owner_nonprivate_wrong_or_boolean_version_before_download(self):
        for owner, private, version in [("other",True,2),("owner",False,2),("owner",1,2),("owner",True,1),
                                        ("owner",True,True),("owner",True,3)]:
            self.sdk.owner = owner
            self.sdk.dataset.return_value = private,version
            with self.assertRaises(P.ProviderError):
                self.provider.preflight(self.receipt)
        self.sdk.archive.assert_not_called()
        self.api.kernels_push.assert_not_called()

    def test_quota_fails_closed_for_under_one_hour_extended_negative_missing_or_expired(self):
        for used,total in [(29.1,30),(0,31),(-1,30),(2,1)]:
            self.gpu.time_used, self.gpu.total_time_allowed = timedelta(hours=used), timedelta(hours=total)
            with self.assertRaisesRegex(P.ProviderError,"FREE_QUOTA_REQUIRED"):
                self.provider.preflight(self.receipt)
        self.gpu.time_used, self.gpu.total_time_allowed = timedelta(hours=29), timedelta(hours=30)
        self.assertEqual(self.provider.preflight(self.receipt)["remaining_seconds"],3600)
        for refresh in (None, datetime.now(timezone.utc) - timedelta(days=1)):
            self.quota.quota_refresh_time = refresh
            with self.assertRaisesRegex(P.ProviderError,"QUOTA_REFRESH"):
                self.provider.preflight(self.receipt)
        with self.assertRaisesRegex(P.ProviderError,"PREFLIGHT_REQUIRED"):
            self.provider.push(self.folder,KERNEL, before_push=lambda: True)

    def test_rejects_bad_zip_missing_extra_paths_symlink_or_tampered_bytes(self):
        bad = [b"invalid", archive({}), archive({**FILES,"../secret":b"hidden"}),
               archive({**FILES,"manifest.json":b"plain text"}), archive(link=True)]
        for raw in bad:
            self.sdk.archive.return_value = raw
            with self.assertRaisesRegex(P.ProviderError,"ZIP_"):
                self.provider.preflight(self.receipt)
        self.api.kernels_push.assert_not_called()

    def test_before_push_rechecks_ownership_quota_version_and_absence(self):
        for field in ("owner","quota","dataset","exists","uncertain"):
            self.sdk.owner = "owner"
            self.sdk.dataset.return_value = True,2
            self.sdk.require_absent.side_effect = None
            self.gpu.time_used = timedelta(hours=1)
            self.provider.preflight(self.receipt)
            if field == "owner": self.sdk.owner = "other"
            if field == "quota": self.gpu.time_used = timedelta(hours=30)
            if field == "dataset": self.sdk.dataset.return_value = True,3
            if field == "exists": self.sdk.require_absent.side_effect = P.ProviderError("MIMO_KAGGLE_KERNEL_EXISTS")
            if field == "uncertain": self.sdk.require_absent.side_effect = TimeoutError("sensitive text")
            with self.assertRaises(P.ProviderError) as err:
                self.provider.push(self.folder,KERNEL, before_push=lambda: True)
            self.assertNotIn("sensitive", str(err.exception))
        self.api.kernels_push.assert_not_called()

    def test_refuses_metadata_redirection_public_numeric_flags_and_legacy_id(self):
        for key, value in [("id_no",12),("id","owner/other"),("is_private",False),("is_private",1),
                           ("code_file","../other.py"),("dataset_sources",["owner/other"]),
                           ("kernel_sources",["owner/main"]),("machine_shape","paid")]:
            self.write_meta({**self.meta,key:value})
            self.provider.preflight(self.receipt)
            with self.assertRaisesRegex(P.ProviderError,"KERNEL_METADATA"):
                self.provider.push(self.folder,KERNEL, before_push=lambda: True)
        self.api.kernels_push.assert_not_called()

    def test_bad_reply_or_uncertain_transport_is_never_retried(self):
        good = vars(self.api.kernels_push.return_value)
        for change in ({"ref":"owner/other"},{"versionNumber":2},{"versionNumber":True},
                       {"kernel_id":None},{"kernel_id":0},{"kernel_id":-1},{"kernel_id":True},
                       {"kernel_id":"417"},{"kernelId":418},{"version_number":2},
                       {"url":"https://other.invalid/"+KERNEL},{"error":"not accepted"},
                       {"invalidDatasetSources":[SLUG]}, {"invalidModelSources":["model"]}, None):
            self.api.kernels_push.reset_mock()
            if change is not None:
                self.api.kernels_push.return_value = NS(**{**good,**change})
            else:
                self.api.kernels_push.side_effect = TimeoutError("private token")
            self.provider.preflight(self.receipt)
            with self.assertRaises(P.ProviderError) as err:
                self.provider.push(self.folder,KERNEL, before_push=lambda: True)
            self.assertNotIn("private token",str(err.exception))
            with self.assertRaisesRegex(P.ProviderError,"PREFLIGHT_REQUIRED"):
                self.provider.push(self.folder,KERNEL, before_push=lambda: True)
            self.api.kernels_push.assert_called_once()

    def test_status_returns_only_known_states_and_no_untrusted_message(self):
        self.assertEqual(self.provider.status(KERNEL), "UNKNOWN")
        self.api.kernels_status.assert_not_called()
        self.provider.preflight(self.receipt)
        self.provider.push(self.folder, KERNEL, before_push=lambda: True)
        for raw, expected in [("complete","COMPLETE"),("CANCELLED","CANCELLED"),("ERROR","ERROR"),
                    (NS(name="RUNNING"),"ACTIVE"),("KernelWorkerStatus.QUEUED","ACTIVE"),
                    ("KERNEL_WORKER_STATUS_COMPLETE","COMPLETE"),("idle","UNKNOWN"),(None,"UNKNOWN")]:
            self.api.kernels_status.return_value = NS(status=raw)
            self.assertEqual(self.provider.status(KERNEL),expected)
            self.api.kernels_status.assert_called_with(KERNEL + "/1")
        self.sdk.kernel_metadata.assert_called_with(KERNEL, 1)
        self.api.kernels_status.side_effect = TimeoutError("private")
        self.assertEqual(self.provider.status(KERNEL),"UNKNOWN")
        self.assertEqual(self.provider.status("someone/other"),"UNKNOWN")

    def test_terminal_status_requires_the_same_private_kernel_and_version(self):
        self.provider.preflight(self.receipt)
        self.provider.push(self.folder, KERNEL, before_push=lambda: True)
        self.assertEqual(self.provider.status("owner/other"), "UNKNOWN")
        self.api.kernels_status.assert_not_called()
        good = vars(self.sdk.kernel_metadata.return_value)
        for state in ("COMPLETE", "ERROR", "CANCELLED"):
            self.api.kernels_status.return_value = NS(status=state)
            for change in (None, {}, {"id":418}, {"id":True}, {"id":417.0}, {"ref":"owner/other"},
                           {"id":None}, {"ref":None}, {"current_version_number":None}, {"currentVersionNumber":2},
                           {"current_version_number":2}, {"current_version_number":True},
                           {"current_version_number":0}, {"is_private":False}, {"is_private":1}):
                with self.subTest(state=state, change=change):
                    self.sdk.kernel_metadata.return_value = NS(**{**good, **change}) if change else change
                    self.assertEqual(self.provider.status(KERNEL), "UNKNOWN")
        self.sdk.kernel_metadata.return_value = NS(**good)
        for change in ({"versionNumber":2},{"version_number":True},{"ref":"owner/other"},{"kernel_id":418}):
            self.api.kernels_status.return_value = NS(status="COMPLETE", **change)
            self.assertEqual(self.provider.status(KERNEL), "UNKNOWN")
        self.api.kernels_status.return_value = NS(status="COMPLETE")
        self.sdk.kernel_metadata.side_effect = TimeoutError("private")
        self.assertEqual(self.provider.status(KERNEL), "UNKNOWN")
        self.api.kernels_push.assert_called_once()


class TestSdkContract(unittest.TestCase):
    def setUp(self):
        class HttpError(Exception):
            def __init__(self,status):
                self.response = NS(status_code=status)
        self.http = HttpError
        self.client = NS(datasets=NS(dataset_api_client=Mock()),kernels=NS(kernels_api_client=Mock()))
        self.api = Mock(CONFIG_NAME_TOKEN="token",CONFIG_NAME_USER="username",
                        config_values={"token":"fictional-test-value","username":"owner"})
        self.api.build_kaggle_client.side_effect = lambda:nullcontext(self.client)
        credentials = Mock()
        credentials.return_value.introspect.return_value = "owner"
        self.modules = {"requests.exceptions":NS(HTTPError=HttpError),"kaggle":NS(KaggleApi=Mock(return_value=self.api)),
            "kagglesdk.kaggle_client":NS(KaggleClient=Mock(return_value=nullcontext(self.client))),
            "kagglesdk.kaggle_creds":NS(KaggleCredentials=credentials),
            "kagglesdk.kernels.types.kernels_api_service":NS(ApiGetKernelRequest=NS),
            "kagglesdk.datasets.types.dataset_api_service":NS(ApiGetDatasetRequest=NS,
                ApiGetDatasetMetadataRequest=NS,ApiDownloadDatasetRequest=NS)}
        for scope in (patch.dict("sys.modules",self.modules),patch("importlib.metadata.version",return_value=P.CLI_VERSION),
                      patch.dict("os.environ",{"KAGGLE_API_TOKEN":"fictional-test-value"},clear=True)):
            scope.start()
            self.addCleanup(scope.stop)
        self.sdk = P._SDK()

    def test_introspection_and_actual_api_token_must_match(self):
        self.api.config_values["token"]="other"
        with self.assertRaisesRegex(P.ProviderError,"ACCOUNT_MISMATCH"):
            P._SDK()

    def test_only_real_sdk_not_found_allows_new_kernel(self):
        lookup = self.client.kernels.kernels_api_client.get_kernel
        with self.assertRaisesRegex(P.ProviderError,"KERNEL_EXISTS"):
            self.sdk.require_absent(KERNEL)
        for status in (401,403,429,500):
            lookup.side_effect = self.http(status)
            with self.assertRaisesRegex(P.ProviderError,"LOOKUP_UNCERTAIN"):
                self.sdk.require_absent(KERNEL)
        lookup.side_effect = self.http(404)
        self.sdk.require_absent(KERNEL)
        self.assertEqual(lookup.call_args.args[0].user_name,"owner")

    def test_sdk_pins_metadata_lookup_to_the_submitted_version(self):
        lookup = self.client.kernels.kernels_api_client.get_kernel
        meta = NS(id=417, ref=KERNEL, current_version_number=1, is_private=True)
        lookup.return_value = NS(metadata=meta)
        self.assertIs(self.sdk.kernel_metadata(KERNEL, 1), meta)
        req = lookup.call_args.args[0]
        self.assertEqual((req.user_name, req.kernel_slug, req.version_label),
                         ("owner", KERNEL.split("/")[1], "v1"))

    def test_sdk_pins_archive_request_version_and_closes_response(self):
        api = self.client.datasets.dataset_api_client
        api.get_dataset.return_value = NS(ref=SLUG,is_private=True,current_version_number=2)
        self.assertEqual(self.sdk.dataset(SLUG),(True,2))
        response = Mock(status_code=200)
        response.iter_content.return_value = [b"part",b"two"]
        api.download_dataset.return_value = response
        self.assertEqual(self.sdk.archive(SLUG,2),b"parttwo")
        self.assertEqual(api.download_dataset.call_args.args[0].dataset_version_number,2)
        response.close.assert_called_once()
        api.get_dataset.return_value.ref = "other/dataset"
        with self.assertRaisesRegex(P.ProviderError,"DATASET_OWNER"):
            self.sdk.dataset(SLUG)


if __name__ == "__main__":
    unittest.main()
