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


## Update path hardening

The updater now rejects changed auxiliary payloads without an independently
approved release-manifest SHA-256. It checks each changed file against that
manifest before consent, after consent, and before replacing the installed
file. The approved hash must come from trusted release evidence, never from
the untrusted candidate directory itself.

The existing double-click launcher does not yet provision this independent
approval. Its resource-changing update path must therefore remain blocked
until a trusted release-evidence handoff is designed and qualified.
No production use is approved by this branch.

This addresses a distinct integrity weakness. It does not identify the cause
of Cloxer, establish malware clearance, or permit a quarantined executable to
be restored.


## Automated CI scan gate

The Windows release workflow now has a fail-closed Defender gate before it
uploads any package artifact. It refreshes Defender signatures, requires the
antivirus service, antivirus/antispyware, real-time and on-access protection,
rejects path or extension exclusions that could cover the package, scans both
the unpacked release stage and the exact final ZIP, and requires correlated
scan-start (1000) and scan-complete (1001) events. Cancelled scans (1002),
threat/remediation events, unavailable or stale signatures, or any file-hash
change during scanning block the artifact upload. Signed releases also
re-verify Authenticode on every executable and PowerShell file before the
scan. The sanitized scan receipt is retained beside the build artifacts.

This automated scan is necessary but does not close this incident. A clean
Defender result is not malware clearance, an Authenticode signature is not
malware clearance, and the independent source/build-provenance review above
is still required. The RELEASE HOLD remains in force until that separate
review and final signed-byte scan evidence are complete.
