# MiMo bounded T4 experiment (not a production training authorization)

The existing one-step T4 pilot remains the default. A separate experimental
argument `--mimo-kaggle-multistep-consent ISOLATED_KAGGLE_T4_EXPERIMENT_ONLY`
allows 2–32 optimizer steps at rank <=16 and length <=512 only for the T4
FP16 experimental profile. The trainer requires real Kaggle-style mounted
inputs (corpus, eval, reviewed manifest) or their pinned exact bytes staged
in an owner-only /tmp/mel-mimo-* directory explicitly selected by the operator.
The checkpoint inventory and snapshot reside under /kaggle/input,
/kaggle/working or the private staging directory. A separate output under
/kaggle/working is required. The private staging path avoids retaining
corpus/full checkpoint as notebook outputs.
This path check is accident prevention: it does not attest platform,
privacy, provider quota, owner authorization or cost.

Each step must observe finite nonzero gradients, the preceding adapter
fingerprint, a contiguous step counter, a non-skipped optimizer update and
a changed finite FP32 LoRA fingerprint. The offline verifier checks the
entire sequence against a separately pinned plan. It never asserts physical
training, GPU authorization, provider identity, zero cost, runtime
compatibility or activation. The historical one-step proof continues to
require the exact historical trainer and verifier revision.

Before a live run: independently approve the exact private dataset version,
verify the pinned snapshot, provider identity and free quota, reserve a
single isolated job under STOP control, and run in the consented Kaggle
account only. Do not mount owner PC paths, publish a notebook or adapter,
or use paid capacity. This change does not dispatch a job, create a private
dataset, grant any authority, or change the legacy heartbeat. After a real
run: preserve the output, independently review a blinded comparison against
the base and existing holdout, reject regressions, and qualify runtime
equivalence separately. No automatic activation.
