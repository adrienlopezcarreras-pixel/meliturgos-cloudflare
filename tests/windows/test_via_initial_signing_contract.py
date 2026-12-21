"""Static checks only; Windows signing and trust are separate integration tests."""
from pathlib import Path
import unittest

ROOT=Path(__file__).resolve().parents[2]
SIGN=ROOT/"scripts/sign-windows-release.ps1"

class ViaInitialSigningContract(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.s=SIGN.read_text(encoding="utf-8-sig")
    def test_explicit_local_engine_only(self):
        for phrase in ("-not $UseCurrentUserCertificate -or -not $EngineOnly -or $PreserveSignedEngine",
                       "$InstalledExe -or $PfxBase64 -or $PfxPassword",
                       "WINDOWS_SIGN_VIA_INITIAL_MODE_CONFLICT"):
            self.assertIn(phrase,self.s)
    def test_previous_installed_publisher_required_outside_initial_mode(self):
        self.assertIn("(-not $ViaInitialPackageEngine -and [string]::IsNullOrWhiteSpace($InstalledExe))",self.s)
        self.assertIn("WINDOWS_SIGN_LOCAL_INSTALLED_PUBLISHER_MISMATCH",self.s)
    def test_approval_and_exact_variant_before_private_key(self):
        key=self.s.index('Cert:\\CurrentUser\\My\\')
        for marker in ("WINDOWS_SIGN_VIA_APPROVAL_HASH","WINDOWS_SIGN_VIA_APPROVAL_INCOMPLETE",
                       "WINDOWS_SIGN_VIA_INITIAL_WRONG_VARIANT","WINDOWS_SIGN_VIA_REVIEW_HOST_HASH",
                       "WINDOWS_SIGN_VIA_REVIEW_HOST_PUBLISHER"):
            self.assertLess(self.s.index(marker),key)
    def test_all_explicit_review_assertions_required(self):
        for field in ("independent_security_approved","source_provenance_approved","no_replay_approved"):
            self.assertIn(f"$viaApproval.{field} -isnot [bool] -or -not $viaApproval.{field}",self.s)
    def test_recheck_before_sign_and_sha256_unchanged(self):
        sign=self.s.index("$sig = Set-AuthenticodeSignature")
        self.assertLess(self.s.index("WINDOWS_SIGN_VIA_APPROVAL_CHANGED"),sign)
        self.assertIn("-HashAlgorithm SHA256",self.s[sign:])
        self.assertIn("WINDOWS_SIGN_LOCAL_ENGINE_PREFIX_CHANGED",self.s[sign:])
    def test_no_export_or_production_install(self):
        self.assertNotIn("Export-PfxCertificate",self.s)
        self.assertNotIn("::Exportable",self.s)

if __name__=="__main__":unittest.main()
