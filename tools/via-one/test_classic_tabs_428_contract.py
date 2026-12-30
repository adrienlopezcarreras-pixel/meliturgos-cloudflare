"""Static checks only. They do not execute the PowerShell harness or VIA."""
from pathlib import Path
import re
import unittest

HERE = Path(__file__).parent
HARNESS = (HERE / "test_native_classic_tabs_428.ps1").read_text(encoding="utf-8")
PREVIOUS = (HERE / "test_native_classic_tabs_versioned.ps1").read_text(encoding="utf-8")
MANUAL = "manual-send-explicit-settings-and-single-target"


class NativeClassicTabsContract(unittest.TestCase):
    def test_six_synthetic_tabs_for_428_only(self):
        self.assertIn("[ValidateSet('4.2.8')][string]$ExpectedAddon='4.2.8'", HARNESS)
        self.assertIn("$request.addon=$ExpectedAddon", HARNESS)
        self.assertIn("$tabs=@(1..6|", HARNESS)
        self.assertIn("SyntheticTabs=6;LiveFirefoxActions=$false", HARNESS)

    def test_signed_input_check_precedes_loading(self):
        load = HARNESS.index("[Reflection.Assembly]::LoadFrom($Candidate)")
        self.assertIn("Check ((Get-FileHash -LiteralPath $Candidate).Hash -ieq $ExpectedSha)", HARNESS[:load])
        self.assertIn("Check ((Get-AuthenticodeSignature -LiteralPath $Candidate).Status -eq 'Valid')", HARNESS[:load])
        self.assertIn("Check (!(Test-Path -LiteralPath $WorkRoot))", HARNESS[:load])

    def test_old_cases_preserved_and_no_diagnostic_exemption(self):
        pattern = r"\$results\.Add\('([^']+)'\)"
        old = re.findall(pattern, PREVIOUS)
        new = re.findall(pattern, HARNESS)
        self.assertEqual(len(set(old)), 9)
        self.assertEqual(len(new), 10)
        self.assertEqual(set(new), set(old) | {MANUAL})
        self.assertNotIn("$BaselineDiagnostic", HARNESS)
        self.assertIn("if($defects.Count -gt 0){throw", HARNESS)
        self.assertIn("if($results.Count+$defects.Count -ne 10){throw", HARNESS)

    def test_manual_send_checks_the_selected_tab_settings_and_acknowledgement(self):
        start = HARNESS.index("Queue 'sendNow' $tabs[0].key 7 3 'VIA-428-EXPLICIT'")
        end = HARNESS.index(f"$results.Add('{MANUAL}')")
        block = HARNESS[start:end]
        for fragment in (
            "$manual=(Poll).command", "$manual.action -ceq 'sendNow'",
            "@($manual.targets).Count -eq 1", "$manual.targets[0].key -ceq $tabs[0].key",
            "$manual.settings.message -ceq 'VIA-428-EXPLICIT'", "$manual.settings.wait -eq 7000",
            "$manual.settings.max -eq 3", "(Reply $manual.receipt 1 1).ok",
            "$null -eq (Poll).command",
        ):
            with self.subTest(fragment=fragment):
                self.assertIn(fragment, block)


if __name__ == "__main__":
    unittest.main()
