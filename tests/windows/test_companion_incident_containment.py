"""Incident-only static contract; never imports or runs the PowerShell engine."""
import pathlib
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
MARKER = "function Process-Command($command) {"
END_MARKER = "\n$trayResources = $null"
EXPECTED = """function Process-Command($command) {
  # Incident containment candidate only. No remote plan may execute while
  # the malware detection remains unresolved. There is deliberately no
  # configuration switch or remote override for this restriction.
  $body = @{
    command_id = $command.id
    ok = $false
    error_code = 'COMPANION_SECURITY_INCIDENT_CONTAINMENT'
    result = @{ outputs = @() }
  }
  [void](Submit-CommandResult $body)
}

"""


def assert_contained(source):
    if source.count(MARKER) != 1:
        raise AssertionError("Expected exactly one incident dispatch")
    start = source.index(MARKER)
    try:
        end = source.index(END_MARKER, start)
    except ValueError as exc:
        raise AssertionError("Dispatch boundary missing") from exc
    # Compare every line, including comments and whitespace. Do not ignore
    # unfamiliar statements or comments that could alter parser behavior.
    if source[start:end] != EXPECTED.rstrip("\n") + "\n":
        raise AssertionError("Incident dispatch differs from exact rejection")


class ContainmentTests(unittest.TestCase):
    def test_source_and_distribution_are_byte_identical(self):
        source = (ROOT / "assets/MEL-Computer-Companion.ps1").read_bytes()
        distributed = (ROOT / "dist/MEL-Computer-Companion.ps1").read_bytes()
        self.assertEqual(source, distributed)

    def test_remote_dispatch_returns_only_terminal_rejection(self):
        for relative in ("assets/MEL-Computer-Companion.ps1",
                         "dist/MEL-Computer-Companion.ps1"):
            with self.subTest(path=relative):
                source = (ROOT / relative).read_text(encoding="utf-8-sig")
                assert_contained(source)

    def test_contract_rejects_nonterminal_or_modified_dispatch(self):
        fixture = EXPECTED + END_MARKER.lstrip("\n")
        assert_contained(fixture)
        for replacement in (
            EXPECTED.replace("ok = $false", "ok = $true"),
            EXPECTED.replace("  [void]", "  return\n  [void]"),
            EXPECTED.replace("# Incident containment", "# Altered containment"),
            EXPECTED.replace("  [void](Submit-CommandResult $body)\n", ""),
        ):
            with self.subTest(replacement=replacement):
                with self.assertRaises(AssertionError):
                    assert_contained(replacement + END_MARKER.lstrip("\n"))

    def test_contract_rejects_duplicate_or_missing_boundary(self):
        for fixture in (EXPECTED, EXPECTED + EXPECTED + END_MARKER):
            with self.assertRaises(AssertionError):
                assert_contained(fixture)


if __name__ == "__main__":
    unittest.main()
