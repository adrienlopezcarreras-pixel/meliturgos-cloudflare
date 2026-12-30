"""One private, approved, metered Kaggle cycle. No raw-data upload, no activation."""
import base64
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request

from mimo_kaggle_kernel import build_kernel, HOLDOUT

spec = importlib.util.spec_from_file_location('bundle', Path(__file__).with_name('build-mimo-feedback-bundle.py'))
bundle = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bundle)
require = bundle.require
ENDPOINT = 'https://meliturgos.adrien-lopezcarreras.workers.dev/api/internal/mimo-kaggle-cycle'


def verified_receipt(raw, signature, public_key, expected_key, expected_request):
    """Verify the exact packager request again on the trusted runner."""
    require(0 < len(raw) <= 32768 and 0 < len(public_key) <= 4096 and 0 < len(signature) <= 1024
            and bundle.sha(public_key) == expected_key and bundle.sha(raw) == expected_request,
            'MIMO_CYCLE_PINS')
    request = bundle.object_load(raw)
    require(raw == bundle.canonical(request) and request.get('schema') == 'mel.mimo-feedback-bundle-authorization/v1'
            and request.get('purpose') == 'PRIVATE_KAGGLE_TRAINING_ONLY'
            and request.get('scope') == {'independent_review_required': True, 'license_and_privacy_review_required': True,
                                        'no_paid_compute': True, 'no_activation': True}
            and all(value is True for value in request['scope'].values()), 'MIMO_CYCLE_SCOPE')
    with tempfile.TemporaryDirectory() as tmp:
        key, sig = Path(tmp)/'public.pem', Path(tmp)/'approval.sig'
        key.write_bytes(public_key)
        sig.write_bytes(signature)
        check = subprocess.run(['openssl','dgst','-sha256','-verify',str(key),'-signature',str(sig)],
                               input=raw,capture_output=True,timeout=10)
        require(check.returncode == 0, 'MIMO_CYCLE_SIGNATURE')
    draft = request['draft_manifest']
    final = dict(draft, license_review_passed=True, training_authorized_by_task=True)
    require(draft.get('schema') == 'mel.mimo-feedback-training-manifest/v1'
            and draft.get('training_authorized_by_task') is False and draft.get('production_qualified') is False
            and draft.get('license_review_passed') is False and draft.get('eval_license_review_passed') is True
            and draft.get('external_holdout_count') == 48
            and draft.get('external_holdout_sha256') == request['holdout_sha256'] == HOLDOUT
            and draft.get('feedback_lineage_sha256') == request['lineage_sha256']
            and all(bundle.SHA.fullmatch(request[k]) for k in ('dataset_sha256','eval_dataset_sha256','lessons_sha256',
                      'base_manifest_sha256','lineage_sha256','manifest_sha256'))
            and all(draft[k] == request[k] for k in ('dataset_sha256','eval_dataset_sha256'))
            and bundle.sha(bundle.canonical(final)) == request['manifest_sha256']
            and type(request['new_verified_examples']) is int and 20 <= request['new_verified_examples'] <= 100
            and type(request['kaggle_dataset_version']) is int and request['kaggle_dataset_version'] > 0
            and re.fullmatch(r'[a-z0-9_-]{1,64}/[a-z0-9_-]{1,100}',request['kaggle_dataset_slug']),
            'MIMO_CYCLE_BINDING')
    return {'status':'INDEPENDENTLY_REVIEWED_PRIVATE_BUNDLE','platform':'KAGGLE',
            'dataset_slug':request['kaggle_dataset_slug'],'dataset_version':request['kaggle_dataset_version'],
            'manifest_sha256':request['manifest_sha256'],'dataset_sha256':request['dataset_sha256'],
            'eval_dataset_sha256':request['eval_dataset_sha256'],'holdout_sha256':HOLDOUT,
            'new_verified_examples':request['new_verified_examples'],'independent_review_verified':True,
            'private_export_authorized':True,'holdout_separate':True,'training_authorized':True,
            'zero_cost_only':True,'activation_authorized':False,'approval_request_sha256':expected_request,
            'review_key_sha256':expected_key}, request['lessons_sha256']


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def worker(body):
    opener = urllib.request.build_opener(NoRedirect())
    endpoint = os.environ['ACTIONS_ID_TOKEN_REQUEST_URL']
    url = urllib.parse.urlsplit(endpoint)
    require(url.scheme == 'https' and url.hostname and url.hostname.endswith('.actions.githubusercontent.com')
            and not url.username and not url.password and not url.fragment, 'MIMO_OIDC_ORIGIN')
    oidc = urllib.request.Request(endpoint + ('&' if url.query else '?') + 'audience=mel-mimo-kaggle-v1',
        headers={'Authorization':'Bearer '+os.environ['ACTIONS_ID_TOKEN_REQUEST_TOKEN']})
    with opener.open(oidc, timeout=15) as response:
        token = json.loads(response.read(32768))['value']
    request = urllib.request.Request(ENDPOINT, data=bundle.canonical(body),
        headers={'Content-Type':'application/json','x-mel-github-oidc':token})
    with opener.open(request,timeout=30) as response:
        return json.loads(response.read(8192))


