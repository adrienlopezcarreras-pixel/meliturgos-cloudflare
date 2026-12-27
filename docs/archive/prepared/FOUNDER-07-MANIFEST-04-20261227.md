# FOUNDER-07 — archived delivered prepared snapshot

The archived JSON is byte-for-byte identical to `prepared/MEL-FOUNDER-07.json` on PR #4406 parent `f0c204f173ad2a4d6e22c86f7ee2209e1ddbc4d5` (Git blob `996e718c47f9f4fbe86f3fd5c07afc11c2f5ff5e`).

Both original target files were already byte-for-byte delivered on ancestor `a1f530213a3579faba57071fabf5af76bdeb9b8c`:
- `src/backup/restore-service.js` — blob `0579f00906e11542ff3747f2279d9c7fe17520c9`.
- `tests/restore-service.test.mjs` — blob `1cdb5ec4ffb0354ba8ea5542fee14dd6009cbdd3`.

The test file still matches; the live restore service has since advanced to blob `87994b5827b03333c268f961b1d59a1f7e34ba99`, with additional isolation and snapshot integrity guards and dedicated regression tests. The old package is no longer an executable proposal. Retiring it preserves those repairs and follows the precedent in `archive/prepared-superseded-20261204/README.md`. A future prepared proposal must be generated and reviewed against the current base, not replayed from this archive.

The archive changes no runtime source, regression test, roadmap acceptance, D1 record, permission, approval or release gate. It does not certify FOUNDER-07 or a production restore. Normal review and CI on the exact candidate remain mandatory.

## MANIFEST-04 and common archival paths

On the same ancestor `a1f530213a3579faba57071fabf5af76bdeb9b8c`, every target of `prepared/MEL-MANIFEST-04.json` was also already delivered byte-for-byte:
- `src/backup/system-backup-runtime.js` — blob `85feb2ae0fe22338f933a113e8da9bb22eaac2db`; live blob `999b15591343cda6479c0c5c4f969818230b6250`.
- `src/backup/restore-service.js` — blob `0579f00906e11542ff3747f2279d9c7fe17520c9`; live blob `87994b5827b03333c268f961b1d59a1f7e34ba99`.
- `tests/predeploy-d1-restore-proof.test.mjs` — unchanged blob `78ac182dd12bad079e17cd7410755355ac2f1a45`.

The MANIFEST-04 archive retains original Git blob `6883f0db8ebec23074ca030ae5d36c45c5ee7e38`. Both archives use the identical paths and blobs already selected by PR #4412 HEAD `8e1a48a839427849ab2fb709c8b8f3e0ed15345f`: `docs/archive/prepared/MEL-FOUNDER-07.json` and `docs/archive/prepared/MEL-MANIFEST-04.json`. This replaces the provisional FOUNDER-07 archive location from PR #4406 `d7beb5c311b64f728b89f530e5f018529eb1963c` to avoid a divergent rename on integration. Neither archive is an active package or independent proof of operational recovery.
