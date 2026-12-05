# Companion Windows — Artifact Signing migration gate (mission 04)

Status: **DESIGN ONLY / NOT DEPLOYABLE**. This document does not authorize a signed release, modify production, or claim Azure provisioning. Base: `main` at `c4323e41a37b828bbedc419f451aed07212338b9`.

## Verified baseline

- `.github/workflows/windows-release-build.yml` requires owner-only `workflow_dispatch` from current `main` SHA for `signed_release=true`.
- The signed package path currently calls `scripts/build-windows-release.ps1 -Sign` and expects `MEL_WINDOWS_SIGNING_PFX_BASE64` and `MEL_WINDOWS_SIGNING_PFX_PASSWORD`.
- GitHub Actions run 47540084993 failed closed at `WINDOWS_SIGN_PFX_SECRET_MISSING`. Do **not** retry until a real signing provider is configured.
- The package verifies Authenticode for top-level `*.ps1` and `*.exe`, including `MEL-Companion.exe`; publishing checks source SHA, manifest, archive hash and `signed=true`.
- Existing unsigned 2.3.22 artifacts and installed engine are unaffected by this planning branch.

## Azure prerequisites — no placeholder values in production

1. Confirm the publisher's **current, eligible legal entity** and complete Azure Artifact Signing identity validation; do not assume any former company is still eligible.
2. Provision the Artifact Signing account and certificate profile, grant the service principal **Artifact Signing Certificate Profile Signer**, and set up GitHub-to-Entra federated credentials scoped to this repository and the authorized release context.
3. Configure GitHub environment protection and required reviewer(s) where appropriate. OIDC is not itself proof of owner approval; preserve the existing actor and exact-main-SHA checks.
4. Store the actual region endpoint, account name, certificate profile, Azure tenant/client/subscription identifiers in protected configuration. Do not invent these values.
5. Pin `azure/login` and `Azure/artifact-signing-action` to reviewed immutable commit SHAs in production, not floating tags.

## Implementation plan (separate reviewed PR)

1. Keep the existing unsigned PR build unchanged. Introduce a *provider-selectable*, fail-closed signing path only for owner-approved `signed_release`.
2. Split the signed build into **stage files -> sign -> verify -> regenerate manifest/hashes -> archive**. Do not sign after ZIP creation: Authenticode modifies bytes, invalidating hashes.
3. Sign exactly the distributed EXE and PowerShell scripts. The Microsoft action documents `exe,dll,msix` examples; **prove that the selected signing implementation supports `.ps1`** before enabling it. If not, implement an independently verified PowerShell Authenticode signing path; never silently omit scripts.
4. Use Windows runner and scoped `id-token: write` for the signing job only, Azure login OIDC and the region-matched Artifact Signing endpoint. Set SHA-256 digest and RFC3161 timestamp.
5. Verify `Get-AuthenticodeSignature` reports `Valid` for *every* required file, including `MEL-Companion.exe`. Fail on unsigned/missing/invalid files. Validate signer identity and expected certificate profile where possible.
6. Recalculate all file SHA-256 values **after** signing; rebuild `release-manifest.json`, ZIP and `.release.json`. Assert `signed=true` only after successful signing and verification.
7. Preserve existing exact-SHA, owner approval, CI, artifact provenance and GitHub Release checks. Do not bypass branch protections or publish unsigned fallback artifacts.

## Acceptance evidence required

- A PR proving the workflow and build-script refactor, including regression tests for missing Azure configuration, unauthorized actor, mismatched SHA, unsupported PS1 signing, invalid signature and altered manifest.
- A successful unsigned PR workflow; no credentials accessed during PR CI.
- A separately authorized, successful signed workflow on current `main`, with valid signatures on all EXE/PS1 files and matching archive/manifest hashes.
- A GitHub Release containing only verified signed artifacts, followed by an exclusive Windows installation slot and real post-install Companion tests.
- No `DONE` claim before the Windows machine confirms the installed build and receipts.

References:
- https://github.com/Azure/artifact-signing-action
- https://github.com/Azure/artifact-signing-action/blob/main/README.md
- https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/actions/runs/47540084993

## CI evidence — 2026-12-05

- Run `47560613384`: `contract` passed (23 steps), `package` passed (46 steps), including 54 native PowerShell engine cases and external-signing negative controls.
- The isolated self-signed Authenticode fixture failed by **five-minute timeout** after `AUTHENTICODE_FIXTURE:install-certificate` on hosted Windows Server 2025, before `AUTHENTICODE_FIXTURE:certificate-installed`. The exact blocked call (`My.Add` or `Root.Add`) cannot be distinguished from the available log. No EXE/PS1 positive signature result was produced.
- Commit `ae4b1bf` removes this flaky, certificate-store-mutating CI fixture; it does **not** disable release-signature checks or enable publication. The existing PFX path still fails closed when credentials are absent, and external-signing finalization still requires valid Authenticode on EXE/PS1.
- **Outstanding release gate:** obtain and qualify a real authorized code-signing provider/certificate and complete positive EXE+PS1 Authenticode, signer identity, timestamp, archive verification, and owner-approved installation evidence. A passing unsigned package CI is not evidence of a signed commercial release.