def dispatch(*, provider, record, receipt, lessons_sha, draft_id, owner, source_sha, clock=time.time,
             wait=time.sleep, max_polls=85):
    require(re.fullmatch(r'mimo-daily-draft:[a-f0-9]{64}',draft_id) and bundle.SHA.fullmatch(lessons_sha),
            'MIMO_CYCLE_DRAFT')
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)/'kernel'
        built = build_kernel(receipt=receipt,source_sha=source_sha,owner=owner,output=folder)
        kid = built['kernel_id']
        observed = int(clock()*1000)
        info = provider.preflight(receipt)
        require(info['owner'] == owner and info['private'] is True
                and type(info['dataset_version']) is int and info['dataset_version'] == receipt['dataset_version']
                and type(info['remaining_seconds']) is int and 3600 <= info['remaining_seconds'] <= 108000,
                'MIMO_CYCLE_PROVIDER')
        def observe(action, expected, **fields):
            outcome = record({'action':action,'kernel_id':kid,**fields})
            require(outcome.get('ok') is True and outcome.get('status') == expected
                    and outcome.get('activation_authorized') is False, 'MIMO_CYCLE_RESERVATION_OR_STATE')
        observe('RESERVE','RESERVED',draft_id=draft_id,lessons_sha256=lessons_sha,bundle=receipt,
                dataset_version=info['dataset_version'],remaining_seconds=info['remaining_seconds'],
                private=True,observed_at=observed)
        # From reservation onward an uncertain response is never retried.
        require(0 <= int(clock()*1000)-observed <= 120000, 'MIMO_CYCLE_PROVIDER_STALE')
        claimed = False
        def claim():
            nonlocal claimed
            require(not claimed and 0 <= int(clock()*1000)-observed <= 120000, 'MIMO_CYCLE_PROVIDER_STALE')
            for name, field in [('main.py','code_sha256'), ('kernel-metadata.json','metadata_sha256')]:
                path = folder / name
                require(not path.is_symlink() and path.is_file() and bundle.sha(path.read_bytes()) == built[field],
                        'MIMO_CYCLE_KERNEL_CHANGED')
            observe('CLAIM','CLAIMED')
            require(0 <= int(clock()*1000)-observed <= 120000, 'MIMO_CYCLE_PROVIDER_STALE')
            claimed = True
            return True
        pushed = provider.push(folder,kid,before_push=claim)
        require(claimed, 'MIMO_CYCLE_CLAIM_REQUIRED')
        require(pushed['kernel_id'] == kid and type(pushed['version']) is int and pushed['version'] == 1,
                'MIMO_CYCLE_SUBMISSION_UNCERTAIN')
        observe('SUBMITTED','SUBMITTED')
        for _ in range(max_polls):
            wait(45)
            status = provider.status(kid)
            if status in ('COMPLETE','ERROR','CANCELLED'):
                observe(status,status)
                require(status=='COMPLETE','MIMO_CYCLE_UNSUCCESSFUL')
                return {'status':'MIMO_PROVIDER_COMPLETE_UNVERIFIED','source_sha':source_sha,
                        'training_verified':False,'activation_authorized':False}
        raise RuntimeError('MIMO_CYCLE_RECONCILIATION_REQUIRED')


def main():
    e = os.environ
    require(e.get('GITHUB_ACTIONS')=='true' and e.get('GITHUB_REF')=='refs/heads/main'
            and e.get('GITHUB_REPOSITORY')=='adrienlopezcarreras-pixel/meliturgos-cloudflare'
            and e.get('GITHUB_EVENT_NAME') in ('workflow_dispatch','schedule')
            and e.get('GITHUB_RUN_ATTEMPT')=='1' and e.get('MEL_MIMO_KAGGLE_ENABLED')=='true'
            and e['GITHUB_SHA']==e['MEL_MIMO_KAGGLE_SOURCE_SHA'] and bundle.GIT.fullmatch(e['GITHUB_SHA']),
            'MIMO_CYCLE_CONTEXT')
    def decode(name):
        return base64.b64decode(e[name],validate=True)
    receipt, lessons = verified_receipt(decode('MIMO_REQUEST_B64'),decode('MIMO_SIGNATURE_B64'),
         decode('MIMO_BUNDLE_PUBLIC_PEM_B64'),e['MEL_MIMO_KAGGLE_BUNDLE_KEY_SHA256'],e['MIMO_APPROVAL_SHA256'])
    from mimo_kaggle_provider import KaggleProvider
    outcome = dispatch(provider=KaggleProvider(),record=worker,receipt=receipt,lessons_sha=lessons,
                       draft_id=e['MIMO_DRAFT_ID'],owner=e['MEL_MIMO_KAGGLE_OWNER'],source_sha=e['GITHUB_SHA'])
    print(json.dumps(outcome,sort_keys=True))


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        # Never print provider responses, URLs, credentials or signed input.
        message = str(exc)
        sys.exit(message if re.fullmatch(r'MIMO_[A-Z0-9_]{2,100}',message) else 'MIMO_CYCLE_RECONCILIATION_REQUIRED')
