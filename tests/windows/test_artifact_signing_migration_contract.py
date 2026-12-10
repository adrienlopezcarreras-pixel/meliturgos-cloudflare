#!/usr/bin/env python3
"""Read-only contract for Companion signing migration. No credentials, signing or release."""
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[2]
BUILD = ROOT / "scripts/build-windows-release.ps1"
SIGN = ROOT / "scripts/sign-windows-release.ps1"
WORKFLOW = ROOT / ".github/workflows/windows-release-build.yml"


class SigningMigrationBaseline(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.build = BUILD.read_text(encoding="utf-8-sig")
        cls.sign = SIGN.read_text(encoding="utf-8-sig")
        cls.workflow = WORKFLOW.read_text(encoding="utf-8-sig")

    def test_owner_gate_precedes_signing_secrets(self):
        w = self.workflow
        owner = w.index("Authorize signed release before accessing signing secrets")
        secrets = w.index("Require signing secrets for signed release")
        self.assertLess(owner, secrets)
        self.assertIn("WINDOWS_SIGN_OWNER_APPROVAL_REQUIRED", w[owner:secrets])
        self.assertIn("WINDOWS_SIGN_CURRENT_MAIN_SHA_REQUIRED", w[owner:secrets])

    def test_build_signs_before_manifest_and_archive(self):
        b = self.build
        signing = b.index('if ($Sign) {')
        manifest = b.index('$manifestFiles = @()')
        archive = b.index('$zipStream = [IO.File]::Open(')
        self.assertLess(signing, manifest)
        self.assertLess(manifest, archive)
        self.assertIn('signed = [bool]($Sign -or $FinalizeExternalSigning)', b)

    def test_pfx_path_fails_closed(self):
        b = self.build
        self.assertIn('WINDOWS_SIGN_PFX_MISSING', b)
        self.assertIn('WINDOWS_SIGN_PASSWORD_MISSING', b)
        self.assertIn('sign-windows-release.ps1', b)
        w = self.workflow
        self.assertIn('WINDOWS_SIGN_PFX_SECRET_MISSING', w)
        self.assertIn('WINDOWS_SIGN_PASSWORD_SECRET_MISSING', w)

    def test_exe_and_ps1_signature_verification(self):
        s = self.sign
        w = self.workflow
        for ext in ("*.ps1", "*.exe"):
            self.assertIn(ext, s)
            self.assertIn(ext, w)
        self.assertIn("MEL-Companion.exe", w)
        self.assertIn("Get-AuthenticodeSignature", w)
        self.assertIn("WINDOWS_RELEASE_SIGNATURE_INVALID", w)

    def test_pfx_signer_is_pinned_before_private_key_use(self):
        s, b, w = self.sign, self.build, self.workflow
        self.assertIn("ExpectedSignerThumbprint", s)
        self.assertLess(s.index("WINDOWS_SIGN_UNEXPECTED_SIGNER"), s.index("Set-AuthenticodeSignature"))
        self.assertIn("WINDOWS_SIGN_CODE_SIGNING_EKU_REQUIRED", s)
        self.assertIn("WINDOWS_SIGN_CERTIFICATE_TIME_INVALID", s)
        self.assertIn("WINDOWS_SIGN_POST_VERIFY_FAILED", s)
        self.assertNotIn("WriteAllBytes", s)
        self.assertNotIn("::Exportable", s)
        self.assertIn("[Array]::Clear", s)
        self.assertIn("-ExpectedSignerThumbprint $ExpectedSignerThumbprint", b)
        self.assertIn("-ExpectedSignerThumbprint $env:APPROVED_SIGNER", w)
        self.assertIn("WINDOWS_SIGN_NEGATIVE_FIXTURE_CHANGED_STAGE", w)

    def test_signed_build_embeds_exact_signed_engine_before_compilation(self):
        b, s, w = self.build, self.sign, self.workflow
        self.assertIn('$companionSource = Join-Path $stage "MEL-Computer-Companion.ps1"', b)
        self.assertLess(b.index("-EngineOnly"), b.index("$companionB64 ="))
        self.assertLess(b.index("$companionB64 ="), b.index("& $csc @compileArgs"))
        self.assertLess(b.index("& $csc @compileArgs"), b.index("-PreserveSignedEngine"))
        self.assertIn("WINDOWS_SIGN_EMBEDDED_ENGINE_CHANGED", b)
        self.assertIn("WINDOWS_SIGN_EMBEDDED_ENGINE_NOT_SIGNED", s)
        self.assertIn("WINDOWS_SIGN_EMBEDDED_ENGINE_CHANGED", s)
        self.assertIn("WINDOWS_SIGN_UNSIGNED_EMBEDDED_FIXTURE_FAILED", w)
        self.assertIn("WINDOWS_EMBEDDED_ENGINE_PACKAGE_BYTES_MATCH", w)
        self.assertIn("GetRawConstantValue()", w)

    def test_local_store_signing_preserves_pinned_stage_and_engine(self):
        s = self.sign
        for marker in (
            "WINDOWS_SIGN_LOCAL_MODE_CONFLICT",
            "WINDOWS_SIGN_LOCAL_DIGESTS_REQUIRED",
            "WINDOWS_SIGN_LOCAL_PROOF_MISMATCH",
            "WINDOWS_SIGN_LOCAL_INVENTORY_INVALID",
            "WINDOWS_SIGN_LOCAL_INPUT_CHANGED",
        ):
            self.assertLess(s.index(marker), s.index("Set-AuthenticodeSignature"))
        self.assertIn(r"Cert:\CurrentUser\My\$ExpectedSignerThumbprint", s)
        self.assertIn("if ($PreserveSignedEngine -and $file.Name -ceq $engineName) { continue }", s)
        self.assertLess(s.index("WINDOWS_SIGN_LOCAL_INPUT_CHANGED"), s.index(r"Cert:\CurrentUser"))
        self.assertNotIn("Export-PfxCertificate", s)

    def test_external_release_rejects_mixed_signers(self):
        b = self.build
        self.assertIn("WINDOWS_EXTERNAL_SIGN_SIGNER_MISSING", b)
        self.assertIn("WINDOWS_EXTERNAL_SIGN_SIGNER_MISMATCH", b)
        self.assertIn("WINDOWS_EXTERNAL_SIGN_EXPECTED_SIGNER_REQUIRED", b)
        self.assertIn("WINDOWS_EXTERNAL_SIGN_UNEXPECTED_SIGNER", b)
        self.assertIn("ExpectedSignerThumbprint", b)
        self.assertIn("SignerCertificate.Thumbprint", b)
        self.assertLess(b.index("WINDOWS_EXTERNAL_SIGN_SIGNER_MISMATCH"), b.index("$manifestFiles = @()"))

    def test_release_refuses_unsigned_and_wrong_hash(self):
        w = self.workflow
        self.assertIn("WINDOWS_RELEASE_NOT_SIGNED", w)
        self.assertIn("WINDOWS_RELEASE_CHECKSUM_MISMATCH", w)
        self.assertIn("WINDOWS_RELEASE_INTERNAL_MANIFEST_HASH_MISMATCH", w)
        self.assertIn("WINDOWS_RELEASE_MANIFEST_SHA_MISMATCH", w)

    def test_external_signing_is_fail_closed(self):
        b = self.build
        for marker in (
            "WINDOWS_EXTERNAL_SIGN_MODE_CONFLICT",
            "WINDOWS_EXTERNAL_SIGN_STAGE_MISSING",
            "WINDOWS_EXTERNAL_SIGN_PROVENANCE_MISSING",
            "WINDOWS_EXTERNAL_SIGN_PROVENANCE_MISMATCH",
            "WINDOWS_EXTERNAL_SIGN_COMPANION_EXE_MISSING",
            "WINDOWS_EXTERNAL_SIGN_PS1_MISSING",
            "WINDOWS_EXTERNAL_SIGN_INVALID",
        ):
            self.assertIn(marker, b)
        self.assertIn("Get-AuthenticodeSignature", b)
        self.assertIn("signed = [bool]($Sign -or $FinalizeExternalSigning)", b)
        self.assertIn("WINDOWS_EXTERNAL_SIGN_STAGE_READY", b)
        self.assertLess(b.index("WINDOWS_EXTERNAL_SIGN_STAGE_READY"), b.index("$manifestFiles = @()"))
        self.assertLess(b.index("WINDOWS_EXTERNAL_SIGN_INVALID"), b.index("$manifestFiles = @()"))
        self.assertNotIn("AzureArtifactSigningVerified", b)


if __name__ == "__main__":
    unittest.main()
