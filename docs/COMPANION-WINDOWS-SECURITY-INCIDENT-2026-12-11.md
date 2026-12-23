# Companion Windows — security incident containment

Status: HISTORICAL INCIDENT — owner reports vendor false-positive confirmation; no blanket hold on unrelated development or server deployments. Windows artifacts remain subject to release-specific qualification.

A Windows endpoint previously reported Trojan:Win32/Cloxer on an installed Companion executable and a reference copy. On 2026-12-21 the owner reported vendor confirmation that the historical detection was a false positive; no written vendor disposition was reviewed here. This historical alert is not a new finding against a different version and does not by itself block unrelated work. Do not reuse quarantined files, suppress Defender, add exclusions, or sign a replacement solely because its bytes match a manifest.

## Independent qualification

1. Preserve existing incident logs locally; obtain the exact artifact provenance and hashes from trusted build records, not by restoring quarantined files.
2. Review the exact release commit, source changes, embedded engine, build scripts, toolchain provenance and dependency lockfiles. Review all privileged actions, process launches, update mechanisms, and access controls. Verify the source tree against an independently approved commit.
3. Build only in an isolated disposable Windows environment with no production credentials or network access to production endpoints. Do not launch an unqualified artifact.
4. Verify the complete candidate inventory, Authenticode identity and SHA-256 against independent build records. A successful signature or matching hash is not malware clearance.
5. An independent scan of the exact final artifact is recommended. A clean scan is not sufficient to establish safety.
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

The owner removed the Defender gate from the Windows release workflow. The
workflow no longer produces Defender scan receipts or proves that the final
package is malware-free. Authenticode and provenance checks remain separate.
This increases the risk of publishing an undetected malicious artifact; the
historical false-positive report does not establish safety for later builds.
