"""Static containment contract; never imports or runs the PowerShell engine."""
import pathlib
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]


class ContainmentTests(unittest.TestCase):
    def test_remote_dispatch_returns_only_terminal_rejection(self):
        source = (ROOT / "assets/MEL-Computer-Companion.ps1").read_text(
            encoding="utf-8-sig")
        start = source.index("function Process-Command($command) {")
        end = source.index("\n$trayResources = $null", start)
        body = source[start:end]
        self.assertIn("ok = $false", body)
        self.assertIn("'COMPANION_SECURITY_INCIDENT_CONTAINMENT'", body)
        self.assertIn("result = @{ outputs = @() }", body)
        self.assertEqual(body.count("Submit-CommandResult"), 1)
        for prohibited in ("Perform-Step", "Upload-Screenshot",
                           "Restore-CommandAppCleanup", "Start-Process",
                           "Invoke-Expression", "Assert-UnattendedCapturePermission"):
            self.assertNotIn(prohibited, body)
        self.assertNotIn("$command.plan", body)
        self.assertNotIn("if (", body)


if __name__ == "__main__":
    unittest.main()
