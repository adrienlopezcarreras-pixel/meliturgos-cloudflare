"""Incident-only static contract; never imports or runs the PowerShell engine."""
import pathlib
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]


class ContainmentTests(unittest.TestCase):
    def test_remote_dispatch_returns_only_terminal_rejection(self):
        source = (ROOT / "assets/MEL-Computer-Companion.ps1").read_text(
            encoding="utf-8-sig")
        distributed = (ROOT / "dist/MEL-Computer-Companion.ps1").read_text(
            encoding="utf-8-sig")
        self.assertEqual(source, distributed)
        marker = "function Process-Command($command) {"
        self.assertEqual(source.count(marker), 1)
        start = source.index(marker)
        end = source.index("\n$trayResources = $null", start)
        body = source[start:end]
        # An allowlist, not a blacklist: any additional executable statement
        # fails the contract, including unfamiliar commands or dynamic calls.
        statements = [
            line.strip() for line in body.splitlines()
            if line.strip() and not line.lstrip().startswith("#")
        ]
        self.assertEqual(statements, [
            marker,
            "$body = @{",
            "command_id = $command.id",
            "ok = $false",
            "error_code = 'COMPANION_SECURITY_INCIDENT_CONTAINMENT'",
            "result = @{ outputs = @() }",
            "}",
            "[void](Submit-CommandResult $body)",
            "}",
        ])


if __name__ == "__main__":
    unittest.main()
