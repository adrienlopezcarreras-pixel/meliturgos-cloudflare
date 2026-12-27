# FOUNDER-07 — archived delivered prepared snapshot

The archived JSON is byte-for-byte identical to `prepared/MEL-FOUNDER-07.json` on PR #4406 parent `f0c204f173ad2a4d6e22c86f7ee2209e1ddbc4d5` (Git blob `996e718c47f9f4fbe86f3fd5c07afc11c2f5ff5e`).

Both original target files were already byte-for-byte delivered on ancestor `a1f530213a3579faba57071fabf5af76bdeb9b8c`:
- `src/backup/restore-service.js` — blob `0579f00906e11542ff3747f2279d9c7fe17520c9`.
- `tests/restore-service.test.mjs` — blob `1cdb5ec4ffb0354ba8ea5542fee14dd6009cbdd3`.

The test file still matches; the live restore service has since advanced to blob `87994b5827b03333c268f961b1d59a1f7e34ba99`, with additional isolation and snapshot integrity guards and dedicated regression tests. The old package is no longer an executable proposal. Retiring it preserves those repairs and follows the precedent in `archive/prepared-superseded-20261204/README.md`. A future prepared proposal must be generated and reviewed against the current base, not replayed from this archive.

The archive changes no runtime source, regression test, roadmap acceptance, D1 record, permission, approval or release gate. It does not certify FOUNDER-07 or a production restore. Normal review and CI on the exact candidate remain mandatory.
