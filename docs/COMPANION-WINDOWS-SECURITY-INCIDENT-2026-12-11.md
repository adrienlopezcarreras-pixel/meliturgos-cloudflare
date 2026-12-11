# Companion Windows — security incident containment

Status: RELEASE HOLD — malware detection not resolved.

A Windows endpoint reported Trojan:Win32/Cloxer on an installed Companion executable and a reference copy. Do not assume a false positive, reuse quarantined files, suppress Defender, add exclusions, or sign a replacement solely because its bytes match a manifest.

## Independent qualification

1. Preserve existing incident logs locally; obtain the exact artifact provenance and hashes from trusted build records, not by restoring quarantined files.
2. Review the exact release commit, source changes, embedded engine, build scripts, toolchain provenance and dependency lockfiles. Review all privileged actions, process launches, update mechanisms, and access controls. Verify the source tree against an independently approved commit.
3. Build only in an isolated disposable Windows environment with no production credentials or network access to production endpoints. Do not launch an unqualified artifact.
4. Verify the complete candidate inventory, Authenticode identity and SHA-256 against independent build records. A successful signature or matching hash is not malware clearance.
5. Scan the exact final artifact using a fully operational, up-to-date Defender instance. Retain the completed scan evidence and relevant event records. Missing evidence, unavailable protection, or any malware detection is a release blocker. A clean scan is necessary but not sufficient.
6. Obtain independent security review of the source and build provenance before approving a release. Recheck final signed bytes. No production publication or installation before review.

The Microsoft submission process can run in parallel; it is not a substitute for source review or a prerequisite for starting local incident analysis.

This record does not certify any binary, approve a release, or change deployment state.
